import "dotenv/config";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { test } from "node:test";
import { config } from "../packages/config/src/env";
import { headers } from "../packages/shared/src/source";
import { closeDatabase, collections, transaction } from "../apps/api/src/database/database.service";
import { journalLines, refundable, validateJournal } from "../apps/api/src/reconciliation/finance.service";

const base = process.env.RECONX_API_URL ?? "http://localhost:" + config.API_PORT;
const ns = "test-" + randomUUID();
let cookie = "";
let refreshCookie = "";
async function request(path: string, options: RequestInit = {}) {
  return fetch(base + "/api/v1/" + path, { ...options, headers: { cookie, ...options.headers as Record<string, string> }, signal: AbortSignal.timeout(15000) });
}
async function json(path: string, value: unknown, method = "POST", extra: Record<string, string> = {}) {
  return request(path, { method, headers: { "content-type": "application/json", ...extra }, body: JSON.stringify(value) });
}
async function job(path: string, terminal = "PROCESSED") {
  const automatic = path.startsWith("reconciliation/runs/live-");
  for (let attempts = 0; attempts < 90 + (automatic ? config.RECONCILE_IDLE_SECONDS * 2 : 0); attempts++) {
    const response = await request(path);
    if (automatic && response.status === 404) { await pause(500); continue; }
    assert.equal(response.status, 200);
    const data = await response.json();
    const state = data.job?.status ?? data.status;
    if (state === terminal) return data;
    if (state === "DEAD_LETTER") assert.fail(JSON.stringify(data));
    await pause(500);
  }
  throw new Error("Job not terminal: " + path);
}
function signed(id: string, type: string, payment: string, amount: number, refundId?: string, seconds = 0) {
  const date = new Date(Date.now() - 60000 + seconds * 1000).toISOString();
  const raw = JSON.stringify({ id, type, created_at: date,
    data: { gateway: "razorpay", payment_id: payment, order_id: ns + "-order", amount, ...(refundId && { refund_id: refundId }) } });
  return { raw, sig: createHmac("sha256", config.WEBHOOK_RAZORPAY_SECRET).update(raw).digest("hex"), id };
}
function deliver(event: ReturnType<typeof signed>, signature = event.sig) {
  return fetch(base + "/webhooks/payments", { method: "POST", headers: { "content-type": "application/json",
    "x-signature": signature, "x-event-id": event.id }, body: event.raw, signal: AbortSignal.timeout(15000) });
}

test("ReconX integration with NestJS, MongoDB replica set and BullMQ", { timeout: 240000 }, async t => {
  t.after(closeDatabase);
  await t.test("health, authorization, login and single-use refresh rotation", async () => {
    assert.equal((await fetch(base + "/health/ready")).status, 200);
    assert.equal((await request("dashboard/overview")).status, 401);
    const response = await json("auth/login", { email: config.ADMIN_EMAIL, password: config.ADMIN_PASSWORD });
    assert.equal(response.status, 200);
    const lines = response.headers.getSetCookie().map(line => line.split(";")[0]);
    cookie = lines.join("; ");
    refreshCookie = lines.find(line => line.startsWith("rx_refresh="))!;
    assert.equal((await request("auth/me")).status, 200);
    const refresh = await request("auth/refresh", { method: "POST", headers: { cookie: refreshCookie } });
    assert.equal(refresh.status, 200);
    assert.equal((await request("auth/refresh", { method: "POST", headers: { cookie: refreshCookie } })).status, 401);
    cookie = refresh.headers.getSetCookie().map(line => line.split(";")[0]).join("; ");
    assert.equal((await json("reconciliation/runs", {}, "POST", { origin: "https://untrusted.example" })).status, 403);
    if (config.ANALYST_EMAIL && config.ANALYST_PASSWORD) {
      const analyst = await json("auth/login", { email: config.ANALYST_EMAIL, password: config.ANALYST_PASSWORD });
      assert.equal(analyst.status, 200);
      assert.equal((await request("imports", { headers: { cookie: analyst.headers.getSetCookie().map(line => line.split(";")[0]).join("; ") } })).status, 403);
    }
  });

  await t.test("rollback and balanced journal rules", async () => {
    const m = await collections();
    await assert.rejects(transaction(async session => {
      await m.audit.insertOne({ _id: ns, action: "ROLLBACK_TEST", actor: "test", at: new Date(), reference: ns }, { session });
      throw new Error("rollback");
    }), /rollback/);
    assert.equal(await m.audit.findOne({ _id: ns }), null);
    assert.doesNotThrow(() => validateJournal(journalLines("bank", "gateway_receivable", 12345)));
    assert.throws(() => validateJournal([{ account: "bank", side: "debit", amount: 10 }, { account: "fee", side: "credit", amount: 9 }]));
    assert.equal(refundable(10000, 1200, 8801), false);
  });

  const payment = ns + "-payment";
  await t.test("duplicate, forged, conflicting and out-of-order deliveries", async () => {
    const capture = signed(ns + "-capture", "payment.captured", payment, 100);
    const refund = signed(ns + "-early", "refund.processed", payment, 25, ns + "-ref-a", 15);
    assert.equal((await deliver(capture, "0".repeat(64))).status, 401);
    const before = await deliver(refund);
    assert.equal(before.status, 202);
    const early = await before.json();
    const m = await collections();
    for (let i = 0; i < 80; i++) {
      const item = await m.work.findOne({ _id: early.id });
      if (item?.status === "FAILED") break;
      await pause(40);
    }
    assert.equal((await m.work.findOne({ _id: early.id }))?.status, "FAILED");
    const deliveries = await Promise.all(Array.from({ length: 6 }, () => deliver(capture)));
    assert.ok(deliveries.every(response => response.status === 202));
    const results = await Promise.all(deliveries.map(response => response.json()));
    assert.equal(results.filter(item => !item.duplicate).length, 1);
    assert.equal((await deliver(signed(capture.id, "payment.captured", payment, 101))).status, 409);
    await job("webhooks/events/" + results[0].id);
    await job("webhooks/events/" + early.id);
    const otherId = await deliver(signed(ns + "-late-failure", "payment.failed", payment, 100, undefined, -10));
    assert.equal(otherId.status, 202);
    const late = await job("webhooks/events/" + (await otherId.json()).id);
    assert.equal(late.job.result.action, "STALE_PAYMENT_EVENT");
    assert.equal(await m.journals.countDocuments({ _id: "capture:razorpay:" + payment }), 1);
    const repeatedRefund = await deliver(signed(ns + "-refund-duplicate", "refund.processed", payment, 25, ns + "-ref-a", 16));
    const duplicateResult = await job("webhooks/events/" + (await repeatedRefund.json()).id);
    assert.equal(duplicateResult.job.result.action, "DUPLICATE_REFUND_EFFECT");
    assert.equal((await m.projections.findOne({ _id: "razorpay:" + payment }))?.refunded, 2500);
  });

  await t.test("concurrent signed refunds and concurrent refund reservations cannot overspend", async () => {
    const outcomes = await Promise.all(["b", "c"].map(tag =>
      deliver(signed(ns + "-extra-" + tag, "refund.processed", payment, 50, ns + "-ref-" + tag, 20))));
    const work = await Promise.all(outcomes.map(async response => job("webhooks/events/" + (await response.json()).id)));
    assert.deepEqual(work.map(row => row.job.result.action).sort(), ["REFUND_LIMIT_EXCEEDED", "REFUND_POSTED"]);
    const m = await collections();
    const current = await m.projections.findOne({ _id: "razorpay:" + payment });
    assert.equal(current?.refunded, 7500);
    const requests = await Promise.all(["d", "e"].map(key => json("refunds", { paymentKey: "razorpay:" + payment, amountPaise: 1500 },
      "POST", { "idempotency-key": ns + key })));
    assert.ok(requests.every(response => response.status === 202));
    const ids = await Promise.all(requests.map(async response => (await response.json())._id));
    const cutoff = Date.now() + 15000;
    let states: string[] = [];
    while (Date.now() < cutoff && states.length < 2) {
      const items = await m.work.find({ _id: { $in: ids }, status: "PROCESSED" }).toArray();
      states = items.map(item => (item.result as { state: string }).state);
      await pause(200);
    }
    assert.deepEqual(states.sort(), ["PENDING_PROVIDER", "REJECTED"]);
    const reserved = await m.refunds.findOne({ paymentKey: "razorpay:" + payment, type: "requested" });
    assert.ok(reserved);
    const conflict = await deliver(signed(ns + "-outside", "refund.processed", payment, 20, ns + "-other", 22));
    const over = await job("webhooks/events/" + (await conflict.json()).id);
    assert.equal(over.job.result.action, "REFUND_LIMIT_EXCEEDED");
    const failed = await deliver(signed(ns + "-release", "refund.failed", payment, 15, reserved._id, 23));
    const release = await job("webhooks/events/" + (await failed.json()).id);
    assert.equal(release.job.result.action, "REFUND_RESERVATION_RELEASED");
    assert.equal((await m.projections.findOne({ _id: "razorpay:" + payment }))?.reserved, 0);
    for (const journal of await m.journals.find({ source: "razorpay:" + payment }).toArray()) validateJournal(journal.lines);
  });

  await t.test("CSV re-import, rejected rows, reconciliation, investigation, drill-down and streaming export", async () => {
    const csv = headers.store_orders + "\n" + ns + "-order,2026-11-01T00:00:00+05:30,test@example.com,100,0,0,100,prepaid,razorpay,paid,fulfilled,pending,,\n"
      + ns + "-bad,bad date,test@example.com,-1,0,0,100,prepaid,razorpay,paid,unfulfilled,pending,,\n";
    const send = () => request("imports?source=store_orders", { method: "POST", headers: { "content-type": "text/csv" }, body: csv });
    const first = await send();
    assert.equal(first.status, 202);
    const id = (await first.json())._id;
    const imported = await job("imports/" + id);
    assert.equal(imported.result.accepted, 1);
    assert.equal(imported.result.rejected, 1);
    const second = await send();
    assert.equal((await second.json())._id, id);
    assert.match(await (await request("imports/" + id + "/errors")).text(), /Negative order subtotal/);
    const run = async () => {
      const response = await json("reconciliation/runs", {});
      assert.equal(response.status, 202);
      return job("reconciliation/runs/" + (await response.json())._id);
    };
    const firstRun = await run();
    const secondRun = await run();
    assert.equal(firstRun.result.unmatched, secondRun.result.unmatched);
    const list = await request("reconciliation/exceptions?paymentId=" + encodeURIComponent(payment));
    assert.equal(list.status, 200);
    const exception = (await list.json()).items[0];
    assert.ok(exception);
    assert.equal((await json("reconciliation/exceptions/" + exception._id, { status: "IGNORED" }, "PATCH")).status, 400);
    const update = await json("reconciliation/exceptions/" + exception._id, { status: "INVESTIGATING", note: "Checking payout evidence" }, "PATCH");
    assert.equal(update.status, 200);
    const detail = await request("transactions/" + encodeURIComponent("razorpay:" + payment));
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).journals.length, 3);
    const overview = await request("dashboard/overview");
    assert.equal(overview.status, 200);
    assert.ok((await overview.json()).paymentVolume >= 10000);
    const report = await request("reports/download/exceptions?runId=" + secondRun._id);
    assert.equal(report.status, 200);
    const content = await report.text();
    assert.match(content, /^issue_type,order_id,payment_id,amount,explanation/);
    const generation = await json("reports", { type: "exceptions", runId: secondRun._id });
    assert.equal(generation.status, 202);
    const generated = await job("reports/" + (await generation.json())._id);
    assert.ok(generated.result.fileId);
    assert.equal(await (await request("reports/" + generated._id + "/file")).text(), content);
  });

  await t.test("a later signed refund updates an automatic run and preserves the analyst's work",
    { skip: !config.RECONCILE_IDLE_SECONDS }, async () => {
    const m = await collections();
    const extra = ns + "-extra";
    const updatedFinding = async (delivery: ReturnType<typeof signed>) => {
      const response = await deliver(delivery);
      assert.equal(response.status, 202);
      const { id } = await response.json();
      await job("webhooks/events/" + id);
      const run = await job("reconciliation/runs/live-" + id);
      assert.equal(run.input.trigger, "signed_webhooks");
      const finding = await m.exceptions.findOne({ code: "DUPLICATE_SUCCESSFUL_PAYMENT", paymentId: extra, lastRunId: run._id });
      assert.ok(finding);
      return finding;
    };
    const first = await updatedFinding(signed(ns + "-second-capture", "payment.captured", extra, 100, undefined, 25));
    assert.equal(first.exposure, 10000);
    const update = await json("reconciliation/exceptions/" + first._id, { status: "INVESTIGATING", note: "Check second charge" }, "PATCH");
    assert.equal(update.status, 200);
    const after = await updatedFinding(signed(ns + "-compensated", "refund.processed", extra, 100, ns + "-ref-extra", 30));
    assert.equal(after._id, first._id);
    assert.equal(after.exposure, 0);
    assert.equal(after.status, "INVESTIGATING");
    assert.equal(after.note, "Check second charge");
  });

  await t.test("an unresolved dependency reaches dead letter with its signed evidence intact", async () => {
    const refund = signed(ns + "-dead-letter", "refund.processed", ns + "-absent", 5, ns + "-ref-absent", 15);
    const response = await deliver(refund);
    assert.equal(response.status, 202);
    const { id } = await response.json();
    const stored = await job("webhooks/events/" + id, "DEAD_LETTER");
    assert.equal(stored.job.attempts, 5);
    assert.equal(stored.raw, refund.raw);
    const m = await collections();
    assert.equal(await m.projections.findOne({ _id: "razorpay:" + ns + "-absent" }), null);
    assert.ok(await m.evidence.findOne({ key: "razorpay:" + ns + "-ref-absent" }));
  });
});

