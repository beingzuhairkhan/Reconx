import assert from "node:assert/strict";
import { test } from "node:test";

process.env.REDIS_URL = "redis://127.0.0.1:6398";

test("Redis reconnects have a finite retry budget", async () => {
  process.env.MONGODB_URI ??= "mongodb://localhost/reconx";
  process.env.REDIS_URL ??= "redis://localhost:6379";
  process.env.JWT_SECRET ??= "test-access-secret-that-is-long-enough";
  process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret-that-is-long-enough";
  process.env.WEBHOOK_RAZORPAY_SECRET ??= "test-razorpay-secret-long-enough";
  process.env.WEBHOOK_CASHFREE_SECRET ??= "test-cashfree-secret-long-enough";
  const { redisOptions } = await import("../packages/config/src/env");
  const api = redisOptions();
  const worker = redisOptions(true);
  assert.deepEqual([api.retryStrategy(1), api.retryStrategy(2), api.retryStrategy(3), api.retryStrategy(4)],
    [250, 500, 750, null]);
  assert.equal(api.maxRetriesPerRequest, 1);
  assert.equal(api.enableOfflineQueue, false);
  assert.equal(worker.maxRetriesPerRequest, null);
});

test("Redis connection failure stays isolated and eventually reports disconnected", async () => {
  process.env.REDIS_URL = "redis://127.0.0.1:6398";
  const { closeQueues, queue, redisStatus } = await import("../apps/api/src/queues/queue.service");
  queue("webhook-processing");
  assert.equal(redisStatus(), "degraded");
  const deadline = Date.now() + 10_000;
  while (redisStatus() !== "disconnected" && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(redisStatus(), "disconnected");
  await closeQueues();
});
