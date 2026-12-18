import "dotenv/config";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { headers } from "../packages/shared/src/source";

async function main() {
  const base = process.env.RECONX_API_URL ?? "http://localhost:" + (process.env.API_PORT ?? 8000);
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (!email || !password) throw new Error("Seed requires ADMIN_EMAIL and ADMIN_PASSWORD");
  const root = process.argv[2] ?? "data";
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
  const run = await fetch(base + "/api/v1/reconciliation/runs", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
  if (!run.ok) throw new Error("Reconciliation request returned " + run.status);
  const result = await wait(base, cookie, "reconciliation/runs", (await run.json() as { _id: string })._id);
  console.log(JSON.stringify({ imports: results, reconciliation: result }, null, 2));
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

