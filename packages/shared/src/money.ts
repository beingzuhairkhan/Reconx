export function checked(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError("Paise must be a safe integer");
  return value;
}

export function money(value: string, unit: "rupees" | "paise" = "rupees"): number {
  const pattern = unit === "paise" ? /^(-?)(\d+)$/ : /^(-?)(\d+)(?:\.(\d{1,2}))?$/;
  const match = pattern.exec(value);
  if (!match) throw new Error(`Invalid ${unit} amount`);
  const magnitude = unit === "paise"
    ? BigInt(match[2])
    : BigInt(match[2]) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return checked(Number(match[1] ? -magnitude : magnitude));
}

export function sum(values: Iterable<number>): number {
  let total = 0n;
  for (const value of values) total += BigInt(checked(value));
  return checked(Number(total));
}

export function rupees(paise: number): string {
  const magnitude = BigInt(Math.abs(checked(paise)));
  return `${paise < 0 ? "-" : ""}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, "0")}`;
}
