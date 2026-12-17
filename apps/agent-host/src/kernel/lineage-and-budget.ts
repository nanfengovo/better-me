import {
  CareerTaskBudgetSchema,
  isCareerTask,
  TaskRootScopeKeySchema,
  TaskScopeAssociationRequestSchema,
  type AgentTask,
  type CareerTaskBudget,
  type LegacyTaskScopeCandidate,
  type StudioCommitteeTask,
  type TaskScopeAssociation,
  type TaskScopeAssociationRequest,
} from "@better-me/agent-contracts";
import type { AccountModelBudget } from "../tasks/account-dispatch.js";
import { digest } from "../tasks/evidence.js";
import { redactCareerSources } from "./career-source-access.js";
import {
  availableBudget,
  decisionBudgetShortfall,
  decisionTimeEstimate,
  pagedDecisionPlan,
  protectedBudget,
  type BudgetShortfall,
  type ClosingReservation,
  type DecisionLoopKind,
} from "./budget-controller.js";
import {
  checkRevision,
  date,
  event,
  fail,
  hold,
  nextAction,
  projectStore,
  stage,
  type AnyStore,
  type CareerTaskAccess,
  type Store,
} from "./kernel-helpers.js";
import { projectPrivate } from "./project-understanding.js";
import type { TaskJournalStore } from "./task-journal-store.js";
import type { TaskRunLifecycle } from "./task-run-lifecycle.js";
import type { TaskScopeAssociations } from "./task-scope-associations.js";

const MAX_ROOT_HISTORICAL_MEMBERS = 10_000;
const MAX_ROOT_CONCURRENT_RUNNING = 16;

export interface RootLineageState {
  root: AnyStore;
  members: Map<string, AnyStore>;
  scope: string | undefined;
  ledger: {
    rootTaskId: string;
    budget: CareerTaskBudget;
    usage: { modelCalls: number; toolCalls: number; activeMs: number };
    memberCount: number;
  };
}

export class TaskLineageAndBudgetController {
  private rootLineageMemo?: Map<string, { root: AnyStore; members: Map<string, AnyStore>; scope: string | undefined }>;

  constructor(
    private readonly deps: {
      ownerId: string;
      scopes: TaskScopeAssociations;
      taskJournal: TaskJournalStore;
      accountBudget?: AccountModelBudget;
      getLifecycle: () => TaskRunLifecycle;
      loadAny: (id: string, mode?: "recover" | "inspect") => Promise<AnyStore>;
      assertAccess: (access?: CareerTaskAccess) => Promise<void>;
    },
  ) {}

  // A cancelled lease can release its runtime before an uncooperative provider
  // settles. Keep each executor generation charged until its own promise ends.
  private readonly executing = new Map<string, Set<number>>();

  async trackExecution(id: string, generation: number, execute: () => Promise<void>): Promise<void> {
    const generations = this.executing.get(id) ?? new Set<number>();
    this.executing.set(id, generations);
    generations.add(generation);
    try {
      await execute();
    } finally {
      generations.delete(generation);
      if (!generations.size) this.executing.delete(id);
    }
  }

  private assertRunCapacity(members: Map<string, AnyStore>): void {
    let occupied = 0;
    for (const member of members.values()) {
      const generations = this.executing.get(member.task.id);
      occupied += generations?.size ?? 0;
      // The writer commits running before launch. Count that reservation once,
      // including a replacement whose cancelled predecessor is still draining.
      if (member.task.status === "running" && !generations?.has(member.runGeneration)) occupied++;
      if (occupied >= MAX_ROOT_CONCURRENT_RUNNING) fail("root_task_capacity", 422);
    }
  }

  // A verification-only step consumes a run slot but has no model admission.
  async checkRunCapacity(s: AnyStore): Promise<void> {
    const { members } = await this.rootState(s);
    this.assertRunCapacity(members);
  }

  beginAtomicScope(): void {
    this.rootLineageMemo = new Map();
  }

  endAtomicScope(): void {
    this.rootLineageMemo = undefined;
  }

  clearMemo(): void {
    this.rootLineageMemo?.clear();
  }

  /**
   * Called only under the owner writer lock. Durable per-task charges are the single
   * journal; derive totals instead of maintaining a second crash-inconsistent counter.
   */
  async rootState(current: AnyStore): Promise<RootLineageState> {
    const rootId = current.task.rootTaskId ?? current.task.id;
    let cached = this.rootLineageMemo?.get(rootId);
    let root: AnyStore;
    let members: Map<string, AnyStore>;
    let scope: string | undefined;
    if (cached) {
      members = cached.members;
      members.set(current.task.id, current);
      if (current.task.id === rootId) cached.root = current;
      root = cached.root;
      scope = cached.scope;
    } else {
      root = rootId === current.task.id ? current : await this.deps.loadAny(rootId);
      const associations = await this.deps.scopes.read();
      scope = this.deps.scopes.scope(root.task, associations);
      if (root.task.parentTaskId || (root.task.rootTaskId ?? root.task.id) !== rootId) {
        fail("invalid_task_lineage", 503);
      }
      members = new Map<string, AnyStore>([
        [rootId, root],
        [current.task.id, current],
      ]);
      for (const memberId of await this.deps.taskJournal.members(rootId)) {
        if (members.has(memberId)) continue;
        const member = await this.deps.loadAny(memberId);
        if ((member.task.rootTaskId ?? member.task.id) !== rootId) fail("invalid_task_lineage", 503);
        members.set(memberId, member);
      }
      // Validate each edge once, including branches disconnected from current.
      // Only a completed path can terminate a later walk. A back edge on the
      // current path still indicates a cycle, regardless of iteration order.
      const verified = new Set([rootId]);
      for (const member of members.values()) {
        if (this.deps.scopes.scope(member.task, associations) !== scope) fail("invalid_task_lineage", 503);
        if (verified.has(member.task.id)) continue;
        const path = new Set<string>();
        let ancestor = member;
        while (!verified.has(ancestor.task.id)) {
          const parentId = ancestor.task.parentTaskId;
          const parent = parentId && members.get(parentId);
          if (!parent || path.has(ancestor.task.id)) fail("invalid_task_lineage", 503);
          path.add(ancestor.task.id);
          ancestor = parent;
        }
        for (const id of path) verified.add(id);
      }
      cached = { root, members, scope };
      this.rootLineageMemo?.set(rootId, cached);
    }
    const usage = { modelCalls: 0, toolCalls: 0, activeMs: 0 };
    const time = Date.now();
    for (const member of members.values()) {
      usage.modelCalls += member.task.usage.modelCalls;
      usage.toolCalls += member.task.usage.toolCalls;
      usage.activeMs +=
        member.task.usage.activeMs + (member.lastActiveAt === undefined ? 0 : Math.max(0, time - member.lastActiveAt));
    }
    return {
      root,
      members,
      scope,
      ledger: {
        rootTaskId: rootId,
        budget: structuredClone(root.task.budget),
        usage,
        memberCount: members.size,
      },
    };
  }

  // Only read-only detail projections use this cache. Admission, recovery and
  // charging always recompute from the journals, including their active clocks.
  private readonly detailLedgers = new Map<string, Pick<RootLineageState, "ledger" | "scope"> & {
    revision: string;
    associations: Awaited<ReturnType<TaskScopeAssociations["read"]>>;
  }>();

  async detail(s: AnyStore) {
    if (s.task.kind !== "free_chat" || s.task.status === "running") return this.view(s);
    const root = s.task.rootTaskId ?? s.task.id;
    const revision = await this.deps.taskJournal.settledChatRevision(root);
    if (!revision) return this.view(s);
    const associations = await this.deps.scopes.read();
    const cached = this.detailLedgers.get(root);
    if (cached?.revision === revision && cached.associations === associations) return this.view(s, cached);
    const { ledger, scope } = await this.rootState(s);
    this.detailLedgers.set(root, { revision, associations, ledger, scope });
    if (this.detailLedgers.size > 128) this.detailLedgers.delete(this.detailLedgers.keys().next().value!);
    return this.view(s, { ledger, scope });
  }

  async view<T extends AgentTask>(s: Store<T>, root?: Pick<RootLineageState, "ledger" | "scope">): Promise<T> {
    const { ledger, scope } = root ?? (await this.rootState(s));
    const view = structuredClone({
      ...s.task,
      rootTaskId: ledger.rootTaskId,
      ...(scope ? { rootScopeKey: scope } : {}),
      budget: ledger.budget,
      rootLedger: ledger,
    });
    if (isCareerTask(view)) redactCareerSources(view);
    return view;
  }

  async lineage(
    id: string,
    parentId: string | undefined,
    requestedBudget?: CareerTaskBudget,
    rootScopeKey?: string,
    preparationOnly = false,
  ) {
    if (rootScopeKey) {
      const associations = await this.deps.scopes.read();
      const existing = await this.scopedRoots(rootScopeKey);
      if (parentId) {
        const parent = await this.deps.loadAny(parentId);
        if (
          this.deps.scopes.scope(parent.task, associations) !== rootScopeKey ||
          (existing && (parent.task.rootTaskId ?? parent.task.id) !== existing)
        ) {
          fail("root_scope_changed");
        }
      } else {
        parentId = existing;
      }
    }
    if (!parentId) return { rootTaskId: id, ...(rootScopeKey ? { rootScopeKey } : {}) };
    const parent = await this.deps.loadAny(parentId);
    const { root, members, ledger, scope } = await this.rootState(parent);
    if (preparationOnly) {
      let ancestor = parent;
      while (ancestor.task.parentTaskId) {
        ancestor = members.get(ancestor.task.parentTaskId)!;
        if (ancestor.task.status === "revoked") fail("root_task_revoked", 403);
      }
    } else {
      await this.checkRoot(parent);
    }
    if (members.size >= MAX_ROOT_HISTORICAL_MEMBERS) fail("root_task_capacity", 422);
    this.assertRunCapacity(members);
    if (root.task.status === "revoked" || parent.task.status === "revoked") fail("root_task_revoked", 403);
    if (requestedBudget && digest(requestedBudget) !== digest(root.task.budget)) {
      fail("child_budget_must_inherit_root");
    }
    if (!preparationOnly) nextAction({ budget: ledger.budget, usage: ledger.usage });
    return {
      rootTaskId: root.task.id,
      parentTaskId: parentId,
      ...(scope ? { rootScopeKey: scope } : {}),
      budget: structuredClone(root.task.budget),
    };
  }

  async scopedRoots(rootScopeKey: string, mode: "recover" | "inspect" = "recover"): Promise<string | undefined> {
    const associations = await this.deps.scopes.read();
    const roots = new Set<string>();
    const ids = new Set(await this.deps.taskJournal.scoped(rootScopeKey));
    for (const association of associations.associations.filter((item) => item.rootScopeKey === rootScopeKey)) {
      ids.add(association.rootTaskId);
      for (const id of await this.deps.taskJournal.members(association.rootTaskId)) ids.add(id);
    }
    for (const id of ids) {
      const stored = await this.deps.loadAny(id, mode);
      if (this.deps.scopes.scope(stored.task, associations) === rootScopeKey) {
        roots.add(stored.task.rootTaskId ?? stored.task.id);
      }
    }
    if (roots.size > 1) fail("root_scope_ambiguous", 503);
    return [...roots][0];
  }

  async inspectWorkspaceBinding(scope: string, access: CareerTaskAccess) {
    const rootScopeKey = TaskRootScopeKeySchema.parse(scope);
    await this.deps.assertAccess(access);
    const rootId = await this.scopedRoots(rootScopeKey, "inspect");
    const root = rootId ? (await this.deps.loadAny(rootId, "inspect")).task : undefined;
    if (
      root &&
      (root.parentTaskId ||
        (root.rootTaskId ?? root.id) !== root.id ||
        this.deps.scopes.scope(root, await this.deps.scopes.read()) !== rootScopeKey)
    ) {
      fail("invalid_task_lineage", 503);
    }
    await this.deps.assertAccess(access);
    return { ownerId: this.deps.ownerId, rootScopeKey, binding: root?.runtimeBinding ?? null };
  }

  private async legacyCandidate(
    current: AnyStore,
    rootScopeKey: string,
    existingRootTaskId?: string,
  ): Promise<LegacyTaskScopeCandidate> {
    const state = await this.rootState(current);
    const { root, members, ledger } = state;
    if (root.task.id !== current.task.id || state.scope !== undefined) fail("legacy_root_scope_required");
    const lifecycle = this.deps.getLifecycle();
    const blockedBy = existingRootTaskId
      ? "root_scope_occupied"
      : [...members.values()].some((member) => member.task.status === "revoked")
        ? "root_task_revoked"
        : [...members.values()].some((member) => lifecycle.has(member.task.id) || member.task.status === "running")
          ? "pause_before_scope_association"
          : undefined;
    const previewToken = blockedBy
      ? undefined
      : digest({
          ownerId: this.deps.ownerId,
          rootScopeKey,
          members: [...members.values()].sort((a, b) => a.task.id.localeCompare(b.task.id)),
        });
    return {
      rootTaskId: root.task.id,
      objective: root.task.objective,
      workspaceKey: root.task.workspaceKey,
      status: root.task.status,
      updatedAt: root.task.updatedAt,
      runtimeBinding: root.task.runtimeBinding,
      ledger,
      ...(blockedBy ? { blockedBy } : {}),
      ...(previewToken ? { previewToken } : {}),
    };
  }

  async previewLegacyScopesInAtomic(rootScopeKey: string, access?: CareerTaskAccess) {
    await this.deps.assertAccess(access);
    const existingRootTaskId = await this.scopedRoots(rootScopeKey);
    const associations = await this.deps.scopes.read();
    const candidates: LegacyTaskScopeCandidate[] = [];
    for (const id of await this.deps.taskJournal.legacyRoots()) {
      const stored = await this.deps.loadAny(id);
      if (
        !stored.task.parentTaskId &&
        (stored.task.rootTaskId ?? stored.task.id) === stored.task.id &&
        this.deps.scopes.scope(stored.task, associations) === undefined
      ) {
        candidates.push(await this.legacyCandidate(stored, rootScopeKey, existingRootTaskId));
      }
    }
    await this.deps.assertAccess(access);
    return {
      ownerId: this.deps.ownerId,
      rootScopeKey,
      ...(existingRootTaskId ? { existingRootTaskId } : {}),
      candidates: candidates.sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.rootTaskId.localeCompare(b.rootTaskId),
      ),
    };
  }

  async associateLegacyScopeInAtomic(
    id: string,
    data: TaskScopeAssociationRequest,
    access?: CareerTaskAccess,
  ): Promise<{ association: TaskScopeAssociation; task: AgentTask }> {
    const parsed = TaskScopeAssociationRequestSchema.parse(data);
    await this.deps.assertAccess(access);
    const registry = await this.deps.scopes.read();
    const saved = registry.associations.find((item) => item.rootTaskId === id);
    if (saved) {
      if (saved.rootScopeKey !== parsed.rootScopeKey || saved.previewToken !== parsed.previewToken) {
        fail("task_scope_already_associated");
      }
      const task = await this.view(await this.deps.loadAny(id));
      await this.deps.assertAccess(access);
      return { association: saved, task };
    }
    const current = await this.deps.loadAny(id);
    const candidate = await this.legacyCandidate(
      current,
      parsed.rootScopeKey,
      await this.scopedRoots(parsed.rootScopeKey),
    );
    if (candidate.blockedBy) fail(candidate.blockedBy, candidate.blockedBy === "root_task_revoked" ? 403 : 409);
    if (candidate.previewToken !== parsed.previewToken) fail("scope_association_preview_changed");
    const { members } = await this.rootState(current);
    if (members.size > MAX_ROOT_HISTORICAL_MEMBERS) fail("root_task_capacity", 422);
    const association: TaskScopeAssociation = {
      ownerId: this.deps.ownerId,
      rootTaskId: id,
      rootScopeKey: parsed.rootScopeKey,
      previewToken: parsed.previewToken,
      associatedAt: date(),
      memberIds: [...members.keys()].sort(),
      effect: "records_and_usage_only",
    };
    await this.deps.assertAccess(access);
    await this.deps.scopes.append(registry, association);
    this.clearMemo();
    return { association, task: await this.view(current) };
  }

  // Called only for project references after the chat lease and root have
  // been checked. Check distinct ancestors without re-summing the entire
  // ledger for every selected project in this same atomic operation.
  async checkProjectRoot(s: AnyStore) {
    const cached = this.rootLineageMemo?.get(s.task.rootTaskId ?? s.task.id);
    if (!cached || !cached.members.has(s.task.id)) return this.checkRoot(s);
    this.assertAncestors(s, cached.members);
  }

  private assertAncestors(s: AnyStore, members: Map<string, AnyStore>) {
    let ancestor = s;
    while (ancestor.task.parentTaskId) {
      const parent = members.get(ancestor.task.parentTaskId);
      if (!parent) fail("invalid_task_lineage", 503);
      if (parent.task.status === "revoked") fail("root_task_revoked", 403);
      ancestor = parent;
    }
  }

  async checkRoot(s: AnyStore, runtimeHash?: string, admission = false): Promise<RootLineageState> {
    const state = await this.rootState(s);
    this.assertAncestors(s, state.members);
    if (runtimeHash && s.runtimeHash && s.runtimeHash !== runtimeHash) {
      fail("runtime_authorization_changed_new_task_required");
    }
    if (
      runtimeHash &&
      [...state.members.values()].some(
        (member) =>
          member.runtimeHash &&
          member.runtimeHash !== runtimeHash &&
          JSON.stringify(member.task.runtimeBinding) === JSON.stringify(s.task.runtimeBinding),
      )
    ) {
      fail("root_runtime_authorization_changed");
    }
    s.task.budget = state.ledger.budget;
    if (admission) {
      this.assertRunCapacity(state.members);
      nextAction({ budget: state.ledger.budget, usage: state.ledger.usage });
      if (
        availableBudget(state.ledger.budget, state.ledger.usage, protectedBudget(state.members.values(), s.task.id))
          .modelCalls < 1
      ) {
        fail("model_call_budget");
      }
    } else if (state.ledger.usage.activeMs >= state.ledger.budget.maxActiveMs) {
      fail("active_time_budget");
    }
    return state;
  }

  async reserve(s: AnyStore, kind: "model" | "tool"): Promise<void> {
    const available = await this.available(s);
    if (kind === "model" && available.modelCalls < 1) fail("model_call_budget");
    if (kind === "tool" && available.toolCalls < 1) fail("tool_call_budget");
    if (kind === "model") await this.deps.accountBudget?.assertAvailable(s.accountClosingId);
    if (kind === "tool") await this.deps.accountBudget?.reserveTool(s.accountClosingId);
    s.task.usage[kind === "model" ? "modelCalls" : "toolCalls"]++;
    if (s.careerClosingReserve) {
      const key = kind === "model" ? "modelCalls" : "toolCalls";
      s.careerClosingReserve[key] = Math.max(0, s.careerClosingReserve[key] - 1);
    }
    if (s.task.kind === "project_understanding" && s.task.project.checkpoint) {
      const checkpoint = s.task.project.checkpoint;
      const key = kind === "model" ? "modelCalls" : "toolCalls";
      if (checkpoint.closingReserve) checkpoint.closingReserve[key] = Math.max(0, checkpoint.closingReserve[key] - 1);
      if (kind === "tool") checkpoint.used = s.task.usage.toolCalls - projectPrivate(projectStore(s)).turnToolStart;
    }
  }

  async available(s: AnyStore) {
    const { ledger, members } = await this.checkRoot(s);
    return {
      ...availableBudget(ledger.budget, ledger.usage, protectedBudget(members.values(), s.task.id)),
      rootLedger: ledger,
    };
  }

  async effectiveAvailable(s: AnyStore) {
    const root = await this.available(s);
    const account = await this.deps.accountBudget?.available(s.accountClosingId);
    return {
      ...root,
      modelCalls: Math.min(root.modelCalls, account?.remainingCalls ?? Infinity),
      toolCalls: Math.min(root.toolCalls, account?.remainingToolCalls ?? Infinity),
      account,
    };
  }

  async holdAccountResources(s: AnyStore, slots: ClosingReservation): Promise<void> {
    if (s.accountClosingId) await this.deps.accountBudget?.holdClosing(s.accountClosingId, slots);
  }

  async holdDecisionResources(s: AnyStore, slots: ClosingReservation): Promise<void> {
    await this.holdAccountResources(s, slots);
    s.careerClosingReserve = slots;
  }

  decisionBudgetCode(
    available: Awaited<ReturnType<TaskLineageAndBudgetController["effectiveAvailable"]>>,
    missing: BudgetShortfall,
    cost: ClosingReservation,
  ): string {
    return missing === "model"
      ? (available.account?.remainingCalls ?? Infinity) < cost.modelCalls
        ? "account_model_budget_exhausted"
        : "model_call_budget"
      : missing === "tool"
        ? (available.account?.remainingToolCalls ?? Infinity) < cost.toolCalls
          ? "account_tool_budget_exhausted"
          : "tool_call_budget"
        : "active_time_budget_estimate";
  }

  async planPagedDecision(s: AnyStore, kind: DecisionLoopKind) {
    const available = await this.effectiveAvailable(s);
    const plan = pagedDecisionPlan(available, decisionTimeEstimate(s.recent, kind));
    if (plan.missing) fail(this.decisionBudgetCode(available, plan.missing, { modelCalls: 1, toolCalls: 0 }));
    await this.holdDecisionResources(s, plan.reserve);
    return plan.hint;
  }

  async planCommitteeDecision(
    s: Store<StudioCommitteeTask>,
    minimum: ClosingReservation,
    withExploration?: ClosingReservation,
  ) {
    const available = await this.effectiveAvailable(s);
    const estimate = decisionTimeEstimate(s.recent, "studio_committee");
    const missing = decisionBudgetShortfall(available, minimum, estimate);
    if (missing) {
      const error = this.decisionBudgetCode(available, missing, minimum);
      const activeMs = estimate === undefined ? undefined : minimum.modelCalls * estimate;
      s.task.budgetRequirement = {
        required: { ...minimum, ...(activeMs !== undefined ? { activeMs } : {}) },
        remaining: { modelCalls: available.modelCalls, toolCalls: available.toolCalls, activeMs: available.activeMs },
      };
      event(s.task, "budget", "Committee paused before the next admission. Remaining limits cannot cover all mandatory stages and source checks.");
      return { available, estimate, explore: false, error };
    }
    delete s.task.budgetRequirement;
    const explore = withExploration !== undefined && !decisionBudgetShortfall(available, withExploration, estimate);
    await this.holdDecisionResources(s, explore ? withExploration! : minimum);
    return { available, estimate, explore };
  }

  async planPagedRead(s: AnyStore, kind: DecisionLoopKind, request: unknown): Promise<"read" | "retry" | "stop"> {
    const available = await this.effectiveAvailable(s);
    const estimate = decisionTimeEstimate(s.recent, kind);
    const cost = { modelCalls: 1, toolCalls: 1 };
    const missing = decisionBudgetShortfall(available, cost, estimate);
    if (!missing) {
      await this.holdDecisionResources(s, cost);
      await this.reserve(s, "tool");
      return "read";
    }
    const code = this.decisionBudgetCode(available, missing, cost);
    const tag = `${kind}_read_deferred`;
    const alreadyDeferred = s.recent.some((row) => {
      const prior = row as { kind?: string; runGeneration?: number } | null;
      return prior?.kind === tag && prior?.runGeneration === s.runGeneration;
    });
    s.recent.push({ kind: tag, request, code, runGeneration: s.runGeneration });
    event(
      s.task,
      "budget",
      `Evidence page deferred before tool admission (${code}); retained the exact request and all prior observations.`,
    );
    if (missing === "tool" && !alreadyDeferred && !decisionBudgetShortfall(available, { modelCalls: 1, toolCalls: 0 }, estimate)) {
      await this.holdDecisionResources(s, { modelCalls: 1, toolCalls: 0 });
      return "retry";
    }
    hold(s, "budget_exhausted", code);
    event(s.task, "stopped", code);
    return "stop";
  }

  async adjustRootBudget(s: AnyStore, id: string, revision: number, budget: CareerTaskBudget): Promise<void> {
    const next = CareerTaskBudgetSchema.parse(budget);
    checkRevision(s, revision);
    const { root, members, ledger } = await this.rootState(s);
    if (root.task.id !== id) fail("adjust_root_budget_only");
    const lifecycle = this.deps.getLifecycle();
    if (s.task.status === "revoked" || [...members.keys()].some((memberId) => lifecycle.has(memberId))) {
      fail("pause_before_adjusting_budget");
    }
    for (const [key, used] of [
      ["maxModelCalls", "modelCalls"],
      ["maxToolCalls", "toolCalls"],
      ["maxActiveMs", "activeMs"],
    ] as const) {
      if (next[key] < ledger.usage[used]) fail("budget_below_usage");
    }
    s.task.budget = next;
    if (s.task.kind === "project_understanding" && s.task.project.confirmation) {
      delete s.task.project.confirmation;
      stage(s.task, "awaiting_review");
    }
    event(
      s.task,
      "budget",
      "User explicitly set root-wide ceilings. All descendant usage retained; no child receives a fresh budget. A changed project revision requires fresh human confirmation.",
    );
  }
}
