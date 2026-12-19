import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Query, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { z } from "zod";
import { principal } from "../auth/auth.service";
import { getWork, listWork, mutation } from "../controller.helpers";
import { validated } from "../reconciliation/queries.service";
import { schedule } from "../queues/queue.service";
import { downloadGenerated, report, reportTypes } from "./reports.service";

const idField = z.string().min(1).max(250);
const reportSchema = z.object({ type: z.enum(reportTypes), runId: idField.optional() }).strict();

@ApiTags("Reports")
@ApiCookieAuth("rx_access")
@Controller("reports")
export class ReportsController {
  @Get()
  async list(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    return listWork("report-generation", input);
  }

  @Post() @HttpCode(202)
  async create(@Req() req: Request, @Body() input: unknown) {
    const actor = await mutation(req);
    const value = validated(reportSchema, input);
    if (value.runId) await getWork("reconciliation", value.runId);
    return schedule("report-generation", actor.id, value);
  }

  @Get("download/:type")
  async direct(@Req() req: Request, @Param("type") type: string, @Query("runId") runId?: string) {
    await principal(req);
    return report(validated(z.enum(reportTypes), type), validated(idField.optional(), runId));
  }

  @Get(":id")
  async status(@Req() req: Request, @Param("id") id: string) {
    await principal(req);
    return getWork("report-generation", id);
  }

  @Get(":id/file")
  async file(@Req() req: Request, @Param("id") id: string) {
    await principal(req);
    const work = await getWork("report-generation", id);
    if (work.status !== "PROCESSED") throw new BadRequestException("Report is still preparing");
    return downloadGenerated(work);
  }
}
