import { Queue } from "bullmq";
import { randomUUID } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";
import { config, redisOptions } from "../../../../packages/config/src/env";
import { collections, duplicate, log, QueueName, transaction, Work } from "../database/database.service";
import { mongo } from "mongoose";

const queues = new Map<QueueName, Queue<{ id: string }>>();
export type RedisHealth = "connected" | "degraded" | "disconnected";
let redisHealth: RedisHealth = "disconnected";
let redisWarningLogged = false;

function warnRedisOnce(reason: string) {
  if (redisWarningLogged) return;
  redisWarningLogged = true;
  log.warn({ reason }, "Redis unavailable; durable jobs remain in MongoDB");
}

export function queue(name: QueueName) {
  if (!queues.has(name)) {
    redisHealth = "degraded";
    let connectionEnded = false;
    const instance = new Queue<{ id: string }>(name, { connection: redisOptions() });
    instance.on("error", error => {
      redisHealth = connectionEnded ? "disconnected" : "degraded";
      warnRedisOnce(error.message);
    });
    void instance.client.then(client => {
      client.on("ready", () => {
        connectionEnded = false;
        redisHealth = "connected";
        redisWarningLogged = false;
      });
      client.on("close", () => { redisHealth = client.status === "end" ? "disconnected" : "degraded"; });
      client.on("end", () => {
        connectionEnded = true;
        redisHealth = "disconnected";
      });
    }).catch(error => {
      connectionEnded = true;
      redisHealth = "disconnected";
      warnRedisOnce(error instanceof Error ? error.message : "Connection failed");
    });
    queues.set(name, instance);
  }
  return queues.get(name)!;
}

export function redisStatus(): RedisHealth {
  return redisHealth;
}

export async function schedule(name: QueueName, actor: string, input: Work["input"], id = randomUUID() as string): Promise<Work> {
  const m = await collections();
  const now = new Date();
  const item: Work = { _id: id, queue: name, actor, input, status: "RECEIVED", progress: 0, createdAt: now, updatedAt: now, dispatchAfter: now };
  try {
    return await transaction(async session => {
      const previous = await m.work.findOne({ _id: id }, { session });
      if (previous) return previous;
      await admit(m, name, session);
      await m.work.insertOne(item, { session });
      return item;
    });
  } catch (error) {
    if (!duplicate(error)) throw error;
    const prior = await m.work.findOne({ _id: id });
    if (!prior) throw error;
    return prior;
  }
}

export async function admit(m: Awaited<ReturnType<typeof collections>>, name: QueueName, session: mongo.ClientSession) {
  const slot = await m.admission.updateOne({ _id: name, active: { $lt: config.QUEUE_LIMIT } }, { $inc: { active: 1 } }, { session });
  if (!slot.modifiedCount) throw new ServiceUnavailableException("Processing backlog is full. Retry later.");
}

export async function release(m: Awaited<ReturnType<typeof collections>>, item: Work, fields: Partial<Work>) {
  await transaction(async session => {
    const { error, ...state } = fields;
    const updated = await m.work.updateOne({ _id: item._id, status: { $nin: ["PROCESSED", "DEAD_LETTER"] } }, {
      $set: { ...state, ...(error && { error }), updatedAt: new Date() },
      ...(state.status === "PROCESSED" && { $unset: { error: "" } }),
    }, { session, ignoreUndefined: true });
    if (updated.modifiedCount) await m.admission.updateOne({ _id: item.queue }, { $inc: { active: -1 } }, { session });
  });
}

export async function dispatch(item: Work) {
  const { work } = await collections();
  try {
    await queue(item.queue).add("process", { id: item._id }, {
      jobId: item._id, attempts: 5, backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: { age: 86_400, count: 10_000 }, removeOnFail: { age: 604_800, count: 10_000 },
    });
  } catch (error) {
    warnRedisOnce(error instanceof Error ? error.message : "Queue dispatch failed");
    await work.updateOne({ _id: item._id }, { $set: { dispatchAfter: new Date(Date.now() + 30_000) } });
    return false;
  }
  await work.updateOne({ _id: item._id, status: "RECEIVED" }, { $set: { status: "QUEUED", updatedAt: new Date() } });
  return true;
}

export async function closeQueues() {
  const instances = [...queues.values()];
  await Promise.all(instances.map(async instance => {
    try { await instance.close(); }
    catch (error) { warnRedisOnce(error instanceof Error ? error.message : "Redis disconnect failed"); }
  }));
  queues.clear();
}
