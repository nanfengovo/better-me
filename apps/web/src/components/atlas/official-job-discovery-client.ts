import { z } from "zod";
import { EntityIdSchema, HttpUrlSchema } from "@better-me/opportunities";
import {
  DiscoverOfficialJobsInputSchema,
  OfficialJobDiscoveryResultSchema,
  type DiscoverOfficialJobsInput,
} from "@better-me/source-adapters/browser-contracts";
import { AtlasImportReceiptSchema, createAtlasToolRequest } from "./service-client";

const ReceiptEvidenceSchema = z.object({
  job: z.object({ id: EntityIdSchema }),
  listings: z.array(z.object({ id: EntityIdSchema, sourceId: EntityIdSchema, sourceRecordId: z.string().optional() })),
  snapshots: z.array(z.object({ id: EntityIdSchema, listingId: EntityIdSchema, sourceUrl: HttpUrlSchema.optional(), text: z.string() })),
});

export function createOfficialJobDiscoveryClient(endpoint: string, token: string) {
  const request = createAtlasToolRequest(endpoint, token);
  return {
    discover(input: DiscoverOfficialJobsInput, signal: AbortSignal) {
      return request("jobs/discover-official", OfficialJobDiscoveryResultSchema,
        { signal, maxBytes: 8 * 1024 * 1024 }, DiscoverOfficialJobsInputSchema.parse(input));
    },
    collect(candidateId: string, idempotencyKey: string, signal: AbortSignal) {
      return request("jobs/discover-official/import", AtlasImportReceiptSchema,
        { signal }, { candidateId }, idempotencyKey);
    },
    readReceiptEvidence(jobId: string, signal: AbortSignal) {
      return request(`jobs/${encodeURIComponent(EntityIdSchema.parse(jobId))}`, ReceiptEvidenceSchema, { signal });
    },
  };
}
