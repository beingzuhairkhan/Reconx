# Deploy ReconX

## Database and queue

Provision a MongoDB Atlas replica-set-backed cluster. Create a database user with read/write access to the ReconX database. Restrict the network access list to egress from the API and worker. Use the Atlas connection string in MONGODB_URI, including the intended database name.

Provision a Redis-compatible managed service with native Redis protocol, Redis 6.2 or newer, persistence and noeviction. Use rediss:// for managed TLS when available. Share one REDIS_URL between the API and worker. Both processes validate configuration on startup.

For GitHub Actions, add repository secrets named MONGODB_URI and REDIS_URL. Use isolated CI databases and permit the selected GitHub-hosted runner to connect. The workflow skips integration tests if either secret is missing.

## Render

Create a Blueprint against render.yaml. It provisions one free Node.js web service that runs the API and worker together under a process supervisor. Enter WEB_URL as the HTTPS production frontend origin, along with MONGODB_URI, REDIS_URL and initial account credentials. Use strong passwords. The API creates missing bootstrap accounts. Changing a bootstrap variable alone does not rotate an existing user's password. Runtime limits and defaults are explicitly configured in the Blueprint; Render's injected PORT takes precedence over API_PORT. Render free web services sleep when idle, so queued work may wait until the service wakes; use a paid always-on service for reliable processing.

Render generates separate JWT and webhook signing secrets. Configure the sandbox sender with the corresponding gateway secret. Set WEBHOOK_MAX_AGE_DAYS=0 for a time-boxed test of the historical fixture on an isolated environment. Use an appropriate age limit for newly generated sandbox traffic. The API accepts the challenge emitter envelope at /webhooks/payments and /api/v1/webhooks/{provider}. [Render Blueprint specification](https://render.com/docs/blueprint-spec)

For Slack notifications, set SLACK_WEBHOOK_URL as a secret on the reconx-api service; the API and worker share this service. Completed reconciliation runs send an order/match/mismatch/cash-missing summary and dashboard link; high-severity findings also send alerts. Requests use a five-second AbortController timeout and retry network errors or HTTP 5xx up to three times after the initial request, waiting 1, 2, and 4 seconds. HTTP 4xx responses are not retried. Failed attempts are logged and do not change a completed reconciliation result. Admins can verify delivery from Settings → Test Slack, which calls POST /api/v1/integrations/slack/test. Without the URL, delivery is logged as NOT_CONFIGURED. Slack incoming webhooks do not provide an idempotency key, so a timeout after Slack accepts a message can make delivery ambiguous.

## Vercel

Import the same repository, choose apps/web as the project root, and use the Next.js preset. Keep the repository lockfile available to the workspace. Set the server-only RECONX_API_URL to the HTTPS Render API origin. Set the matching Vercel or custom production origin as WEB_URL on Render. The frontend calls the backend through a Next.js same-origin route handler so browser sign-in can use secure, HTTP-only cookies. [Vercel monorepo setup](https://vercel.com/docs/monorepos)

Vercel's default function request-body limit applies to web CSV uploads. For uploads larger than that limit, authenticate directly to the HTTPS Render API and send the CSV as a raw text/csv request to /api/v1/imports?source=DATASET, up to IMPORT_MAX_BYTES. Use the API download endpoint for large streamed exports. [Vercel Functions limits](https://vercel.com/docs/functions/limitations)

## Verification after provisioning

1. Check HTTPS /health and /health/ready on Render. Check worker logs for a successful MongoDB and Redis connection.
2. Sign in through the deployed frontend. Open Settings and verify the account role and import history.
3. Upload the challenge CSVs or run npm run seed with RECONX_API_URL pointing to Render and bootstrap configuration supplied locally.
4. Confirm that reconciliation completes and that a transaction detail explains the outcome. Download the exceptions CSV and compare it with the run.
5. Send a small signed sandbox replay and inspect accepted, duplicate and rejected deliveries. If Slack is configured, verify delivery in the destination workspace.

## Recovery and capacity

Accepted signed webhooks and jobs are written together in a majority-committed MongoDB transaction. The worker sweeps active jobs and schedules missing Redis messages from MongoDB. Workers use exponential retry and mark terminal errors as DEAD_LETTER. Review the raw evidence and audit history before reprocessing a permanent failure. The current application exposes failed work for investigation and has no operator replay button.

Reconciliation loads a bounded evidence set into one worker process. Lower RECONCILIATION_MAX_ROWS or use a larger worker for large imports. Track queue depth, dead letters, import rejection rates, and run duration. Store financial evidence according to the organization's retention requirements and test backups against a dedicated recovery environment.
