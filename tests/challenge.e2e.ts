import "dotenv/config";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parse } from "csv-parse/sync";
import { money, sum } from "../packages/shared/src/money";

// This suite requires the signed fixture in its own database, before synthetic tests.
test("Signed replay agrees with offline exceptions, source totals and every journal", async t => {
  const base = (process.env.RECONX_API_URL ?? "http://localhost:" + (process.env.API_PORT ?? 8000)) + "/api/v1/";
  const login = await fetch(base + "auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().map(line => line.split(";")[0]).join("; ");
  const get = async (path: string) => {
    const response = await fetch(base + path, { headers: { cookie } });
    assert.equal(response.status, 200, path);
    return response;
  };
  const csv = (raw: string) => parse(raw, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
  const feed = (await readFile("data/webhook_events.jsonl", "utf8")).trim().split(/\r?\n/).map(line =>
    JSON.parse(line) as { gateway: string; event: string; payment_id: string; refund_id?: string; amount: number });
  const expected = new Map<string, number>();
  for (const row of feed) {
    const key = row.event === "payment.captured" ? "capture:" + row.gateway + ":" + row.payment_id
      : row.event === "refund.processed" ? "refund:" + row.gateway + ":" + row.refund_id : undefined;
    if (key) expected.set(key, money(String(row.amount)));
  }
  const dashboard = await (await get("dashboard/overview")).json();
  const result = dashboard.latest;
  assert.ok(result);
  assert.equal(dashboard.failed, 0);
  assert.equal(result.cashExpected, sum([result.cashReceived, result.cashMissing, result.cashInTransit,
    -result.cashOverage, result.cashUnallocated]));
  assert.equal((await (await get("webhooks/events?limit=1&status=PROCESSED")).json()).total, feed.length);
  const imports = (await (await get("imports?limit=100")).json()).items;
  assert.equal(result.examined, sum([feed.length, ...imports.map((row: { result: { accepted: number; rejected: number } }) => {
    assert.equal(row.result.rejected, 0);
    return row.result.accepted;
  })]));
  const payments = await (await get("payments?limit=1&status=SUCCESS")).json();
  const captures = [...expected].filter(([id]) => id.startsWith("capture:"));
  assert.equal(payments.total, captures.length);
  assert.equal(dashboard.paymentVolume, sum(captures.map(([, amount]) => amount)));
  const ledger = csv(await (await get("reports/download/ledger")).text());
  const journals = new Map<string, { debit: number; credit: number }>();
  for (const line of ledger) {
    assert.equal(line.currency, "INR");
    assert.ok(line.side === "debit" || line.side === "credit");
    const journal = journals.get(line.journal_id) ?? { debit: 0, credit: 0 };
    const paise = money(line.amount_paise, "paise");
    assert.ok(paise > 0);
    journal[line.side] = sum([journal[line.side], paise]);
    journals.set(line.journal_id, journal);
  }
  assert.equal(journals.size, expected.size);
  for (const [id, paise] of expected) assert.deepEqual(journals.get(id), { debit: paise, credit: paise }, id);
  const issues = csv(await (await get("reports/download/exceptions")).text());
  const offline = csv(await readFile("output/exceptions.csv", "utf8"));
  const sorted = (rows: Record<string, string>[]) => rows.map(row => JSON.stringify(row)).sort();
  assert.equal(issues.length, result.unmatched);
  assert.deepEqual(sorted(issues), sorted(offline));
  t.diagnostic(JSON.stringify({ events: feed.length, journals: journals.size, captures: captures.length,
    orders: dashboard.orders, matchedOrders: dashboard.matched, issues: issues.length, shortfallPaise: result.cashMissing }));
});
