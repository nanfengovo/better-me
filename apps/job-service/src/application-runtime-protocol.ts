import type { ToolErrorCode, TrustedToolContext } from "@better-me/opportunities";
import type { JobServiceConfig } from "./lifecycle.js";
import type { SqliteSlowQueryEntry } from "./telemetry.js";

// A small audited set of public reads uses a separate read-only WAL connection.
// All mutation/preview/external-source orchestration stays with the single writer.
export const READ_LANE_TOOLS: ReadonlySet<string> = new Set([
  "jobs.browse", "jobs.browse-query", "jobs.browse-penetration", "jobs.browse-detail",
  "locations.map-references",
  "jobs.search", "jobs.export-public", "jobs.sync-public", "jobs.sync-pages", "jobs.baseline-page", "jobs.baseline-close", "jobs.read-detail", "enrichment.status", "sources.list", "runs.list", "runs.read", "leads.list",
]);
export type RuntimeConfig = { databasePath: string; config: JobServiceConfig; readOnly: boolean; warmSnapshotWhenIdle?: boolean; recoverInterruptedRuns?: boolean };
export type RuntimeCall = {
  type: "execute";
  id: number;
  tool: string;
  input: unknown;
  context: Omit<TrustedToolContext, "signal">;
  knownBrowseSnapshots?: readonly string[];
};
export type RuntimeRequest = RuntimeCall | { type: "cancel"; id: number } | { type: "close" };
export type SerializedToolResult = {
  ok: boolean;
  errorCode?: ToolErrorCode;
  temporarilyUnavailable?: true;
  dbMs?: number;
  slowQueries?: readonly SqliteSlowQueryEntry[];
  browseViewHit?: { snapshotId: string; prefix: Uint8Array };
  json: Uint8Array;
};
export type RuntimeResponse = { type: "ready" } | { type: "closed" } | { type: "result"; id: number; result: SerializedToolResult };
export type JobRuntimeHealth = {
  status: "ok" | "degraded" | "unavailable";
  writerReady: boolean;
  readers: { ready: number; total: number };
};
