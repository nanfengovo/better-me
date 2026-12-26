import {MarkdownReplyPreview} from "./markdown-reply-preview.js";
import {AdaptiveReplyPreview} from "./adaptive-reply-preview.js";
import {compileProgramUiJsxDraft} from "../kernel/program-jsx-author.js";
import {compileProgramUiRegionPrefix} from "../kernel/program-region-author.js";
import { publicExecutionSummary } from "./public-execution-summary.js";
import type http from "node:http";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  AgentExecutionEventSchema,
  ProgressiveReplyScanner,
  type ClosedProgramCandidateObserver,
  type ProgramUiBlock,
  type ProgramUiPreviewIdentity,
  ProgramUiPreviewIdentitySchema,
  exactProgramUiPreview,
  programUiModelCandidateDigest,
  isProgramUiRegionAppend,
  type ProgramUiRegionManifest,
  AgentExecutionSummarySchema,
  executionPhaseForToolKind,
  inferAgentToolKind,
  type AgentTask,
  type AgentExecutionEvent,
  type AgentExecutionPhase,
  type AgentExecutionSummary,
  type AgentFragmentTiming,
  type AgentPlanEntry,
  type AgentMessageReasoningEffort,
  type AgentToolCallRecord,
  type AgentToolKind,
  type AgentToolLocation,
  type AgentToolStatus,
} from "@better-me/agent-contracts";
import type { TaskExecutionJournal } from "./execution-journal.js";
import { BmuiAuthorAttempt, type BmuiAuthorMode, type BmuiAuthorRevocation } from "./bmui-author-attempt.js";
import { BMUI_GRAMMAR_VERSION, BMUI_CATALOG_VERSION, type BmuiStaticPreviewFields, type OfflineHtmlPreviewReadKey } from "@better-me/agent-contracts";
import { OfflineHtmlAuthorAttempt, isOfflineHtmlAuthorMode, type OfflineHtmlAuthorMode } from "./offline-html-author-attempt.js";
import {isExplicitSourceFreeReply} from "../kernel/presentation-coverage.js";

const MAX_TASKS_PER_OWNER = 64;
const MAX_EVENTS_PER_TASK = 256;
const MAX_SSE_PENDING_BYTES = 1024 * 1024;

type PreviewLease={session:string;valid:()=>Promise<boolean>};
type PreviewKey=Omit<ProgramUiPreviewIdentity,"codeHash">&{codeHash?:string};
type PreviewEntry={identity:ProgramUiPreviewIdentity;block:ProgramUiBlock;cancel:()=>void;expiresAt:number};
type TaskStreamChannel = {
  taskId: string;
  seq: number;
  reservedThrough: number;
  settled: boolean;
  generation: symbol;
  activeAttempt?: symbol;
  previewSession?: string;
  preview?: PreviewEntry;
  author?: BmuiAuthorAttempt;
  offlineHtmlAuthor?: OfflineHtmlAuthorAttempt;
  turn?: { revision: number; started: number; summary?: AgentExecutionSummary; stopReason?: string; offlineHtmlScope?:{ownerId:string;turn:number;scopeKey:string} };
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

export class TaskExecutionRunRecorder {
  private readonly startedMs: number;
  private readonly startedFragmentMs: number;
  private firstObservedFragmentMs?: number;
  private firstObservedTextMs?: number;
  private firstObservedProvisionalProseMs?: number;
  private firstObservedReplyWireMs?: number;
  private firstObservedThoughtMs?: number;

  /** Only metadata; no content or provider IDs. Do not overwrite an earlier
   * observation with a later fragment or infer arrival from usage counters. */
  private observeFragment(kind: "text" | "replyWire" | "thought"): void {
    const value = this.elapsedFragmentMs();
    this.firstObservedFragmentMs ??= value;
    if (kind === "text") this.firstObservedTextMs ??= value;
    else if (kind === "replyWire") this.firstObservedReplyWireMs ??= value;
    else this.firstObservedThoughtMs ??= value;
  }

  private fragmentTiming(): AgentFragmentTiming {
    const elapsed = this.elapsedFragmentMs();
    return {
      recorderStartedAt: new Date(this.startedMs).toISOString(),
      recorderElapsedMs: elapsed,
      ...(this.firstObservedFragmentMs !== undefined ? { firstObservedFragmentMs: this.firstObservedFragmentMs } : {}),
      ...(this.firstObservedTextMs !== undefined ? { firstObservedTextMs: this.firstObservedTextMs } : {}),
      ...(this.firstObservedProvisionalProseMs !== undefined ? { firstObservedProvisionalProseMs: this.firstObservedProvisionalProseMs } : {}),
      ...(this.firstObservedReplyWireMs !== undefined ? { firstObservedReplyWireMs: this.firstObservedReplyWireMs } : {}),
      ...(this.firstObservedThoughtMs !== undefined ? { firstObservedThoughtMs: this.firstObservedThoughtMs } : {}),
    };
  }
  private thoughtStartedMs?: number;
  private thoughtFinishedMs?: number;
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
  private readonly previewAttemptId: string;
  private previewScanner?:ProgressiveReplyScanner;
  private markdownPreview?:MarkdownReplyPreview;
  private adaptivePreview?: AdaptiveReplyPreview;
  private readonly adaptiveChecks: Promise<void>[] = [];
  private adaptiveClosed = false;
  private readonly previewStatuses = new Map<number,string>();

  /** Called only for a privacy-approved free-chat projection. Do not publish
   * raw model JSON; only independently valid pure-local blocks leave Host. */
  /** The adapter observed a frame outside the preview boundary. There is no
   * body argument here, so private bytes never enter the replay buffer. */
  observeReplyTiming(): void {
    if (!this.finalized) this.observeFragment("replyWire");
  }

  /** Separate from both raw Markdown and JSON prose observers. Private
   * sources may declare their layout, but never send block content. */
  observeAdaptiveReplyWire(delta:string, allowData:boolean):void {
    if (this.finalized || this.adaptiveClosed || this.meta.previewSignal?.aborted || !delta || !this.meta.adaptiveUserId) return;
    this.observeFragment("replyWire");
    const lease = this.meta.previewLease;
    const preview = this.adaptivePreview ??= new AdaptiveReplyPreview(allowData && !!lease?.session);
    for (const update of preview.push(delta)) {
      const payload = {type:"reply_block_progress" as const, attemptId:this.previewAttemptId,
        adaptiveUserId:this.meta.adaptiveUserId, ...update};
      if (!update.adaptive) this.hub.publish(this.taskId, payload);
      else if (allowData && lease) this.adaptiveChecks.push((async()=>{
        const valid=await lease.valid();
        if (this.finalized || this.adaptiveClosed || this.meta.previewSignal?.aborted) return;
        if (valid) this.hub.publish(this.taskId, payload);
        else this.fail("adaptive_preview_withheld","临时预览已撤回，等待最终回复校验。");
      })().catch(()=>{ /* An optional preview never overrides a failed authority check. */ }));
    }
  }
  async reconcileAdaptiveReplyWire(finalWire:string):Promise<boolean> {
    if (!this.adaptivePreview) return true;
    const matches = this.adaptivePreview.reconcile(finalWire);
    // Preview is opportunistic. A slow lease lookup cannot delay the final
    // response indefinitely. The dispatcher still checks authority on return.
    if (matches && this.adaptiveChecks.length && !this.meta.previewSignal?.aborted) {
      await Promise.race([Promise.all(this.adaptiveChecks), delay(60)]);
    }
    this.adaptiveClosed=true;
    return matches && !this.meta.previewSignal?.aborted;
  }

  observeReplyWire(delta: string): void {
    if (this.finalized || !delta) return;
    this.observeFragment("replyWire");
    const scanner=this.previewScanner??=new ProgressiveReplyScanner(this.taskId,this.meta.onClosedProgram,this.meta.programAuthorFormat,this.meta.programAuthorFormat==="region-v1"?compileProgramUiRegionPrefix:this.meta.programAuthorFormat==="jsx-v1"?compileProgramUiJsxDraft:undefined);
    for (const block of scanner.push(delta)) {
      const prior=this.previewStatuses.get(block.blockIndex);
      if (prior && (prior === block.status || prior !== "declared")) continue;
      this.previewStatuses.set(block.blockIndex,block.status);
      this.hub.publish(this.taskId,{type:"reply_block_progress",attemptId:this.previewAttemptId,...block});
    }
  }

  /** Source-free Markdown route only, called by the Host after its existing
   * provisional scope gate. UI code remains in the private transport buffer. */
  observeMarkdownReplyWire(delta:string,legacyProse:boolean,proseOnly=false):void{
    if(this.finalized||!delta)return;
    this.observeFragment("replyWire");
    // In a text-only turn a JSON envelope still needs the same complete-line
    // filter. Neither its blocks nor a Markdown fence may enter the replay.
    const preview=this.markdownPreview??=new MarkdownReplyPreview({legacyProse,prose:text=>this.textDelta(text,true),legacy:part=>{
      if(!proseOnly)this.observeReplyWire(part);
    },block:value=>{
      if(proseOnly)return;
      this.hub.publish(this.taskId,{type:"reply_block_progress",attemptId:this.previewAttemptId,...value});
    }});
    preview.push(delta);
  }
  reconcileMarkdownReplyWire(finalWire:string):boolean{return this.markdownPreview?.reconcile(finalWire)??true;}

  /** Only a dedicated, explicitly opted-in presentation adapter calls these.
   * The normal free-chat JSON/prose/ACP/tool observers never feed this path. */
  observeAuthorPresentation(delta:string):Promise<boolean>{
    if(this.finalized)return Promise.resolve(false);
    return this.meta.author?.observe(delta)??Promise.resolve(false);
  }
  finishAuthorPresentation(finalWire:string):Promise<boolean>{
    if(this.finalized)return Promise.resolve(false);
    return this.meta.author?.finish(finalWire)??Promise.resolve(false);
  }
  /** Dedicated complete draft callback only; ordinary prose/reply-wire/tool
   * callbacks cannot enter the HTML author channel. No source is published. */
  admitOfflineHtmlDraft(wire:string):Promise<boolean>{
    if(this.finalized)return Promise.resolve(false);
    return this.meta.offlineHtmlAuthor?.admit(wire)??Promise.resolve(false);
  }

  constructor(
    private readonly hub: Pick<TaskExecutionStreamHub, "publish">,
    readonly taskId: string,
    private readonly meta: {
      providerLabel?: string;
      model?: string;
      effort?: "low" | "medium" | "high" | "xhigh" | "max";
      now?: () => number;
      monotonicNow?: () => number;
      previewAttemptId?: string;
      adaptiveUserId?: string;
      previewLease?: PreviewLease;
      previewSignal?: AbortSignal;
      author?: BmuiAuthorAttempt;
      offlineHtmlAuthor?: OfflineHtmlAuthorAttempt;
      onClosedProgram?: ClosedProgramCandidateObserver;
      programAuthorFormat?: import("@better-me/agent-contracts").ProgramUiAuthorFormat;
    } = {},
  ) {
    this.previewAttemptId = meta.previewAttemptId ?? randomUUID();
    this.startedMs = (meta.now ?? Date.now)();
    this.startedFragmentMs = this.monotonicNow();
  }

  private monotonicNow(): number {
    return (this.meta.monotonicNow ?? this.meta.now ?? (() => performance.now()))();
  }

  private elapsedFragmentMs(): number {
    return Math.max(0, Math.round(this.monotonicNow() - this.startedFragmentMs));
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
    this.observeFragment("thought");
    if (this.thoughtStartedMs === undefined) this.thoughtStartedMs = this.nowMs();
    if (this.currentPhase !== "thinking") {
      this.currentPhase = "thinking";
      this.hub.publish(this.taskId, { type: "phase", phase: "thinking" });
    }
    // Private provider reasoning is never emitted, retained, or rendered.
    // Timing and provider counters remain independent observable receipts.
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
    this.observeFragment("text");
    if (provisionalProse) this.firstObservedProvisionalProseMs ??= this.elapsedFragmentMs();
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
      : undefined;
    const thoughtSummary = (thoughtDurationMs !== undefined || (thoughtTokens !== undefined && thoughtTokens > 0))
      ? [
          thoughtDurationMs !== undefined ? `已观察推理 ${(thoughtDurationMs / 1000).toFixed(1)}s` : "推理用量已记录，耗时未观测",
          ...(thoughtTokens !== undefined && thoughtTokens > 0 ? [`${thoughtTokens} tok`] : []),
        ].join(" · ")
      : undefined;
    const toolCalls = [...this.toolMap.values()].map((item) => ({ ...item.record }));
    return AgentExecutionSummarySchema.parse({
      ...(providerLabel ? { providerLabel: providerLabel.slice(0, 200) } : {}),
      ...(model ? { model: model.slice(0, 200) } : {}),
      ...(effort ? { effort } : {}),
      durationMs,
      fragmentTiming: this.fragmentTiming(),
      ...(thoughtDurationMs !== undefined ? { thoughtDurationMs } : {}),
      ...(thoughtSummary ? { thoughtSummary: thoughtSummary.slice(0, 500) } : {}),
      ...(thoughtTokens !== undefined ? { thoughtTokens } : {}),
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
          fragmentTiming: summary.fragmentTiming,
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

  constructor(private readonly options: {
    now?:()=>Date;journal?:TaskExecutionJournal;
    /** Host process configuration only. Missing or mismatched owner disables. */
    offlineHtmlAuthorDevOwner?:string;
  } = {}) {}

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
  prepareTurn(taskId: string, revision = 0, originalTask?:AgentTask): void {
    if (this.closed) return;
    const channel = this.ensureChannel(taskId);
    if (revision && channel.turn && revision <= channel.turn.revision) return;
    this.clearPreview(channel);
    this.clearAuthor(channel,"superseded");
    this.clearOfflineHtml(channel);
    channel.events.length = 0;
    channel.firstSeq = channel.seq + 1;
    this.durable(() => this.options.journal?.start(taskId, channel.firstSeq));
    channel.settled = false;
    channel.generation = Symbol();
    channel.updatedAt = (this.options.now?.() ?? new Date()).getTime();
    // A run-start revision advances during billing/usage persistence. Bind
    // immutable original conversation turn independently; later source-free
    // adapter snapshots and HTTP reads still require exact current revision.
    const offlineHtmlScope=originalTask?.kind==="free_chat"&&originalTask.status==="running"&&
      originalTask.id===taskId&&originalTask.revision===revision&&originalTask.rootScopeKey&&
      this.options.offlineHtmlAuthorDevOwner===originalTask.ownerId&&isExplicitSourceFreeReply(originalTask)
      ?{ownerId:originalTask.ownerId,turn:originalTask.turn,scopeKey:originalTask.rootScopeKey}:undefined;
    channel.turn = { revision, started: channel.updatedAt, offlineHtmlScope };
  }

  /** Only a committed task state can end a managed turn. A late provider
   * return, a stale save or an unrelated metadata change cannot settle it. */
  finishTurn(task: Pick<AgentTask, "id" | "status" | "revision" | "error">): void {
    const channel = this.channels.get(task.id);
    const turn = channel?.turn;
    if (this.closed || !channel || !turn || channel.settled || task.status === "running"
      || task.revision <= turn.revision) return;
    this.clearAuthor(channel,"task_finished");
    this.clearOfflineHtml(channel);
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
      onClosedProgram?: ClosedProgramCandidateObserver;
      programAuthorFormat?: import("@better-me/agent-contracts").ProgramUiAuthorFormat;
      previewLease?: PreviewLease;
      adaptiveUserId?: string;
      previewSignal?: AbortSignal;
      /** Set only by a privacy-approved dedicated author adapter. No provider
       * currently opts in; mode is never inferred from reply text. */
      authorPresentation?: BmuiAuthorMode;
      /** Opt-in dedicated, branded internal author adapter only; no ordinary
       * provider enables this via its output/model settings. */
      offlineHtmlAuthor?: OfflineHtmlAuthorMode;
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
    const activeAttempt = Symbol();
    this.clearPreview(channel);
    this.clearAuthor(channel,"superseded");
    this.clearOfflineHtml(channel);
    channel.activeAttempt=activeAttempt;
    const previewAttemptId=randomUUID();
    const lease=turn?meta.previewLease:undefined;
    channel.previewSession=lease?.session;
    let candidateKey:string|undefined;
    let conflicted=false;
    const regionMode=meta.programAuthorFormat==="region-v1";
    let issuedRegions:ProgramUiRegionManifest|undefined;
    let readyRegions:ProgramUiRegionManifest|undefined;
    const isCurrent=()=>!this.closed&&!channel.settled&&this.channels.get(taskId)?.generation===generation&&channel.activeAttempt===activeAttempt;
    const mode=meta.authorPresentation;
    if(turn&&turn.revision>0&&lease?.session&&mode?.source==="model-presentation"&&mode.sourceFree===true&&mode.grammarVersion===BMUI_GRAMMAR_VERSION&&mode.catalogVersion===BMUI_CATALOG_VERSION){
      const author:BmuiAuthorAttempt=new BmuiAuthorAttempt(lease.session,{turnRevision:turn.revision,attemptId:previewAttemptId,
        responseId:previewAttemptId,surfaceId:randomUUID(),grammarVersion:mode.grammarVersion,catalogVersion:mode.catalogVersion},
        ()=>isCurrent()&&channel.author===author,()=>lease.valid(),
        update=>{
          if(!isCurrent()||channel.author!==author)return;
          this.scrubAuthorProjections(channel,update.unitId);
          this.publishInternal(taskId,{type:"bmui_static_preview",...update},false);
        },reason=>{if(channel.author===author)this.clearAuthor(channel,reason);});
      channel.author=author;
    }
    const offlineMode=meta.offlineHtmlAuthor;
    if(turn?.offlineHtmlScope&&lease?.session&&isOfflineHtmlAuthorMode(offlineMode)&&
      this.options.offlineHtmlAuthorDevOwner===offlineMode.task.ownerId&&offlineMode.task.id===taskId&&
      offlineMode.task.revision>=turn.revision&&offlineMode.task.status==="running"&&
      offlineMode.task.ownerId===turn.offlineHtmlScope.ownerId&&offlineMode.task.turn===turn.offlineHtmlScope.turn&&
      offlineMode.task.rootScopeKey===turn.offlineHtmlScope.scopeKey&&
      [...this.channels.values()].filter(ch=>ch.offlineHtmlAuthor).length<8){
      const offline:OfflineHtmlAuthorAttempt=new OfflineHtmlAuthorAttempt(lease.session,structuredClone(offlineMode.task),previewAttemptId,
        ()=>isCurrent()&&channel.offlineHtmlAuthor===offline,()=>lease.valid(),()=> (this.options.now?.()??new Date()).getTime(),
        identity=>{
          if(isCurrent()&&channel.offlineHtmlAuthor===offline)this.publishInternal(taskId,{type:"offline_html_preview",status:"ready",identity},false);
        },()=>{
          // Scrub ready identity before emitting revocation so replay cannot
          // resurrect old content; the cursor remains observable.
          channel.events=channel.events.map(event=>event.type==="offline_html_preview"&&event.identity?this.offlineHtmlMetadata(event):event);
          if(!this.closed)this.publishInternal(taskId,{type:"offline_html_preview",status:"revoked"},false);
        });
      channel.offlineHtmlAuthor=offline;
    }
    const sink: Pick<TaskExecutionStreamHub, "publish"> = {
      publish: (_, payload, terminal) => {
        if (!isCurrent()) return;
        if (payload.type==="reply_block_progress" && payload.adaptiveType) {
          if (!turn || !lease?.session || channel.previewSession!==lease.session ||
              payload.adaptiveUserId!==meta.adaptiveUserId || payload.attemptId!==previewAttemptId) return;
          return this.publishInternal(taskId,payload,false);
        }
        if (turn) {
          if (payload.type === "phase" && ["completed", "failed", "cancelled"].includes(payload.phase)) return;
          if (payload.type === "completed" || payload.type === "error") {
            this.clearAuthor(channel,payload.type==="error"?"provider_error":"model_finished");
            this.clearOfflineHtml(channel);
            if(payload.type==="error")this.clearPreview(channel);
            if (payload.type === "completed") {
              turn.summary = publicExecutionSummary(payload.summary);
              turn.stopReason = payload.stopReason;
            }
            const fragmentTiming = payload.type === "completed" ? payload.summary.fragmentTiming : payload.fragmentTiming;
            return this.publish(taskId, { type: "model_finished", ok: payload.type === "completed",
              ...(fragmentTiming ? { fragmentTiming } : {}) });
          }
        }
        return this.publish(taskId, payload, terminal);
      },
    };
    return new TaskExecutionRunRecorder(sink, taskId, {
      ...meta,
      previewAttemptId,
      author:channel.author,
      offlineHtmlAuthor:channel.offlineHtmlAuthor,
      onClosedProgram: meta.onClosedProgram ? (index,draft)=>{
        if(!isCurrent())return;
        const digest=programUiModelCandidateDigest(taskId,draft);
        const key=index+":"+digest;
        let fresh:boolean;
        if(regionMode){
          const manifest=draft.regionManifest;
          if(index!==0||!manifest||manifest.regions.length!==(issuedRegions?.regions.length??0)+1||
            issuedRegions&&!isProgramUiRegionAppend(issuedRegions,manifest))return;
          issuedRegions=structuredClone(manifest);fresh=true;
        }else{
          if(candidateKey!==undefined&&candidateKey!==key){
            conflicted=true;this.clearPreview(channel);
          }
          fresh=candidateKey===undefined&&!conflicted;
          candidateKey??=key;
        }
        meta.onClosedProgram!(index,draft,fresh&&lease?(block,signal)=>{
          void (async()=>{
            if(signal.aborted||!isCurrent()||conflicted||channel.previewSession!==lease.session||!await lease.valid())return;
            if(signal.aborted||!isCurrent()||conflicted||channel.previewSession!==lease.session)return;
            const identity=ProgramUiPreviewIdentitySchema.parse({taskId,turn:block.artifact.revision,attemptId:previewAttemptId,
              blockIndex:index,candidateDigest:digest,codeHash:block.artifact.codeHash});
            const verified=exactProgramUiPreview(identity,block);
            const manifest=verified.artifact.regionManifest;
            // An independently verified append can supersede exactly one
            // volatile preview. Keep the old entry until this point; a later
            // callback from an older/failed prefix cannot regress readiness.
            if(regionMode&&(!manifest||!draft.regionManifest||JSON.stringify(manifest)!==JSON.stringify(draft.regionManifest)||
              readyRegions&&!isProgramUiRegionAppend(readyRegions,manifest)))return;
            const ttl=regionMode?120_000:30_000;
            const expiresAt=Date.now()+ttl;
            const clear=()=>{if(channel.preview===entry){
              if(regionMode){entry.cancel();channel.preview=undefined;}
              else this.clearPreview(channel);
            }};
            const timer=setTimeout(clear,ttl);timer.unref();
            const entry:PreviewEntry={identity,block:verified,expiresAt,cancel:()=>{
              clearTimeout(timer);signal.removeEventListener("abort",clear);
            }};
            channel.preview?.cancel();channel.preview=entry;signal.addEventListener("abort",clear,{once:true});
            if(signal.aborted){clear();return;}
            if(regionMode&&manifest){
              readyRegions=structuredClone(manifest);
              this.publish(taskId,{type:"reply_block_progress",attemptId:previewAttemptId,blockIndex:0,status:"awaiting_commit",
                programCandidateDigest:digest,programRegionCount:manifest.regions.length});
            }
          })().catch(()=>{/* Optional preview is fail-closed. */});
        }:undefined);
      } : undefined,
      now: () => (this.options.now?.() ?? new Date()).getTime(),
      monotonicNow: () => this.options.now ? this.options.now().getTime() : performance.now(),
    });
  }

  private clearOfflineHtml(channel:TaskStreamChannel):void{
    channel.offlineHtmlAuthor?.revoke();channel.offlineHtmlAuthor=undefined;
  }
  /** Only the authenticated running-task route uses this volatile read. */
  async readOfflineHtmlPreview(key:OfflineHtmlPreviewReadKey,session:string){
    const channel=this.channels.get(key.taskId);
    if(this.closed||!channel?.turn?.offlineHtmlScope||channel.settled||key.revision<channel.turn.revision||key.turn!==channel.turn.offlineHtmlScope.turn)return;
    return channel.offlineHtmlAuthor?.read(key,session);
  }

  /** After asynchronous authorization, fence volatile content immediately
   * before synchronous HTTP publication. No async work may follow this. */
  snapshotOfflineHtmlPreview(key:OfflineHtmlPreviewReadKey,session:string){
    if(key.attemptId===undefined)return;
    const channel=this.channels.get(key.taskId);
    if(this.closed||!channel?.turn?.offlineHtmlScope||channel.settled||key.revision<channel.turn.revision||key.turn!==channel.turn.offlineHtmlScope.turn)return;
    return channel.offlineHtmlAuthor?.snapshot(key,session);
  }

  private clearPreview(channel:TaskStreamChannel):void{
    if (channel.previewSession) channel.events = channel.events.map(event=>this.adaptiveMetadata(event));
    channel.preview?.cancel();
    channel.preview=undefined;
    channel.previewSession=undefined;
  }

  private adaptiveMetadata(event: AgentExecutionEvent): AgentExecutionEvent {
    if (event.type !== "reply_block_progress" || !event.adaptive) return event;
    const {adaptive:_adaptive,...metadata}=event;
    return {...metadata,status:"awaiting_commit"};
  }

  private scrubAuthorProjections(channel:TaskStreamChannel,unitId?:string):void{
    // Preserve cursor and lifecycle metadata but never replay an older or
    // revoked projection, even when reconnecting from a stale cursor.
    channel.events=channel.events.map(event=>event.type==="bmui_static_preview"&&event.projection&&
      (!unitId||event.unitId===unitId)?this.authorMetadata(event):event);
  }

  private clearAuthor(channel:TaskStreamChannel,reason:BmuiAuthorRevocation):void{
    const author=channel.author;
    if(!author)return;
    channel.author=undefined;
    this.scrubAuthorProjections(channel);
    const revocations=author.revoke(reason);
    if(this.closed)return;
    for(const update of revocations)this.publishInternal(channel.taskId,{type:"bmui_static_preview",...update},false);
  }

  private offlineHtmlMetadata(event:AgentExecutionEvent):AgentExecutionEvent{
    if(event.type!=="offline_html_preview"||!event.identity)return event;
    const {identity:_identity,...metadata}=event;
    return metadata;
  }

  private authorMetadata(event:AgentExecutionEvent):AgentExecutionEvent{
    if(event.type!=="bmui_static_preview"||!event.projection)return event;
    const {projection:_projection,...metadata}=event;
    return metadata;
  }

  /** Only the same authenticated origin lease may receive an admitted live
   * projection. Other same-owner observers get the same metadata/cursor. */
  private projectForSession(channel:TaskStreamChannel|undefined,event:AgentExecutionEvent,session?:string):AgentExecutionEvent{
    if (event.type==="reply_block_progress" && event.adaptive) {
      return session && channel?.turn && !channel.settled && channel.previewSession===session ? event : this.adaptiveMetadata(event);
    }
    if(event.type==="offline_html_preview"&&event.identity){
      return session&&channel&&!channel.settled&&channel.offlineHtmlAuthor?.ownsIdentity(event.identity,session)?event:this.offlineHtmlMetadata(event);
    }
    if(event.type!=="bmui_static_preview"||!event.projection)return event;
    if(!session||!channel?.author||channel.settled||channel.author.session!==session||!channel.author.owns(event))return this.authorMetadata(event);
    return event;
  }

  /** Only an authenticated current task handler may read this volatile entry.
   * The public journal/stream never exposes source, state, or a ready proof. */
  readProgramPreview(key:PreviewKey,session:string):{identity:ProgramUiPreviewIdentity;block:ProgramUiBlock}|undefined{
    const channel=this.channels.get(key.taskId);
    const entry=channel?.preview;
    if(this.closed||!channel?.turn||channel.settled||!entry||channel.previewSession!==session)return;
    if(Date.now()>=entry.expiresAt){this.clearPreview(channel);return;}
    const id=entry.identity;
    if(id.turn!==key.turn||id.attemptId!==key.attemptId||id.blockIndex!==key.blockIndex||
      id.candidateDigest!==key.candidateDigest||(key.codeHash!==undefined&&id.codeHash!==key.codeHash))return;
    return structuredClone({identity:id,block:entry.block});
  }

  private ensureChannel(taskId: string): TaskStreamChannel {
    let channel = this.channels.get(taskId);
    if (!channel) {
      if (this.channels.size >= MAX_TASKS_PER_OWNER) {
        const oldest = [...this.channels.entries()]
          .filter(([, ch]) => ch.listeners.size === 0 && (!ch.turn || ch.settled))
          .sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0];
        if (oldest) { this.clearPreview(oldest[1]); this.clearAuthor(oldest[1],"task_finished"); this.clearOfflineHtml(oldest[1]); this.channels.delete(oldest[0]); }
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
    // The generic event recorder cannot fabricate an author readiness receipt.
    if(payload.type==="bmui_static_preview"||payload.type==="offline_html_preview")return undefined;
    if(payload.type==="reply_block_progress"&&(payload.adaptive||payload.adaptiveType||payload.adaptiveUserId))return undefined;
    return this.publishInternal(taskId,payload,terminal);
  }

  private publishInternal(taskId:string,payload:RawExecutionEventInput,terminal:boolean):AgentExecutionEvent|undefined{
    if (this.closed || payload.type === "thought_delta") return undefined;
    const channel = this.ensureChannel(taskId);
    if(terminal){this.clearAuthor(channel,"task_finished");this.clearOfflineHtml(channel);}
    if(this.closed)return undefined;
    const now = this.options.now?.() ?? new Date();
    let event = AgentExecutionEventSchema.parse({
      ...payload,
      ...(payload.type==="completed"?{summary:publicExecutionSummary(payload.summary)}:{}),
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
    if (terminal) { channel.settled = true; this.clearPreview(channel); }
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
    return this.executionSnapshot(taskId,afterSeq);
  }
  private executionSnapshot(taskId:string,afterSeq:number,session?:string):{events:AgentExecutionEvent[];settled:boolean;latestSeq:number}{
    const channel = this.channels.get(taskId) ?? (this.options.journal && !this.closed ? this.ensureChannel(taskId) : undefined);
    if (!channel) return { events: [], settled: false, latestSeq: 0 };
    return {
      events: channel.events.filter((ev) => ev.seq > afterSeq).map(event=>this.projectForSession(channel,event,session)),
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
      events: events.flatMap<{ seq: number; text: string } | { seq: number; finished: true; ok: boolean } | {seq:number; presentation: {attemptId:string;blockIndex:number;status:string;programCandidateDigest?:string}} | {seq:number;authorPreview:Omit<BmuiStaticPreviewFields,"projection">}>(event => {
        if (event.type === "text_delta" && event.provisionalProse === true) return [{ seq: event.seq, text: event.text }];
        if (event.type === "model_finished") return [{ seq: event.seq, finished: true, ok: event.ok }];
        if(event.type==="reply_block_progress")return [{seq:event.seq,presentation:{attemptId:event.attemptId,blockIndex:event.blockIndex,status:event.status,...(event.programCandidateDigest?{programCandidateDigest:event.programCandidateDigest}:{}),...(event.programRegionCount?{programRegionCount:event.programRegionCount}:{})}}];
        if(event.type==="bmui_static_preview"){
          const {type:_type,seq:_seq,timestamp:_timestamp,taskId:_taskId,projection:_projection,...authorPreview}=event;
          return [{seq:event.seq,authorPreview}];
        }
        return [];
      }),
    };
  }

  subscribe(taskId: string, listener: (event: AgentExecutionEvent) => void): () => void {
    return this.subscribeExecution(taskId,listener);
  }
  private subscribeExecution(taskId:string,listener:(event:AgentExecutionEvent)=>void,session?:string):()=>void{
    const channel=this.ensureChannel(taskId);
    const projected=(event:AgentExecutionEvent)=>listener(this.projectForSession(channel,event,session));
    channel.listeners.add(projected);
    return ()=>{channel.listeners.delete(projected);};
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
    const channel=this.channels.get(params.taskId);
    const author=channel?.author;
    const offline=channel?.offlineHtmlAuthor;
    const activeAttempt=channel?.activeAttempt;
    if(author||offline||channel?.events.some(e=>e.type==="reply_block_progress"&&e.adaptive)){
      // Recheck an observer lease before reading the volatile projection on
      // reconnect. No response body is written until this check completes.
      const denied=()=>{
        if(channel?.previewSession===params.session && channel.activeAttempt===activeAttempt)this.clearPreview(channel);
        if(channel&&author&&channel.author===author&&author.session===params.session)this.clearAuthor(channel,"lease_invalid");
        if(channel&&offline&&channel.offlineHtmlAuthor===offline&&offline.session===params.session)this.clearOfflineHtml(channel);
        if(!params.res.destroyed&&!params.res.writableEnded){
          if(params.res.headersSent)params.res.destroy();
          else params.res.writeHead(403).end();
        }
      };
      void Promise.resolve().then(params.isValidLease).then(valid=>{
        if(!valid){denied();return;}
        this.attachAuthorizedSse(params);
      }).catch(denied);
      return;
    }
    this.attachAuthorizedSse(params);
  }

  private attachAuthorizedSse(params:Parameters<TaskExecutionStreamHub["attachSse"]>[0]):void{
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
    // A task read can observe a persisted terminal state before finishTurn
    // catches up. Never project a draft on that authenticated terminal read.
    const snapshot = this.executionSnapshot(taskId, reset ? 0 : afterSeq,taskRunning?session:undefined);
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
            if(channel?.previewSession===session)this.clearPreview(channel);
            if(channel?.author?.session===session)this.clearAuthor(channel,"lease_invalid");
            if(channel?.offlineHtmlAuthor?.session===session)this.clearOfflineHtml(channel);
            cleanup(true);
            return;
          }
          if (!res.destroyed && !res.writableEnded) {
            res.write(": keepalive\n\n");
          }
        })
        .catch(() => {
          if(channel?.previewSession===session)this.clearPreview(channel);
          if(channel?.author?.session===session)this.clearAuthor(channel,"lease_invalid");
            if(channel?.offlineHtmlAuthor?.session===session)this.clearOfflineHtml(channel);
          cleanup(true);
        });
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
    unsubscribe = this.subscribeExecution(taskId, (ev) => {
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
    },session);

    const disconnect = () => cleanup(false);
    res.once("finish", disconnect);
    res.once("close", disconnect);
  }

  invalidateSession(session: string): void {
    for(const channel of this.channels.values()){
      if(channel.previewSession===session)this.clearPreview(channel);
      if(channel.author?.session===session)this.clearAuthor(channel,"lease_invalid");
      if(channel.offlineHtmlAuthor?.session===session)this.clearOfflineHtml(channel);
    }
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
      this.clearPreview(channel);
      this.clearAuthor(channel,"task_finished");
      this.clearOfflineHtml(channel);
      channel.listeners.clear();
    }
    this.channels.clear();
    try { this.options.journal?.close(); } catch { /* The task journal is independent. */ }
  }
}
