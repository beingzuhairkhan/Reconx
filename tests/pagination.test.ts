import assert from "node:assert/strict";
import { test } from "node:test";
import { cursorCondition, cursorPage, createCursor, decodeCursor } from "../apps/api/src/reconciliation/cursors";

test("cursor round-trips date and amount positions and applies stable tie-break ordering", () => {
  const date = new Date("2026-12-20T10:00:00.000Z");
  const newest = decodeCursor(createCursor({ _id: "row-2", createdAt: date }, "createdAt", -1), "createdAt", -1);
  assert.deepEqual(newest, { value: date, id: "row-2" });
  assert.deepEqual(cursorCondition("createdAt", -1, newest), {
    $or: [{ createdAt: { $lt: date } }, { createdAt: date, _id: { $lt: "row-2" } }],
  });

  const oldest = decodeCursor(createCursor({ _id: "row-3", date: "2026-12-19", amount: 1250 }, "date", 1), "date", 1);
  assert.deepEqual(cursorCondition("date", 1, oldest), {
    $or: [{ date: { $gt: "2026-12-19" } }, { date: "2026-12-19", _id: { $lt: "row-3" } }],
  });

  const amount = decodeCursor(createCursor({ _id: "row-4", amount: 250 }, "amount", -1), "amount", -1);
  assert.deepEqual(amount, { value: 250, id: "row-4" });

  const account = decodeCursor(createCursor({ _id: "ledger" }, "_id", -1), "_id", -1);
  assert.deepEqual(cursorCondition("_id", -1, account), { _id: { $lt: "ledger" } });
});

test("cursor rejects malformed tokens and cursors from another sort", () => {
  assert.throws(() => decodeCursor("not-base64-json", "createdAt", -1), /Invalid pagination cursor/);
  const token = createCursor({ _id: "row-1", createdAt: "2026-12-20" }, "createdAt", -1);
  assert.throws(() => decodeCursor(token, "amount", -1), /Invalid pagination cursor/);
  assert.throws(() => decodeCursor(token, "createdAt", 1), /Invalid pagination cursor/);
});

test("cursor page handles aggregation result arrays for payment and refund lists", () => {
  const rows = [
    { _id: "refund-2", date: "2026-12-20", amount: 200 },
    { _id: "refund-1", date: "2026-12-19", amount: 100 },
  ];
  const result = cursorPage(rows, 1, "date", -1);
  assert.deepEqual(result.items, [rows[0]]);
  assert.equal(result.limit, 1);
  assert.deepEqual(decodeCursor(result.nextCursor!, "date", -1), { value: "2026-12-20", id: "refund-2" });
  assert.deepEqual(cursorPage([rows[0]], 1, "date", -1), {
    items: [rows[0]], nextCursor: undefined, limit: 1,
  });
});
