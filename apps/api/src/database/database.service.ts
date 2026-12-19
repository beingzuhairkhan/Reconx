import mongoose, { mongo } from "mongoose";
import pino from "pino";
import { config } from "../../../../packages/config/src/env";
import { Decision } from "../../../../packages/shared/src/reconcile";
import { Evidence } from "../../../../packages/shared/src/source";
import { configureModels } from "./models";

export const log = pino({ level: config.LOG_LEVEL, redact: ["password", "token", "authorization", "cookie", "raw", "signature"] });
export const jobs = ["webhook-processing", "csv-import", "reconciliation", "settlement-processing", "refund-processing", "notification", "report-generation"] as const;
export type QueueName = typeof jobs[number];
export type JobState = "RECEIVED" | "QUEUED" | "PROCESSING" | "PROCESSED" | "FAILED" | "DEAD_LETTER";
export type Role = "admin" | "analyst";
export type User = { _id: string; email: string; role: Role; passwordHash: string; createdAt: Date };
export type Work = {
  _id: string; queue: QueueName; actor: string; input: Record<string, unknown>; status: JobState; createdAt: Date;
  updatedAt: Date; progress: number; attempts?: number; error?: string; result?: unknown; dispatchAfter: Date;
};
export type StoredEvidence = Evidence & { _id: string; importId?: string; createdAt: Date };
export type Webhook = {
  _id: string; eventId: string; gateway: string; raw: string; hash: string; createdAt: Date;
  headers: { eventId: string; signature: string; contentType: string }; paymentId: string; orderId: string;
};
export type Projection = {
  _id: string; id: string; gateway: string; orderId?: string; currency: string; amount: number;
  refunded: number; reserved?: number; status: "FAILED" | "SUCCESS" | "PARTIALLY_REFUNDED" | "REFUNDED";
  eventAt: string; updatedAt: Date; createdAt: Date;
};
export type Investigation = Decision & {
  _id: string; status: "OPEN" | "INVESTIGATING" | "RESOLVED" | "IGNORED"; note?: string;
  detectedAt: Date; updatedAt: Date; lastRunId: string; lastSeenAt: Date;
};
export type Audit = { _id: string; action: string; actor: string; reference: string; at: Date; detail?: Record<string, unknown> };
export type Line = { account: string; side: "debit" | "credit"; amount: number };
export type Journal = { _id: string; type: string; currency: string; source: string; actor: string; at: Date; lines: Line[]; reversalOf?: string };

let connection: Promise<mongoose.Connection> | undefined;
let models: ReturnType<typeof configureModels> | undefined;

export async function database() {
  connection ??= mongoose.createConnection(config.MONGODB_URI, { maxPoolSize: 24, serverSelectionTimeoutMS: 5000 }).asPromise();
  return (await connection).db!;
}

export async function collections() {
  const db = await database();
  models ??= configureModels(await connection!);
  return {
    db,
    models,
    users: db.collection<User>("users"),
    sessions: db.collection<{ _id: string; userId: string; expires: Date }>("refresh_sessions"),
    evidence: db.collection<StoredEvidence>("source_evidence"),
    webhooks: db.collection<Webhook>("webhook_events"),
    projections: db.collection<Projection>("payments"),
    refunds: db.collection<{ _id: string; paymentKey: string; amount: number; createdAt: Date;
      type: "confirmed" | "requested"; outcome?: "processed" | "failed"; completedAt?: Date }>("financial_refunds"),
    work: db.collection<Work>("jobs"),
    admission: db.collection<{ _id: QueueName; active: number }>("queue_admission"),
    workers: db.collection<{ _id: string; seenAt: Date }>("worker_heartbeats"),
    decisions: db.collection<Decision & { _id: string; runId: string; recordedAt: Date }>("reconciliation_matches"),
    exceptions: db.collection<Investigation>("reconciliation_exceptions"),
    journals: db.collection<Journal>("ledger_journals"),
    accounts: db.collection<{ _id: string; name: string; currency: string }>("ledger_accounts"),
    audit: db.collection<Audit>("audit_log"),
    rejects: db.collection<{ _id: string; workId: string; line: number; raw: string; error: string }>("import_rejections"),
  };
}

export async function initializeDatabase() {
  const m = await collections();
  const topology = await m.db.admin().command({ hello: 1 });
  if (!topology.setName && topology.msg !== "isdbgrid") throw new Error("MongoDB must support multi-document transactions");
  await Promise.all([
    m.users.createIndex({ email: 1 }, { unique: true }),
    m.sessions.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
    m.evidence.createIndex({ kind: 1, date: -1, _id: -1 }),
    m.evidence.createIndex({ kind: 1, key: 1 }),
    m.evidence.createIndex({ orderId: 1, date: -1 }),
    m.evidence.createIndex({ gateway: 1, paymentId: 1, date: -1 }),
    m.evidence.createIndex({ kind: 1, gateway: 1, entity: 1, category: 1 }),
    m.evidence.createIndex({ kind: 1, ref: 1 }),
    m.evidence.createIndex({ importId: 1 }),
    m.webhooks.createIndex({ gateway: 1, eventId: 1 }, { unique: true }),
    m.webhooks.createIndex({ gateway: 1, paymentId: 1, createdAt: -1 }),
    m.webhooks.createIndex({ orderId: 1, createdAt: -1 }),
    m.projections.createIndex({ gateway: 1, id: 1 }, { unique: true }),
    m.work.createIndex({ queue: 1, createdAt: -1 }),
    m.work.createIndex({ queue: 1, status: 1, dispatchAfter: 1 }),
    m.work.createIndex({ queue: 1, status: 1, updatedAt: -1, _id: -1 }),
    m.workers.createIndex({ seenAt: 1 }, { expireAfterSeconds: 60 }),
    m.decisions.createIndex({ runId: 1, stage: 1, certainty: 1, date: -1 }),
    m.decisions.createIndex({ runId: 1, sourceIds: 1 }),
    m.exceptions.createIndex({ sourceIds: 1 }),
    m.exceptions.createIndex({ status: 1, detectedAt: -1 }),
    m.exceptions.createIndex({ orderId: 1, detectedAt: -1 }),
    m.journals.createIndex({ source: 1, at: -1 }),
    m.journals.createIndex({ reversalOf: 1 }, { unique: true, sparse: true }),
    m.audit.createIndex({ at: -1 }),
    m.audit.createIndex({ reference: 1, at: -1 }),
    m.rejects.createIndex({ workId: 1, line: 1 }),
  ]);
  for (const name of jobs) await m.admission.updateOne({ _id: name }, { $setOnInsert: { active: 0 } }, { upsert: true });
  for (const [id, name] of Object.entries({
    gateway_receivable: "Gateway receivable", order_receipts: "Order receipts",
    customer_refunds: "Customer refunds", bank: "Bank", gateway_fees: "Gateway fees", input_gst: "Input GST",
  })) await m.accounts.updateOne({ _id: id }, { $setOnInsert: { name, currency: "INR" } }, { upsert: true });
}

export async function closeDatabase() {
  const instance = await connection;
  connection = undefined;
  models = undefined;
  await instance?.close();
}

export async function transaction<T>(operation: (session: mongo.ClientSession) => Promise<T>): Promise<T> {
  await database();
  return (await connection!).transaction(operation, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
}

export const duplicate = (error: unknown) => error instanceof mongo.MongoServerError && error.code === 11000;
