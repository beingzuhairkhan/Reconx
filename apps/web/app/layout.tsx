import type { Metadata } from "next";
import "./style.css";
import { Providers } from "../components/providers";

export const metadata: Metadata = { title: "ReconX · Finance Operations", description: "Payment reconciliation workspace" };

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" suppressHydrationWarning><body><Providers>{children}</Providers></body></html>;
}

