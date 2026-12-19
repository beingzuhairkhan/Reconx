# ReconX architecture

```mermaid
flowchart LR
    Browser --> Web[Next.js]
    Web --> API[NestJS REST API]
    Emitter --> API
    API --> Mongo[(MongoDB replica set)]
    API --> Redis[(Redis and BullMQ)]
    Worker --> Redis
    Worker --> Mongo
    Worker --> Slack[Optional Slack webhook]
    Fixtures --> Import[Streaming input normalization]
    Import --> Engine[Reconciliation rules]
    Worker --> Engine
```

MongoDB stores source evidence, business projections, run results and investigation history. Queue messages refer to durable work IDs. Raw webhook HMAC verification takes place before acceptance. The worker can recover durable requests that were recorded while Redis was unreachable. Financial postings are append-only and reference a unique business operation.

| Collection | Identity and data |
| --- | --- |
| users, refresh_sessions | User UUID and unique normalized email. The role is an enum. Only refresh-token hashes are stored, with a TTL index. |
| source_evidence, import_files, import_rejections | Immutable CSV file bytes, original source rows indexed by kind and business reference, and validation diagnostics indexed by import job. Orders, payments, allocations, bank rows, courier remittances, refunds, and disputes share the evidence store. |
| payments, financial_refunds | Gateway-scoped live capture projections and refund operations. The projection carries the captured, refunded and reserved paise amounts. |
| webhook_events | Immutable raw envelope and audit headers. The gateway and external event ID form a unique index. |
| jobs, queue_admission, worker_heartbeats | Durable work record, capacity counter per queue, and expiring worker presence. Import, run, report and notification metadata live on their work records. |
| report_files | GridFS holds worker-generated CSV snapshots. A completed job identifies the immutable download by file ID. Direct report downloads stream results from the database. |
| reconciliation_matches, reconciliation_exceptions | Run ID and stable finding ID identify decisions. A separate persistent investigation record stores status, severity, notes and last detection. |
| ledger_accounts, ledger_journals, audit_log | Currency-scoped chart of accounts, immutable balanced journals with embedded bounded debit and credit lines, and append-only actor and reference history. |

The worker checks the last completed webhook against full reconciliation submissions. After the configured quiet period and once webhook, import and reconciliation work has drained, it schedules a run keyed by the last processed event. The unique work key prevents multiple workers from scheduling the same burst twice. Manual full runs cover earlier events. Historical as-of runs do not suppress the next full run. Sustained traffic can postpone an automatic run until there is a quiet period.

The reconciliation engine is shared with the offline assessment exporter. Its inputs are evidence rows and its outputs are deterministic decisions. The initial implementation indexes a reconciliation window in memory. A production-scale deployment should partition windows and move historical evidence to managed archival storage.

NestJS exposes raw request bytes for HMAC verification. [NestJS raw body documentation](https://docs.nestjs.com/faq/raw-body)

MongoDB transactions group financial projections and journal operations. [Mongoose transactions](https://mongoosejs.com/docs/transactions.html)

BullMQ retries and stalled-job recovery require idempotent handlers. [BullMQ worker shutdown](https://docs.bullmq.io/guide/workers/graceful-shutdown)
