import { BadRequestException } from "@nestjs/common";
import { mongo } from "mongoose";

type CursorPayload = { field: string; direction: 1 | -1; kind: "date" | "number" | "string"; value: string | number; id: string };
export type CursorPosition = { value: string | number | Date; id: string };

export function createCursor(item: Record<string, unknown>, field: string, direction: 1 | -1): string {
  const value = item[field];
  if (value === undefined || value === null || typeof item._id !== "string") {
    throw new Error("Cannot create pagination cursor from this record");
  }
  let kind: CursorPayload["kind"];
  let cursorValue: string | number;
  if (value instanceof Date) {
    kind = "date";
    cursorValue = value.toISOString();
  } else if (typeof value === "number" && Number.isFinite(value)) {
    kind = "number";
    cursorValue = value;
  } else if (typeof value === "string") {
    kind = "string";
    cursorValue = value;
  } else {
    throw new Error("Unsupported pagination cursor value");
  }
  const payload: CursorPayload = { field, direction, kind, value: cursorValue, id: item._id };
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

export function cursorPage<T extends Record<string, unknown>>(rows: T[], limit: number, field: string, direction: 1 | -1) {
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  if (hasMore && !last) throw new Error("Cannot create pagination cursor for an empty page");
  return { items, nextCursor: hasMore ? createCursor(last!, field, direction) : undefined, limit };
}

export function decodeCursor(token: string, field: string, direction: 1 | -1): CursorPosition {
  try {
    const raw = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as Partial<CursorPayload>;
    if (raw.field !== field || raw.direction !== direction || typeof raw.id !== "string" || !raw.id ||
      !["date", "number", "string"].includes(String(raw.kind))) throw new Error();
    if (raw.kind === "number" && (typeof raw.value !== "number" || !Number.isFinite(raw.value))) throw new Error();
    if ((raw.kind === "date" || raw.kind === "string") && typeof raw.value !== "string") throw new Error();
    const value = raw.kind === "date" ? new Date(raw.value as string) : raw.value;
    if (value instanceof Date && !Number.isFinite(value.getTime())) throw new Error();
    return { value: value as string | number | Date, id: raw.id };
  } catch {
    throw new BadRequestException("Invalid pagination cursor");
  }
}

export function cursorCondition<T extends mongo.Document = mongo.Document>(field: string, direction: 1 | -1, position: CursorPosition): mongo.Filter<T> {
  const operator = direction === 1 ? "$gt" : "$lt";
  if (field === "_id") return { _id: { [operator]: position.value } } as mongo.Filter<T>;
  return { $or: [
    { [field]: { [operator]: position.value } },
    { [field]: position.value, _id: { $lt: position.id } },
  ] } as mongo.Filter<T>;
}
