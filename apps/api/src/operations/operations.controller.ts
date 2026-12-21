import { Controller, Get, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { Request } from "express";
import { config } from "../../../../packages/config/src/env";
import { principal } from "../auth/auth.service";
import { collections, jobs } from "../database/database.service";
import { queue, redisStatus } from "../queues/queue.service";

@ApiTags("Health and operations")
@Controller()
export class OperationsController {
  @Get("health") @SkipThrottle()
  live() {
    queue("webhook-processing");
    return { status: "up", redis: redisStatus() };
  }

  @Get("health/ready") @SkipThrottle()
  async ready() {
    queue("webhook-processing");
    let database: "connected" | "degraded" = "connected";
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { db } = await collections();
      await Promise.race([db.command({ ping: 1 }), new Promise<never>((_, reject) =>
        timer = setTimeout(() => reject(new Error("Database health check timed out")), 3000))]);
    } catch { database = "degraded"; }
    finally { if (timer) clearTimeout(timer); }
    return { status: "up", database, redis: redisStatus() };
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
