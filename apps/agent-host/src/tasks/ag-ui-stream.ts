import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type http from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { freeChatAgUiProjection, projectTaskProgress, taskAgUiInterruptId, type AgentTask, type TaskAgUiProjection } from "@better-me/agent-contracts";

function project(task: AgentTask): TaskAgUiProjection {
  if (task.kind === "free_chat") return freeChatAgUiProjection(task);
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
  if (state.action && state.status !== "paused") {
    return {
      type: "interrupt",
      interrupts: [{
        id: taskAgUiInterruptId({ id: state.taskId, revision: state.revision, status: state.status }),
        reason: state.status,
        message: state.clarification ? `有 ${state.clarification.questionCount} 个问题待确认。`
          : state.resumeShare ? "任务在等待你确认是否共享简历。"
          : state.action === "answer" ? "任务在等待你的答复。" : state.action === "review" ? "任务在等待你的审阅。" : "核对停点后可以手动继续任务。",
      }],
    };
  }
  if (state.status === "revoked" || state.status === "paused") return { type: "cancelled" };
  return { type: "success" };
}

type AgUiObservation = { state: TaskAgUiProjection; events?: AgentTask["events"] };

/** An observation stream is read only. Closing it never cancels the task. */
export async function attachAgUiObservation(input: {
  res: http.ServerResponse;
  first: AgUiObservation;
  runId?: string;
  after?: number;
  read: () => AgUiObservation | Promise<AgUiObservation>;
  isValidLease: () => Promise<boolean>;
  ownerStreams?: Set<http.ServerResponse>;
  waitForCommit?: (revision: number, signal: AbortSignal) => Promise<void>;
}) {
  const { res } = input;
  if (res.destroyed || res.writableEnded) return;
  const abort = new AbortController();
  const disconnect = () => {
    input.ownerStreams?.delete(res);
    abort.abort();
  };
  res.once("close", disconnect);
  res.once("finish", disconnect);
  input.ownerStreams?.add(res);
  const threadId = input.first.state.taskId;
  const runId = input.runId ?? randomUUID();
  const send = async (type: string, props: Record<string, unknown>) => {
    if (abort.signal.aborted || res.writableEnded || res.destroyed) return;
    const accepted = res.write(`data: ${JSON.stringify({ type, timestamp: Date.now(), ...props })}\n\n`);
    if (!accepted) await once(res, "drain", { signal: abort.signal });
  };
  let cursor = input.after ?? 0;
  const sendProgress = async ({ events }: AgUiObservation) => {
    if (!events) return;
    const latest = events.at(-1)?.sequence ?? 0;
    const next = events.filter(item => item.sequence > cursor);
    if (cursor > latest || next.length > 200 || (next[0] && next[0].sequence !== cursor + 1)) {
      await send("CUSTOM", { name: "betterme.task.history_reset", value: { cursor: latest } });
    } else for (const event of next) {
      if (abort.signal.aborted) return;
      await send("CUSTOM", { name: "betterme.task.progress", value: projectTaskProgress(threadId, event) });
    }
    cursor = latest;
  };

  try {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
    await send("RUN_STARTED", { threadId, runId });
    let previous = input.first.state;
    await send("STATE_SNAPSHOT", { snapshot: previous });
    await sendProgress(input.first);
    while (previous.status === "running" && !abort.signal.aborted) {
      if (input.waitForCommit) await input.waitForCommit(previous.revision, abort.signal);
      else await delay(750, undefined, { signal: abort.signal });
      if (abort.signal.aborted) return;
      if (!await input.isValidLease()) return;
      const observation = await input.read();
      if (!await input.isValidLease()) return;
      const current = observation.state;
      if (JSON.stringify(previous) === JSON.stringify(current)) continue;
      await sendProgress(observation);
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
    res.off("finish", disconnect);
    if (!res.destroyed && !res.writableEnded) res.end();
  }
}

export function attachAgUiTaskStream(input: {
  res: http.ServerResponse;
  first: AgentTask;
  runId?: string;
  after?: number;
  readTask: () => Promise<AgentTask>;
  isValidLease: () => Promise<boolean>;
  ownerStreams?: Set<http.ServerResponse>;
  waitForCommit?: (revision: number, signal: AbortSignal) => Promise<void>;
}) {
  const { first, readTask, ...transport } = input;
  const observe = (task: AgentTask) => ({ state: project(task), events: task.events });
  return attachAgUiObservation({ ...transport, first: observe(first), read: async () => observe(await readTask()) });
}
