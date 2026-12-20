import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { z } from "zod";
import { digest } from "../../../../packages/shared/src/source";
import { principal } from "../auth/auth.service";
import { collections } from "../database/database.service";
import { listWork, mutation } from "../controller.helpers";
import { canonical, createCursor, cursorCondition, decodeCursor, filterSchema, matching, paging, transactionDetail, validated, visibleEvidence } from "../reconciliation/queries.service";
import { schedule } from "../queues/queue.service";

const idField = z.string().min(1).max(250);
const refundSchema = z.object({ paymentKey: idField, amountPaise: z.number().int().safe().positive() }).strict();
const entities = { orders: "order", payments: "payment", settlements: "settlement", "bank-transactions": "bank",
  refunds: "refund", chargebacks: "chargeback", "cod-remittances": "cod" } as const;

@ApiTags("Financial records")
@ApiCookieAuth("rx_access")
@Controller()
export class RecordsController {
  @Get(Object.keys(entities))
  async list(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    const key = req.path.split("/").filter(Boolean).at(-1) as keyof typeof entities;
    const f = validated(filterSchema, input);
    const m = await collections();
    const { settlementId, ...criteria } = matching(f, "amount");
    const filters = { ...criteria, ...(settlementId && { id: settlementId }),
      ...(f.q && { $or: [{ id: f.q }, { orderId: f.q }, { paymentId: f.q }, { ref: f.q }] }) };
    const kind = entities[key];
    const visible = await visibleEvidence(m);
    if (kind !== "payment" && kind !== "refund") {
      return paging(m.evidence, { $and: [visible, { ...filters, kind }] }, f, "date", "amount", { raw: 0 });
    }
    const field = f.sort === "amount" ? "amount" : "date";
    const direction = field === "date" && f.sort === "oldest" ? 1 : -1;
    const position = f.cursor ? decodeCursor(f.cursor, field, direction) : undefined;
    const cursorMatch = position ? [{ $match: cursorCondition(field, direction, position) }] : [];
    const [page] = await m.evidence.aggregate([
      { $match: { ...visible, kind } }, { $project: { raw: 0 } }, ...canonical, { $match: filters },
      ...cursorMatch, { $sort: { [field]: direction, _id: -1 } }, { $limit: f.limit + 1 }, { $unset: ["rank", "sequence"] },
    ], { allowDiskUse: true }).toArray();
    const hasMore = page.length > f.limit;
    const items = page.slice(0, f.limit);
    const last = items[items.length - 1];
    if (hasMore && !last) throw new Error("Cannot create pagination cursor for an empty page");
    return { items, nextCursor: hasMore ? createCursor(last!, field, direction) : undefined, limit: f.limit };
  }

  @Get(["payments/:id", "transactions/:id"])
  async detail(@Req() req: Request, @Param("id") id: string) { await principal(req); return transactionDetail(id); }

  @Post("refunds") @HttpCode(202)
  async refund(@Req() req: Request, @Body() input: unknown, @Headers("idempotency-key") key: string) {
    const user = await mutation(req, true);
    const value = validated(refundSchema, input);
    const id = "refund-request-" + digest(JSON.stringify([user.id, validated(idField, key)]));
    const queued = await schedule("refund-processing", user.id, value, id);
    if (queued.input.paymentKey !== value.paymentKey || queued.input.amountPaise !== value.amountPaise) {
      throw new BadRequestException("This idempotency key already identifies another request");
    }
    return queued;
  }

  @Get("refunds/requests")
  async refundRequests(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    return listWork("refund-processing", input);
  }
}
