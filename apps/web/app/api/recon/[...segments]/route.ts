import { NextRequest } from "next/server";
import { backend } from "../../../../lib/backend";

export const runtime = "nodejs";

const publicScopes = new Set(["auth", "dashboard", "imports", "orders", "payments", "transactions", "settlements",
  "bank-transactions", "refunds", "chargebacks", "cod-remittances", "webhooks", "reconciliation",
  "ledger", "audit-logs", "reports", "operations", "integrations"]);

type Context = { params: Promise<{ segments: string[] }> };

async function proxy(req: NextRequest, context: Context) {
  const segments = (await context.params).segments.map(value => value.replace(/%3A/gi, ":"));
  if (!publicScopes.has(segments[0]) || segments.some(part => !/^[\w:.-]{1,250}$/.test(part) || part === "." || part === "..")) {
    return Response.json({ message: "Route unavailable" }, { status: 404 });
  }
  if (segments[0] === "webhooks" && (req.method !== "GET" || segments[1] !== "events")) {
    return Response.json({ message: "Route unavailable" }, { status: 404 });
  }
  const headers = new Headers();
  for (const key of ["content-type", "content-length", "cookie", "origin", "sec-fetch-site", "idempotency-key"]) {
    const value = req.headers.get(key);
    if (value) headers.set(key, value);
  }
  const url = backend() + "/api/v1/" + segments.map(encodeURIComponent).join("/") + req.nextUrl.search;
  try {
    const response = await fetch(url, { method: req.method, headers, body: req.body, duplex: "half",
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(120000),
    } as RequestInit & { duplex: "half" });
    const outgoing = new Headers({ "cache-control": "no-store" });
    for (const key of ["content-type", "content-disposition", "x-request-id"]) {
      const value = response.headers.get(key);
      if (value) outgoing.set(key, value);
    }
    for (const value of response.headers.getSetCookie()) outgoing.append("set-cookie", value);
    return new Response(response.body, { status: response.status, headers: outgoing });
  } catch {
    return Response.json({ message: "ReconX API is unavailable" }, { status: 502 });
  }
}

export { proxy as GET, proxy as POST, proxy as PATCH };

