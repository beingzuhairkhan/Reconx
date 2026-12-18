import { Activity, Banknote, BookOpen, CircleAlert, ClipboardList, FileBarChart,
  GitCompareArrows, Landmark, LayoutDashboard, PackageCheck, ReceiptText, RotateCcw, Settings, ShieldAlert } from "lucide-react";

export const nav = [
  { id: "overview", label: "Overview", icon: LayoutDashboard, group: "Workspace" },
  { id: "reconciliation", label: "Reconciliation", icon: GitCompareArrows, group: "Workspace" },
  { id: "transactions", label: "Transactions", icon: ReceiptText, group: "Workspace", endpoint: "payments" },
  { id: "settlements", label: "Settlements", icon: Banknote, group: "Financial records", endpoint: "settlements" },
  { id: "bank-statements", label: "Bank Statements", icon: Landmark, group: "Financial records", endpoint: "bank-transactions" },
  { id: "refunds", label: "Refunds", icon: RotateCcw, group: "Financial records", endpoint: "refunds" },
  { id: "chargebacks", label: "Chargebacks", icon: ShieldAlert, group: "Financial records", endpoint: "chargebacks" },
  { id: "cod-remittances", label: "COD Remittances", icon: PackageCheck, group: "Financial records", endpoint: "cod-remittances" },
  { id: "webhook-events", label: "Webhook Events", icon: Activity, group: "Operations", endpoint: "webhooks/events" },
  { id: "exceptions", label: "Exceptions", icon: CircleAlert, group: "Operations", endpoint: "reconciliation/exceptions" },
  { id: "ledger", label: "Ledger", icon: BookOpen, group: "Operations", endpoint: "ledger/journals" },
  { id: "audit-logs", label: "Audit Logs", icon: ClipboardList, group: "Operations", endpoint: "audit-logs" },
  { id: "reports", label: "Reports", icon: FileBarChart, group: "Operations" },
  { id: "settings", label: "Settings", icon: Settings, group: "Operations" },
];


