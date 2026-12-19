import { checked, rupees, sum } from "./money";
import { digest, elapsedDays, Evidence, paymentKey } from "./source";

type Stage = "orders" | "settlements" | "bank" | "cod" | "refunds" | "chargebacks";
export type Decision = {
  id: string; stage: Stage; code: string; certainty: "exact" | "review" | "pending";
  expected: number; actual: number; difference: number; exposure: number; explanation: string;
  sourceIds: string[]; orderId?: string; paymentId?: string; settlementId?: string; gateway?: string;
  currency: string; date: string; fields: string[]; severity: "info" | "medium" | "high";
};

const sourceOrder = (a: Evidence, b: Evidence) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key) || a.sourceId.localeCompare(b.sourceId);
const reported = (row: Evidence) => row.source !== "signed_webhook" && row.source !== "replay_fixture";
const receivesMoney = (row: Evidence) => row.kind === "payment" && row.status === "SUCCESS";
const group = <T>(items: Iterable<T>, key: (item: T) => string) => {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const bucket = result.get(k);
    if (bucket) bucket.push(item);
    else result.set(k, [item]);
  }
  return result;
};

const net = (row: Evidence) => sum([row.amount, -(row.fee ?? 0), -(row.tax ?? 0)]);

export function reconcile(input: Evidence[], asOf?: string) {
  const decisions: Decision[] = [];
  const rows = [...input].sort(sourceOrder);
  const bankCutoff = asOf ?? rows.filter(row => row.kind === "bank").at(-1)?.date;
  const settlementCutoffs = new Map<string, string>();
  for (const row of rows) if (row.kind === "settlement" && row.gateway) settlementCutoffs.set(row.gateway, row.date);

  function record(stage: Stage, code: string, evidence: Evidence[], expected: number, actual: number, explanation: string,
    certainty: Decision["certainty"] = "review", references: Partial<Pick<Decision, "orderId" | "paymentId" | "settlementId" | "gateway" | "fields" | "exposure">> = {}) {
    const first = evidence[0];
    const sourceIds = [...new Set(evidence.map(row => row.sourceId))].sort();
    const identity = code === "DUPLICATE_SUCCESSFUL_PAYMENT" ? evidence.filter(row => row.kind !== "refund") : evidence;
    const difference = checked(actual - expected);
    const exposure = references.exposure ?? (Math.abs(difference) || Math.abs(expected) || Math.abs(actual));
    decisions.push({
      id: digest(JSON.stringify([stage, code, ...new Set(identity.map(row => `${row.kind}:${row.key}`))])),
      stage, code, certainty, expected, actual, difference, exposure, explanation, sourceIds,
      orderId: evidence.find(row => row.orderId)?.orderId,
      paymentId: evidence.find(row => row.kind !== "settlement" && row.paymentId)?.paymentId ?? evidence.find(row => row.kind === "cod")?.id,
      settlementId: evidence.find(row => row.kind === "settlement")?.id,
      gateway: evidence.find(row => row.gateway)?.gateway, currency: first.currency, date: first.date,
      severity: certainty !== "review" ? "info" : exposure >= 100_000 ? "high" : "medium",
      fields: [], ...references,
    });
  }

  const canonical = new Map<string, Evidence[]>();
  const duplicateCodes: Record<string, [Stage, string]> = {
    order: ["orders", "DUPLICATE_ORDER"], payment: ["orders", "DUPLICATE_PAYMENT_RECORD"],
    settlement: ["settlements", "DUPLICATE_SETTLEMENT_ALLOCATION"], bank: ["bank", "DUPLICATE_BANK_CREDIT"],
    cod: ["cod", "DUPLICATE_REMITTANCE"], refund: ["refunds", "DUPLICATE_REFUND"], chargeback: ["chargebacks", "DUPLICATE_CHARGEBACK"],
  };
  for (const candidates of group(rows, row => JSON.stringify([row.kind, row.key])).values()) {
    const byContent = group(candidates.filter(reported), row => JSON.stringify(Object.entries(row.raw).sort()));
    const exports = [...byContent.values()].flatMap(similar => {
      const byFile = group(similar, row => row.sourceId.slice(0, row.sourceId.lastIndexOf(":")));
      return [...byFile.values()].sort((a, b) => b.length - a.length)[0];
    }).sort(sourceOrder);
    const events = candidates.filter(row => !reported(row));
    const selected = exports[0] ?? events.at(-1)!;
    if (!canonical.has(selected.kind)) canonical.set(selected.kind, []);
    canonical.get(selected.kind)!.push(selected);
    if (exports.length > 1) {
      const [stage, code] = duplicateCodes[selected.kind];
      record(stage, selected.kind === "bank" && !selected.amount ? "DUPLICATE_BANK_DEBIT" : code, exports,
        selected.amount, sum(exports.map(row => row.amount)), "Multiple rows claim the same source transaction identity.");
    }
    const conflict = events.find(row => row.amount !== selected.amount || row.status !== selected.status
      || row.orderId !== selected.orderId || row.paymentId !== selected.paymentId || row.currency !== selected.currency);
    if (conflict) record(selected.kind === "refund" ? "refunds" : "orders", "SOURCE_EVIDENCE_CONFLICT", [selected, conflict],
      selected.amount, conflict.amount, "The gateway export and event history disagree about this transaction.");
  }

  const byKind = (kind: Evidence["kind"]) => canonical.get(kind) ?? [];
  const orders = new Map(byKind("order").map(row => [row.id, row]));
  const payments = new Map(byKind("payment").map(row => [row.key, row]));
  const refunds = new Map(byKind("refund").map(row => [row.key, row]));
  const processedByPayment = group([...refunds.values()].filter(row => row.status === "processed"),
    row => paymentKey(row.gateway, row.paymentId ?? ""));
  const failedRefundOrders = new Set([...refunds.values()].filter(row => row.status === "failed").map(row => row.orderId));
  const disputes = new Map(byKind("chargeback").map(row => [row.key, row]));
  const captures = [...payments.values()].filter(receivesMoney);
  const capturesByOrder = group(captures, row => row.orderId ?? "");
  const attemptsByOrder = group(payments.values(), row => row.orderId ?? "");
  const allocations = byKind("settlement");
  const allocationsByEntity = group(allocations, row => JSON.stringify([row.gateway, row.category, row.entity]));
  const getAllocations = (row: Evidence, category: string) => allocationsByEntity.get(JSON.stringify([row.gateway, category, row.id])) ?? [];
  const cod = byKind("cod");
  const codByOrder = group(cod, row => row.orderId ?? "");
  let matchedOrders = 0;
  let orderReceived = 0;
  let orderExpected = 0;

  for (const order of orders.values()) {
    if (order.category !== "prepaid" || order.amount <= 0) continue;
    const successful = capturesByOrder.get(order.id) ?? [];
    const candidates = attemptsByOrder.get(order.id) ?? [];
    const matching = successful.filter(row => row.currency === order.currency && row.gateway === order.gateway);
    const primary = matching.find(row => row.amount === order.amount) ?? matching[0] ?? successful[0];
    if (order.status !== "pending" || primary) orderExpected = sum([orderExpected, order.amount]);
    if (!primary) {
      const pending = order.status === "pending";
      record("orders", pending ? "ORDER_PAYMENT_PENDING" : "ORDER_WITHOUT_CAPTURE", [order, ...candidates], order.amount, 0,
        candidates.length ? "Only failed payment attempts are available for this prepaid order." : "No gateway payment attempt references this prepaid order.",
        pending ? "pending" : "review", { fields: ["order_id", "gateway", "status"] });
      continue;
    }
    if (primary.currency === order.currency) orderReceived = sum([orderReceived, primary.amount]);
    if (primary.currency !== order.currency) record("orders", "CURRENCY_MISMATCH", [order, primary], order.amount, 0, "The captured payment currency differs from the order currency.");
    if (primary.gateway !== order.gateway) record("orders", "GATEWAY_MISMATCH", [order, primary], order.amount, primary.amount, "The captured payment came from a different gateway than the store recorded.");
    if (primary.currency === order.currency && primary.amount !== order.amount) record("orders", "PAYMENT_AMOUNT_MISMATCH", [order, primary], order.amount, primary.amount, "The captured payment amount differs from the store order total.");
    if (primary.currency === order.currency && primary.gateway === order.gateway && primary.amount === order.amount) {
      matchedOrders++;
      record("orders", "ORDER_PAYMENT_MATCH", [order, primary], order.amount, primary.amount,
        "The captured payment agrees with the order ID, gateway, currency and total.", "exact", { fields: ["order_id", "gateway", "currency", "amount", "status"] });
    }
    for (const extra of successful.filter(row => row !== primary)) {
      const returns = (processedByPayment.get(extra.key) ?? []).filter(row =>
        row.orderId === order.id && row.currency === extra.currency && row.date >= extra.date);
      const refunded = sum(returns.map(row => row.amount));
      const outstanding = Math.max(0, checked(extra.amount - refunded));
      const explanation = refunded === extra.amount
        ? "A second capture was fully refunded, leaving no additional customer balance due."
        : refunded > 0
          ? "A second capture has refund activity and needs a review of the remaining customer balance."
          : "More than one distinct captured payment references the same prepaid order.";
      record("orders", "DUPLICATE_SUCCESSFUL_PAYMENT", [order, primary, extra, ...returns], 0, extra.amount,
        explanation, "review", { paymentId: extra.id, gateway: extra.gateway, exposure: outstanding });
    }
  }

  for (const payment of captures) {
    const order = orders.get(payment.orderId ?? "");
    if (!order) record("orders", "ORPHAN_PAYMENT", [payment], 0, payment.amount, "A captured payment references an order absent from the store export.");
    else if (order.category !== "prepaid") record("orders", "UNEXPECTED_GATEWAY_PAYMENT", [payment, order], 0, payment.amount, "A captured gateway payment references an order outside the prepaid flow.");
    const items = getAllocations(payment, "payment");
    const coverage = asOf ?? settlementCutoffs.get(payment.gateway ?? "");
    if (!items.length) {
      const overdue = coverage && elapsedDays(payment.date, coverage) > 2;
      record("settlements", overdue ? "MISSING_SETTLEMENT" : "SETTLEMENT_PENDING", [payment], payment.amount, 0,
        overdue ? "The gateway settlement coverage extends beyond the expected payout date without an allocation." : "The capture has no allocation within the available payout window.",
        overdue ? "review" : "pending");
      continue;
    }
    if (items.some(row => row.currency !== payment.currency)) {
      record("settlements", "SETTLEMENT_CURRENCY_MISMATCH", [payment, ...items], payment.amount, 0,
        "The capture currency differs from its settlement allocations.");
      continue;
    }
    const total = sum(items.map(row => row.amount));
    if (total !== payment.amount) record("settlements", total < payment.amount ? "PARTIAL_SETTLEMENT" : "SETTLEMENT_AMOUNT_MISMATCH", [payment, ...items], payment.amount, total, "The total settlement allocation differs from the captured gross amount.");
    const expectedFees = sum([payment.fee ?? 0, payment.tax ?? 0]);
    const actualFees = sum(items.map(row => sum([row.fee ?? 0, row.tax ?? 0])));
    const feesDiffer = payment.fee !== undefined && (sum(items.map(row => row.fee ?? 0)) !== payment.fee || sum(items.map(row => row.tax ?? 0)) !== payment.tax);
    if (feesDiffer) record("settlements", "SETTLEMENT_FEE_MISMATCH", [payment, ...items], expectedFees, actualFees, "The settlement fee or GST differs from the gateway's payment report.");
    if (items.some(row => elapsedDays(payment.date, row.date) > 2)) record("settlements", "DELAYED_SETTLEMENT", [payment, ...items], payment.amount, total, "The payment allocation arrived more than two calendar days after capture.");
    if (items.some(row => elapsedDays(payment.date, row.date) < 0)) record("settlements", "SETTLEMENT_BEFORE_CAPTURE", [payment, ...items], payment.amount, total, "The settlement allocation predates the capture.");
    if (total === payment.amount && !feesDiffer) record("settlements", "PAYMENT_SETTLEMENT_MATCH", [payment, ...items], payment.amount, total,
      "The gateway and payment reference identify allocations that sum to the captured amount.", "exact", { fields: ["gateway", "payment_id", "amount"] });
  }

  for (const allocation of allocations) {
    const key = paymentKey(allocation.gateway, allocation.entity ?? "");
    const source = allocation.category === "payment" ? payments.get(key) : allocation.category === "refund" ? refunds.get(key) : disputes.get(key);
    const eligible = source && (source.kind === "payment" ? receivesMoney(source) : source.kind === "refund" ? source.status === "processed" : source.status !== "won");
    if (!eligible) record("settlements", source ? "INVALID_SETTLEMENT_SOURCE_STATUS" : "ORPHAN_SETTLEMENT_ALLOCATION", source ? [allocation, source] : [allocation],
      0, allocation.amount, "The allocation references a missing or ineligible payment, refund or dispute.",
      "review", { paymentId: source?.paymentId ?? allocation.entity });
  }
  for (const batch of group(allocations, row => paymentKey(row.gateway, row.id)).values()) {
    if (new Set(batch.map(row => row.ref)).size > 1) {
      record("settlements", "INCONSISTENT_SETTLEMENT_BATCH", batch, sum(batch.map(net)), 0,
        "Items from the same settlement batch use different bank transfer references.");
    }
  }

  for (const order of orders.values()) {
    if (order.category !== "cod" || !order.delivered || order.amount === 0) continue;
    const items = codByOrder.get(order.id) ?? [];
    if (!items.length) {
      const overdue = bankCutoff && elapsedDays(order.delivered, bankCutoff) > 10;
      record("cod", overdue ? "MISSING_COD_REMITTANCE" : "COD_REMITTANCE_PENDING", [order], order.amount, 0,
        overdue ? "No courier remittance references this COD order after the ten-day delivery deadline." : "This delivered COD order has no remittance within the available coverage.",
        overdue ? "review" : "pending");
      continue;
    }
    const remitted = sum(items.map(row => row.amount));
    const collected = sum(items.map(row => row.collected ?? 0));
    if (items.length > 1) record("cod", "MULTIPLE_COD_REMITTANCES", [order, ...items], order.amount, remitted, "More than one courier remittance references the same order.");
    if (collected !== order.amount) record("cod", "COD_COLLECTION_MISMATCH", [order, ...items], order.amount, collected, "Courier cash collected differs from the order amount due.");
    if (remitted !== collected) record("cod", "COD_REMITTANCE_MISMATCH", [order, ...items], collected, remitted, "The courier remitted a different amount from the cash it collected.");
    if (items.some(row => elapsedDays(order.delivered!, row.date) > 10)) record("cod", "DELAYED_COD_REMITTANCE", [order, ...items], order.amount, remitted, "The courier remitted the order more than ten calendar days after delivery.");
    if (collected === order.amount && remitted === collected && items.length === 1) record("cod", "COD_ORDER_MATCH", [order, ...items], order.amount, remitted,
      "The courier order reference, cash collected and amount remitted agree with the order.", "exact", { fields: ["order_id", "awb", "amount"] });
  }
  for (const item of cod) {
    const order = orders.get(item.orderId ?? "");
    if (!order || order.category !== "cod") record("cod", "UNEXPECTED_COD_REMITTANCE", order ? [item, order] : [item], 0, item.amount, "A courier remittance has no corresponding COD order.");
  }

  let cashExpected = 0;
  let cashReceived = 0;
  let cashInTransit = 0;
  let cashMissing = 0;
  let cashOverage = 0;
  let cashUnallocated = 0;
  const bankCredits = byKind("bank").filter(row => row.amount !== 0 && row.ref);
  const bankKey = (category: string | undefined, ref: string | undefined) => JSON.stringify([category, ref]);
  const deposits = group(bankCredits, row => bankKey(row.category, row.ref));
  const expectedDeposits = group([...allocations, ...cod], row => bankKey(row.kind === "cod" ? "cod" : "gateway", row.ref));
  for (const [key, items] of expectedDeposits) {
    const category = items[0].kind === "cod" ? "cod" : "gateway";
    const stage = category === "cod" ? "cod" : "bank";
    const credits = deposits.get(key) ?? [];
    const expected = sum(items.map(net));
    const actual = sum(credits.map(row => row.amount));
    const latest = items.at(-1)!;
    cashExpected = sum([cashExpected, expected]);
    cashReceived = sum([cashReceived, actual]);
    if (expected <= 0 && credits.length === 0) {
      cashUnallocated = sum([cashUnallocated, expected]);
      if (expected < 0) record(stage, "UNALLOCATED_PAYOUT_DEDUCTION", items, expected, 0,
        "The negative net payout has no corresponding signed bank movement.", "pending");
    } else if (!credits.length) {
      const due = bankCutoff && elapsedDays(latest.date, bankCutoff) >= 0;
      if (due) cashMissing = sum([cashMissing, expected]);
      else cashInTransit = sum([cashInTransit, expected]);
      record(stage, due ? (stage === "cod" ? "MISSING_COD_BANK_DEPOSIT" : "MISSING_BANK_CREDIT") : "BANK_CREDIT_PENDING",
        items, expected, 0, due ? `No bank credit references transfer ${latest.ref} within the covered dates.` : "The transfer falls outside the available bank coverage.",
        due ? "review" : "pending", { fields: ["transfer_reference", "net_amount"] });
    } else {
      const differing = checked(expected - actual);
      if (differing > 0) cashMissing = sum([cashMissing, differing]);
      else cashOverage = sum([cashOverage, -differing]);
      if (credits.length > 1) record(stage, "DUPLICATE_BANK_CREDIT", [...items, ...credits], expected, actual, "Multiple bank credits use the same payout reference and need investigation.");
      if (expected !== actual) record(stage, stage === "cod" ? "COD_BANK_AMOUNT_MISMATCH" : "BANK_AMOUNT_MISMATCH", [...items, ...credits], expected, actual,
        `Transfer ${latest.ref} shows INR ${rupees(actual)} at the bank against INR ${rupees(expected)} due.`);
      if (credits.some(row => elapsedDays(latest.date, row.date) > 1)) record(stage, "DELAYED_BANK_CREDIT", [...items, ...credits], expected, actual, "The bank credit posted more than one calendar day after the transfer date.");
      if (credits.some(row => elapsedDays(latest.date, row.date) < 0)) record(stage, "BANK_CREDIT_BEFORE_TRANSFER", [...items, ...credits], expected, actual, "The bank credit predates the latest item in the transfer batch.");
      if (expected === actual && credits.length === 1) record(stage, "BANK_TRANSFER_MATCH", [...items, ...credits], expected, actual,
        "A single bank movement equals the net transfer total for the same reference.", "exact", { fields: ["transfer_reference", "net_amount"] });
    }
  }
  for (const [key, credits] of deposits) {
    if (expectedDeposits.has(key)) continue;
    const actual = sum(credits.map(row => row.amount));
    cashReceived = sum([cashReceived, actual]);
    if (actual > 0) cashOverage = sum([cashOverage, actual]);
    else cashMissing = sum([cashMissing, -actual]);
    record(credits[0].category === "cod" ? "cod" : "bank", "UNEXPECTED_BANK_CREDIT", credits, 0, actual, "The bank credit has a reconciliation reference absent from the transfer reports.");
  }

  const refundTotals = new Map<string, number>();
  for (const refund of refunds.values()) {
    const key = paymentKey(refund.gateway, refund.paymentId ?? "");
    const original = payments.get(key);
    if (!original || !receivesMoney(original)) record("refunds", "REFUND_WITHOUT_CAPTURE", [refund], 0, refund.amount, "The refund references a payment with no evidence of capture.");
    else if (original.currency !== refund.currency) record("refunds", "REFUND_CURRENCY_MISMATCH", [refund, original], refund.amount, 0, "The refund and original capture use different currencies.");
    else if (original.orderId !== refund.orderId) record("refunds", "REFUND_ORDER_MISMATCH", [refund, original], refund.amount, refund.amount, "The refund order differs from the original capture order.");
    if (refund.status !== "processed") {
      const markedRefunded = ["refunded", "partially_refunded"].includes(orders.get(refund.orderId ?? "")?.status ?? "");
      record("refunds", "REFUND_FAILED", [refund], refund.amount, 0, markedRefunded
        ? "The store recorded a refund but the gateway reported that this refund failed."
        : "The gateway reported that this refund failed.");
      continue;
    }
    const running = sum([refundTotals.get(key) ?? 0, refund.amount]);
    refundTotals.set(key, running);
    if (original && receivesMoney(original) && original.currency === refund.currency && running > original.amount) record("refunds", "REFUND_EXCEEDS_CAPTURE", [refund, original], original.amount, running, "Cumulative processed refunds exceed the captured amount.");
    const items = getAllocations(refund, "refund");
    const actual = -sum(items.map(row => row.amount));
    const cutoff = asOf ?? settlementCutoffs.get(refund.gateway ?? "");
    if (actual !== refund.amount) {
      const available = cutoff && elapsedDays(refund.date, cutoff) > 2;
      record("refunds", items.length ? "REFUND_AMOUNT_MISMATCH" : available ? "MISSING_REFUND_SETTLEMENT" : "REFUND_SETTLEMENT_PENDING",
        [refund, ...items], refund.amount, actual, "The processed refund total differs from the linked settlement deductions.",
        items.length || available ? "review" : "pending");
    } else record("refunds", "REFUND_SETTLEMENT_MATCH", [refund, ...items], refund.amount, actual, "The refund reference and amount agree with the settlement deductions.", "exact", { fields: ["gateway", "refund_id", "amount"] });
  }

  for (const order of orders.values()) {
    if (order.status !== "refunded" && order.status !== "partially_refunded") continue;
    const attempts = [...(capturesByOrder.get(order.id) ?? [])].flatMap(payment => processedByPayment.get(payment.key) ?? []);
    const processed = sum(attempts.filter(row => row.orderId === order.id && row.currency === order.currency).map(row => row.amount));
    if (!attempts.length && failedRefundOrders.has(order.id)) continue;
    if (!processed) record("refunds", "MISSING_REFUND", [order], order.amount, 0,
      "The store recorded a refund but no completed gateway refund references the captured payment.");
    else if ((order.status === "refunded" && processed < order.amount) || (order.status === "partially_refunded" && processed >= order.amount)) {
      record("refunds", "REFUND_STATUS_MISMATCH", [order, ...attempts], order.amount, processed,
        "The store refund status conflicts with the cumulative amount returned by the gateway.");
    }
  }

  for (const dispute of disputes.values()) {
    const original = payments.get(paymentKey(dispute.gateway, dispute.paymentId ?? ""));
    if (!original || !receivesMoney(original)) record("chargebacks", "CHARGEBACK_WITHOUT_CAPTURE", [dispute], 0, dispute.amount, "The dispute references a payment with no capture evidence.");
    else if (original.currency !== dispute.currency) record("chargebacks", "CHARGEBACK_CURRENCY_MISMATCH", [dispute, original], dispute.amount, 0, "The dispute and original capture use different currencies.");
    else if (dispute.amount > original.amount) record("chargebacks", "CHARGEBACK_EXCEEDS_CAPTURE", [dispute, original], original.amount, dispute.amount, "The disputed amount exceeds the original capture.");
    const expected = dispute.status === "won" ? 0 : dispute.amount;
    const items = getAllocations(dispute, "adjustment");
    const actual = -sum(items.map(row => row.amount));
    const cutoff = asOf ?? settlementCutoffs.get(dispute.gateway ?? "");
    if (expected !== actual) {
      const covered = cutoff && elapsedDays(dispute.date, cutoff) > 2;
      record("chargebacks", items.length || covered ? "CHARGEBACK_SETTLEMENT_MISMATCH" : "CHARGEBACK_SETTLEMENT_PENDING",
        [dispute, ...items, ...(original ? [original] : [])], expected, actual, "The dispute status and amount imply a different deduction from the recorded settlement.",
        items.length || covered ? "review" : "pending");
    } else record("chargebacks", "CHARGEBACK_SETTLEMENT_MATCH", [dispute, ...items, ...(original ? [original] : [])], expected, actual,
      "The dispute status and amount agree with the settlement adjustment evidence.", "exact", { fields: ["gateway", "dispute_id", "status", "amount"] });
  }

  const exceptions = decisions.filter(row => row.certainty === "review");
  const pending = decisions.filter(row => row.certainty === "pending");
  const gateway = Object.fromEntries([...group(captures, row => row.gateway ?? "").entries()].map(([name, items]) => [name, {
    captures: items.length, volume: sum(items.filter(row => row.currency === "INR").map(row => row.amount)),
    matched: decisions.filter(row => row.gateway === name && row.code === "ORDER_PAYMENT_MATCH").length,
    exceptions: exceptions.filter(row => row.gateway === name).length,
  }]));
  return { decisions, exceptions, pending, summary: {
    examined: rows.length, matched: decisions.length - exceptions.length - pending.length, unmatched: exceptions.length,
    pending: pending.length, orders: orders.size, matchedOrders, orderExpected, orderReceived, gateway,
    discrepancy: cashMissing, cashExpected, cashReceived, cashInTransit, cashMissing, cashOverage, cashUnallocated, bankCutoff,
  } };
}
