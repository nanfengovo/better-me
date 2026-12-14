import { appliedMethod, methodReceipt, proposals } from "../kernel/investigation-method.js";
import { ChatInvestigationSchema, LearningPathSchema, type AgentChatContext, type LearningPath } from "@better-me/agent-contracts";
import { StudioArtifactStore, StudioError } from "../career-studio/storage.js";
import { observations } from "../kernel/chat-investigation-context.js";
import { isVerifiedGrowthPractice } from "../kernel/growth-practice.js";
import type { AnyStore } from "../kernel/kernel-helpers.js";
import { MemoryPreferences } from "../memory/memory-review.js";
import { digest } from "../tasks/evidence.js";

// This reader is a Host capability. Supply validated owner snapshots under the
// existing journal lease. Never accept an observation list from a chat client.
export type ReadJournal = (id: string) => Promise<Pick<AnyStore, "task" | "recent" | "grants" | "runtimeHash"> | undefined>;
export type ReviewScope = { rootScopeKey: string; goal: string };
type Sources = NonNullable<AgentChatContext["investigation"]>["projects"];
const kind = "investigation-review-v1";
type Pattern = keyof typeof proposals;
const patterns = Object.keys(proposals) as Pattern[];
type Receipt = {
  taskId: string; turn: number; request: string; sourceHashes: string[];
  repairs: Record<Pattern, number>; cited: boolean; limited: boolean; runtime: string; execution?: string; method?: string;
};
type Pair = { pattern: Pattern; control: string; trial: string; request: string; runtime: string };
type Watch = { sources: Sources; examples: Receipt[]; dismissed: Pattern[]; pair?: Pair; enabled?: boolean };
const key = (scope: ReviewScope) => digest([scope.rootScopeKey, scope.goal.trim()]);
const sourceKey = (rows: Sources) => digest(rows.map(row => [row.sessionId, row.revision, row.grantIds]));
const same = (a: unknown, b: unknown) => digest(a) === digest(b);
const incident = (r: Receipt) => digest([r.request, r.sourceHashes]);
const deny = (): never => { throw new StudioError("review_scope_changed"); };

/** Pull-only. No scheduler, notification, task execution or model calls.
 * The projection stores handles, counts and digests, never excerpts or answers. */
export class InvestigationLearning {
  constructor(private store: StudioArtifactStore, private read: ReadJournal) {}

  private async live(scope: ReviewScope, sources: Sources) {
    for (const ref of sources) {
      const row = await this.read(ref.sessionId);
      const task = row?.task;
      if (!row || task?.kind !== "project_understanding" || task.ownerId !== this.store.ownerId ||
        task.id !== ref.sessionId || task.rootScopeKey !== scope.rootScopeKey || task.status === "revoked" ||
        task.revision !== ref.revision || task.project.revision !== ref.revision || task.replay) return false;
      if (ref.grantIds.some(id => !row.grants.some(g => g.id === id && id.startsWith("grant_") &&
        !g.revokedAt && !g.purgedAt && !g.scope && (!g.provider || g.provider === "local") &&
        (!g.sourceKind || g.sourceKind === "local_directory") && (!g.readMode || g.readMode === "local")))) return false;
    }
    return true;
  }

  /** A one-message grant is not consent to track. This is a separate owner action. */
  async follow(scope: ReviewScope, input: Sources, consent: true) {
    if (consent !== true || !scope.goal.trim() || !scope.rootScopeKey) deny();
    const sources = ChatInvestigationSchema.shape.projects.parse(input);
    const old = this.store.get<Watch>(kind, key(scope));
    if (!await this.live(scope, sources)) deny();
    if (old && sourceKey(old.value.sources) === sourceKey(sources)) return;
    this.store.put<Watch>(kind, key(scope), old?.revision ?? 0, { sources, examples: [], dismissed: [] });
  }

  stop(scope: ReviewScope) {
    const old = this.store.get<Watch>(kind, key(scope));
    if (old?.value.sources.length) this.store.put<Watch>(kind, key(scope), old.revision, { sources: [], examples: [], dismissed: [] });
  }

  private async active(scope: ReviewScope) {
    const row = this.store.get<Watch>(kind, key(scope));
    if (row?.value.sources.length && await this.live(scope, row.value.sources) &&
        this.store.get(kind, row.id)?.revision === row.revision) return row;
  }

  private async sample(scope: ReviewScope, watch: Watch, id: string, ready = false): Promise<Receipt | undefined> {
    const row = await this.read(id);
    const task = row?.task;
    if (!row || task?.kind !== "free_chat" || task.id !== id || task.ownerId !== this.store.ownerId ||
      task.rootScopeKey !== scope.rootScopeKey || task.replay || task.runtimeBinding.location !== "local" ||
      (ready ? task.status !== "ready" : !["awaiting_answer", "failed", "budget_exhausted"].includes(task.status))) return;
    const context = task.conversation.context;
    const grant = context?.investigation;
    const message = task.conversation.messages.filter(m => m.role === "user").at(-1);
    if (!message || !grant || grant.messageId !== message.id || sourceKey(grant.projects) !== sourceKey(watch.sources)) return;
    // Trial arms must start independently from the same plain input, with no prior answers.
    if (ready && (task.turn !== 1 || task.usage.modelCalls || task.usage.toolCalls || task.conversation.messages.length !== 1 ||
      message.references?.length || message.attachments?.length || Object.keys(context!).some(k => k !== "investigation"))) return;
    const steps = observations(row.recent, task.turn);
    const repairs = { answer_repair: 0, tool_repair: 0 };
    for (const step of steps) if (step.warning) {
      const answer = step.choice.action === "answer" || step.choice.action === "ask";
      repairs[answer ? "answer_repair" : "tool_repair"]++;
    }
    const sourceHashes = [...new Set(steps.flatMap(step => step.evidence.map(e => e.hash)))].sort();
    const cited = !!task.reply?.meta?.localInvestigation && task.status === "awaiting_answer" &&
      sourceHashes.length > 0 && /\[S[1-9]\d*\]/u.test(task.reply.content);
    return { taskId: task.id, turn: task.turn, repairs, sourceHashes, cited, limited: steps.some(s => s.limited),
      request: digest(message.content.trim().normalize("NFKC").replace(/\s+/gu, " ")), runtime: digest([task.runtimeBinding, task.budget, grant.allowComputation === true]),
      method: appliedMethod(row.recent, task.turn, task.usage.modelCalls),
      ...(row.runtimeHash ? { execution: digest(row.runtimeHash) } : {}) };
  }

  /** Call after settlement. A replay or duplicate question on unchanged inputs is not a new example. */
  async observe(scope: ReviewScope, taskId: string) {
    const row = await this.active(scope);
    if (!row) return false;
    const watch = row.value;
    if ([watch.pair?.control, watch.pair?.trial].includes(taskId)) return false;
    const sample = await this.sample(scope, watch, taskId);
    if (!sample || !patterns.some(p => sample.repairs[p]) ||
      watch.examples.some(old => old.taskId === taskId || incident(old) === incident(sample))) return false;
    watch.examples = [sample, ...watch.examples].slice(0, 64);
    delete watch.pair;
    delete watch.enabled;
    this.store.put(kind, row.id, row.revision, watch);
    return true;
  }

  private async unchanged(scope: ReviewScope, watch: Watch) {
    for (const prior of watch.examples) {
      const current = await this.sample(scope, watch, prior.taskId);
      if (!current || !same(current, prior)) return false;
    }
    return true;
  }

  async review(scope: ReviewScope) {
    const row = await this.active(scope);
    if (!row || !await this.unchanged(scope, row.value) || this.store.get(kind, row.id)?.revision !== row.revision) return [];
    const watch = row.value;
    return patterns.flatMap(pattern => {
      const references = watch.examples.filter(e => e.repairs[pattern]).map(e => ({
        taskId: e.taskId, turn: e.turn, warnings: e.repairs[pattern], files: e.sourceHashes.length,
      }));
      return references.length && !watch.dismissed.includes(pattern)
        ? [{ pattern, suggestion: proposals[pattern], references }] : [];
    });
  }

  dismiss(scope: ReviewScope, pattern: Pattern) {
    const row = this.store.get<Watch>(kind, key(scope));
    if (!row || row.value.dismissed.includes(pattern)) return;
    row.value.dismissed.push(pattern);
    if (row.value.pair?.pattern === pattern) { delete row.value.pair; delete row.value.enabled; }
    this.store.put(kind, row.id, row.revision, row.value);
  }

  /** Freeze both IDs before either arm runs. Only the trial receives the method,
   * with no personal values, examples, file handles or expected answers. */
  async startComparison(scope: ReviewScope, pattern: Pattern, control: string, trial: string) {
    const row = await this.active(scope) ?? deny();
    const watch = row.value;
    if (!await this.unchanged(scope, watch) || control === trial || watch.pair || watch.dismissed.includes(pattern) ||
        !watch.examples.some(e => e.repairs[pattern])) deny();
    const a = await this.sample(scope, watch, control, true) ?? deny();
    const b = await this.sample(scope, watch, trial, true) ?? deny();
    if (a.request !== b.request || a.runtime !== b.runtime || watch.examples.some(e =>
      e.request === a.request || [trial, control].includes(e.taskId))) deny();
    watch.pair = { pattern, control, trial, request: a.request, runtime: a.runtime };
    this.store.put(kind, row.id, row.revision, watch);
    return { taskId: trial, instruction: proposals[pattern] };
  }

  private async evaluate(scope: ReviewScope, watch: Watch) {
    const pair = watch.pair;
    if (!pair || watch.dismissed.includes(pair.pattern) || !await this.unchanged(scope, watch)) return;
    const a = await this.sample(scope, watch, pair.control);
    const b = await this.sample(scope, watch, pair.trial);
    if (!a || !b || a.method !== methodReceipt(pair.control) ||
        b.method !== methodReceipt(pair.trial, proposals[pair.pattern]) ||
        !a.execution || a.execution !== b.execution || [a,b].some(r => r.turn !== 1 || r.request !== pair.request || r.runtime !== pair.runtime) ||
        !a.sourceHashes.length || !same(a.sourceHashes, b.sourceHashes) ||
        watch.examples.some(e => e.sourceHashes.some(hash => a.sourceHashes.includes(hash)))) return;
    const before = a.repairs[pair.pattern], after = b.repairs[pair.pattern];
    const improved = a.cited && b.cited && !b.limited && before > after && patterns.every(p => b.repairs[p] <= a.repairs[p]);
    return { pattern: pair.pattern, control: pair.control, trial: pair.trial, before, after, improved };
  }

  async comparison(scope: ReviewScope) {
    const row = await this.active(scope);
    if (!row) return;
    const result = await this.evaluate(scope, row.value);
    if (this.store.get(kind, row.id)?.revision === row.revision) return result;
  }

  async setMethod(scope: ReviewScope, enabled: boolean) {
    const row = this.store.get<Watch>(kind, key(scope)) ?? deny();
    if (enabled && !(await this.comparison(scope))?.improved) deny();
    if (Boolean(row.value.enabled) !== enabled) this.store.put(kind, row.id, row.revision, { ...row.value, enabled });
  }

  /** For a caller-selected local task. Never put personal context into method validation. */
  async context(scope: ReviewScope, destinationId: string, use: { personal?: boolean; method?: boolean } = {}) {
    const empty = { personal: [], method: undefined };
    if (!use.personal && !use.method) return empty;
    const target = (await this.read(destinationId))?.task;
    if (target?.kind !== "free_chat" || target.id !== destinationId || target.status !== "ready" ||
        target.ownerId !== this.store.ownerId || target.rootScopeKey !== scope.rootScopeKey ||
        target.runtimeBinding.location !== "local" || target.replay) return empty;
    const row = use.method ? this.store.get<Watch>(kind, key(scope)) : undefined;
    const sources = target.conversation.context?.investigation?.projects;
    const proof = row?.value.enabled && sources && sourceKey(sources) === sourceKey(row.value.sources)
      ? await this.comparison(scope) : undefined;
    return {
      personal: use.personal ? new MemoryPreferences(this.store).current().filter(p => p.topic === "role") : [],
      method: proof?.improved && this.store.get(kind, key(scope))?.revision === row?.revision ? proposals[proof.pattern] : undefined,
    };
  }
}

/** Consume the live LearningPaths view, which resolves the original attempts,
 * hint use, source status and actual verifier receipts. No semantic grading. */
export function transferEvidence(owner: string, path: LearningPath) {
  if (path.ownerId !== owner || path.sourceRevoked || !path.citation || !LearningPathSchema.safeParse(path).success) return;
  const attempt = path.attempts.at(-1);
  const task = attempt?.task;
  if (!attempt || !task || path.attempts.length < 2 || !attempt.independent || attempt.hints.length ||
      attempt.attribution !== "self_reported" || !attempt.decisionPassed || task.ownerId !== owner ||
      task.id !== attempt.taskId || task.workspaceKey !== path.id || task.status !== "completed" ||
      task.request.sourceHash !== path.citation.textHash || task.request.answer !== attempt.answer ||
      task.request.explanation !== attempt.explanation || task.practice.phase !== "verified" ||
      !task.practice.verification || !isVerifiedGrowthPractice(task.practice.verification)) return;
  const prior = path.attempts.slice(0,-1);
  if (prior.some(p => p.questionId === attempt.questionId || p.taskId === task.id)) return;
  const baseline = prior.find(p => p.task && p.submittedAt && p.task.ownerId === owner && p.task.workspaceKey === path.id &&
    (!p.independent || !p.decisionPassed || (p.task.practice.verification && !isVerifiedGrowthPractice(p.task.practice.verification))));
  if (!baseline) return;
  return { baseline: baseline.taskId, taskId: task.id, questionId: attempt.questionId,
    verificationHash: task.practice.verificationHash, independence: "self_reported_no_hint" as const };
}
