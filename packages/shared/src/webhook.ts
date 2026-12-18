import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { money } from "./money";
import { Evidence, paymentKey, timestamp } from "./source";

const type = z.enum(["payment.captured", "payment.failed", "refund.processed", "refund.failed"]);
const id = z.string().min(1).max(128);
const payload = z.object({
  gateway: z.enum(["razorpay", "cashfree"]), payment_id: id, order_id: id,
  amount: z.number().positive(), refund_id: id.optional(),
});
const envelope = z.object({ id, type, created_at: z.string(), data: payload }).strict();

export function verify(raw: Buffer, signature: string, secret: string): boolean {
  if (!/^[a-f\d]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

export function parseEvent(body: unknown) {
  const event = envelope.parse(body);
  const date = timestamp(event.created_at);
  if (event.type.startsWith("refund.") && !event.data.refund_id) throw new Error("Missing refund ID");
  if (money(String(event.data.amount)) <= 0) throw new Error("Expected a positive amount");
  return { ...event, date };
}

export type Event = ReturnType<typeof parseEvent>;

export function eventEvidence(event: Event, source: "signed_webhook" | "replay_fixture", line = 0): Evidence {
  const refund = event.type.startsWith("refund.");
  const data = event.data;
  const id = refund ? data.refund_id! : data.payment_id;
  return {
    sourceId: `${source}:${event.id}`, source, line, raw: { envelope: JSON.stringify(event) },
    kind: refund ? "refund" : "payment", key: paymentKey(data.gateway, id), id, date: event.date,
    currency: "INR", amount: money(String(data.amount)), gateway: data.gateway, orderId: data.order_id,
    paymentId: data.payment_id, status: refund ? event.type.split(".")[1] : event.type === "payment.captured" ? "SUCCESS" : "FAILED",
  };
}
