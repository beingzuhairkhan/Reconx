import assert from "node:assert/strict";
import { test } from "node:test";

test("Slack delivery retries only transient failures and formats paise exactly", async () => {
  process.env.MONGODB_URI ??= "mongodb://localhost/reconx";
  process.env.REDIS_URL ??= "redis://localhost:6379";
  process.env.JWT_SECRET ??= "test-access-secret-that-is-long-enough";
  process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret-that-is-long-enough";
  process.env.WEBHOOK_RAZORPAY_SECRET ??= "test-razorpay-secret-long-enough";
  process.env.WEBHOOK_CASHFREE_SECRET ??= "test-cashfree-secret-long-enough";

  const { formatPaiseAsRupees, postSlackWebhook, reconciliationSlackMessage } =
    await import("../apps/api/src/integrations/slack.service");

  let calls = 0;
  const retryWaits: number[] = [];
  const recovered = await postSlackWebhook("https://hooks.slack.com/services/test", "test", async () => {
    calls++;
    return new Response(null, { status: calls < 4 ? 503 : 200 });
  }, async milliseconds => { retryWaits.push(milliseconds); });
  assert.deepEqual(recovered, { delivery: "DELIVERED" });
  assert.equal(calls, 4);
  assert.deepEqual(retryWaits, [1000, 2000, 4000]);

  calls = 0;
  const noRetryWaits: number[] = [];
  const rejected = await postSlackWebhook("https://hooks.slack.com/services/test", "test", async () => {
    calls++;
    return new Response(null, { status: 400 });
  }, async milliseconds => { noRetryWaits.push(milliseconds); });
  assert.equal(rejected.delivery, "FAILED");
  assert.equal(calls, 1);
  assert.deepEqual(noRetryWaits, []);

  calls = 0;
  const networkWaits: number[] = [];
  const unavailable = await postSlackWebhook("https://hooks.slack.com/services/test", "test", async () => {
    calls++;
    throw new Error("offline");
  }, async milliseconds => { networkWaits.push(milliseconds); });
  assert.equal(unavailable.delivery, "FAILED");
  assert.equal(calls, 4);
  assert.deepEqual(networkWaits, [1000, 2000, 4000]);

  assert.equal(formatPaiseAsRupees(7997043), "₹79,970.43");
  assert.match(reconciliationSlackMessage({ orders: 12, matchedOrders: 9, unmatched: 2, cashMissing: 7997043 }), /Dashboard: http/);
});
