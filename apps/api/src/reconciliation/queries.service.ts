import { BadRequestException, NotFoundException } from "@nestjs/common";
import { mongo } from "mongoose";
import { z } from "zod";
import { checked, sum } from "../../../../packages/shared/src/money";
import { collections, StoredEvidence } from "../database/database.service";
import { cursorCondition, createCursor, decodeCursor } from "./cursors";
export { cursorCondition, createCursor, decodeCursor } from "./cursors";

const day = z.iso.date();
export const range = z.object({ from: day.optional(), to: day.optional() });
export const filterSchema = range.extend({
  cursor: z.string().max(1024).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.enum(["newest", "oldest", "amount"]).default("newest"),
  gateway: z.enum(["razorpay", "cashfree"]).optional(),
  status: z.string().min(1).max(40).optional(),
  code: z.string().min(1).max(100).optional(),
  certainty: z.enum(["exact", "review", "pending"]).optional(),
  stage: z.enum(["orders", "settlements", "bank", "cod", "refunds", "chargebacks"]).optional(),
  min: z.coerce.number().int().safe().optional(), max: z.coerce.number().int().safe().optional(),
  orderId: z.string().min(1).max(128).optional(), paymentId: z.string().min(1).max(128).optional(),
  settlementId: z.string().min(1).max(128).optional(), q: z.string().min(1).max(128).optional(),
}).strict();

export function validated<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException({ message: "Invalid input", issues: result.error.issues.map(issue => ({ path: issue.path, message: issue.message })) });
  return result.data;
}

export type Filters = z.output<typeof filterSchema>;
export const startDate = (date: string) => new Date(date + "T00:00:00+05:30").toISOString();
export const endDate = (date: string) => new Date(date + "T23:59:59.999+05:30").toISOString();

export function dated(f: { from?: string; to?: string }, field = "date") {
  if (f.from && f.to && f.from > f.to) throw new BadRequestException("Start date must precede end date");
  return f.from || f.to ? { [field]: {
    ...(f.from && { $gte: field === "date" ? startDate(f.from) : new Date(startDate(f.from)) }),
    ...(f.to && { $lte: field === "date" ? endDate(f.to) : new Date(endDate(f.to)) }),
  } } : {};
}

export async function paging<T extends mongo.Document>(collection: mongo.Collection<T>, criteria: mongo.Filter<T>,
  f: Filters, dateField: string, amountField?: string, projection?: mongo.Document) {
  const field = f.sort === "amount" && amountField ? amountField : dateField;
  const direction = f.sort === "oldest" ? 1 : -1;
  const position = f.cursor ? decodeCursor(f.cursor, field, direction) : undefined;
  const filter = position ? { $and: [criteria, cursorCondition<T>(field, direction, position)] } as mongo.Filter<T> : criteria;
  const rows = await collection.find(filter, { projection }).sort({ [field]: direction, _id: -1 }).limit(f.limit + 1).toArray();
  const hasMore = rows.length > f.limit;
  const items = rows.slice(0, f.limit);
  const last = items[items.length - 1];
  if (hasMore && !last) throw new Error("Cannot create pagination cursor for an empty page");
  return { items, nextCursor: hasMore ? createCursor(last!, field, direction) : undefined, limit: f.limit };
}

export function matching(f: Filters, amount: string) {
  if (f.min !== undefined && f.max !== undefined && f.min > f.max) throw new BadRequestException("Minimum exceeds maximum");
  return {
    ...dated(f), ...(f.gateway && { gateway: f.gateway }), ...(f.status && { status: f.status }),
    ...(f.orderId && { orderId: f.orderId }), ...(f.paymentId && { paymentId: f.paymentId }),
    ...(f.settlementId && { settlementId: f.settlementId }),
    ...(f.code && { code: f.code }), ...(f.certainty && { certainty: f.certainty }), ...(f.stage && { stage: f.stage }),
    ...(f.min !== undefined || f.max !== undefined ? { [amount]: {
      ...(f.min !== undefined && { $gte: f.min }), ...(f.max !== undefined && { $lte: f.max }),
    } } : {}),
  };
}

export async function visibleEvidence(m: Awaited<ReturnType<typeof collections>>): Promise<mongo.Filter<StoredEvidence>> {
  const imports = await m.work.find({ queue: "csv-import", status: "PROCESSED" }).project<{ _id: string }>({ _id: 1 }).limit(10001).toArray();
  if (imports.length > 10000) throw new Error("Committed import scope exceeds the configured limit");
  return { $or: [{ importId: { $in: imports.map(item => item._id) } }, { source: "signed_webhook" }] };
}

export const canonical = [
  { $addFields: { rank: { $cond: [{ $eq: ["$source", "signed_webhook"] }, 1, 0] } } },
  { $set: { sequence: { $cond: [{ $eq: ["$rank", 1] }, { $multiply: [-1, { $toLong: { $toDate: "$date" } }] }, { $toLong: { $toDate: "$date" } }] } } },
  { $sort: { rank: 1, sequence: 1, sourceId: 1 } },
  { $group: { _id: { kind: "$kind", key: "$key" }, row: { $first: "$$ROOT" } } },
  { $replaceWith: "$row" },
];

export async function dashboard(f: { from?: string; to?: string }) {
  const m = await collections();
  const visible = await visibleEvidence(m);
  const latest = await m.work.findOne({ queue: "reconciliation", status: "PROCESSED" }, { sort: { createdAt: -1 } });
  const reduced = await m.evidence.aggregate<{ _id: { kind: string; gateway?: string; category?: string; status?: string }; total: number; amount: number }>([
    { $match: { ...visible, kind: { $in: ["order", "payment", "refund", "chargeback"] } } },
    ...canonical, { $match: dated(f) },
    { $group: { _id: { kind: "$kind", gateway: "$gateway", category: "$category", status: "$status" },
      total: { $sum: 1 }, amount: { $sum: { $cond: [{ $eq: ["$currency", "INR"] }, "$amount", 0] } } } },
  ], { allowDiskUse: true }).toArray();
  const pieces = (kind: string, status?: string) => reduced.filter(item => item._id.kind === kind && (!status || item._id.status === status));
  const captures = pieces("payment", "SUCCESS");
  const kpis = await m.decisions.aggregate<{ _id: string; count: number; amount: number }>([
    { $match: { runId: latest?._id ?? "", ...dated(f) } },
    { $group: { _id: "$code", count: { $sum: 1 }, amount: { $sum: { $cond: [{ $eq: ["$currency", "INR"] }, "$exposure", 0] } } } },
  ]).toArray();
  const count = (codes: string[]) => sum(kpis.filter(row => codes.includes(row._id)).map(row => row.count));
  const value = (codes: string[]) => sum(kpis.filter(row => codes.includes(row._id)).map(row => row.amount));
  const matched = count(["ORDER_PAYMENT_MATCH", "COD_ORDER_MATCH"]);
  const orders = sum(pieces("order").map(row => row.total));
  const eligible = sum(pieces("order").filter(row => row._id.category !== "none").map(row => row.total));
  const [activity, events, distribution, gatewayMatches, runs, active, failed, unmatched] = await Promise.all([
    m.exceptions.find(dated(f)).sort({ detectedAt: -1, severity: 1 }).limit(8).toArray(),
    m.webhooks.find(dated(f, "createdAt"), { projection: { raw: 0, headers: 0, hash: 0 } }).sort({ createdAt: -1 }).limit(6).toArray(),
    m.decisions.aggregate([{ $match: { runId: latest?._id ?? "", certainty: "review", ...dated(f) } },
      { $group: { _id: "$stage", count: { $sum: 1 } } }, { $sort: { count: -1 } }]).toArray(),
    m.decisions.aggregate([{ $match: { runId: latest?._id ?? "", code: "ORDER_PAYMENT_MATCH", ...dated(f) } },
      { $group: { _id: "$gateway", count: { $sum: 1 } } }]).toArray(),
    m.work.find({ queue: "reconciliation", status: "PROCESSED", ...dated(f, "createdAt") })
      .project({ input: 0 }).sort({ createdAt: -1 }).limit(5).toArray(),
    m.work.countDocuments({ status: { $in: ["RECEIVED", "QUEUED", "PROCESSING", "FAILED"] } }),
    m.work.countDocuments({ status: "DEAD_LETTER" }),
    m.decisions.aggregate<{ total: number }>([
      { $match: { runId: latest?._id ?? "", ...dated(f), code: { $in: ["ORPHAN_PAYMENT", "CURRENCY_MISMATCH",
        "GATEWAY_MISMATCH", "PAYMENT_AMOUNT_MISMATCH", "DUPLICATE_SUCCESSFUL_PAYMENT", "UNEXPECTED_GATEWAY_PAYMENT"] } } },
      { $group: { _id: { gateway: "$gateway", payment: "$paymentId" } } }, { $count: "total" },
    ]).toArray(),
  ]);
  return { orders, paymentVolume: sum(captures.map(row => row.amount)), matched, eligible,
    unmatched: unmatched[0]?.total ?? 0,
    discrepancy: value(["MISSING_BANK_CREDIT", "MISSING_COD_BANK_DEPOSIT", "BANK_AMOUNT_MISMATCH", "COD_BANK_AMOUNT_MISMATCH", "UNEXPECTED_BANK_CREDIT"]),
    pendingSettlements: count(["SETTLEMENT_PENDING", "MISSING_SETTLEMENT"]),
    refunds: sum(pieces("refund", "processed").map(row => row.amount)), chargebacks: sum(pieces("chargeback").map(row => row.amount)),
    codPending: value(["MISSING_COD_REMITTANCE", "COD_REMITTANCE_PENDING"]), activity, events, distribution, runs, active, failed,
    gateway: captures.map(row => ({ name: row._id.gateway, captures: row.total, volume: checked(row.amount),
      matched: gatewayMatches.find(match => match._id === row._id.gateway)?.count ?? 0 })),
    latest: latest?.result ?? null,
  };
}

export async function trends(f: { from?: string; to?: string }) {
  const m = await collections();
  const rows = await m.evidence.aggregate<{ _id: string; volume: number; settlements: number }>([
    { $match: { ...(await visibleEvidence(m)), kind: { $in: ["payment", "settlement"] } } },
    ...canonical, { $match: { ...dated(f), currency: "INR", $or: [{ kind: "settlement" }, { kind: "payment", status: "SUCCESS" }] } },
    { $group: { _id: { $dateToString: { date: { $toDate: "$date" }, format: "%Y-%m-%d", timezone: "Asia/Kolkata" } },
      volume: { $sum: { $cond: [{ $eq: ["$kind", "payment"] }, "$amount", 0] } },
      settlements: { $sum: { $cond: [{ $eq: ["$kind", "settlement"] },
        { $subtract: ["$amount", { $add: [{ $ifNull: ["$fee", 0] }, { $ifNull: ["$tax", 0] }] }] }, 0] } },
    } }, { $sort: { _id: -1 } }, { $limit: 120 }, { $sort: { _id: 1 } },
  ], { allowDiskUse: true }).toArray();
  return rows.map(row => ({ date: row._id, volume: checked(row.volume), settlements: checked(row.settlements) }));
}

export async function transactionDetail(id: string) {
  const m = await collections();
  const visible = await visibleEvidence(m);
  const selected = await m.evidence.findOne({ $and: [visible, { $or: [{ _id: id }, { kind: "payment", key: id }] }] });
  if (!selected) throw new NotFoundException("Transaction evidence not found");
  const linked = async (filters: mongo.Filter<StoredEvidence>[]) => filters.length
    ? m.evidence.find({ $and: [visible, { $or: filters }] }).limit(100).toArray() : [];
  const origin = selected.kind === "settlement" ? await linked([{
    kind: selected.category === "adjustment" ? "chargeback" : selected.category === "refund" ? "refund" : "payment",
    gateway: selected.gateway, id: selected.entity,
  }]) : [selected];
  const attempts = await linked(origin.filter(row => row.paymentId).map(row => ({
    kind: "payment", gateway: row.gateway, id: row.paymentId,
  })));
  const orderIds = [...new Set([...origin, ...attempts].flatMap(row => row.orderId ? [row.orderId] : []))];
  const orders = await linked(orderIds.map(orderId => ({ orderId })));
  const relatedPayments = [...attempts, ...orders.filter(row => row.kind === "payment")];
  const adjustments = await linked(relatedPayments.map(row => ({
    kind: { $in: ["refund", "chargeback"] }, gateway: row.gateway, paymentId: row.id,
  })));
  const batch = selected.kind === "bank" && selected.ref
    ? await linked([{ ref: selected.ref, kind: selected.category === "cod" ? "cod" : "settlement" }]) : [];
  const evidence = [...new Map([selected, ...origin, ...attempts, ...orders, ...adjustments, ...batch].map(row => [row._id, row])).values()];
  const allocationScope = evidence.filter(row => ["payment", "refund", "chargeback"].includes(row.kind)).map(row => ({
    gateway: row.gateway, entity: row.id, category: row.kind === "chargeback" ? "adjustment" : row.kind,
  }));
  const allocations = allocationScope.length ? await m.evidence.find({ $and: [visible, { kind: "settlement", $or: allocationScope }] }).limit(100).toArray() : [];
  const refs = [...new Set([...evidence, ...allocations].flatMap(row => row.ref ? [row.ref] : []))];
  const bank = await m.evidence.find({ $and: [visible, { kind: "bank", ref: { $in: refs } }] }).limit(100).toArray();
  const keys = [...new Set(evidence.map(row => row.key))];
  const sources = [...evidence, ...allocations].map(row => row.sourceId);
  const latest = await m.work.findOne({ queue: "reconciliation", status: "PROCESSED" }, { sort: { createdAt: -1 } });
  const exceptions = await m.exceptions.find({ sourceIds: { $in: sources } }).limit(100).toArray();
  const [decisions, journals, audit, webhooks, projections] = await Promise.all([
    m.decisions.find({ runId: latest?._id ?? "", sourceIds: { $in: sources } }).limit(100).toArray(),
    m.journals.find({ source: { $in: keys } }).sort({ at: -1 }).limit(100).toArray(),
    m.audit.find({ reference: { $in: [...keys, ...exceptions.map(row => row._id)] } }).sort({ at: -1 }).limit(100).toArray(),
    m.webhooks.find({ orderId: { $in: orderIds } },
      { projection: { raw: 0, hash: 0, headers: 0 } }).sort({ createdAt: -1 }).limit(100).toArray(),
    m.projections.find({ _id: { $in: keys } }, { projection: { _id: 1, status: 1, amount: 1, refunded: 1, reserved: 1 } }).limit(100).toArray(),
  ]);
  return { selected, evidence: [...new Map([...evidence, ...allocations, ...bank].map(row => [row._id, row])).values()],
    decisions, exceptions, journals, audit, webhooks, projections };
}

