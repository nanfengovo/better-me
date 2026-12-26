import {
  executionPhaseForToolKind,
  inferAgentToolKind,
  type AgentExecutionEvent,
  type AgentExecutionPhase,
  type AgentExecutionSummary,
  type AgentMessageReasoningEffort,
  type AgentPlanEntry,
  type AgentToolCallRecord,
} from "@better-me/agent-contracts";
import { applyBmuiPreview,boundBmuiEvent,retireBmuiPreview,type BmuiPreviewState } from "../../lib/bmui-static-preview";
import { applyOfflineHtmlPreview,boundOfflineHtmlPreviewEvent,retireOfflineHtmlPreview,type OfflineHtmlPreviewState } from "../../lib/offline-html-preview-transport";

export interface AgentExecutionErrorState {
  code: string;
  message: string;
  retryable?: boolean;
}

export interface AgentExecutionState {
  taskId?: string;
  previewPrincipalId?: string;
  previewIdentityGeneration?: string;
  offlineHtmlPreview?:OfflineHtmlPreviewState;
  lastSeq: number;
  phase: AgentExecutionPhase;
  phaseDetail?: string;
  startedAtMs?: number;
  finishedAtMs?: number;
  durationMs?: number;
  providerLabel?: string;
  model?: string;
  effort?: AgentMessageReasoningEffort;
  appliedEffort?: AgentMessageReasoningEffort | null;
  thoughtText: string;
  thoughtNodes: string[];
  thoughtNodeCount: number;
  thoughtCompletedNodes?: readonly string[];
  thoughtTail?: string;
  thoughtSummary?: string;
  thoughtStartedAtMs?: number;
  thoughtFinishedAtMs?: number;
  thoughtDurationMs?: number;
  thoughtTokens?: number;
  isThinkingActive: boolean;
  hasStartedOutput: boolean;
  toolCalls: AgentToolCallRecord[];
  planEntries: AgentPlanEntry[];
  usedTokens?: number;
  contextWindow?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  textLength: number;
  rawOutputText: string;
  progressiveBlocks?: readonly Extract<AgentExecutionEvent,{type:"reply_block_progress"}>[];
  progressiveCompletedBlocks?: readonly Extract<AgentExecutionEvent,{type:"reply_block_progress"}>[];
  bmuiStaticPreview?:BmuiPreviewState;
  streamingPreviewText: string;
  provisionalProse?: boolean;
  // Next unread UTF-16 index in a JSON reply string, or -1 once its closing quote arrived.
  previewContentOffset?: number;
  previewEscapeRemainder?: string;
  previewIsPlain?: boolean;
  previewHasText?: boolean;
  previewBlocks?: readonly string[];
  previewTail?: string;
  stopReason?: string;
  error?: AgentExecutionErrorState;
}

export interface InitialExecutionStateOptions {
  taskId?: string;
  phase?: AgentExecutionPhase;
  phaseDetail?: string;
  providerLabel?: string;
  model?: string;
  effort?: AgentMessageReasoningEffort;
  startedAtMs?: number;
}

export interface ExecutionEventSink {
  onExecutionEvent?: (event: AgentExecutionEvent) => void;
}

function parseTimestampMs(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Splits streaming reasoning text into discrete, readable thought steps
 * without mutating the underlying raw text.
 */
export function extractThoughtNodes(rawText: string): string[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const normalized = trimmed.replace(/\r\n/g, "\n");
  const blocks = normalized
    .split(/\n\s*\n+|(?=\n\s*(?:[-*•]|\d+[.)])\s+)/)
    .flatMap((block) => block.split(/\n+/))
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter((line) => line.length > 0);

  return blocks.length > 0 ? blocks : [trimmed];
}

/**
 * Incrementally extracts readable reply prose from a streaming `free_chat` JSON
 * envelope (`{"kind":"reply","content":"...`) without flashing raw JSON syntax.
 */
export function extractStreamingReplyPreview(raw: string): string {
  return appendStreamingReplyPreview(raw, raw, createInitialExecutionState()).streamingPreviewText;
}

// End at a real line break when possible so a completed block can keep its
// own layout. Long unbroken lines keep inline boxes and wrap as normal.
function appendPreviewText(previous: AgentExecutionState | undefined, addition: string) {
  const streamingPreviewText = (previous?.streamingPreviewText ?? "") + addition;
  let previewBlocks = previous?.previewBlocks;
  let tail = (previous?.previewTail ?? "") + addition;
  if (tail.length >= 2048) {
    const complete: string[] = [];
    let start = 0;
    while (tail.length - start >= 2048) {
      const boundary = tail.slice(start + 2047, start + 4096).indexOf("\n");
      if (boundary < 0 && tail.length - start < 4096) break;
      let end = start + (boundary >= 0 ? 2048 + boundary : 4096);
      const lastCode = tail.charCodeAt(end - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) end--;
      complete.push(tail.slice(start, end));
      start = end;
    }
    if (complete.length) {
      previewBlocks = [...(previewBlocks ?? []), ...complete];
      tail = tail.slice(start);
    }
  }
  return { streamingPreviewText, previewBlocks, previewTail: tail, previewHasText: previous?.previewHasText || /\S/.test(addition) };
}

function appendStreamingReplyPreview(raw: string, delta: string, base: AgentExecutionState) {
  if (base.previewContentOffset === -1) return { streamingPreviewText: base.streamingPreviewText };
  if (base.previewIsPlain) return appendPreviewText(base, delta);
  let input: string;
  let inputOffset: number;
  let previous: AgentExecutionState | undefined = base;
  if (base.previewContentOffset === undefined) {
    const trimmed = raw.trimStart();
    if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("```"))) {
      return {
        ...appendPreviewText(undefined, trimmed ? raw : ""),
        previewIsPlain: Boolean(trimmed) && !"```".startsWith(trimmed),
      };
    }
    const match = /"content"\s*:\s*"/.exec(raw);
    if (!match) return appendPreviewText(undefined, "");
    inputOffset = match.index + match[0].length;
    input = raw.slice(inputOffset);
    previous = undefined;
  } else {
    input = (base.previewEscapeRemainder ?? "") + delta;
    inputOffset = base.previewContentOffset;
  }
  const decoded = decodePreviewFragment(input);
  return {
    ...appendPreviewText(previous, decoded.text),
    previewContentOffset: decoded.next < 0 ? -1 : inputOffset + decoded.next,
    previewEscapeRemainder: decoded.next < 0 ? undefined : input.slice(decoded.next),
  };
}

function decodePreviewFragment(raw: string) {
  let out = "";
  let i = 0;
  for (; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "\"") {
      return { text: out, next: -1 };
    }
    if (ch === "\\") {
      const next = raw[i + 1];
      if (next === undefined) break;
      if (next === "n") {
        out += "\n";
        i += 1;
        continue;
      }
      if (next === "r") {
        out += "\r";
        i += 1;
        continue;
      }
      if (next === "t") {
        out += "\t";
        i += 1;
        continue;
      }
      if (next === "\"" || next === "\\" || next === "/" || next === "|") {
        out += next;
        i += 1;
        continue;
      }
      if (next === "b") {
        out += "\b";
        i += 1;
        continue;
      }
      if (next === "f") {
        out += "\f";
        i += 1;
        continue;
      }
      if (next === "u") {
        const hex = raw.slice(i + 2, i + 6);
        if (hex.length < 4) break;
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code)) {
          out += String.fromCharCode(code);
          i += 5;
          continue;
        }
      }
      out += next;
      i += 1;
      continue;
    }
    out += ch;
  }
  return { text: out, next: i };
}

export function createInitialExecutionState(
  options?: InitialExecutionStateOptions,
): AgentExecutionState {
  const phase = options?.phase ?? "idle";
  return {
    ...(options?.taskId ? { taskId: options.taskId } : {}),
    lastSeq: 0,
    phase,
    ...(options?.phaseDetail ? { phaseDetail: options.phaseDetail } : {}),
    ...(options?.startedAtMs !== undefined ? { startedAtMs: options.startedAtMs } : {}),
    ...(options?.providerLabel ? { providerLabel: options.providerLabel } : {}),
    ...(options?.model ? { model: options.model } : {}),
    ...(options?.effort ? { effort: options.effort } : {}),
    thoughtText: "",
    thoughtNodes: [],
    thoughtNodeCount: 0,
    thoughtCompletedNodes: [],
    thoughtTail: "",
    isThinkingActive: phase === "thinking",
    hasStartedOutput: false,
    toolCalls: [],
    planEntries: [],
    textLength: 0,
    rawOutputText: "",
    streamingPreviewText: "",
  };
}

function finalizeThinkingWindow(
  state: AgentExecutionState,
  eventMs: number | undefined,
): Pick<
  AgentExecutionState,
  "isThinkingActive" | "thoughtFinishedAtMs" | "thoughtDurationMs"
> {
  if (!state.isThinkingActive) {
    return {
      isThinkingActive: false,
      ...(state.thoughtFinishedAtMs !== undefined
        ? { thoughtFinishedAtMs: state.thoughtFinishedAtMs }
        : {}),
      ...(state.thoughtDurationMs !== undefined
        ? { thoughtDurationMs: state.thoughtDurationMs }
        : {}),
    };
  }
  const finishedAtMs = state.thoughtFinishedAtMs ?? eventMs;
  const computedDuration =
    finishedAtMs !== undefined && state.thoughtStartedAtMs !== undefined
      ? Math.max(0, finishedAtMs - state.thoughtStartedAtMs)
      : undefined;
  const thoughtDurationMs =
    computedDuration !== undefined
      ? Math.max(state.thoughtDurationMs ?? 0, computedDuration)
      : state.thoughtDurationMs;

  return {
    isThinkingActive: false,
    ...(finishedAtMs !== undefined ? { thoughtFinishedAtMs: finishedAtMs } : {}),
    ...(thoughtDurationMs !== undefined ? { thoughtDurationMs } : {}),
  };
}

function mergeToolCalls(
  existing: readonly AgentToolCallRecord[],
  incoming: readonly AgentToolCallRecord[],
): AgentToolCallRecord[] {
  if (incoming.length === 0) return [...existing];
  if (existing.length === 0) return [...incoming];

  const byId = new Map<string, AgentToolCallRecord>();
  for (const item of existing) {
    byId.set(item.toolCallId, item);
  }
  for (const item of incoming) {
    const prev = byId.get(item.toolCallId);
    if (!prev) {
      byId.set(item.toolCallId, item);
    } else {
      byId.set(item.toolCallId, {
        ...prev,
        ...item,
        ...(item.inputPreview ?? prev.inputPreview
          ? { inputPreview: item.inputPreview ?? prev.inputPreview }
          : {}),
        ...(item.outputPreview ?? prev.outputPreview
          ? { outputPreview: item.outputPreview ?? prev.outputPreview }
          : {}),
        ...(item.locations?.length
          ? { locations: item.locations }
          : prev.locations?.length
            ? { locations: prev.locations }
            : {}),
      });
    }
  }
  return Array.from(byId.values());
}

function clearProvisionalDraft(state: AgentExecutionState) {
  return state.provisionalProse ? {
    provisionalProse: false, streamingPreviewText: "", previewHasText: false,
    previewBlocks: [], previewTail: "", previewContentOffset: undefined,
    previewEscapeRemainder: undefined, previewIsPlain: undefined, rawOutputText: "",
  } : {};
}

export function applyExecutionEvent(
  state: AgentExecutionState,
  event: AgentExecutionEvent,
): AgentExecutionState {
  if (event.type === "reply_block_progress" && event.adaptiveType &&
    (!event.taskId || !event.adaptiveUserId || (state.taskId && state.taskId !== event.taskId) ||
      ["completed", "failed", "cancelled"].includes(state.phase))) return state;
  if(event.type==="offline_html_preview"){
    const transport=boundOfflineHtmlPreviewEvent(event);
    if(!transport||state.previewPrincipalId!==transport.ownerId||state.previewIdentityGeneration!==transport.generation||
      state.taskId&&state.taskId!==event.taskId||state.lastSeq>=event.seq||
      state.phase==="completed"||state.phase==="failed"||state.phase==="cancelled")return state;
    return {...state,taskId:event.taskId,lastSeq:event.seq,offlineHtmlPreview:applyOfflineHtmlPreview(state.offlineHtmlPreview,event,transport)};
  }
  if(event.type==="bmui_static_preview"){
    const binding=boundBmuiEvent(event);
    if(!binding||state.previewPrincipalId!==binding.transport.ownerId||state.previewIdentityGeneration!==binding.transport.generation||
      state.taskId&&state.taskId!==event.taskId||state.lastSeq>=event.seq||
      state.phase==="completed"||state.phase==="failed"||state.phase==="cancelled")return state;
    return {...state,taskId:event.taskId,lastSeq:event.seq,bmuiStaticPreview:applyBmuiPreview(state.bmuiStaticPreview,event,binding)};
  }
  if (
    event.taskId &&
    state.taskId &&
    event.taskId === state.taskId &&
    state.lastSeq > 0 &&
    event.seq <= state.lastSeq
  ) {
    return state;
  }

  const eventMs = parseTimestampMs(event.timestamp);
  const startedAtMs = state.startedAtMs ?? eventMs;
  const nextSeq = Math.max(state.lastSeq, event.seq);
  const taskId = event.taskId ?? state.taskId;

  const base: AgentExecutionState = {
    ...state,
    ...(taskId !== state.taskId ? {progressiveBlocks:undefined,progressiveCompletedBlocks:undefined,bmuiStaticPreview:undefined,offlineHtmlPreview:undefined} : {}),
    ...(taskId ? { taskId } : {}),
    lastSeq: nextSeq,
    ...(startedAtMs !== undefined ? { startedAtMs } : {}),
  };

  switch (event.type) {
    case "effort_applied":
      return { ...base, appliedEffort: event.effort };

    case "phase": {
      if (event.phase === "thinking") {
        const thoughtStartedAtMs = base.thoughtStartedAtMs ?? eventMs;
        return {
          ...base,
          ...clearProvisionalDraft(base),
          progressiveBlocks:undefined,
          // A new attempt invalidates all uncommitted interactions from the prior
          // attempt, even if its provider call returned successfully.
          progressiveCompletedBlocks:undefined,
          bmuiStaticPreview:retireBmuiPreview(base.bmuiStaticPreview),
          offlineHtmlPreview:retireOfflineHtmlPreview(base.offlineHtmlPreview),
          phase: "thinking",
          ...(event.detail !== undefined ? { phaseDetail: event.detail } : {}),
          isThinkingActive: !base.hasStartedOutput,
          ...(thoughtStartedAtMs !== undefined ? { thoughtStartedAtMs } : {}),
        };
      }

      const closedThinking = finalizeThinkingWindow(base, eventMs);
      const isTerminal =
        event.phase === "completed" ||
        event.phase === "failed" ||
        event.phase === "cancelled";
      if (isTerminal){base.bmuiStaticPreview=retireBmuiPreview(base.bmuiStaticPreview);base.offlineHtmlPreview=retireOfflineHtmlPreview(base.offlineHtmlPreview);}
      if (isTerminal && event.phase !== "completed") {base.progressiveBlocks=undefined;base.progressiveCompletedBlocks=undefined;}
      const finishedAtMs = isTerminal ? (eventMs ?? base.finishedAtMs) : base.finishedAtMs;
      const durationMs =
        isTerminal && finishedAtMs !== undefined && startedAtMs !== undefined
          ? Math.max(base.durationMs ?? 0, finishedAtMs - startedAtMs)
          : base.durationMs;

      return {
        ...base,
        ...closedThinking,
        phase: event.phase,
        phaseDetail: event.detail,
        hasStartedOutput:
          base.hasStartedOutput ||
          event.phase === "drafting" ||
          event.phase === "completed",
        ...(finishedAtMs !== undefined ? { finishedAtMs } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
    }

    case "thought_delta": {
      if (!event.text) return base;
      // Compatibility with older Hosts: retain observation time, never prose.
      const thoughtStartedAtMs = base.thoughtStartedAtMs ?? eventMs;
      const liveDuration =
        eventMs !== undefined && thoughtStartedAtMs !== undefined
          ? Math.max(base.thoughtDurationMs ?? 0, eventMs - thoughtStartedAtMs)
          : base.thoughtDurationMs;
      const canActivateThinking =
        !base.hasStartedOutput &&
        (base.phase === "idle" || base.phase === "thinking");

      return {
        ...base,
        phase: canActivateThinking ? "thinking" : base.phase,
        isThinkingActive: canActivateThinking ? true : base.isThinkingActive,
        thoughtText:"", thoughtNodes:[], thoughtNodeCount:0, thoughtCompletedNodes:undefined, thoughtTail:undefined,
        ...(thoughtStartedAtMs !== undefined ? { thoughtStartedAtMs } : {}),
        ...(liveDuration !== undefined ? { thoughtDurationMs: liveDuration } : {}),
      };
    }

    case "tool_call": {
      const normalizedKind =
        event.toolCall.kind || inferAgentToolKind(event.toolCall.name);
      const incomingRecord: AgentToolCallRecord = {
        ...event.toolCall,
        kind: normalizedKind,
      };
      const existingIdx = base.toolCalls.findIndex(
        (item) => item.toolCallId === incomingRecord.toolCallId,
      );
      const nextTools =
        existingIdx >= 0
          ? base.toolCalls.map((item, idx) =>
              idx === existingIdx ? { ...item, ...incomingRecord } : item,
            )
          : [...base.toolCalls, incomingRecord];

      const closedThinking = finalizeThinkingWindow(base, eventMs);
      const toolPhase = executionPhaseForToolKind(normalizedKind);

      return {
        ...base,
        ...closedThinking,
        hasStartedOutput: true,
        phase: toolPhase,
        phaseDetail: incomingRecord.title,
        toolCalls: nextTools,
      };
    }

    case "tool_call_update": {
      const existingIdx = base.toolCalls.findIndex(
        (item) => item.toolCallId === event.toolCallId,
      );
      let updatedRecord: AgentToolCallRecord;
      let nextTools: AgentToolCallRecord[];

      if (existingIdx >= 0) {
        const prev = base.toolCalls[existingIdx]!;
        const startMs = parseTimestampMs(prev.startedAt);
        const endMs = parseTimestampMs(event.finishedAt) ?? eventMs;
        const derivedDuration =
          event.durationMs ??
          prev.durationMs ??
          (event.status !== "pending" &&
          event.status !== "in_progress" &&
          startMs !== undefined &&
          endMs !== undefined
            ? Math.max(0, endMs - startMs)
            : undefined);

        updatedRecord = {
          ...prev,
          status: event.status,
          ...(event.title !== undefined ? { title: event.title } : {}),
          ...(event.kind !== undefined ? { kind: event.kind } : {}),
          ...(event.finishedAt !== undefined ? { finishedAt: event.finishedAt } : {}),
          ...(derivedDuration !== undefined ? { durationMs: derivedDuration } : {}),
          ...(event.locations !== undefined ? { locations: event.locations } : {}),
          ...(event.outputPreview !== undefined
            ? { outputPreview: event.outputPreview }
            : {}),
        };
        nextTools = base.toolCalls.map((item, idx) =>
          idx === existingIdx ? updatedRecord : item,
        );
      } else {
        const fallbackKind = event.kind ?? "other";
        updatedRecord = {
          toolCallId: event.toolCallId,
          name: event.toolCallId,
          title: event.title ?? event.toolCallId,
          kind: fallbackKind,
          status: event.status,
          startedAt: event.timestamp,
          ...(event.finishedAt !== undefined ? { finishedAt: event.finishedAt } : {}),
          ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
          ...(event.locations !== undefined ? { locations: event.locations } : {}),
          ...(event.outputPreview !== undefined
            ? { outputPreview: event.outputPreview }
            : {}),
        };
        nextTools = [...base.toolCalls, updatedRecord];
      }

      const activeRunningTool = [...nextTools]
        .reverse()
        .find((item) => item.status === "in_progress");
      const nextPhase = activeRunningTool
        ? executionPhaseForToolKind(activeRunningTool.kind)
        : event.status === "in_progress"
          ? executionPhaseForToolKind(updatedRecord.kind)
          : base.phase;
      const nextDetail = activeRunningTool
        ? activeRunningTool.title
        : updatedRecord.title;

      return {
        ...base,
        ...finalizeThinkingWindow(base, eventMs),
        hasStartedOutput: true,
        phase: nextPhase,
        phaseDetail: nextDetail,
        toolCalls: nextTools,
      };
    }

    case "plan_update": {
      return {
        ...base,
        planEntries: [...event.entries],
      };
    }

    case "usage_update": {
      return {
        ...base,
        usedTokens: event.usedTokens,
        contextWindow: event.contextWindow,
        ...(event.thoughtTokens !== undefined
          ? { thoughtTokens: event.thoughtTokens }
          : {}),
        ...(event.inputTokens !== undefined ? { inputTokens: event.inputTokens } : {}),
        ...(event.outputTokens !== undefined
          ? { outputTokens: event.outputTokens }
          : {}),
        ...(event.cachedReadTokens !== undefined
          ? { cachedReadTokens: event.cachedReadTokens }
          : {}),
      };
    }

    case "text_delta": {
      if (!event.text) return base;
      const closedThinking = finalizeThinkingWindow(base, eventMs);
      if (event.provisionalProse) return {
        ...base, ...closedThinking, hasStartedOutput: true, phase: "drafting",
        textLength: base.textLength + event.text.length, rawOutputText: "", provisionalProse: true,
        ...appendPreviewText(base.provisionalProse ? base : undefined, event.text),
      };
      const rawOutputText = base.rawOutputText + event.text;
      return {
        ...base,
        ...closedThinking,
        hasStartedOutput: true,
        phase: "drafting",
        textLength: base.textLength + event.text.length,
        rawOutputText,
        ...appendStreamingReplyPreview(rawOutputText, event.text, base),
      };
    }

    case "reply_block_progress": {
      if (!event.taskId) return base;
      const existing=base.progressiveBlocks??[];
      const current=existing[0]?.attemptId===event.attemptId?existing:[];
      const previous=current.find(e=>e.blockIndex===event.blockIndex);
      if(previous&&previous.status!=="declared"){
        // A cumulative region frame supersedes only an already verified
        // prefix within the same attempt and index, never a replay/downgrade.
        if(previous.status!=="awaiting_commit"||event.status!=="awaiting_commit"||
          previous.programRegionCount===undefined||event.programRegionCount===undefined||
          event.programRegionCount<=previous.programRegionCount||!previous.programCandidateDigest||!event.programCandidateDigest||
          previous.programCandidateDigest===event.programCandidateDigest)return base;
      }
      return {...base,progressiveBlocks:[...current.filter(e=>e.blockIndex!==event.blockIndex),event],
        ...(base.progressiveCompletedBlocks?.some(e=>e.attemptId!==event.attemptId)?{progressiveCompletedBlocks:undefined}:{})};
    }
    case "model_finished":
      // The next call has a new JSON envelope. Keep the turn's tool history
      // and the last readable preview until another call starts producing text.
      return {
        ...base, ...finalizeThinkingWindow(base, eventMs), phase: "executing",
        bmuiStaticPreview:retireBmuiPreview(base.bmuiStaticPreview),
          offlineHtmlPreview:retireOfflineHtmlPreview(base.offlineHtmlPreview),
        hasStartedOutput: false, rawOutputText: "", previewContentOffset: undefined,
        previewEscapeRemainder: undefined, previewIsPlain: undefined,
        ...(event.ok && base.progressiveBlocks?.some(b=>b.status==="ready"&&b.code)
          ? {progressiveCompletedBlocks:base.progressiveBlocks.filter(b=>b.status==="ready"&&b.code)}
          : {}),
        ...(!event.ok ? {...clearProvisionalDraft(base),progressiveBlocks:undefined,progressiveCompletedBlocks:undefined} : {}),
      };

    case "completed": {
      const closedThinking = finalizeThinkingWindow(base, eventMs);
      const finishedAtMs = eventMs ?? base.finishedAtMs;
      const fallbackDuration =
        finishedAtMs !== undefined && startedAtMs !== undefined
          ? Math.max(0, finishedAtMs - startedAtMs)
          : undefined;
      const summary = event.summary;
      const mergedTools = mergeToolCalls(base.toolCalls, summary.toolCalls);
      const durationMs = summary.durationMs ?? base.durationMs ?? fallbackDuration;
      const thoughtDurationMs =
        summary.thoughtDurationMs ?? closedThinking.thoughtDurationMs;
      const thoughtTokens = summary.thoughtTokens ?? base.thoughtTokens;
      const usedTokens = summary.contextUsedTokens ?? base.usedTokens;
      const contextWindow = summary.contextWindowTokens ?? base.contextWindow;

      return {
        ...base,
        ...closedThinking,
        hasStartedOutput: true,
        phase: event.stopReason === "cancelled" ? "cancelled" : "completed",
        bmuiStaticPreview:retireBmuiPreview(base.bmuiStaticPreview),
          offlineHtmlPreview:retireOfflineHtmlPreview(base.offlineHtmlPreview),
        ...(event.stopReason==="cancelled"?{progressiveBlocks:undefined,progressiveCompletedBlocks:undefined}:{}),
        ...(event.stopReason ? { stopReason: event.stopReason } : {}),
        ...(summary.providerLabel ?? base.providerLabel
          ? { providerLabel: summary.providerLabel ?? base.providerLabel }
          : {}),
        ...(summary.model ?? base.model
          ? { model: summary.model ?? base.model }
          : {}),
        effort: base.appliedEffort !== undefined
          ? base.appliedEffort ?? undefined
          : summary.effort,
        ...(finishedAtMs !== undefined ? { finishedAtMs } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        thoughtText:"", thoughtNodes:[], thoughtNodeCount:0,
        thoughtCompletedNodes:undefined, thoughtTail:undefined,
        thoughtSummary: thoughtDurationMs!==undefined||thoughtTokens!==undefined
          ? formatReasoningSummaryLine({thoughtDurationMs,thoughtTokens,thoughtNodeCount:0})
          : undefined,
        ...(thoughtDurationMs !== undefined ? { thoughtDurationMs } : {}),
        ...(thoughtTokens !== undefined ? { thoughtTokens } : {}),
        toolCalls: mergedTools,
        ...(usedTokens !== undefined ? { usedTokens } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
      };
    }

    case "error": {
      const closedThinking = finalizeThinkingWindow(base, eventMs);
      const finishedAtMs = eventMs ?? base.finishedAtMs;
      const isCancelled =
        event.code === "cancelled" ||
        event.code === "aborted" ||
        event.code === "task_cancelled";
      const durationMs =
        base.durationMs ??
        (finishedAtMs !== undefined && startedAtMs !== undefined
          ? Math.max(0, finishedAtMs - startedAtMs)
          : undefined);

      return {
        ...base,
        ...closedThinking,
        ...clearProvisionalDraft(base),
        progressiveBlocks:undefined,
        progressiveCompletedBlocks:undefined,
        phase: isCancelled ? "cancelled" : "failed",
        bmuiStaticPreview:retireBmuiPreview(base.bmuiStaticPreview),
          offlineHtmlPreview:retireOfflineHtmlPreview(base.offlineHtmlPreview),
        phaseDetail: event.message,
        ...(finishedAtMs !== undefined ? { finishedAtMs } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        error: {
          code: event.code,
          message: event.message,
          ...(event.retryable !== undefined ? { retryable: event.retryable } : {}),
        },
      };
    }
  }
}

export function formatReasoningSummaryLine(
  params: {
    thoughtDurationMs?: number;
    thoughtNodeCount: number;
    thoughtTokens?: number;
  },
  locale: "zh" | "en" = "zh",
): string {
  const parts: string[] = [];
  if (params.thoughtDurationMs !== undefined && params.thoughtDurationMs > 0) {
    const sec = (params.thoughtDurationMs / 1000).toFixed(1);
    parts.push(locale === "zh" ? `已深度思考 ${sec}s` : `Thought for ${sec}s`);
  } else {
    parts.push(locale === "zh" ? "已深度思考" : "Thought process");
  }

  if (params.thoughtNodeCount > 0) {
    parts.push(
      locale === "zh"
        ? `${params.thoughtNodeCount} 个推理节点`
        : `${params.thoughtNodeCount} reasoning ${params.thoughtNodeCount === 1 ? "node" : "nodes"}`,
    );
  }

  if (params.thoughtTokens !== undefined && params.thoughtTokens > 0) {
    parts.push(`${params.thoughtTokens} tok`);
  }

  return parts.join(" · ");
}

export function summarizeExecutionState(
  state: AgentExecutionState,
): AgentExecutionSummary {
  const effort = state.appliedEffort !== undefined
    ? state.appliedEffort
    : state.phase === "completed" ? state.effort : undefined;
  const generatedSummary = state.thoughtDurationMs!==undefined||state.thoughtTokens!==undefined
    ? formatReasoningSummaryLine({thoughtDurationMs:state.thoughtDurationMs,thoughtTokens:state.thoughtTokens,thoughtNodeCount:0}).slice(0,500)
    : undefined;
  return {
    ...(state.providerLabel ? { providerLabel: state.providerLabel.slice(0, 200) } : {}),
    ...(state.model ? { model: state.model.slice(0, 200) } : {}),
    ...(effort ? { effort } : {}),
    ...(state.durationMs !== undefined ? { durationMs: Math.max(0, state.durationMs) } : {}),
    ...(state.thoughtDurationMs !== undefined
      ? { thoughtDurationMs: Math.max(0, state.thoughtDurationMs) }
      : {}),
    ...(generatedSummary ? { thoughtSummary: generatedSummary } : {}),
    ...(state.thoughtTokens !== undefined
      ? { thoughtTokens: Math.max(0, Math.round(state.thoughtTokens)) }
      : {}),
    toolCount: state.toolCalls.length,
    toolCalls: state.toolCalls.slice(0, 100),
    ...(state.usedTokens !== undefined
      ? { contextUsedTokens: Math.max(0, Math.round(state.usedTokens)) }
      : {}),
    ...(state.contextWindow !== undefined && state.contextWindow > 0
      ? { contextWindowTokens: Math.round(state.contextWindow) }
      : {}),
  };
}

export function executionStateFromSummary(
  summary: AgentExecutionSummary,
): AgentExecutionState {
  return {
    lastSeq: 0,
    phase: "completed",
    ...(summary.providerLabel ? { providerLabel: summary.providerLabel } : {}),
    ...(summary.model ? { model: summary.model } : {}),
    ...(summary.effort ? { effort: summary.effort } : {}),
    ...(summary.durationMs !== undefined ? { durationMs: summary.durationMs } : {}),
    thoughtText:"", thoughtNodes:[], thoughtNodeCount:0,
    ...(summary.thoughtDurationMs!==undefined||summary.thoughtTokens!==undefined
      ? {thoughtSummary:formatReasoningSummaryLine({thoughtDurationMs:summary.thoughtDurationMs,thoughtTokens:summary.thoughtTokens,thoughtNodeCount:0})}
      : {}),
    ...(summary.thoughtDurationMs !== undefined
      ? { thoughtDurationMs: summary.thoughtDurationMs }
      : {}),
    ...(summary.thoughtTokens !== undefined
      ? { thoughtTokens: summary.thoughtTokens }
      : {}),
    isThinkingActive: false,
    hasStartedOutput: true,
    toolCalls: [...summary.toolCalls],
    planEntries: [],
    ...(summary.contextUsedTokens !== undefined
      ? { usedTokens: summary.contextUsedTokens }
      : {}),
    ...(summary.contextWindowTokens !== undefined
      ? { contextWindow: summary.contextWindowTokens }
      : {}),
    textLength: 0,
    rawOutputText: "",
    streamingPreviewText: "",
  };
}

export function computeContextUsagePercent(
  usedTokens?: number,
  contextWindow?: number,
): number | null {
  if (
    usedTokens === undefined ||
    contextWindow === undefined ||
    !Number.isFinite(usedTokens) ||
    !Number.isFinite(contextWindow) ||
    contextWindow <= 0
  ) {
    return null;
  }
  return Math.min(100, Math.max(0, Math.round((usedTokens / contextWindow) * 100)));
}

export type ContextPressureLevel = "normal" | "sweat" | "critical";

export function getContextPressureLevel(
  contextPercent: number | null,
): ContextPressureLevel {
  if (contextPercent !== null && contextPercent >= 95) return "critical";
  if (contextPercent !== null && contextPercent >= 80) return "sweat";
  return "normal";
}

export function hasMeaningfulExecutionTrace(state: AgentExecutionState): boolean {
  return (
    state.thoughtText.trim().length > 0 ||
    state.thoughtNodeCount > 0 ||
    (state.thoughtTokens ?? 0) > 0 ||
    state.toolCalls.length > 0 ||
    state.planEntries.length > 0
  );
}

export function getMessageExecutionSummary(
  meta: unknown,
): AgentExecutionSummary | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const candidate = (meta as { executionSummary?: AgentExecutionSummary }).executionSummary;
  if (!candidate || typeof candidate !== "object") return undefined;
  if (!Array.isArray(candidate.toolCalls) || typeof candidate.toolCount !== "number") {
    return undefined;
  }
  return candidate;
}

export function formatCompactDuration(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}
