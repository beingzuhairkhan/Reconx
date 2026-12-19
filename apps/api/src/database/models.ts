import { Connection, Schema } from "mongoose";
import type { Journal, Line, Webhook } from "./database.service";

const positivePaise = {
  type: Number, required: true,
  validate: { validator: (value: number) => Number.isSafeInteger(value) && value > 0, message: "Expected positive safe integer paise" },
} as const;

const lines = new Schema<Line>({
  account: { type: String, required: true },
  side: { type: String, enum: ["debit", "credit"], required: true },
  amount: positivePaise,
}, { _id: false, strict: "throw" });

const journals = new Schema<Journal>({
  _id: { type: String, required: true },
  type: { type: String, enum: ["CAPTURE", "REFUND", "REVERSAL"], required: true },
  currency: { type: String, match: /^[A-Z]{3}$/, required: true },
  source: { type: String, required: true },
  actor: { type: String, required: true },
  at: { type: Date, required: true },
  lines: { type: [lines], required: true },
  reversalOf: String,
}, { collection: "ledger_journals", versionKey: false, strict: "throw", autoCreate: false });

const webhooks = new Schema<Webhook>({
  _id: { type: String, required: true },
  eventId: { type: String, required: true, maxlength: 128 },
  gateway: { type: String, enum: ["razorpay", "cashfree"], required: true },
  raw: { type: String, required: true },
  hash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  createdAt: { type: Date, required: true },
  headers: {
    eventId: { type: String, required: true },
    signature: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    contentType: { type: String, required: true },
  },
  paymentId: { type: String, required: true },
  orderId: { type: String, required: true },
}, { collection: "webhook_events", versionKey: false, strict: "throw", autoCreate: false });

export function configureModels(connection: Connection) {
  return { journal: connection.model<Journal>("LedgerJournal", journals), webhook: connection.model<Webhook>("WebhookEvent", webhooks) };
}

