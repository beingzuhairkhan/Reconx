import { randomUUID, createHash } from "node:crypto";
import { addAbortSignal, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Request } from "express";
import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";
import { mongo } from "mongoose";
import { config } from "../../../../packages/config/src/env";
import { Dataset, readCsv } from "../../../../packages/shared/src/source";
import { collections, StoredEvidence, Work } from "../database/database.service";
import { schedule } from "../queues/queue.service";

const bucket = (db: mongo.Db) => new mongo.GridFSBucket(db, { bucketName: "import_files" });

export async function upload(req: Request, source: Dataset, actor: string) {
  if (!req.is(["text/csv", "application/csv", "application/octet-stream"])) throw new BadRequestException("Send a CSV request body");
  if (Number(req.get("content-length")) > config.IMPORT_MAX_BYTES) throw new PayloadTooLargeException("CSV exceeds maximum upload size");
  const { db } = await collections();
  const storage = bucket(db);
  const name = randomUUID();
  const stream = storage.openUploadStream(name);
  const hash = createHash("sha256");
  let bytes = 0;
  let uploaded = false;
  const bounded = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (bytes > config.IMPORT_MAX_BYTES) return done(new PayloadTooLargeException("CSV exceeds maximum upload size"));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(req.iterator({ destroyOnReturn: false }), bounded, stream);
    uploaded = true;
    const id = `import-${source}-${hash.digest("hex")}`;
    const work = await schedule("csv-import", actor, { source, fileId: stream.id.toHexString(), bytes }, id);
    if (work.input.fileId !== stream.id.toHexString()) await storage.delete(stream.id);
    return work;
  } catch (error) {
    if (!uploaded) {
      await storage.delete(stream.id).catch(async () => {
        await db.collection("import_files.chunks").deleteMany({ files_id: stream.id });
      });
    }
    throw error;
  }
}

export type Progress = (percent: number) => Promise<void>;

export async function importCsv(work: Work, progress: Progress, signal: AbortSignal) {
  const m = await collections();
  const source = work.input.source as Dataset;
  const file = addAbortSignal(signal, bucket(m.db).openDownloadStream(new mongo.ObjectId(String(work.input.fileId))));
  const documents: StoredEvidence[] = [];
  const rejects: Array<{ _id: string; workId: string; line: number; raw: string; error: string }> = [];
  let count = 0;
  let accepted = 0;
  let rejected = 0;
  let bytesRead = 0;
  file.on("data", (chunk: Buffer) => { bytesRead += chunk.length; });
  const flush = async () => {
    signal.throwIfAborted();
    if (documents.length) await m.evidence.bulkWrite(documents.map(row => ({ updateOne: {
      filter: { _id: row._id }, update: { $setOnInsert: row }, upsert: true,
    } })), { ordered: false });
    if (rejects.length) await m.rejects.bulkWrite(rejects.map(row => ({ updateOne: {
      filter: { _id: row._id }, update: { $setOnInsert: row }, upsert: true,
    } })), { ordered: false });
    documents.length = 0;
    rejects.length = 0;
    await progress(Math.min(99, Math.floor(100 * bytesRead / Number(work.input.bytes || 1))));
  };
  try {
    for await (const row of readCsv(file, source, work._id)) {
      count++;
      if ("evidence" in row) {
        documents.push({ ...row.evidence, _id: row.evidence.sourceId, importId: work._id, createdAt: new Date() });
        accepted++;
      } else {
        rejects.push({ ...row, _id: `${work._id}:${row.line}`, workId: work._id });
        rejected++;
      }
      if (count % config.IMPORT_BATCH_SIZE === 0) await flush();
    }
    await flush();
  } catch (error) {
    const diagnostic = error as Error & { lines?: number; record?: string[]; raw?: string };
    if (typeof diagnostic.lines === "number") {
      const id = `${work._id}:parse:${diagnostic.lines}`;
      await m.rejects.updateOne({ _id: id }, { $setOnInsert: {
        workId: work._id, line: diagnostic.lines, error: diagnostic.message, raw: diagnostic.raw ?? JSON.stringify(diagnostic.record ?? []),
      } }, { upsert: true });
    }
    throw error;
  }
  return { source, count, accepted, rejected };
}
