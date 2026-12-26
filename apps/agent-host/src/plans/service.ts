import path from "node:path";
import fs from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import {
  AgentPlanCommandSchema,
  AgentPlanCreateSchema,
  AgentPlanBundleSchema,
  GROWTH_GOAL_DOMAIN,
  GROWTH_GOAL_METRIC,
  type AgentPlanBundle,
  type AgentPlanCommand,
  type AgentPlanCreate,
  type LongTermPlan,
  type LongTermPlanSummary,
  type PlanMilestone,
  type PlanPreset,
  type PlanReplanEntry,
  type ShortTermAction,
  type ShortTermSprint,
} from "@better-me/agent-contracts";
import type { CareerTaskAccess } from "../kernel/service.js";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import {
  PLAN_PRESETS,
  applyEvidenceToPlan,
  compileShortTermSprint,
  evaluatePlanDrift,
  isoDay,
  isMilestoneSatisfied,
  recomputeSprintMetrics,
  summarizePlan,
} from "./compiler.js";

const nowIso = () => new Date().toISOString();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const makeId = (prefix: string) => `${prefix}_${randomBytes(8).toString("hex")}`;

type StoredRequestEntry = { hash: string; bundle: AgentPlanBundle; seq?: number };

type StoredPlanRecord = {
  schema: 1;
  ownerId: string;
  inputHash: string;
  createRequestId?: string;
  requestSeq?: number;
  bundle: AgentPlanBundle;
  requests: Record<string, StoredRequestEntry>;
};

const MAX_IDEMPOTENT_REQUESTS = 16;

export class AgentPlanError extends Error {
  constructor(readonly code: string, readonly status = 409) {
    super(code);
    this.name = "AgentPlanError";
  }
}

function fail(code: string, status = 409): never {
  throw new AgentPlanError(code, status);
}

function trimRequests(
  requests: Record<string, StoredRequestEntry>,
  pinnedKey?: string,
  limit = MAX_IDEMPOTENT_REQUESTS,
): Record<string, StoredRequestEntry> {
  const entries = Object.entries(requests);
  if (entries.length <= limit) return requests;
  const pinned = pinnedKey ? entries.find(([k]) => k === pinnedKey) : undefined;
  const others = entries
    .filter(([k]) => k !== pinnedKey)
    .sort((a, b) => (a[1].seq ?? 0) - (b[1].seq ?? 0));
  const kept = others.slice(Math.max(0, others.length - (pinned ? Math.max(0, limit - 1) : limit)));
  return Object.fromEntries(pinned ? [pinned, ...kept] : kept);
}

function buildInitialMilestones(drafts: NonNullable<AgentPlanCreate["milestones"]>): PlanMilestone[] {
  return drafts.map((draft, idx) => ({
    id: makeId("ms"),
    title: draft.title,
    ...(draft.description ? { description: draft.description } : {}),
    horizonWindow: draft.horizonWindow,
    ...(draft.targetDate ? { targetDate: draft.targetDate } : {}),
    status: idx === 0 ? ("active" as const) : ("locked" as const),
    pillars: draft.pillars ?? [],
    exitGates: draft.exitGates.map((gate) => ({
      id: makeId("gate"),
      label: gate.label,
      metricKind: gate.metricKind,
      metricKey: gate.metricKey,
      targetValue: gate.targetValue,
      currentValue: 0,
      ...(gate.unit ? { unit: gate.unit } : {}),
      evidenceRefs: [],
    })),
  }));
}

function openReview(bundle: AgentPlanBundle) {
  return bundle.sprint.actions.find(a => a.target?.params?.goal === bundle.plan.id && a.status !== "done" && a.status !== "dropped");
}

// Adjust the existing milestone, pending work and review together. Recompiling the
// sprint here would discard history or leave an already queued action unchanged.
function adjustGrowth(bundle: AgentPlanBundle, cmd: Extract<AgentPlanCommand, { kind: "adjust_growth" }>, ts: string) {
  const { plan, sprint } = bundle;
  const milestone = plan.milestones.find(m => m.id === cmd.milestoneId);
  const gate = milestone?.exitGates.find(g => g.id === cmd.exitGateId);
  if (plan.domain !== GROWTH_GOAL_DOMAIN || !milestone || !gate || gate.metricKind !== "count" ||
      gate.metricKey !== GROWTH_GOAL_METRIC || milestone.status === "locked" || milestone.status === "superseded") {
    fail("plan_growth_mismatch");
  }
  if (cmd.reviewDate < isoDay(new Date(ts)) || cmd.target < gate.targetValue || cmd.target < gate.currentValue ||
      (cmd.source === "agent" && !cmd.proposalHash)) fail("plan_invalid_adjustment", 400);
  if (cmd.proposalHash && plan.replanLog.some(entry => entry.growth?.proposalHash === cmd.proposalHash)) {
    fail("plan_growth_already_applied");
  }

  const revision = plan.revision + 1;
  const previousStep = (milestone.description || gate.label).trim().slice(0, 240);
  const previous = [...plan.replanLog].reverse().find(entry => entry.growth)?.growth;
  const review = openReview(bundle);
  const label = { hard: "偏难", steady: "合适", easy: "轻松", unspecified: "未反馈" }[cmd.feedback];
  const entry: PlanReplanEntry = {
    at: ts, revision, trigger: "manual", summary: `调整下一步 · ${label} · 每次可用 ${cmd.preferredMinutes} 分钟`,
    changes: [
      `原步骤 · ${previousStep}`, `下一步 · ${cmd.next}`, `累计目标 · ${gate.targetValue} → ${cmd.target}`,
      ...(review ? [`原复习 · ${review.dueDate ?? "未定"} · ${review.estimatedMinutes} 分钟`] : []),
      `复习 · ${cmd.reviewDate} · ${cmd.reviewMinutes} 分钟`,
    ],
    growth: {
      requestId: cmd.requestId, feedback: cmd.feedback, preferredMinutes: cmd.preferredMinutes, source: cmd.source,
      ...(cmd.proposalHash ? { proposalHash: cmd.proposalHash } : {}),
      baseStep: cmd.source === "local" ? previous?.baseStep ?? previousStep : cmd.next,
    },
  };
  const updated: PlanMilestone = {
    ...milestone, description: cmd.next,
    status: cmd.target > gate.currentValue && milestone.status === "achieved" ? "active" : milestone.status,
    exitGates: milestone.exitGates.map(g => g.id === gate.id ? { ...g, label: cmd.next, targetValue: cmd.target } : g),
  };
  const nextPlan: LongTermPlan = {
    ...plan, revision, updatedAt: ts,
    milestones: plan.milestones.map(ms => ms.id === updated.id ? updated : ms),
    replanLog: [...plan.replanLog, entry].slice(-40),
  };
  const nextWork = {
    title: `推进「${cmd.next}」`, doneCriteria: cmd.next, estimatedMinutes: cmd.preferredMinutes,
    notes: `${milestone.title} · 当前进度 ${gate.currentValue}/${cmd.target}次`,
  };
  const nextReview = { dueDate: cmd.reviewDate, estimatedMinutes: cmd.reviewMinutes, doneCriteria: cmd.next };
  const active = sprint.actions.find(a => a.exitGateId === gate.id && a.target?.params?.goal !== plan.id &&
    a.status !== "done" && a.status !== "dropped");
  const actions: ShortTermAction[] = sprint.actions.map(a => a === review ? { ...a, ...nextReview }
    : a === active ? { ...a, ...nextWork } : a);
  if (!active && gate.currentValue < cmd.target) actions.push({
    ...nextWork, id: makeId("act"), milestoneId: milestone.id, exitGateId: gate.id, status: "queued", priority: "P1_CRITICAL_PATH",
  });
  if (!review) actions.push({
    ...nextReview, id: makeId("act"), milestoneId: milestone.id, status: "queued", priority: "P2_GAP_FIX",
    title: "复习 · " + plan.title,
    target: { kind: "workspace", route: "/growth", label: "查看成长计划", params: { tab: "planner", goal: plan.id } },
  });
  if (actions.length > 24) fail("plan_sprint_action_limit_reached");
  return {
    plan: nextPlan,
    sprint: recomputeSprintMetrics({ ...sprint, actions, planRevision: revision }, plan.constraints.maxTodayActions, ts),
  };
}

/** Per-owner isolated persistence and deterministic state machine for Dual-Horizon Agent Plans. */
export class AgentPlansService {
  private readyDir = false;
  private writes: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly revoked = new Set<string>();

  constructor(private readonly options: { ownerId: string; directory: string }) {
    if (!options.ownerId || !path.isAbsolute(options.directory) || path.dirname(options.directory) === options.directory) {
      fail("plan_invalid_store", 503);
    }
  }

  private async access(lease: CareerTaskAccess) {
    if (this.closed) fail("plan_closed", 503);
    if (!lease || this.revoked.has(lease.session) || !(await lease.valid()) || this.revoked.has(lease.session)) {
      fail("plan_access_invalid", 403);
    }
  }

  private async ensureDir() {
    if (this.readyDir) return;
    await privateDirectory(this.options.directory);
    this.readyDir = true;
  }

  private atomic<T>(lease: CareerTaskAccess, fn: () => Promise<T>): Promise<T> {
    const run = async () => {
      await this.access(lease);
      await this.ensureDir();
      const result = await fn();
      await this.access(lease);
      return result;
    };
    const result = this.writes.then(run, run);
    this.writes = result.catch(() => undefined);
    return result;
  }

  private filePath(id: string) {
    if (!/^ap_[a-f0-9]{32}$/.test(id)) fail("plan_not_found", 404);
    return path.join(this.options.directory, `${id}.json`);
  }

  private async load(id: string): Promise<StoredPlanRecord> {
    const raw = (await readPrivateJson(this.filePath(id))) as StoredPlanRecord | undefined;
    if (!raw) fail("plan_not_found", 404);
    if (
      raw.schema !== 1
      || raw.ownerId !== this.options.ownerId
      || raw.bundle?.plan?.id !== id
      || raw.bundle.plan.ownerId !== this.options.ownerId
      || !AgentPlanBundleSchema.safeParse(raw.bundle).success
    ) {
      fail("plan_invalid_record", 503);
    }
    return raw;
  }

  private async save(record: StoredPlanRecord, lease: CareerTaskAccess) {
    await this.access(lease);
    if (!AgentPlanBundleSchema.safeParse(record.bundle).success) {
      fail("plan_invalid_record", 500);
    }
    await writePrivateJson(this.filePath(record.bundle.plan.id), record);
  }

  async listPresets(lease: CareerTaskAccess): Promise<PlanPreset[]> {
    await this.access(lease);
    return PLAN_PRESETS;
  }

  async list(lease: CareerTaskAccess): Promise<LongTermPlanSummary[]> {
    return this.atomic(lease, async () => {
      const files = await fs.readdir(this.options.directory).catch(() => []);
      const summaries: LongTermPlanSummary[] = [];
      for (const name of files) {
        if (!/^ap_[a-f0-9]{32}\.json$/.test(name)) continue;
        const id = name.slice(0, -5);
        try {
          const rec = await this.load(id);
          const summary = summarizePlan(rec.bundle.plan);
          const review = summary.domain === GROWTH_GOAL_DOMAIN ? openReview(rec.bundle) : undefined;
          if (review?.dueDate) summary.reviewDate = review.dueDate;
          summaries.push(summary);
        } catch {
          // Skip malformed entries without poisoning other owner plans
        }
      }
      return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }

  async get(id: string, lease: CareerTaskAccess): Promise<AgentPlanBundle> {
    return this.atomic(lease, async () => {
      const rec = await this.load(id);
      const refreshedDrift = evaluatePlanDrift(rec.bundle.plan, rec.bundle.sprint, nowIso());
      return {
        ...rec.bundle,
        drift: refreshedDrift,
      };
    });
  }

  async create(rawInput: unknown, lease: CareerTaskAccess): Promise<AgentPlanBundle> {
    const parsed = AgentPlanCreateSchema.safeParse(rawInput);
    if (!parsed.success) fail("plan_invalid_input", 400);
    const input = parsed.data;
    const preset = input.presetId ? PLAN_PRESETS.find((p) => p.id === input.presetId) : undefined;
    if (input.presetId && !preset) fail("plan_preset_not_found", 404);

    const domain = input.domain ?? preset?.domain ?? "general";
    const milestoneDrafts = input.milestones ?? preset?.defaultMilestones ?? PLAN_PRESETS[0]!.defaultMilestones;
    const weeklyHours = input.constraints?.weeklyHours ?? preset?.defaultWeeklyHours ?? 10;
    const hardRules = input.constraints?.hardRules ?? preset?.defaultHardRules ?? [];

    return this.atomic(lease, async () => {
      const inputHash = hash({ ownerId: this.options.ownerId, input });
      const existingFiles = await fs.readdir(this.options.directory).catch(() => []);
      for (const name of existingFiles) {
        if (!/^ap_[a-f0-9]{32}\.json$/.test(name)) continue;
        const id = name.slice(0, -5);
        const rec = await this.load(id).catch(() => undefined);
        if (rec && rec.requests[input.requestId]) {
          const replay = rec.requests[input.requestId]!;
          if (replay.hash !== inputHash) fail("plan_idempotency_conflict", 409);
          return replay.bundle;
        }
      }

      const id = `ap_${randomBytes(16).toString("hex")}`;
      const ts = nowIso();
      const plan: LongTermPlan = {
        id,
        ownerId: this.options.ownerId,
        revision: 1,
        domain,
        title: input.title,
        northStar: input.northStar,
        ...(input.targetDate ? { targetDate: input.targetDate } : {}),
        constraints: {
          weeklyHours,
          bufferRatio: input.constraints?.bufferRatio ?? 0.2,
          maxTodayActions: input.constraints?.maxTodayActions ?? 3,
          hardRules,
        },
        milestones: buildInitialMilestones(milestoneDrafts),
        replanLog: [
          {
            revision: 1,
            at: ts,
            trigger: "initial",
            summary: `创建规划「${input.title}」(${domain})`,
            changes: milestoneDrafts.map((m) => m.title),
          },
        ],
        createdAt: ts,
        updatedAt: ts,
      };

      const sprint = compileShortTermSprint(plan, undefined, { nowIso: ts, makeId });
      const drift = evaluatePlanDrift(plan, sprint, ts);
      const bundle: AgentPlanBundle = { plan, sprint, drift };
      const record: StoredPlanRecord = {
        schema: 1,
        ownerId: this.options.ownerId,
        inputHash,
        createRequestId: input.requestId,
        requestSeq: 1,
        bundle,
        requests: {
          [input.requestId]: { hash: inputHash, bundle, seq: 1 },
        },
      };
      await this.save(record, lease);
      return bundle;
    });
  }

  async command(id: string, rawCommand: unknown, lease: CareerTaskAccess): Promise<AgentPlanBundle> {
    const parsed = AgentPlanCommandSchema.safeParse(rawCommand);
    if (!parsed.success) fail("plan_invalid_command", 400);
    const cmd: AgentPlanCommand = parsed.data;
    const cmdHash = hash(cmd);

    return this.atomic(lease, async () => {
      const record = await this.load(id);
      const prior = record.requests[cmd.requestId];
      if (prior) {
        if (prior.hash !== cmdHash) fail("plan_idempotency_conflict", 409);
        return prior.bundle;
      }

      if (record.bundle.plan.revision !== cmd.expectedRevision) {
        fail("plan_revision_conflict", 409);
      }

      const ts = nowIso();
      let plan: LongTermPlan = record.bundle.plan;
      let sprint: ShortTermSprint = record.bundle.sprint;

      switch (cmd.kind) {
        case "adjust_growth": {
          ({ plan, sprint } = adjustGrowth(record.bundle, cmd, ts));
          break;
        }
        case "update_north_star": {
          plan = {
            ...plan,
            revision: plan.revision + 1,
            title: cmd.title ?? plan.title,
            northStar: cmd.northStar ?? plan.northStar,
            targetDate: cmd.targetDate === null ? undefined : (cmd.targetDate ?? plan.targetDate),
            constraints: {
              ...plan.constraints,
              ...(cmd.constraints ?? {}),
            },
            updatedAt: ts,
          };
          sprint = compileShortTermSprint(plan, sprint, { nowIso: ts, makeId });
          break;
        }
        case "upsert_milestone": {
          const m = cmd.milestone;
          const existingIdx = m.id ? plan.milestones.findIndex((item) => item.id === m.id) : -1;
          if (existingIdx < 0 && plan.milestones.length >= 8) {
            fail("plan_milestone_limit_reached", 409);
          }
          const previous = existingIdx >= 0 ? plan.milestones[existingIdx]! : undefined;
          const nextDescription = m.description === undefined ? previous?.description : m.description;
          const nextTargetDate = m.targetDate === undefined ? previous?.targetDate : (m.targetDate ?? undefined);
          const nextPillars = m.pillars === undefined ? (previous?.pillars ?? []) : m.pillars;
          const built: PlanMilestone = {
            id: m.id ?? makeId("ms"),
            title: m.title,
            ...(nextDescription !== undefined ? { description: nextDescription } : {}),
            horizonWindow: m.horizonWindow,
            ...(nextTargetDate !== undefined ? { targetDate: nextTargetDate } : {}),
            status: m.status ?? (previous?.status ?? "locked"),
            pillars: nextPillars,
            exitGates: m.exitGates.map((g, idx) => {
              const prevGate = existingIdx >= 0
                ? plan.milestones[existingIdx]!.exitGates.find((eg) => eg.id === g.id) ?? plan.milestones[existingIdx]!.exitGates[idx]
                : undefined;
              return {
                id: g.id ?? prevGate?.id ?? makeId("gate"),
                label: g.label,
                metricKind: g.metricKind,
                metricKey: g.metricKey,
                targetValue: g.targetValue,
                currentValue: g.currentValue ?? prevGate?.currentValue ?? 0,
                ...(g.unit ? { unit: g.unit } : {}),
                evidenceRefs: prevGate?.evidenceRefs ?? [],
              };
            }),
          };
          const milestones = existingIdx >= 0
            ? plan.milestones.map((item, idx) => (idx === existingIdx ? built : item))
            : [...plan.milestones, built];
          plan = {
            ...plan,
            revision: plan.revision + 1,
            milestones,
            updatedAt: ts,
          };
          sprint = { ...sprint, planRevision: plan.revision, updatedAt: ts };
          break;
        }
        case "record_evidence": {
          if (cmd.completeActionId && !sprint.actions.some((a) => a.id === cmd.completeActionId)) {
            fail("plan_action_not_found", 404);
          }
          const evId = makeId("ev");
          try {
            const res = applyEvidenceToPlan(
              plan,
              cmd.milestoneId,
              cmd.exitGateId,
              {
                id: evId,
                sourceKind: cmd.sourceKind,
                label: cmd.label,
                recordedAt: ts,
                ...(cmd.valueDelta !== undefined ? { valueDelta: cmd.valueDelta } : {}),
                ...(cmd.note ? { note: cmd.note } : {}),
                ...(cmd.hash ? { hash: cmd.hash } : {}),
              },
              { nowIso: ts, scoreValue: cmd.scoreValue },
            );
            plan = res.plan;
          } catch (err) {
            if (err instanceof Error && err.message === "plan_gate_not_found") fail("plan_gate_not_found", 404);
            throw err;
          }
          if (cmd.completeActionId) {
            const nextActions = sprint.actions.map((a) =>
              a.id === cmd.completeActionId ? { ...a, status: "done" as const, evidenceRef: evId } : a,
            );
            sprint = recomputeSprintMetrics(
              { ...sprint, planRevision: plan.revision, actions: nextActions },
              plan.constraints.maxTodayActions,
              ts,
            );
          } else {
            sprint = { ...sprint, planRevision: plan.revision, updatedAt: ts };
          }
          break;
        }
        case "compile_sprint": {
          plan = { ...plan, revision: plan.revision + 1, updatedAt: ts };
          sprint = compileShortTermSprint(plan, sprint, {
            weekStart: cmd.weekStart,
            preserveDone: cmd.preserveDone,
            nowIso: ts,
            makeId,
          });
          break;
        }
        case "add_action": {
          if (!plan.milestones.some((m) => m.id === cmd.milestoneId)) fail("plan_milestone_not_found", 404);
          if (sprint.actions.length >= 24) fail("plan_sprint_action_limit_reached", 409);
          const idNew = makeId("act");
          const shouldPromote = cmd.promoteToToday && sprint.todayFocusIds.length < plan.constraints.maxTodayActions;
          const action: ShortTermAction = {
            id: idNew,
            milestoneId: cmd.milestoneId,
            ...(cmd.exitGateId ? { exitGateId: cmd.exitGateId } : {}),
            priority: cmd.priority,
            title: cmd.title,
            ...(cmd.notes ? { notes: cmd.notes } : {}),
            estimatedMinutes: cmd.estimatedMinutes,
            status: shouldPromote ? "today" : "queued",
            ...(cmd.dueDate ? { dueDate: cmd.dueDate } : {}),
            ...(cmd.target ? { target: cmd.target } : {}),
            doneCriteria: cmd.doneCriteria,
          };
          plan = { ...plan, revision: plan.revision + 1, updatedAt: ts };
          const todayFocusIds = shouldPromote ? [...sprint.todayFocusIds, idNew] : sprint.todayFocusIds;
          sprint = recomputeSprintMetrics(
            {
              ...sprint,
              planRevision: plan.revision,
              todayFocusIds,
              actions: [action, ...sprint.actions],
            },
            plan.constraints.maxTodayActions,
            ts,
          );
          break;
        }
        case "update_action_status": {
          if (!sprint.actions.some((a) => a.id === cmd.actionId)) fail("plan_action_not_found", 404);
          plan = { ...plan, revision: plan.revision + 1, updatedAt: ts };
          let nextTodayIds = sprint.todayFocusIds;
          if (cmd.status === "today" || cmd.status === "in_progress") {
            if (!nextTodayIds.includes(cmd.actionId) && nextTodayIds.length >= plan.constraints.maxTodayActions) {
              fail("plan_today_limit_reached", 409);
            }
            if (!nextTodayIds.includes(cmd.actionId)) {
              nextTodayIds = [...nextTodayIds, cmd.actionId];
            }
          } else {
            nextTodayIds = nextTodayIds.filter((tid) => tid !== cmd.actionId);
          }
          const nextActions = sprint.actions.map((a) =>
            a.id === cmd.actionId ? { ...a, status: cmd.status } : a,
          );
          sprint = recomputeSprintMetrics(
            { ...sprint, planRevision: plan.revision, todayFocusIds: nextTodayIds, actions: nextActions },
            plan.constraints.maxTodayActions,
            ts,
          );
          break;
        }
        case "set_today_focus": {
          if (cmd.actionIds.length > plan.constraints.maxTodayActions) fail("plan_today_limit_reached", 409);
          const wanted = new Set(cmd.actionIds);
          plan = { ...plan, revision: plan.revision + 1, updatedAt: ts };
          const nextActions = sprint.actions.map((a) => {
            if (a.status === "done" || a.status === "dropped") return a;
            if (wanted.has(a.id)) return { ...a, status: "today" as const };
            if (a.status === "today" || a.status === "in_progress") return { ...a, status: "queued" as const };
            return a;
          });
          sprint = recomputeSprintMetrics(
            { ...sprint, planRevision: plan.revision, todayFocusIds: [...cmd.actionIds], actions: nextActions },
            plan.constraints.maxTodayActions,
            ts,
          );
          break;
        }
        case "rollover_action": {
          const targetAction = sprint.actions.find((a) => a.id === cmd.actionId);
          if (!targetAction) fail("plan_action_not_found", 404);
          plan = { ...plan, revision: plan.revision + 1, updatedAt: ts };
          const canSplitSmaller =
            cmd.mode === "split_smaller" && targetAction.estimatedMinutes >= 20 && sprint.actions.length < 24;
          const half = Math.max(10, Math.round(targetAction.estimatedMinutes / 2));
          const nextActions: ShortTermAction[] = [];
          for (const action of sprint.actions) {
            if (action.id !== cmd.actionId) {
              nextActions.push(action);
              continue;
            }
            if (cmd.mode === "requeue") {
              nextActions.push({ ...action, status: "queued" as const });
              continue;
            }
            if (canSplitSmaller) {
              const remainder = targetAction.estimatedMinutes - half;
              const { evidenceRef: _ignoredEvidenceRef, ...baseAction } = action;
              const suffix = " (2/2)";
              const stripped = targetAction.title.replace(/\s*\(2\/2\)$/, "").trim() || targetAction.title;
              const maxBaseLen = Math.max(1, 300 - suffix.length);
              const splitTitle = `${stripped.slice(0, maxBaseLen).trimEnd()}${suffix}`;
              nextActions.push({ ...action, estimatedMinutes: half, status: "rolled_over" as const });
              nextActions.push({
                ...baseAction,
                id: makeId("act"),
                title: splitTitle,
                estimatedMinutes: remainder,
                status: "queued",
              });
              continue;
            }
            nextActions.push({ ...action, status: "rolled_over" as const });
          }
          sprint = recomputeSprintMetrics(
            {
              ...sprint,
              planRevision: plan.revision,
              todayFocusIds: sprint.todayFocusIds.filter((tid) => tid !== cmd.actionId),
              actions: nextActions,
            },
            plan.constraints.maxTodayActions,
            ts,
          );
          break;
        }
        case "apply_replan": {
          const nextRevision = plan.revision + 1;
          const nextConstraints = cmd.weeklyHours !== undefined
            ? { ...plan.constraints, weeklyHours: cmd.weeklyHours }
            : plan.constraints;
          const changes: string[] = [];
          if (cmd.targetDate !== undefined) changes.push(`目标日期 -> ${cmd.targetDate ?? "无固定期限"}`);
          if (cmd.weeklyHours !== undefined) changes.push(`每周工时 -> ${cmd.weeklyHours}h`);
          if (cmd.recompileSprint) changes.push("重编本周冲刺队列");
          const today = isoDay(new Date(ts));
          let shiftedMilestones = 0;
          const nextMilestones = cmd.targetDate !== undefined
            ? plan.milestones.map((ms) => {
                if ((ms.status === "active" || ms.status === "at_risk") && ms.targetDate && ms.targetDate < today && !isMilestoneSatisfied(ms)) {
                  shiftedMilestones += 1;
                  if (cmd.targetDate === null) {
                    const { targetDate: _cleared, ...rest } = ms;
                    return rest;
                  }
                  return { ...ms, targetDate: cmd.targetDate };
                }
                return ms;
              })
            : plan.milestones;
          if (shiftedMilestones > 0) {
            changes.push(`顺延 ${shiftedMilestones} 个超期里程碑目标日`);
          }
          plan = {
            ...plan,
            revision: nextRevision,
            targetDate: cmd.targetDate === null ? undefined : (cmd.targetDate ?? plan.targetDate),
            constraints: nextConstraints,
            milestones: nextMilestones,
            replanLog: [
              ...plan.replanLog,
              {
                revision: nextRevision,
                at: ts,
                trigger: cmd.trigger,
                summary: cmd.summary,
                changes,
              },
            ].slice(-40),
            updatedAt: ts,
          };
          sprint = cmd.recompileSprint
            ? compileShortTermSprint(plan, sprint, { nowIso: ts, makeId })
            : { ...sprint, planRevision: plan.revision, updatedAt: ts };
          break;
        }
      }

      const drift = evaluatePlanDrift(plan, sprint, ts);
      const bundle: AgentPlanBundle = { plan, sprint, drift };
      const nextSeq = (record.requestSeq ?? Object.keys(record.requests).length) + 1;
      const reqs = trimRequests(
        { ...record.requests, [cmd.requestId]: { hash: cmdHash, bundle, seq: nextSeq } },
        record.createRequestId,
      );
      await this.save({ ...record, requestSeq: nextSeq, bundle, requests: reqs }, lease);
      return bundle;
    });
  }

  invalidateSession(session: string) {
    this.revoked.add(session);
  }

  async close() {
    this.closed = true;
    await this.writes.catch(() => undefined);
  }
}
