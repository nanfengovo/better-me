import {
  CoachGuidanceTaskCreateSchema,
  GrowthPracticeTaskCreateSchema,
  inventoryProbeTaskId,
  InventoryTaskCreateSchema,
  JdIntakeTaskCreateSchema,
  JdOcrTaskCreateSchema,
  StudioAnalysisTaskCreateSchema,
  studioAnalysisOutputSchema,
  StudioCommitteeTaskCreateSchema,
  type CoachGuidanceTask,
  type CoachGuidanceTaskCreate,
  type GrowthPracticeTask,
  type GrowthPracticeTaskCreate,
  type InventoryTask,
  type InventoryTaskCreate,
  type JdIntakeTask,
  type JdIntakeTaskCreate,
  type JdOcrTask,
  type JdOcrTaskCreate,
  type StudioAnalysisTask,
  type StudioAnalysisTaskCreate,
  type StudioCommitteeTask,
  type StudioCommitteeTaskCreate,
} from "@better-me/agent-contracts";
import { validateCoachRequest } from "@better-me/agent-contracts/career-coach-protocol";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { digest } from "../tasks/evidence.js";
import type { TaskFactoryHost } from "./core-task-factories.js";
import { validateStudioAnalysisTask, validateStudioCommitteeTask } from "./domain-task-mutations.js";
import { date, event, fail, growthPracticeStore, type CareerTaskAccess, type Store } from "./kernel-helpers.js";

export async function createCoachGuidanceTask(
  host: TaskFactoryHost,
  input: CoachGuidanceTaskCreate,
  access?: CareerTaskAccess,
): Promise<CoachGuidanceTask> {
  const data = CoachGuidanceTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  try {
    data.request = validateCoachRequest(data.request);
  } catch {
    fail("invalid_coach_request", 422);
  }
  if (!data.request.settings.goal.trim()) fail("coach_goal_required", 422);
  if (data.request.mode === "plan" && !data.request.confirmedGoal) fail("coach_goal_confirmation_required", 422);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      const stored = await host.loadAny(id);
      if (stored.task.kind !== "career_coach") fail("task_kind_not_supported_by_operation", 422);
      return host.lineageBudget.view(stored as Store<CoachGuidanceTask>);
    }
    const lineage = await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey);
    const at = date();
    const task: CoachGuidanceTask = {
      id, ownerId: host.ownerId, kind: "career_coach", workspaceKey: data.workspaceKey, objective: data.objective,
      status: "ready", revision: 0, createdAt: at, updatedAt: at, request: data.request, turn: 1,
      sourceFingerprint: digest(data.request), runtimeBinding: data.runtimeBinding, budget: data.budget, ...lineage,
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [],
    };
    event(task, "created", "Frozen coaching operation and explicitly shared material; no inference, tools, certification or business adoption.");
    const stored: Store<CoachGuidanceTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(stored);
    return host.lineageBudget.view(stored);
  });
}

export async function createInventoryProbeTask(
  host: TaskFactoryHost,
  input: InventoryTaskCreate,
  access?: CareerTaskAccess,
): Promise<InventoryTask> {
  const data = InventoryTaskCreateSchema.parse(input);
  const id = inventoryProbeTaskId(host.ownerId, data.idempotencyKey);
  const inputHash = digest(data);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const prior = await host.taskJournal.read(id);
    if (prior) {
      const s = await host.loadAny(id);
      if (s.inputHash !== inputHash || s.task.kind !== "career_inventory") fail("idempotency_conflict");
      return host.lineageBudget.view(s as Store<InventoryTask>);
    }
    const lineage = await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey);
    const at = date();
    const task: InventoryTask = {
      kind: "career_inventory", id, ownerId: host.ownerId, workspaceKey: data.workspaceKey, objective: data.objective,
      revision: 0, status: "ready", createdAt: at, updatedAt: at, request: data.request,
      sourceFingerprint: digest(data.request), runtimeBinding: data.runtimeBinding, budget: data.budget, ...lineage,
      turn: 1, events: [], usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
    };
    event(task, "created", "One selected question and draft response only; no ledger, resume write or tools.");
    const s: Store<InventoryTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(s);
    return host.lineageBudget.view(s);
  });
}

export async function createJdIntakeTask(
  host: TaskFactoryHost,
  input: JdIntakeTaskCreate,
  access?: CareerTaskAccess,
): Promise<JdIntakeTask> {
  const data = JdIntakeTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      const stored = await host.loadAny(id);
      if (stored.task.kind !== "jd_intake") fail("task_kind_not_supported_by_operation", 422);
      return host.lineageBudget.view(stored as Store<JdIntakeTask>);
    }
    const lineage = await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey);
    const at = date();
    const task: JdIntakeTask = {
      id, ownerId: host.ownerId, kind: "jd_intake", workspaceKey: data.workspaceKey, objective: data.objective,
      status: "ready", revision: 0, createdAt: at, updatedAt: at, request: data.request, turn: 1,
      sourceFingerprint: digest(data.request), runtimeBinding: data.runtimeBinding, budget: data.budget, ...lineage,
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [],
    };
    event(task, "created", "Frozen complete job source; no inference, browser access or business adoption.");
    const stored: Store<JdIntakeTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(stored);
    return host.lineageBudget.view(stored);
  });
}

export async function createJdOcrTask(
  host: TaskFactoryHost,
  input: JdOcrTaskCreate,
  access?: CareerTaskAccess,
): Promise<JdOcrTask> {
  const data = JdOcrTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      const stored = await host.loadAny(id);
      if (stored.task.kind !== "jd_ocr") fail("task_kind_not_supported_by_operation", 422);
      return host.lineageBudget.view(stored as Store<JdOcrTask>);
    }
    const lineage = await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey);
    const at = date();
    const task: JdOcrTask = {
      id, ownerId: host.ownerId, kind: "jd_ocr", workspaceKey: data.workspaceKey, objective: data.objective,
      status: "ready", revision: 0, createdAt: at, updatedAt: at, request: data.request, uploadedImageIds: [], turn: 1,
      sourceFingerprint: digest(data.request), runtimeBinding: data.runtimeBinding, budget: data.budget, ...lineage,
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [],
    };
    event(task, "created", "Frozen complete screenshot manifest; private task-owned uploads required before inference. No source or business record is adopted.");
    const stored: Store<JdOcrTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(stored);
    return host.lineageBudget.view(stored);
  });
}

export async function createStudioAnalysisTask(
  host: TaskFactoryHost,
  input: StudioAnalysisTaskCreate,
  access?: CareerTaskAccess,
): Promise<StudioAnalysisTask> {
  const data = StudioAnalysisTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  if (Buffer.byteLength(JSON.stringify(data.request.payload)) > 96_000 || containsGitEvidenceSecret(JSON.stringify(data.request.payload))) {
    fail("studio_sensitive_or_large_model_input", 400);
  }
  try {
    studioAnalysisOutputSchema(data.request.payload.contract);
  } catch {
    fail("invalid_studio_output_contract", 400);
  }
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      const stored = await host.loadAny(id);
      if (stored.task.kind !== "studio_analysis") fail("task_kind_not_supported_by_operation", 422);
      return host.lineageBudget.view(stored as Store<StudioAnalysisTask>);
    }
    const at = date();
    const task: StudioAnalysisTask = {
      id, ownerId: host.ownerId, kind: "studio_analysis", workspaceKey: data.workspaceKey,
      rootScopeKey: data.rootScopeKey, objective: data.objective, status: "ready", revision: 0,
      createdAt: at, updatedAt: at, request: data.request, turn: 1, sourceFingerprint: digest(data.request),
      runtimeBinding: data.runtimeBinding, budget: data.budget, usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [],
    };
    await validateStudioAnalysisTask(host, task, access);
    Object.assign(task, await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey));
    event(task, "created", "Frozen Studio purpose, complete data and output contract; original workspace root owns all execution charges. No analysis or business adoption.");
    const stored: Store<StudioAnalysisTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(stored);
    return host.lineageBudget.view(stored);
  });
}

export async function createStudioCommitteeTask(
  host: TaskFactoryHost,
  input: StudioCommitteeTaskCreate,
  access?: CareerTaskAccess,
): Promise<StudioCommitteeTask> {
  const data = StudioCommitteeTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  if (Buffer.byteLength(JSON.stringify(data.request)) > 600_000 || containsGitEvidenceSecret(JSON.stringify(data.request))) {
    fail("studio_sensitive_or_large_model_input", 400);
  }
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      const stored = await host.loadAny(id);
      if (stored.task.kind !== "studio_committee") fail("task_kind_not_supported_by_operation", 422);
      return host.lineageBudget.view(stored as Store<StudioCommitteeTask>);
    }
    const at = date();
    const task: StudioCommitteeTask = {
      id, ownerId: host.ownerId, kind: "studio_committee", workspaceKey: data.workspaceKey,
      rootScopeKey: data.rootScopeKey, objective: data.objective, status: "ready", revision: 0,
      createdAt: at, updatedAt: at, request: data.request, turn: 1, sourceFingerprint: digest(data.request),
      runtimeBinding: data.runtimeBinding, budget: data.budget, usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [],
    };
    await validateStudioCommitteeTask(host, task, access);
    Object.assign(task, await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey));
    event(task, "created", "Frozen committee selection; every role, repair, grant and evidence read belongs to the existing root ledger. No review or adoption yet.");
    const stored: Store<StudioCommitteeTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(stored);
    return host.lineageBudget.view(stored);
  });
}

export async function createGrowthPracticeTask(
  host: TaskFactoryHost,
  input: GrowthPracticeTaskCreate,
  access?: CareerTaskAccess,
): Promise<GrowthPracticeTask> {
  const data = GrowthPracticeTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      return host.lineageBudget.view(growthPracticeStore(await host.loadAny(id)));
    }
    const lineage = await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey);
    const at = date();
    const task: GrowthPracticeTask = {
      id, ownerId: host.ownerId, kind: "growth_practice", workspaceKey: data.workspaceKey, objective: data.objective,
      status: "ready", revision: 0, createdAt: at, updatedAt: at, request: data.request,
      sourceFingerprint: digest(data.request), runtimeBinding: data.runtimeBinding, budget: data.budget, ...lineage,
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [], practice: { phase: "ready" },
    };
    event(task, "created", "Frozen synthetic source, learner answer, code and acceptance contract; no model, career data or lookup executed.");
    const stored: Store<GrowthPracticeTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(stored);
    return host.lineageBudget.view(stored);
  });
}
