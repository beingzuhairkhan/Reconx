import { Body, Controller, Get, NotFoundException, Param, Post, Query, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { z } from "zod";
import { principal } from "../auth/auth.service";
import { collections } from "../database/database.service";
import { reverse } from "../reconciliation/finance.service";
import { dated, filterSchema, paging, validated } from "../reconciliation/queries.service";
import { mutation } from "../controller.helpers";

@ApiTags("Ledger and audit")
@ApiCookieAuth("rx_access")
@Controller()
export class LedgerController {
  @Get("ledger/accounts")
  async accounts(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    return paging((await collections()).accounts, {}, validated(filterSchema, input), "_id");
  }

  @Get("ledger/journals")
  async ledger(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    const f = validated(filterSchema, input);
    return paging((await collections()).journals, { ...dated(f, "at"), ...(f.q && { source: f.q }) }, f, "at");
  }

  @Get("ledger/journals/:id")
  async journal(@Req() req: Request, @Param("id") id: string) {
    await principal(req);
    const item = await (await collections()).journals.findOne({ _id: id });
    if (!item) throw new NotFoundException("Journal not found");
    return item;
  }

  @Post("ledger/journals/:id/reversal")
  async reverse(@Req() req: Request, @Param("id") id: string, @Body() input: unknown) {
    const actor = await mutation(req, true);
    const { reason } = validated(z.object({ reason: z.string().trim().min(1).max(2000) }).strict(), input);
    return reverse(id, actor.id, reason);
  }

  @Get("audit-logs")
  async audit(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    const f = validated(filterSchema, input);
    return paging((await collections()).audit, { ...dated(f, "at"), ...(f.q && { reference: f.q }) }, f, "at");
  }
}
