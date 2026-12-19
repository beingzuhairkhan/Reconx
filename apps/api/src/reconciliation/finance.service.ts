import { mongo } from "mongoose";
import { checked, sum } from "../../../../packages/shared/src/money";
import { Evidence, paymentKey } from "../../../../packages/shared/src/source";
import { eventEvidence, parseWebhookBody } from "../../../../packages/shared/src/webhook";
import { collections, Journal, Line, log, transaction, Work } from "../database/database.service";

export function journalLines(debit: string, credit: string, amount: number): Line[] {
  if (debit === credit || checked(amount) <= 0) throw new Error("Invalid journal accounts or amount");
  return [{ account: debit, side: "debit", amount }, { account: credit, side: "credit", amount }];
}

export function validateJournal(lines: Line[]) {
  for (const line of lines) if (!line.account || !["debit", "credit"].includes(line.side) || checked(line.amount) <= 0) throw new Error("Invalid journal line");
  if (lines.length < 2 || sum(lines.filter(line => line.side === "debit").map(line => line.amount))
    !== sum(lines.filter(line => line.side === "credit").map(line => line.amount))) throw new Error("Journal must balance");
}

export function refundable(captured: number, refunded: number, amount: number) {
  return checked(amount) > 0 && checked(captured - refunded) >= amount;
}

async function post(journal: Journal, session: mongo.ClientSession) {
  validateJournal(journal.lines);
  const { models, accounts } = await collections();
  const names = [...new Set(journal.lines.map(line => line.account))];
  const valid = await accounts.countDocuments({ _id: { $in: names }, currency: journal.currency }, { session });
  if (valid !== names.length) throw new Error("Journal account or currency is unavailable");
  await new models.journal(journal).save({ session });
}

export async function reverse(journalId: string, actor: string, reason: string) {
  return transaction(async session => {
    const { journals, audit } = await collections();
    const original = await journals.findOne({ _id: journalId }, { session });
    if (!original || original.reversalOf) throw new Error("Posted original journal required");
    const id = `reversal:${journalId}`;
    const prior = await journals.findOne({ _id: id }, { session });
    if (prior) return prior;
    const result: Journal = { ...original, _id: id, actor, at: new Date(), type: "REVERSAL", reversalOf: journalId,
      lines: original.lines.map(line => ({ ...line, side: line.side === "debit" ? "credit" : "debit" })) };
    await post(result, session);
    await audit.insertOne({ _id: id, action: "LEDGER_REVERSED", actor, reference: journalId, at: result.at, detail: { reason } }, { session });
    return result;
  });
}

async function capture(row: Evidence, actor: string, session: mongo.ClientSession) {
  const { projections } = await collections();
  const previous = await projections.findOne({ _id: row.key }, { session });
  if (previous) {
    if (previous.eventAt > row.date) return "STALE_PAYMENT_EVENT";
    if (previous.amount !== row.amount || previous.orderId !== row.orderId || previous.currency !== row.currency) return "PAYMENT_EVIDENCE_CONFLICT";
    if (previous.status === "FAILED" && row.status === "SUCCESS") return "CAPTURE_AFTER_FAILURE_REQUIRES_REVIEW";
    if (previous.status !== "FAILED" && row.status === "FAILED") return "FAILURE_AFTER_CAPTURE_REQUIRES_REVIEW";
    return "DUPLICATE_PAYMENT_EFFECT";
  }
  const now = new Date();
  await projections.insertOne({
    _id: row.key, id: row.id, gateway: row.gateway!, orderId: row.orderId, currency: row.currency, amount: row.amount,
    refunded: 0, status: row.status === "SUCCESS" ? "SUCCESS" : "FAILED", eventAt: row.date, createdAt: now, updatedAt: now,
  }, { session });
  if (row.status === "SUCCESS") await post({ _id: `capture:${row.key}`, type: "CAPTURE", source: row.key, actor, at: now, currency: row.currency,
    lines: journalLines("gateway_receivable", "order_receipts", row.amount) }, session);
  return row.status === "SUCCESS" ? "CAPTURE_POSTED" : "PAYMENT_FAILURE_RECORDED";
}

async function applyRefund(row: Evidence, actor: string, session: mongo.ClientSession) {
  const { projections, refunds } = await collections();
  const originalKey = paymentKey(row.gateway, row.paymentId!);
  const previous = await refunds.findOne({ _id: row.key }, { session });
  if (previous) return previous.amount === row.amount && previous.paymentKey === originalKey ? "DUPLICATE_REFUND_EFFECT" : "REFUND_EVIDENCE_CONFLICT";
  const request = await refunds.findOne({ _id: row.id, type: "requested" }, { session });
  if (request && (request.amount !== row.amount || request.paymentKey !== originalKey || request.outcome)) return "REFUND_EVIDENCE_CONFLICT";
  if (row.status !== "processed" && !request) return "FAILED_REFUND_RECORDED";
  const payment = await projections.findOne({ _id: originalKey }, { session });
  if (!payment) throw new Error("Original capture projection has not arrived");
  if (payment.status === "FAILED" || payment.eventAt > row.date || payment.currency !== row.currency || payment.orderId !== row.orderId) return "REFUND_CAPTURE_CONFLICT";
  const reserved = checked((payment.reserved ?? 0) - (request?.amount ?? 0));
  if (reserved < 0) throw new Error("Refund reservation is inconsistent");
  if (row.status === "processed" && !refundable(payment.amount, sum([payment.refunded, reserved]), row.amount)) return "REFUND_LIMIT_EXCEEDED";
  const now = new Date();
  if (request) {
    await refunds.updateOne({ _id: request._id }, { $set: {
      outcome: row.status === "processed" ? "processed" : "failed", completedAt: now,
    } }, { session });
    if (row.status !== "processed") {
      await projections.updateOne({ _id: payment._id }, { $set: { reserved, updatedAt: now } }, { session });
      return "REFUND_RESERVATION_RELEASED";
    }
  }
  const after = checked(payment.refunded + row.amount);
  const result = await projections.updateOne({ _id: originalKey, refunded: payment.refunded, amount: { $gte: after } },
    { $set: { refunded: after, reserved, status: after === payment.amount ? "REFUNDED" : "PARTIALLY_REFUNDED", updatedAt: now } }, { session });
  if (result.modifiedCount !== 1) throw new Error("Refund balance changed concurrently");
  await refunds.insertOne({ _id: row.key, paymentKey: originalKey, amount: row.amount, createdAt: now, type: "confirmed" }, { session });
  await post({ _id: `refund:${row.key}`, type: "REFUND", source: originalKey, actor, at: now, currency: row.currency,
    lines: journalLines("customer_refunds", "gateway_receivable", row.amount) }, session);
  return "REFUND_POSTED";
}

export async function processWebhook(work: Work) {
  const m = await collections();
  const stored = await m.webhooks.findOne({ _id: work._id });
  if (!stored) throw new Error("Webhook body was not found");
  const event = parseWebhookBody(stored.raw);
  const row = { ...eventEvidence({ ...event, id: `${event.data.gateway}:${event.id}` }, "signed_webhook"), raw: { envelope: stored.raw } };
  await m.evidence.updateOne({ _id: row.sourceId }, { $setOnInsert: { ...row, createdAt: stored.createdAt } },
    { upsert: true, writeConcern: { w: "majority" } });
  const result = await transaction(async session => {
    const prior = await m.audit.findOne({ _id: work._id }, { session });
    if (prior) return { action: prior.action };
    const action = row.kind === "payment" ? await capture(row, work.actor, session) : await applyRefund(row, work.actor, session);
    await m.audit.insertOne({ _id: work._id, action, actor: work.actor, reference: row.key, at: new Date(),
      detail: { sourceId: row.sourceId, orderId: row.orderId, paymentId: row.paymentId, eventId: stored.eventId } }, { session });
    return { action };
  });
  log.info({ jobId: work._id, eventId: stored.eventId, gateway: stored.gateway, orderId: row.orderId, paymentId: row.paymentId, action: result.action },
    "Webhook outcome committed");
  return result;
}
