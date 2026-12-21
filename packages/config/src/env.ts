import "dotenv/config";
import { z } from "zod";

const numeric = (value: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(value);
const settings = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: numeric(8000, 1, 65535),
  WEB_URL: z.url().default("http://localhost:3000"),
  MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\//),
  REDIS_URL: z.string().regex(/^rediss?:\/\//),
  JWT_SECRET: z.string().min(32), JWT_REFRESH_SECRET: z.string().min(32),
  WEBHOOK_RAZORPAY_SECRET: z.string().min(16), WEBHOOK_CASHFREE_SECRET: z.string().min(16),
  WEBHOOK_MAX_AGE_DAYS: numeric(0, 0, 3650),
  SLACK_WEBHOOK_URL: z.preprocess(value => value || undefined, z.url().optional()),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  JOB_CONCURRENCY: numeric(4, 1, 32), QUEUE_LIMIT: numeric(10000, 10, 1000000),
  IMPORT_BATCH_SIZE: numeric(1000, 1, 5000), IMPORT_MAX_BYTES: numeric(25_000_000, 1, 200_000_000),
  RECONCILIATION_MAX_ROWS: numeric(150_000, 100, 1_000_000),
  RECONCILE_IDLE_SECONDS: numeric(15, 0, 3600),
  JOB_TIMEOUT_MS: numeric(300_000, 1_000, 1_800_000),
  ADMIN_EMAIL: z.preprocess(value => value || undefined, z.email().optional()),
  ADMIN_PASSWORD: z.preprocess(value => value || undefined, z.string().min(12).max(72).optional()),
  ANALYST_EMAIL: z.preprocess(value => value || undefined, z.email().optional()),
  ANALYST_PASSWORD: z.preprocess(value => value || undefined, z.string().min(12).max(72).optional()),
}).superRefine((value, ctx) => {
  if (value.JWT_SECRET === value.JWT_REFRESH_SECRET) ctx.addIssue({ code: "custom", path: ["JWT_REFRESH_SECRET"], message: "Use distinct token signing secrets" });
  if (value.NODE_ENV === "production" && !value.WEB_URL.startsWith("https://")) ctx.addIssue({ code: "custom", path: ["WEB_URL"], message: "HTTPS is required in production" });
  if (value.SLACK_WEBHOOK_URL && !/^https:\/\/hooks\.slack(?:-gov)?\.com\/services\//.test(value.SLACK_WEBHOOK_URL)) ctx.addIssue({ code: "custom", path: ["SLACK_WEBHOOK_URL"], message: "Expected a Slack incoming webhook URL" });
});

export const config = settings.parse({ ...process.env, API_PORT: process.env.PORT ?? process.env.API_PORT });

export function redisOptions(worker = false) {
  const url = new URL(config.REDIS_URL);
  return {
    host: url.hostname, port: Number(url.port || 6379), ...(url.username && { username: decodeURIComponent(url.username) }),
    password: decodeURIComponent(url.password) || undefined, db: Number(url.pathname.slice(1) || 0),
    tls: url.protocol === "rediss:" ? {} : undefined, maxRetriesPerRequest: worker ? null : 1,
    enableOfflineQueue: worker, connectTimeout: 3000,
    retryStrategy: (attempt: number) => attempt <= 3 ? attempt * 250 : null,
  };
}
