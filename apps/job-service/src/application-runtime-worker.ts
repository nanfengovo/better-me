import { parentPort, workerData } from "node:worker_threads";
import { createJobApplication } from "./application.js";
import { configuredApplicationOptions } from "./configured-application.js";
import { openJobRepository } from "./repository.js";
import { READ_LANE_TOOLS, type RuntimeConfig, type RuntimeRequest, type RuntimeResponse } from "./application-runtime-protocol.js";
import { ToolError, type ToolErrorCode, type ToolResult } from "@better-me/opportunities";

const port = parentPort!;
const { databasePath, config, readOnly, recoverInterruptedRuns } = workerData as RuntimeConfig;
const repository = openJobRepository(databasePath, { readOnly });
if (!readOnly && recoverInterruptedRuns) {
  await repository.recoverInterruptedRuns();
}
const application = createJobApplication({ ...configuredApplicationOptions(config, repository), backgroundEnrichment: !readOnly });
const calls = new Map<number, AbortController>();
const pending = new Set<Promise<void>>();
const textEncoder = new TextEncoder();
let closing = false;
const send = (message: RuntimeResponse, transfer: ArrayBuffer[] = []) => port.postMessage(message, transfer);
function safeSendResult(id: number, ok: boolean, jsonText: string, errorCode?: ToolErrorCode) {
  try {
    const json = textEncoder.encode(jsonText);
    send({ type: "result", id, result: { ok, ...(errorCode ? { errorCode } : {}), json } }, [json.buffer]);
  } catch {
    // Parent port may already be closing or detached; never emit an unhandled rejection.
  }
}

port.on("message", (message: RuntimeRequest) => {
  if (message.type === "cancel") { calls.get(message.id)?.abort(); return; }
  if (message.type === "close") {
    if (closing) return;
    closing = true;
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
  const task = (async () => {
    try {
      let serialized: { ok: boolean; errorCode?: ToolErrorCode; json: string };
      if (closing || readOnly && !READ_LANE_TOOLS.has(message.tool)) {
        const error = new ToolError(closing ? "cancelled" : "not-authorized");
        const result: ToolResult = { ok: false, requestId: message.context.requestId, error: { code: error.code, message: error.message } };
        serialized = { ok: false, errorCode: error.code, json: JSON.stringify(result) };
      } else {
        serialized = await application.registry.executeSerialized(message.tool, message.input, { ...message.context, signal: controller.signal,
          ...(readOnly ? { allowedEffects: message.context.allowedEffects.filter(effect => effect === "read-index") } : {}) });
      }
      // Validation, bounded JSON traversal and serialization belong in this lane,
      // not the HTTP event loop. Transfer bytes, not a cloned whole-library object.
      safeSendResult(message.id, serialized.ok, serialized.json, serialized.errorCode);
    } catch (error) {
      const toolError = error instanceof ToolError ? error : new ToolError("internal-error");
      const result: ToolResult = { ok: false, requestId: message.context.requestId, error: { code: toolError.code, message: toolError.message } };
      safeSendResult(message.id, false, JSON.stringify(result), toolError.code);
    }
  })().finally(() => { calls.delete(message.id); pending.delete(task); });
  pending.add(task);
});
send({ type: "ready" });
