import type { AtlasDataset, JobQueryInput, MapReferencesResult, QueryOptions } from "@better-me/opportunities";
import type { AtlasPageOptions, AtlasPageResult } from "./client";
import type { AtlasCoverageOptions, AtlasDataCoverage } from "./coverage";
import type { DatasetDelta } from "../../../../job-service/src/dataset-sync-contract";
import type { BaselineProgress } from "../../../../job-service/src/dataset-baseline-contract";
import type { AtlasBrowseBinding } from "./browse-reader";
import type { AtlasJobEvidence } from "../../../../job-service/src/browse-contract";

export const ATLAS_TABLES = ["sources", "companies", "jobs", "locations", "compensations", "listings", "observations", "snapshots"] as const;
export type AtlasTable = typeof ATLAS_TABLES[number];
export const ATLAS_CHUNK_SIZE = 128;
export type AtlasMetadata = { coverage: AtlasDataCoverage; penetratedIds: string[] };
export type AtlasMapReferencesHandle = { key: string; summary: MapReferencesResult };
export type ComputeHeader = Pick<AtlasDataset, "schemaVersion" | "revision"> & { view?: "browse" };
export type ComputeOperation =
  | { kind: "snapshot"; endpoint: string; token: string; maxBytes?: number; view?: "browse"; knownSnapshots?: string[] }
  | { kind: "page"; snapshot: string; query: JobQueryInput; options: QueryOptions; mapReferencesKey?: string; page: Omit<AtlasPageOptions, "signal"> }
  | { kind: "detail"; snapshot: string; jobId: string }
  | { kind: "metadata"; snapshot: string; options: AtlasCoverageOptions; text: string }
  | { kind: "mapReferences"; snapshot: string; endpoint: string; token: string };
export type ComputeRequest =
  | { type: "run"; id: number; operation: ComputeOperation }
  | { type: "cancel"; id: number }
  | { type: "ack"; id: number; sequence: number }
  | { type: "install"; id: number; snapshot: string; header: ComputeHeader; browseBinding?: AtlasBrowseBinding }
  | { type: "install-chunk"; snapshot: string; table: AtlasTable; values: unknown[] }
  | { type: "installed"; id: number; snapshot: string };
export type ComputeResponse =
  | { type: "evicted"; snapshot: string }
  | { type: "begin-baseline"; id: number; snapshot: string; header: Pick<AtlasDataset, "schemaVersion" | "revision"> }
  | { type: "baseline-checkpoint"; id: number; sequence: number; progress: BaselineProgress }
  | { type: "begin-snapshot"; id: number; snapshot: string; header: ComputeHeader; browseId?: string }
  | { type: "begin-delta"; id: number; snapshot: string; base: string; delta: Omit<DatasetDelta, "upserts">; browseId?: string }
  | { type: "use-snapshot"; id: number; snapshot: string; browseId?: string }
  | { type: "begin-page"; id: number; value: AtlasPageResult }
  | { type: "chunk"; id: number; sequence: number; target: AtlasTable | "summaryBuckets" | "pageBuckets" | "mapFeatures" | "officeBucketIds" | "coordinateStacks"; values: unknown[] }
  | { type: "result"; id: number; value?: AtlasMetadata | AtlasJobEvidence | AtlasMapReferencesHandle | null }
  | { type: "error"; id: number; name: string; message: string; code?: string; status?: number };

export function emptyComputeSnapshot(header: ComputeHeader): AtlasDataset {
  return { ...header, sources: [], companies: [], jobs: [], locations: [], compensations: [], listings: [], observations: [], snapshots: [] };
}
