"use client";
import { useEffect, useRef } from "react";

export default function Page() {
  const attempted = useRef(false);
  useEffect(() => {
    if (attempted.current) return;
    attempted.current = true;
    fetch("/api/recon/auth/refresh", { method: "POST" })
      .then(response => window.location.replace(response.ok ? "/" : "/login"))
      .catch(() => window.location.replace("/login"));
  }, []);
  return <main className="center"><p role="status">Restoring your session…</p></main>;
}

