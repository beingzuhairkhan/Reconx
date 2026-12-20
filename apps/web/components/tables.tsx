"use client";

import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowUpRight, ChevronLeft, ChevronRight, CircleAlert, Filter, Inbox, Search } from "lucide-react";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { api, day, money, number, title } from "../lib/client";
import { Button, button, Modal, ModalClose } from "./ui";

export type Row = {
  _id: string; id?: string; eventId?: string; action?: string; actor?: string; type?: string; source?: string; kind?: string; category?: string;
  reference?: string; code?: string; status?: string; certainty?: string; stage?: string; severity?: string; note?: string; explanation?: string;
  orderId?: string; paymentId?: string; settlementId?: string; gateway?: string; ref?: string; date?: string; createdAt?: string; detectedAt?: string; at?: string;
  currency?: string; amount?: number; bankDebit?: number; difference?: number; expected?: number; actual?: number; exposure?: number; progress?: number; error?: string;
  input?: Record<string, string>; result?: Record<string, unknown>; lines?: { account: string; side: string; amount: number }[];
  sourceIds?: string[]; line?: number; raw?: Record<string, string>; fields?: string[];
  fee?: number; tax?: number; courier?: string; collected?: number; entity?: string; evidenceStatus?: string; financialImpact?: number;
};
export type PageData = { items: Row[]; nextCursor?: string; limit: number };
export type Dates = { from?: string; to?: string };

export function Status({ value }: { value?: string }) {
  if (!value) return <span className="muted">—</span>;
  const key = value.toUpperCase();
  const tone = ["PROCESSED", "SUCCESS", "RESOLVED", "EXACT", "DELIVERED", "PAID", "WON"].includes(key) ? "teal" :
    ["FAILED", "DEAD_LETTER", "HIGH", "REVIEW", "LOST", "OPEN"].includes(key) ? "red" :
    ["INVESTIGATING", "PENDING", "QUEUED", "PROCESSING", "MEDIUM", "RECEIVED"].includes(key) ? "amber" : "blue";
  return <span className={"status " + tone}><i /> {title(value)}</span>;
}

export function Loading() {
  return <div className="loading" role="status" aria-label="Loading data"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div>;
}

export function Empty({ text }: { text: string }) {
  return <div className="empty"><Inbox size={24} /><p>{text}</p></div>;
}

export function Problem({ error, retry }: { error: Error; retry: () => void }) {
  return <div className="empty error-text" role="alert"><CircleAlert size={22} /><p>{error.message}</p><Button onClick={retry}>Try again</Button></div>;
}

export function queryString(value: Record<string, string | number | undefined>) {
  return new URLSearchParams(Object.entries(value).flatMap(([key, item]) => item === "" || item === undefined ? [] : [[key, String(item)]])).toString();
}

function Investigation({ row }: { row: Row }) {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: (value: { status: string; note: string }) => api("reconciliation/exceptions/" + row._id, { method: "PATCH", body: JSON.stringify(value) }),
    onSuccess: () => { void client.invalidateQueries(); toast.success("Investigation updated"); },
    onError: error => toast.error(error.message),
  });
  const [state, setState] = useState(row.status ?? "OPEN");
  return <Modal title={title(row.code ?? "Exception")} description={row.explanation ?? "Review source evidence."}
    trigger={<Button variant="ghost" className="short">Investigate <ArrowUpRight size={14} /></Button>}>
    <dl className="review-summary">
      <div><dt>Exception ID</dt><dd className="mono">{row._id}</dd></div><div><dt>Detected</dt><dd>{day(row.detectedAt)}</dd></div>
      <div><dt>Expected</dt><dd>{money(row.expected ?? 0, row.currency)}</dd></div><div><dt>Actual</dt><dd>{money(row.actual ?? 0, row.currency)}</dd></div>
      <div><dt>Difference (paise)</dt><dd>{row.difference ?? 0}</dd></div><div><dt>Severity</dt><dd><Status value={row.severity} /></dd></div>
      <div><dt>Outstanding exposure</dt><dd>{money(row.exposure ?? 0, row.currency)}</dd></div>
    </dl>
    {row.sourceIds?.[0] && <Link className="text-link" href={"/transactions/" + encodeURIComponent(row.sourceIds[0])}>Open source evidence <ArrowUpRight size={15} /></Link>}
    <form className="form-stack" onSubmit={async event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      await mutation.mutateAsync({ status: state, note: String(fields.get("note")) }).catch(() => undefined);
    }}>
      <label>Status<select value={state} onChange={event => setState(event.target.value)}>
        {["OPEN", "INVESTIGATING", "RESOLVED", "IGNORED"].map(status => <option key={status} value={status}>{title(status)}</option>)}</select></label>
      <label>Investigation notes<textarea name="note" rows={3} maxLength={2000} defaultValue={row.note}
        required={["RESOLVED", "IGNORED"].includes(state)} placeholder="Record your findings or reason for closure" /></label>
      <div className="dialog-actions"><ModalClose asChild><Button type="button">Close</Button></ModalClose>
        <Button variant="primary" disabled={mutation.isPending}>{mutation.isPending ? "Saving…" : "Save investigation"}</Button></div>
    </form>
  </Modal>;
}

type Column = { header: string; cell: (row: Row) => ReactNode };
const dateColumn: Column = { header: "Date (IST)", cell: row => day(row.date ?? row.createdAt ?? row.at) };
const orderColumn: Column = { header: "Order", cell: row => <span className="mono">{row.orderId ?? "—"}</span> };
const gatewayColumn: Column = { header: "Gateway", cell: row => row.gateway ? title(row.gateway) : "—" };
const statusColumn: Column = { header: "Status", cell: row => <Status value={row.status ?? row.certainty} /> };
const amountColumn: Column = { header: "Amount", cell: row => row.amount === undefined ? "—" : money(row.bankDebit ? -row.bankDebit : row.amount, row.currency) };
const detailLink = (row: Row, label: string, sourceId = row._id) =>
  <Link prefetch={false} className="table-link mono" href={"/transactions/" + encodeURIComponent(sourceId)}>{label} <ArrowUpRight size={13} /></Link>;

function ledgerDialog(row: Row) {
  return <Modal title={title(row.type ?? "Journal")} description={row._id}
    trigger={<Button variant="ghost" className="short">View lines <ArrowUpRight size={14} /></Button>}>
    <div className="table-scroll"><table><thead><tr><th>Account</th><th>Side</th><th>Amount</th></tr></thead>
      <tbody>{row.lines?.map((line, index) => <tr key={index}><td>{title(line.account)}</td><td>{title(line.side)}</td><td>{money(line.amount, row.currency)}</td></tr>)}</tbody></table></div>
  </Modal>;
}

function columns(mode: string): Column[] {
  if (mode === "exceptions" || mode === "matches") return [
    { header: "Finding", cell: row => <><strong>{title(row.code ?? "")}</strong><small>{row.explanation}</small></> },
    { header: "Reference", cell: row => row.sourceIds?.[0] ? detailLink(row, row.orderId ?? row.paymentId ?? row.settlementId ?? "Source evidence", row.sourceIds[0]) : "—" },
    { header: "Difference", cell: row => money(row.difference ?? 0, row.currency) }, dateColumn,
    ...(mode === "exceptions" ? [{ header: "Severity", cell: (row: Row) => <Status value={row.severity} /> }] : []), statusColumn,
    ...(mode === "exceptions" ? [{ header: "Investigation", cell: (row: Row) => <Investigation row={row} /> }] : []),
  ];
  if (mode === "audit-logs") return [
    { header: "Action", cell: row => <strong>{title(row.action ?? "")}</strong> },
    { header: "Reference", cell: row => <span className="mono">{row.reference}</span> },
    { header: "Actor", cell: row => <span className="mono">{row.actor}</span> }, dateColumn,
  ];
  if (mode === "webhook-events") return [
    { header: "Event ID", cell: row => <strong className="mono">{row.eventId}</strong> }, gatewayColumn, orderColumn,
    { header: "Payment", cell: row => row.gateway && row.paymentId ? detailLink(row, row.paymentId, row.gateway + ":" + row.paymentId) : "—" },
    dateColumn, statusColumn,
  ];
  if (mode === "ledger") return [
    { header: "Journal type", cell: row => <strong>{title(row.type ?? "")}</strong> },
    { header: "Source", cell: row => row.source ? detailLink(row, row.source, row.source) : "—" },
    { header: "Posting", cell: row => row.lines?.length ? money(row.lines.reduce((total, line) => total + (line.side === "debit" ? line.amount : 0), 0), row.currency) : "—" },
    dateColumn, { header: "Journal", cell: ledgerDialog },
  ];
  if (mode === "imports") return [
    { header: "Source", cell: row => <strong>{title(row.input?.source ?? "")}</strong> }, dateColumn, statusColumn,
    { header: "Progress", cell: row => <><progress value={row.progress ?? 0} max={100} /> {row.progress ?? 0}%</> },
    { header: "Accepted / rejected", cell: row => row.result ? String(row.result.accepted) + " / " + String(row.result.rejected) : row.error ?? "—" },
    { header: "Rejections", cell: row => <a className="text-link" href={"/api/recon/imports/" + row._id + "/errors"}><ArrowDownToLine size={15} /> CSV</a> },
  ];
  if (mode === "settlements") return [
    { header: "Settlement", cell: row => detailLink(row, row.id ?? "Allocation") }, gatewayColumn,
    { header: "Reference", cell: row => <><strong>{row.ref}</strong><small>{row.entity}</small></> },
    dateColumn, { ...amountColumn, header: "Gross" },
    { header: "Fee", cell: row => money(row.fee ?? 0) }, { header: "GST", cell: row => money(row.tax ?? 0) },
    { header: "Net", cell: row => money((row.amount ?? 0) - (row.fee ?? 0) - (row.tax ?? 0)) },
  ];
  if (mode === "bank-statements") return [
    { header: "Bank reference", cell: row => detailLink(row, row.ref ?? row.id?.slice(0, 14) ?? "Bank entry") },
    dateColumn, { header: "Movement", cell: row => row.bankDebit ? "Debit" : "Credit" }, amountColumn,
    { header: "Channel", cell: row => row.category === "cod" ? "Courier" : row.category === "gateway" ? "Gateway" : "Other" },
  ];
  if (mode === "cod-remittances") return [
    { header: "Courier / AWB", cell: row => detailLink(row, row.courier + " / " + row.id) }, orderColumn,
    { header: "Remittance", cell: row => row.ref }, dateColumn,
    { header: "Collected", cell: row => money(row.collected ?? 0) }, { ...amountColumn, header: "Remitted" },
  ];
  if (mode === "chargebacks") return [
    { header: "Dispute", cell: row => detailLink(row, row.id ?? "Dispute") }, gatewayColumn,
    { header: "Payment", cell: row => row.paymentId }, dateColumn, amountColumn, statusColumn,
    { header: "Expected deduction", cell: row => money(row.financialImpact ?? 0, row.currency) },
    { header: "Evidence", cell: row => title(row.evidenceStatus ?? "not_provided") },
  ];
  return [
    { header: "Reference", cell: row => detailLink(row, row.id ?? row._id) }, orderColumn, gatewayColumn, dateColumn, amountColumn, statusColumn,
  ];
}

const dateOnly = ["imports", "audit-logs", "ledger"];
export function RecordTable({ endpoint, mode, dates, initialSearch = "", filters = true, presetCertainty }: {
  endpoint: string; mode: string; dates: Dates; initialSearch?: string; filters?: boolean; presetCertainty?: string;
}) {
  const [page, setPage] = useState(1);
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [fields, setFields] = useState<Record<string, string>>({ ...(initialSearch && { q: initialSearch }) });
  const [advanced, setAdvanced] = useState(false);
  const filterKey = queryString({ ...dates, certainty: presetCertainty, ...fields });
  const [cursorContext, setCursorContext] = useState(filterKey);
  useEffect(() => {
    setPage(1);
    setCursors([undefined]);
    setCursorContext(filterKey);
  }, [filterKey]);
  const activePage = cursorContext === filterKey ? page : 1;
  const cursor = cursors[activePage - 1];
  const query = queryString({ ...dates, certainty: presetCertainty, ...fields, cursor });
  const list = useQuery({ queryKey: [endpoint, query], queryFn: () => api<PageData>(endpoint + "?" + query),
    refetchInterval: ["imports", "webhook-events"].includes(mode) ? 4000 : undefined });
  const cols = columns(mode);
  const apply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFields(Object.fromEntries(new FormData(event.currentTarget).entries()) as Record<string, string>);
    setPage(1);
    setCursors([undefined]);
  };
  return <section className="panel record-panel">
    {filters && <form className="table-filters" onSubmit={apply}>
      <div className="filter-row">
        {mode !== "imports" && mode !== "matches" && <label className="filter-search"><Search size={16} />
          <input name="q" aria-label="Exact reference" placeholder="Search exact reference" defaultValue={initialSearch} /></label>}
        {!dateOnly.includes(mode) && <>
          {!["cod-remittances", "bank-statements"].includes(mode) && <select aria-label="Filter by gateway" name="gateway"><option value="">All gateways</option><option value="razorpay">Razorpay</option><option value="cashfree">Cashfree</option></select>}
          {mode === "exceptions" && <>
            <select name="severity" aria-label="Filter by severity"><option value="">All severities</option>{["high", "medium", "info"].map(item => <option key={item} value={item}>{title(item)}</option>)}</select>
            <select name="status" aria-label="Investigation status"><option value="">All statuses</option>{["OPEN", "INVESTIGATING", "RESOLVED", "IGNORED"].map(item => <option key={item} value={item}>{title(item)}</option>)}</select>
          </>}
          <Button type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}><Filter size={15} /> More filters</Button>
        </>}
        <Button type="submit" variant="primary">Apply filters</Button>
      </div>
      {!dateOnly.includes(mode) && <div className="filter-row advanced" hidden={!advanced}>
        {!["settlements", "bank-statements", "chargebacks"].includes(mode) && <label>Order ID<input name="orderId" /></label>}
        {!["cod-remittances", "bank-statements"].includes(mode) && <label>Payment ID<input name="paymentId" /></label>}
        {["exceptions", "matches", "settlements"].includes(mode) && <label>Settlement ID<input name="settlementId" /></label>}
        {["exceptions", "matches"].includes(mode) && <><label>Exception type<input name="code" placeholder="e.g. MISSING_SETTLEMENT" /></label>
          <label>Stage<select name="stage"><option value="">All stages</option>{["orders", "settlements", "bank", "cod", "refunds", "chargebacks"].map(item => <option key={item} value={item}>{title(item)}</option>)}</select></label></>}
        {mode !== "webhook-events" && <><label>Minimum paise<input name="min" type="number" /></label><label>Maximum paise<input name="max" type="number" /></label></>}
        <label>Sort<select name="sort"><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="amount">Highest amount</option></select></label>
      </div>}
    </form>}
    {list.isPending ? <Loading /> : list.error ? <Problem error={list.error} retry={() => void list.refetch()} /> :
      list.data.items.length === 0 ? <Empty text="No records match the selected filters." /> :
      <div className="table-scroll"><table><thead><tr>{cols.map(column => <th key={column.header}>{column.header}</th>)}</tr></thead><tbody>
        {list.data.items.map(row => <tr key={row._id}>{cols.map(column => <td key={column.header}>{column.cell(row)}</td>)}</tr>)}
      </tbody></table></div>}
    {list.data && <div className="table-footer"><span>Showing {number(list.data.items.length)} records</span>
      <div><Button aria-label="Previous page" disabled={activePage <= 1} onClick={() => setPage(activePage - 1)}><ChevronLeft size={16} /></Button>
        <span>Page {activePage}</span>
        <Button aria-label="Next page" disabled={!list.data.nextCursor} onClick={() => {
          if (!list.data?.nextCursor) return;
          const nextPage = activePage + 1;
          setCursors(previous => [...previous.slice(0, nextPage - 1), list.data!.nextCursor]);
          setPage(nextPage);
        }}><ChevronRight size={16} /></Button></div></div>}
  </section>;
}

export function ExportButton({ type, runId }: { type: string; runId?: string }) {
  return <a className={button()} href={"/api/recon/reports/download/" + type + (runId ? "?runId=" + encodeURIComponent(runId) : "")}>
    <ArrowDownToLine size={16} /> Export CSV</a>;
}

