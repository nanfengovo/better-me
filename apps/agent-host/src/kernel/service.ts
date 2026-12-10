import type { TaskFactoryHost } from "./core-task-factories.js";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  agentTaskSourceFingerprint, AgentTaskRunSchema, canBindPreparedProject, CareerTaskReceiptSchema, CareerTaskReviewCheckSchema,
  isCareerTask, JdMatchReviewSchema, PROJECT_PREPARATION_RUNTIME, TaskRootScopeKeySchema,
  type AgentTask, type AgentTaskCreate, type AgentTaskListSummary, type CareerTask, type CareerTaskBudget,
  type CareerTaskCreate, type CoachGuidanceTask, type CoachGuidanceTaskCreate, type ExperienceRefineTask,
  type ExperienceRefineTaskCreate, type FreeChatTask, type FreeChatTaskCreate, type GrowthPracticeStep,
  type GrowthPracticeTask, type GrowthPracticeTaskCreate, type InventoryTask, type InventoryTaskCreate,
  type JdIntakeTask, type JdIntakeTaskCreate, type JdMatchTask, type JdMatchTaskCreate, type JdOcrTask,
  type JdOcrTaskCreate, type JdOcrUpload, type MockInterviewTask, type MockInterviewTaskCreate,
  type ProjectUnderstandingTask, type ProjectUnderstandingTaskCreate, type RemoteGrantRequest,
  type StudioAnalysisTask, type StudioCommitteeTask, type StudioCommitteeTaskCreate, type StudioCommitteeWordingCheck,
  type TaskScopeAssociationRequest, type UnderstandingTurnInput,
} from "@better-me/agent-contracts";
import type { StudioContext } from "@better-me/agent-contracts/career-studio";
import type { z } from "zod";
import { privateDirectory } from "../identity/private-json.js";
import { bindGrantsForTaskEgress } from "../sources/egress-policy.js";
import type { AccountModelBudget } from "../tasks/account-dispatch.js";
import { CareerTaskError, digest } from "../tasks/evidence.js";
import type { providerJournalFields } from "../tasks/provider-observation.js";
import { EvidenceBroker } from "../understanding/evidence-broker.js";
import type { SemanticVerifier } from "../verification/semantic-verifier.js";
import { TaskCloudConsentStore } from "./cloud-consent-store.js";
import {
  decideCareerStatementFact, loadCommitteeCurrent, pauseTaskGroupInAtomic, proposeCareerStatementFact,
  readJdOcrImage, recordCareerDraftReceipt, reviewJdMatchProposals, stepGrowthPracticeTask,
  stopTaskTreeInAtomic, uploadJdOcrImage, validateStudioAnalysisTask,
} from "./domain-task-mutations.js";
import { JdOcrImageStore } from "./jd-ocr-images.js";
import {
  careerStore, charge, checkRevision, date, event, fail, projectStore, stage,
  type AgentTaskCommand, type AnyChange, type AnyStore, type CareerTaskAccess, type CareerTaskRun,
  type CareerTaskRuntime, type Change, type Store,
} from "./kernel-helpers.js";
import { TaskLineageAndBudgetController } from "./lineage-and-budget.js";
import {
  cancelProjectTurn, checkProjectRemoteLatest, confirmProjectUnderstanding, grantProjectLocalPath,
  grantProjectRemoteSource, rebuildProjectPublicOnlyContext, replayProjectUnderstandingTurn,
  revokeProjectSourceGrant, updateProjectUnderstandingSource, type KernelDomainMutationHost,
} from "./project-lifecycle-mutations.js";
import { projectExecution, syncProjectCheckpoint } from "./project-understanding.js";
import { checkCareerDraftForAdoption } from "./resume-adoption-guard.js";
import {
  preserveTaskOverflowOutput, readTaskOverflowOutput, TaskSummaryScanner, TaskToolLibraryStore,
  validateCheckedPrivateStore,
} from "./store-and-summary.js";
import {
  resolveTaskKindDescriptor, type TaskKindDescriptor, type TaskKindDescriptorTable,
} from "./task-definitions.js";
import { TaskJournalStore, type TaskStorageMode } from "./task-journal-store.js";
import { buildTaskKindDescriptors, type TaskKindDescriptorHost } from "./task-kind-descriptors.js";
import { TaskRunLifecycle, type Active } from "./task-run-lifecycle.js";
import { TaskScopeAssociations } from "./task-scope-associations.js";

export { CareerTaskError, resolveTaskKindDescriptor };
export type {
  AgentTaskCommand, CareerTaskAccess, CareerTaskRun, CareerTaskRuntime,
  TaskKindDescriptor, TaskKindDescriptorTable,
};

export interface AgentTaskKernelOptions {
  ownerId: string;
  directory: string;
  storageMode?: TaskStorageMode;
  resolveWritingMemory?: TaskFactoryHost["resolveWritingMemory"];
  broker?: EvidenceBroker;
  accountBudget?: AccountModelBudget;
  validateStudioAnalysis?: (task: StudioAnalysisTask, access: CareerTaskAccess) => Promise<void>;
  validateStudioCommittee?: (task: StudioCommitteeTask, access: CareerTaskAccess) => Promise<StudioContext>;
  growthPracticeLookup?: (input: { taskId: string; sourceId: string; sourceText: string; sourceHash: string }) => Promise<string>;
  /** Optional local second opinion after the deterministic draft guards; each check is a charged task tool call. */
  semanticVerifier?: SemanticVerifier;
}

/** One instance per authenticated owner (never per tab). Operations serialize before publication; no credential is part of Store. */
export class AgentTaskKernel {
  private readonly lifecycle: TaskRunLifecycle;
  private readonly taskJournal: TaskJournalStore;
  private readonly broker: EvidenceBroker;
  private readonly images: JdOcrImageStore;
  private readonly scopes: TaskScopeAssociations;
  private readonly cloudConsents: TaskCloudConsentStore;
  private readonly toolLibrary: TaskToolLibraryStore;
  private readonly summaryScanner: TaskSummaryScanner;
  private readonly lineageBudget: TaskLineageAndBudgetController;
  private readonly domainHost: KernelDomainMutationHost;
  private readonly descriptors: TaskKindDescriptorTable;
  private writes: Promise<unknown> = Promise.resolve();
  private writer?: DatabaseSync;
  private memberMemo?: Map<string, AnyStore>;

  constructor(private readonly opts: AgentTaskKernelOptions) {
    this.broker = opts.broker ?? new EvidenceBroker({ forbiddenRoots: [opts.directory] });
    this.images = new JdOcrImageStore(opts.directory, opts.ownerId);
    this.scopes = new TaskScopeAssociations(opts.directory, opts.ownerId);
    this.cloudConsents = new TaskCloudConsentStore(opts.directory);
    this.toolLibrary = new TaskToolLibraryStore(opts.directory);
    this.taskJournal = new TaskJournalStore(
      opts.directory, opts.ownerId, (id, raw) => validateCheckedPrivateStore(opts.ownerId, id, raw), opts.storageMode,
    );
    this.lineageBudget = new TaskLineageAndBudgetController({
      ownerId: opts.ownerId, scopes: this.scopes, taskJournal: this.taskJournal, accountBudget: opts.accountBudget,
      getLifecycle: () => this.lifecycle, loadAny: (id, mode) => this.loadAny(id, mode),
      assertAccess: (access) => this.assertAccess(access),
    });
    this.lifecycle = new TaskRunLifecycle({
      serial: (fn, draining) => this.atomic(fn, draining),
      load: (id) => this.loadAny(id),
      save: (s) => this.save(s),
      root: (s) => this.lineageBudget.rootState(s),
      heartbeat: async (s) => {
        if (s.accountClosingId) await this.opts.accountBudget?.refreshClosing(s.accountClosingId).catch(() => {});
        if (this.taskJournal.mode === "legacy-json") await this.save(s, true);
        else await this.taskJournal.heartbeat(s);
      },
      beforeStop: (s, code) => {
        if (code.startsWith("account_budget_") || code === "account_model_budget_exhausted" || code === "account_tool_budget_exhausted") {
          if (s.task.kind === "project_understanding") {
            projectExecution(projectStore(s)).modelPending = false;
            syncProjectCheckpoint(projectStore(s));
          }
          event(s.task, "budget", "Account admission denied before dispatch; any already reserved task attempt is retained, no provider response is pending.");
        }
      },
      dispose: async () => {
        try {
          await this.writes;
          this.taskJournal.close();
        } finally {
          const writer = this.writer;
          this.writer = undefined;
          writer?.close();
        }
      },
    });
    this.summaryScanner = new TaskSummaryScanner({
      ownerId: opts.ownerId, directory: opts.directory, taskJournal: this.taskJournal,
      lifecycle: this.lifecycle, hasWriter: () => Boolean(this.writer), atomic: (fn) => this.atomic(fn),
    });
    const descriptorHost: TaskKindDescriptorHost = {
      ownerId: opts.ownerId, broker: this.broker, images: this.images, taskJournal: this.taskJournal,
      cloudConsents: this.cloudConsents, toolLibrary: this.toolLibrary, lineageBudget: this.lineageBudget,
      lifecycle: this.lifecycle, validateStudioAnalysisOption: opts.validateStudioAnalysis,
      validateStudioCommitteeOption: opts.validateStudioCommittee, growthPracticeLookupOption: opts.growthPracticeLookup,
      semanticVerifier: opts.semanticVerifier, resolveWritingMemory: opts.resolveWritingMemory,
      atomic: (fn) => this.atomic(fn), assertAccess: (access) => this.assertAccess(access),
      loadAny: (id) => this.loadAny(id), loadCareer: (id) => this.load(id),
      save: (s, privateJournalOnly) => this.save(s, privateJournalOnly),
      changeAny: (id, fn, access) => this.changeAny(id, fn, access),
      changeCareer: (id, fn, access) => this.change(id, fn, access),
      checkedAny: (id, a, fn) => this.checkedAny(id, a, fn),
      checkedCareer: (id, a, fn) => this.checked(id, a, fn),
      preserveOverflowOutput: (s, text, runGen, fields) => this.preserveOverflowOutput(s, text, runGen, fields),
    };
    this.domainHost = descriptorHost;
    this.descriptors = buildTaskKindDescriptors(descriptorHost);
  }

  private async lockWriter(): Promise<void> {
    if (this.writer) return;
    if (this.lifecycle.closed) fail("host_stopped", 503);
    await privateDirectory(this.opts.directory);
    const file = path.join(this.opts.directory, "career-task-writer.sqlite");
    try {
      const h = await fs.open(file, "wx", 0o600);
      await h.close();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const st = await fs.lstat(file);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) fail("unsafe_task_lock", 503);
    await fs.chmod(file, 0o600);
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;");
      this.writer = db;
    } catch {
      db.close();
      fail("task_single_writer_required", 503);
    }
  }

  private atomic<T>(fn: () => Promise<T>, draining = false): Promise<T> {
    if (this.lifecycle.closed && !draining) return Promise.reject(new CareerTaskError("host_stopped", 503));
    const run = async () => {
      if (this.lifecycle.closed && !draining) fail("host_stopped", 503);
      await this.lockWriter();
      this.lineageBudget.beginAtomicScope();
      this.memberMemo = new Map();
      try {
        return await fn();
      } finally {
        this.lineageBudget.endAtomicScope();
        this.memberMemo = undefined;
      }
    };
    const q = this.writes.then(run, run);
    this.writes = q.catch(() => {});
    return q;
  }

  private async checkWritingMemory(task: CareerTask, access?: CareerTaskAccess) {
    if (!task.writingMemory) return;
    const current = access && await this.opts.resolveWritingMemory?.(task.writingMemory.reference, {
      workspaceKey: task.workspaceKey, resumeId: task.resume.id, sourceFingerprint: task.resume.sourceFingerprint,
    }, access);
    if (!current || digest(current) !== digest(task.writingMemory)) fail("task_memory_invalidated", 409);
  }

  private assertAccess(access?: CareerTaskAccess) { return this.lifecycle.assertAccess(access); }

  private async save(s: AnyStore, privateJournalOnly = false): Promise<void> {
    delete s.task.rootLedger;
    this.lineageBudget.clearMemo();
    this.memberMemo?.clear();
    const released = s.task.status !== "running" ? s.accountClosingId : undefined;
    if (s.task.status !== "running") {
      delete s.careerClosingReserve;
      delete s.accountClosingId;
    }
    if (!privateJournalOnly) {
      s.task.updatedAt = date();
      s.task.revision++;
    }
    if (s.task.kind === "project_understanding") {
      s.task.project.revision = s.task.revision;
      s.task.project.updatedAt = s.task.updatedAt;
      s.task.project.grants = structuredClone(s.grants);
    }
    const meta = await this.taskJournal.write(s);
    if (released) await this.opts.accountBudget?.releaseClosing(released).catch(() => {});
    this.summaryScanner.recordCommitted(s.task.id, meta, s.task);
  }

  private async loadAny(id: string, mode: "recover" | "inspect" = "recover"): Promise<AnyStore> {
    if (mode === "recover") {
      const memoized = this.memberMemo?.get(id);
      if (memoized) return structuredClone(memoized);
    }
    const s = await this.taskJournal.read(id);
    if (!s) fail("task_not_found", 404);
    if (mode === "recover") {
      if (this.lifecycle.recover(s)) await this.save(s);
      this.memberMemo?.set(id, structuredClone(s));
    }
    return s;
  }

  private async load(id: string): Promise<Store> { return careerStore(await this.loadAny(id)); }

  private async changeAny(id: string, fn: AnyChange, access?: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const s = await this.loadAny(id);
      const generation = s.runGeneration;
      const change = await fn(s);
      await this.assertAccess(access);
      if (change !== false) await this.save(s);
      const root = await this.lineageBudget.rootState(s);
      if (change !== false && s.runGeneration !== generation) this.lifecycle.arm(root);
      return this.lineageBudget.view(s, root);
    });
  }

  private async change(id: string, fn: Change, access?: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const s = await this.load(id);
      const change = await fn(s);
      await this.assertAccess(access);
      if (change !== false) await this.save(s);
      return this.lineageBudget.view(s);
    });
  }

  private async checkedAny(id: string, a: Active, fn: AnyChange): Promise<AnyStore> {
    return this.atomic(async () => {
      const s = await this.loadAny(id);
      this.lifecycle.assertOwned(s, a);
      await this.assertAccess(a.access);
      if (isCareerTask(s.task)) await this.checkWritingMemory(s.task, a.access);
      this.lifecycle.assertOwned(s, a);
      charge(s);
      await this.lineageBudget.checkRoot(s, digest(a.runtime.runtimeFingerprint));
      this.lifecycle.assertOwned(s, a);
      await fn(s);
      this.lifecycle.assertOwned(s, a, true);
      await this.save(s);
      const root = await this.lineageBudget.rootState(s);
      s.task.rootLedger = root.ledger;
      this.lifecycle.arm(root);
      this.lifecycle.assertOwned(s, a, true);
      return s;
    });
  }

  private async checked(id: string, a: Active, fn: Change): Promise<Store> {
    return careerStore(await this.checkedAny(id, a, (s) => fn(careerStore(s))));
  }

  private preserveOverflowOutput(s: AnyStore, text: string, runGeneration = s.runGeneration, providerFields: ReturnType<typeof providerJournalFields> = {}) {
    return preserveTaskOverflowOutput(this.opts.directory, s, text, runGeneration, providerFields);
  }

  workspaceBinding(scope: string, access: CareerTaskAccess) {
    return this.atomic(() => this.lineageBudget.inspectWorkspaceBinding(scope, access));
  }
  previewLegacyScopes(scope: string, access?: CareerTaskAccess) {
    const rootScopeKey = TaskRootScopeKeySchema.parse(scope);
    return this.atomic(() => this.lineageBudget.previewLegacyScopesInAtomic(rootScopeKey, access));
  }
  associateLegacyScope(id: string, input: TaskScopeAssociationRequest, access?: CareerTaskAccess) {
    return this.atomic(() => this.lineageBudget.associateLegacyScopeInAtomic(id, input, access));
  }
  async get(id: string) { return this.atomic(async () => this.lineageBudget.view(await this.load(id))); }
  readTask(id: string) { return this.atomic(async () => this.lineageBudget.view(await this.loadAny(id))); }

  createTask(input: CareerTaskCreate, access?: CareerTaskAccess): Promise<CareerTask>;
  createTask(input: FreeChatTaskCreate, access?: CareerTaskAccess): Promise<FreeChatTask>;
  createTask(input: ExperienceRefineTaskCreate, access?: CareerTaskAccess): Promise<ExperienceRefineTask>;
  createTask(input: ProjectUnderstandingTaskCreate, access?: CareerTaskAccess): Promise<ProjectUnderstandingTask>;
  createTask(input: JdMatchTaskCreate, access?: CareerTaskAccess): Promise<JdMatchTask>;
  createTask(input: MockInterviewTaskCreate, access?: CareerTaskAccess): Promise<MockInterviewTask>;
  createTask(input: CoachGuidanceTaskCreate, access?: CareerTaskAccess): Promise<CoachGuidanceTask>;
  createTask(input: InventoryTaskCreate, access?: CareerTaskAccess): Promise<InventoryTask>;
  createTask(input: JdIntakeTaskCreate, access?: CareerTaskAccess): Promise<JdIntakeTask>;
  createTask(input: JdOcrTaskCreate, access?: CareerTaskAccess): Promise<JdOcrTask>;
  createTask(input: StudioCommitteeTaskCreate, access?: CareerTaskAccess): Promise<StudioCommitteeTask>;
  createTask(input: GrowthPracticeTaskCreate, access?: CareerTaskAccess): Promise<GrowthPracticeTask>;
  createTask(input: AgentTaskCreate, access?: CareerTaskAccess): Promise<AgentTask>;
  createTask(input: AgentTaskCreate, access?: CareerTaskAccess) {
    return resolveTaskKindDescriptor(this.descriptors, input.kind).create(input, access);
  }
  create(input: CareerTaskCreate, access?: CareerTaskAccess): Promise<CareerTask> {
    return this.descriptors.resume_tailor.create(input, access) as Promise<CareerTask>;
  }

  dispatch(id: string, command: AgentTaskCommand, expectedRevision: number, access: CareerTaskAccess) {
    if (command.kind === "pause" || command.kind === "revoke") return this.stop(id, expectedRevision, command.kind === "revoke", access);
    if (command.kind === "budget") return this.budget(id, expectedRevision, command.budget, access);
    if ("input" in command) return this.run(id, command.kind, { ...command.input, expectedRevision }, command.runtime, access);
    return fail("invalid_task_command", 422);
  }

  async watch(id: string, afterSequence = 0) {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) fail("invalid_event_cursor", 422);
    const task = await this.readTask(id);
    return { task, taskId: id, cursor: task.events.at(-1)?.sequence ?? 0, events: task.events.filter((e) => e.sequence > afterSequence) };
  }

  async list() {
    return this.atomic(async () => {
      const tasks: CareerTask[] = [];
      for (const id of await this.taskJournal.careerIds()) {
        const s = await this.loadAny(id);
        if (isCareerTask(s.task)) tasks.push(await this.lineageBudget.view(s as Store));
      }
      return tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }

  async listTasks(filter?: { kind?: string; workspaceKey?: string }) {
    return this.atomic(async () => {
      const ids = filter ? await this.taskJournal.matchingWorkspace(filter.kind, filter.workspaceKey) : await this.taskJournal.ids();
      const tasks: AgentTask[] = [];
      for (const id of ids) {
        const store = await this.loadAny(id);
        if (
          !filter ||
          ((filter.kind === undefined || store.task.kind === filter.kind) &&
            (filter.workspaceKey === undefined || store.task.workspaceKey === filter.workspaceKey))
        ) {
          tasks.push(await this.lineageBudget.view(store));
        }
      }
      return tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }

  listTaskSummary(): Promise<AgentTaskListSummary> { return this.summaryScanner.listTaskSummary(); }

  async run(id: string, op: "start" | "resume" | "answer", input: CareerTaskRun, runtime: CareerTaskRuntime, access: CareerTaskAccess) {
    let a: Active | undefined;
    let accepted = false;
    try {
      const data = AgentTaskRunSchema.parse(input);
      const task = await this.atomic(async () => {
        const s = await this.loadAny(id);
        const t = s.task;
        await this.assertAccess(access);
        const descriptor = resolveTaskKindDescriptor(this.descriptors, t.kind);
        if (descriptor.execution === "explicit-step") fail("growth_practice_use_step", 422);
        if (descriptor.checkReplay) {
          const replayed = await descriptor.checkReplay(s, data);
          if (replayed) return replayed;
        }
        checkRevision(s, data.expectedRevision);
        if (isCareerTask(t)) await this.checkWritingMemory(t, access);
        const bindPrepared =
          (op === "start" && canBindPreparedProject(t) && !s.runtimeHash) ||
          Boolean(s.allowRuntimeRebind && t.kind === "project_understanding" && op === "start");
        if (data.runtimeBinding.id === PROJECT_PREPARATION_RUNTIME.id || (!bindPrepared && JSON.stringify(data.runtimeBinding) !== JSON.stringify(t.runtimeBinding))) {
          fail("runtime_binding_changed");
        }
        if (!runtime.runtimeFingerprint || (s.runtimeHash && s.runtimeHash !== digest(runtime.runtimeFingerprint))) {
          fail("runtime_authorization_changed_new_task_required");
        }
        if (runtime.checkEgress) {
          const egressGrants = descriptor.resolveEgressGrants ? await descriptor.resolveEgressGrants(s) : s.grants;
          const taskConsents = await this.cloudConsents.consentsForTask(t.id);
          await runtime.checkEgress(bindGrantsForTaskEgress(t.id, egressGrants, taskConsents));
        }
        if (data.sourceFingerprint !== agentTaskSourceFingerprint(t)) fail("source_changed_new_comparison_required");
        const extraResumeStatuses = descriptor.extraResumeStatuses ?? [];
        if (
          this.lifecycle.has(id) ||
          (op === "start" && t.status !== "ready") ||
          (op === "answer" && t.status !== "awaiting_answer") ||
          (op === "resume" && !(["paused", "interrupted", "budget_exhausted", "failed", ...extraResumeStatuses] as string[]).includes(t.status))
        ) {
          fail("task_not_runnable");
        }
        if (t.kind !== "project_understanding" && data.projectTurn) fail("task_kind_not_supported_by_operation", 422);
        if (t.kind !== "mock_interview" && data.interviewAction) fail("task_kind_not_supported_by_operation", 422);
        if (t.kind !== "free_chat" && data.contextUpdate !== undefined) fail("task_kind_not_supported_by_operation", 422);
        await descriptor.validateRun?.({ store: s as never, op, data, runtime, access });
        await this.lineageBudget.checkRoot(s, digest(runtime.runtimeFingerprint), true);
        await descriptor.applyRunInput?.({ store: s as never, op, data, runtime, access });
        await this.assertAccess(access);
        if (isCareerTask(t)) s.careerResumeHistory = op === "resume";
        if (descriptor.holdsAccountClosing?.(t as never) && runtime.accountClosingId) s.accountClosingId = runtime.accountClosingId;
        if (bindPrepared) {
          t.runtimeBinding = structuredClone(data.runtimeBinding);
          delete s.allowRuntimeRebind;
        }
        s.runtimeHash = digest(runtime.runtimeFingerprint);
        stage(t, "running");
        event(t, "started", op === "start" ? "Bounded execution started." : "Runtime, source fingerprint and consent checked before continuing.");
        a = this.lifecycle.claim(s, runtime, access);
        await this.save(s);
        const root = await this.lineageBudget.rootState(s);
        this.lifecycle.arm(root);
        return this.lineageBudget.view(s);
      });
      if (!a) return task;
      const current = a!;
      const descriptor = resolveTaskKindDescriptor(this.descriptors, task.kind);
      if (descriptor.execution === "explicit-step") fail("growth_practice_use_step", 422);
      accepted = true;
      this.lifecycle.launch(id, current, task.kind, () => descriptor.execute(id, current, op !== "start"));
      return task;
    } finally {
      if (!accepted) {
        if (a) this.lifecycle.release(id, a);
        else this.lifecycle.discard(runtime);
      }
    }
  }

  cancelActive(id: string, expectedStartRevision?: number) { return this.lifecycle.cancel(id, expectedStartRevision); }
  invalidateSession(session: string) { return this.lifecycle.invalidateSession(session); }
  close() { return this.lifecycle.close(); }
  readOutput(id: string, outputId: string) {
    return this.atomic(async () => readTaskOverflowOutput(this.opts.directory, (await this.loadAny(id)).task, outputId));
  }

  async currentStudioCommittee(id: string, access: CareerTaskAccess) {
    return (await loadCommitteeCurrent(this.domainHost, id, access, false)).task;
  }
  async checkStudioCommitteeWording(id: string, approval: StudioCommitteeWordingCheck, access: CareerTaskAccess) {
    await loadCommitteeCurrent(this.domainHost, id, access, true, true, approval);
    return { checked: true as const };
  }
  async describeStudioCommittee(id: string, access: CareerTaskAccess) {
    const current = await loadCommitteeCurrent(this.domainHost, id, access, true, false);
    return { task: current.task, snapshot: current.snapshot! };
  }
  async reviewStudioCommittee(id: string, access: CareerTaskAccess) {
    const current = await loadCommitteeCurrent(this.domainHost, id, access, true);
    return { ...current, snapshot: current.snapshot! };
  }
  async currentStudioAnalysis(id: string, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const stored = await this.loadAny(id);
      if (stored.task.kind !== "studio_analysis") fail("task_kind_not_supported_by_operation", 422);
      await validateStudioAnalysisTask(this.domainHost, stored.task, access);
      return this.lineageBudget.view(stored);
    });
  }

  uploadOcrImage(id: string, imageId: string, input: JdOcrUpload, access: CareerTaskAccess) {
    return uploadJdOcrImage(this.domainHost, id, imageId, input, access);
  }
  readOcrImage(id: string, imageId: string, access: CareerTaskAccess) {
    return readJdOcrImage(this.domainHost, id, imageId, access);
  }
  stepGrowthPractice(id: string, input: GrowthPracticeStep, access?: CareerTaskAccess) {
    return stepGrowthPracticeTask(this.domainHost, id, input, access);
  }
  reviewJdMatch(id: string, revision: number, decisions: z.infer<typeof JdMatchReviewSchema>, access?: CareerTaskAccess) {
    return reviewJdMatchProposals(this.domainHost, id, revision, decisions, access);
  }
  replayProjectTurn(id: string, input: UnderstandingTurnInput, access?: CareerTaskAccess) {
    return replayProjectUnderstandingTurn(this.domainHost, id, input, access);
  }
  updateProjectSource(id: string, revision: number, sourceText: string, access?: CareerTaskAccess) {
    return updateProjectUnderstandingSource(this.domainHost, id, revision, sourceText, access);
  }
  grantProject(id: string, revision: number, explicitPath: string, access?: CareerTaskAccess) {
    return grantProjectLocalPath(this.domainHost, id, revision, explicitPath, access);
  }
  grantProjectRemote(id: string, revision: number, remoteInput: RemoteGrantRequest, access?: CareerTaskAccess) {
    return grantProjectRemoteSource(this.domainHost, id, revision, remoteInput, access);
  }
  revokeProjectGrant(id: string, revision: number, grantId: string, access?: CareerTaskAccess, options: { purgeExcerpts?: boolean } = {}) {
    return revokeProjectSourceGrant(this.domainHost, id, revision, grantId, access, options);
  }
  rebuildProjectPublicContext(id: string, revision: number, access?: CareerTaskAccess) {
    return rebuildProjectPublicOnlyContext(this.domainHost, id, revision, access);
  }
  checkProjectRemoteGrantLatest(id: string, revision: number, grantId: string, access?: CareerTaskAccess) {
    return checkProjectRemoteLatest(this.domainHost, id, revision, grantId, access);
  }
  cancelProject(id: string, expectedTurnCount: number, access?: CareerTaskAccess) {
    return cancelProjectTurn(this.domainHost, id, expectedTurnCount, access);
  }
  confirmProject(id: string, revision: number, summaryHash: string, access?: CareerTaskAccess) {
    return confirmProjectUnderstanding(this.domainHost, id, revision, summaryHash, access);
  }

  listInstalledTools() { return this.atomic(() => this.toolLibrary.listInstalled()); }
  installTool(id: string, revision: number, versionId: string, sourceHash: string, access: CareerTaskAccess) {
    return this.change(id, (s) => this.toolLibrary.installFromStore(s, id, revision, versionId, sourceHash, (acc) => this.assertAccess(acc), access), access);
  }
  async revokeTool(versionId: string, sourceHash: string, access: CareerTaskAccess) {
    await this.atomic(() => this.toolLibrary.markRevoked(versionId, sourceHash, (acc) => this.assertAccess(acc), access));
    for (const [id, a] of this.lifecycle.entries()) {
      const task = await this.readTask(id);
      if (isCareerTask(task) && (task.toolPolicy?.installedVersionIds.includes(versionId) || task.tools?.some((t) => t.versionId === versionId))) {
        await this.lifecycle.stop(id, a, "paused", "tool_version_revoked");
      }
    }
  }

  stop(id: string, revision: number, revoke = false, access?: CareerTaskAccess) {
    return this.atomic(() => stopTaskTreeInAtomic(this.domainHost, id, revision, revoke, access));
  }
  pauseGroup(id: string, revision: number, access?: CareerTaskAccess) {
    return this.atomic(() => pauseTaskGroupInAtomic(this.domainHost, id, revision, access));
  }
  budget(id: string, revision: number, budget: CareerTaskBudget, access?: CareerTaskAccess) {
    return this.changeAny(id, (s) => this.lineageBudget.adjustRootBudget(s, id, revision, budget), access);
  }
  receipt(id: string, input: z.infer<typeof CareerTaskReceiptSchema>, access?: CareerTaskAccess) {
    return recordCareerDraftReceipt(this.domainHost, id, input, access);
  }
  checkDraftSources(id: string, input: z.infer<typeof CareerTaskReviewCheckSchema>, access: CareerTaskAccess) {
    return checkCareerDraftForAdoption(this.domainHost, id, input, access, undefined, task => this.checkWritingMemory(task, access));
  }
  fact(id: string, revision: number, text: string, refs: string[], access?: CareerTaskAccess) {
    return proposeCareerStatementFact(this.domainHost, id, revision, text, refs, access);
  }
  decideFact(id: string, revision: number, factId: string, approve: boolean, access?: CareerTaskAccess) {
    return decideCareerStatementFact(this.domainHost, id, revision, factId, approve, access);
  }
}
