import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { csvLine } from "../packages/shared/src/csv";
import { rupees } from "../packages/shared/src/money";
import { reconcile } from "../packages/shared/src/reconcile";
import { Dataset, Evidence, headers, readCsv } from "../packages/shared/src/source";
import { eventEvidence, parseEvent } from "../packages/shared/src/webhook";

async function main() {
  const [directory = "data", output = "output"] = process.argv.slice(2).filter(value => value !== "--csv-only");
  const evidence: Evidence[] = [];
  const rejected: unknown[][] = [];
  for (const source of Object.keys(headers) as Dataset[]) {
    const file = `${source}.csv`;
    for await (const row of readCsv(join(directory, file), source, file)) {
      if ("evidence" in row) evidence.push(row.evidence);
      else rejected.push([file, row.line, row.error, row.raw]);
    }
  }
  if (!process.argv.includes("--csv-only")) {
    let index = 0;
    const fixture = createInterface({ input: createReadStream(join(directory, "webhook_events.jsonl")), crlfDelay: Infinity });
    for await (const line of fixture) {
      index++;
      try {
        const { event, at, ...data } = JSON.parse(line);
        evidence.push(eventEvidence(parseEvent({ id: String(index), type: event, created_at: at, data }), "replay_fixture", index));
      } catch (error) {
        rejected.push(["webhook_events.jsonl", index, (error as Error).message, line]);
      }
    }
  }
  const result = reconcile(evidence);
  await mkdir(output, { recursive: true });
  await writeFile(join(output, "exceptions.csv"), csvLine(["issue_type", "order_id", "payment_id", "amount", "explanation"])
    + result.exceptions.map(row => csvLine([row.code, row.orderId, row.paymentId ?? row.settlementId, rupees(row.exposure || Math.abs(row.actual)), row.explanation])).join(""));
  await writeFile(join(output, "rejected.csv"), csvLine(["file", "line", "error", "raw"]) + rejected.map(csvLine).join(""));
  console.log(JSON.stringify({ ...result.summary, rejected: rejected.length }, null, 2));
  if (rejected.length) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
