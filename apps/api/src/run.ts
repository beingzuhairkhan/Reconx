import { config } from "../../../packages/config/src/env";
import { reconcile } from "../../../packages/shared/src/reconcile";
import { checked, sum } from "../../../packages/shared/src/money";
import { collections, log, Work } from "./database";
import { Progress } from "./ingestion";
import { schedule } from "./queue";

// Rechecking durable completion times also handles a restart during the quiet period.
export async function reconcileAfterWebhooks() {
  if (!config.RECONCILE_IDLE_SECONDS) return;
  const m = await collections();
  const latest = await m.work.findOne({ queue: "webhook-processing", status: "PROCESSED" },
    { sort: { updatedAt: -1, _id: -1 }, projection: { updatedAt: 1 } });
  if (!latest || Date.now() - latest.updatedAt.getTime() < config.RECONCILE_IDLE_SECONDS * 1000) return;
  const run = await m.work.findOne({ queue: "reconciliation", createdAt: { $gte: latest.updatedAt },
    "input.asOf": { $exists: false } }, { projection: { _id: 1 } });
  if (run) return;
  if (await m.admission.findOne({ _id: { $in: ["webhook-processing", "csv-import", "reconciliation"] }, active: { $gt: 0 } })) return;
  await schedule("reconciliation", "worker", { trigger: "signed_webhooks" }, "live-" + latest._id);
}

export async function inspectSettlementImport(work: Work, signal: AbortSignal) {
  const m = await collections();
  signal.throwIfAborted();
  const totals = await m.evidence.aggregate<{ _id: string; gross: number; fees: number; gst: number; allocations: number; batches: number }>([
    { $match: { importId: String(work.input.importId), kind: "settlement" } },
    { $group: { _id: { gateway: "$gateway", batch: "$id" }, gross: { $sum: "$amount" },
      fees: { $sum: "$fee" }, gst: { $sum: "$tax" }, allocations: { $sum: 1 } } },
    { $group: { _id: "$_id.gateway", gross: { $sum: "$gross" }, fees: { $sum: "$fees" },
      gst: { $sum: "$gst" }, allocations: { $sum: "$allocations" }, batches: { $sum: 1 } } },
  ], { maxTimeMS: config.JOB_TIMEOUT_MS }).toArray();
  signal.throwIfAborted();
  return totals.map(row => ({ gateway: row._id, allocations: row.allocations, batches: row.batches,
    grossPaise: checked(row.gross), feePaise: checked(row.fees), gstPaise: checked(row.gst),
    netPaise: sum([row.gross, -row.fees, -row.gst]),
  }));
}

export async function reconcileRun(work: Work, progress: Progress, signal: AbortSignal) {
  const m = await collections();
  const start = Date.now();
  const imports = await m.work.find({ queue: "csv-import", status: "PROCESSED", updatedAt: { $lte: work.createdAt } })
    .project<{ _id: string }>({ _id: 1 }).limit(10001).toArray();
  if (imports.length > 10000) throw new Error("Too many committed imports for this run");
  const asOf = typeof work.input.asOf === "string" ? work.input.asOf : undefined;
  const rows = await m.evidence.find({
    createdAt: { $lte: work.createdAt },
    $or: [{ importId: { $in: imports.map(item => item._id) } }, { source: "signed_webhook" }],
    ...(asOf && { date: { $lte: asOf } }),
  }).limit(config.RECONCILIATION_MAX_ROWS + 1).toArray();
  if (rows.length > config.RECONCILIATION_MAX_ROWS) throw new Error("Reconciliation exceeds the configured evidence limit");
  const result = reconcile(rows, asOf);
  await progress(30);
  for (let i = 0; i < result.decisions.length; i += 500) {
    signal.throwIfAborted();
    const batch = result.decisions.slice(i, i + 500);
    await m.decisions.bulkWrite(batch.map(row => ({ updateOne: { filter: { _id: work._id + "-" + row.id },
      update: { $setOnInsert: { ...row, runId: work._id, recordedAt: work.createdAt } }, upsert: true } })), { ordered: false });
    const issues = batch.filter(row => row.certainty === "review");
    // Refresh finding amounts without resetting investigation notes or overwriting a newer run.
    if (issues.length) await m.exceptions.bulkWrite(issues.map(row => ({ updateOne: {
      filter: { _id: row.id },
      update: [{ $replaceWith: { $cond: [
        { $lte: [{ $ifNull: ["$lastSeenAt", new Date(0)] }, work.createdAt] },
        { $mergeObjects: [
          { $literal: { status: "OPEN", detectedAt: work.createdAt, updatedAt: work.createdAt } },
          "$$ROOT", { $literal: { ...row, lastRunId: work._id, lastSeenAt: work.createdAt } },
        ] }, "$$ROOT",
      ] } }], upsert: true,
    } })), { ordered: false });
    await progress(Math.min(95, 30 + Math.floor(65 * (i + batch.length) / result.decisions.length)));
  }
  for (const row of result.exceptions.filter(row => row.severity === "high")) {
    signal.throwIfAborted();
    try { await schedule("notification", "reconciliation", { exceptionId: row.id, code: row.code }, "alert-" + row.id); }
    catch { log.warn({ exceptionId: row.id }, "Could not schedule discrepancy notification"); }
  }
  return { ...result.summary, durationMs: Date.now() - start };
}

export async function notify(work: Work, signal: AbortSignal) {
  if (!config.SLACK_WEBHOOK_URL) return { delivery: "NOT_CONFIGURED" };
  const response = await fetch(config.SLACK_WEBHOOK_URL, { method: "POST", redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "ReconX high-severity exception: " + work.input.code + " (" + work.input.exceptionId + ")" }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  }).catch(() => { throw new Error("Slack endpoint could not be reached"); });
  if (!response.ok) throw new Error("Slack returned HTTP " + response.status);
  return { delivery: "DELIVERED" };
}

