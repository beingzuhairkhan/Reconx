import { Controller, Get, Query, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { principal } from "../auth/auth.service";
import { dashboard, range, trends, validated } from "../reconciliation/queries.service";

@ApiTags("Dashboard")
@ApiCookieAuth("rx_access")
@Controller("dashboard")
export class DashboardController {
  @Get("overview")
  async summary(@Req() req: Request, @Query() input: unknown) { await principal(req); return dashboard(validated(range.strict(), input)); }

  @Get("trends")
  async trends(@Req() req: Request, @Query() input: unknown) {
    await principal(req);
    return trends(validated(range.strict(), input));
  }

  @Get("gateway-summary")
  async gateways(@Req() req: Request, @Query() input: unknown) {
    return (await this.summary(req, input)).gateway;
  }
}
