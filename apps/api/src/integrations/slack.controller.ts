import { Controller, Post, Req, ServiceUnavailableException } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { mutation } from "../controller.helpers";
import { dashboardUrl, sendSlackMessage } from "./slack.service";

@ApiTags("Integrations")
@ApiCookieAuth("rx_access")
@Controller("integrations")
export class SlackController {
  @Post("slack/test")
  async test(@Req() req: Request) {
    await mutation(req, true);
    const result = await sendSlackMessage(`ReconX Slack integration test\nDashboard: ${dashboardUrl()}`);
    if (result.delivery !== "DELIVERED") throw new ServiceUnavailableException(result.reason);
    return result;
  }
}
