import { randomUUID } from "node:crypto";
import type http from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { taskAgUiInterruptId, type AgentTask, type TaskAgUiProjection } from "@better-me/agent-contracts";

function project(task: AgentTask): TaskAgUiProjection {
  let action: TaskAgUiProjection["action"] = null;
  if (task.status === "awaiting_answer") action = "answer";
  if (task.status === "awaiting_review") action = "review";
  if (["paused", "interrupted", "budget_exhausted"].includes(task.status)) action = "resume";
  return {
    taskId: task.id,
    status: task.status,
    revision: task.revision,
    usage: { ...task.usage },
    cursor: task.events.at(-1)?.sequence ?? 0,
    action,
  };
}

function runOutcome(state: TaskAgUiProjection) {
  if (state.status === "awaiting_answer" || state.status === "awaiting_review") {
    return {
      type: "interrupt",
      interrupts: [{
        id: taskAgUiInterruptId({ id: state.taskId, revision: state.revision, status: state.status }),
        reason: state.status,
        message: state.status === "awaiting_answer" ? "任务在等待你的答复。" : "任务在等待你的审阅。",
      }],
    };
  }
  if (state.status === "revoked" || state.status === "paused") return { type: "cancelled" };
  return { type: "success" };
}

/** Observe an already admitted durable task. Closing the stream never cancels it. */
export async function attachAgUiTaskStream(input: {
  res: http.ServerResponse;
  first: AgentTask;
  runId?: string;
  readTask: () => Promise<AgentTask>;
  isValidLease: () => Promise<boolean>;
  ownerStreams?: Set<http.ServerResponse>;
}) {
  const { res } = input;
  const abort = new AbortController();
  const disconnect = () => abort.abort();
  res.once("close", disconnect);
  input.ownerStreams?.add(res);
  const threadId = input.first.id;
  const runId = input.runId ?? randomUUID();
  const send = async (type: string, props: Record<string, unknown>) => {
    if (abort.signal.aborted || res.writableEnded || res.destroyed) return;
    const accepted = res.write(`data: ${JSON.stringify({ type, timestamp: Date.now(), ...props })}\n\n`);
    if (!accepted) abort.abort();
  };

  try {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
    await send("RUN_STARTED", { threadId, runId });
    let previous = project(input.first);
    await send("STATE_SNAPSHOT", { snapshot: previous });
    while (previous.status === "running" && !abort.signal.aborted) {
      await delay(750, undefined, { signal: abort.signal });
      if (!await input.isValidLease()) return;
      const current = project(await input.readTask());
      if (!await input.isValidLease()) return;
      if (JSON.stringify(previous) === JSON.stringify(current)) continue;
      await send("STATE_DELTA", { delta: [{ op: "replace", path: "", value: current }] });
      previous = current;
    }
    if (previous.status === "failed") {
      await send("RUN_ERROR", { message: "任务执行失败。", code: "task_failed" });
    } else {
      await send("RUN_FINISHED", { threadId, runId, result: previous, outcome: runOutcome(previous) });
    }
  } catch {
    await send("RUN_ERROR", { message: "任务状态读取中断。", code: "task_stream_interrupted" });
  } finally {
    input.ownerStreams?.delete(res);
    res.off("close", disconnect);
    if (!res.destroyed && !res.writableEnded) res.end();
  }
}
