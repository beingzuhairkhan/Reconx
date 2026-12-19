import { Request } from "express";
import { z } from "zod";
import { NotFoundException } from "@nestjs/common";
import { principal, requireOrigin } from "./auth/auth.service";
import { collections, QueueName } from "./database/database.service";
import { dated, filterSchema, paging, validated } from "./reconciliation/queries.service";

export async function mutation(req: Request, admin = false) {
  requireOrigin(req);
  return principal(req, admin);
}

export async function listWork(name: QueueName, input: unknown) {
  const f = validated(filterSchema, input);
  const m = await collections();
  const status = f.status ? validated(z.enum(["RECEIVED", "QUEUED", "PROCESSING", "PROCESSED", "FAILED", "DEAD_LETTER"]), f.status) : undefined;
  return paging(m.work, { queue: name, ...dated(f, "createdAt"), ...(status && { status }) }, f, "createdAt");
}

export async function getWork(name: QueueName, id: string) {
  const m = await collections();
  const work = await m.work.findOne({ queue: name, _id: id });
  if (!work) throw new NotFoundException("Job not found");
  return work;
}
