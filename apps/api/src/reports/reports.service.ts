import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { mongo } from "mongoose";
import { NotFoundException, StreamableFile } from "@nestjs/common";
import { csvLine } from "../../../../packages/shared/src/csv";
import { rupees } from "../../../../packages/shared/src/money";
import { collections, Work } from "../database/database.service";
import { canonical, visibleEvidence } from "../reconciliation/queries.service";

export const reportTypes = ["summary", "unmatched", "settlements", "bank", "refunds", "chargebacks", "cod", "ledger", "exceptions"] as const;
export type ReportType = typeof reportTypes[number];

function file(name: string, iterator: AsyncGenerator<string>) {
  return new StreamableFile(Readable.from(iterator), { type: "text/csv; charset=utf-8", disposition: 'attachment; filename="' + name + '.csv"' });
}

export async function report(type: ReportType, runId?: string) {
  const m = await collections();
  const run = await m.work.findOne({ queue: "reconciliation", status: "PROCESSED", ...(runId && { _id: runId }) }, { sort: { createdAt: -1 } });
  if (runId && !run) throw new NotFoundException("Completed run not found");
  const visible = await visibleEvidence(m);
  async function* rows() {
    if (type === "ledger") {
      yield csvLine(["journal_id", "type", "source", "posted_at", "currency", "account", "side", "amount_paise"]);
      const cursor = m.journals.find().sort({ at: 1 });
      try {
        for await (const journal of cursor) for (const line of journal.lines) {
          yield csvLine([journal._id, journal.type, journal.source, journal.at.toISOString(), journal.currency, line.account, line.side, line.amount]);
        }
      } finally { await cursor.close(); }
      return;
    }
    if (type === "summary") {
      yield csvLine(["metric", "value"]);
      for (const [key, value] of Object.entries((run?.result ?? {}) as Record<string, unknown>)) {
        yield csvLine([key, typeof value === "object" ? JSON.stringify(value) : value]);
      }
      return;
    }
    if (type === "refunds" || type === "chargebacks" || type === "cod") {
      yield csvLine(["id", "order_id", "payment_id", "gateway", "transfer_reference", "date", "status", "currency", "amount_paise"]);
      const kind = type === "refunds" ? "refund" : type === "chargebacks" ? "chargeback" : "cod";
      const cursor = m.evidence.aggregate([
        { $match: { ...visible, kind } }, { $project: { raw: 0 } }, ...canonical, { $sort: { date: 1, _id: 1 } },
      ], { allowDiskUse: true });
      try {
        for await (const row of cursor) yield csvLine([row.id, row.orderId, row.paymentId, row.gateway, row.ref, row.date, row.status, row.currency, row.amount]);
      } finally { await cursor.close(); }
      return;
    }
    yield csvLine(["issue_type", "order_id", "payment_id", "amount", "explanation"]);
    const stage = { unmatched: "orders", settlements: "settlements", bank: "bank", exceptions: undefined }[type];
    const cursor = m.decisions.find({ runId: run?._id ?? "", certainty: "review",
      ...(stage && { stage: stage as "orders" | "settlements" | "bank" }) }).sort({ date: 1, id: 1 });
    try {
      for await (const row of cursor) yield csvLine([row.code, row.orderId, row.paymentId ?? row.settlementId, rupees(row.exposure || Math.abs(row.actual)), row.explanation]);
    } finally { await cursor.close(); }
  }
  return file(type === "exceptions" ? "exceptions" : "reconx-" + type, rows());
}

export async function generateReport(work: Work, signal: AbortSignal) {
  const { db } = await collections();
  const type = work.input.type as ReportType;
  const bucket = new mongo.GridFSBucket(db, { bucketName: "report_files" });
  const existing = await bucket.find({ filename: work._id }).limit(1).next();
  if (existing) return { type, fileId: existing._id.toHexString(), bytes: existing.length };
  const csv = await report(type, work.input.runId as string | undefined);
  const upload = bucket.openUploadStream(work._id);
  try {
    await pipeline(csv.getStream(), upload, { signal });
  } catch (error) {
    await db.collection("report_files.chunks").deleteMany({ files_id: upload.id });
    throw error;
  }
  return { type, fileId: upload.id.toHexString(), bytes: upload.gridFSFile?.length };
}

export async function downloadGenerated(work: Work) {
  const { db } = await collections();
  const { fileId, type } = work.result as { fileId?: string; type: ReportType };
  if (!fileId) return report(type, work.input.runId as string | undefined);
  const bucket = new mongo.GridFSBucket(db, { bucketName: "report_files" });
  return new StreamableFile(bucket.openDownloadStream(new mongo.ObjectId(fileId)), {
    type: "text/csv; charset=utf-8", disposition: 'attachment; filename="' + type + '.csv"',
  });
}

export async function rejectedReport(id: string) {
  const m = await collections();
  if (!await m.work.findOne({ _id: id, queue: "csv-import" })) throw new NotFoundException("Import not found");
  async function* rows() {
    yield csvLine(["line", "error", "raw"]);
    const cursor = m.rejects.find({ workId: id }).sort({ line: 1 });
    try {
      for await (const row of cursor) yield csvLine([row.line, row.error, row.raw]);
    } finally { await cursor.close(); }
  }
  return file("rejected-rows", rows());
}

