import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { randomUUID } from "node:crypto";
import { Request } from "express";
import { z } from "zod";
import { principal } from "../auth/auth.service";
import { collections, transaction } from "../database/database.service";
import { listWork, getWork, mutation } from "../controller.helpers";
import { endDate, filterSchema, matching, paging, validated } from "./queries.service";
import { schedule } from "../queues/queue.service";

const statusSchema = z.object({ status: z.enum(["OPEN", "INVESTIGATING", "RESOLVED", "IGNORED"]), note: z.string().trim().max(2000).optional() }).strict();

@ApiTags("Reconciliation")
@ApiCookieAuth("rx_access")
@Controller("reconciliation")
export class ReconciliationController {
  @Post("runs") @HttpCode(202)
  async start(@Req() req: Request, @Body() input: unknown) {
    const actor = await mutation(req);
    const value = validated(z.object({ asOf: z.iso.date().optional() }).strict(), input);
    return schedule("reconciliation", actor.id, value.asOf ? { asOf: endDate(value.asOf) } : {});
  }

  @Get("runs")
  async runs(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    return listWork("reconciliation", input);
  }

  @Get("runs/:id")
  async run(@Req() req: Request, @Param("id") id: string) { await principal(req); return getWork("reconciliation", id); }

  @Get("runs/:id/matches")
  async matches(@Req() req: Request, @Param("id") id: string, @Query() input: unknown) {
    await principal(req);
    const run = await getWork("reconciliation", id);
    if (run.status !== "PROCESSED") throw new BadRequestException("Run has not completed");
    const m = await collections();
    const f = validated(filterSchema, input);
    return paging(m.decisions, { ...matching(f, "exposure"), runId: id }, f, "date", "exposure");
  }

  @Get("exceptions")
  async exceptions(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    const m = await collections();
    const f = validated(filterSchema, input);
    const { status, ...criteria } = matching(f, "exposure");
    return paging(m.exceptions, { ...criteria, ...(status && { status: validated(statusSchema.shape.status, status) }),
      ...(f.severity && { severity: f.severity }),
      ...(f.q && { $or: [{ _id: f.q }, { orderId: f.q }, { paymentId: f.q }, { settlementId: f.q }] }) }, f, "date", "exposure");
  }

  @Patch("exceptions/:id")
  async investigate(@Req() req: Request, @Param("id") id: string, @Body() input: unknown) {
    const actor = await mutation(req);
    const value = validated(statusSchema, input);
    if (["IGNORED", "RESOLVED"].includes(value.status) && !value.note) throw new BadRequestException("A resolution note is required");
    const m = await collections();
    return transaction(async session => {
      const previous = await m.exceptions.findOne({ _id: id }, { session });
      if (!previous) throw new NotFoundException("Exception not found");
      const now = new Date();
      const fields = { status: value.status, note: value.note ?? "", updatedAt: now };
      await m.exceptions.updateOne({ _id: id }, { $set: fields }, { session });
      await m.audit.insertOne({ _id: randomUUID(), action: "EXCEPTION_UPDATED", actor: actor.id, reference: id, at: now,
        detail: { before: previous.status, previousNote: previous.note, after: value.status, note: fields.note } }, { session });
      return { ...previous, ...fields };
    });
  }
}
