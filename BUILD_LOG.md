# ReconX build log

## Problem and intended user

A finance analyst needs to prove how much customers paid, how much the gateways and couriers transferred, and how much the bank received. Source files often disagree on identifiers, dates, amounts and statuses. An operations admin imports data and monitors jobs. Analysts run reconciliation, review exceptions, and export evidence.

## Architecture and data flow

~~~mermaid
flowchart LR
  Analyst --> Web[Next.js workspace]
  Web --> API[NestJS REST API]
  CSV --> API
  Emitter[Signed fixture emitter] --> API
  API --> Mongo[(MongoDB replica set)]
  Mongo --> Worker[Background worker]
  Worker <--> Redis[(Redis and BullMQ)]
  Worker --> Mongo
  Worker --> Slack[Optional Slack notifications]
~~~

MongoDB stores original CSV files in GridFS, normalized evidence with row coordinates, immutable signed webhook bodies, jobs, run results, investigation state, and financial journals. Imports hash their original bytes, parse rows in batches, preserve rejected records, and publish evidence after the job completes. The worker uses the MongoDB job as the durable outbox record. BullMQ handles delivery, progress and retries. Job admission is atomic per queue. The database connection and transactions use Mongoose. Webhook and journal writes have strict Mongoose schemas. Bulk evidence operations use typed native MongoDB collections.

## Matching and financial integrity

Gateway and entity identifiers are scoped together. Capture evidence is compared with the prepaid order before matching allocations. COD orders follow the courier path. Each gateway batch sums signed gross, fee and GST separately. Bank movements match by transfer reference, with grouped matching only when there is a single credit with the expected combined amount. Refund and dispute deductions reference their separate source records.

Money is parsed into integer paise and checked for overflow. The engine retains deterministic source references and evidence explanations. The dashboard and run reports use completed runs. An identical rerun reuses exception identities and leaves posted ledgers untouched. Valid capture and refund webhook effects create append-only balanced journals with the live projection and audit operation in the same MongoDB transaction. Admin refund requests reserve capacity in the pending-provider state. A signed refund posts a financial effect only once and checks the captured ceiling again.

## Security and external integration

Authentication uses bcrypt, signed short-lived access tokens, and rotating hashed refresh sessions. Radix dialogs provide keyboard-accessible confirmation for sensitive workflow actions. The API validates inputs, throttles requests, restricts origins, verifies HMAC using the original body bytes, and prefixes spreadsheet formula strings in CSV exports. Webhook IDs and the signed payload hash protect against duplicate delivery and conflicting reuse. The historical replay setting permits old first deliveries for local assessment. Slack is optional and independent of financial matching.

## Data and edge cases

| Evidence | Scenarios |
| --- | --- |
| Challenge CSVs and JSONL | Missing order references, missed UTC-export captures recovered by event evidence, multiple successful payments, missing and short bank credits, negative net bank payouts, missing and short COD remittances, failed and partial refunds, and deductible versus won chargebacks |
| Domain tests | Repeated exports and duplicate source rows, grouped credits, duplicate bank credits, same amounts with different references, timestamp errors, currency mismatch, unexpected columns, malformed rows, fee and GST differences, partial allocations, delayed transfers, missing courier deposits, duplicate remittances, over-refund math and precision |
| Local integration tests | Login and refresh rotation, analyst permissions, replica-set rollback, forged or duplicated webhooks, conflicting event IDs, stale failures, retries, dead letters, concurrent refund limits, upload re-import, rejected-row export, reruns, transaction drill-down, exception notes, queued and streamed CSV, automatic reconciliation after a signed refund |

The initial CSV-only run imported 13,644 rows and found 114 exceptions. Replaying all 3,619 events with separate sandbox signing keys brought the evidence count to 17,263. The completed run yielded 8,342 exact checks, 70 exceptions and 165 pending checks with zero rejected records. An order may participate in several checks. The dashboard showed 4,752 matched orders across prepaid and COD out of 5,000 store orders. The downloadable report agreed with every offline exception row. The signed fixture test also compared the amounts on both sides of every journal to the unique captures and completed refunds in the feed. All 3,416 journals balanced, comprising 3,372 captures and 44 refunds.

| Finding | Count |
| --- | ---: |
| Captures without settlement allocation | 16 |
| Captures with no matching order | 15 |
| Missing COD remittances | 10 |
| Extra successful captures, including four fully refunded | 8 |
| Short COD remittances | 5 |
| Payment amount differences | 5 |
| Prepaid orders without a successful payment | 5 |
| Failed refunds | 4 |
| Missing bank credit | 1 |
| Short bank credit | 1 |

Net payouts expected were ₹51,64,690.56 and recognized bank movements were ₹50,84,720.13. Transfer UTR231010945975 was missing for ₹79,720.43. Transfer UTR919520984634 was ₹250 short. Together they explain the ₹79,970.43 bank shortfall. Missing upstream allocations and courier collections require separate investigation. These are measured results. The private answer key was unavailable.

## Corrections and verification

During the AI-assisted implementation, the first bank parser rejected four negative credits. These represent negative gateway payouts and now retain their sign. GridFS read streams do not expose the bytesRead property used by an earlier progress draft. The importer now counts consumed bytes and uses a cancellable download stream. A browser test caught a double-encoded source identifier that prevented evidence drill-down. The route now normalizes the separator before proxying. The first duplicate-charge implementation ignored compensating refunds. It now tracks gross charge and outstanding exposure separately and preserves investigation notes across a later refund.

The local service tests used native MongoDB 7 in a single-member replica set and Redis for Windows 5.0.14.1. BullMQ warned about the older local Redis version. The Compose service specifies Redis 7. Compose configuration validation passed. The Docker daemon was unavailable, so the container image and Compose startup remain unverified. The original emitter was run against 80 source events per gateway with separate signing keys. It received 164 successful responses including repeated deliveries and two rejections for its forged events, with zero legitimate requests left to retry.

An isolated API instance with Redis unreachable persisted a signed delivery and returned 202. The worker with a working Redis connection recovered the job from MongoDB and posted the capture. The readiness check now bounds its Redis probe. A local MongoDB process exited under memory pressure during development. Restarting it with a smaller cache restored the database and the browser suite passed afterward. This was incidental recovery, with no controlled failover test.

TypeScript and ESLint passed. The server and Next.js production builds succeeded. The production browser workflow covered authentication, starting a run, updating a case, opening its source records, downloading the exception CSV and navigating at mobile width. The production dependency audit reported zero known vulnerabilities. GitHub Actions has been configured. Its hosted execution remains unverified.

## Known limits and next production steps

- The ledger covers confirmed live capture and refund events and reversals. Historical CSVs, chargebacks, settlements and bank transactions are reconciliation evidence. They do not backfill accounting journals.
- The refund request endpoint reserves a local balance and does not submit money to a payment provider. Provider execution, cancellation and acceptance tracking need production gateway integration. The webhook signature contract implements the assessment emitter, and native provider signature formats require separate adapters.
- Exact byte re-import reuses the prior import job. The financial engine preserves same-file duplicate evidence and suppresses repeated copies of identical rows across exports. Export corrections remain auditable and may need analyst review.
- Investigation records persist across runs. A missing issue in a later run does not automatically change its workflow status. Individual findings can appear while the worker is writing a run. Use completed run reports for a consistent snapshot.
- Reconciliation is bounded in memory. Future development can partition by gateway and accounting window, archive immutable evidence, and track cross-window open balances. Add multi-instance stress tests, backup restore drills, and monitoring for worker availability, retries and bank-feed freshness.
- Direct reports stream on demand. Queued requests generate a CSV in GridFS and return a persistent file reference. Frontend upload and export sizes are subject to hosting limits.
- Source controllers group related datasets, and Mongoose handles connections, transactions, webhook and journal schemas. Other records use typed collections with input validation and indexes. The UI uses a customized shadcn-style Radix and Tailwind component layer.
- Job timeouts are cooperative. Uninterrupted event traffic can delay automatic reconciliation. Sustained load, queue saturation, abrupt worker termination, full Redis loss and managed deployment remain unverified. Slack was exercised only through the local NOT_CONFIGURED fallback. No message was sent to a live workspace.

## Rough monthly running cost

For a small always-on system, budget about US$52–74 per month before taxes and usage overages. This estimate assumes two US$7 Render services, roughly US$10 for managed Redis, US$8–30 for Atlas Flex, and US$20 for Vercel Pro. Verify regional availability and current plan limits before provisioning. [Render pricing](https://render.com/pricing), [Atlas Flex pricing](https://www.mongodb.com/docs/atlas/billing/atlas-flex-costs/), [Vercel Pro pricing](https://vercel.com/docs/plans/pro-plan)
