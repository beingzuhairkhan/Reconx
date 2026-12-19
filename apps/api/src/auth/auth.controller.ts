import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { Request, Response } from "express";
import { z } from "zod";
import { AuthOperations, principal, requireOrigin } from "./auth.service";
import { validated } from "../reconciliation/queries.service";

const loginSchema = z
  .object({ email: z.email(), password: z.string().min(1).max(72) })
  .strict();

@ApiTags("Authentication")
@Controller("auth")
export class AuthController {
  constructor(@Inject(AuthOperations) private readonly auth: AuthOperations) {}

  @Post("login")
  @HttpCode(200)
  @Throttle({ default: { limit: 12, ttl: 60000 } })
  login(
    @Req() req: Request,
    @Body() input: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    requireOrigin(req);
    const value = validated(loginSchema, input);
    return this.auth.login(value.email, value.password, res);
  }

  @Post("refresh")
  @HttpCode(200)
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    requireOrigin(req);
    return this.auth.refresh(req, res);
  }

  @Post("logout")
  @HttpCode(200)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    requireOrigin(req);
    return this.auth.logout(req, res);
  }

  @Get("me")
  @ApiCookieAuth("rx_access")
  me(@Req() req: Request) {
    return principal(req);
  }
}
