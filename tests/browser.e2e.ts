import "dotenv/config";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright-core";

test("Browser workflow covers sign-in, run inspection, investigation, detail and CSV download", { timeout: 180000 }, async t => {
  const base = process.env.RECONX_WEB_URL ?? "http://localhost:3000";
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(base + "/");
  await page.getByRole("heading", { name: "Sign in to ReconX" }).waitFor();
  await page.getByLabel("Work email").fill(process.env.ADMIN_EMAIL ?? "");
  await page.getByLabel("Password", { exact: true }).fill(process.env.ADMIN_PASSWORD ?? "");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor({ timeout: 15000 });
  await page.getByRole("heading", { name: "Payment & settlement activity" }).waitFor();
  assert.ok(await page.getByText("Total orders", { exact: true }).isVisible());

  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Reconciliation", exact: true }).click();
  await page.getByRole("button", { name: "Start reconciliation", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start run", exact: true }).click();
  await page.getByText("Reconciliation queued", { exact: true }).waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
  await page.getByRole("heading", { name: "Matching results" }).waitFor({ timeout: 45000 });

  await nav.getByRole("link", { name: "Exceptions", exact: true }).click();
  await page.getByRole("button", { name: "Investigate" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Status", exact: true }).selectOption("INVESTIGATING");
  await dialog.getByLabel("Investigation notes").fill("Synthetic browser verification");
  await dialog.getByRole("button", { name: "Save investigation" }).click();
  await page.getByText("Investigation updated", { exact: true }).waitFor();
  await dialog.getByRole("link", { name: "Open source evidence" }).click();
  await page.getByRole("heading", { name: "Matching explanation" }).waitFor();

  await nav.getByRole("link", { name: "Reports", exact: true }).click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download All exceptions", exact: true }).click();
  const csv = await readFile((await (await downloaded).path())!, "utf8");
  assert.match(csv, /^issue_type,order_id,payment_id,amount,explanation/m);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open navigation" }).click();
  await nav.getByRole("link", { name: "Overview", exact: true }).click();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.deepEqual(errors, []);
});

