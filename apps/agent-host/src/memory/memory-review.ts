import type { CorrectionMemoryItem, MemoryPreferencesCommand, MemoryPreferenceRevision, MemoryReviewCommand, MemoryReviewView } from "@better-me/agent-contracts";
import type { StudioArtifactStore } from "../career-studio/storage.js";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { CareerTaskError, digest } from "../tasks/evidence.js";

const preferenceKey = "career-verified-preferences";
const reviewKey = "career-memory-review";
const id = "current";
export const memoryIdleMs = 180_000;
type PreferenceRevision = import("zod").infer<typeof MemoryPreferenceRevision>;

type SavedPreference = PreferenceRevision & { commandHash?: string };

function preferencesAt(history: SavedPreference[], effectiveAt: string, knownAt: string, includeHistory: boolean) {
  const effective = Date.parse(effectiveAt), known = Date.parse(knownAt);
  const latest = new Map<PreferenceRevision["topic"], { row: PreferenceRevision; time: number }>();
  const visible: PreferenceRevision[] = [];
  const times: number[] = [];
  for (const { topic, value, effectiveAt, recordedAt } of history) {
    if (Date.parse(recordedAt) > known) continue;
    const time = Date.parse(effectiveAt);
    const row = { topic, value, effectiveAt, recordedAt };
    if (includeHistory) {
      visible.push(row);
      times.push(time);
    }
    // History is append-only. For the same instant, the later commit wins.
    if (time <= effective && time >= (latest.get(topic)?.time ?? -Infinity)) latest.set(topic, { row, time });
  }
  const current = [...latest.values()].map(entry => entry.row).filter(row => row.value !== null);
  if (includeHistory) {
    const order = times.map((_, i) => i).sort((a, b) => times[a]! - times[b]! || a - b);
    const prior = new Map<PreferenceRevision["topic"], number>();
    for (const index of order) {
      const row = visible[index]!;
      const previous = prior.get(row.topic);
      if (previous !== undefined) visible[previous] = { ...visible[previous]!, validUntil: row.effectiveAt };
      prior.set(row.topic, index);
    }
  }
  return { current, history: visible };
}

export class MemoryPreferences {
  constructor(private readonly store: StudioArtifactStore) {}

  /** The dispatch path only needs currently effective values, never the whole timeline. */
  current(now = new Date().toISOString()) {
    return preferencesAt(this.store.get<SavedPreference[]>(preferenceKey, id)?.value ?? [], now, now, false).current;
  }

  command(input: MemoryPreferencesCommand, now = new Date().toISOString()) {
    const saved = this.store.get<SavedPreference[]>(preferenceKey, id);
    let revision = saved?.revision ?? 0;
    let history = saved?.value ?? [];
    if (input.action === "save") {
      if (input.value && containsGitEvidenceSecret(input.value)) throw new CareerTaskError("memory_preference_invalid", 422);
      const effectiveAt = input.effectiveAt ?? now;
      const commandHash = digest([input.expectedRevision, input.topic, input.value,
        input.effectiveAt === undefined ? null : Date.parse(input.effectiveAt)]);
      const previous = history.at(-1);
      const retry = revision === input.expectedRevision + 1 && previous?.commandHash === commandHash;
      if (revision !== input.expectedRevision && !retry) throw new CareerTaskError("task_memory_revision_conflict", 409);
      if (!retry) {
        if (history.length >= 500) throw new CareerTaskError("memory_preference_limit", 409);
        history = [...history, { topic: input.topic, value: input.value, effectiveAt, recordedAt: now, commandHash }];
        revision = this.store.put(preferenceKey, id, revision, history).revision;
      }
    }
    const effectiveAt = input.action === "read" ? input.effectiveAt ?? now : now;
    const knownAt = input.action === "read" ? input.knownAt ?? now : now;
    return { revision, effectiveAt, knownAt, ...preferencesAt(history, effectiveAt, knownAt, true) };
  }
}

/** Formatting variants of the same displayed measurement do not imply a new value. */
function reviewQuoteKey(item: CorrectionMemoryItem) {
  const quote = item.source!.quote.normalize("NFKC").replace(/\s+/gu, " ").trim();
  if (item.focus !== "metric") return quote;
  return quote.replace(/\b\d{1,3}(?:,\d{3})+(?=\D|$)/gu, value => value.replaceAll(",", ""));
}

export function suggestMemoryReview(items: CorrectionMemoryItem[]): MemoryReviewView["suggestions"] {
  const groups = new Map<string, CorrectionMemoryItem[]>();
  const suggestions: MemoryReviewView["suggestions"] = [];
  for (const item of items) {
    if (item.status !== "active") continue;
    if (!item.source?.target || !item.scope) {
      suggestions.push({ kind: "source_unavailable", references: [item.reference], scope: item.scope });
      continue;
    }
    const target = item.source.target;
    const quote = reviewQuoteKey(item);
    // Compare only a single changing measurement within the same statement.
    // Different responsibilities and measurement conditions can both be true.
    const measurements = quote.match(/\d+(?:[.,]\d+)*/gu);
    const context = item.focus === "metric" && measurements?.length === 1
      ? quote.replace(measurements[0]!, "{value}") : quote;
    const key = digest([item.scope.workspaceKey, item.scope.resumeId, target, item.focus, context]);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const duplicate = new Set(group.map(reviewQuoteKey)).size === 1;
    suggestions.push({ kind: duplicate ? "duplicate" : "possible_conflict", references: group.map(item => item.reference), scope: group[0]?.scope });
  }
  return suggestions;
}

type Review = Omit<MemoryReviewView, "revision">;
export class MemoryReview {
  constructor(private readonly store: StudioArtifactStore, private readonly inspect: () => Promise<CorrectionMemoryItem[]>) {}

  current(): MemoryReviewView {
    const row = this.store.get<Review>(reviewKey, id);
    return row ? { revision: row.revision, ...row.value } : { status: "ready", revision: 0, suggestions: [] };
  }

  defer(now = Date.now()): MemoryReviewView {
    const latest = this.current();
    const value: Review = { status: "waiting", dueAt: new Date(now + memoryIdleMs).toISOString(), suggestions: latest.suggestions };
    return { revision: this.store.put(reviewKey, id, latest.revision, value).revision, ...value };
  }

  publish(expectedRevision: number, suggestions: MemoryReviewView["suggestions"]) {
    const latest = this.current();
    if (latest.revision !== expectedRevision || latest.status === "reviewed" && digest(suggestions) === digest(latest.suggestions)) return latest;
    const value: Review = { status: "reviewed", suggestions };
    return { revision: this.store.put(reviewKey, id, latest.revision, value).revision, ...value };
  }

  async command(input: MemoryReviewCommand, assertAccess: () => Promise<void>, now = Date.now()): Promise<MemoryReviewView> {
    const latest = this.current();
    if (input.action === "schedule" && latest.status === "waiting") return latest;
    if (input.action === "cancel" && input.expectedRevision !== latest.revision) throw new CareerTaskError("task_memory_revision_conflict", 409);
    const due = latest.status === "waiting" && latest.dueAt && Date.parse(latest.dueAt) <= now;
    if (input.action === "read" && !due) return latest;
    let next: Review;
    if (input.action === "schedule") next = { status: "waiting", dueAt: new Date(now + memoryIdleMs).toISOString(), suggestions: latest.suggestions };
    else if (input.action === "cancel") next = { status: "cancelled", suggestions: latest.suggestions };
    else {
      const suggestions = suggestMemoryReview(await this.inspect());
      if (latest.status === "reviewed" && digest(suggestions) === digest(latest.suggestions)) return latest;
      next = { status: "reviewed", suggestions };
    }
    await assertAccess();
    return { revision: this.store.put(reviewKey, id, latest.revision, next).revision, ...next };
  }
}
