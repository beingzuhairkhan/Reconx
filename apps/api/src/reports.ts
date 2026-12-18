import { Readable } from "node:stream";
import { NotFoundException, StreamableFile } from "@nestjs/common";
import { csvLine } from "../../../packages/shared/src/csv";
import { rupees } from "../../../packages/shared/src/money";
import { collections } from "./database";
import { visibleEvidence } from "./queries";

export const reportTypes = ["summary", "unmatched", "settlements", "bank", "refunds", "chargebacks", "cod", "ledger", "exceptions"] as const;
export type ReportType = typeof reportTypes[number];

function file(name: string, iterator: AsyncGenerator<string>) {
  return new StreamableFile(Readable.from(iterator), { type: "text/csv; charset=utf-8", disposition: 'attachment; filename="' + name + '.csv"' });
}

export async function report(type: ReportType, runId?: string) {
  const m = await collections();
  const run = await m.work.findOne({ queue: "reconciliation", status: "PROCESSED", ...(runId && { _id: runId }) }, { sort: { createdAt: -1 } });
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
      const cursor = m.evidence.find({ $and: [visible, { kind: type === "refunds" ? "refund" : type === "chargebacks" ? "chargeback" : "cod" }] }).sort({ date: 1 });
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
      for await (const row of cursor) yield csvLine([row.code, row.orderId, row.paymentId ?? row.settlementId, rupees(row.exposure), row.explanation]);
    } finally { await cursor.close(); }
  }
  return file(type === "exceptions" ? "exceptions" : "reconx-" + type, rows());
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

