import { sharedChatHistory } from "./chat-history.js";
import type { TaskMemoryReference, TaskMemoryScope, WritingMemoryBinding } from "@better-me/agent-contracts";
import { randomUUID } from "node:crypto";
import {
  CareerTaskCreateSchema,
  ExperienceRefineTaskCreateSchema,
  FreeChatTaskCreateSchema,
  FREE_CHAT_DEFAULT_BUDGET,
  isConversationTask,
  JdMatchTaskCreateSchema,
  MockInterviewTaskCreateSchema,
  mockInterviewModeIdentity,
  ProjectUnderstandingTaskCreateSchema,
  validChatMaterial,
  type CareerTask,
  type CareerTaskCreate,
  type ConversationTask,
  type ExperienceRefineTask,
  type ExperienceRefineTaskCreate,
  type FreeChatTask,
  type FreeChatTaskCreate,
  type JdMatchTask,
  type JdMatchTaskCreate,
  type MockInterviewTask,
  type MockInterviewTaskCreate,
  type ProjectUnderstandingTask,
  type ProjectUnderstandingTaskCreate,
  type UnderstandingGrant,
} from "@better-me/agent-contracts";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import type { CorrectionTarget } from "../memory/correction-memories.js";
import { CompositeEvidenceBroker } from "../sources/composite-broker.js";
import { digest } from "../tasks/evidence.js";
import type { EvidenceBroker } from "../understanding/evidence-broker.js";
import type { TaskCloudConsentStore } from "./cloud-consent-store.js";
import { withoutVisualArtifactCards } from "./free-chat.js";
import { jdMatchEvidence, jdMatchItems, structureMatchJd } from "./jd-match.js";
import { date, event, fail, interviewStore, jdStore, projectStore, type CareerTaskAccess, type Store } from "./kernel-helpers.js";
import type { TaskLineageAndBudgetController } from "./lineage-and-budget.js";
import type { KernelDomainMutationHost } from "./project-lifecycle-mutations.js";
import { projectPrivate } from "./project-understanding.js";
import { writingEvidence, writingMemoryFields } from "./resume-text.js";
import type { TaskToolLibraryStore } from "./store-and-summary.js";
import type { TaskJournalStore } from "./task-journal-store.js";

export interface TaskFactoryHost extends KernelDomainMutationHost {
  readonly ownerId: string;
  readonly broker: EvidenceBroker;
  readonly taskJournal: TaskJournalStore;
  readonly lineageBudget: TaskLineageAndBudgetController;
  readonly cloudConsents: TaskCloudConsentStore;
  readonly toolLibrary: TaskToolLibraryStore;
  loadCareer: (id: string) => Promise<Store>;
  historyRevoked: (workspaceKey: string, historyId: string) => Promise<boolean>;
  mountMemory?: (task: CareerTask, access: CareerTaskAccess) => Promise<void>;
  resolveWritingMemory?: (reference: TaskMemoryReference, scope: TaskMemoryScope, access: CareerTaskAccess,
    target: CorrectionTarget) => Promise<WritingMemoryBinding | undefined>;
}

export async function createResumeTailorTask(
  host: TaskFactoryHost,
  input: CareerTaskCreate,
  access?: CareerTaskAccess,
): Promise<CareerTask> {
  const data = CareerTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  if (data.workflow && (data.directories.length || (data.remoteSources?.length ?? 0) > 0)) {
    fail("writing_text_only_no_directory", 422);
  }
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = (await host.taskJournal.read(id)) as Store | undefined;
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      return host.lineageBudget.view(await host.loadCareer(id));
    }
    if (data.sourceHistoryId && await host.historyRevoked(data.workspaceKey, data.sourceHistoryId)) {
      fail("checkpoint_source_unavailable", 409);
    }
    if (data.workflow === "text_v1" && (data.toolPolicy.allowBuild || data.toolPolicy.installedVersionIds.length > 0)) {
      fail("writing_text_only_no_tools", 422);
    }
    if (data.localModelDigest && (data.workflow !== "text_v1" || data.runtimeBinding.location !== "local" ||
      !data.runtimeBinding.id.startsWith("model:ollama:"))) fail("local_runtime_changed", 409);
    const investigation = data.investigation ? await bindCareerInvestigation(host, data) : undefined;
    const lineage = await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey);
    const grants: UnderstandingGrant[] = [];
    for (const versionId of data.toolPolicy.installedVersionIds) {
      if ((await host.toolLibrary.toolRecord(versionId))?.status !== "installed") fail("tool_not_installed", 403);
    }
    for (const folder of data.directories) {
      const grant = await host.broker.grant(folder.path);
      grants.push({ ...grant, label: folder.label });
    }
    if (data.remoteSources?.length) {
      if (!(host.broker instanceof CompositeEvidenceBroker)) fail("remote_sources_unavailable", 501);
      for (const remote of data.remoteSources) {
        const grant = await host.broker.grantRemote(remote);
        if (data.directories.length > 0 && (grant.visibility === "private" || grant.visibility === "intranet")) {
          grant.contentEgressPolicy = { mode: "local_only" };
        } else {
          await host.cloudConsents.recordTaskCloudConsent(id, grant);
        }
        grants.push(grant);
      }
    }
    await host.assertAccess(access);
    const writingMemory = data.memoryReference && access ? await host.resolveWritingMemory?.(data.memoryReference, {
      workspaceKey: data.workspaceKey, resumeId: data.resume.id, sourceFingerprint: data.resume.sourceFingerprint,
    }, access, { fields: data.resume.fields, carryFieldId: data.correctionCarry?.fieldId }) : undefined;
    if (data.memoryReference && !writingMemory) fail("task_memory_invalidated", 409);
    if (data.correctionCarry && writingMemory?.purpose !== "recheck_correction") fail("task_memory_invalidated", 409);
    if (writingMemory && !writingMemoryFields({ writingMemory, resume: data.resume }).length) fail("task_memory_field_required", 422);
    const now = date();
    const task: CareerTask = {
      id, ownerId: host.ownerId, kind: "resume_tailor", workspaceKey: data.workspaceKey, objective: data.objective,
      status: "ready", revision: 0, createdAt: now, updatedAt: now, job: data.job, resume: data.resume,
      materials: data.materials,
      directories: grants.map((g) => ({
        id: g.id, label: g.label,
        ...(g.sourceKind ? { sourceKind: g.sourceKind } : {}),
        ...(g.provider ? { provider: g.provider } : {}),
        ...(g.visibility ? { visibility: g.visibility } : {}),
        ...(g.scope?.pinnedCommitSha ? { pinnedCommitSha: g.scope.pinnedCommitSha } : {}),
        ...(g.scope?.branch ? { branch: g.scope.branch } : {}),
      })),
      runtimeBinding: data.runtimeBinding, budget: data.budget, ...lineage,
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, evidence: [], events: [], facts: [],
      toolPolicy: data.toolPolicy, tools: [], toolUsage: { builds: 0, executions: 0 },
      ...(data.workflow ? { workflow: data.workflow } : {}),
      ...(data.writingPolicy ? { writingPolicy: data.writingPolicy } : {}),
      ...(data.localModelDigest ? { localModelDigest: data.localModelDigest } : {}),
      ...(data.sourceHistoryId ? { sourceHistoryId: data.sourceHistoryId, sourceHistoryReference: `career:${data.idempotencyKey}` } : {}),
      ...(writingMemory ? { writingMemory } : {}),
      ...(investigation ? { investigation } : {}),
    };
    if (task.workflow) {
      task.evidence = writingEvidence(task);
      if (data.autoMemory === false) task.autoMemory = false;
      if (access) await host.mountMemory?.(task, access);
    }
    event(task, "created", "Task and exact material scope granted. No model call yet.");
    const stored = { schema: 1 as const, task, grants, inputHash, recent: [], runGeneration: 0 };
    await host.save(stored);
    return host.lineageBudget.view(stored);
  });
}

async function bindCareerInvestigation(
  host: TaskFactoryHost,
  data: ReturnType<typeof CareerTaskCreateSchema.parse>,
): Promise<NonNullable<CareerTask["investigation"]>> {
  const request = data.investigation!;
  const { task: source } = await host.loadCareer(request.workflowTaskId);
  if (source.ownerId !== host.ownerId || source.workspaceKey !== data.workspaceKey
    || source.rootScopeKey !== data.rootScopeKey || !source.workflow || source.sourceHistoryRevoked
    || !["awaiting_review", "completed"].includes(source.status) || source.draft?.hash !== request.draftHash
    || source.resume.id !== data.resume.id || source.resume.sourceFingerprint !== data.resume.sourceFingerprint
    || digest(source.job) !== digest(data.job)) {
    fail("career_investigation_source_changed", 409);
  }
  const questions = request.unverifiedIndexes.flatMap(index => {
    const question = source.draft?.unknowns[index];
    return question?.trim() && question.length <= 2000 && !containsGitEvidenceSecret(question) ? [question] : [];
  });
  if (questions.length !== request.unverifiedIndexes.length || new Set(request.unverifiedIndexes).size !== questions.length) {
    fail("career_investigation_questions_invalid", 422);
  }
  return { workflowTaskId: source.id, draftHash: request.draftHash, questions };
}

export async function createProjectUnderstandingTask(
  host: TaskFactoryHost,
  input: ProjectUnderstandingTaskCreate,
  access?: CareerTaskAccess,
): Promise<ProjectUnderstandingTask> {
  const data = ProjectUnderstandingTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      return host.lineageBudget.view(projectStore(await host.loadAny(id)));
    }
    const lineage = await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey, true);
    // Preparing folders and sending the first message may occur in either order.
    // An existing root always wins, including an explicit lower user limit.
    const budget = data.preparationFor === "free_chat" && !input.budget && data.rootScopeKey
      ? { ...FREE_CHAT_DEFAULT_BUDGET } : data.budget;
    const at = date();
    const task: ProjectUnderstandingTask = {
      id, ownerId: host.ownerId, kind: "project_understanding", workspaceKey: data.workspaceKey, objective: data.objective,
      status: "ready", revision: 0, createdAt: at, updatedAt: at, sourceFingerprint: digest(data.project),
      runtimeBinding: data.runtimeBinding, budget, ...lineage,
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [],
      project: {
        version: 1, id, workspaceKey: data.workspaceKey, ...data.project, revision: 0, phase: "idle", turnCount: 0,
        createdAt: at, updatedAt: at, grants: [], evidence: [], events: [],
        messages: [{ id: `msg_${randomUUID()}`, role: "user", text: data.project.sourceText, at }],
      },
    };
    event(task, "created", "Exact project source granted; no filesystem read, model send or personal claim confirmed.");
    const stored: Store<ProjectUnderstandingTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    projectPrivate(stored);
    await host.save(stored);
    return host.lineageBudget.view(stored);
  });
}

export async function createJdMatchTask(
  host: TaskFactoryHost,
  input: JdMatchTaskCreate,
  access?: CareerTaskAccess,
): Promise<JdMatchTask> {
  const data = JdMatchTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      return host.lineageBudget.view(jdStore(await host.loadAny(id)));
    }
    const lineage = await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey);
    const at = date();
    const task: JdMatchTask = {
      id, ownerId: host.ownerId, kind: "jd_match", workspaceKey: data.workspaceKey, objective: data.objective,
      status: "ready", revision: 0, createdAt: at, updatedAt: at, matching: data.matching,
      structuredJd: structureMatchJd(data.matching.rawJd), evidence: jdMatchEvidence(data.matching),
      sourceFingerprint: digest(data.matching), runtimeBinding: data.runtimeBinding, budget: data.budget,
      ...lineage, usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [],
    };
    if (!jdMatchItems(task).length) fail("jd_body_required", 422);
    event(task, "created", "Exact JD and self-reported claims granted. Deterministic decomposition, no model call or independent verification.");
    const s: Store<JdMatchTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(s);
    return host.lineageBudget.view(s);
  });
}

export async function createConversationTask(
  host: TaskFactoryHost,
  input: FreeChatTaskCreate | ExperienceRefineTaskCreate,
  access?: CareerTaskAccess,
): Promise<FreeChatTask | ExperienceRefineTask> {
  const data =
    input.kind === "experience_refine"
      ? ExperienceRefineTaskCreateSchema.parse(input)
      : FreeChatTaskCreateSchema.parse(input);
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      const stored = await host.loadAny(id);
      if (!isConversationTask(stored.task)) return fail("idempotency_conflict");
      return host.lineageBudget.view(stored as Store<ConversationTask>);
    }
    const lineage = await host.lineageBudget.lineage(id, data.parentTaskId, input.budget, data.rootScopeKey);
    if (data.conversation.messages.some(message => message.a2ui)) fail("invalid_a2ui_session", 422);
    const contract = data.kind === "free_chat" ? data.responseContract : undefined;
    const candidateSource = data.kind === "free_chat" ? data.candidateSource : undefined;
    const contractData = {
      ...(contract ? { responseContract: contract } : {}),
      ...(candidateSource ? { candidateSource } : {}),
    };
    let conversation: ConversationTask["conversation"] = data.kind === "free_chat"
      ? { ...data.conversation, messages: data.conversation.messages.map(withoutVisualArtifactCards) }
      : data.conversation;
    let handoffHistoryCount: number | undefined;
    if (data.kind === "free_chat" && data.handoff) {
      const source = (await host.loadAny(data.parentTaskId!)).task;
      if (source.kind !== "free_chat" || source.responseContract || source.workspaceKey !== data.workspaceKey
          || !["awaiting_answer", "paused", "failed", "interrupted", "budget_exhausted"].includes(source.status)) {
        fail("conversation_handoff_source_unavailable");
      }
      if (source.revision !== data.handoff.sourceRevision) fail("task_revision_conflict");
      if (JSON.stringify(source.runtimeBinding) === JSON.stringify(data.runtimeBinding)) fail("conversation_handoff_requires_model_change");
      const messages = sharedChatHistory(source);
      let lastReply = messages.length - 1;
      while (lastReply >= 0 && messages[lastReply]?.role !== "assistant") lastReply--;
      const history = messages.slice(0, lastReply + 1)
        .filter(message => message.role !== "system")
        .map(({ id, role, content, createdAt }) => ({ id, role, content, createdAt }));
      conversation = { messages: [...history, data.conversation.messages[0]!] };
      if (!validChatMaterial(conversation)) fail("conversation_material_budget", 422);
      if (new Set(conversation.messages.map(message => message.id)).size !== conversation.messages.length) fail("duplicate_message_identity", 422);
      handoffHistoryCount = history.length;
    }
    const now = date();
    const task: ConversationTask = {
      id, ownerId: host.ownerId,
      ...(data.kind === "experience_refine" ? { kind: data.kind, refinement: data.refinement } : {
        kind: data.kind, ...contractData, ...(handoffHistoryCount !== undefined ? { handoffHistoryCount } : {}),
      }),
      workspaceKey: data.workspaceKey, objective: data.objective, status: "ready", revision: 0, createdAt: now, updatedAt: now,
      conversation,
      sourceFingerprint: digest(
        data.kind === "experience_refine"
          ? data.refinement
          : contract
            ? { conversation, ...contractData }
            : conversation,
      ),
      turn: 1, runtimeBinding: data.runtimeBinding, budget: data.budget, ...lineage,
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [],
    };
    event(task, "created", "Conversation and exact context granted; no fabricated JD, model request, tool or record write.");
    if (handoffHistoryCount !== undefined) event(task, "receipt", "Continued existing conversation on a newly selected model. Only confirmed chat text and the new user text were carried.");
    if (
      task.kind === "free_chat" &&
      task.runtimeBinding.location !== "local" &&
      task.conversation.context?.investigation?.allowExternalModel
    ) {
      const turnGrantIds = task.conversation.context.investigation.projects.flatMap((p) => p.grantIds);
      await host.cloudConsents.recordTurnInvestigationCloudConsents(task.id, task.runtimeBinding.id, turnGrantIds);
    }
    const stored = { schema: 1 as const, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(stored);
    return host.lineageBudget.view(stored);
  });
}

export async function createMockInterviewTask(
  host: TaskFactoryHost,
  input: MockInterviewTaskCreate,
  access?: CareerTaskAccess,
): Promise<MockInterviewTask> {
  const { interviewLanguage, interviewTrack, ...parsed } = MockInterviewTaskCreateSchema.parse(input);
  const mode = mockInterviewModeIdentity({ interviewLanguage, interviewTrack });
  const data = { ...parsed, ...mode };
  const id = `ct_${digest([host.ownerId, data.idempotencyKey]).slice(0, 32)}`;
  const inputHash = digest(data);
  return host.atomic(async () => {
    await host.assertAccess(access);
    const previous = await host.taskJournal.read(id);
    if (previous) {
      if (previous.inputHash !== inputHash) fail("idempotency_conflict");
      return host.lineageBudget.view(interviewStore(await host.loadAny(id)));
    }
    const parent = jdStore(await host.loadAny(data.parentTaskId));
    if (parent.task.sourceFingerprint !== data.parentSourceFingerprint) fail("interview_parent_source_changed");
    const lineage = await host.lineageBudget.lineage(id, parent.task.id, input.budget, data.rootScopeKey);
    const at = date();
    const matching = structuredClone(parent.task.matching);
    const focus = structuredClone(data.focus);
    const task: MockInterviewTask = {
      id, ownerId: host.ownerId, kind: "mock_interview", workspaceKey: data.workspaceKey, objective: data.objective,
      status: "ready", revision: 0, createdAt: at, updatedAt: at, runtimeBinding: data.runtimeBinding, budget: data.budget,
      ...lineage, usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 }, events: [], matching,
      sourceFingerprint: digest(
        Object.keys(mode).length
          ? [parent.task.id, parent.task.sourceFingerprint, focus, mode]
          : [parent.task.id, parent.task.sourceFingerprint, focus],
      ),
      conversation: { messages: [] }, turn: 1, evidence: jdMatchEvidence(matching),
      interview: { focus, parentSourceFingerprint: parent.task.sourceFingerprint, phase: "interview", ...mode },
    };
    event(task, "created", "Explicit interview grant copied the exact parent JD/self-report material; no model call, new root, fact or resume write.");
    const s: Store<MockInterviewTask> = { schema: 1, task, grants: [], inputHash, recent: [], runGeneration: 0 };
    await host.save(s);
    return host.lineageBudget.view(s);
  });
}
