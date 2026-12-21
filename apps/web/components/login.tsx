"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, ChartNoAxesCombined, Check, Landmark, ShieldCheck, Waypoints } from "lucide-react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { api } from "../lib/client";
import { Button } from "./ui";

const formSchema = z.object({ email: z.email("Enter your work email"), password: z.string().min(1, "Enter your password") });

export function Login() {
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm<z.infer<typeof formSchema>>({ resolver: zodResolver(formSchema) });
  return <main className="login">
    <section className="login-side"><div className="brand"><span><Waypoints size={22} /></span>ReconX</div>
      <div><div className="login-emblem"><ChartNoAxesCombined size={34} /></div><h1>Payment<br />reconciliation</h1>
        <p>One workspace for gateway payments, bank transfers and the exceptions your finance team needs to investigate.</p>
        <ul><li><Check size={17} /> Trace payments from order to bank</li><li><Check size={17} /> Investigate discrepancies with source evidence</li><li><Check size={17} /> Keep an auditable record of every decision</li></ul>
      </div><div className="login-foot"><ShieldCheck size={16} /> Finance operations workspace</div>
    </section>
    <section className="login-form"><form onSubmit={handleSubmit(async data => {
      try { await api("auth/login", { method: "POST", body: JSON.stringify(data) }); window.location.replace("/"); }
      catch (error) { setError("root", { message: (error as Error).message }); }
    })}>
      <div className="login-symbol"><Landmark size={24} /></div><h2>Sign in to ReconX</h2><p>Use your workspace credentials to continue.</p>
      <p className="startup-note" role="note">Please wait a few seconds while the Render backend wakes up. After being idle, it can take up to a minute to respond; sign-in will continue when it is ready.</p>
      <label>Work email<input type="email" autoComplete="username" placeholder="you@company.com" {...register("email")} /></label>
      {errors.email && <small className="error-text">{errors.email.message}</small>}
      <label>Password<input type="password" autoComplete="current-password" placeholder="Enter your password" {...register("password")} /></label>
      {errors.password && <small className="error-text">{errors.password.message}</small>}
      {errors.root && <p role="alert" className="error-text">{errors.root.message}</p>}
      <Button variant="primary" disabled={isSubmitting}>{isSubmitting ? "Signing in…" : "Sign in"} <ArrowRight size={17} /></Button>
    </form></section>
  </main>;
}

