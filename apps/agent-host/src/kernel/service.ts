import { recordCommittedUiShadow } from "./ui-capability-shadow.js";
import { redactTaskPrivateThought } from "../tasks/public-execution-summary.js";
import { invalidatePendingFacts, redactCareerSources } from "./career-source-access.js";
import { recordReviewOutcome } from "../memory/usage.js";
import { updatePractice, type ReadRetests } from "../memory/practice-cues.js";
import { bindChatPreferences } from "../memory/working-context.js";
import { turnSourceExclusions } from "./presentation-coverage.js";
import { mountTaskMemory } from "../memory/mount.js";
import { reviseDraft } from "../memory/draft-feedback.js";
import { capturePractice, consolidate, groupMemory, practiceGaps, publishPages, visiblePages, withdrawPractice, type MemoryReasoner } from "../memory/consolidation.js";
import type { DraftFeedback, MemoryReviewView } from "@better-me/agent-contracts";
import type { TaskFactoryHost } from "./core-task-factories.js";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  investigationFolders, type InvestigationFolder, agentTaskSourceFingerprint, AgentTaskRunSchema, canBindPreparedProject, canContinueStoppedFreeChat, CareerTaskForkSchema, CareerTaskReceiptSchema, CareerTaskReviewCheckSchema,
  isCareerTask, JdMatchReviewSchema, PROJECT_PREPARATION_RUNTIME, TaskRootScopeKeySchema,
  type AgentTask, type AgentTaskCreate, type AgentTaskListSummary, type CareerTask, type CareerTaskBudget,
  type CareerTaskCreate, type CoachGuidanceTask, type CoachGuidanceTaskCreate, type ExperienceRefineTask,
  type ExperienceRefineTaskCreate, type FreeChatTask, type FreeChatTaskCreate, type GrowthPracticeStep,
  type GrowthPracticeTask, type GrowthPracticeTaskCreate, type InventoryTask, type InventoryTaskCreate,
  type JdIntakeTask, type JdIntakeTaskCreate, type JdMatchTask, type JdMatchTaskCreate, type JdOcrTask,
  type JdOcrTaskCreate, type JdOcrUpload, type MockInterviewTask, type MockInterviewTaskCreate,
  type ProjectUnderstandingTask, type ProjectUnderstandingTaskCreate, type RemoteGrantRequest,
  type StudioAnalysisTask, type StudioCommitteeTask, type StudioCommitteeTaskCreate, type StudioCommitteeWordingCheck,
  type TaskScopeAssociationRequest, type UnderstandingTurnInput, type CorrectionMemoryCommand, type TaskMemoryScope,
  type TaskMemoryReference, type ProjectMemoryCommand, type MemoryPreferencesCommand, type MemoryReviewCommand, type MemorySkillCommand,
} from "@better-me/agent-contracts";
import type { StudioContext } from "@better-me/agent-contracts/career-studio";
import type { RecoveryDocument } from "@better-me/core/document";
import type { z } from "zod";
import { StudioError, type StudioArtifactStore } from "../career-studio/storage.js";
import { privateDirectory, readPrivateJson, writePrivateJson } from "../identity/private-json.js";
import { CorrectionMemories, type CorrectionTarget } from "../memory/correction-memories.js";
import { ProjectMemories } from "../memory/project-memories.js";
import { MemoryPreferences, MemoryReview } from "../memory/memory-review.js";
import { MemorySkills } from "../memory/memory-skills.js";
import { bindGrantsForTaskEgress } from "../sources/egress-policy.js";
import type { AccountModelBudget } from "../tasks/account-dispatch.js";
import { CareerTaskError, digest } from "../tasks/evidence.js";
import type { providerJournalFields } from "../tasks/provider-observation.js";
import { EvidenceBroker } from "../understanding/evidence-broker.js";
import type { SemanticVerifier } from "../verification/semantic-verifier.js";
import { TaskCloudConsentStore } from "./cloud-consent-store.js";
import { careerCheckpoints, confirmedPlanHash, recordCareerCheckpoint } from "./career-checkpoints.js";
import { recordAgentTrace } from "./agent-execution-trace.js";
import { restoreCareerNode } from "./career-node-replay.js";
import { replayTaskNode } from "./task-replay.js";
import { writingAnswerEvidence, writingEvidence } from "./resume-text.js";
import { SharedCareerWorkspace } from "./shared-career-workspace.js";
import {
  decideCareerStatementFact, loadCommitteeCurrent, pauseTaskGroupInAtomic, proposeCareerStatementFact,
  readJdOcrImage, recordCareerDraftReceipt, reviewJdMatchProposals, stepGrowthPracticeTask,
  stopTaskTreeInAtomic, uploadJdOcrImage, validateStudioAnalysisTask,
} from "./domain-task-mutations.js";
import { JdOcrImageStore } from "./jd-ocr-images.js";
import {
  careerStore, charge, checkRevision, date, event, fail, hold, projectStore, stage,
  type AgentTaskCommand, type AnyChange, type AnyStore, type CareerTaskAccess, type CareerTaskRun,
  type CareerTaskRuntime, type Change, type Store,
} from "./kernel-helpers.js";
import { TaskLineageAndBudgetController } from "./lineage-and-budget.js";
import {
  cancelProjectTurn, checkProjectRemoteLatest, confirmProjectUnderstanding, grantProjectLocalPath,
  grantProjectRemoteSource, rebuildProjectPublicOnlyContext, replayProjectUnderstandingTurn, recordProjectUnderstandingFact,
  revokeProjectSourceGrant, updateProjectUnderstandingSource,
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
import { TaskCommitSignal } from "./task-commit-signal.js";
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
  hostFilesystemAccess?: import("../sources/host-filesystem-access.js").HostFilesystemAccess;
  /** Synchronous, read-only observers of committed turn boundaries. */
  onTurnStarted?: (task: AgentTask) => void;
  onTurnSettled?: (task: AgentTask) => void;
  ownerId: string;
  directory: string;
  storageMode?: TaskStorageMode;
  uiCapabilityExperiment?: import("../tasks/ui-capability-observation.js").UiCohortInput["experiment"];
  resolveWritingMemory?: TaskFactoryHost["resolveWritingMemory"];
  correctionMemoryStore?: () => StudioArtifactStore;
  memoryReasoner?: MemoryReasoner;
  resolvedInterviewSources?: (ids: string[], access: CareerTaskAccess) => ReturnType<ReadRetests>;
  broker?: EvidenceBroker;
  accountBudget?: AccountModelBudget;
  validateStudioAnalysis?: (task: StudioAnalysisTask, access: CareerTaskAccess) => Promise<void>;
  validateStudioCommittee?: (task: StudioCommitteeTask, access: CareerTaskAccess) => Promise<StudioContext>;
  growthPracticeLookup?: (input: { taskId: string; sourceId: string; sourceText: string; sourceHash: string }) => Promise<string>;
  /** Optional local second opinion after the deterministic draft guards; each check is a charged task tool call. */
  semanticVerifier?: SemanticVerifier;
}

/** Only this executor has no outside writes and already reloads committed
 * observations before a new local model step. Everything else fails closed. */
function localReadonlyInvestigation(task: AgentTask): task is FreeChatTask {
  if (task.kind !== "free_chat" || task.responseContract || task.replay || task.runtimeBinding.location !== "local") return false;
  const choice = task.conversation.context?.investigation;
  const latest = task.conversation.messages.at(-1);
  return !!choice?.projects.length && !choice.allowComputation && !choice.allowExternalModel
    && latest?.role === "user" && choice.messageId === latest.id && !latest.attachments?.length;
}

/** One instance per authenticated owner (never per tab). Operations serialize before publication; no credential is part of Store. */
export class AgentTaskKernel {
  private readonly lifecycle: TaskRunLifecycle;
  private readonly taskJournal: TaskJournalStore;
  private readonly broker: EvidenceBroker;
  private readonly images: JdOcrImageStore;
  private readonly scopes: TaskScopeAssociations;
  private readonly sharedCareerWorkspace: SharedCareerWorkspace;
  private readonly materialRevocations = new Map<string, ReadonlySet<string>>();
  private readonly cloudConsents: TaskCloudConsentStore;
  private readonly toolLibrary: TaskToolLibraryStore;
  private readonly summaryScanner: TaskSummaryScanner;
  private readonly lineageBudget: TaskLineageAndBudgetController;
  private readonly domainHost: TaskFactoryHost;
  private readonly descriptors: TaskKindDescriptorTable;
  private writes: Promise<unknown> = Promise.resolve();
  private reviewController?: AbortController;
  private memoryReviewTimer?: ReturnType<typeof setTimeout>;
  private writer?: DatabaseSync;
  private memberMemo?: Map<string, AnyStore>;

  constructor(private readonly opts: AgentTaskKernelOptions) {
    this.sharedCareerWorkspace = new SharedCareerWorkspace(path.join(opts.directory, "shared-career-workspace-v1"), opts.ownerId);
    this.broker = opts.broker ?? new EvidenceBroker({ forbiddenRoots: [opts.directory], hostFilesystemAccess: opts.hostFilesystemAccess });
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
        clearTimeout(this.memoryReviewTimer);
        this.reviewController?.abort();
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
      observeUiShadow:(s,receipt)=>recordCommittedUiShadow(path.join(opts.directory,"ui-capability-v1"),opts.ownerId,s,receipt,opts.uiCapabilityExperiment??"real_authorized"),
      ownerId: opts.ownerId, broker: this.broker, images: this.images, taskJournal: this.taskJournal,
      cloudConsents: this.cloudConsents, toolLibrary: this.toolLibrary, lineageBudget: this.lineageBudget,
      lifecycle: this.lifecycle, validateStudioAnalysisOption: opts.validateStudioAnalysis,
      validateStudioCommitteeOption: opts.validateStudioCommittee, growthPracticeLookupOption: opts.growthPracticeLookup,
      semanticVerifier: opts.semanticVerifier,
      mountMemory: (task, access) => this.mountMemory(task, access),
      resolveWritingMemory: (reference, scope, access, target) => this.resolveWritingMemory(reference, scope, access, target),
      atomic: (fn) => this.atomic(fn), assertAccess: (access) => this.assertAccess(access),
      loadAny: (id) => this.loadAny(id), loadCareer: (id) => this.load(id),
      historyRevoked: (workspaceKey, historyId) => this.historyRevoked(workspaceKey, historyId),
      save: (s, privateJournalOnly) => this.save(s, privateJournalOnly),
      changeAny: (id, fn, access) => this.changeAny(id, fn, access),
      changeCareer: (id, fn, access) => this.change(id, fn, access),
      checkedAny: (id, a, fn) => this.checkedAny(id, a, fn),
      inspectAny: (id, a, fn) => this.checkedAny(id, a, fn, true),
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

  private correctionMemories() {
    const store = this.opts.correctionMemoryStore?.();
    if (!store) fail("correction_memory_unavailable", 503);
    return new CorrectionMemories(store, async id => (await this.load(id)).task);
  }

  private async resolveWritingMemory(reference: TaskMemoryReference, scope: TaskMemoryScope, access: CareerTaskAccess, target: CorrectionTarget) {
    const correction = this.opts.correctionMemoryStore && await this.correctionMemories().resolve(reference, scope, target);
    const skill = !correction && this.opts.correctionMemoryStore
      ? await this.memorySkills().resolve(reference, scope, target) : undefined;
    const store = this.opts.correctionMemoryStore?.();
    const project = !correction && !skill && store
      ? await this.projectMemories(store).resolve(reference, scope, target, () => this.assertAccess(access)) : undefined;
    return correction ?? skill ?? project ?? this.opts.resolveWritingMemory?.(reference, scope, access, target);
  }

  listCorrectionMemories(scope: TaskMemoryScope | undefined, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      return this.correctionMemories().list(scope);
    });
  }

  changeCorrectionMemory(command: CorrectionMemoryCommand, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const result = await this.correctionMemories().command(command, () => this.assertAccess(access));
      if (command.action !== "prepare") this.scheduleMemory(access);
      return result;
    });
  }

  private projectMemories(store: StudioArtifactStore) {
    return new ProjectMemories(store, async id => projectStore(await this.loadAny(id)), this.broker);
  }

  projectMemory(command: ProjectMemoryCommand | undefined, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const store = this.opts.correctionMemoryStore?.();
      if (!store) fail("project_memory_unavailable", 503);
      const memory = this.projectMemories(store);
      if (!command) return memory.list();
      const result = await memory.command(command, () => this.assertAccess(access));
      if (command.action === "save" || command.action === "revoke") this.scheduleMemory(access);
      return result;
    });
  }

  memoryPreferences(command: MemoryPreferencesCommand, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const store = this.opts.correctionMemoryStore?.();
      if (!store) fail("correction_memory_unavailable", 503);
      return new MemoryPreferences(store).command(command);
    });
  }

  private memorySkills() {
    const store = this.opts.correctionMemoryStore?.();
    if (!store) fail("correction_memory_unavailable", 503);
    return new MemorySkills(store, this.correctionMemories());
  }

  memorySkill(command: MemorySkillCommand | undefined, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const library = this.memorySkills();
      return command ? [await library.command(command, () => this.assertAccess(access))] : library.list();
    });
  }

  private availableMemory() {
    try { return this.opts.correctionMemoryStore?.(); }
    catch (error) {
      // An unavailable optional projection must not invalidate an existing task journal.
      if (error instanceof StudioError && error.status === 503) return;
      throw error;
    }
  }

  private readonly readInterview = async (id: string) => {
    const stored = await this.taskJournal.read(id);
    if (stored?.task.kind === "mock_interview") return stored.task;
  };

  private readRetests(access: CareerTaskAccess): ReadRetests {
    return ids => this.opts.resolvedInterviewSources?.(ids, access) ?? Promise.resolve([]);
  }

  private mountMemory(task: CareerTask | MockInterviewTask, access: CareerTaskAccess) {
    const store = this.availableMemory();
    if (!store && task.memoryMount?.skills.length) fail("task_memory_invalidated", 409);
    return store ? mountTaskMemory(task, store, this.correctionMemories(), this.projectMemories(store), this.readInterview,
      () => this.assertAccess(access), this.readRetests(access)) : Promise.resolve();
  }

  private armReview(state: MemoryReviewView, access: CareerTaskAccess) {
    clearTimeout(this.memoryReviewTimer);
    this.memoryReviewTimer = undefined;
    if (state.status !== "waiting" || !state.dueAt || this.lifecycle.closed) return;
    this.memoryReviewTimer = setTimeout(() => {
      this.memoryReviewTimer = undefined;
      void this.memoryReview({ action: "read" }, access).catch(() => {
        // An expired lease leaves the persisted job available to the next authenticated session.
      });
    }, Math.max(100, Date.parse(state.dueAt) - Date.now()));
    this.memoryReviewTimer.unref();
  }

  private scheduleMemory(access: CareerTaskAccess) {
    const store = this.availableMemory();
    if (!store) return;
    this.reviewController?.abort();
    this.armReview(new MemoryReview(store, () => this.correctionMemories().list()).defer(), access);
  }

  async restoreMemorySchedule(access: CareerTaskAccess) {
    if (!this.opts.correctionMemoryStore || this.memoryReviewTimer || this.reviewController) return;
    await this.atomic(async () => {
      await this.assertAccess(access);
      const store = this.availableMemory();
      if (!store) return;
      this.armReview(new MemoryReview(store, () => this.correctionMemories().list()).current(), access);
    });
  }

  async memoryReview(command: MemoryReviewCommand, access: CareerTaskAccess): Promise<MemoryReviewView> {
    const check = () => this.assertAccess(access);
    const snapshot = async (store: StudioArtifactStore) => {
      const notes = await this.correctionMemories().list();
      return { notes, groups: groupMemory(notes, await this.projectMemories(store).reviewable()) };
    };
    const start = await this.atomic(async () => {
      await check();
      const store = this.opts.correctionMemoryStore?.();
      if (!store) fail("correction_memory_unavailable", 503);
      const worker = new MemoryReview(store, () => this.correctionMemories().list());
      if (command.action === "forget_practice") withdrawPractice(store, command.id);
      if (command.action === "practice_state") updatePractice(store, command);
      let state = worker.current();
      if (command.action === "cancel" || command.action === "schedule") {
        state = await worker.command(command, check);
        this.reviewController?.abort();
      }
      const due = command.action === "read" && state.status === "waiting" && Date.parse(state.dueAt!) <= Date.now();
      const busy = this.lifecycle.entries().length > 0 || Boolean(this.reviewController);
      if (busy && command.action === "review" && command.recompile) fail("memory_review_busy", 409);
      if (due && busy && !this.reviewController) state = worker.defer();
      const { notes, groups } = await snapshot(store);
      if ((!due && command.action !== "review") || busy) {
        if (!this.reviewController) this.armReview(state, access);
        const active = new Set(notes.filter(item => item.status === "active").map(item => item.reference.id));
        return { view: { ...state, suggestions: state.suggestions.filter(item => item.references.every(ref => active.has(ref.id))),
          pages: visiblePages(store, groups), practice: await practiceGaps(store, this.readInterview, undefined, this.readRetests(access)) } };
      }
      const controller = new AbortController();
      this.reviewController = controller;
      clearTimeout(this.memoryReviewTimer);
      this.memoryReviewTimer = undefined;
      return { store, worker, state, groups, controller };
    });
    if (start.view) return start.view;
    const { store, worker, state, groups, controller } = start;
    try {
      const generated = await consolidate(groups, store, this.opts.memoryReasoner, controller.signal, check,
        command.action === "review" ? command.recompile : undefined);
      return await this.atomic(async () => {
        await check();
        controller.signal.throwIfAborted();
        const current = await snapshot(store);
        await check();
        if (worker.current().revision !== state.revision) return worker.current();
        const suggestions = publishPages(store, current.groups, generated, current.notes);
        // Rebuilding a single page does not consume a pending workspace-wide job.
        const partial = command.action === "review" && command.recompile && state.status === "waiting";
        const next = partial ? { ...state, suggestions } : worker.publish(state.revision, suggestions);
        return { ...next, pages: visiblePages(store, current.groups), practice: await practiceGaps(store, this.readInterview, undefined, this.readRetests(access)) };
      });
    } finally {
      if (this.reviewController === controller) {
        this.reviewController = undefined;
        if (command.action === "review" && !controller.signal.aborted && !this.lifecycle.closed) {
          this.armReview(worker.current(), access);
        }
      }
    }
  }

  async draftFeedback(input: DraftFeedback, access: CareerTaskAccess) {
    const result = await this.change(input.taskId, async stored => {
      await this.checkWritingMemory(stored.task, access);
      const before = stored.task.draft;
      const evidenceCount = stored.task.evidence.length;
      const point = stored.task.checkpoints?.slice().reverse().find(checkpoint => checkpoint.kind === "draft");
      reviseDraft(stored.task, input);
      if (before && point && point.draftHash === before.hash) {
        (stored.reviewHistory ??= {})[point.sequence] = { draft: before, evidenceCount };
      }
      event(stored.task, "draft", input.action === "edit" ? "User revised one draft proposal. Review again before adoption." : "User rejected one proposal.");
    }, access);
    this.scheduleMemory(access);
    return result;
  }

  private async checkWritingMemory(task: CareerTask, access?: CareerTaskAccess) {
    if (task.status === "awaiting_review" && task.memoryMount && access) await this.mountMemory(task, access);
    if (!task.writingMemory) return;
    const current = access && await this.resolveWritingMemory(task.writingMemory.reference, {
      workspaceKey: task.workspaceKey, resumeId: task.resume.id, sourceFingerprint: task.resume.sourceFingerprint,
    }, access, { fields: task.resume.fields,
      carryFieldId: task.writingMemory.purpose === "recheck_correction" ? task.writingMemory.carriedFieldId : undefined });
    if (current?.purpose === "recheck_project_evidence" && task.writingMemory.purpose === current.purpose) {
      const previous = { ...task.writingMemory, drift: undefined };
      if (digest({ ...current, drift: undefined }) !== digest(previous)) fail("task_memory_invalidated", 409);
      task.writingMemory = current;
    } else if (!current || digest(current) !== digest(task.writingMemory)) fail("task_memory_invalidated", 409);
  }

  private assertAccess(access?: CareerTaskAccess) { return this.lifecycle.assertAccess(access); }

  private async save(s: AnyStore, privateJournalOnly = false, retainSiblings = false): Promise<void> {
    delete s.task.rootLedger;
    this.lineageBudget.clearMemo();
    // Only a checked, single-record commit can reuse other members inside
    // this writer turn. Never carry a member across owner transactions.
    if (retainSiblings) this.memberMemo?.delete(s.task.id);
    else this.memberMemo?.clear();
    const released = s.task.status !== "running" ? s.accountClosingId : undefined;
    if (s.task.status !== "running") {
      delete s.careerClosingReserve;
      delete s.accountClosingId;
    }
    if (!privateJournalOnly) {
      s.task.updatedAt = date();
      s.task.revision++;
      if (isCareerTask(s.task)) recordCareerCheckpoint(careerStore(s));
      else recordAgentTrace(s);
    }
    if (s.task.kind === "project_understanding") {
      // Fence dependent requests before waiting for the durable write or mirror.
      this.lifecycle.fenceProjectReaders(s.task.id, s.task.revision);
      s.task.project.revision = s.task.revision;
      s.task.project.updatedAt = s.task.updatedAt;
      s.task.project.grants = structuredClone(s.grants);
    }
    const meta = await this.taskJournal.write(s);
    if (released) await this.opts.accountBudget?.releaseClosing(released).catch(() => {});
    this.summaryScanner.recordCommitted(s.task.id, meta, s.task);
    if (!privateJournalOnly) this.commits.publish(s.task.id, s.task.revision);
    if (!privateJournalOnly && s.task.status !== "running" && this.opts.onTurnSettled) {
      try { this.opts.onTurnSettled(s.task); }
      catch { /* A disconnected observer cannot undo a durable task commit. */ }
    }
    if (privateJournalOnly || !this.opts.correctionMemoryStore) return;
    const task = s.task;
    if (isCareerTask(task) && task.branch && task.revision === 1) return;
    const recoverableAnswer = isCareerTask(task) && task.writingConfirmation &&
      ["paused", "failed", "interrupted", "budget_exhausted"].includes(task.status);
    if (!recoverableAnswer && !["completed", "awaiting_review", "revoked"].includes(task.status) && !s.grants.some(g => g.revokedAt)) return;
    if (!isCareerTask(task) && task.kind !== "mock_interview" && task.kind !== "project_understanding") return;
    if (!this.availableMemory()) return;
    const access = this.lifecycle.get(task.id)?.access;
    if (isCareerTask(task) && task.workflow && (recoverableAnswer || task.status === "awaiting_review" || task.status === "completed")) {
      this.correctionMemories().capture(task);
      if (task.status === "awaiting_review" || task.status === "completed") {
        try {
          recordReviewOutcome(this.opts.correctionMemoryStore(), task);
        } catch (error) {
          // Optional local ranking must not fail an already committed adoption.
          if (!(error instanceof StudioError)) throw error;
        }
      }
      if (access) this.scheduleMemory(access);
    } else if (task.kind === "mock_interview" && task.status === "completed" && task.interview.receipt) {
      capturePractice(this.opts.correctionMemoryStore(), task);
      if (access) this.scheduleMemory(access);
    } else if (task.kind === "project_understanding" && (task.status === "completed" || s.grants?.some(g => g.revokedAt))) {
      this.projectMemories(this.opts.correctionMemoryStore()).capture(projectStore(s));
    }
  }

  private async loadAny(id: string, mode: "recover" | "inspect" = "recover"): Promise<AnyStore> {
    if (mode === "recover") {
      const memoized = this.memberMemo?.get(id);
      if (memoized) return structuredClone(memoized);
    }
    const s = await this.taskJournal.read(id);
    if (!s) fail("task_not_found", 404);
    redactTaskPrivateThought(s.task);
    if (mode === "recover") {
      // Older journals have no dispatch cursors. Keep their checkpoints,
      // without assigning a current generation or restart target to past calls.
      if (s.lastTracedSequence === undefined) {
        s.lastTracedSequence = s.task.events.at(-1)?.sequence ?? 0;
        if (isCareerTask(s.task)) s.task.checkpoints ??= careerCheckpoints(s.task);
      }
      if (this.lifecycle.recover(s)) await this.save(s);
      if (isCareerTask(s.task) && s.task.sourceHistoryId && !s.task.sourceHistoryRevoked &&
          await this.historyRevoked(s.task.workspaceKey, s.task.sourceHistoryId)) {
        this.applyHistoryRevocation(careerStore(s));
        await this.save(s);
      }
      if (isCareerTask(s.task) && s.task.workflow && s.task.materials.length && this.applyMaterialRevocations(careerStore(s), await this.readMaterialRevocations(s.task))) {
        event(s.task, "stopped", "Recovered the latest committed material access restrictions.");
        await this.save(s);
      }
      this.memberMemo?.set(id, structuredClone(s));
    }
    return s;
  }

  private materialRevocationPath(task: CareerTask) {
    return path.join(this.opts.directory, "material-revocations-v1", `${digest(task.rootTaskId ?? task.id)}.json`);
  }

  private historyRevocationPath(workspaceKey: string, historyId: string) {
    return path.join(this.opts.directory, "history-revocations-v1", `${digest([workspaceKey, historyId])}.json`);
  }

  private async historyRevoked(workspaceKey: string, historyId: string) {
    return await readPrivateJson(this.historyRevocationPath(workspaceKey, historyId)) !== undefined;
  }

  private applyHistoryRevocation(store: Store) {
    const task = store.task;
    delete store.reviewHistory;
    delete store.focusedRestart;
    task.sourceHistoryRevoked = true;
    delete task.reviewComparisons;
    for (const item of task.evidence) {
      if (item.kind === "resume" || item.sourceId.startsWith("review:")) item.revokedSource = true;
    }
    invalidatePendingFacts(task);
    if (task.status !== "completed" && task.status !== "revoked") {
      hold(store, "paused", "checkpoint_source_unavailable");
      delete task.draft;
      delete task.question;
      delete task.questionEvidenceIds;
      delete task.writingPlan;
      delete task.writingConfirmation;
      task.resume.fields = task.resume.fields.map(item => ({ ...item, originalText: "[撤回的历史版本]" }));
    }
    event(task, "stopped", "The linked history snapshot was removed by its owner.");
  }

  revokeCareerHistory(workspaceKey: string, historyId: string, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const ids = await this.taskJournal.matchingWorkspace(undefined, workspaceKey);
      const changed: Store[] = [];
      for (const id of ids) {
        const store = await this.loadAny(id);
        if (isCareerTask(store.task) && store.task.workspaceKey === workspaceKey &&
            store.task.sourceHistoryId === historyId && !store.task.sourceHistoryRevoked) changed.push(careerStore(store));
      }
      await this.assertAccess(access);
      await writePrivateJson(this.historyRevocationPath(workspaceKey, historyId), { at: date() });
      this.memberMemo?.clear();
      await this.lifecycle.commitStops(changed.map(store => ({
        store, reason: "checkpoint_source_unavailable", change: () => this.applyHistoryRevocation(store),
      })));
    });
  }

  private async readMaterialRevocations(task: CareerTask): Promise<ReadonlySet<string>> {
    const filename = this.materialRevocationPath(task);
    const cached = this.materialRevocations.get(filename);
    if (cached) return cached;
    const raw = await readPrivateJson(filename);
    if (raw !== undefined && (!Array.isArray(raw) || raw.some(value => typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)))) {
      fail("material_revocation_state_invalid", 503);
    }
    const result = new Set<string>(raw as string[] | undefined);
    if (this.materialRevocations.size >= 2000) this.materialRevocations.clear();
    this.materialRevocations.set(filename, result);
    return result;
  }

  private applyMaterialRevocations(store: Store, keys: ReadonlySet<string>) {
    const task = store.task;
    const revoked = new Set(task.materials.filter(item => keys.has(digest(item))).map(item => `material:${item.id}`));
    if (!revoked.size) return false;
    delete store.focusedRestart;
    delete store.reviewHistory;
    delete store.questionPlanHashes;
    task.materials = task.materials.filter(item => !revoked.has(`material:${item.id}`));
    for (const item of task.evidence) if (revoked.has(item.sourceId)) item.revokedSource = true;
    invalidatePendingFacts(task);
    delete task.writingPlan;
    delete task.writingConfirmation;
    delete task.reviewComparisons;
    if (task.status !== "completed") {
      delete task.draft;
      delete task.question;
      delete task.questionEvidenceIds;
      if (!["revoked", "ready"].includes(task.status)) stage(task, "paused", "material_access_revoked");
    }
    return true;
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

  private async checkedAny(id: string, a: Active, fn: AnyChange, inspect = false): Promise<AnyStore> {
    return this.atomic(async () => {
      const s = await this.loadAny(id);
      this.lifecycle.assertOwned(s, a);
      await this.assertAccess(a.access);
      if (s.task.kind === "free_chat" && !s.task.responseContract && s.task.runtimeBinding.location === "local") {
        const store = turnSourceExclusions(s.task).memory ? undefined : this.availableMemory();
        bindChatPreferences(s.task, store ? new MemoryPreferences(store).current() : []);
      }
      if (isCareerTask(s.task)) await this.checkWritingMemory(s.task, a.access);
      if (isCareerTask(s.task) || s.task.kind === "mock_interview") await this.mountMemory(s.task, a.access);
      this.lifecycle.assertOwned(s, a);
      if (this.memberMemo && s.task.kind === "free_chat" && s.task.conversation.context?.investigation) {
        const projects = s.task.conversation.context.investigation.projects;
        await this.taskJournal.warmInvestigationProjects(projects.map(ref => ref.sessionId), this.memberMemo);
      }
      charge(s);
      await this.lineageBudget.checkRoot(s, digest(a.runtime.runtimeFingerprint));
      this.lifecycle.assertOwned(s, a);
      await fn(s);
      this.lifecycle.assertOwned(s, a, true);
      // The heartbeat persists elapsed time. Read-only checks use a detached copy,
      // without advancing the revision or notifying observers of phantom changes.
      if (!inspect) await this.save(s, false, true);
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
  private readonly commits = new TaskCommitSignal();
  waitForCommit(id: string, after: number, signal: AbortSignal) {
    return this.commits.wait(id, after, signal);
  }
  // AG-UI consumes only the current task's progress, never the root ledger.
  private readonly observations = new Map<string, Promise<AgentTask>>();
  readForObservation(id: string) {
    let pending = this.observations.get(id);
    if (!pending) {
      pending = this.atomic(async () => {
        const { task } = await this.loadAny(id);
        if (isCareerTask(task)) redactCareerSources(task);
        return task;
      }).finally(() => this.observations.delete(id));
      this.observations.set(id, pending);
    }
    return pending;
  }

  readTask(id: string) {
    return this.atomic(async () => {
      const store = await this.loadAny(id);
      if (isCareerTask(store.task) && !store.task.checkpoints) store.task.checkpoints = careerCheckpoints(store.task);
      return this.lineageBudget.detail(store);
    });
  }

  replayTaskNode(id: string, input: import("@better-me/agent-contracts").AgentTaskReplayInput, access: CareerTaskAccess) {
    return replayTaskNode(this.domainHost, id, input, access);
  }

  forkResumeTask(id: string, input: z.input<typeof CareerTaskForkSchema>, access: CareerTaskAccess) {
    const { expectedRevision, ...data } = CareerTaskForkSchema.parse(input);
    return this.atomic(async () => {
      await this.assertAccess(access);
      const parent = await this.load(id);
      const source = parent.task;
      if ((!source.workflow && !data.eventSequence) || source.sourceHistoryRevoked || parent.grants.length || source.directories.length || source.status === "revoked" ||
          data.sourceFingerprint !== source.resume.sourceFingerprint) fail("checkpoint_source_unavailable", 409);
      await this.checkWritingMemory(source, access);
      const node = careerCheckpoints(source).find(item => item.sequence === data.checkpointSequence);
      if (!node) fail("checkpoint_not_found", 404);
      const target = data.eventSequence ? source.events.find(entry => entry.sequence === data.eventSequence) : undefined;
      if (data.eventSequence && (!target || target.trace?.restartFrom !== node.sequence)) fail("checkpoint_source_unavailable");
      const taskId = `ct_${digest([this.opts.ownerId, id, "checkpoint", data.idempotencyKey]).slice(0, 32)}`;
      const inputHash = digest([id, data]);
      const previous = await this.taskJournal.read(taskId);
      if (previous) {
        if (previous.inputHash !== inputHash) fail("idempotency_conflict");
        const existing = await this.load(taskId);
        await this.lineageBudget.checkRoot(existing);
        return this.lineageBudget.view(existing);
      }
      checkRevision(parent, expectedRevision);
      const lineage = await this.lineageBudget.lineage(taskId, id, undefined, source.rootScopeKey, true);
      const at = date();
      const reusePlan = node.confirmationHash && node.confirmationHash === confirmedPlanHash(source) &&
        (!target || target.trace?.restartMode === "draft" || target.trace?.restartMode === "review");
      const task: CareerTask = {
        ...lineage, id: taskId, ownerId: source.ownerId, workspaceKey: source.workspaceKey,
        kind: "resume_tailor", workflow: source.workflow, writingPolicy: source.writingPolicy,
        localModelDigest: source.localModelDigest,
        writingMemory: source.writingMemory, autoMemory: source.autoMemory, memoryMount: source.memoryMount,
        investigation: source.investigation,
        toolPolicy: { allowBuild: false, installedVersionIds: [] }, tools: [], toolUsage: { builds: 0, executions: 0 },
        sourceHistoryId: source.sourceHistoryId,
        sourceHistoryReference: source.sourceHistoryId ? `career:${data.idempotencyKey}` : undefined,
        sharedWorkspace: source.sharedWorkspace,
        objective: source.objective, job: source.job, resume: source.resume, materials: source.materials,
        directories: [], runtimeBinding: source.runtimeBinding, status: "ready", revision: 0,
        createdAt: at, updatedAt: at, events: [], evidence: [], facts: [], budget: "budget" in lineage ? lineage.budget : source.budget,
        usage: { toolCalls: 0, modelCalls: 0, activeMs: 0 },
        branch: { checkpointSequence: node.sequence, eventSequence: data.eventSequence, note: data.note },
        ...(reusePlan ? { writingPlan: source.writingPlan, writingConfirmation: source.writingConfirmation } : {}),
      };
      if (source.workflow) task.evidence = writingEvidence(task);
      if (task.writingConfirmation) task.evidence.push(...writingAnswerEvidence(task, task.writingConfirmation));
      event(task, "created", "Branch created from a committed checkpoint. Review and start explicitly.");
      const store: Store = { schema: 1, task, inputHash, grants: [], recent: [], runGeneration: 0, runtimeHash: parent.runtimeHash };
      if (target) restoreCareerNode(parent, store, target, node);
      if (task.workflow) await this.mountMemory(task, access);
      await this.assertAccess(access);
      await this.save(store);
      return this.lineageBudget.view(store);
    });
  }

  archiveCareerTask(id: string, revision: number, access: CareerTaskAccess) {
    return this.change(id, store => {
      if (store.task.archivedAt) return false;
      checkRevision(store, revision);
      if (store.task.status === "running") fail("task_is_running");
      store.task.archivedAt = date();
    }, access);
  }

  revokeCareerMaterial(id: string, revision: number, materialId: string, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const source = await this.load(id);
      checkRevision(source, revision);
      const material = source.task.materials.find(item => item.id === materialId);
      if (!source.task.workflow || !material) fail("material_not_found", 404);
      const hash = digest(material);
      const root = await this.lineageBudget.rootState(source);
      const changed = [source, ...[...root.members.values()].filter(store => store.task.id !== id)]
        .filter(store => isCareerTask(store.task) && store.task.workflow && store.task.materials.some(item => digest(item) === hash));
      const keys = new Set(await this.readMaterialRevocations(source.task));
      keys.add(hash);
      const filename = this.materialRevocationPath(source.task);
      await this.assertAccess(access);
      await writePrivateJson(filename, [...keys]);
      this.materialRevocations.set(filename, keys);
      this.memberMemo?.clear();
      await this.lifecycle.commitStops(changed.map(store => ({ store, reason: "material_access_revoked", change: () => {
        const task = careerStore(store).task;
        if (task.status === "running") hold(store, "paused", "material_access_revoked");
        this.applyMaterialRevocations(careerStore(store), keys);
        event(task, "stopped", "Material access was revoked. Any dependent work must be reviewed again.");
      } })));
      return this.lineageBudget.view(source);
    });
  }

  pinCareerCheckpoint(id: string, revision: number, sequence: number, pinned: boolean, access: CareerTaskAccess) {
    return this.change(id, store => {
      const task = store.task;
      if (!task.sourceHistoryId || task.sourceHistoryRevoked || task.status === "revoked" || !careerCheckpoints(task).some(item => item.sequence === sequence)) fail("checkpoint_source_unavailable");
      const has = task.pinnedCheckpoints?.includes(sequence) ?? false;
      if (has === pinned) return false;
      checkRevision(store, revision);
      const pins = task.pinnedCheckpoints ?? [];
      task.pinnedCheckpoints = pinned ? [...pins, sequence].sort((a, b) => a - b) : pins.filter(value => value !== sequence);
    }, access);
  }

  shareCareerSource(id: string, revision: number, document: RecoveryDocument, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const store = await this.load(id);
      await this.lineageBudget.checkRoot(store);
      checkRevision(store, revision);
      if (store.task.sourceHistoryRevoked || store.task.status === "completed" || store.task.status === "running" || store.grants.length) fail("shared_workspace_source_unavailable");
      await this.checkWritingMemory(store.task, access);
      await this.assertAccess(access);
      await this.sharedCareerWorkspace.bind(store.task, document);
      await this.assertAccess(access);
      if (!store.task.sharedWorkspace) {
        store.task.sharedWorkspace = true;
        event(store.task, "decision", "Selected resume snapshot is available to this account's local task workspace.");
        await this.save(store);
      }
      return this.lineageBudget.view(store);
    });
  }

  adoptSharedCareerDraft(id: string, input: z.infer<typeof CareerTaskReviewCheckSchema>, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const store = await this.load(id);
      const task = store.task;
      if (!task.sharedWorkspace || store.grants.length || !["awaiting_review", "completed"].includes(task.status)) fail("shared_workspace_source_unavailable");
      if (task.status !== "completed") {
        checkRevision(store, input.expectedRevision);
        await this.lineageBudget.checkRoot(store);
        await this.checkWritingMemory(task, access);
      }
      const acknowledged = input.acknowledgedSemanticPatchIds ?? [];
      const receipt = await this.sharedCareerWorkspace.adopt(task, input.draftHash, input.approvedPatchIds, acknowledged, () => this.assertAccess(access));
      if (task.receipt) {
        if (task.receipt.receiptId !== receipt.id) fail("shared_workspace_receipt_invalid");
      } else {
        await this.assertAccess(access);
        task.receipt = { versionId: receipt.resumeId, receiptId: receipt.id, draftHash: input.draftHash,
          approvedPatchIds: input.approvedPatchIds, acknowledgedSemanticPatchIds: acknowledged, at: receipt.savedAt };
        stage(task, "completed");
        event(task, "receipt", "Approved job edition verified in the shared local workspace.");
        await this.save(store);
      }
      return this.lineageBudget.view(store);
    });
  }

  readSharedCareerEdition(id: string, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const { task } = await this.load(id);
      if (!task.sharedWorkspace || task.status !== "completed") fail("shared_workspace_receipt_invalid", 404);
      const saved = await this.sharedCareerWorkspace.readEdition(task);
      if (!saved || saved.receipt.id !== task.receipt?.receiptId) fail("shared_workspace_receipt_invalid", 404);
      const edition = saved.document.resumeViews.find(view => view.id === saved.receipt.resumeId);
      if (!edition?.isolatedFactBase) fail("shared_workspace_receipt_invalid", 404);
      await this.assertAccess(access);
      return { ownerId: task.ownerId, document: {
        documentId: saved.document.documentId, factBase: edition.isolatedFactBase, activeResumeId: edition.id, resumeViews: [edition],
      }, resumeId: edition.id };
    });
  }

  readSharedCareerSource(id: string, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const { task } = await this.load(id);
      if (!task.sharedWorkspace || task.sourceHistoryRevoked || task.status === "revoked") fail("checkpoint_source_unavailable", 404);
      const document = await this.sharedCareerWorkspace.source(task);
      if (!document) fail("checkpoint_source_unavailable", 404);
      await this.assertAccess(access);
      return { ownerId: task.ownerId, historyId: task.sourceHistoryId, document };
    });
  }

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

  listInvestigationFolders(workspaceKey: string, rootScopeKey: string, access: CareerTaskAccess) {
    return this.atomic(async () => {
      await this.assertAccess(access);
      const registry = await this.scopes.read();
      const linked = registry.associations.find(item => item.rootScopeKey === rootScopeKey);
      const ids = new Set(await this.taskJournal.investigationCandidates(workspaceKey, rootScopeKey));
      for (const id of linked?.memberIds ?? []) ids.add(id);
      const folders: InvestigationFolder[] = [];
      for (const id of ids) {
        const { task } = await this.loadAny(id);
        if (task.kind !== "project_understanding" || task.ownerId !== this.opts.ownerId ||
            task.status === "revoked" || task.replay || task.project.id !== task.id ||
            task.project.revision !== task.revision) continue;
        if (task.workspaceKey === workspaceKey || this.scopes.scope(task, registry) === rootScopeKey) {
          folders.push(...investigationFolders(task.project));
        }
      }
      await this.assertAccess(access);
      return { ownerId: this.opts.ownerId, folders };
    });
  }

  async listTasks(filter?: { kind?: string; workspaceKey?: string; rootScopeKey?: string; baseScopeKey?: string }) {
    return this.atomic(async () => {
      if (filter?.rootScopeKey !== undefined || filter?.baseScopeKey !== undefined) {
        const registry = await this.scopes.read();
        const candidateIds = new Set<string>();
        const rootIds = new Set<string>();
        const loaded = new Map<string, AnyStore>();
        if (filter.rootScopeKey !== undefined) {
          for (const id of await this.taskJournal.scoped(filter.rootScopeKey)) candidateIds.add(id);
          for (const assoc of registry.associations) {
            if (assoc.rootScopeKey === filter.rootScopeKey) {
              rootIds.add(assoc.rootTaskId);
              candidateIds.add(assoc.rootTaskId);
              for (const id of assoc.memberIds) candidateIds.add(id);
            }
          }
        }
        if (filter.baseScopeKey !== undefined) {
          const base = filter.baseScopeKey;
          for (const id of await this.taskJournal.matchingBaseScope(base)) candidateIds.add(id);
          for (const assoc of registry.associations) {
            if (assoc.rootScopeKey === base || assoc.rootScopeKey.startsWith(`${base}:session:`)) {
              rootIds.add(assoc.rootTaskId);
              candidateIds.add(assoc.rootTaskId);
              for (const id of assoc.memberIds) candidateIds.add(id);
            }
          }
        }
        for (const rootId of rootIds) {
          for (const memberId of await this.taskJournal.members(rootId)) candidateIds.add(memberId);
        }
        const checkedRoots = new Set<string>(rootIds);
        for (const id of candidateIds) {
          const store = await this.loadAny(id);
          loaded.set(id, store);
          const rootId = store.task.rootTaskId ?? store.task.id;
          if (!checkedRoots.has(rootId)) {
            checkedRoots.add(rootId);
            for (const memberId of await this.taskJournal.members(rootId)) candidateIds.add(memberId);
          }
        }
        const tasks: AgentTask[] = [];
        for (const id of candidateIds) {
          const store = loaded.get(id) ?? (await this.loadAny(id));
          if (filter.kind !== undefined && store.task.kind !== filter.kind) continue;
          if (filter.workspaceKey !== undefined && store.task.workspaceKey !== filter.workspaceKey) continue;
          const viewed = await this.lineageBudget.view(store);
          if (filter.rootScopeKey !== undefined && viewed.rootScopeKey !== filter.rootScopeKey) continue;
          if (
            filter.baseScopeKey !== undefined &&
            viewed.rootScopeKey !== filter.baseScopeKey &&
            !viewed.rootScopeKey?.startsWith(`${filter.baseScopeKey}:session:`)
          ) {
            continue;
          }
          tasks.push(viewed);
        }
        return tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }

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
  listRuns(offset: number, query: string, state: string) {
    return this.summaryScanner.listRuns(offset, query, state);
  }

  async run(id: string, op: "start" | "resume" | "answer", input: CareerTaskRun, runtime: CareerTaskRuntime, access: CareerTaskAccess, automaticRecovery = false) {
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
        if (automaticRecovery && (op !== "resume" || t.status !== "interrupted" ||
            !["host_restarted", "host_stopped"].includes(t.error ?? "") || !localReadonlyInvestigation(t) ||
            !s.investigationRestart || s.investigationRestart.turn !== t.turn || s.investigationRestart.used ||
            s.investigationRestart.sessionHash !== digest(access.session) ||
            data.answer !== undefined || data.message !== undefined || data.contextUpdate !== undefined)) {
          fail("automatic_recovery_unavailable");
        }
        if (isCareerTask(t)) {
          if (t.archivedAt) fail("task_archived");
          if (t.sourceHistoryRevoked) fail("checkpoint_source_unavailable");
          await this.checkWritingMemory(t, access);
        }
        if (this.reviewController || this.memoryReviewTimer) this.scheduleMemory(access);
        if (isCareerTask(t) || t.kind === "mock_interview") await this.mountMemory(t, access);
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
          (op === "answer" && t.status !== "awaiting_answer" && !(t.kind === "free_chat" && canContinueStoppedFreeChat(t))) ||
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
        if (automaticRecovery) {
          const proof = await runtime.localRestartProof?.().catch(() => undefined);
          if (!proof || proof !== s.investigationRestart!.proof) fail("local_runtime_changed");
          s.investigationRestart!.used = true;
        } else if (op !== "resume") {
          delete s.investigationRestart;
          if (localReadonlyInvestigation(t)) {
            const proof = await runtime.localRestartProof?.().catch(() => undefined);
            if (proof) s.investigationRestart = { turn: t.turn, sessionHash: digest(access.session), proof, used: false };
          }
        }
        await this.assertAccess(access);
        if (isCareerTask(t)) s.careerResumeHistory = op === "resume";
        if (descriptor.holdsAccountClosing?.(t as never) && runtime.accountClosingId) s.accountClosingId = runtime.accountClosingId;
        if (bindPrepared) {
          t.runtimeBinding = structuredClone(data.runtimeBinding);
          delete s.allowRuntimeRebind;
        }
        s.runtimeHash = digest(runtime.runtimeFingerprint);
        stage(t, "running");
        event(t, "started", automaticRecovery ? "从已保存的只读检查点恢复；沿用原授权、模型和预算。" : op === "start" ? "Bounded execution started." : "Runtime, source fingerprint and consent checked before continuing.",
          t.kind === "free_chat" && op === "resume" ? { stage: "resumed" } : undefined);
        a = this.lifecycle.claim(s, runtime, access);
        await this.save(s);
        try { this.opts.onTurnStarted?.(s.task); }
        catch { /* Observers must not interfere with the committed run. */ }
        const root = await this.lineageBudget.rootState(s);
        this.lifecycle.arm(root);
        return this.lineageBudget.view(s);
      });
      if (!a) return task;
      const current = a!;
      const descriptor = resolveTaskKindDescriptor(this.descriptors, task.kind);
      if (descriptor.execution === "explicit-step") fail("growth_practice_use_step", 422);
      accepted = true;
      this.lifecycle.launch(id, current, task.kind, () =>
        this.lineageBudget.trackExecution(id, current.token, () => descriptor.execute(id, current, op !== "start")),
      );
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
  waitForIdle(timeoutMs = 25_000): Promise<boolean> { return this.lifecycle.waitForIdle(timeoutMs); }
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
  recordProjectFact(id: string, input: import("@better-me/agent-contracts").RecordProjectFactInput, access?: CareerTaskAccess) {
    return recordProjectUnderstandingFact(this.domainHost, id, input, access);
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
  async confirmProject(id: string, revision: number, summaryHash: string, access?: CareerTaskAccess) {
    const result = await confirmProjectUnderstanding(this.domainHost, id, revision, summaryHash, access);
    if (access && result.status === "completed") this.scheduleMemory(access);
    return result;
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
  async receipt(id: string, input: z.infer<typeof CareerTaskReceiptSchema>, access?: CareerTaskAccess) {
    const result = await recordCareerDraftReceipt(this.domainHost, id, input, access);
    if (access && result.status === "completed") this.scheduleMemory(access);
    return result;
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
