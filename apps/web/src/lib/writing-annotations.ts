import { writingTargetKey, type WritingNote, type WritingSource } from "./resume-copilot";

export const WRITING_ANNOTATION_TONES = ["blue", "violet", "teal", "amber", "rose", "cyan"] as const;
export type WritingAnnotation = { id: string; number: number; tone: typeof WRITING_ANNOTATION_TONES[number]; source: WritingSource };

function writingFieldKey(source: WritingSource): string {
  return source.targetRef.kind === "claim_text"
    ? `claim_text:${source.targetRef.experienceId}:${source.targetRef.claimId}`
    : source.targetRef.kind;
}

/** Stable semantic identity for a writing source, independent of fallback locale duplication. */
export function writingSourceIdentity(source: WritingSource): string {
  const quote = source.quote;
  return JSON.stringify([writingFieldKey(source), source.text, quote ? [quote.start, quote.end, quote.exact] : null]);
}

function writingNoteDedupeKey(note: WritingNote): string {
  return JSON.stringify([writingSourceIdentity(note.source), note.issue.kind]);
}

function notePriority(note: WritingNote, activeTargetKeys: Set<string>): number {
  let score = 0;
  if (activeTargetKeys.has(writingTargetKey(note.source.targetRef))) score += 4;
  if (note.answer.trim() || note.proposedText || note.questions?.length) score += 2;
  return score;
}

/** Deduplicate open notes that point to the exact same field, text, quote, and issue (e.g. untranslated locale fallbacks). */
export function deduplicateWritingNotes(notes: WritingNote[], sources: WritingSource[] = []): WritingNote[] {
  const activeTargetKeys = new Set(sources.map(source => writingTargetKey(source.targetRef)));
  const dismissedAt = new Map<string, number>();
  for (const note of notes) {
    if (note.state !== "dismissed") continue;
    const key = writingNoteDedupeKey(note);
    const prev = dismissedAt.get(key) ?? -Infinity;
    if (note.updatedAt > prev) dismissedAt.set(key, note.updatedAt);
  }

  const bestOpenByKey = new Map<string, WritingNote>();
  for (const note of notes) {
    if (note.state !== "open") continue;
    const key = writingNoteDedupeKey(note);
    const dismissed = dismissedAt.get(key);
    if (dismissed !== undefined && dismissed >= note.updatedAt) continue;
    const existing = bestOpenByKey.get(key);
    if (!existing) {
      bestOpenByKey.set(key, note);
      continue;
    }
    const existingScore = notePriority(existing, activeTargetKeys);
    const candidateScore = notePriority(note, activeTargetKeys);
    if (candidateScore > existingScore || (candidateScore === existingScore && note.updatedAt > existing.updatedAt)) {
      bestOpenByKey.set(key, note);
    }
  }

  const emittedOpenKeys = new Set<string>();
  const result: WritingNote[] = [];
  for (const note of notes) {
    if (note.state !== "open") {
      result.push(note);
      continue;
    }
    const key = writingNoteDedupeKey(note);
    if (emittedOpenKeys.has(key)) continue;
    const winner = bestOpenByKey.get(key);
    if (!winner) continue;
    emittedOpenKeys.add(key);
    result.push(winner);
  }
  return result;
}

/** Color follows the source's document position, not the current page or random note ID.
 * Numbers disambiguate long documents and multiple quotes from the same source. */
export function writingAnnotations(notes: WritingNote[], sources: WritingSource[]): WritingAnnotation[] {
  const uniqueNotes = deduplicateWritingNotes(notes, sources);
  const positions = new Map(sources.map((source, index) => [writingTargetKey(source.targetRef), index]));
  const fieldPositions = new Map<string, number>();
  sources.forEach((source, index) => {
    const field = writingFieldKey(source);
    if (!fieldPositions.has(field)) fieldPositions.set(field, index);
  });
  return uniqueNotes.map((note, index) => ({
    id: note.id,
    number: index + 1,
    source: note.source,
    tone: WRITING_ANNOTATION_TONES[
      (positions.get(writingTargetKey(note.source.targetRef)) ?? fieldPositions.get(writingFieldKey(note.source)) ?? index)
      % WRITING_ANNOTATION_TONES.length
    ]!,
  }));
}

export function writingPreviewAnchor(source: WritingSource): string {
  return source.targetRef.kind === "claim_text" ? `claim:${source.targetRef.claimId}` : "profile:headline";
}
