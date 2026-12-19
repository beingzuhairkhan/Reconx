import "dotenv/config";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { Readable } from "node:stream";
import { test } from "node:test";
import { csvCell } from "../packages/shared/src/csv";
import { money, rupees, sum } from "../packages/shared/src/money";
import { reconcile } from "../packages/shared/src/reconcile";
import { Evidence, headers, readCsv, timestamp } from "../packages/shared/src/source";
import { parseEvent, parseWebhookBody, verify } from "../packages/shared/src/webhook";

test("Money parses as exact paise and rejects ambiguity or overflow", () => {
  assert.equal(money("999.50"), 99950);
  assert.equal(money("-0.09"), -9);
  assert.equal(money("105", "paise"), 105);
  assert.equal(rupees(-9), "-0.09");
  assert.throws(() => money("3.012"));
  assert.throws(() => money("5e2"));
  assert.throws(() => sum([Number.MAX_SAFE_INTEGER, 1]));
  assert.ok(csvCell("\u0000 =HYPERLINK(\"x\")").includes("'"));
  assert.throws(() => timestamp("2026-02-31T12:00:00+05:30"));
  assert.throws(() => timestamp("2026-11-01T24:00:00+05:30"));
});

test("CSV keeps source IDs and rejected row text through streaming", async () => {
  const text = headers.cashfree_payments + "\r\n001,00009,1.50,INR,SUCCESS,upi,01-11-2026 00:01:00,0.10,0.02\r\n"
    + "002,00010,-1.00,INR,SUCCESS,upi,01-11-2026 00:02:00,0,0\r\n003,wrong-column-count\r\n";
  const rows = [];
  for await (const row of readCsv(Readable.from([text.slice(0, 100), text.slice(100)]), "cashfree_payments", "test-file")) rows.push(row);
  assert.equal(rows.length, 3);
  assert.ok("evidence" in rows[0]);
  assert.equal(rows[0].evidence.orderId, "00009");
  assert.equal(rows[0].evidence.id, "001");
  assert.equal(rows[0].evidence.amount, 150);
  assert.equal(rows[0].evidence.line, 2);
  assert.ok("error" in rows[1] && rows[1].raw.includes("-1.00"));
  assert.ok("error" in rows[2] && rows[2].error.includes("Column count"));
  await assert.rejects(readCsv(Readable.from([headers.cashfree_payments + ",unexpected\n"]), "cashfree_payments", "test-file").next(), /Unexpected CSV headers/);
});

test("Webhook HMAC binds raw bytes, identity data and amount precision", () => {
  const secret = "a-testing-webhook-secret";
  const raw = Buffer.from('{"id":"evt1","type":"payment.captured","created_at":"2026-11-01T00:00:00+05:30","data":{"gateway":"razorpay","order_id":"001","payment_id":"001","amount":1.01}}');
  const sig = createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verify(raw, sig, secret), true);
  assert.equal(verify(Buffer.concat([raw, Buffer.from("\n")]), sig, secret), false);
  assert.equal(verify(raw, "x".repeat(64), secret), false);
  const envelope = JSON.parse(raw.toString());
  assert.equal(parseEvent(envelope).data.payment_id, "001");
  assert.equal(parseWebhookBody(raw.toString()).amountPaise, 101);
  assert.throws(() => parseWebhookBody(raw.toString().replace("1.01", "1.01000000000000001")));
  assert.throws(() => parseEvent({ ...envelope, type: "refund.processed" }), /Missing refund ID/);
  assert.throws(() => parseEvent({ ...envelope, data: { ...envelope.data, amount: 1.012 } }));
});

let index = 0;
function evidence(fields: Partial<Evidence> & Pick<Evidence, "kind" | "key">): Evidence {
  index++;
  return { sourceId: "fixture:" + index, source: "store_orders", line: index, raw: { test: String(index) }, id: fields.key,
    date: "2026-11-02T00:00:00.000Z", currency: "INR", amount: 10000, ...fields };
}

test("Reconciliation requires references and preserves INR cash identity with grouped deposits", () => {
  const payout = (id: string, ref: string, amount: number, fee = 0, tax = 0) =>
    evidence({ kind: "settlement", key: id, ref, amount, fee, tax, gateway: "razorpay", category: "payment", entity: id });
  const bank = (key: string, ref: string, amount: number) => evidence({ kind: "bank", key, ref, amount, category: "gateway" });
  const rows = [payout("s1", "same-ref", 10000, 200, 36), payout("s2", "same-ref", 9000, 180, 32),
    bank("b1", "same-ref", 18552), payout("s3", "required", 1000), bank("b2", "different", 1000),
    payout("s4", "duplicate-credit", 8000), bank("b3", "duplicate-credit", 4000), bank("b4", "duplicate-credit", 4000)];
  const result = reconcile(rows);
  assert.equal(result.decisions.filter(item => item.code === "BANK_TRANSFER_MATCH").length, 1);
  assert.ok(result.exceptions.some(item => item.code === "DUPLICATE_BANK_CREDIT"));
  assert.ok(result.exceptions.some(item => item.code === "MISSING_BANK_CREDIT" && item.expected === 1000));
  assert.ok(result.exceptions.some(item => item.code === "UNEXPECTED_BANK_CREDIT" && item.actual === 1000));
  const { cashExpected, cashReceived, cashInTransit, cashMissing, cashOverage, cashUnallocated } = result.summary;
  assert.equal(cashExpected, cashReceived + cashInTransit + cashMissing - cashOverage + cashUnallocated);
  assert.deepEqual(reconcile([...rows].reverse()), result);
});

test("Gateway-local IDs, currency, partial settlement, conflicting refunds and delivered COD stay independent", () => {
  const order = evidence({ kind: "order", key: "o1", orderId: "o1", category: "prepaid", gateway: "razorpay", status: "paid" });
  const payment = evidence({ kind: "payment", key: "razorpay:shared", id: "shared", paymentId: "shared", gateway: "razorpay",
    orderId: "o1", status: "SUCCESS", fee: 200, tax: 36 });
  const other = evidence({ kind: "payment", key: "cashfree:shared", id: "shared", paymentId: "shared", gateway: "cashfree",
    orderId: "o1", status: "SUCCESS", currency: "USD" });
  const allocation = evidence({ kind: "settlement", key: "s1", gateway: "razorpay", entity: "shared", category: "payment",
    ref: "UTR-EXAMPLE", amount: 7000, fee: 236, tax: 0 });
  const refund = evidence({ kind: "refund", key: "r1", gateway: "razorpay", paymentId: "shared", orderId: "o1", amount: 10001, status: "processed" });
  const cod = evidence({ kind: "order", key: "cod1", orderId: "cod1", category: "cod", delivered: "2026-11-02T00:00:00.000Z" });
  const codes = reconcile([order, payment, other, allocation, refund, cod], "2026-11-29T00:00:00.000Z").exceptions.map(row => row.code);
  for (const code of ["DUPLICATE_SUCCESSFUL_PAYMENT", "PARTIAL_SETTLEMENT", "SETTLEMENT_FEE_MISMATCH", "REFUND_EXCEEDS_CAPTURE", "MISSING_COD_REMITTANCE"]) {
    assert.ok(codes.includes(code), code);
  }
  assert.ok(!codes.includes("DUPLICATE_PAYMENT_RECORD"));
  assert.ok(reconcile([order, other]).exceptions.some(row => row.code === "CURRENCY_MISMATCH"));
});

test("Repeated file exports do not hide repeated rows within a single import", () => {
  const first = evidence({ kind: "payment", key: "razorpay:p", gateway: "razorpay", status: "SUCCESS" });
  const sameRow = { ...first, sourceId: "other-file:2", line: 2 };
  assert.ok(!reconcile([first, sameRow]).exceptions.some(row => row.code === "DUPLICATE_PAYMENT_RECORD"));
  const duplicateLine = { ...first, sourceId: "fixture:100", line: 100 };
  assert.ok(reconcile([first, sameRow, duplicateLine]).exceptions.some(row => row.code === "DUPLICATE_PAYMENT_RECORD"));
});

test("Only completed refunds for the extra capture reduce the duplicate balance", () => {
  const order = evidence({ kind: "order", key: "sale", orderId: "sale", category: "prepaid", gateway: "razorpay", status: "paid" });
  const paid = (id: string) => evidence({ kind: "payment", key: "razorpay:" + id, id, orderId: order.id,
    paymentId: id, gateway: order.gateway, status: "SUCCESS" });
  const primary = paid("a");
  const extra = paid("b");
  const refund = evidence({ kind: "refund", key: "razorpay:r1", id: "r1", orderId: order.id,
    paymentId: extra.id, gateway: order.gateway, status: "processed" });
  const duplicate = (row: Evidence) => reconcile([order, primary, extra, row]).exceptions.find(
    issue => issue.code === "DUPLICATE_SUCCESSFUL_PAYMENT")!;
  assert.equal(duplicate({ ...refund, status: "failed" }).exposure, extra.amount);
  assert.equal(duplicate({ ...refund, paymentId: primary.id }).exposure, extra.amount);
  assert.equal(duplicate({ ...refund, amount: 4200 }).exposure, 5800);
  assert.equal(duplicate(refund).exposure, 0);
  assert.equal(duplicate(refund).id, duplicate({ ...refund, status: "failed" }).id);
  assert.equal(duplicate(refund).actual, extra.amount);
  assert.match(duplicate(refund).explanation, /fully refunded/);
  const refunded = { ...order, status: "refunded" };
  assert.ok(reconcile([refunded, primary]).exceptions.some(issue => issue.code === "MISSING_REFUND"));
  assert.ok(reconcile([refunded, extra, { ...refund, amount: 4200 }]).exceptions.some(issue => issue.code === "REFUND_STATUS_MISMATCH"));
});

test("Late settlement, wrong dispute impact and duplicated courier remittance are reviewable", () => {
  const payment = evidence({ kind: "payment", key: "cashfree:p", id: "p", paymentId: "p", gateway: "cashfree", status: "SUCCESS" });
  const payout = evidence({ kind: "settlement", key: "s", gateway: payment.gateway, ref: "ref", category: "payment", entity: "p",
    date: "2026-11-06T00:00:00.000Z" });
  const credit = evidence({ kind: "bank", key: "b", category: "gateway", ref: "ref", date: "2026-11-09T00:00:00.000Z" });
  const lost = evidence({ kind: "chargeback", key: "cashfree:cb", id: "cb", gateway: payment.gateway, paymentId: "p", status: "lost" });
  const cod = evidence({ kind: "cod", key: "courier:awb", ref: "courier-batch", orderId: "cod", collected: 10000 });
  const duplicate = { ...cod, sourceId: "fixture:9999", line: 9999 };
  const result = reconcile([payment, payout, credit, lost, cod, duplicate], "2026-11-30T00:00:00.000Z");
  for (const code of ["DELAYED_SETTLEMENT", "DELAYED_BANK_CREDIT", "CHARGEBACK_SETTLEMENT_MISMATCH",
    "DUPLICATE_REMITTANCE", "MISSING_COD_BANK_DEPOSIT"]) {
    assert.ok(result.exceptions.some(issue => issue.code === code), code);
  }
  assert.equal(result.summary.cashMissing, cod.amount);
  assert.ok(!reconcile([payment, { ...lost, status: "won" }]).exceptions.some(row => row.stage === "chargebacks"));
});

