import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { parse } from "csv-parse";
import { checked, money } from "./money";

export const headers = {
  store_orders: "order_id,created_at,customer_email,subtotal,discount,shipping,total,payment_method,gateway,financial_status,fulfillment_status,delivery_status,delivered_at,tags",
  razorpay_payments: "id,order_receipt,amount,currency,status,method,fee,tax,created_at",
  cashfree_payments: "cf_payment_id,order_id,payment_amount,payment_currency,payment_status,payment_group,payment_time,service_charge,service_tax",
  razorpay_settlements: "settlement_id,type,entity_id,amount,fee,tax,settled_on,utr",
  cashfree_settlements: "settlement_id,transfer_type,reference_id,amount,service_charge,service_tax,settlement_date,utr_no",
  bank_statement: "date,narration,credit,debit,balance",
  cod_remittances: "courier,awb,order_id,cod_collected,remitted_amount,remittance_ref,remittance_date",
  refunds: "refund_id,gateway,order_id,payment_id,amount,status,created_at",
  chargebacks: "dispute_id,gateway,payment_id,amount,reason,status,opened_at",
} as const;

export type Dataset = keyof typeof headers;
export type Gateway = "razorpay" | "cashfree";
export type Kind = "order" | "payment" | "settlement" | "bank" | "cod" | "refund" | "chargeback";
export type Raw = Record<string, string>;
export type Evidence = {
  sourceId: string; source: Dataset | "signed_webhook" | "replay_fixture"; line: number; raw: Raw;
  kind: Kind; key: string; id: string; date: string; currency: string; amount: number;
  gateway?: Gateway; orderId?: string; paymentId?: string; status?: string; fee?: number;
  tax?: number; ref?: string; entity?: string; category?: string; bankDebit?: number; bankBalance?: number;
  delivered?: string; collected?: number; courier?: string;
  evidenceStatus?: "not_provided"; financialImpact?: number;
};

export const digest = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
export const paymentKey = (gateway: Gateway | undefined, id: string) => `${gateway ?? ""}:${id}`;
export const istDay = (date: string) => new Date(Date.parse(date) + 19_800_000).toISOString().slice(0, 10);
export const elapsedDays = (start: string, end: string) => (Date.parse(istDay(end)) - Date.parse(istDay(start))) / 86_400_000;

export function timestamp(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) throw new Error("Invalid timestamp");
  const calendarDay = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(calendarDay.valueOf()) || calendarDay.toISOString().slice(0, 10) !== value.slice(0, 10)
    || Number(value.slice(11, 13)) > 23) throw new Error("Invalid calendar date or time");
  return new Date(value).toISOString();
}

function sourceDate(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return timestamp(`${value}T00:00:00+05:30`);
  const cashfree = /^(\d{2})[-/](\d{2})[-/](\d{4})(?: (\d{2}:\d{2}:\d{2}))?$/.exec(value);
  if (cashfree) return timestamp(`${cashfree[3]}-${cashfree[2]}-${cashfree[1]}T${cashfree[4] ?? "00:00:00"}+05:30`);
  const bank = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(value);
  if (bank) {
    const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(bank[2]) + 1;
    return timestamp(`${bank[3]}-${String(month).padStart(2, "0")}-${bank[1]}T00:00:00+05:30`);
  }
  return timestamp(value);
}

export function gateway(value: string): Gateway {
  if (value !== "razorpay" && value !== "cashfree") throw new Error("Unrecognized gateway");
  return value;
}

function allowed(value: string, options: string[]): string {
  if (!options.includes(value)) throw new Error(`Invalid value for ${options.join("/")}`);
  return value;
}

function required(value: string, field: string): string {
  if (!value.trim()) throw new Error(`Missing ${field}`);
  return value;
}

export function normalize(source: Dataset, raw: Raw, sourceId: string, line: number): Evidence {
  const base = { source, raw, sourceId, line, currency: "INR" };
  const r = (key: string) => required(raw[key], key);
  const m = (key: string, paise = false) => money(raw[key], paise ? "paise" : "rupees");
  const d = (key: string) => sourceDate(raw[key]);
  const rz = source.startsWith("razorpay");
  let result: Evidence;
  switch (source) {
    case "store_orders": {
      const id = r("order_id");
      const amount = m("total");
      for (const key of ["subtotal", "discount", "shipping"]) if (m(key) < 0) throw new Error(`Negative order ${key}`);
      result = { ...base, kind: "order", key: id, id, orderId: id, date: d("created_at"), amount,
        category: allowed(raw.payment_method, ["prepaid", "cod", "none"]), gateway: raw.gateway ? gateway(raw.gateway) : undefined,
        status: allowed(raw.financial_status, ["paid", "pending", "refunded", "partially_refunded"]),
        delivered: raw.delivered_at ? d("delivered_at") : undefined };
      if (raw.delivery_status === "delivered" && !result.delivered) throw new Error("Delivered order has no delivery timestamp");
      break;
    }
    case "razorpay_payments":
    case "cashfree_payments": {
      const provider = rz ? "razorpay" : "cashfree";
      const id = r(rz ? "id" : "cf_payment_id");
      const status = rz ? allowed(raw.status, ["captured", "failed"]) : allowed(raw.payment_status, ["SUCCESS", "FAILED"]);
      if (rz && !/^\d+$/.test(raw.created_at)) throw new Error("Invalid Unix timestamp");
      const date = rz ? new Date(checked(Number(raw.created_at) * 1000)).toISOString() : d("payment_time");
      result = { ...base, kind: "payment", key: paymentKey(provider, id), id, paymentId: id, gateway: provider,
        orderId: raw[rz ? "order_receipt" : "order_id"].trim() || undefined, currency: r(rz ? "currency" : "payment_currency"),
        status: ["captured", "SUCCESS"].includes(status) ? "SUCCESS" : "FAILED", date,
        amount: m(rz ? "amount" : "payment_amount", rz), fee: m(rz ? "fee" : "service_charge", rz), tax: m(rz ? "tax" : "service_tax", rz) };
      break;
    }
    case "razorpay_settlements":
    case "cashfree_settlements": {
      const provider = rz ? "razorpay" : "cashfree";
      const id = r("settlement_id");
      const entity = r(rz ? "entity_id" : "reference_id");
      const category = allowed(raw[rz ? "type" : "transfer_type"].toLowerCase(), ["payment", "refund", "adjustment"]);
      result = { ...base, kind: "settlement", key: JSON.stringify([provider, id, category, entity]), id,
        ...(category === "payment" && { paymentId: entity }),
        gateway: provider, entity, category, ref: r(rz ? "utr" : "utr_no"), date: d(rz ? "settled_on" : "settlement_date"),
        amount: m("amount", rz), fee: m(rz ? "fee" : "service_charge", rz), tax: m(rz ? "tax" : "service_tax", rz) };
      if (!result.amount || (category === "payment") !== (result.amount > 0)) throw new Error("Settlement allocation sign disagrees with type");
      break;
    }
    case "bank_statement": {
      const id = digest(JSON.stringify(headers.bank_statement.split(",").map(field => raw[field])));
      const amount = raw.credit ? m("credit") : 0;
      const bankDebit = raw.debit ? m("debit") : 0;
      const [channel, ref, description = ""] = r("narration").split("/");
      const category = channel === "NEFT" && (ref?.startsWith("UTR") || /RAZORPAY|CASHFREE/i.test(description)) ? "gateway"
        : channel === "IMPS" && (ref?.includes("-REM-") || /COD REMIT/i.test(description)) ? "cod" : undefined;
      if (bankDebit < 0 || (amount < 0 && category !== "gateway") || Boolean(amount) === Boolean(bankDebit)) throw new Error("Expected one valid bank movement");
      result = { ...base, kind: "bank", key: id, id, amount, bankDebit, bankBalance: m("balance"),
        date: d("date"), category, ref: category ? required(ref ?? "", "bank transfer reference") : undefined };
      break;
    }
    case "cod_remittances": {
      const id = r("awb");
      const courier = r("courier");
      result = { ...base, kind: "cod", key: JSON.stringify([courier, id]), id, courier, orderId: r("order_id"),
        ref: r("remittance_ref"), amount: m("remitted_amount"), collected: m("cod_collected"), date: d("remittance_date") };
      if (result.amount < 0 || result.collected! <= 0) throw new Error("Invalid COD movement");
      break;
    }
    case "refunds":
    case "chargebacks": {
      const refund = source === "refunds";
      const id = r(refund ? "refund_id" : "dispute_id");
      const provider = gateway(raw.gateway);
      result = { ...base, kind: refund ? "refund" : "chargeback", key: paymentKey(provider, id), id, gateway: provider,
        orderId: refund ? r("order_id") : undefined, paymentId: r("payment_id"), amount: m("amount"),
        status: allowed(raw.status, refund ? ["processed", "failed"] : ["open", "lost", "won"]),
        date: d(refund ? "created_at" : "opened_at") };
      if (!refund) {
        result.evidenceStatus = "not_provided";
        result.financialImpact = result.status === "won" ? 0 : result.amount;
      }
      break;
    }
  }
  if (!/^[A-Z]{3}$/.test(result.currency)) throw new Error("Invalid currency");
  if (["payment", "refund", "chargeback"].includes(result.kind) && result.amount <= 0) throw new Error("Expected a positive transaction");
  if (result.kind === "order" && result.amount < 0) throw new Error("Negative order total");
  if ((result.fee ?? 0) < 0 || (result.tax ?? 0) < 0) throw new Error("Negative fee or GST");
  return result;
}

export type ImportRow = { line: number; evidence: Evidence } | { line: number; raw: string; error: string };

export class CsvInputError extends Error {
  constructor(message: string, readonly lines: number, readonly raw: string) { super(message); }
}

export async function* readCsv(input: string | Readable, source: Dataset, fileId: string): AsyncGenerator<ImportRow> {
  const stream = typeof input === "string" ? createReadStream(input) : input;
  const parser = parse({ bom: true, info: true, raw: true, relax_column_count: true, max_record_size: 128 * 1024 });
  stream.on("error", (error: Error) => parser.destroy(error));
  stream.pipe(parser);
  let columns: string[] | undefined;
  let line = 1;
  try {
    for await (const item of parser as AsyncIterable<{ record: string[]; raw: string; info: { lines: number } }>) {
      const start = line;
      line = item.info.lines + 1;
      if (!columns) {
        columns = item.record;
        if (new Set(columns).size !== columns.length || [...columns].sort().join() !== headers[source].split(",").sort().join()) {
          throw new CsvInputError(`Unexpected CSV headers for ${source}`, start, item.raw);
        }
        continue;
      }
      try {
        if (item.record.length !== columns.length) throw new Error("Column count differs from header");
        const raw = Object.fromEntries(columns.map((column, index) => [column, item.record[index]]));
        yield { line: start, evidence: normalize(source, raw, `${fileId}:${start}`, start) };
      } catch (error) {
        yield { line: start, raw: item.raw, error: (error as Error).message };
      }
    }
    if (!columns) throw new CsvInputError("Missing CSV header", 1, "");
  } finally {
    stream.destroy();
    parser.destroy();
  }
}
