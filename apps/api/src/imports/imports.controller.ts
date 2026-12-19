import { BadRequestException, Controller, Get, HttpCode, Param, Post, Query, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { headers, Dataset } from "../../../../packages/shared/src/source";
import { principal } from "../auth/auth.service";
import { getWork, listWork, mutation } from "../controller.helpers";
import { rejectedReport } from "../reports/reports.service";
import { upload } from "./imports.service";

@ApiTags("Imports")
@ApiCookieAuth("rx_access")
@Controller("imports")
export class ImportsController {
  @Post() @HttpCode(202)
  async upload(@Req() req: Request, @Query("source") source: string) {
    const user = await mutation(req, true);
    if (!Object.hasOwn(headers, source)) throw new BadRequestException("Unknown import source");
    return upload(req, source as Dataset, user.id);
  }

  @Get()
  async list(@Req() req: Request, @Query() input: unknown) {
    await principal(req, true);
    return listWork("csv-import", input);
  }

  @Get(":id")
  async details(@Req() req: Request, @Param("id") id: string) {
    await principal(req, true);
    return getWork("csv-import", id);
  }

  @Get(":id/errors")
  async rejected(@Req() req: Request, @Param("id") id: string) {
    await principal(req, true);
    return rejectedReport(id);
  }
}
