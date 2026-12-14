import { ProjectUnderstandingTaskDecisionSchema, type ProjectUnderstandingTaskDecision, type UnderstandingEvidence } from "@better-me/agent-contracts";
import { digest } from "../tasks/evidence.js";
import type { ProjectStore } from "./project-understanding.js";

type ReadDecision = Extract<ProjectUnderstandingTaskDecision, { kind: "read" }>;
type Request = ReadDecision["requests"][number];
type Observation = { call: number; operation: Request["operation"]; request: Request; evidenceIds: string[]; result: { error?: { code?: string }; entries?: unknown[]; truncated?: boolean } };

/** The journal is the authority for investigation progress. Neither a model's
 * proposed focus nor a claimed completion percentage is evidence. */
function turnJournal(store: ProjectStore) {
  const meta = store.projectState;
  const start = Math.max(meta?.recentContextFloor ?? 0, meta?.investigationStart ?? meta?.quoteObservationStart ?? store.recent.length);
  return store.recent.slice(start);
}

function observations(store: ProjectStore): Observation[] {
  return turnJournal(store).flatMap(value => {
    if (!value || typeof value !== "object") return [];
    const row = value as Partial<Observation>;
    if (!Number.isSafeInteger(row.call) || !row.request || !Array.isArray(row.evidenceIds) || !row.result || row.operation !== row.request.operation) return [];
    return [row as Observation];
  });
}

export function projectQuotationTargets(request: string, inference?: string) {
  const pair = /(?:定位|找出|查找|核对|引用|摘录)[ \t]*([^。！？\n，,；;]{2,100}?)(?:这)?两项工作(?:的)?(?:完整)?原句/u.exec(request)?.[1];
  const labels = pair?.split(/\s*(?:以及|和|与|、)\s*/u).map(value => value.trim()) ?? [];
  if (labels.length !== 2 || labels.some(label => label.length < 2 || label.length > 50)) return [];
  const action = inference?.split("可能", 1)[0]?.trim();
  return labels.map(label => {
    const explicitTerm = label.match(/[“「]([^”」]{2,30})[”」]/u)?.[1]
      ?? label.match(/\b[A-Z][A-Za-z0-9_.+#]{2,30}(?=\s|\p{Script=Han}|$)/u)?.[0];
    // Prefer a short action repeated in the user's hypothesis or a literal
    // anchor at the end of a Chinese phrase, where the object often appears.
    // A match is only a candidate. The reviewer must check the actual quote.
    const repeatedAction = action && action.length >= 2 && action.length <= 4 && label.includes(action) ? action : undefined;
    const trailingTerm = label.match(/\p{Script=Han}{4}$/u)?.[0];
    return { label, term: explicitTerm ?? repeatedAction ?? trailingTerm ?? label };
  });
}

type QuotationTarget = ReturnType<typeof projectQuotationTargets>[number];

export function projectQuotationCoverage(store: ProjectStore, activeEvidence: readonly UnderstandingEvidence[], grantId: string, targets: QuotationTarget[]) {
  const history = observations(store).filter(row => row.request.grantId === grantId);
  const reads = history.filter(row => row.operation === "read");
  const searches = history.filter(row => row.operation === "search");
  const currentEvidence = activeEvidence.filter(item => item.grantId === grantId);
  const currentIds = new Set(currentEvidence.map(item => item.id));
  const readIds = new Set(reads.flatMap(row => row.evidenceIds));
  const searchIds = new Set(searches.flatMap(row => row.evidenceIds));
  const inventory = history.find(row => row.operation === "list" && row.request.path === "" && !row.result.error);
  return {
    grantId,
    inventoryCall: inventory?.call,
    candidateCount: inventory?.result.entries?.length,
    reads: reads.map(row => ({ call: row.call, path: row.request.path, evidenceIds: row.evidenceIds.filter(id => currentIds.has(id)),
      ...(row.result.error ? { error: row.result.error.code } : {}), truncated: Boolean(row.result.truncated) })),
    searches: searches.map(row => ({ call: row.call, term: row.request.query, evidenceIds: row.evidenceIds,
      ...(row.result.error ? { error: row.result.error.code } : {}), truncated: Boolean(row.result.truncated) })),
    targets: targets.map(target => ({
      ...target,
      readEvidenceIds: currentEvidence.filter(item => readIds.has(item.id) && projectPassageMatches(item, target.term)).map(item => item.id),
      searchEvidenceIds: currentEvidence.filter(item => searchIds.has(item.id) && projectPassageMatches(item, target.term)).map(item => item.id),
    })),
  };
}

export function projectPassageMatches(item: UnderstandingEvidence, term: string) {
  return item.excerpt.toLowerCase().includes(term.toLowerCase());
}

export function investigationSnapshot(store: ProjectStore, activeEvidence: readonly UnderstandingEvidence[], latestRequest: string) {
  const history = observations(store), activeIds = new Set(activeEvidence.map(e => e.id));
  const lastFocus = turnJournal(store).filter(value => (value as {kind?: string} | null)?.kind === "project_investigation_focus").at(-1) as { focus?: unknown } | undefined;
  const focus = ProjectUnderstandingTaskDecisionSchema.options[0].shape.focus.safeParse(lastFocus?.focus);
  const evidenceIds = new Set(history.flatMap(row => row.evidenceIds.filter(id => activeIds.has(id))));
  const checkpoint = store.task.project.checkpoint;
  return {
    objective: store.task.objective,
    latestRequest,
    turn: store.task.project.turnCount,
    previousFocus: focus.success ? focus.data : undefined,
    observations: {
      completedReads: history.filter(row => !row.result.error).length,
      failedReads: history.filter(row => Boolean(row.result.error)).length,
      boundedReads: history.filter(row => row.result.truncated).length,
      reusedObservations: turnJournal(store).filter(value => (value as {kind?: string} | null)?.kind === "project_observation_reuse").length,
      turnEvidenceIds: [...evidenceIds],
      activeEvidenceCount: activeIds.size,
    },
    closing: { stopReason: checkpoint?.stopReason, deferredSteps: checkpoint?.deferredSteps ?? 0, reserve: checkpoint?.closingReserve },
  };
}

/** Reuse an exact, successful, complete same-turn observation only. No search
 * or explicit page is cached, and source-version checks still run before model
 * dispatch and confirmation. A reused observation is never a new tool call. */
export function reusableProjectObservation(store: ProjectStore, request: Request, activeEvidence: readonly UnderstandingEvidence[]): Observation | undefined {
  // Legacy in-flight checkpoints keep their original execution semantics.
  if (store.projectState?.investigationStart === undefined || !["list", "read"].includes(request.operation)) return;
  if (request.grantId !== "conversation" && !store.task.project.grants.some(grant => grant.id === request.grantId && !grant.revokedAt)) return;
  const evidenceIds = new Set(activeEvidence.map(item => item.id));
  const matched = observations(store).reverse().find(row => digest(row.request) === digest(request));
  if (!matched || matched.result.error || matched.result.truncated !== false) return;
  if (request.operation === "list") return Array.isArray(matched.result.entries) ? matched : undefined;
  return matched.evidenceIds.length && matched.evidenceIds.every(id => evidenceIds.has(id)) ? matched : undefined;
}
