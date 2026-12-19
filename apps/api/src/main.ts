import "reflect-metadata";
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, RequestMethod } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";
import { config } from "../../../packages/config/src/env";
import { bootstrapUsers } from "./auth/auth.service";
import { AppModule } from "./app.module";
import { closeDatabase, initializeDatabase, log } from "./database/database.service";
import { closeQueues } from "./queues/queue.service";

@Catch()
class ApiErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const requestId = res.getHeader("x-request-id");
    const status = error instanceof HttpException ? error.getStatus() : 500;
    if (status === 500) log.error({ requestId, kind: (error as Error)?.name }, "Unhandled API failure");
    if (res.headersSent) return res.end();
    const details = error instanceof HttpException ? error.getResponse() : { message: "Request could not be completed" };
    res.status(status).json({ statusCode: status, requestId, ...(typeof details === "string" ? { message: details } : details) });
  }
}

async function main() {
  await initializeDatabase();
  await bootstrapUsers();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, logger: false });
  if (config.NODE_ENV === "production") app.set("trust proxy", 1);
  app.setGlobalPrefix("api/v1", { exclude: [
    { path: "health", method: RequestMethod.GET }, { path: "health/ready", method: RequestMethod.GET },
    { path: "webhooks/payments", method: RequestMethod.POST },
  ] });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const id = randomUUID();
    const started = Date.now();
    res.setHeader("x-request-id", id);
    res.setHeader("cache-control", "no-store");
    res.on("finish", () => log.info({ requestId: id, method: req.method, path: req.path,
      status: res.statusCode, durationMs: Date.now() - started }, "HTTP request"));
    next();
  });
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: new URL(config.WEB_URL).origin, credentials: true });
  app.useGlobalFilters(new ApiErrors());
  const openApi = new DocumentBuilder().setTitle("ReconX API").setVersion("1.0").addBearerAuth().addCookieAuth("rx_access").build();
  SwaggerModule.setup("docs", app, SwaggerModule.createDocument(app, openApi));
  await app.listen(config.API_PORT, "0.0.0.0");
  log.info({ port: config.API_PORT }, "ReconX API ready");
  const stop = async () => { await app.close(); await closeQueues(); await closeDatabase(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
main().catch(error => { log.fatal({ kind: error?.name, message: error?.message }, "API startup failed"); process.exit(1); });

