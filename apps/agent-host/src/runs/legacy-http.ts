import { createHash } from "node:crypto";
import type http from "node:http";
import type { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { encodeSseEvent } from "../events/event-bus.js";
import type { RuntimeRegistry } from "../runtime/registry.js";
import type { AgentRunManager } from "./run-manager.js";

const UNTRUSTED_CLI_DETAIL =
  "普通 CLI 任务未开放：请在项目理解的「本账号工具授权与状态」中独立授权，使用带强制隔离的受控阅读；不会继承电脑共享登录。";

export async function handleLegacyAndRuntimeHttp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  url: URL,
  deps: {
    ownerId: string;
    checkpointer: SqliteSaver;
    runtimeRegistry: RuntimeRegistry;
    trustedSingleUserRuntimeExecution: boolean;
    ensureRuntimeScan: () => Promise<void>;
    getRunManager: () => AgentRunManager;
    ownerStreams: Map<string, Set<http.ServerResponse>>;
    isCurrentOwner: () => Promise<boolean>;
    sendJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  },
): Promise<boolean> {
  const thread = (kind: string, id: string) => createHash("sha256").update(JSON.stringify([deps.ownerId, kind, id])).digest("hex");

  // Legacy graphs are history only, not a second executor / approval authority.
  if (req.method === "POST" && ["/api/v1/agent/workflows/career/start", "/api/v1/agent/workflows/career/resume"].includes(pathname)) {
    deps.sendJson(res, 410, { error: "career_workflow_moved_to_tasks", next: "/api/v1/agent/tasks" });
    return true;
  }
  const careerState = pathname.match(/^\/api\/v1\/agent\/workflows\/career\/state\/([A-Za-z0-9._:-]{1,200})$/);
  if (req.method === "GET" && careerState) {
    const threadId = careerState[1]!;
    const tuple = await deps.checkpointer.getTuple({ configurable: { thread_id: thread("career", threadId) } });
    if (!tuple) {
      deps.sendJson(res, 404, { error: "thread_not_found" });
      return true;
    }
    deps.sendJson(res, 200, {
      legacy: true,
      readOnly: true,
      threadId,
      checkpointId: tuple.checkpoint.id,
      state: tuple.checkpoint.channel_values,
      pendingWrites: tuple.pendingWrites ?? [],
    });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/v1/agent/runtimes") {
    await deps.ensureRuntimeScan();
    deps.sendJson(res, 200, {
      runtimes: deps.runtimeRegistry.list().map(runtime =>
        deps.trustedSingleUserRuntimeExecution ? runtime : { ...runtime, canRun: false, readiness: "unsupported", detail: UNTRUSTED_CLI_DETAIL },
      ),
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/v1/agent/runtimes/scan") {
    const runtimes = await (deps.trustedSingleUserRuntimeExecution ? deps.runtimeRegistry.scan() : deps.runtimeRegistry.discoverExecutables({ force: true }));
    deps.sendJson(res, 200, {
      runtimes: runtimes.map(runtime =>
        deps.trustedSingleUserRuntimeExecution ? runtime : { ...runtime, canRun: false, readiness: "unsupported", detail: UNTRUSTED_CLI_DETAIL },
      ),
    });
    return true;
  }

  // Legacy runs remain readable/cancellable; all new text execution is a task.
  if (req.method === "POST" && pathname === "/api/v1/agent/runs") {
    deps.sendJson(res, 410, { error: "runtime_run_moved_to_tasks", next: "/api/v1/agent/tasks" });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/v1/agent/runs") {
    const runManager = deps.getRunManager();
    await runManager.ready();
    const rawLimit = Number(url.searchParams.get("limit") ?? "50");
    deps.sendJson(res, 200, { runs: runManager.list(Number.isFinite(rawLimit) ? rawLimit : 50) });
    return true;
  }

  const runMatch = pathname.match(/^\/api\/v1\/agent\/runs\/([A-Za-z0-9._:-]+)$/);
  if (req.method === "GET" && runMatch) {
    const runManager = deps.getRunManager();
    await runManager.ready();
    const runId = runMatch[1]!;
    const run = runManager.get(runId);
    if (!run) {
      deps.sendJson(res, 404, { error: "run_not_found" });
      return true;
    }
    const output = await runManager.getOutput(runId);
    deps.sendJson(res, 200, { run, latestSequence: runManager.events.latestSequence(runId), ...output });
    return true;
  }

  const eventMatch = pathname.match(/^\/api\/v1\/agent\/runs\/([A-Za-z0-9._:-]+)\/events$/);
  if (req.method === "GET" && eventMatch) {
    const runManager = deps.getRunManager();
    await runManager.ready();
    const runId = eventMatch[1]!;
    if (!runManager.get(runId)) {
      deps.sendJson(res, 404, { error: "run_not_found" });
      return true;
    }
    const headerValue = req.headers["last-event-id"];
    const parsedHeader = typeof headerValue === "string" ? Number(headerValue.split(":")[1]) : NaN;
    const queryAfter = Number(url.searchParams.get("after") ?? "");
    const afterSequence =
      Number.isFinite(queryAfter) && queryAfter >= 0
        ? queryAfter
        : Number.isFinite(parsedHeader) && parsedHeader >= 0
          ? parsedHeader
          : 0;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 2000\n\n");
    const streams = deps.ownerStreams.get(deps.ownerId) ?? new Set<http.ServerResponse>();
    streams.add(res);
    deps.ownerStreams.set(deps.ownerId, streams);
    for (const ev of runManager.events.get(runId, afterSequence)) res.write(encodeSseEvent(ev));
    const unsubscribe = runManager.events.subscribe(runId, ev => {
      if (!res.destroyed) res.write(encodeSseEvent(ev));
    });
    const heartbeat = setInterval(() => {
      void deps
        .isCurrentOwner()
        .then(valid => {
          if (!valid) {
            res.end();
            return;
          }
          if (!res.destroyed && !res.writableEnded) res.write(": keepalive\n\n");
        })
        .catch(() => res.end());
    }, 15_000);
    heartbeat.unref();
    res.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(res);
      if (!streams.size) deps.ownerStreams.delete(deps.ownerId);
    });
    return true;
  }

  const cancelMatch = pathname.match(/^\/api\/v1\/agent\/runs\/([A-Za-z0-9._:-]+)\/cancel$/);
  if (req.method === "POST" && cancelMatch) {
    const runManager = deps.getRunManager();
    await runManager.ready();
    const runId = cancelMatch[1]!;
    const run = runManager.cancel(runId);
    if (!run) {
      deps.sendJson(res, 404, { error: "run_not_found" });
      return true;
    }
    deps.sendJson(res, 202, { run });
    return true;
  }

  if (req.method === "POST" && ["/api/v1/agent/jd-match/start", "/api/v1/agent/jd-match/resume"].includes(pathname)) {
    deps.sendJson(res, 410, { error: "jd_match_moved_to_tasks", next: "/api/v1/agent/tasks" });
    return true;
  }

  const stateMatch = pathname.match(/^\/api\/v1\/agent\/jd-match\/state\/([A-Za-z0-9._:-]+)$/);
  if (req.method === "GET" && stateMatch) {
    const threadId = stateMatch[1]!;
    const tuple = await deps.checkpointer.getTuple({ configurable: { thread_id: thread("jd", threadId) } });
    if (!tuple) {
      deps.sendJson(res, 404, { error: "thread_not_found" });
      return true;
    }
    deps.sendJson(res, 200, {
      threadId,
      checkpointId: tuple.checkpoint.id,
      next: (tuple as { next?: unknown }).next ?? [],
      state: tuple.checkpoint.channel_values,
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/v1/agent/chat") {
    deps.sendJson(res, 410, { error: "free_chat_moved_to_tasks", next: "/api/v1/agent/tasks" });
    return true;
  }

  return false;
}
