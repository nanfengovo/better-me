import type http from "node:http";
import {
  AgentExecutionEventSchema,
  AgentExecutionSummarySchema,
  executionPhaseForToolKind,
  inferAgentToolKind,
  type AgentTask,
  type AgentExecutionEvent,
  type AgentExecutionPhase,
  type AgentExecutionSummary,
  type AgentPlanEntry,
  type AgentMessageReasoningEffort,
  type AgentToolCallRecord,
  type AgentToolKind,
  type AgentToolLocation,
  type AgentToolStatus,
} from "@better-me/agent-contracts";
import type { TaskExecutionJournal } from "./execution-journal.js";

const MAX_TASKS_PER_OWNER = 64;
const MAX_EVENTS_PER_TASK = 256;
const MAX_SSE_PENDING_BYTES = 1024 * 1024;

type TaskStreamChannel = {
  taskId: string;
  seq: number;
  reservedThrough: number;
  settled: boolean;
  generation: symbol;
  turn?: { revision: number; started: number; summary?: AgentExecutionSummary; stopReason?: string };
  firstSeq: number;
  updatedAt: number;
  events: AgentExecutionEvent[];
  listeners: Set<(event: AgentExecutionEvent) => void>;
};

export function encodeExecutionSseEvent(event: AgentExecutionEvent): string {
  return `event: execution\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
}

function truncatePreview(value: unknown, limit = 1200): string | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit - 1)}…`;
}

function countThoughtNodes(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const paragraphs = trimmed
    .split(/\n{2,}|\r?\n(?=\s*(?:[-*•]|\d+[.)]))/)
    .map((part) => part.trim())
    .filter(Boolean);
  return Math.max(1, Math.min(24, paragraphs.length));
}

export class TaskExecutionRunRecorder {
  private readonly startedMs: number;
  private thoughtStartedMs?: number;
  private thoughtFinishedMs?: number;
  private thoughtText = "";
  private thoughtTokens?: number;
  private inputTokens?: number;
  private outputTokens?: number;
  private cachedReadTokens?: number;
  private contextUsedTokens?: number;
  private contextWindowTokens?: number;
  private appliedEffort?: AgentMessageReasoningEffort | null;
  private currentPhase: AgentExecutionPhase = "idle";
  private readonly toolMap = new Map<string, { record: AgentToolCallRecord; startedMs: number }>();
  private finalized = false;

  constructor(
    private readonly hub: Pick<TaskExecutionStreamHub, "publish">,
    readonly taskId: string,
    private readonly meta: {
      providerLabel?: string;
      model?: string;
      effort?: "low" | "medium" | "high" | "xhigh" | "max";
      now?: () => number;
    } = {},
  ) {
    this.startedMs = (meta.now ?? Date.now)();
  }

  private nowMs(): number {
    return (this.meta.now ?? Date.now)();
  }

  private isoNow(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private closeActiveThoughtWindow(): void {
    if (this.thoughtStartedMs !== undefined && this.thoughtFinishedMs === undefined) {
      this.thoughtFinishedMs = this.nowMs();
    }
  }

  phase(phase: AgentExecutionPhase, detail?: string): void {
    if (this.finalized) return;
    if (phase !== "thinking") this.closeActiveThoughtWindow();
    if (this.currentPhase === phase && !detail) return;
    this.currentPhase = phase;
    this.hub.publish(this.taskId, {
      type: "phase",
      phase,
      ...(detail ? { detail: detail.slice(0, 400) } : {}),
    });
  }

  effortApplied(effort: AgentMessageReasoningEffort | null): void {
    if (this.finalized || this.appliedEffort === effort) return;
    this.appliedEffort = effort;
    this.hub.publish(this.taskId, { type: "effort_applied", effort });
  }

  thoughtDelta(delta: string): void {
    if (this.finalized || !delta) return;
    if (this.thoughtStartedMs === undefined) this.thoughtStartedMs = this.nowMs();
    if (this.currentPhase !== "thinking") {
      this.currentPhase = "thinking";
      this.hub.publish(this.taskId, { type: "phase", phase: "thinking" });
    }
    this.thoughtText += delta;
    this.hub.publish(this.taskId, {
      type: "thought_delta",
      text: delta.slice(0, 32_000),
    });
  }

  toolCall(input: {
    toolCallId: string;
    name: string;
    title?: string;
    rawKind?: string;
    kind?: AgentToolKind;
    status?: AgentToolStatus;
    locations?: AgentToolLocation[];
    rawInput?: unknown;
    rawOutput?: unknown;
  }): void {
    if (this.finalized) return;
    this.closeActiveThoughtWindow();
    const kind = input.kind ?? inferAgentToolKind(input.name, input.rawKind);
    const status = input.status ?? "in_progress";
    const startedMs = this.nowMs();
    const startedAt = new Date(startedMs).toISOString();
    const locations = input.locations?.slice(0, 24).map((loc) => ({
      path: loc.path.slice(0, 2000),
      ...(loc.line && loc.line > 0 ? { line: loc.line } : {}),
    }));
    const inputPreview = truncatePreview(input.rawInput);
    const outputPreview = truncatePreview(input.rawOutput);
    const record: AgentToolCallRecord = {
      toolCallId: input.toolCallId.slice(0, 200),
      name: input.name.slice(0, 160),
      title: (input.title?.trim() || input.name).slice(0, 400),
      kind,
      status,
      startedAt,
      ...(status === "completed" || status === "failed" || status === "denied"
        ? { finishedAt: startedAt, durationMs: 0 }
        : {}),
      ...(locations?.length ? { locations } : {}),
      ...(inputPreview ? { inputPreview } : {}),
      ...(outputPreview ? { outputPreview } : {}),
    };
    this.toolMap.set(record.toolCallId, { record, startedMs });
    const nextPhase = executionPhaseForToolKind(kind);
    if (this.currentPhase !== nextPhase) {
      this.currentPhase = nextPhase;
      this.hub.publish(this.taskId, { type: "phase", phase: nextPhase, detail: record.title });
    }
    this.hub.publish(this.taskId, { type: "tool_call", toolCall: record });
  }

  toolCallUpdate(input: {
    toolCallId: string;
    name?: string;
    title?: string;
    rawKind?: string;
    kind?: AgentToolKind;
    status: AgentToolStatus;
    locations?: AgentToolLocation[];
    rawOutput?: unknown;
  }): void {
    if (this.finalized) return;
    const id = input.toolCallId.slice(0, 200);
    const existing = this.toolMap.get(id);
    const nowMs = this.nowMs();
    const finished = input.status === "completed" || input.status === "failed" || input.status === "denied";
    const outputPreview = truncatePreview(input.rawOutput);
    const locations = input.locations?.slice(0, 24).map((loc) => ({
      path: loc.path.slice(0, 2000),
      ...(loc.line && loc.line > 0 ? { line: loc.line } : {}),
    }));
    if (!existing) {
      this.toolCall({
        toolCallId: id,
        name: input.name ?? "tool",
        title: input.title,
        rawKind: input.rawKind,
        kind: input.kind,
        status: input.status,
        locations,
        rawOutput: input.rawOutput,
      });
      return;
    }
    const durationMs = Math.max(0, Math.round(nowMs - existing.startedMs));
    const finishedAt = finished ? new Date(nowMs).toISOString() : undefined;
    const kind = input.kind ?? (input.rawKind ? inferAgentToolKind(existing.record.name, input.rawKind) : existing.record.kind);
    const title = input.title?.trim() ? input.title.trim().slice(0, 400) : existing.record.title;
    existing.record = {
      ...existing.record,
      title,
      kind,
      status: input.status,
      ...(finishedAt ? { finishedAt, durationMs } : {}),
      ...(locations?.length ? { locations } : {}),
      ...(outputPreview ? { outputPreview } : {}),
    };
    this.hub.publish(this.taskId, {
      type: "tool_call_update",
      toolCallId: id,
      status: input.status,
      title,
      kind,
      ...(finishedAt ? { finishedAt, durationMs } : {}),
      ...(locations?.length ? { locations } : {}),
      ...(outputPreview ? { outputPreview } : {}),
    });
  }

  planUpdate(entries: AgentPlanEntry[]): void {
    if (this.finalized || !entries.length) return;
    this.hub.publish(this.taskId, {
      type: "plan_update",
      entries: entries.slice(0, 50).map((entry) => ({
        content: entry.content.slice(0, 600),
        status: entry.status,
        ...(entry.priority ? { priority: entry.priority } : {}),
      })),
    });
  }

  usageUpdate(usage: {
    usedTokens: number;
    contextWindow: number;
    thoughtTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
    cachedReadTokens?: number;
  }): void {
    if (this.finalized) return;
    const usedTokens = Math.max(0, Math.trunc(usage.usedTokens));
    const contextWindow = Math.max(1, Math.trunc(usage.contextWindow));
    this.contextUsedTokens = usedTokens;
    this.contextWindowTokens = contextWindow;
    if (usage.thoughtTokens !== undefined) this.thoughtTokens = Math.max(0, Math.trunc(usage.thoughtTokens));
    if (usage.inputTokens !== undefined) this.inputTokens = Math.max(0, Math.trunc(usage.inputTokens));
    if (usage.outputTokens !== undefined) this.outputTokens = Math.max(0, Math.trunc(usage.outputTokens));
    if (usage.cachedReadTokens !== undefined) this.cachedReadTokens = Math.max(0, Math.trunc(usage.cachedReadTokens));
    this.hub.publish(this.taskId, {
      type: "usage_update",
      usedTokens,
      contextWindow,
      ...(this.thoughtTokens !== undefined ? { thoughtTokens: this.thoughtTokens } : {}),
      ...(this.inputTokens !== undefined ? { inputTokens: this.inputTokens } : {}),
      ...(this.outputTokens !== undefined ? { outputTokens: this.outputTokens } : {}),
      ...(this.cachedReadTokens !== undefined ? { cachedReadTokens: this.cachedReadTokens } : {}),
    });
  }

  textDelta(delta: string, provisionalProse = false): void {
    if (this.finalized || !delta) return;
    this.closeActiveThoughtWindow();
    if (this.currentPhase !== "drafting") {
      this.currentPhase = "drafting";
      this.hub.publish(this.taskId, { type: "phase", phase: "drafting" });
    }
    this.hub.publish(this.taskId, {
      type: "text_delta",
      text: delta.slice(0, 64_000),
      ...(provisionalProse ? { provisionalProse: true } : {}),
    });
  }

  buildSummary(overrides?: {
    thoughtTokens?: number;
    durationMs?: number;
    providerLabel?: string;
    model?: string;
    effort?: "low" | "medium" | "high" | "xhigh" | "max" | null;
  }): AgentExecutionSummary {
    this.closeActiveThoughtWindow();
    const durationMs = overrides?.durationMs ?? Math.max(0, Math.round(this.nowMs() - this.startedMs));
    const thoughtTokens = overrides?.thoughtTokens ?? this.thoughtTokens;
    const providerLabel = overrides?.providerLabel ?? this.meta.providerLabel;
    const model = overrides?.model ?? this.meta.model;
    const effort = overrides?.effort !== undefined
      ? overrides.effort
      : this.appliedEffort !== undefined
        ? this.appliedEffort
        : this.meta.effort;
    const thoughtDurationMs = this.thoughtStartedMs !== undefined
      ? Math.max(0, Math.round((this.thoughtFinishedMs ?? this.nowMs()) - this.thoughtStartedMs))
      : (thoughtTokens && thoughtTokens > 0 ? Math.min(durationMs, Math.max(200, Math.round(durationMs * 0.35))) : undefined);
    const nodeCount = countThoughtNodes(this.thoughtText) || (thoughtTokens && thoughtTokens > 0 ? 1 : 0);
    const thoughtPreview = this.thoughtText.trim() ? this.thoughtText.trim().slice(0, 4000) : undefined;
    const thoughtSummary = (thoughtDurationMs !== undefined || (thoughtTokens !== undefined && thoughtTokens > 0))
      ? [
          `已深度思考 ${((thoughtDurationMs ?? 0) / 1000).toFixed(1)}s`,
          ...(nodeCount > 0 ? [`${nodeCount} 个推理节点`] : []),
          ...(thoughtTokens !== undefined && thoughtTokens > 0 ? [`${thoughtTokens} tok`] : []),
        ].join(" · ")
      : undefined;
    const toolCalls = [...this.toolMap.values()].map((item) => ({ ...item.record }));
    return AgentExecutionSummarySchema.parse({
      ...(providerLabel ? { providerLabel: providerLabel.slice(0, 200) } : {}),
      ...(model ? { model: model.slice(0, 200) } : {}),
      ...(effort ? { effort } : {}),
      durationMs,
      ...(thoughtDurationMs !== undefined ? { thoughtDurationMs } : {}),
      ...(thoughtSummary ? { thoughtSummary: thoughtSummary.slice(0, 500) } : {}),
      ...(thoughtPreview ? { thoughtPreview } : {}),
      ...(thoughtTokens !== undefined ? { thoughtTokens } : {}),
      ...(nodeCount > 0 ? { thoughtNodeCount: nodeCount } : {}),
      toolCount: toolCalls.length,
      toolCalls: toolCalls.slice(0, 100),
      ...(this.contextUsedTokens !== undefined ? { contextUsedTokens: this.contextUsedTokens } : {}),
      ...(this.contextWindowTokens !== undefined ? { contextWindowTokens: this.contextWindowTokens } : {}),
    });
  }

  complete(
    stopReason = "end_turn",
    overrides?: {
      thoughtTokens?: number;
      durationMs?: number;
      providerLabel?: string;
      model?: string;
      effort?: "low" | "medium" | "high" | "xhigh" | "max" | null;
    },
  ): AgentExecutionSummary {
    const summary = this.buildSummary(overrides);
    if (!this.finalized) {
      this.finalized = true;
      this.currentPhase = "completed";
      this.hub.publish(this.taskId, { type: "phase", phase: "completed" });
      this.hub.publish(
        this.taskId,
        {
          type: "completed",
          ...(stopReason ? { stopReason: stopReason.slice(0, 120) } : {}),
          summary,
        },
        true,
      );
    }
    return summary;
  }

  fail(code: string, message: string, options: { cancelled?: boolean; retryable?: boolean } = {}): AgentExecutionSummary {
    const summary = this.buildSummary();
    if (!this.finalized) {
      this.finalized = true;
      const terminalPhase: AgentExecutionPhase = options.cancelled ? "cancelled" : "failed";
      this.currentPhase = terminalPhase;
      this.hub.publish(this.taskId, { type: "phase", phase: terminalPhase });
      this.hub.publish(
        this.taskId,
        {
          type: "error",
          code: (code || "execution_failed").slice(0, 160),
          message: (message || code || "Execution stopped").slice(0, 1000),
          ...(options.retryable !== undefined ? { retryable: options.retryable } : {}),
        },
        true,
      );
    }
    return summary;
  }

  get isoTimestamp(): string {
    return this.isoNow();
  }
}

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
export type RawExecutionEventInput = DistributiveOmit<AgentExecutionEvent, "seq" | "timestamp" | "taskId">;

/**
 * Bounded per-owner execution event hub with cursor replay (`?after=<seq>`)
 * and SSE streaming (`event: execution\nid: <seq>\ndata: <json>\n\n`).
 */
export class TaskExecutionStreamHub {
  private readonly channels = new Map<string, TaskStreamChannel>();
  private readonly openResponses = new Map<string, Set<http.ServerResponse>>();
  private closed = false;

  constructor(private readonly options: { now?: () => Date; journal?: TaskExecutionJournal } = {}) {}

  private durable<T>(operation: () => T): T | undefined {
    try { return operation(); }
    catch {
      // Observe fail-closed; an unavailable auxiliary journal must not abort
      // the model or advertise a replay position that was never committed.
      this.close();
      return undefined;
    }
  }

  /** Called only after the kernel accepts and persists a new run. */
  prepareTurn(taskId: string, revision = 0): void {
    if (this.closed) return;
    const channel = this.ensureChannel(taskId);
    if (revision && channel.turn && revision <= channel.turn.revision) return;
    channel.events.length = 0;
    channel.firstSeq = channel.seq + 1;
    this.durable(() => this.options.journal?.start(taskId, channel.firstSeq));
    channel.settled = false;
    channel.generation = Symbol();
    channel.updatedAt = (this.options.now?.() ?? new Date()).getTime();
    channel.turn = { revision, started: channel.updatedAt };
  }

  /** Only a committed task state can end a managed turn. A late provider
   * return, a stale save or an unrelated metadata change cannot settle it. */
  finishTurn(task: Pick<AgentTask, "id" | "status" | "revision" | "error">): void {
    const channel = this.channels.get(task.id);
    const turn = channel?.turn;
    if (this.closed || !channel || !turn || channel.settled || task.status === "running"
      || task.revision <= turn.revision) return;
    const cancelled = task.status === "revoked" || task.status === "paused";
    if (cancelled || ["failed", "budget_exhausted", "interrupted"].includes(task.status)) {
      this.publish(task.id, { type: "phase", phase: cancelled ? "cancelled" : "failed" });
      this.publish(task.id, { type: "error", code: cancelled ? "task_cancelled" : (task.error || task.status).slice(0, 160),
        message: cancelled ? "任务已停止。" : "任务未能完成，请查看任务记录。" }, true);
      return;
    }
    const durationMs = Math.max(0, (this.options.now?.() ?? new Date()).getTime() - turn.started);
    this.publish(task.id, { type: "phase", phase: "completed" });
    this.publish(task.id, { type: "completed", stopReason: turn.stopReason ?? "end_turn",
      summary: { toolCount: 0, toolCalls: [], ...turn.summary, durationMs } }, true);
  }

  beginTurn(
    taskId: string,
    meta: {
      providerLabel?: string;
      model?: string;
      effort?: "low" | "medium" | "high" | "xhigh" | "max";
    } = {},
  ): TaskExecutionRunRecorder {
    const channel = this.ensureChannel(taskId);
    const turn = channel.turn;
    if (!turn) {
      // Standalone adapters outside the kernel still own one complete run.
      channel.events.length = 0;
      channel.firstSeq = channel.seq + 1;
      this.durable(() => this.options.journal?.start(taskId, channel.firstSeq));
      channel.settled = false;
      channel.generation = Symbol();
    }
    channel.updatedAt = (this.options.now?.() ?? new Date()).getTime();
    const generation = channel.generation;
    const sink: Pick<TaskExecutionStreamHub, "publish"> = {
      publish: (_, payload, terminal) => {
        if (this.closed || channel.settled || this.channels.get(taskId)?.generation !== generation) return;
        if (turn) {
          if (payload.type === "phase" && ["completed", "failed", "cancelled"].includes(payload.phase)) return;
          if (payload.type === "completed" || payload.type === "error") {
            if (payload.type === "completed") {
              turn.summary = payload.summary;
              turn.stopReason = payload.stopReason;
            }
            return this.publish(taskId, { type: "model_finished", ok: payload.type === "completed" });
          }
        }
        return this.publish(taskId, payload, terminal);
      },
    };
    return new TaskExecutionRunRecorder(sink, taskId, {
      ...meta,
      now: () => (this.options.now?.() ?? new Date()).getTime(),
    });
  }

  private ensureChannel(taskId: string): TaskStreamChannel {
    let channel = this.channels.get(taskId);
    if (!channel) {
      if (this.channels.size >= MAX_TASKS_PER_OWNER) {
        const oldest = [...this.channels.entries()]
          .filter(([, ch]) => ch.listeners.size === 0 && (!ch.turn || ch.settled))
          .sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0];
        if (oldest) this.channels.delete(oldest[0]);
      }
      const restored = this.durable(() => this.options.journal?.restore(taskId));
      channel = {
        taskId,
        seq: restored?.seq ?? 0,
        reservedThrough: restored?.seq ?? 0,
        settled: restored?.settled ?? false,
        generation: Symbol(),
        firstSeq: restored?.firstSeq ?? 1,
        updatedAt: (this.options.now?.() ?? new Date()).getTime(),
        events: restored?.events ?? [],
        listeners: new Set(),
      };
      this.channels.set(taskId, channel);
    }
    return channel;
  }

  publish(taskId: string, payload: RawExecutionEventInput, terminal = false): AgentExecutionEvent | undefined {
    if (this.closed) return undefined;
    const channel = this.ensureChannel(taskId);
    const now = this.options.now?.() ?? new Date();
    let event = AgentExecutionEventSchema.parse({
      ...payload,
      seq: channel.seq + 1,
      timestamp: now.toISOString(),
      taskId,
    });
    const journal = this.options.journal;
    if (journal && !this.durable(() => {
      if (channel.seq >= channel.reservedThrough) channel.reservedThrough = journal.reserve(taskId, channel.seq, channel.firstSeq);
      event = journal.record(event);
      return true;
    })) return undefined;
    channel.seq = event.seq;
    channel.updatedAt = now.getTime();
    channel.events.push(event);
    if (channel.events.length > MAX_EVENTS_PER_TASK) {
      channel.events.splice(0, channel.events.length - MAX_EVENTS_PER_TASK);
    }
    if (terminal) channel.settled = true;
    for (const listener of [...channel.listeners]) {
      try {
        listener(event);
      } catch {
        // An unresponsive SSE listener must never abort the underlying model turn.
      }
    }
    return event;
  }

  replay(taskId: string, afterSeq = 0): { events: AgentExecutionEvent[]; settled: boolean; latestSeq: number } {
    const channel = this.channels.get(taskId) ?? (this.options.journal && !this.closed ? this.ensureChannel(taskId) : undefined);
    if (!channel) return { events: [], settled: false, latestSeq: 0 };
    return {
      events: channel.events.filter((ev) => ev.seq > afterSeq),
      settled: channel.settled,
      latestSeq: channel.seq,
    };
  }

  /** In-memory, current managed turn only. The AG-UI observer cannot read
   * provider thoughts, unclassified text, raw tools or the SQLite journal here. */
  publicReply(taskId: string) {
    const channel = this.channels.get(taskId);
    if (this.closed || !channel?.turn) return undefined;
    const { turn, firstSeq, seq, events } = channel;
    return {
      revision: turn.revision,
      firstSeq,
      oldestSeq: events[0]?.seq ?? firstSeq,
      latestSeq: seq,
      events: events.flatMap<{ seq: number; text: string } | { seq: number; finished: true }>(event => {
        if (event.type === "text_delta" && event.provisionalProse === true) return [{ seq: event.seq, text: event.text }];
        if (event.type === "model_finished") return [{ seq: event.seq, finished: true }];
        return [];
      }),
    };
  }

  subscribe(taskId: string, listener: (event: AgentExecutionEvent) => void): () => void {
    const channel = this.ensureChannel(taskId);
    channel.listeners.add(listener);
    return () => {
      channel.listeners.delete(listener);
    };
  }

  /**
   * Streams execution events as Server-Sent Events for an authenticated owner's task.
   * Replays buffered events with `seq > afterSeq` and cleanly closes once a terminal
   * turn event (`completed` or `error`) is delivered or the task is already settled.
   */
  attachSse(params: {
    taskId: string;
    taskRunning: boolean;
    afterSeq: number;
    session: string;
    res: http.ServerResponse;
    isValidLease: () => Promise<boolean>;
    ownerStreams?: Set<http.ServerResponse>;
  }): void {
    const { taskId, taskRunning, afterSeq, session, res, isValidLease, ownerStreams } = params;
    if (res.destroyed || res.writableEnded) return;
    const channel = this.channels.get(taskId) ?? (this.options.journal ? this.ensureChannel(taskId) : undefined);
    if (this.closed) { res.writeHead(503).end(); return; }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 1500\n\n");

    const oldest = channel?.events[0]?.seq ?? channel?.firstSeq ?? 1;
    const reset = afterSeq > (channel?.seq ?? 0) || (afterSeq > 0 && afterSeq + 1 < oldest)
      || (!afterSeq && oldest > (channel?.firstSeq ?? 1));
    if (reset) res.write("event: history_reset\ndata: " + JSON.stringify({ cursor: channel?.seq ?? 0 }) + "\n\n");
    const snapshot = this.replay(taskId, reset ? 0 : afterSeq);
    for (const ev of snapshot.events) {
      if (res.writableLength > MAX_SSE_PENDING_BYTES) { res.destroy(); return; }
      if (!res.destroyed && !res.writableEnded) {
        res.write(encodeExecutionSseEvent(ev));
      }
    }

    if (res.destroyed || res.writableEnded) return;
    if (!taskRunning || snapshot.settled) {
      res.end();
      return;
    }

    let sessionSet = this.openResponses.get(session);
    if (!sessionSet) {
      sessionSet = new Set();
      this.openResponses.set(session, sessionSet);
    }
    sessionSet.add(res);
    ownerStreams?.add(res);

    let cleaned = false;
    let unsubscribe = () => {};
    const heartbeat = setInterval(() => {
      void isValidLease()
        .then((valid) => {
          if (!valid) {
            cleanup(true);
            return;
          }
          if (!res.destroyed && !res.writableEnded) {
            res.write(": keepalive\n\n");
          }
        })
        .catch(() => cleanup(true));
    }, 15_000);
    heartbeat.unref();

    const cleanup = (endResponse: boolean) => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      res.off("finish", disconnect);
      res.off("close", disconnect);
      unsubscribe();
      sessionSet?.delete(res);
      if (sessionSet && sessionSet.size === 0) this.openResponses.delete(session);
      ownerStreams?.delete(res);
      if (endResponse && !res.destroyed && !res.writableEnded) {
        res.end();
      }
    };

    let lastSentSeq = snapshot.events.at(-1)?.seq ?? (reset ? 0 : afterSeq);
    unsubscribe = this.subscribe(taskId, (ev) => {
      if (ev.seq <= lastSentSeq) return;
      lastSentSeq = ev.seq;
      if (res.writableLength > MAX_SSE_PENDING_BYTES) {
        cleanup(false);
        res.destroy();
        return;
      }
      if (!res.destroyed && !res.writableEnded) {
        res.write(encodeExecutionSseEvent(ev));
      }
      if (ev.type === "completed" || ev.type === "error") {
        cleanup(true);
      }
    });

    const disconnect = () => cleanup(false);
    res.once("finish", disconnect);
    res.once("close", disconnect);
  }

  invalidateSession(session: string): void {
    const responses = this.openResponses.get(session);
    if (!responses) return;
    this.openResponses.delete(session);
    for (const res of responses) {
      if (!res.destroyed && !res.writableEnded) res.end();
    }
  }

  close(): void {
    this.closed = true;
    for (const responses of this.openResponses.values()) {
      for (const res of responses) {
        if (!res.destroyed && !res.writableEnded) res.end();
      }
    }
    this.openResponses.clear();
    for (const channel of this.channels.values()) {
      channel.listeners.clear();
    }
    this.channels.clear();
    try { this.options.journal?.close(); } catch { /* The task journal is independent. */ }
  }
}
