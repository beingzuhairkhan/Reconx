import { checked } from "../../../../packages/shared/src/money";
import { collections, transaction, Work } from "../database/database.service";
import { refundable } from "../reconciliation/finance.service";

export async function requestRefund(work: Work) {
  const paymentKey = String(work.input.paymentKey);
  const amount = Number(work.input.amountPaise);
  const m = await collections();
  return transaction(async session => {
    const prior = await m.refunds.findOne({ _id: work._id }, { session });
    if (prior) return { state: prior.outcome?.toUpperCase() ?? "PENDING_PROVIDER", requestId: work._id };
    const payment = await m.projections.findOne({ _id: paymentKey }, { session });
    if (!payment || payment.status === "FAILED") return { state: "REJECTED", reason: "Live captured payment required" };
    const reserved = payment.reserved ?? 0;
    if (!refundable(payment.amount, checked(payment.refunded + reserved), amount)) return { state: "REJECTED", reason: "Refund exceeds available balance" };
    const now = new Date();
    await m.projections.updateOne({ _id: paymentKey }, { $inc: { reserved: amount }, $set: { updatedAt: now } }, { session });
    await m.refunds.insertOne({ _id: work._id, paymentKey, amount, type: "requested", createdAt: now }, { session });
    await m.audit.insertOne({ _id: work._id, action: "REFUND_REQUESTED", actor: work.actor, reference: paymentKey, at: now,
      detail: { amountPaise: amount, requestId: work._id } }, { session });
    return { state: "PENDING_PROVIDER", requestId: work._id };
  });
}

