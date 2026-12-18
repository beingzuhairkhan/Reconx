"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Toaster } from "sonner";

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 5000, retry: 1 } } }));
  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.getItem("reconx-theme") ?? "light";
  }, []);
  return <QueryClientProvider client={client}>{children}<Toaster position="bottom-right" richColors /></QueryClientProvider>;
}

