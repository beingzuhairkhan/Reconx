import { Controller, Get, Headers, HttpCode, NotFoundException, Param, Post, Query, RawBodyRequest, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { Request } from "express";
import { principal } from "../auth/auth.service";
import { collections } from "../database/database.service";
import { createCursor, cursorCondition, decodeCursor, dated, filterSchema, validated } from "../reconciliation/queries.service";
import { acceptWebhook } from "./webhooks.service";

@ApiTags("Webhooks")
@Controller("webhooks")
export class WebhooksController {
  @Post("payments") @HttpCode(202) @Throttle({ default: { limit: 30000, ttl: 60000 } })
  emitter(@Req() req: RawBodyRequest<Request>, @Headers("x-signature") sig?: string, @Headers("x-event-id") id?: string) {
    return acceptWebhook("payments", req.rawBody, sig, id);
  }

  @Post(":provider") @HttpCode(202) @Throttle({ default: { limit: 30000, ttl: 60000 } })
  provider(@Param("provider") provider: string, @Req() req: RawBodyRequest<Request>, @Headers("x-signature") sig?: string, @Headers("x-event-id") id?: string) {
    return acceptWebhook(provider, req.rawBody, sig, id);
  }

  @Get("events") @ApiCookieAuth("rx_access")
  async events(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    const f = validated(filterSchema, input);
    const m = await collections();
    const base = { ...dated(f, "createdAt"), ...(f.gateway && { gateway: f.gateway }), ...(f.orderId && { orderId: f.orderId }),
      ...(f.paymentId && { paymentId: f.paymentId }), ...(f.q && { $or: [{ eventId: f.q }, { orderId: f.q }, { paymentId: f.q }] }) };
    const direction = f.sort === "oldest" ? 1 : -1;
    const position = f.cursor ? decodeCursor(f.cursor, "createdAt", direction) : undefined;
    const match = position ? { $and: [base, cursorCondition("createdAt", direction, position)] } : base;
    const pipeline = [{ $match: match }, { $lookup: { from: "jobs", localField: "_id", foreignField: "_id", as: "job" } },
      { $set: { status: { $first: "$job.status" }, attempts: { $first: "$job.attempts" }, result: { $first: "$job.result" } } },
      ...(f.status ? [{ $match: { status: f.status } }] : []), { $project: { raw: 0, hash: 0, headers: 0, job: 0 } }];
    const rows = await m.webhooks.aggregate([...pipeline, { $sort: { createdAt: direction, _id: -1 } }, { $limit: f.limit + 1 }]).toArray();
    const hasMore = rows.length > f.limit;
    const items = rows.slice(0, f.limit);
    const last = items[items.length - 1];
    if (hasMore && !last) throw new Error("Cannot create pagination cursor for an empty page");
    return { items, nextCursor: hasMore ? createCursor(last!, "createdAt", direction) : undefined, limit: f.limit };
  }

  @Get("events/:id") @ApiCookieAuth("rx_access")
  async event(@Req() req: Request, @Param("id") id: string) {
    await principal(req);
    const m = await collections();
    const stored = await m.webhooks.findOne({ _id: id }, { projection: { headers: 0, hash: 0 } });
    if (!stored) throw new NotFoundException("Webhook not found");
    return { ...stored, job: await m.work.findOne({ _id: id }) };
  }
}
