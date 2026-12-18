"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowDownToLine, ArrowRight, Banknote, CircleAlert, CircleCheck, Clock3,
  CreditCard, Landmark, PackageCheck, RotateCcw, ShieldAlert, ShoppingBag, Waypoints } from "lucide-react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, day, money, number, title } from "../lib/client";
import { button } from "./ui";
import { Empty, Loading, Problem, Status } from "./tables";

type Issue = { _id: string; code: string; orderId?: string; paymentId?: string; exposure: number; severity: string; status: string; explanation: string; currency: string };
type Overview = {
  orders: number; paymentVolume: number; matched: number; eligible: number; unmatched: number; discrepancy: number;
  pendingSettlements: number; refunds: number; chargebacks: number; codPending: number; active: number; failed: number;
  activity: Issue[]; events: { _id: string; eventId: string; gateway: string; createdAt: string }[];
  gateway: { name: string; matched: number; captures: number; volume: number }[];
  distribution: { _id: string; count: number }[];
  latest: { cashExpected: number; cashReceived: number; cashInTransit: number; cashMissing: number; cashOverage: number; cashUnallocated: number } | null;
  runs: { _id: string; createdAt: string; result: { matched: number; unmatched: number } }[];
};
type Trend = { date: string; volume: number; settlements: number };
const palette = ["#0b8d76", "#4481dd", "#f3a541", "#ed6a72", "#8466d7", "#8499aa"];
type DateFilter = { from?: string; to?: string };

export function Dashboard({ dates }: { dates: DateFilter }) {
  const query = new URLSearchParams(Object.entries(dates).filter((entry): entry is [string, string] => !!entry[1])).toString();
  const snapshot = useQuery({ queryKey: ["overview", query], queryFn: () => api<Overview>("dashboard/overview?" + query), refetchInterval: 12000 });
  const trends = useQuery({ queryKey: ["trends", query], queryFn: () => api<Trend[]>("dashboard/trends?" + query), refetchInterval: 30000 });
  if (snapshot.isPending) return <Loading />;
  if (snapshot.error) return <Problem error={snapshot.error} retry={() => void snapshot.refetch()} />;
  const data = snapshot.data;
  const plotted = trends.data ?? [];
  const rate = data.eligible ? Math.min(100, 100 * data.matched / data.eligible) : 0;
  const kpis = [
    { label: "Total orders", value: number(data.orders), icon: ShoppingBag, tone: "blue", caption: "Imported store orders" },
    { label: "Payment volume", value: money(data.paymentVolume), icon: CreditCard, tone: "teal", caption: "Captured gateway payments · INR" },
    { label: "Successfully matched", value: number(data.matched), icon: CircleCheck, tone: "teal", caption: "Prepaid and COD order matches" },
    { label: "Amount discrepancy", value: money(data.discrepancy), icon: CircleAlert, tone: "red", caption: "Bank and remittance differences" },
  ];
  const operations = [
    { label: "Unmatched payments", value: number(data.unmatched), icon: GitIcon },
    { label: "Pending settlements", value: number(data.pendingSettlements), icon: Clock3 },
    { label: "Refund amount", value: money(data.refunds), icon: RotateCcw },
    { label: "Chargeback amount", value: money(data.chargebacks), icon: ShieldAlert },
    { label: "COD pending", value: money(data.codPending), icon: PackageCheck },
  ];
  return <>
    <div className="page-head"><div><h1>Overview</h1>
      <p>Track payment flow, settlement health, and reconciliation exceptions.</p></div>
      <div className="head-actions"><a className={button()} href="/api/recon/reports/download/summary"><ArrowDownToLine size={16} /> Export summary</a>
        <Link className={button({ variant: "primary" })} href="/reconciliation"><Waypoints size={16} /> Reconciliation</Link></div></div>
    <div className="kpi-grid">{kpis.map(({ label, value, icon: Icon, tone, caption }) => <article key={label} className="panel kpi">
      <div className="kpi-top"><span>{label}</span><span className={"tile " + tone}><Icon size={18} /></span></div>
      <strong>{value}</strong><span className="muted">{caption}</span></article>)}</div>
    <div className="dashboard-grid">
      <section className="panel chart-main"><div className="panel-head"><div><h2>Payment & settlement activity</h2><p>Daily transaction volume and net payouts in INR</p></div>
        <div className="legend"><span><i />Payments</span><span><i />Settlements</span></div></div>
        {trends.error ? <Problem error={trends.error} retry={() => void trends.refetch()} /> : trends.isPending ? <Loading /> : plotted.length === 0 ? <Empty text="Import payment and settlement files to see daily activity." /> :
          <div className="area-chart"><ResponsiveContainer width="100%" height={277} initialDimension={{ width: 680, height: 277 }}>
            <AreaChart data={plotted} margin={{ left: 8, right: 14, top: 15, bottom: 4 }}>
              <defs><linearGradient id="volume" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#0b8d76" stopOpacity={0.23}/><stop offset="100%" stopColor="#0b8d76" stopOpacity={0.015}/></linearGradient></defs>
              <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="4 4" />
              <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} minTickGap={24} tickFormatter={date => day(date).split(" ").slice(0, 2).join(" ")} />
              <YAxis width={57} axisLine={false} tickLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} tickFormatter={value => "₹" + new Intl.NumberFormat("en-IN", { notation: "compact" }).format(value / 100)} />
              <Tooltip formatter={value => money(Number(value))} labelFormatter={date => day(String(date))} contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10 }} />
              <Area type="monotone" dataKey="volume" name="Payments" stroke="#0b8d76" strokeWidth={2.4} fill="url(#volume)" isAnimationActive={false} />
              <Area type="monotone" dataKey="settlements" name="Settlements" stroke="#6591d9" strokeWidth={1.8} fill="none" isAnimationActive={false} />
            </AreaChart></ResponsiveContainer></div>}
      </section>
      <section className="panel health"><div className="panel-head"><div><h2>Reconciliation health</h2><p>Order coverage for the selected period</p></div><span className="tile teal"><Activity size={18} /></span></div>
        <div className="donut"><ResponsiveContainer width="100%" height={190} initialDimension={{ width: 280, height: 190 }}>
          <PieChart><Pie data={[{ value: data.matched }, { value: Math.max(0, data.eligible - data.matched) || (data.matched ? 0 : 1) }]} dataKey="value"
            cx="50%" cy="50%" startAngle={90} endAngle={-270} innerRadius={65} outerRadius={80} stroke="none" isAnimationActive={false}>
            <Cell fill="#0b8d76" /><Cell fill="var(--border)" /></Pie></PieChart></ResponsiveContainer>
          <div className="donut-label"><strong>{data.eligible ? rate.toFixed(1) + "%" : "—"}</strong><span>Success rate</span></div>
        </div>
        <div className="health-line"><span><i /> Matched orders</span><strong>{number(data.matched)}</strong></div>
        <div className="health-line"><span><i /> Awaiting match or review</span><strong>{number(Math.max(0, data.eligible - data.matched))}</strong></div>
      </section>
    </div>
    <div className="operations-grid">{operations.map(({ label, value, icon: Icon }) => <div className="panel mini" key={label}><Icon size={18} />
      <div><span>{label}</span><strong>{value}</strong></div></div>)}</div>
    <div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><div><h2>Recent exceptions</h2><p>Recently detected reconciliation issues</p></div>
        <Link className="text-link" href="/exceptions">View all <ArrowRight size={15} /></Link></div>
        {!data.activity.length ? <Empty text="No exceptions in this period." /> : <div className="table-scroll"><table><thead><tr><th>Issue</th><th>Reference</th><th>Exposure</th><th>Status</th></tr></thead>
          <tbody>{data.activity.slice(0, 6).map(row => <tr key={row._id}><td><strong>{title(row.code)}</strong></td><td className="mono">{row.orderId ?? row.paymentId ?? "—"}</td>
            <td>{money(row.exposure, row.currency)}</td><td><Status value={row.status} /></td></tr>)}</tbody></table></div>}
      </section>
      <section className="panel"><div className="panel-head"><div><h2>Exception distribution</h2><p>By reconciliation stage</p></div><span className="tile red"><CircleAlert size={18} /></span></div>
        {!data.distribution.length ? <Empty text="Run reconciliation to see exceptions by stage." /> :
          <div className="distribution">{data.distribution.map((row, index) => <div key={row._id}><div><span>{title(row._id)}</span><strong>{row.count}</strong></div>
            <progress value={row.count} max={Math.max(...data.distribution.map(item => item.count))} style={{ accentColor: palette[index % palette.length] }} /></div>)}</div>}
      </section>
    </div>
    <div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><div><h2>Gateway reconciliation</h2><p>Captured payments and confirmed order matches</p></div></div>
        {!data.gateway.length ? <Empty text="No captured payments in this period." /> :
          <ResponsiveContainer width="100%" height={190} initialDimension={{ width: 550, height: 190 }}><BarChart data={data.gateway} margin={{ right: 24, bottom: 8 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" /><XAxis dataKey="name" tickFormatter={title} tickLine={false} axisLine={false} />
            <YAxis tickLine={false} axisLine={false} /><Tooltip contentStyle={{ background: "var(--surface)" }} />
            <Bar dataKey="captures" name="Captured" fill="#a4c8e8" radius={[4, 4, 0, 0]} isAnimationActive={false} />
            <Bar dataKey="matched" name="Matched" fill="#0b8d76" radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart></ResponsiveContainer>}
      </section>
      <section className="panel"><div className="panel-head"><div><h2>Bank payout coverage</h2><p>Latest completed reconciliation run</p></div><span className="tile blue"><Landmark size={18} /></span></div>
        {!data.latest ? <Empty text="No completed reconciliation runs." /> : <dl className="coverage">
          {([["Expected payout", "cashExpected"], ["Bank movements", "cashReceived"], ["In transit", "cashInTransit"], ["Missing", "cashMissing"],
            ["Overage", "cashOverage"], ["Unallocated adjustments", "cashUnallocated"]] as const).map(([label, key]) =>
            <div key={label}><dt>{label}</dt><dd>{money(data.latest![key])}</dd></div>)}</dl>}
      </section>
    </div>
    <div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><div><h2>Recent reconciliation runs</h2><p>Completed runs and their check results</p></div><Link className="text-link" href="/reconciliation">View runs <ArrowRight size={15} /></Link></div>
        {!data.runs.length ? <Empty text="There are no completed runs in this period." /> : <div className="activity-list">{data.runs.map(row => <div key={row._id}>
          <span className="tile teal"><CircleCheck size={16} /></span><div><strong>{day(row.createdAt)}</strong><small>{number(row.result.matched)} passed checks · {number(row.result.unmatched)} exceptions</small></div>
          <Status value="PROCESSED" /></div>)}</div>}
      </section>
      <section className="panel"><div className="panel-head"><div><h2>Recent webhook events</h2><p>Accepted signed gateway deliveries</p></div><Link className="text-link" href="/webhook-events">View events <ArrowRight size={15} /></Link></div>
        {!data.events.length ? <Empty text="No signed webhook deliveries in this period." /> : <div className="activity-list">{data.events.map(row => <div key={row._id}>
          <span className="tile blue"><Activity size={16} /></span><div><strong>{row.eventId}</strong><small>{title(row.gateway)}</small></div><span>{day(row.createdAt)}</span></div>)}</div>}
      </section>
    </div>
  </>;
}
const GitIcon = Banknote;

