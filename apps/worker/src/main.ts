import { Job, Worker } from "bullmq";
import { randomUUID } from "node:crypto";
import { config, redisOptions } from "../../../packages/config/src/env";
import { closeDatabase, collections, initializeDatabase, jobs, log, Work } from "../../api/src/database/database.service";
import { processWebhook } from "../../api/src/reconciliation/finance.service";
import { importCsv } from "../../api/src/imports/imports.service";
import { closeQueues, dispatch, queue, release, schedule } from "../../api/src/queues/queue.service";
import { inspectSettlementImport, notify, reconcileAfterWebhooks, reconcileRun } from "../../api/src/reconciliation/run.service";
import { ReconciliationSlackSummary, reconciliationSlackMessage, sendSlackMessage } from "../../api/src/integrations/slack.service";
import { requestRefund } from "../../api/src/refunds/refunds.service";
import { generateReport } from "../../api/src/reports/reports.service";

async function main() {
  await initializeDatabase();
  const m = await collections();
  const workerId = randomUUID();
  const terminal = async (item: Work, status: "PROCESSED" | "DEAD_LETTER", result?: unknown, error?: string) =>
    release(m, item, { status, result, error, ...(status === "PROCESSED" && { progress: 100 }) });

  let redisWarningLogged = false;
  const workers = jobs.map(name => {
    const worker = new Worker<{ id: string }>(name, async (job: Job<{ id: string }>) => {
      const item = await m.work.findOne({ _id: job.data.id });
      if (!item) throw new Error("Durable job is missing");
      if (item.status === "PROCESSED" || item.status === "DEAD_LETTER") return;
      const signal = AbortSignal.timeout(config.JOB_TIMEOUT_MS);
      const progress = async (percent: number) => {
        signal.throwIfAborted();
        await m.work.updateOne({ _id: item._id }, { $set: { progress: percent, updatedAt: new Date() } });
        await job.updateProgress(percent);
      };
      await m.work.updateOne({ _id: item._id }, { $set: { status: "PROCESSING", updatedAt: new Date() }, $inc: { attempts: 1 } });
      try {
        let result: unknown;
        let slackSummary: ReconciliationSlackSummary | undefined;
        switch (name) {
          case "csv-import": {
            const imported = await importCsv(item, progress, signal);
            if (imported.source.endsWith("_settlements")) {
              await schedule("settlement-processing", item.actor, { importId: item._id }, "totals-" + item._id);
            }
            result = imported;
            break;
          }
          case "webhook-processing": result = await processWebhook(item); break;
          case "reconciliation": {
            const summary = await reconcileRun(item, progress, signal);
            result = summary;
            slackSummary = summary;
            break;
          }
          case "refund-processing": result = await requestRefund(item); break;
          case "notification": result = await notify(item); break;
          case "report-generation": result = await generateReport(item, signal); break;
          case "settlement-processing": result = await inspectSettlementImport(item, signal); break;
        }
        await terminal(item, "PROCESSED", result);
        if (slackSummary) {
          try {
            await sendSlackMessage(reconciliationSlackMessage(slackSummary));
          } catch (error) {
            log.error({ jobId: item._id, reason: error instanceof Error ? error.message : "Unknown error" },
              "Could not send reconciliation summary to Slack");
          }
        }
        log.info({ jobId: item._id, queue: name }, "Job processed");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Processing failed";
        await m.work.updateOne({ _id: item._id }, { $set: { status: "FAILED", error: message, updatedAt: new Date() } });
        log.warn({ jobId: item._id, queue: name, attempt: job.attemptsMade + 1 }, "Job failed");
        throw error;
      }
    }, { connection: redisOptions(true), concurrency: name === "reconciliation" ? 1 : config.JOB_CONCURRENCY,
      maxStalledCount: 2, metrics: { maxDataPoints: 1440 } });
    worker.on("ready", () => { redisWarningLogged = false; });
    worker.on("error", error => {
      if (redisWarningLogged) return;
      redisWarningLogged = true;
      log.warn({ queue: name, reason: error.message }, "Redis unavailable; reconnect attempts are bounded");
    });
    return worker;
  });

  let scanning: Promise<void> | undefined;
  let nextReconciliationCheck = 0;
  let recoverAfter = 0;
  let recoveryWarningLogged = false;
  const recover = () => {
    if (Date.now() < recoverAfter) return;
    scanning ??= (async () => {
      for (const name of jobs) {
        const items = await m.work.find({ queue: name, status: { $in: ["RECEIVED", "QUEUED", "FAILED", "PROCESSING"] },
          dispatchAfter: { $lte: new Date() } }).sort({ dispatchAfter: 1 }).limit(100).toArray();
        for (const item of items) {
          const job = await queue(name).getJob(item._id);
          if (!job) {
            if ((item.attempts ?? 0) >= 5) await terminal(item, "DEAD_LETTER", undefined, item.error ?? "Retry budget exhausted");
            else {
              const dispatched = await dispatch(item);
              if (!dispatched) {
                recoverAfter = Date.now() + 30_000;
                return;
              }
            }
          } else if (await job.getState() === "failed") {
            await terminal(item, "DEAD_LETTER", undefined, job.failedReason);
          }
          await m.work.updateOne({ _id: item._id }, { $set: { dispatchAfter: new Date(Date.now() + 5000) } });
        }
      }
      if (Date.now() >= nextReconciliationCheck) {
        nextReconciliationCheck = Date.now() + 3000;
        await reconcileAfterWebhooks();
      }
      recoveryWarningLogged = false;
    })().catch(error => {
      recoverAfter = Date.now() + 30_000;
      if (recoveryWarningLogged) return;
      recoveryWarningLogged = true;
      log.warn({ reason: error instanceof Error ? error.message : "Queue recovery failed" }, "Queue recovery paused");
    }).finally(() => { scanning = undefined; });
  };
  await Promise.all(workers.map(worker => worker.waitUntilReady()));
  const heartbeat = async () => {
    await m.workers.updateOne({ _id: workerId }, { $set: { seenAt: new Date() } }, { upsert: true });
  };
  await heartbeat();
  log.info("ReconX worker connected to MongoDB and Redis");
  const timer = setInterval(recover, 1000);
  const pulse = setInterval(() => void heartbeat().catch(() => log.warn("Worker heartbeat unavailable")), 5000);
  recover();
  const stop = async () => {
    clearInterval(timer);
    clearInterval(pulse);
    await scanning;
    await Promise.all(workers.map(worker => worker.close()));
    await m.workers.deleteOne({ _id: workerId });
    await closeQueues();
    await closeDatabase();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

main().catch(() => { log.fatal("Worker startup failed"); process.exit(1); });

