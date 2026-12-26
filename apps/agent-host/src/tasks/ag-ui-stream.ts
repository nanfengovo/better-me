import { randomUUID } from "node:crypto";
import type { TaskExecutionStreamHub } from "./execution-stream.js";
import { once } from "node:events";
import type http from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { CareerPublicToolInvocationSchema, freeChatAgUiProjection, projectTaskProgress, taskAgUiInterruptId, type AgentTask, type TaskAgUiProjection } from "@better-me/agent-contracts";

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

type ReplySource = Pick<TaskExecutionStreamHub, "publicReply" | "subscribe">;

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
  replySource?: ReplySource;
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
  let latestNotice = 0;
  let signalReply: (() => void) | undefined;
  let replyCursor: number | undefined;
  let turnRevision: number | undefined;
  let messageId: string | undefined;
  let draftAbandoned = false;
  const provisional = { betterme: { provisional: true } };
  // A slow observer can miss the gap between old completion and a new start.
  // It must not silently continue over the new turn in the same AG-UI run.
  const initialEvents = input.first.events ?? [];
  let startedSequence: number | undefined;
  for (let index = initialEvents.length - 1; index >= 0; index--) {
    const event = initialEvents[index]!;
    if (event.kind === "started") { startedSequence = event.sequence; break; }
  }
  const endDraft = async () => {
    if (!messageId) return;
    const id = messageId;
    messageId = undefined;
    await send("TEXT_MESSAGE_END", { messageId: id, metadata: provisional });
  };
  const sendReply = async (revision: number) => {
    if (draftAbandoned) return;
    const current = input.replySource?.publicReply(threadId);
    if (!current || current.revision > revision) return;
    if (turnRevision !== undefined && current.revision !== turnRevision) return;
    turnRevision = current.revision;
    const after = replyCursor ?? current.firstSeq - 1;
    // A missing ring-buffer prefix cannot be represented as a whole message.
    if (current.oldestSeq > after + 1) {
      draftAbandoned = true;
      const truncatedMessageId = messageId;
      await endDraft();
      await send("CUSTOM", { name: "betterme.task.reply_reset", value: { messageId: truncatedMessageId, reason: "transient_history_gap" } });
      return;
    }
    const pending = current.events.filter(fragment => fragment.seq > after);
    if (!pending.length) { replyCursor = current.latestSeq; return; }
    // These are owner-authorized temporary previews, never final output.
    if (!await input.isValidLease() || abort.signal.aborted) {
      disconnect();
      return;
    }
    for (const fragment of pending) {
      if ("finished" in fragment) {
        const previousId = messageId;
        await endDraft();
        if (!fragment.ok && previousId) {
          await send("CUSTOM", { name: "betterme.task.reply_reset", value: { messageId: previousId, reason: "model_failed" } });
        }
        continue;
      }
      if ("authorPreview" in fragment) {
        await send("CUSTOM",{name:"betterme.reply.author_progress",value:{...fragment.authorPreview,sequence:fragment.seq,taskId:threadId}});
        continue;
      }
      if ("presentation" in fragment) {
        await send("CUSTOM",{name:"betterme.reply.block_progress",value:{...fragment.presentation,sequence:fragment.seq,taskId:threadId}});
        continue;
      }
      if (!messageId) {
        messageId = runId + ":reply:" + fragment.seq;
        await send("TEXT_MESSAGE_START", { messageId, role: "assistant", metadata: provisional });
      }
      await send("TEXT_MESSAGE_CONTENT", { messageId, delta: fragment.text });
    }
    replyCursor = current.latestSeq;
  };
  const sendProgress = async ({ events }: AgUiObservation) => {
    if (!events) return;
    const latest = events.at(-1)?.sequence ?? 0;
    const next = events.filter(item => item.sequence > cursor);
    if (cursor > latest || next.length > 200 || (next[0] && next[0].sequence !== cursor + 1)) {
      await send("CUSTOM", { name: "betterme.task.history_reset", value: { cursor: latest } });
    } else for (const event of next) {
      if (abort.signal.aborted) return;
      await send("CUSTOM", { name: "betterme.task.progress", value: projectTaskProgress(threadId, event) });
      const observed = event.kind === "tool_call" && CareerPublicToolInvocationSchema.safeParse(event.trace?.publicTool);
      if (observed && observed.success) {
        const operation = observed.data;
        const toolCallId = threadId + ":tool:" + event.sequence;
        // Names are reserved for observation, not for dispatch on the client.
        const metadata = { betterme: { observationOnly: true, redacted: true } };
        await send("TOOL_CALL_START", { toolCallId, toolCallName: "betterme.observe." + operation.name, metadata });
        await send("TOOL_CALL_ARGS", { toolCallId, delta: JSON.stringify(operation.args), metadata });
        // End of argument transmission, NOT a claim that the tool completed.
        await send("TOOL_CALL_END", { toolCallId, metadata });
      }
    }
    cursor = latest;
  };

  const unsubscribe = input.first.state.status === "running" ? input.replySource?.subscribe(threadId, event => {
    if (event.type !== "model_finished" && event.type !== "reply_block_progress" && event.type !== "bmui_static_preview" && (event.type !== "text_delta" || event.provisionalProse !== true)) return;
    latestNotice++;
    signalReply?.();
  }) : undefined;
  try {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
    await send("RUN_STARTED", { threadId, runId });
    let previous = input.first.state;
    if (!await input.isValidLease()) return;
    await send("STATE_SNAPSHOT", { snapshot: previous });
    if (previous.presentation) await send("CUSTOM", { name: "betterme.reply.presentation_committed", value: previous.presentation });
    await sendProgress(input.first);
    while (previous.status === "running" && !abort.signal.aborted) {
      const observedNotice = latestNotice;
      await sendReply(previous.revision);
      if (abort.signal.aborted) return;
      const waiter = new AbortController();
      const signal = AbortSignal.any([abort.signal, waiter.signal]);
      try {
        const commit = (input.waitForCommit
          ? input.waitForCommit(previous.revision, signal)
          : delay(750, undefined, { signal })).then(() => "commit" as const);
        if (input.replySource) {
          const text = new Promise<"reply">(resolve => {
            signalReply = () => resolve("reply");
            // A fragment may have arrived while writing or checking the lease.
            if (latestNotice !== observedNotice) signalReply();
          });
          if (await Promise.race([commit, text]) === "reply") continue;
        } else await commit;
      } finally {
        signalReply = undefined;
        waiter.abort();
      }
      if (abort.signal.aborted) return;
      if (!await input.isValidLease()) return;
      const observation = await input.read();
      if (!await input.isValidLease()) return;
      const current = observation.state;
      // Drain the old turn before moving its durable observation cursor;
      // never append a newer turn to the current observer's message.
      await sendReply(previous.revision);
      if (abort.signal.aborted) return;
      if (startedSequence !== undefined && observation.events?.some(event => event.kind === "started" && event.sequence > startedSequence!)) {
        await endDraft();
        await send("RUN_ERROR", { message: "任务已进入新一轮，请重新连接观察。", code: "observation_turn_changed" });
        return;
      }
      if (JSON.stringify(previous) === JSON.stringify(current)) continue;
      await sendProgress(observation);
      await send("STATE_DELTA", { delta: [{ op: "replace", path: "", value: current }] });
      if (current.presentation && JSON.stringify(previous.presentation) !== JSON.stringify(current.presentation)) {
        if (!await input.isValidLease()) return;
        await send("CUSTOM", { name: "betterme.reply.presentation_committed", value: current.presentation });
      }
      previous = current;
    }
    await endDraft();
    if (previous.status === "failed") {
      await send("RUN_ERROR", { message: "任务执行失败。", code: "task_failed" });
    } else {
      await send("RUN_FINISHED", { threadId, runId, result: previous, outcome: runOutcome(previous) });
    }
  } catch {
    await endDraft();
    await send("RUN_ERROR", { message: "任务状态读取中断。", code: "task_stream_interrupted" });
  } finally {
    unsubscribe?.();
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
  replySource?: ReplySource;
}) {
  const { first, readTask, ...transport } = input;
  const observe = (task: AgentTask) => ({ state: project(task), events: task.events });
  return attachAgUiObservation({ ...transport,
    // Only free_chat's explicitly classified provisional prose reaches AG-UI.
    replySource: first.kind === "free_chat" && !first.responseContract ? input.replySource : undefined,
    first: observe(first), read: async () => observe(await readTask()) });
}
