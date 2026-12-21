# ReconX

**Payment reconciliation workspace for finance operations.** ReconX connects store orders to gateway payments, settlement batches, courier COD remittances, refunds, chargebacks, and bank movements. It highlights missing, duplicate, late, or mismatched money and keeps the source evidence behind each finding.

**Live workspace:** [reconx-neon.vercel.app](https://reconx-neon.vercel.app)

**API health:** [reconx-api-bea8.onrender.com/health](https://reconx-api-bea8.onrender.com/health) · [API docs](https://reconx-api-bea8.onrender.com/docs)

## The problem ReconX solves

An online store can receive payments through more than one gateway, collect COD through a courier, and receive the money later in settlement batches. Fees, GST, refunds, chargebacks, duplicate charges, delayed payouts, and bank references make it hard to prove that each rupee arrived.

ReconX is built for two people:

- **Finance analysts** trace exceptions to source rows, understand why a rule flagged them, record investigation notes, and export the findings.
- **Operations admins** import monthly source files, monitor background jobs, and start reconciliation runs.

The main result is a run that separates matched checks, exceptions, and pending items. The cash bridge reports expected payouts, recognized bank movements, in-transit amounts, missing cash, overages, and unallocated amounts.

## How it works

```mermaid
flowchart LR
    Analyst[Finance analyst] --> Browser[Next.js workspace]
    Admin[Operations admin] --> Browser
    Browser --> API[NestJS REST API]
    CSV[Monthly CSV files] --> API
    Emitter[Signed assessment webhook emitter] --> API
    API --> Mongo[(MongoDB replica set)]
    API --> Redis[(Redis and BullMQ)]
    Mongo --> Worker[Background worker]
    Redis <--> Worker
    Worker --> Normalize[Validate and normalize evidence]
    Normalize --> Engine[Reconciliation rules]
    Engine --> Results[(Run results and exceptions)]
    Worker --> Slack[Optional Slack notifications]
    Results --> Browser
```

1. An admin uploads each CSV and selects its source type.
2. The API stores the original file and queues durable work. The worker validates rows, preserves accepted evidence, and records rejected rows for download.
3. The reconciliation engine compares orders, captures, settlements, courier remittances, refunds, chargebacks, and bank credits. It stores deterministic decisions with explanations and source links.
4. Analysts review exceptions, inspect linked transactions, update investigation notes, and export a run's CSV report.
5. Signed assessment webhooks are stored idempotently and processed by the worker. After the configured quiet period, the app can schedule a fresh reconciliation.

## Tech stack

| Area                        | Technologies                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Frontend                    | Next.js 16, React 19, TypeScript, Tailwind CSS 4, Radix UI, TanStack Query, Recharts                             |
| API                         | Node.js 24, NestJS 11, TypeScript, Zod validation, OpenAPI/Swagger                                               |
| Data and jobs               | MongoDB replica set, Mongoose, GridFS, Redis, BullMQ                                                             |
| Reconciliation              | Shared TypeScript rules engine, integer paise arithmetic, streaming CSV parser                                   |
| Authentication and security | bcrypt, signed access tokens, rotating refresh sessions, raw-body HMAC verification, rate limits, secure cookies |
| Reports and notifications   | Streamed CSV exports, optional Slack Incoming Webhook notifications                                              |
| Verification                | Node test runner with `tsx`, integration and browser tests, GitHub Actions                                       |
| Challenge emitter           | Python 3 standard library; signs the supplied assessment webhook fixture                                         |

## Screenshots

### Overview

![ReconX overview with order, payment, match, and discrepancy summary cards](screenShots/overview.png)

### Reconciliation run and summary

![Reconciliation history and completed run summary](screenShots/reconciliation.png)

### CSV imports and workspace settings

![Settings page with CSV import history and job statuses](screenShots/setting.png)

### Exception investigation

![Exception list with references, differences, severity, and investigation status](screenShots/exceptions.png)

### Webhook delivery monitoring

![Webhook events with gateway, references, and processing status](screenShots/webhookEvents.png)

### Ledger

![Ledger view for posted financial journals](screenShots/ledger.png)

### Transactions

![Transaction records and linked payment evidence](screenShots/Transaction.png)

### Bank statements

![Imported bank statement records](screenShots/bankStatement.png)

### Gateway settlements

![Gateway settlement records and status](screenShots/settlement.png)

### COD remittances

![Courier cash on delivery remittance records](screenShots/COD.png)

### Refunds

![Refund records and their processing status](screenShots/refund.png)

### Chargebacks

![Chargeback records and status](screenShots/chargeBack.png)

### Reports

![Report generation and downloadable files](screenShots/report.png)

### Audit log

![Audit log of workspace actions](screenShots/auditLog.png)

### Slack notification

![Slack reconciliation notification](screenShots/slackNotification.png)

## Run locally

Use Node.js 24 and npm. You also need a MongoDB replica-set database and Redis. Python is optional unless you want to run the supplied webhook emitter.

1. Copy `.env.example` to `.env`. Set `MONGODB_URI` and `REDIS_URL` to dedicated development services. Keep the local database separate from any shared or production data.
2. If the frontend should use an API address other than `http://localhost:8000`, copy `apps/web/.env.example` to `apps/web/.env.local` and set `RECONX_API_URL`.
3. Install dependencies:

   ```sh
   npm ci
   ```

4. Start these in separate terminals:

   ```sh
   npm run dev:api
   npm run dev:worker
   npm run dev:web
   ```

5. Open [http://localhost:3000](http://localhost:3000) and sign in with the local `ADMIN_EMAIL` and `ADMIN_PASSWORD` values.

API liveness and readiness are `/health` and `/health/ready`. Swagger docs are at [http://localhost:8000/docs](http://localhost:8000/docs).

## Load the supplied challenge data

The seed script is for an isolated local database. It imports the nine CSV files, can replay the signed fixture, and starts reconciliation:

```sh
npm run seed -- --with-events
npm run test:challenge
```

The historical fixture requires `WEBHOOK_MAX_AGE_DAYS=0` in that isolated environment. Do not use the seed command against a shared or production database.

You can also upload the nine CSVs through **Settings → CSV imports**. Select the matching source for each file and wait for every import to reach **Processed** before starting a run.

## Assessment output and webhook replay

The required five-column report is [`output/exceptions.csv`](output/exceptions.csv):

```text
issue_type,order_id,payment_id,amount,explanation
```

Generate an offline report without modifying the input files:

```sh
npm run export:challenge
npm run export:challenge -- data output/csv-only --csv-only
```

The offline exporter and app use the same reconciliation engine. The standalone emitter sends the supplied JSONL fixture to the assessment webhook endpoint. Run it only against a test environment with the matching gateway signing secret configured:

```sh
python data/webhook_emitter.py --url http://localhost:8000/webhooks/payments --secret "<local test secret>"
```

The emitter deliberately includes an invalid signature and duplicate deliveries. A forged request should be rejected; valid events should be accepted and eventually show **Processed** in Webhook Events. The app's current webhook envelope matches the assessment emitter; native payment-provider webhook adapters are not included yet.

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run test:integration
npm run test:browser
```

Integration tests need an API, worker, MongoDB replica set, Redis, and isolated test credentials. The browser test also needs the frontend and seeded challenge data. GitHub Actions starts an isolated MongoDB replica set and Redis for its integration job.

## Project notes

- [Build log, measured results, trade-offs, and limitations](BUILD_LOG.md)
- [Data dictionary](docs/DATA_DICTIONARY.md)
- [Reconciliation rules](docs/RECONCILIATION_RULES.md)
- [Architecture and data model](docs/ARCHITECTURE.md)
- [Deployment and operating instructions](docs/DEPLOYMENT.md)
- [Manual browser testing guide](docs/MANUAL_TESTING_GUIDE.md)

## Current scope limits

ReconX is an assessment-ready reconciliation tool. Its webhook contract is for the supplied emitter, not native Razorpay or Cashfree payloads. Refund requests reserve local capacity but do not submit refunds to a gateway. Historical CSV evidence does not create live accounting journals. Review [BUILD_LOG.md](BUILD_LOG.md) before using the app with real payment operations.
