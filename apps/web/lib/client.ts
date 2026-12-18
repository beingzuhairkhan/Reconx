let refreshing: Promise<Response> | undefined;

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const next = () => fetch("/api/recon/" + path, { ...options,
    headers: new Headers(options.headers ?? (options.body ? { "content-type": "application/json" } : undefined)),
    cache: "no-store",
  });
  let result = await next();
  if (result.status === 401 && !path.startsWith("auth/")) {
    refreshing ??= fetch("/api/recon/auth/refresh", { method: "POST" }).finally(() => { refreshing = undefined; });
    if ((await refreshing).ok) result = await next();
    else window.location.assign("/login");
  }
  const data = await result.json().catch(() => null);
  if (!result.ok) throw new Error(typeof data?.message === "string" ? data.message : "Request failed (" + result.status + ")");
  return data as T;
}

export const number = (value: number) => new Intl.NumberFormat("en-IN").format(value);
export const money = (value: number, currency = "INR") =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 100);
export const day = (value?: string) => value ? new Intl.DateTimeFormat("en-IN", {
  day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata",
}).format(new Date(value)) : "—";
export const title = (value: string) => value.toLowerCase().replace(/[_-]+/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());

