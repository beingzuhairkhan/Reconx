import { BadRequestException, ConflictException, UnauthorizedException } from "@nestjs/common";
import { config } from "../../../../packages/config/src/env";
import { digest } from "../../../../packages/shared/src/source";
import { parseWebhookBody, verify } from "../../../../packages/shared/src/webhook";
import { collections, duplicate, transaction, Work } from "../database/database.service";
import { admit } from "../queues/queue.service";

export async function acceptWebhook(provider: string, raw: Buffer | undefined, signature: string | undefined, eventId: string | undefined) {
  if (!raw || !signature || !eventId) throw new BadRequestException("A signed JSON body and event ID are required");
  if (!["payments", "razorpay", "cashfree"].includes(provider)) throw new BadRequestException("Unknown webhook provider");
  const razorpay = provider !== "cashfree" && verify(raw, signature, config.WEBHOOK_RAZORPAY_SECRET);
  const cashfree = provider !== "razorpay" && verify(raw, signature, config.WEBHOOK_CASHFREE_SECRET);
  if (!razorpay && !cashfree) throw new UnauthorizedException("Invalid webhook signature");
  let event;
  let body: string;
  try {
    body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
    event = parseWebhookBody(body);
  }
  catch { throw new BadRequestException("Invalid webhook envelope"); }
  const gateway = event.data.gateway;
  if (provider !== "payments" && provider !== gateway || event.id !== eventId) throw new BadRequestException("Webhook identity does not match");
  if (gateway === "razorpay" ? !razorpay : !cashfree) throw new UnauthorizedException("Signature does not match event gateway");
  const id = "hook-" + digest(JSON.stringify([gateway, eventId]));
  const hash = digest(raw);
  const m = await collections();
  const existing = async () => {
    const prior = await m.webhooks.findOne({ _id: id });
    if (prior && prior.hash !== hash) throw new ConflictException("Event ID was already used by another payload");
    return Boolean(prior);
  };
  if (await existing()) return { id, duplicate: true };
  const now = new Date();
  if (Date.parse(event.date) > now.getTime() + 300_000 ||
    config.WEBHOOK_MAX_AGE_DAYS && Date.parse(event.date) < now.getTime() - config.WEBHOOK_MAX_AGE_DAYS * 86_400_000) {
    throw new UnauthorizedException("Webhook timestamp is outside the acceptance window");
  }
  const item: Work = {
    _id: id, queue: "webhook-processing", actor: gateway, input: {}, status: "RECEIVED",
    progress: 0, dispatchAfter: now, createdAt: now, updatedAt: now
  };
  try {
    await transaction(async session => {
      await admit(m, item.queue, session);
      await new m.models.webhook({
        _id: id, eventId, gateway, raw: body, hash, createdAt: now,
        headers: { eventId, signature, contentType: "application/json" }, paymentId: event.data.payment_id, orderId: event.data.order_id,
      }).save({ session });
      await m.work.insertOne(item, { session });
    });
  } catch (error) {
    if (duplicate(error) && await existing()) return { id, duplicate: true };
    throw error;
  }
  return { id, duplicate: false };
}

