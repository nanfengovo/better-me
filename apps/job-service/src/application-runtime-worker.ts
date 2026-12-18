import { parentPort, workerData } from "node:worker_threads";
import { createJobApplication } from "./application.js";
import { configuredApplicationOptions } from "./configured-application.js";
import { openJobRepository } from "./repository.js";
import { READ_LANE_TOOLS, type RuntimeConfig, type RuntimeRequest, type RuntimeResponse } from "./application-runtime-protocol.js";
import { currentSqliteRequestStats, runWithSqliteRequestTiming, type SqliteSlowQueryEntry } from "./telemetry.js";
import { ToolError, type ToolErrorCode, type ToolResult } from "@better-me/opportunities";

const port = parentPort!;
const { databasePath, config, readOnly, warmSnapshotWhenIdle, recoverInterruptedRuns } = workerData as RuntimeConfig;
const repository = openJobRepository(databasePath, { readOnly, hostedSourceIds: config.hostedSourceIds });
if (!readOnly && recoverInterruptedRuns) {
  await repository.recoverInterruptedRuns();
}
const application = createJobApplication({ ...configuredApplicationOptions(config, repository), backgroundEnrichment: !readOnly });
const calls = new Map<number, AbortController>();
const pending = new Set<Promise<void>>();
const textEncoder = new TextEncoder();
let closing = false;
const IDLE_SNAPSHOT_WARMUP_DELAY_MS = 10_000;
const idleSnapshotWarmupTimer = readOnly && warmSnapshotWhenIdle
  ? setTimeout(() => {
      if (!closing && pending.size === 0) {
        void repository.readSnapshot().catch(() => {});
      }
    }, IDLE_SNAPSHOT_WARMUP_DELAY_MS)
  : undefined;
idleSnapshotWarmupTimer?.unref();
const send = (message: RuntimeResponse, transfer: ArrayBuffer[] = []) => port.postMessage(message, transfer);
function safeSendBytesResult(
  id: number,
  ok: boolean,
  jsonBytes: Uint8Array,
  errorCode?: ToolErrorCode,
  dbMs?: number,
  slowQueries?: readonly SqliteSlowQueryEntry[],
  browseViewHit?: { snapshotId: string; prefix: Uint8Array },
) {
  try {
    const owned = jsonBytes.byteOffset === 0 && jsonBytes.byteLength === jsonBytes.buffer.byteLength
      ? jsonBytes
      : jsonBytes.slice();
    const transfer = owned.byteLength > 0 ? [owned.buffer as ArrayBuffer] : [];
    send({
      type: "result",
      id,
      result: {
        ok,
        ...(errorCode ? { errorCode } : {}),
        ...(dbMs && dbMs > 0 ? { dbMs } : {}),
        ...(slowQueries?.length ? { slowQueries } : {}),
        ...(browseViewHit ? { browseViewHit } : {}),
        json: owned,
      },
    }, transfer);
  } catch {
    // Parent port may already be closing or detached; never emit an unhandled rejection.
  }
}

port.on("message", (message: RuntimeRequest) => {
  if (message.type === "cancel") { calls.get(message.id)?.abort(); return; }
  if (message.type === "close") {
    if (closing) return;
    closing = true;
    if (idleSnapshotWarmupTimer) clearTimeout(idleSnapshotWarmupTimer);
    void (async () => {
      try {
        await application.shutdown();
        while (pending.size) await Promise.allSettled([...pending]);
      } finally {
        try { repository.close(); } catch { /* ignore close error during shutdown */ }
        try { send({ type: "closed" }); } catch { /* parent may already be gone */ }
        try { port.close(); } catch { /* ignore port close error */ }
      }
    })();
    return;
  }
  const controller = new AbortController();
  calls.set(message.id, controller);
  const task = runWithSqliteRequestTiming(async () => {
    try {
      let serialized: { ok: boolean; errorCode?: ToolErrorCode; browseViewHit?: { snapshotId: string; prefix: Uint8Array }; json: Uint8Array };
      if (closing || readOnly && !READ_LANE_TOOLS.has(message.tool)) {
        const error = new ToolError(closing ? "cancelled" : "not-authorized");
        const result: ToolResult = { ok: false, requestId: message.context.requestId, error: { code: error.code, message: error.message } };
        serialized = { ok: false, errorCode: error.code, json: textEncoder.encode(JSON.stringify(result)) };
      } else {
        serialized = await application.registry.executeSerializedBytes(
          message.tool,
          message.input,
          {
            ...message.context,
            signal: controller.signal,
            ...(readOnly ? { allowedEffects: message.context.allowedEffects.filter(effect => effect === "read-index") } : {}),
          },
          message.knownBrowseSnapshots?.length ? { knownBrowseSnapshots: message.knownBrowseSnapshots } : undefined,
        );
      }
      const sqlStats = currentSqliteRequestStats();
      // Validation, bounded JSON traversal and serialization belong in this lane,
      // not the HTTP event loop. Transfer bytes, not a cloned whole-library object.
      safeSendBytesResult(message.id, serialized.ok, serialized.json, serialized.errorCode, sqlStats?.dbMs, sqlStats?.slowQueries, serialized.browseViewHit);
    } catch (error) {
      const sqlStats = currentSqliteRequestStats();
      const toolError = error instanceof ToolError ? error : new ToolError("internal-error");
      const result: ToolResult = { ok: false, requestId: message.context.requestId, error: { code: toolError.code, message: toolError.message } };
      safeSendBytesResult(message.id, false, textEncoder.encode(JSON.stringify(result)), toolError.code, sqlStats?.dbMs, sqlStats?.slowQueries);
    }
  }).finally(() => { calls.delete(message.id); pending.delete(task); });
  pending.add(task);
});
send({ type: "ready" });
