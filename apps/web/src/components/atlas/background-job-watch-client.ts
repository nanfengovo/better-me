import { z } from "zod";
import { EntityIdSchema, HttpUrlSchema } from "@better-me/opportunities";
import {
  JobWatchReceiptSchema, JobWatchStatusSchema,
  type JobWatchConfig, type JobWatchHandle,
} from "@better-me/source-adapters/browser-contracts";
import { createAtlasToolRequest, AtlasImportReceiptSchema } from "./service-client";
import type { AtlasConnectionIdentity } from "./connection-session";

const importResultSchema = z.object({
  receipt: AtlasImportReceiptSchema,
  jobId: EntityIdSchema, snapshotId: EntityIdSchema,
  title: z.string().trim().min(1).max(1000), description: z.string().trim().min(1).max(60_000), url: HttpUrlSchema,
}).strict().refine(value => value.receipt.jobIds.includes(value.jobId));

export function createBackgroundJobWatchClient(connection: AtlasConnectionIdentity) {
  const request = createAtlasToolRequest(connection.endpoint, connection.token);
  return {
    start(handle: JobWatchHandle, config: JobWatchConfig, signal: AbortSignal) {
      return request("jobs/watch/start", JobWatchReceiptSchema, { signal }, { ...handle, config }, crypto.randomUUID());
    },
    status(handle: JobWatchHandle, signal: AbortSignal, offset?: number, view?: "matches" | "related") {
      return request("jobs/watch/status", JobWatchStatusSchema, { signal, maxBytes: 4 * 1024 * 1024 },
        { ...handle, ...(offset !== undefined ? { offset } : {}), ...(view ? { view } : {}) });
    },
    enable(handle: JobWatchHandle, enabled: boolean, signal: AbortSignal) {
      return request("jobs/watch/enable", JobWatchReceiptSchema, { signal }, { ...handle, enabled }, crypto.randomUUID());
    },
    importHit(handle: JobWatchHandle, hit: { id: string; lastObservedAt: string }, signal: AbortSignal) {
      const key = ["watch", handle.watchId, hit.id, hit.lastObservedAt].join(":").replace(/[^A-Za-z0-9._:-]/g, "_");
      return request("jobs/watch/import", importResultSchema, { signal },
        { ...handle, hitId: hit.id, lastObservedAt: hit.lastObservedAt }, key);
    },
    acknowledge(handle: JobWatchHandle, hitIds: string[], signal: AbortSignal) {
      return request("jobs/watch/ack", JobWatchReceiptSchema, { signal }, { ...handle, hitIds }, crypto.randomUUID());
    },
  };
}
