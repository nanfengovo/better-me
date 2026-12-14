import { CareerTaskDecisionSchema, type CareerTask, type CareerTaskEvent, type CareerTaskEventTrace } from "@better-me/agent-contracts";
import { memoryZones } from "../memory/working-context.js";
import { providerObservation } from "../tasks/provider-observation.js";
import { modelOutputIncomplete, type CareerTaskModelOutput } from "./model-protocol.js";
import { event, type Store } from "./kernel-helpers.js";
import { modelObservations } from "./context.js";
import { writingReferences } from "./resume-text.js";

type Context = NonNullable<CareerTaskEventTrace["context"]>;
type Part = Context["parts"][number];
export function lastMatching<T>(items: readonly T[], predicate: (item: T) => boolean): T | undefined {
  for (let index = items.length - 1; index >= 0; index--) {
    if (predicate(items[index]!)) return items[index];
  }
}
const pinnedReads = new Set(["read_job", "read_resume", "read_material", "search_materials", "read_evidence", "list_evidence", "decompose_job"]);
export function checkedRead(request: unknown) {
  const parsed = CareerTaskDecisionSchema.options[0].safeParse(request);
  if (parsed.success && pinnedReads.has(parsed.data.tool)) return parsed.data;
}

export function readForTrace(s: Store, trace: CareerTaskEventTrace) {
  if (trace.phase !== "tool" || trace.call === undefined) return;
  for (const value of s.recent) {
    const row = value as { call?: number; runGeneration?: number; request?: unknown };
    if (row?.call === trace.call && row.runGeneration === trace.generation) return checkedRead(row.request);
  }
}
const categories: Record<string, Part["kind"]> = {
  job: "job", frozenJob: "job", role: "job", jobLabel: "job", jobRequirement: "job", confirmedAnswer: "answers",
  frozenFields: "resume", resume: "resume", rewriteSources: "resume", fieldManifest: "resume", sentence: "resume", sentences: "resume",
  evidence: "evidence", materials: "evidence", evidenceIndex: "evidence", evidenceManifest: "evidence", citableEvidenceIds: "evidence",
  materialManifest: "evidence", retrieval: "evidence", directoryManifest: "evidence",
  checks: "memory", limits: "memory", pinnedLedger: "memory", reviewTargets: "memory",
  recentObservations: "history", groundedChoices: "answers", selectedFieldIds: "answers", branchNote: "answers", branch: "answers",
  availableTools: "tools", toolArtifacts: "tools", installedToolVersions: "tools", capabilityDiscovery: "tools",
};

/** Count the actual UTF-8 prompt, including punctuation. Only the size of the
 * source set BEFORE projection is retained. It is not a provider token count. */
export function measureContext(s: Store, prompt: string, phase: CareerTaskEventTrace["phase"], fieldId?: string, savedRuleBytes = 0): Context {
  const parts = new Map<Part["kind"], Part>();
  const add = (kind: Part["kind"], after: number, before = after) => {
    const part = parts.get(kind) ?? { kind, beforeBytes: 0, afterBytes: 0, sourceIds: [] };
    part.beforeBytes += before;
    part.afterBytes += after;
    parts.set(kind, part);
  };
  const afterBytes = Buffer.byteLength(prompt);
  let unassigned = afterBytes;
  const task = s.task;
  const writing = phase === "resume_text_draft" || phase === "resume_text_plan";
  const evidence = task.evidence.filter(item => !item.revokedSource);
  const mounted = new Set<string>();
  const countFields = (data: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(data)) {
      const after = Buffer.byteLength(JSON.stringify(value));
      const size = Buffer.byteLength(JSON.stringify(key)) + 1 + after;
      let before = after;
      if (key === "confirmedAnswer" && value && typeof value === "object" && "id" in value && typeof value.id === "string") {
        mounted.add(value.id);
      } else if (key === "evidence" && Array.isArray(value)) {
        for (const item of value) mounted.add(item.id);
        const candidates = writing ? writingReferences(task) : evidence;
        before = Buffer.byteLength(JSON.stringify(candidates));
      } else if (key === "recentObservations") {
        before = Buffer.byteLength(JSON.stringify(modelObservations(s.recent)));
      }
      add(categories[key] ?? "other", size, size + before - after);
      unassigned -= size;
    }
  };
  if (phase !== "tool_source") {
    // All career editor/decision prompts end with one Host-serialized JSON line.
    countFields(JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)));
    if (writing) {
      for (const zone of memoryZones(task)) {
        const bytes = Buffer.byteLength(zone);
        add("memory", bytes);
        unassigned -= bytes;
      }
      if (task.memoryMount) countFields({ frozenJob: task.job, frozenFields: task.resume.fields });
    }
  }
  add("rules", unassigned, unassigned + savedRuleBytes);
  const sources = parts.get("evidence");
  if (sources && sources.beforeBytes > sources.afterBytes) sources.reason = writing ? "source_handles" : "ranked_passages";
  const history = parts.get("history");
  if (history && history.beforeBytes > history.afterBytes) history.reason = "receipt_reference";
  for (const item of evidence) {
    if (!/^ev_[a-f0-9]{28}$/.test(item.id)) continue;
    if (mounted.has(item.id)) parts.get("evidence")?.sourceIds.push(item.id);
    if ((writing || fieldId) && item.sourceId === "job") parts.get("job")?.sourceIds.push(item.id);
    if ((writing && item.kind === "resume") || (fieldId && item.sourceId === "resume:" + fieldId)) parts.get("resume")?.sourceIds.push(item.id);
    if (item.sourceId.startsWith("answer:") && mounted.has(item.id)) parts.get("answers")?.sourceIds.push(item.id);
  }
  const values = [...parts.values()];
  return { beforeBytes: values.reduce((n, part) => n + part.beforeBytes, 0), afterBytes, parts: values };
}

export function startCall(s: Store, detail: string, trace: Pick<CareerTaskEventTrace, "phase" | "attempt" | "context">) {
  const isTool = trace.phase === "tool" || trace.phase === "verify";
  const call = isTool ? s.task.usage.toolCalls : s.task.usage.modelCalls;
  event(s.task, isTool ? "tool_call" : "model", detail);
  const entry = s.task.events.at(-1)!;
  entry.trace = { generation: s.runGeneration, call, attempt: 1, ...trace };
  return entry;
}

function resultTrace(start: CareerTaskEvent, outcome: CareerTaskEventTrace["outcome"]): CareerTaskEventTrace {
  const { phase, call, generation, attempt } = start.trace!;
  return {
    resultOf: start.sequence, parentSequence: start.sequence, phase, call, generation, attempt, outcome,
    elapsedMs: Math.max(0, Date.now() - Date.parse(start.at)),
  };
}

export function finishModel(s: Store, call: number, response: CareerTaskModelOutput, elapsedMs: number) {
  const start = lastMatching(s.task.events, e => e.kind === "model" && e.trace?.call === call && e.trace.generation === s.runGeneration);
  if (!start) return;
  const usage = providerObservation(response);
  const incomplete = modelOutputIncomplete(response);
  event(s.task, "decision", incomplete ? "Model response incomplete." : "Model response received.");
  s.task.events.at(-1)!.trace = {
    ...resultTrace(start, incomplete ? "incomplete" : "ok"),
    elapsedMs,
    inputTokens: usage?.inputTokens,
    outputTokens: usage?.outputTokens,
  };
}

export function finishTool(s: Store, call: number, ok: boolean, detail: string, ids?: string[]) {
  const start = lastMatching(s.task.events, e => e.kind === "tool_call" && e.trace?.call === call && e.trace.generation === s.runGeneration);
  event(s.task, "tool_result", detail);
  if (start) s.task.events.at(-1)!.trace = {
    ...resultTrace(start, ok ? "ok" : "failed"),
    sourceIds: ids?.filter(id => /^ev_[a-f0-9]{28}$/.test(id)),
  };
}

export function interruptedCall(task: CareerTask, entry: CareerTaskEvent) {
  const completed = new Set<number>();
  for (let i = task.events.indexOf(entry) - 1; i >= 0; --i) {
    const previous = task.events[i];
    if (!previous || previous.kind === "started" || previous.kind === "stopped") break;
    if (previous.trace?.resultOf) completed.add(previous.trace.resultOf);
    if ((previous.kind === "model" || previous.kind === "tool_call") && previous.trace && !completed.has(previous.sequence)) {
      return resultTrace(previous, task.status === "failed" ? "failed" : "incomplete");
    }
  }
}
