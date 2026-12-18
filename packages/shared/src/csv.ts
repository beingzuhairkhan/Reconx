export function csvCell(value: unknown): string {
  if (typeof value === "number") return String(value);
  const text = String(value ?? "");
  const firstVisible = [...text].find(char => char.charCodeAt(0) > 31 && char.trim() !== "");
  const safe = (firstVisible && "=+-@".includes(firstVisible)) || /^[\t\r\n]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export const csvLine = (values: unknown[]) => values.map(csvCell).join(",") + "\n";
