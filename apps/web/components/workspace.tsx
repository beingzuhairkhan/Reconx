"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, ArrowDownToLine, ArrowLeft, ArrowRight, Bell, CalendarRange, ChevronDown, ChevronRight, FileSpreadsheet,
  GitCompareArrows, LogOut, Menu, Moon, Play, Search, Sun, Upload, Waypoints, X } from "lucide-react";
import { FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Viewer } from "../lib/backend";
import { api, day, money, number, title } from "../lib/client";
import { nav } from "../lib/nav";
import { Dashboard } from "./dashboard";
import { Dates, Empty, ExportButton, Loading, PageData, Problem, queryString, RecordTable, Row, Status } from "./tables";
import { Button, button, Modal, ModalClose } from "./ui";

const route = (id: string) => id === "overview" ? "/" : "/" + id;

export function Workspace({ user, active, detail }: { user: Viewer; active: string; detail?: string }) {
  const entry = nav.find(item => item.id === active)!;
  const router = useRouter();
  const search = useRef<HTMLInputElement>(null);
  const [dates, setDates] = useState<Dates>({});
  const [term, setTerm] = useState("");
  const [menu, setMenu] = useState(false);
  const [dark, setDark] = useState(false);
  useEffect(() => {
    try { setDates(JSON.parse(sessionStorage.getItem("reconx-range") ?? "{}")); } catch { setDates({}); }
    setDark(localStorage.getItem("reconx-theme") === "dark");
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); search.current?.focus(); }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const health = useQuery({ queryKey: ["queues"], queryFn: () => api<{ activeWorkers: number; queues: { _id: { status: string; queue: string }; count: number }[] }>("operations/queues"),
    refetchInterval: 8000 });
  const pending = health.data?.queues.filter(item => ["RECEIVED", "PROCESSING", "QUEUED", "FAILED"].includes(item._id.status)).reduce((sum, item) => sum + item.count, 0) ?? 0;
  const notifications = health.data?.queues.filter(item => item._id.queue === "notification").reduce((sum, item) => sum + item.count, 0) ?? 0;
  const groups = [...new Set(nav.map(item => item.group))];
  const range = dates.from || dates.to ? [dates.from ? day(dates.from) : "Any date", dates.to ? day(dates.to) : "Present"].join(" – ") : "All dates";
  const [searchTerm, setSearchTerm] = useState("");
  const matches = useQuery({ queryKey: ["global", searchTerm], enabled: Boolean(searchTerm), queryFn: async () => {
    const q = "?q=" + encodeURIComponent(searchTerm) + "&limit=8";
    const results = await Promise.all(["payments", "orders", "settlements", "bank-transactions", "cod-remittances"].map(path => api<PageData>(path + q)));
    return results.flatMap(result => result.items).slice(0, 20);
  } });
  return <div className="workspace">
    {menu && <button type="button" className="mobile-scrim" aria-label="Close navigation" onClick={() => setMenu(false)} />}
    <aside className={"sidebar" + (menu ? " opened" : "")}>
      <Link href="/" className="brand"><span><Waypoints size={22} /></span>ReconX</Link>
      <div className="workspace-id"><div className="workspace-mark">R</div><div><strong>Finance workspace</strong><small>Reconciliation console</small></div></div>
      <nav aria-label="Main navigation">{groups.map(group => <div className="nav-group" key={group}><p>{group}</p>
        {nav.filter(item => item.group === group).map(({ id, label, icon: Icon }) =>
          <Link href={route(id)} key={id} aria-current={active === id ? "page" : undefined} onClick={() => setMenu(false)}>
            <Icon size={17} strokeWidth={1.85} /><span>{label}</span>{active === id && <span className="nav-marker" />}
          </Link>)}</div>)}</nav>
      <div className="sidebar-foot"><span className="avatar">{user.email.slice(0, 2).toUpperCase()}</span><div><strong>{user.email.split("@")[0]}</strong><small>{title(user.role)}</small></div>
        <button type="button" className="icon-button" aria-label="Sign out" onClick={async () => {
          try { await api("auth/logout", { method: "POST" }); window.location.assign("/login"); }
          catch (error) { toast.error((error as Error).message); }
        }}><LogOut size={17} /></button></div>
    </aside>

    <div className="main">
      <header className="topbar">
        <button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMenu(true)}><Menu size={21} /></button>
        <div className="breadcrumbs"><span>Workspace</span><ChevronRight size={15} /><strong>{entry.label}</strong></div>
        <div className="top-actions">
          <form className="global-search" role="search" onSubmit={event => { event.preventDefault(); if (term.trim()) setSearchTerm(term.trim()); }}>
            <Search size={17} /><input ref={search} value={term} onChange={event => setTerm(event.target.value)} aria-label="Global search"
              placeholder="Find a reference…" maxLength={128} /><kbd>Ctrl K</kbd>
          </form>
          <Modal title="Date range" description="Filter the workspace by source date in India Standard Time."
            trigger={<Button className="date-button"><CalendarRange size={16} /><span>{range}</span><ChevronDown size={14} /></Button>}>
            <form className="form-stack" onSubmit={event => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const from = String(form.get("from") ?? ""); const to = String(form.get("to") ?? "");
              if (from && to && from > to) { toast.error("Start date must precede end date"); return; }
              const next = { ...(from && { from }), ...(to && { to }) };
              sessionStorage.setItem("reconx-range", JSON.stringify(next)); setDates(next); toast.success("Date range updated");
            }}>
              <label>From<input name="from" type="date" defaultValue={dates.from} /></label>
              <label>To<input name="to" type="date" defaultValue={dates.to} /></label>
              <div className="dialog-actions"><Button type="reset" onClick={() => { setDates({}); sessionStorage.removeItem("reconx-range"); }}>Clear range</Button>
                <Button variant="primary">Apply dates</Button><ModalClose asChild><Button type="button">Close</Button></ModalClose></div>
            </form>
          </Modal>
          <span className={"system-indicator " + (health.error || health.data?.activeWorkers === 0 ? "offline" : "")}>
            <i /> {health.error ? "Unavailable" : health.isPending ? "Connecting" : health.data?.activeWorkers === 0 ? "Worker offline" : pending ? pending + " processing" : "Queue idle"}
          </span>
          <Modal title="Notifications" description="Delivery jobs for high-severity reconciliation exceptions."
            trigger={<button className="icon-button bell" aria-label="Notifications"><Bell size={18} />{notifications > 0 && <i />}</button>}>
            {health.data?.queues.filter(item => item._id.queue === "notification").map(item =>
              <div className="health-line" key={item._id.status}><Status value={item._id.status} /><strong>{item.count}</strong></div>)}
            {!notifications && <Empty text="No notification jobs yet." />}
          </Modal>
          <button className="icon-button theme-toggle" aria-label={dark ? "Use light theme" : "Use dark theme"} onClick={() => {
            const theme = dark ? "light" : "dark"; setDark(!dark); localStorage.setItem("reconx-theme", theme); document.documentElement.dataset.theme = theme;
          }}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
          <span className="avatar top-avatar" title={user.email}>{user.email.slice(0, 2).toUpperCase()}</span>
        </div>
      </header>

      <main className="content">
        {searchTerm && <section className="panel global-results">
          <div className="panel-head"><div><h2>Search results</h2><p>Exact references matching {searchTerm}</p></div>
            <button className="icon-button" aria-label="Clear results" onClick={() => setSearchTerm("")}><X size={18} /></button></div>
          {matches.isPending ? <Loading /> : matches.error ? <Problem error={matches.error} retry={() => void matches.refetch()} /> :
            matches.data?.length ? <div className="activity-list">{matches.data.map(row => <div key={row._id}><Link className="text-link"
              href={"/transactions/" + encodeURIComponent(row._id)}>{row.id ?? row.ref} <ArrowRight size={14} /></Link><small>{title(row.kind ?? "")}</small></div>)}</div> :
              <Empty text="No matching references." />}
        </section>}
        {detail ? <Detail id={detail} /> : active === "overview" ? <Dashboard dates={dates} /> :
          active === "reconciliation" ? <Reconciliation dates={dates} /> :
          active === "reports" ? <Reports /> :
          active === "settings" ? <SettingsPanel user={user} dates={dates} /> :
          <><div className="page-head"><div><h1>{entry.label}</h1><p>{descriptions[active]}</p></div>
            {exports[active] && <ExportButton type={exports[active]} />}</div>
            {entry.endpoint && <RecordTable endpoint={entry.endpoint} mode={active} dates={dates} />}
            {active === "transactions" && <div className="after-table"><Button onClick={() => router.push("/reconciliation")}>Review matching results <ArrowRight size={16} /></Button></div>}
          </>}
      </main>
    </div>
  </div>;
}

const exports: Record<string, string> = { settlements: "settlements", "bank-statements": "bank", refunds: "refunds",
  chargebacks: "chargebacks", "cod-remittances": "cod", ledger: "ledger", exceptions: "exceptions" };
const descriptions: Record<string, string> = {
  transactions: "Review gateway payment attempts and trace each transaction to its source evidence.",
  exceptions: "Investigate discrepancies, record findings, and track resolution.",
  settlements: "Inspect gateway allocations, settlement references, fees, and taxes.",
  "bank-statements": "Review credit, debit and payout references from imported bank statements.",
  refunds: "Review refund evidence and trace deductions to the original payment.",
  chargebacks: "Track dispute statuses and associated gateway deductions.",
  "cod-remittances": "Trace cash collected by couriers through remittance and bank deposit.",
  "webhook-events": "Monitor signed deliveries and their processing status.",
  ledger: "Inspect posted capture, refund, and reversal journals.",
  "audit-logs": "Review operator decisions and financial processing history.",
};

function Reconciliation({ dates }: { dates: Dates }) {
  const client = useQueryClient();
  const [selected, setSelected] = useState("");
  const [tab, setTab] = useState("all");
  const [historyPage, setHistoryPage] = useState(1);
  const [historyCursors, setHistoryCursors] = useState<Array<string | undefined>>([undefined]);
  useEffect(() => {
    setHistoryPage(1);
    setHistoryCursors([undefined]);
  }, [dates.from, dates.to]);
  const runs = useQuery({ queryKey: ["runs", historyPage, historyCursors[historyPage - 1], dates], queryFn: () =>
    api<PageData>("reconciliation/runs?" + queryString({ ...dates, limit: 8, cursor: historyCursors[historyPage - 1] })), refetchInterval: 4000 });
  const execute = useMutation({
    mutationFn: (asOf?: string) => api<Row>("reconciliation/runs", { method: "POST", body: JSON.stringify(asOf ? { asOf } : {}) }),
    onSuccess: row => { setSelected(row._id); setHistoryPage(1); setHistoryCursors([undefined]); void client.invalidateQueries(); toast.success("Reconciliation queued"); },
    onError: error => toast.error(error.message),
  });
  const selectedRun = useQuery({ queryKey: ["run", selected], queryFn: () => api<Row>("reconciliation/runs/" + selected),
    enabled: Boolean(selected), refetchInterval: 2200 });
  const current = selectedRun.data ?? runs.data?.items[0];
  const result = current?.result;
  const summary = result ? [
    ["Records examined", number(Number(result.examined))], ["Passed checks", number(Number(result.matched))],
    ["Exceptions", number(Number(result.unmatched))], ["Expected payout", money(Number(result.cashExpected))],
    ["Bank movements", money(Number(result.cashReceived))], ["Cash missing", money(Number(result.cashMissing))],
    ["Duration", (Number(result.durationMs) / 1000).toFixed(2) + " s"],
  ] : [];
  const gateways = result?.gateway as Record<string, { captures: number; matched: number; exceptions: number }> | undefined;
  return <><div className="page-head"><div><h1>Reconciliation</h1><p>Run matching across all sources and inspect the evidence behind each outcome.</p></div>
      <Modal title="Start reconciliation" description="The run uses committed imports and signed webhook evidence available at submission."
        trigger={<Button variant="primary"><Play size={16} /> Start reconciliation</Button>}>
        <form className="form-stack" onSubmit={event => {
          event.preventDefault(); const value = String(new FormData(event.currentTarget).get("asOf") ?? ""); execute.mutate(value || undefined);
        }}><label>Optional cutoff date<input name="asOf" type="date" /></label><div className="dialog-actions">
          <ModalClose asChild><Button type="button">Close</Button></ModalClose><Button variant="primary" disabled={execute.isPending}>Start run</Button></div></form>
      </Modal></div>
    <div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><div><h2>Run history</h2><p>Select a run to review its results</p></div><GitCompareArrows size={19} /></div>
        {runs.isPending ? <Loading /> : runs.error ? <Problem error={runs.error} retry={() => void runs.refetch()} /> :
          runs.data.items.length ? <><div className="activity-list run-list">{runs.data.items.map(row =>
            <button key={row._id} onClick={() => setSelected(row._id)} aria-pressed={current?._id === row._id}>
              <div><strong>{day(row.createdAt)}</strong><small className="mono">{row._id.slice(0, 12)}</small></div>
              <Status value={row.status} /><ChevronRight size={16} /></button>)}</div>
            <div className="table-footer"><Button disabled={historyPage === 1} onClick={() => setHistoryPage(historyPage - 1)}>Previous</Button>
              <span>Page {historyPage}</span>
              <Button disabled={!runs.data.nextCursor} onClick={() => {
                if (!runs.data?.nextCursor) return;
                const nextPage = historyPage + 1;
                setHistoryCursors(previous => [...previous.slice(0, nextPage - 1), runs.data!.nextCursor]);
                setHistoryPage(nextPage);
              }}>Next</Button></div></> :
            <Empty text="No reconciliation runs in this date range." />}
      </section>
      <section className="panel"><div className="panel-head"><div><h2>Run summary</h2><p>{current ? day(current.createdAt) : "No run selected"}</p></div><Status value={current?.status} /></div>
        {current ? <div className="run-summary">
          <label>Progress <strong>{current.progress ?? 0}%</strong><progress max={100} value={current.progress ?? 0} /></label>
          {current.error && <p className="error-text" role="alert">{current.error}</p>}
          {summary.length > 0 && <dl className="coverage">{summary.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
        </div> : <Empty text="Start a run to calculate matching and payout totals." />}
      </section>
    </div>
    {current?.status === "PROCESSED" && <>
      {gateways && Object.keys(gateways).length > 0 && <section className="panel"><div className="panel-head"><h2>Gateway matching</h2></div>
        <div className="table-scroll"><table><thead><tr><th>Gateway</th><th>Captures</th><th>Order matches</th><th>Exceptions</th></tr></thead>
          <tbody>{Object.entries(gateways).map(([name, row]) => <tr key={name}><td>{title(name)}</td><td>{number(row.captures)}</td>
            <td>{number(row.matched)}</td><td>{number(row.exceptions)}</td></tr>)}</tbody></table></div></section>}
      <div className="section-head"><div><h2>Matching results</h2><p>Filter order, gateway, bank, refund, COD, and chargeback checks by stage.</p></div><ExportButton type="exceptions" runId={current._id} /></div>
      <div className="tabs">{["all", "exact", "review", "pending"].map(value => <button key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>
        {{ all: "All checks", exact: "Matched", review: "Exceptions", pending: "Pending" }[value]}</button>)}</div>
      <RecordTable key={current._id + tab} endpoint={"reconciliation/runs/" + current._id + "/matches"} mode="matches" dates={dates}
        initialSearch="" presetCertainty={tab === "all" ? undefined : tab} />
    </>}
  </>;
}

const reportNames = { summary: "Reconciliation summary", unmatched: "Unmatched payments", settlements: "Settlement discrepancies",
  bank: "Bank discrepancies", refunds: "Refunds", chargebacks: "Chargebacks", cod: "COD remittances", ledger: "Ledger entries", exceptions: "All exceptions" };
function Reports() {
  return <><div className="page-head"><div><h1>Reports</h1><p>Download reconciliation results and underlying financial records as CSV.</p></div></div>
    <div className="report-grid">{Object.entries(reportNames).map(([key, name]) => <article key={key} className="panel report-item">
      <span className="tile teal"><FileSpreadsheet size={21} /></span><div><h2>{name}</h2><small>{key === "summary" || key === "exceptions" || key === "bank" || key === "settlements" || key === "unmatched" ? "Latest completed run" : "Available source records"}</small></div>
      <a className={button()} href={"/api/recon/reports/download/" + key} aria-label={"Download " + name}><ArrowDownToLine size={16} /> CSV</a></article>)}</div>
  </>;
}

const sources = ["store_orders", "razorpay_payments", "cashfree_payments", "razorpay_settlements", "cashfree_settlements",
  "bank_statement", "cod_remittances", "refunds", "chargebacks"];
function SettingsPanel({ user, dates }: { user: Viewer; dates: Dates }) {
  const client = useQueryClient();
  const slackTest = useMutation({
    mutationFn: () => api<{ delivery: string }>("integrations/slack/test", { method: "POST" }),
    onSuccess: () => toast.success("Slack test message sent"),
    onError: error => toast.error(error.message),
  });
  const submit = useMutation({
    mutationFn: ({ source, file }: { source: string; file: File }) => api("imports?source=" + source, { method: "POST", body: file, headers: { "content-type": "text/csv" } }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ["imports"] }); toast.success("Import queued"); },
    onError: error => toast.error(error.message),
  });
  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const file = data.get("file");
    if (!(file instanceof File) || !file.size || !file.name.toLowerCase().endsWith(".csv")) { toast.error("Choose a non-empty CSV file"); return; }
    submit.mutate({ source: String(data.get("source")), file });
  }
  return <><div className="page-head"><div><h1>Settings</h1><p>Manage data imports and view your workspace access.</p></div></div>
    <section className="panel"><div className="panel-head"><div><h2>Workspace access</h2><p>{user.email}</p></div><div className="head-actions">
      <Status value={user.role} />{user.role === "admin" && <Button onClick={() => slackTest.mutate()} disabled={slackTest.isPending}>
        {slackTest.isPending ? "Sending…" : "Test Slack"}</Button>}</div></div></section>
    {user.role === "admin" && <><div className="section-head"><div><h2>CSV imports</h2><p>Choose the source schema for each file. Import errors are available as downloadable CSVs.</p></div>
      <Modal title="Import CSV" description="Choose the dataset that matches the supplied file headers."
        trigger={<Button variant="primary"><Upload size={16} /> Import CSV</Button>}>
        <form className="form-stack" onSubmit={upload}><label>Source<select name="source">{sources.map(source =>
          <option key={source} value={source}>{title(source)}</option>)}</select></label>
          <label>File<input type="file" name="file" accept=".csv,text/csv" required /></label>
          <div className="dialog-actions"><ModalClose asChild><Button type="button">Close</Button></ModalClose>
            <Button variant="primary" disabled={submit.isPending}>Queue import</Button></div></form>
      </Modal></div><RecordTable endpoint="imports" mode="imports" dates={dates} filters={false} /></>}
  </>;
}

type DetailData = { selected: Row; evidence: Row[]; decisions: Row[]; exceptions: Row[]; webhooks: Row[]; journals: Row[]; audit: Row[];
  projections: { _id: string; status: string; amount: number; refunded: number; reserved?: number }[] };

function Detail({ id }: { id: string }) {
  const query = useQuery({ queryKey: ["detail", id], queryFn: () => api<DetailData>("transactions/" + encodeURIComponent(id)) });
  if (query.isPending) return <Loading />;
  if (query.error) return <Problem error={query.error} retry={() => void query.refetch()} />;
  const { selected, decisions, evidence, exceptions, webhooks, journals, audit, projections } = query.data;
  return <><Link href="/transactions" className="text-link"><ArrowLeft size={15} /> All transactions</Link>
    <div className="page-head"><div><h1>{selected.id ?? selected.ref}</h1><p>{title(selected.kind ?? "Transaction")} · {day(selected.date)}{selected.gateway && (" · " + title(selected.gateway))}</p></div>
      <Status value={selected.status} /></div>
    <section className="panel"><div className="panel-head"><div><h2>Matching explanation</h2><p>Rules evaluated against this transaction’s source records.</p></div></div>
      {!decisions.length ? <Empty text="The latest run has no matching decisions for these records." /> :
        <div className="activity-list">{decisions.map(row => <div key={row._id}><div><strong>{title(row.code ?? "")}</strong><small>{row.explanation}</small>
          <small>Expected {money(row.expected ?? 0, row.currency)} · Actual {money(row.actual ?? 0, row.currency)} · Difference {money(row.difference ?? 0, row.currency)}</small>
          {!!row.fields?.length && <small>Compared {row.fields.join(", ")}</small>}</div><Status value={row.certainty} /></div>)}</div>}
    </section>
    <div className="dashboard-grid">
      {["order", "payment", "settlement", "bank", "refund", "chargeback", "cod"].map(kind => <section className="panel" key={kind}><div className="panel-head"><h2>{title(kind)} evidence</h2></div>
        {!evidence.some(row => row.kind === kind) ? <Empty text={"No linked " + kind + " records."} /> : <div className="evidence-list">
          {evidence.filter(row => row.kind === kind).map(row => <details key={row._id}><summary>{row.ref ?? row.id} <span>{money(row.bankDebit ? -row.bankDebit : row.amount ?? 0, row.currency)}</span></summary>
            <p>Source {row.source} · Row {row.line || "webhook"} · {day(row.date)}</p>
            <dl>{Object.entries(row.raw ?? {}).map(([key, value]) => <div key={key}><dt>{title(key)}</dt><dd>{value || "—"}</dd></div>)}</dl></details>)}</div>}
      </section>)}
      <section className="panel"><div className="panel-head"><h2>Refundable balance</h2></div>
        {!projections.length ? <Empty text="Balance becomes available after a signed capture is posted." /> : <dl className="coverage">
          {projections.map(row => <div key={row._id}><dt>{row._id}</dt><dd>{money(row.status === "FAILED" ? 0 : Math.max(0, row.amount - row.refunded - (row.reserved ?? 0)))}</dd></div>)}</dl>}
      </section>
    </div>
    <div className="dashboard-grid">{[
      { name: "Investigation history", items: exceptions, label: (row: Row) => title(row.code ?? ""), text: (row: Row) => row.note || row.explanation },
      { name: "Webhook timeline", items: webhooks, label: (row: Row) => row.eventId, text: (row: Row) => day(row.createdAt) },
      { name: "Ledger journals", items: journals, label: (row: Row) => title(row.type ?? ""), text: (row: Row) => row.lines?.map(line => title(line.side) + " " + title(line.account) + " " + money(line.amount, row.currency)).join(" · ") },
      { name: "Audit history", items: audit, label: (row: Row) => title(row.action ?? ""), text: (row: Row) => row.actor + " · " + day(row.at) },
    ].map(group => <section className="panel" key={group.name}><div className="panel-head"><h2>{group.name}</h2></div>
      {!group.items.length ? <Empty text="No linked records." /> : <div className="activity-list">{group.items.map(row =>
        <div key={row._id}><Activity size={16} /><div><strong>{group.label(row)}</strong><small>{group.text(row)}</small></div></div>)}</div>}
    </section>)}</div>
  </>;
}

