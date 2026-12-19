import { config } from "../../../../packages/config/src/env";
import { checked } from "../../../../packages/shared/src/money";
import { log } from "../database/database.service";

const retryDelays = [1000, 2000, 4000] as const;
const pause = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

export type SlackDelivery = { delivery: "DELIVERED" } | { delivery: "NOT_CONFIGURED"; reason: string } |
  { delivery: "FAILED"; reason: string };
export type ReconciliationSlackSummary = {
  orders: number;
  matchedOrders: number;
  unmatched: number;
  cashMissing: number;
};

function failure(reason: string, attempts: number): SlackDelivery {
  log.error({ reason, attempts }, "Slack delivery failed after retries");
  return { delivery: "FAILED", reason };
}

export async function postSlackWebhook(
  url: string | undefined,
  text: string,
  request: typeof fetch = fetch,
  wait: (milliseconds: number) => Promise<void> = pause,
): Promise<SlackDelivery> {
  if (!url) {
    const reason = "SLACK_WEBHOOK_URL is not configured";
    log.warn({ reason }, "Slack delivery skipped");
    return { delivery: "NOT_CONFIGURED", reason };
  }

  let lastReason = "Unknown Slack delivery failure";
  const maxAttempts = retryDelays.length + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await request(url, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
        signal: controller.signal,
      });
      if (response.ok) return { delivery: "DELIVERED" };
      lastReason = `Slack returned HTTP ${response.status}`;
      log.warn({ attempt, reason: lastReason }, "Slack delivery attempt failed");
      if (response.status < 500 || attempt === maxAttempts) return failure(lastReason, attempt);
    } catch (error) {
      lastReason = controller.signal.aborted
        ? "Slack request timed out after 5 seconds"
        : error instanceof Error ? error.message : "Slack network request failed";
      log.warn({ attempt, reason: lastReason }, "Slack delivery attempt failed");
      if (attempt === maxAttempts) return failure(lastReason, attempt);
    } finally {
      clearTimeout(timeout);
    }
    await wait(retryDelays[attempt - 1]);
  }
  return failure(lastReason, maxAttempts);
}

export function formatPaiseAsRupees(paise: number) {
  const amount = BigInt(checked(paise));
  const absolute = amount < 0n ? -amount : amount;
  const rupees = (absolute / 100n).toLocaleString("en-IN");
  const fraction = String(absolute % 100n).padStart(2, "0");
  return `${amount < 0n ? "-" : ""}₹${rupees}.${fraction}`;
}

export function dashboardUrl() {
  return new URL("/", config.WEB_URL).toString();
}

export function reconciliationSlackMessage(summary: ReconciliationSlackSummary) {
  return [
    "ReconX reconciliation completed",
    `Total orders checked: ${summary.orders}`,
    `Matched count: ${summary.matchedOrders}`,
    `Mismatch count: ${summary.unmatched}`,
    `Total missing amount: ${formatPaiseAsRupees(summary.cashMissing)}`,
    `Dashboard: ${dashboardUrl()}`,
  ].join("\n");
}

export function sendSlackMessage(text: string) {
  return postSlackWebhook(config.SLACK_WEBHOOK_URL, text);
}
