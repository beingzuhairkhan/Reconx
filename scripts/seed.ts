import "dotenv/config";
import { createReadStream } from "node:fs";
import { createHmac } from "node:crypto";
import { createInterface } from "node:readline";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { digest, headers } from "../packages/shared/src/source";
import { parseWebhookBody } from "../packages/shared/src/webhook";

async function replay(base: string, root: string, cookie: string) {
  if (process.env.NODE_ENV === "production" || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname)) {
    throw new Error("Fixture signing is only available for a local sandbox");
  }
  const input = createInterface({ input: createReadStream(join(root, "webhook_events.jsonl")), crlfDelay: Infinity });
  let count = 0;
  for await (const line of input) {
    count++;
    const { event, at, ...data } = JSON.parse(line);
    const id = "fixture-" + digest(line);
    const body = JSON.stringify({ id, type: event, created_at: at, data });
    const parsed = parseWebhookBody(body);
    const secret = parsed.data.gateway === "razorpay" ? process.env.WEBHOOK_RAZORPAY_SECRET : process.env.WEBHOOK_CASHFREE_SECRET;
    if (!secret) throw new Error("Missing sandbox webhook secret");
    const response = await fetch(base + "/webhooks/payments", {
      method: "POST", body, signal: AbortSignal.timeout(15000),
      headers: { "content-type": "application/json", "x-event-id": id,
        "x-signature": createHmac("sha256", secret).update(body).digest("hex") },
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("Webhook row " + count + " returned HTTP " + response.status);
    if (count % 500 === 0) console.log("Submitted " + count + " signed fixtures");
  }
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    const response = await fetch(base + "/api/v1/operations/queues", { headers: { cookie } });
    if (!response.ok) throw new Error("Could not verify webhook completion");
    const health = await response.json() as { queues: { _id: { queue: string; status: string }; count: number }[] };
    const groups = health.queues.filter(row => row._id.queue === "webhook-processing");
    if (groups.some(row => row._id.status === "DEAD_LETTER")) throw new Error("Review webhook dead letters before reconciliation");
    if (!groups.some(row => row._id.status !== "PROCESSED")) return count;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error("Webhook processing is still pending");
}

async function main() {
  const base = process.env.RECONX_API_URL ?? "http://localhost:" + (process.env.API_PORT ?? 8000);
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (!email || !password) throw new Error("Seed requires ADMIN_EMAIL and ADMIN_PASSWORD");
  const args = process.argv.slice(2);
  const root = args.find(arg => arg !== "--with-events") ?? "data";
  const login = await fetch(base + "/api/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }) });
  if (!login.ok) throw new Error("Seed login returned " + login.status);
  const cookie = login.headers.getSetCookie().map(line => line.split(";")[0]).join("; ");
  const ids: string[] = [];
  for (const source of Object.keys(headers)) {
    const file = join(root, source + ".csv");
    const response = await fetch(base + "/api/v1/imports?source=" + source, {
      method: "POST", headers: { cookie, "content-type": "text/csv", "content-length": String((await stat(file)).size) },
      body: Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, duplex: "half",
    } as RequestInit & { duplex: "half" });
    if (!response.ok) throw new Error("Import " + source + " returned " + response.status + " " + await response.text());
    ids.push((await response.json() as { _id: string })._id);
  }
  const results: unknown[] = [];
  for (const id of ids) results.push(await wait(base, cookie, "imports", id));
  const signedFixtures = args.includes("--with-events") ? await replay(base, root, cookie) : 0;
  const run = await fetch(base + "/api/v1/reconciliation/runs", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
  if (!run.ok) throw new Error("Reconciliation request returned " + run.status);
  const result = await wait(base, cookie, "reconciliation/runs", (await run.json() as { _id: string })._id);
  console.log(JSON.stringify({ imports: results, signedFixtures, reconciliation: result }, null, 2));
}

async function wait(base: string, cookie: string, route: string, id: string) {
  const end = Date.now() + 240000;
  while (Date.now() < end) {
    const response = await fetch(base + "/api/v1/" + route + "/" + id, { headers: { cookie } });
    if (!response.ok) throw new Error("Job status returned HTTP " + response.status);
    const item = await response.json() as { status: string; result: unknown; error?: string };
    if (item.status === "PROCESSED") return item.result;
    if (item.status === "DEAD_LETTER") throw new Error(id + " reached dead letter: " + item.error);
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error("Timed out waiting for " + id);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });

