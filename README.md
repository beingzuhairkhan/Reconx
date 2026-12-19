# ReconX

ReconX gives finance operations a single place to trace store orders through gateway captures, settlement allocations, courier remittances and bank movements. Each reconciliation finding identifies its source records and explains the rule that produced it.

## Run locally

Use Node.js 24 and npm. Configure MongoDB Atlas and a managed Redis service. Python is optional for replaying the supplied signed webhook fixture.

1. Copy .env.example to .env. Set MONGODB_URI to an Atlas replica-set connection string and REDIS_URL to your managed Redis URL. Use a dedicated development database and Redis database. Copy apps/web/.env.example to apps/web/.env.local if you use a different API address.
2. Install dependencies.

```sh
npm ci
```

3. Start the API, worker and frontend in separate terminals.

```sh
npm run dev:api
npm run dev:worker
npm run dev:web
```

4. Load the nine CSVs and replay the historical events through the local API. The script signs each event with its gateway's sandbox key, waits for the workers and runs reconciliation. The arguments below assume a fresh database. Use separate MongoDB and Redis databases for separate sandboxes.

```sh
npm run seed -- --with-events
npm run test:challenge
```

Open [ReconX](http://localhost:3000) and sign in with ADMIN_EMAIL and ADMIN_PASSWORD from the local .env file. Use **Settings → CSV imports** for additional files and **Exceptions** to investigate a finding. API liveness and readiness are at /health and /health/ready. [OpenAPI](http://localhost:8000/docs) covers the REST endpoints.

Use `npm run seed` for a CSV-only import followed by reconciliation. The signed fixture replay is limited to a local sandbox. The included historical data needs WEBHOOK_MAX_AGE_DAYS=0. Leave the age check enabled for deployed services handling current events.

## Challenge replay and exports

The offline exporter reads every CSV and the fixture JSONL without modifying them. It writes the five-column assessment report and a separate rejected-row report. The optional CSV-only example uses a different output directory so it preserves the full report.

```sh
npm run export:challenge
npm run export:challenge -- data output/csv-only --csv-only
```

The provided emitter takes one secret per invocation. For a local mixed-gateway replay, temporarily configure both WEBHOOK_RAZORPAY_SECRET and WEBHOOK_CASHFREE_SECRET with the same local replay secret and restart the API. For distinct secrets, filter the JSONL into temporary files per gateway and pass each file with --events, a different --seed, and its corresponding secret. Keep the original fixture untouched.

```sh
python data/webhook_emitter.py --url http://localhost:8000/webhooks/payments --secret "<local replay secret>" --limit 80
```

The emitter includes a deliberately invalid delivery. Successfully signed deliveries persist before acknowledgment and complete through the worker. A full reconciliation follows a quiet period of 15 seconds after webhook processing. Set RECONCILE_IDLE_SECONDS=0 for manual runs only. Use **Reconciliation → Start reconciliation** to refresh a run after new CSV imports.

## Verify

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run test:integration
npm exec -- playwright-core install chromium
npm run test:browser
```

Integration tests require the API, worker, MongoDB replica set, Redis and bootstrap admin. Locally, point them to isolated development services. GitHub Actions runs integration tests when MONGODB_URI and REDIS_URL repository secrets are configured. The browser test also requires the running frontend and seeded challenge data. Run the suites against an isolated development database. The tests create synthetic transactions or investigation history for verification. Run `npm run test:challenge` after the isolated signed seed. It compares every journal with the source feed and compares the downloadable exception rows with output/exceptions.csv.

For GitHub Actions integration tests, add repository secrets named MONGODB_URI and REDIS_URL. Use a dedicated Atlas database and managed Redis database for CI, with network access for the GitHub-hosted runner. The integration suite creates synthetic records.

## Project references

- [Data dictionary](docs/DATA_DICTIONARY.md)
- [Reconciliation rules](docs/RECONCILIATION_RULES.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Deployment and operating instructions](docs/DEPLOYMENT.md)
- [Build log and limitations](BUILD_LOG.md)
- [Manual testing guide](docs/MANUAL_TESTING_GUIDE.md)
- [Challenge exceptions export](output/exceptions.csv)
