import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Module, NotFoundException,
  Param, Patch, Post, Query, RawBodyRequest, Req, Res, ServiceUnavailableException } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { SkipThrottle, Throttle, ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { randomUUID } from "node:crypto";
import { Request, Response } from "express";
import { z } from "zod";
import { config } from "../../../packages/config/src/env";
import { headers, Dataset, digest } from "../../../packages/shared/src/source";
import { login, logout, principal, refresh, requireOrigin } from "./auth";
import { collections, jobs, QueueName, transaction } from "./database";
import { reverse } from "./finance";
import { upload } from "./ingestion";
import { canonical, dashboard, dated, endDate, filterSchema, matching, paging, range, transactionDetail, trends, validated, visibleEvidence } from "./queries";
import { queue, schedule } from "./queue";
import { downloadGenerated, rejectedReport, report, reportTypes } from "./reports";
import { acceptWebhook } from "./webhooks";

const idField = z.string().min(1).max(250);
const loginSchema = z.object({ email: z.email(), password: z.string().min(1).max(72) }).strict();
const statusSchema = z.object({ status: z.enum(["OPEN", "INVESTIGATING", "RESOLVED", "IGNORED"]), note: z.string().trim().max(2000).optional() }).strict();
const refundSchema = z.object({ paymentKey: idField, amountPaise: z.number().int().safe().positive() }).strict();
const reportSchema = z.object({ type: z.enum(reportTypes), runId: idField.optional() }).strict();

async function mutation(req: Request, admin = false) { requireOrigin(req); return principal(req, admin); }

@ApiTags("Authentication")
@Controller("auth")
class AuthController {
  @Post("login") @HttpCode(200) @Throttle({ default: { limit: 12, ttl: 60000 } })
  login(@Req() req: Request, @Body() input: unknown, @Res({ passthrough: true }) res: Response) {
    requireOrigin(req);
    const value = validated(loginSchema, input);
    return login(value.email, value.password, res);
  }

  @Post("refresh") @HttpCode(200)
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    requireOrigin(req); return refresh(req, res);
  }

  @Post("logout") @HttpCode(200)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    requireOrigin(req); return logout(req, res);
  }

  @Get("me") @ApiCookieAuth("rx_access")
  me(@Req() req: Request) { return principal(req); }
}

@ApiTags("Webhooks")
@Controller("webhooks")
class WebhooksController {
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
    const pipeline = [{ $match: base }, { $lookup: { from: "jobs", localField: "_id", foreignField: "_id", as: "job" } },
      { $set: { status: { $first: "$job.status" }, attempts: { $first: "$job.attempts" }, result: { $first: "$job.result" } } },
      ...(f.status ? [{ $match: { status: f.status } }] : []), { $project: { raw: 0, hash: 0, headers: 0, job: 0 } }];
    const [items, totals] = await Promise.all([
      m.webhooks.aggregate([...pipeline, { $sort: { createdAt: f.sort === "oldest" ? 1 : -1, _id: -1 } },
        { $skip: (f.page - 1) * f.limit }, { $limit: f.limit }]).toArray(),
      m.webhooks.aggregate([...pipeline, { $count: "total" }]).toArray(),
    ]);
    return { items, total: totals[0]?.total ?? 0, page: f.page, limit: f.limit };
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

@ApiTags("Dashboard")
@ApiCookieAuth("rx_access")
@Controller("dashboard")
class DashboardController {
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

@ApiTags("Reconciliation")
@ApiCookieAuth("rx_access")
@Controller("reconciliation")
class ReconciliationController {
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

async function listWork(name: QueueName, input: unknown) {
  const f = validated(filterSchema, input);
  const m = await collections();
  const status = f.status ? validated(z.enum(["RECEIVED", "QUEUED", "PROCESSING", "PROCESSED", "FAILED", "DEAD_LETTER"]), f.status) : undefined;
  return paging(m.work, { queue: name, ...dated(f, "createdAt"), ...(status && { status }) }, f, "createdAt");
}

async function getWork(name: QueueName, id: string) {
  const m = await collections();
  const work = await m.work.findOne({ queue: name, _id: id });
  if (!work) throw new NotFoundException("Job not found");
  return work;
}

const entities = { orders: "order", payments: "payment", settlements: "settlement", "bank-transactions": "bank",
  refunds: "refund", chargebacks: "chargeback", "cod-remittances": "cod" } as const;

@ApiTags("Financial records")
@ApiCookieAuth("rx_access")
@Controller()
class RecordsController {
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
    const sort = f.sort === "amount" ? { amount: -1, _id: -1 } : { date: f.sort === "oldest" ? 1 : -1, _id: -1 };
    const [page] = await m.evidence.aggregate([
      { $match: { ...visible, kind } }, { $project: { raw: 0 } }, ...canonical, { $match: filters },
      { $facet: { items: [{ $sort: sort }, { $skip: (f.page - 1) * f.limit }, { $limit: f.limit }, { $unset: ["rank", "sequence"] }],
        totals: [{ $count: "total" }] } },
    ], { allowDiskUse: true }).toArray();
    return { items: page.items, total: page.totals[0]?.total ?? 0, page: f.page, limit: f.limit };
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
  async refundRequests(@Req() req: Request, @Query() input: unknown) { await principal(req); return listWork("refund-processing", input); }
}

@ApiTags("Imports")
@ApiCookieAuth("rx_access")
@Controller("imports")
class ImportsController {
  @Post() @HttpCode(202)
  async upload(@Req() req: Request, @Query("source") source: string) {
    const user = await mutation(req, true);
    if (!Object.hasOwn(headers, source)) throw new BadRequestException("Unknown import source");
    return upload(req, source as Dataset, user.id);
  }

  @Get()
  async list(@Req() req: Request, @Query() input: unknown) { await principal(req, true); return listWork("csv-import", input); }

  @Get(":id")
  async details(@Req() req: Request, @Param("id") id: string) { await principal(req, true); return getWork("csv-import", id); }

  @Get(":id/errors")
  async rejected(@Req() req: Request, @Param("id") id: string) { await principal(req, true); return rejectedReport(id); }
}

@ApiTags("Ledger and audit")
@ApiCookieAuth("rx_access")
@Controller()
class LedgerController {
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

@ApiTags("Reports")
@ApiCookieAuth("rx_access")
@Controller("reports")
class ReportsController {
  @Get()
  async list(@Req() req: Request, @Query() input: unknown) { await principal(req); return listWork("report-generation", input); }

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
  async status(@Req() req: Request, @Param("id") id: string) { await principal(req); return getWork("report-generation", id); }

  @Get(":id/file")
  async file(@Req() req: Request, @Param("id") id: string) {
    await principal(req);
    const work = await getWork("report-generation", id);
    if (work.status !== "PROCESSED") throw new BadRequestException("Report is still preparing");
    return downloadGenerated(work);
  }
}

@ApiTags("Health and operations")
@Controller()
class HealthController {
  @Get("health") @SkipThrottle()
  live() { return { status: "ok" }; }

  @Get("health/ready") @SkipThrottle()
  async ready() {
    try {
      const { db } = await collections();
      const timeout = AbortSignal.timeout(3000);
      await Promise.race([
        Promise.all([db.command({ ping: 1 }), queue("webhook-processing").getJobCounts("waiting")]),
        new Promise<never>((_, reject) => timeout.addEventListener("abort", () => reject(timeout.reason), { once: true })),
      ]);
      return { status: "ready" };
    } catch { throw new ServiceUnavailableException("Dependency unavailable"); }
  }

  @Get("operations/queues") @ApiCookieAuth("rx_access")
  async status(@Req() req: Request) {
    await principal(req);
    const { work, workers } = await collections();
    return { limits: { concurrency: config.JOB_CONCURRENCY, admission: config.QUEUE_LIMIT },
      queues: await work.aggregate([{ $group: { _id: { queue: "$queue", status: "$status" }, count: { $sum: 1 } } }]).toArray(),
      names: jobs, activeWorkers: await workers.countDocuments({ seenAt: { $gte: new Date(Date.now() - 20000) } }),
    };
  }
}

@Module({ controllers: [AuthController] }) class AuthModule {}
@Module({ controllers: [WebhooksController] }) class WebhooksModule {}
@Module({ controllers: [RecordsController, ImportsController] }) class SourcesModule {}
@Module({ controllers: [DashboardController, ReconciliationController] }) class ReconciliationModule {}
@Module({ controllers: [LedgerController] }) class LedgerModule {}
@Module({ controllers: [ReportsController] }) class ReportsModule {}
@Module({ controllers: [HealthController] }) class HealthModule {}

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 300 }]), AuthModule, WebhooksModule,
    SourcesModule, ReconciliationModule, LedgerModule, ReportsModule, HealthModule],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}

