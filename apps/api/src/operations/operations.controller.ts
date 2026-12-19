import { Controller, Get, Req, ServiceUnavailableException } from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { Request } from "express";
import { config } from "../../../../packages/config/src/env";
import { principal } from "../auth/auth.service";
import { collections, jobs } from "../database/database.service";
import { queue } from "../queues/queue.service";

@ApiTags("Health and operations")
@Controller()
export class OperationsController {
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
