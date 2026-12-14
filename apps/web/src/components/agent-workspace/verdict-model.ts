import type { CareerTask, CareerTaskEvent } from "@better-me/agent-contracts";

/** What happened to one resume statement in this run. */
export type Verdict = "pass" | "fail" | "kept" | "review" | "unread";

export type VerdictCell = {
  id: string;
  verdict: Verdict;
  patchId?: string;
  /** A failed check that a later rewrite fixed. The red mark stays so the history is not rewritten. */
  recovered?: boolean;
  original?: string;
  proposed?: string;
  reason?: string;
};

export type VerdictGrid = {
  cells: VerdictCell[];
  read: number;
  total: number;
  counts: Record<Verdict, number>;
};

export type ReviewState = { approved?: ReadonlySet<string>; keptOriginal?: ReadonlySet<string> };

const clip = (text: string, max = 140) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Latest reading progress the Host reported (statements read of statements in the resume). */
export function readingOf(events: readonly CareerTaskEvent[]): { covered: number; total: number } | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const reading = events[i]!.trace?.context?.budget?.reading;
    if (reading) return { covered: reading.covered, total: reading.total };
  }
}

/** Build one cell per statement: rewritten ones carry the semantic verdict,
 *  read-but-untouched ones are kept, the rest are unread. */
export function buildVerdictGrid(task: CareerTask, review: ReviewState = {}): VerdictGrid {
  const draft = task.draft;
  const cells: VerdictCell[] = [];
  const findings = draft?.semanticReview?.findings ?? [];
  const flagged = new Set(draft?.semanticReview?.flaggedPatchIds ?? []);
  const reviewed = draft?.semanticReview && draft.semanticReview.status !== "unavailable";
  // Earlier unsuccessful attempts: a rewrite was proposed for the field before and then replaced.
  const failedBefore = new Set<string>();
  for (const event of task.events) {
    const failedDigest = event.trace?.outcome === "failed" && event.trace.digest?.change;
    if (failedDigest) failedBefore.add(event.trace!.digest!.change!.before);
  }
  for (const patch of draft?.patches ?? []) {
    const own = findings.filter(item => item.patchId === patch.id);
    const bad = own.find(item => item.verdict === "not_supported" || item.verdict === "contradicted");
    const unchecked = own.some(item => item.verdict === "unchecked");
    const sentences = patch.sentences?.length ? patch.sentences.length : 1;
    const kept = review.keptOriginal?.has(patch.id);
    const verdict: Verdict = kept ? "kept"
      : bad ? "fail"
      : !reviewed || unchecked || (flagged.has(patch.id) && !review.approved?.has(patch.id)) ? "review"
      : "pass";
    for (let index = 0; index < sentences; index++) {
      const finding = own.find(item => item.sentenceIndex === index);
      const sentenceVerdict: Verdict = verdict === "kept" || verdict === "review" ? verdict
        : finding?.verdict === "not_supported" || finding?.verdict === "contradicted" ? "fail"
        : finding?.verdict === "unchecked" ? "review" : verdict === "fail" && !finding ? "review" : "pass";
      cells.push({
        id: `${patch.id}:${index}`, patchId: patch.id, verdict: sentenceVerdict,
        recovered: sentenceVerdict === "pass" && failedBefore.has(patch.originalText),
        original: clip(patch.originalText),
        proposed: clip(patch.sentences?.[index]?.text ?? patch.proposedText),
        reason: finding?.issues[0]?.claimText ?? finding?.reason ?? (bad ? undefined : undefined),
      });
    }
  }
  const reading = readingOf(task.events);
  const rewritten = cells.length;
  const covered = Math.max(reading?.covered ?? 0, rewritten);
  const total = Math.max(reading?.total ?? 0, covered);
  for (let i = 0; i < covered - rewritten; i++) cells.push({ id: `kept:${i}`, verdict: "kept" });
  for (let i = 0; i < total - covered; i++) cells.push({ id: `unread:${i}`, verdict: "unread" });
  const counts: Record<Verdict, number> = { pass: 0, fail: 0, kept: 0, review: 0, unread: 0 };
  for (const cell of cells) counts[cell.verdict]++;
  return { cells, read: covered, total, counts };
}
