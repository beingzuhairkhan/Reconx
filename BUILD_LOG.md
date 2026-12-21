# ReconX build log

## The problem and the person using it

Payment reconciliation is the work of proving that a customer payment, a gateway or courier settlement, and a bank deposit all describe the same money. The records arrive at different times and disagree about IDs, statuses, amounts, and dates. A month-end spreadsheet can hide a short deposit or a duplicate charge until it is too late to investigate.

ReconX is designed for a finance analyst who needs to explain each difference, and an operations admin who imports files and keeps the jobs moving. The analyst should be able to answer: what was expected, what arrived, what is still in transit, what is missing, and which source rows support that conclusion.

## How the system works

```mermaid
flowchart LR
    Analyst[Finance analyst] --> Web[Next.js workspace]
    Admin[Operations admin] --> Web
    CSV[Monthly CSV files] --> API[NestJS API]
    Emitter[Signed webhook emitter] --> API
    Web --> API
    API --> Mongo[(MongoDB replica set)]
    API --> Redis[(Redis and BullMQ)]
    Mongo --> Worker[Background worker]
    Redis <--> Worker
    Worker --> Normalize[Normalize and validate evidence]
    Normalize --> Engine[Deterministic reconciliation engine]
    Engine --> Results[(Run results and exceptions)]
    Worker --> Slack[Optional Slack webhook]
    Web --> Results
```

The admin uploads one CSV at a time and chooses its source type. The API stores the original file and queues a durable import job. The worker validates rows, preserves accepted source evidence and records rejected rows with their line numbers. Reconciliation compares orders, payment attempts, settlement allocations, courier collections, refunds, chargebacks, and bank movements. Each decision points back to its evidence. Analysts review findings, keep case notes, and export the selected run's exceptions.

Signed webhook deliveries use the same durable work path. A completed burst can schedule a reconciliation after the configured quiet period. The offline challenge exporter calls the same reconciliation engine as the app so that the assessment CSV and the workspace report use the same rules.

## Decisions and trade-offs

| Decision | Alternative considered | Why this choice |
| --- | --- | --- |
| Queue imports, reconciliation, and reports in a worker | Do the work inside the HTTP request | A month of files contains thousands of rows. Queued work gives the UI progress, lets the API return promptly, and makes retries possible. |
| Keep the durable work record in MongoDB and use Redis/BullMQ for delivery | Treat Redis as the only job store | An accepted webhook or import should survive Redis being unavailable. MongoDB is the durable outbox; the worker can redispatch missing queue messages. The test suite exercises that recovery path. |
| Store money as integer paise | Use JavaScript floating-point rupees | Integer arithmetic avoids binary rounding in comparisons and ledger postings. Conversion to rupees happens for display and CSV output. |
| Preserve source evidence separately from reconciliation decisions | Store only a final matched/unmatched flag | A decision needs an audit trail: original file, source row, normalized values, and the rule explanation. Keeping evidence separate also lets a later run apply updated rules without rewriting source files. |
| Use deterministic rules and scoped identities | Fuzzy matching by amount alone | Amount-only matches can join unrelated payments or deposits. Identities include gateway/reference context, and grouped bank matching is allowed only when one credit equals the expected combined amount. Ambiguous matches remain exceptions. |
| Use a common signed envelope for the assessment emitter | Implement each provider's native webhook contract in the assessment build | The supplied emitter uses one explicit HMAC envelope and is covered by the challenge tests. This keeps assessment behavior reproducible; native Razorpay and Cashfree adapters remain production work. |
| Keep webhook journals append-only and idempotent | Update a balance directly on every delivery | Unique business operations and event IDs prevent duplicate deliveries from posting a second financial effect. The live projection, journal, and audit operation are committed together. |

## Cases handled and additional edge cases found

The reconciliation covers missing/failed captures, multiple successful payments, amount mismatches, gateway fees and GST, missing or short settlement allocations, delayed and missing bank credits, COD collection/remittance gaps, failed and partial refunds, and deductible, lost, or won chargebacks.

The source data and tests also exposed less obvious cases:

- Gateway payout batches can have a negative net amount. Negative bank credits must retain their sign instead of being rejected as malformed.
- Bank statements can combine several settlement allocations into one credit. Grouping is safe only for a single exact expected credit; two credits with the same transfer reference need review.
- A captured payment can be absent from a gateway CSV but present in a verified webhook. The event can fill the evidence gap while remaining distinguishable from the export row.
- Two successful payments can share an order. A later refund may fully compensate one duplicate, so the original gross charge still needs an exception identity while its remaining customer exposure is zero.
- Gateway IDs are scoped by gateway; identical-looking IDs from two providers must not collide.
- Repeated webhook IDs with the same payload are idempotent. Reusing an event ID with a different payload is a conflict. A forged signature is rejected before evidence is accepted.
- A stale event, a timestamp in the future, a refund above the captured ceiling, a won dispute, a non-INR capture, duplicate bank credits, malformed CSV rows, and spreadsheet-formula text in exports all need explicit handling.
- Settlement coverage and the bank statement cutoff matter. A payout outside coverage can be pending rather than falsely declared missing; bank timing uses the latest covered bank date instead of the machine clock.

Cash-stage exceptions can overlap with upstream payment or settlement findings. Adding every exception amount does not produce the cash shortfall. The cash bridge is calculated separately:

```text
expected = received + in transit + missing - overage + unallocated
```

## What failed and where I corrected the AI-assisted implementation

I used AI assistance for implementation drafts, but treated its output as a proposal and checked it against fixtures, browser behavior, and accounting invariants. These were the concrete failures I found and corrected:

- The first bank parser rejected four negative credits. Those rows represented negative gateway payouts, so I changed parsing and matching to preserve signed amounts.
- An early import progress implementation assumed GridFS read streams exposed `bytesRead`. They do not. The importer now counts consumed bytes and supports cancellation.
- A browser test found a double-encoded source identifier that broke evidence drill-down. The route now normalizes the separator before proxying.
- The first duplicate-payment rule ignored compensating refunds. It now tracks gross charge and outstanding exposure separately, and retains the investigation identity after a later refund.
- GitHub Actions previously skipped integration tests unless hosted MongoDB and Redis secrets were present. I changed CI to start an isolated MongoDB replica set and Redis service for the run. The [workflow run](https://github.com/beingzuhairkhan/Reconx/actions/runs/50653948397) passed formatting, lint, typecheck, unit tests, build, dependency audit, and integration tests at commit `2dbd4ec`.
- A local MongoDB process exited under memory pressure during development. Restarting it with a smaller cache restored the workspace; this was recovery, not a controlled failover test.

## What I verified

The supplied month has nine CSV files and 3,619 webhook events. The initial CSV-only run accepted 13,644 rows and found 114 exceptions. After replaying the fixture, the measured completed run had 17,263 source records, 8,342 passed checks, 70 exceptions, and 165 pending checks, with zero rejected rows. It matched 4,752 of 5,000 orders. One order can participate in multiple checks, so check counts are not order counts.

The 70 findings were:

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

Expected payouts were INR 5,164,690.56 and recognized bank movements were INR 5,084,720.13. The INR 79,970.43 difference is explained by one missing transfer of INR 79,720.43 and one transfer that was INR 250 short. The offline report and the app export agreed in the challenge verification. All 3,416 live-effect journals balanced: 3,372 captures and 44 refunds. Historical CSV rows are reconciliation evidence; they do not backfill live accounting journals.

The deployed API returned HTTP 200 for health and readiness. A dummy admin login and dashboard request succeeded. The full emitter sent 3,740 requests, including its duplicate deliveries and one intentionally forged event; 3,739 responses were 2xx, two initial responses were non-2xx, and zero legitimate requests remained failing after retries. The forged request was rejected. Valid webhook work reached `PROCESSED`, the deployed run showed 70 exceptions and the cash totals above, and Slack delivered a reconciliation notification. A synthetic failed-payment probe used for the live check adds one extra webhook evidence record; it did not change the 70-exception result.

The private assessment answer key was not available during development, so these figures show internal consistency and agreement with the shared engine, not a measured score against the evaluator's hidden labels.

## What is missing or fragile

- Native payment-provider webhook adapters are not implemented. The app verifies the assessment emitter's `X-Signature` and `X-Event-Id` contract. Razorpay and Cashfree send their own headers, timestamp formats, and event payloads, so do not point live provider webhooks at this handler until adapters map and verify those formats. See the [Razorpay webhook documentation](https://razorpay.com/docs/webhooks) and [Cashfree webhook verification reference](https://github.com/cashfree/cashfree-pg/blob/main/docs/Webhook.md).
- Refund requests reserve local capacity but do not call a payment provider. Provider submission, acceptance tracking, cancellation, and reconciliation of gateway responses are still needed.
- Historical imports do not create accounting journals. The ledger covers confirmed live capture/refund effects and reversals only.
- A rejected or dead-letter job has no operator replay button. Failed work can be inspected, but recovery is not yet a guided operator workflow.
- Reconciliation loads a bounded evidence window in memory (`RECONCILIATION_MAX_ROWS`). Sustained webhook traffic can postpone the quiet-period run. Multi-instance load, queue saturation, abrupt worker failure, Redis loss, and backup restoration have not had controlled production drills.
- Investigation status persists across runs even when an issue is no longer detected. Analysts need to close or resolve cases explicitly.
- The assessment fixture covers one month. A separate month with different edge cases has not been measured end to end. Same-schema files can be uploaded through Settings, but cross-month opening balances, reused identifiers, and corrected exports need a dedicated test.
- The current Render blueprint uses a free web service, which can sleep while idle. Use always-on paid compute for operational use; monitor worker availability, queue depth, rejected rows, dead letters, run duration, and bank-feed freshness.

## What I would do next

1. Add Razorpay and Cashfree webhook adapters that verify each provider's native raw-body signature and idempotency header, with provider sandbox fixtures and retry tests.
2. Implement a provider-backed refund workflow with explicit pending, accepted, failed, and reversed states; keep financial posting idempotent.
3. Run an end-to-end second-month test in an isolated database, including corrected exports, reused business identifiers, old pending settlements, and opening/closing balances.
4. Add a monitored operator workflow for dead-letter review/replay, worker alerts, backup/restore drills, and multi-instance load tests.
5. Partition or archive old evidence before the 150,000-row in-memory reconciliation limit becomes a constraint.

## Rough running cost

There is no model/API inference charge per reconciliation run. The app spends on compute, database operations/storage, queue commands, and frontend hosting. A small always-on setup is roughly **US$45-67/month** before tax, bandwidth, and overages if API and worker share one small paid Render service: Render compute about $7/month, Atlas Flex about $8-30/month, Redis about $10/month on a fixed plan (or usage-priced), and Vercel Pro $20/month. If API and worker are separate Render services, add about $7/month, giving roughly **US$52-74/month**.

These are provider list-price estimates checked on 21 December 2026, not a measured bill. Render lists its smallest paid service at $7/month; Atlas Flex is $8-30/month; Upstash lists $0.20 per 100,000 commands pay-as-you-go or a $10/month fixed tier; Vercel Pro has a $20/month platform fee. Taxes, workspace seats, storage, network transfer, and usage overages can change the total. [Render pricing](https://render.com/pricing), [Atlas Flex costs](https://www.mongodb.com/docs/atlas/billing/atlas-flex-costs/), [Upstash Redis pricing](https://upstash.com/pricing/redis), [Vercel Pro pricing](https://vercel.com/docs/plans/pro-plan).
