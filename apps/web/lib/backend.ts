import "server-only";
import { cookies } from "next/headers";

export type Viewer = { id: string; email: string; role: "admin" | "analyst" };

export function backend() {
  const value = process.env.RECONX_API_URL ?? (process.env.NODE_ENV === "production" ? undefined : "http://localhost:8000");
  if (!value) throw new Error("RECONX_API_URL is required");
  return new URL(value).origin;
}

export async function viewer() {
  const jar = await cookies();
  if (!jar.has("rx_access")) return null;
  const response = await fetch(backend() + "/api/v1/auth/me", {
    headers: { cookie: jar.toString() }, cache: "no-store", signal: AbortSignal.timeout(5000),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Session service is unavailable");
  return await response.json() as Viewer;
}

