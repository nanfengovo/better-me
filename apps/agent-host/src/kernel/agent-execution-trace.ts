import type { AgentTask, CareerTaskEvent, CareerTaskEventTrace } from "@better-me/agent-contracts";
import { providerObservation, type ProviderObservation } from "../tasks/provider-observation.js";
import { event, type AnyStore } from "./kernel-helpers.js";
import { modelOutputIncomplete, type CareerTaskModelOutput } from "./model-protocol.js";
import { lastMatching } from "./career-execution-trace.js";
import { applyTraceDigest } from "./trace-digest.js";

type Context = NonNullable<CareerTaskEventTrace["context"]>;
type Part = Context["parts"][number];
type Phase = CareerTaskEventTrace["phase"];
type Measurement = {
  beforeBytes?: number;
  afterBytes?: number;
  budget?: Context["budget"];
  reason?: Part["reason"];
  rawEvidenceBytes?: number;
  projectedKind?: Part["kind"];
};
const category: Record<string, Part["kind"]> = {
  originalText: "resume", resume: "resume", resumeSummary: "resume", resumeEditContext: "resume", resumeMaterial: "resume", resumeSource: "resume",
  rawJd: "job", structuredJd: "job", requiredItems: "job", job: "job", jobDescription: "job", jd: "job",
  evidence: "evidence", evidenceManifest: "evidence", sourceReferences: "evidence", visualArtifactEvidence: "evidence",
  projectContext: "evidence", sharedProjectBackgroundOnly: "evidence", citableEvidenceIds: "evidence",
  latestRequest: "answers", userRequest: "answers", confirmedSupplement: "answers", priorAnswer: "answers",
  selectedStrategy: "memory", activeSkills: "memory", skillCatalog: "memory", projectChecks: "memory",
  observations: "history", recentObservations: "history", history: "history", messages: "history", feedback: "history",
  availableTools: "tools", journalProjection: "tools", investigation: "tools",
  payload: "evidence", sharedProjectContext: "evidence", images: "evidence", input: "answers", prompt: "answers",
  submission: "answers", confirmedGoal: "answers", adoptedPlan: "history", text: "job", jobText: "job",
};
function categoryOf(key: string) {
  return Object.hasOwn(category, key) ? category[key] : undefined;
}
const evidenceId = (id: unknown): id is string => typeof id === "string" && /^ev_(?:[a-f0-9]{24}|[a-f0-9]{28})$/.test(id);
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Count only the serialized material that the Host actually compiled. The
 * original strings, client message ids and source paths never enter the trace. */
export function measureAgentInput(prompt: string, measurement: Measurement = {}): Context {
  const afterBytes = measurement.afterBytes ?? Buffer.byteLength(prompt);
  let beforeBytes = measurement.beforeBytes ?? afterBytes;
  const parts = new Map<Part["kind"], Part>();
  let left = afterBytes;
  function add(kind: Part["kind"], size: number): Part {
    const part: Part = parts.get(kind) ?? { kind, beforeBytes: 0, afterBytes: 0, sourceIds: [] };
    const available = Math.min(size, left);
    part.beforeBytes += available;
    part.afterBytes += available;
    left -= available;
    parts.set(kind, part);
    return part;
  }
  function count(key: string, value: unknown) {
    if ((key === "conversation" || key === "providedContext") && value && typeof value === "object" && !Array.isArray(value)) {
      for (const [nestedKey, nestedValue] of Object.entries(value)) count(nestedKey, nestedValue);
      return;
    }
    if (key === "messages" && Array.isArray(value)) {
      for (const message of value) add(message?.role === "user" ? "answers" : "history", bytes(message));
      return;
    }
    if (key === "context" && value && typeof value === "object" && !Array.isArray(value)) {
      for (const [nestedKey, nestedValue] of Object.entries(value)) {
        if (nestedKey === "evidence") count(nestedKey, nestedValue);
        else add(categoryOf(nestedKey) ?? "evidence", bytes(nestedKey) + 1 + bytes(nestedValue));
      }
      return;
    }
    const valueBytes = bytes(value);
    const part = add(categoryOf(key) ?? "other", bytes(key) + 1 + valueBytes);
    if (key === "evidence" && Array.isArray(value)) {
      part.sourceIds = [...new Set(value.map(item => item?.id).filter(evidenceId))].slice(0, 1000);
      if (measurement.rawEvidenceBytes !== undefined && measurement.rawEvidenceBytes > valueBytes) {
        const saved = measurement.rawEvidenceBytes - valueBytes;
        beforeBytes += saved;
        part.beforeBytes += saved;
        part.reason = "ranked_passages";
      }
    }
  }
  for (const block of prompt.split("\n")) {
    if (!block.startsWith("{") && !block.startsWith("[")) continue;
    let data: unknown;
    try { data = JSON.parse(block); } catch { continue; }
    if (Array.isArray(data)) add("history", Buffer.byteLength(block));
    else if (data && typeof data === "object") {
      for (const [key, value] of Object.entries(data)) count(key, value);
    }
  }
  if (left) add(parts.size ? "rules" : "other", left);
  if (measurement.beforeBytes !== undefined && measurement.beforeBytes > afterBytes) {
    const part = add(measurement.projectedKind ?? (measurement.reason === "history_window" ? "history" : "tools"), 0);
    part.beforeBytes += measurement.beforeBytes - afterBytes;
    part.reason = measurement.reason;
  } else if (beforeBytes < afterBytes) {
    // Guidance can grow when a shorter history unlocks a skill. In this case
    // only the two complete wire sizes are known, not a per-source breakdown.
    return { beforeBytes, afterBytes, ...(measurement.budget ? { budget: measurement.budget } : {}),
      parts: [{ kind: "other", beforeBytes, afterBytes, sourceIds: [] }] };
  }
  return { beforeBytes, afterBytes, parts: [...parts.values()], ...(measurement.budget ? { budget: measurement.budget } : {}) };
}

function taskPhase(task: AgentTask): Phase {
  if (task.kind === "free_chat" && task.responseContract) {
    switch (task.responseContract) {
      case "job_search_comparison_v1": return "job_search_comparison";
      case "employer_discovery_v1": return "employer_discovery";
      case "resume_replacement_v1": return "resume_replacement";
      case "resume_candidate_v1": return "resume_candidate";
      default: return "resume_candidate_bound";
    }
  }
  if (task.kind !== "resume_tailor") return task.kind;
}

export function traceModelInput(s: AnyStore, prompt: string, measurement?: Measurement) {
  const entry = s.task.events.at(-1);
  if (entry?.kind === "model") {
    entry.trace = { generation: s.runGeneration, context: measureAgentInput(prompt, measurement) };
  }
}

export function traceModelReturn(s: AnyStore, elapsedMs: number, response: CareerTaskModelOutput, prompt?: string) {
  traceModelReceipt(s, elapsedMs, modelOutputIncomplete(response), providerObservation(response), prompt);
}

export function traceModelReceipt(s: AnyStore, elapsedMs: number, incomplete: boolean, usage?: ProviderObservation, prompt?: string) {
  const task = s.task;
  const start = lastMatching(task.events, entry => entry.kind === "model" && entry.trace?.generation === s.runGeneration);
  if (!start) return;
  const last = task.events.at(-1);
  if (last?.kind !== "receipt" || last.sequence <= (s.lastTracedSequence ?? 0)) {
    event(task, "receipt", incomplete ? "Model response incomplete." : "Model response received.");
  }
  task.events.at(-1)!.trace = {
    generation: s.runGeneration, phase: start.trace?.phase, call: start.trace?.call, attempt: start.trace?.attempt,
    resultOf: start.sequence, parentSequence: start.sequence, elapsedMs,
    ...(usage?.localTiming ? { localTiming: usage.localTiming } : {}),
    outcome: incomplete ? "incomplete" : "ok",
    ...(usage?.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage?.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    ...(!start.trace?.context && prompt ? { context: measureAgentInput(prompt, {
      rawEvidenceBytes: task.kind === "jd_match" || task.kind === "mock_interview" ? bytes(task.evidence) : undefined,
    }) } : {}),
  };
}

function pendingCall(events: CareerTaskEvent[], index: number, toolOnly: boolean) {
  const returned = new Set<number>();
  for (let i = index - 1; i >= 0; i--) {
    const entry = events[i]!;
    if (entry.kind === "started" || entry.kind === "stopped") break;
    if (entry.trace?.resultOf) returned.add(entry.trace.resultOf);
    if ((entry.kind === "tool_call" || !toolOnly && entry.kind === "model") && !returned.has(entry.sequence)) return entry;
  }
}

/** Link each transaction's new events without rewriting old generations, and
 * without turning model output, call arguments or a provider id into public data. */
export function recordAgentTrace(s: AnyStore) {
  const task = s.task;
  const events: CareerTaskEvent[] = task.events;
  const turn = "turn" in task ? task.turn : task.kind === "project_understanding" ? task.project.turnCount : undefined;
  const phase = taskPhase(task);
  const last = s.lastTracedSequence ?? 0;
  let index = events.length;
  while (index && events[index - 1]!.sequence > last) index--;
  for (; index < events.length; ++index) {
    const entry = events[index]!;
    const trace: CareerTaskEventTrace = entry.trace ?? { generation: s.runGeneration };
    if (turn && turn > 0) trace.turn = turn;
    const previous = (kind: CareerTaskEvent["kind"]) => lastMatching(events, item =>
      item.sequence < entry.sequence && item.kind === kind && (kind === "created" || item.trace?.generation === s.runGeneration));
    const started = previous("started");
    const model = previous("model");
    const recent = s.recent.at(-1) as { kind?: string; call?: number; result?: { error?: unknown }; evidenceIds?: unknown[] } | undefined;
    if (entry.kind === "model") {
      trace.phase = phase;
      trace.call = task.usage.modelCalls || undefined;
      const decision = previous("decision");
      const repair = model && decision && decision.sequence > model.sequence && decision.trace?.outcome === "failed";
      trace.attempt = repair ? (model?.trace?.attempt ?? 1) + 1 : 1;
      trace.parentSequence = repair ? model?.sequence : started?.sequence;
    } else if (entry.kind === "decision" && recent?.kind === task.kind + "_rejected") {
      trace.outcome = "failed";
    } else if (entry.kind === "tool_call") {
      trace.phase = "tool";
      trace.call = task.usage.toolCalls || undefined;
      trace.parentSequence = model?.sequence ?? started?.sequence;
    } else if (entry.kind === "tool_result" || entry.kind === "stopped") {
      const explicit = entry.kind === "tool_result" ? trace.resultOf : undefined;
      const start = explicit === undefined ? pendingCall(events, index, entry.kind === "tool_result") :
        events.find(item => item.sequence === explicit && item.sequence < entry.sequence &&
          item.kind === "tool_call" && item.trace?.generation === s.runGeneration);
      if (!start && explicit !== undefined) delete trace.resultOf;
      if (start) {
        trace.parentSequence = trace.resultOf = start.sequence;
        trace.phase = start.trace?.phase;
        trace.call = start.trace?.call;
        trace.generation = start.trace?.generation ?? s.runGeneration;
        const ms = Date.parse(entry.at) - Date.parse(start.at);
        if (Number.isFinite(ms) && ms >= 0) trace.elapsedMs = ms;
        if (entry.kind === "stopped") trace.outcome = task.status === "failed" ? "failed" : "incomplete";
        else if (explicit === undefined && trace.call !== undefined && recent?.call === trace.call) {
          // For old producers only, use a correlated structured observation.
          // A result event by itself says nothing about whether the action worked.
          if (recent.result) trace.outcome ??= recent.result.error ? "failed" : "ok";
          if (Array.isArray(recent.evidenceIds)) {
            trace.sourceIds = recent.evidenceIds.filter(evidenceId).slice(0, 1000);
          }
        }
      }
    }
    trace.phase ??= phase;
    if (entry.kind !== "created") {
      const anchor = entry.kind === "started" ? previous("answer") : model ?? started;
      trace.parentSequence ??= anchor?.sequence ?? previous("created")?.sequence;
    }
    applyTraceDigest(s, entry, trace);
    entry.trace = trace;
    s.lastTracedSequence = entry.sequence;
  }
}
