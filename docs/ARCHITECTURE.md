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

The reconciliation engine is shared with the offline assessment exporter. Its inputs are evidence rows and its outputs are deterministic decisions. The initial implementation indexes a reconciliation window in memory. A production-scale deployment should partition windows and move historical evidence to managed archival storage.

NestJS exposes raw request bytes for HMAC verification. [NestJS raw body documentation](https://docs.nestjs.com/faq/raw-body)

MongoDB transactions group financial projections and journal operations. [Mongoose transactions](https://mongoosejs.com/docs/8.x/docs/transactions.html)

BullMQ retries and stalled-job recovery require idempotent handlers. [BullMQ worker shutdown](https://docs.bullmq.io/guide/workers/graceful-shutdown)
