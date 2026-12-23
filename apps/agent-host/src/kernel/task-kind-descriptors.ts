import { protectedInvestigationReplyIds } from "./chat-history.js";
import { randomUUID } from "node:crypto";
import { isStandaloneTextContract, validA2uiSubmission, validChatMaterial, type AgentTask } from "@better-me/agent-contracts";
import { digest, evidence } from "../tasks/evidence.js";
import { countChatDeliveryGaps, MAX_CHAT_DELIVERY_GAPS } from "./chat-delivery.js";
import { resolveRefinementProject } from "./conversation-executor.js";
import {
  createConversationTask,
  createJdMatchTask,
  createMockInterviewTask,
  createProjectUnderstandingTask,
  createResumeTailorTask,
} from "./core-task-factories.js";
import { validateStudioAnalysisTask, validateStudioCommitteeTask } from "./domain-task-mutations.js";
import { freeChatImages, freeChatVisualSourceHash, withoutVisualArtifactCards } from "./free-chat.js";
import { careerStore, collectEvidence, event, fail, projectStore } from "./kernel-helpers.js";
import { interviewSources } from "./mock-interview.js";
import { beginProjectTurn, projectPrivate, projectReplay, resumeProjectTurn } from "./project-understanding.js";
import { writingAnswerEvidence, writingConfirmation } from "./resume-text.js";
import {
  createCoachGuidanceTask,
  createGrowthPracticeTask,
  createInventoryProbeTask,
  createJdIntakeTask,
  createJdOcrTask,
  createStudioAnalysisTask,
  createStudioCommitteeTask,
} from "./specialist-task-factories.js";
import {
  defineTaskKindDescriptor,
  readableTaskKinds,
  resolveTaskKindDescriptor,
  type ParsedTaskRunInput,
  type TaskExecutor,
  type TaskKindDescriptor,
  type TaskKindDescriptorTable,
  type TaskRunOp,
} from "./task-definitions.js";
import { createTaskExecutors, type TaskKindDescriptorHost } from "./task-executor-wiring.js";

export type { TaskKindDescriptorHost };

export interface KernelTaskPluginDescriptor {
  readonly kind: string;
  readonly execution: "agent" | "bounded-model" | "explicit-step";
  readonly execute?: TaskExecutor;
  readonly create: (input: Record<string, unknown>, access?: unknown) => Promise<unknown>;
  readonly extraResumeStatuses?: readonly string[];
  readonly holdsAccountClosing?: (task: unknown) => boolean;
  readonly checkReplay?: (store: unknown, data: ParsedTaskRunInput) => Promise<unknown>;
  readonly validateRun?: (ctx: unknown) => Promise<void> | void;
  readonly applyRunInput?: (ctx: unknown) => Promise<void> | void;
}

const reservedTaskKinds = new Set<string>(readableTaskKinds);

const registeredKernelTaskPlugins = new Map<string, KernelTaskPluginDescriptor>();

/** Dynamically register an external plugin descriptor for a custom kernel task kind. */
export function registerKernelTaskPlugin(descriptor: KernelTaskPluginDescriptor): KernelTaskPluginDescriptor {
  const kind = descriptor.kind.trim();
  if (!kind) {
    throw new Error("invalid_plugin_task_kind");
  }
  if (reservedTaskKinds.has(kind)) {
    throw new Error(`cannot_override_builtin_task_kind:${kind}`);
  }
  if (descriptor.execution !== "explicit-step" && typeof descriptor.execute !== "function") {
    throw new Error(`plugin_executor_required:${kind}`);
  }
  const normalized: KernelTaskPluginDescriptor = { ...descriptor, kind };
  registeredKernelTaskPlugins.set(kind, normalized);
  return normalized;
}

export function unregisterKernelTaskPlugin(kind: string): boolean {
  return registeredKernelTaskPlugins.delete(kind.trim());
}

export function getKernelTaskPlugin(kind: string): KernelTaskPluginDescriptor | undefined {
  return registeredKernelTaskPlugins.get(kind.trim());
}

export function listKernelTaskPlugins(): KernelTaskPluginDescriptor[] {
  return [...registeredKernelTaskPlugins.values()];
}

export function clearKernelTaskPlugins(): void {
  registeredKernelTaskPlugins.clear();
}

export function resolveKernelTaskDescriptor(
  descriptors: TaskKindDescriptorTable,
  kind: string | undefined,
): TaskKindDescriptor | KernelTaskPluginDescriptor {
  const key = kind ?? "resume_tailor";
  if (Object.hasOwn(descriptors, key)) {
    return resolveTaskKindDescriptor(descriptors, key as keyof TaskKindDescriptorTable);
  }
  const plugin = registeredKernelTaskPlugins.get(key);
  if (plugin) return plugin;
  fail("invalid_task_kind", 422);
}

function assertNoSingleDispatchMessageOrAnswer(op: TaskRunOp, data: ParsedTaskRunInput): void {
  if (data.message || data.answer || op === "answer") {
    fail("task_kind_not_supported_by_operation", 422);
  }
}

function validateConversationRunCommon(
  task: Extract<AgentTask, { kind: "free_chat" | "experience_refine" }>,
  op: TaskRunOp,
  data: ParsedTaskRunInput,
  supportsImages: boolean | undefined,
): void {
  if ((op === "answer") !== Boolean(data.message)) fail("answer_required_or_unexpected", 422);
  if (data.answer) fail("use_conversation_message", 422);
  if (data.message?.a2ui && (data.message.content !== "A2UI" || task.kind !== "free_chat" || task.status !== "awaiting_answer" || task.responseContract
    || data.message.a2ui.messages.some(m => m.callAgentFunction) || data.contextUpdate !== undefined
    || data.message.attachments || data.message.references || data.message.requestedAction
    || data.message.interviewBriefing || data.message.actions || data.message.meta
    || !validA2uiSubmission(task.reply, data.message.a2ui))) fail("invalid_a2ui_session", 422);
  if (
    task.kind === "experience_refine" &&
    data.message &&
    (!data.supplementConfirmed || data.message.attachments?.length || data.message.references?.length)
  ) {
    fail("confirmed_supplement_required", 422);
  }
  if (!supportsImages && (freeChatImages(task).length || data.message?.attachments?.length)) {
    fail("task_images_not_supported", 422);
  }
}

function appendConversationMessageOnRun(
  task: Extract<AgentTask, { kind: "free_chat" | "experience_refine" }>,
  data: ParsedTaskRunInput,
): void {
  if (!data.message) return;
  if (
    data.message.role !== "user" ||
    (task.kind !== "experience_refine" &&
      !data.message.content.trim() &&
      !data.message.references?.length &&
      !data.message.attachments?.length)
  ) {
    fail("invalid_conversation_message", 422);
  }
  if (task.conversation.messages.some((message) => message.id === data.message!.id)) {
    fail("duplicate_message_identity", 422);
  }
  const previousRead = task.kind === "free_chat" && task.conversation.context?.investigation;
  if (task.kind === "free_chat" && previousRead) {
    const protectedIds = protectedInvestigationReplyIds(task);
    // Repair old cloud investigation records before retiring the binding.
    for (const message of task.conversation.messages) {
      if (message.meta && protectedIds.has(message.id)) message.meta.localInvestigation = true;
    }
    delete task.conversation.context!.investigation;
  }
  const read = data.contextUpdate?.investigation;
  if (read && (task.kind !== "free_chat" || (task.runtimeBinding.location !== "local" && !read.allowExternalModel) || task.responseContract ||
      read.messageId !== data.message.id || data.message.requestedAction || data.message.a2ui || data.message.attachments?.length)) {
    fail("invalid_chat_investigation", 422);
  }
  const hasContextUpdate = task.kind === "free_chat" && (data.contextUpdate !== undefined || !!previousRead);
  const nextContext = hasContextUpdate
    ? (data.contextUpdate === null ? undefined : data.contextUpdate ?? task.conversation.context)
    : task.conversation.context;
  if (!validChatMaterial({ ...(nextContext ? { context: nextContext } : {}), messages: [...task.conversation.messages, data.message] })) {
    fail("conversation_material_budget", 422);
  }
  task.conversation.messages.push(task.kind === "free_chat" ? withoutVisualArtifactCards(data.message) : data.message);
  if (hasContextUpdate) {
    if (task.kind === "free_chat") {
      task.contextStartId = data.message.id;
      if (task.lastVisualArtifact && task.lastVisualArtifact.sourceHash !== freeChatVisualSourceHash(task)) {
        delete task.lastVisualArtifact;
      }
    }
    if (nextContext === undefined) delete task.conversation.context;
    else task.conversation.context = nextContext;
    if (task.kind === "free_chat" && task.lastVisualArtifact && task.lastVisualArtifact.sourceHash !== freeChatVisualSourceHash(task)) {
      // Clearing or changing the source must invalidate the chart permanently,
      // even if a later grant happens to restore identical source text.
      delete task.lastVisualArtifact;
    }
    task.sourceFingerprint = digest(task.conversation);
  }
  task.turn++;
  delete task.reply;
  if (task.kind === "free_chat") delete task.partialOutput;
  if (task.kind === "experience_refine") delete task.refinementReply;
  event(
    task,
    "answer",
    hasContextUpdate
      ? nextContext === undefined
        ? "User explicitly cleared shared context in this same conversation; prior turns and root usage retained."
        : "User explicitly granted or updated shared context in this same conversation; prior turns and root usage retained."
      : "User explicitly continued this same conversation; root usage retained.",
  );
}

export function buildTaskKindDescriptors(host: TaskKindDescriptorHost): TaskKindDescriptorTable {
  const exec = createTaskExecutors(host);

  return {
    resume_tailor: defineTaskKindDescriptor(
      "resume_tailor",
      (input, access) => createResumeTailorTask(host, input, access),
      { execution: "agent", execute: exec.executeResumeTailor },
      {
        holdsAccountClosing: (task) => !task.workflow,
        validateRun: ({ op, data }) => {
          if (data.message) fail("task_kind_not_supported_by_operation", 422);
          if ((op === "answer") !== Boolean(data.answer?.trim())) fail("answer_required_or_unexpected", 422);
        },
        applyRunInput: ({ store, data }) => {
          const s = careerStore(store);
          const t = s.task;
          if (data.answer && t.workflow) {
            const confirmed = writingConfirmation(t, data.answer);
            t.writingConfirmation = confirmed;
            for (const item of writingAnswerEvidence(t, confirmed)) collectEvidence(t, item);
            delete t.question;
            delete t.questionEvidenceIds;
            event(t, "answer", "Exact plan, selection and personal answers explicitly confirmed for this task only; no long-term fact adopted.");
          } else if (data.answer) {
            const item = evidence("user_statement", `answer:${randomUUID()}`, "本人本次回答（未经独立核验）", data.answer);
            (s.statements ??= {})[item.sourceId] = data.answer;
            t.evidence.push(item);
            s.recent.push({ question: t.question, answerEvidence: item.id });
            delete t.question;
            delete t.questionEvidenceIds;
            event(t, "answer", "User statement recorded for this task only.");
          }
        },
      },
    ),

    project_understanding: defineTaskKindDescriptor(
      "project_understanding",
      (input, access) => createProjectUnderstandingTask(host, input, access),
      { execution: "agent", execute: exec.executeProjectUnderstanding },
      {
        extraResumeStatuses: ["awaiting_review", "completed"],
        holdsAccountClosing: () => true,
        checkReplay: async (s, data) =>
          data.projectTurn && projectReplay(projectStore(s), data.projectTurn)
            ? host.lineageBudget.view(s)
            : undefined,
        validateRun: ({ data }) => {
          if (!data.projectTurn || data.answer || data.message) fail("project_turn_required", 422);
        },
        applyRunInput: ({ store, op, data }) => {
          const ps = projectStore(store);
          const t = ps.task;
          if (data.projectTurn!.resumeCheckpoint) {
            if (op !== "resume" || !["paused", "interrupted", "budget_exhausted", "failed"].includes(t.status)) {
              fail("project_checkpoint_changed");
            }
            const interruptedRead = projectPrivate(ps).execution?.batch?.inFlight;
            resumeProjectTurn(ps, data.projectTurn!);
            event(
              t,
              "decision",
              `恢复第 ${t.project.turnCount} 轮检查点 · ${data.projectTurn!.resumeCheckpoint.mode === "summarize" ? "仅整理已取得证据" : "继续未完成操作"}；已提交输入与累计用量保留。`,
            );
            if (interruptedRead !== undefined && data.projectTurn!.resumeCheckpoint.mode === "continue") {
              event(t, "decision", `第 ${interruptedRead + 1} 项只读操作上次未提交结果；本次明确恢复时重新读取并按真实调用入账。`);
            }
          } else {
            beginProjectTurn(ps, data.projectTurn!);
          }
        },
      },
    ),

    jd_match: defineTaskKindDescriptor(
      "jd_match",
      (input, access) => createJdMatchTask(host, input, access),
      { execution: "agent", execute: exec.executeJdMatch },
      {
        holdsAccountClosing: () => true,
        validateRun: ({ op, data }) => {
          assertNoSingleDispatchMessageOrAnswer(op, data);
          if (data.answer) fail("use_conversation_message", 422);
        },
      },
    ),

    free_chat: defineTaskKindDescriptor(
      "free_chat",
      (input, access) => createConversationTask(host, input, access),
      { execution: "bounded-model", execute: exec.executeConversation },
      {
        validateRun: ({ store, op, data, runtime }) => {
          const t = store.task;
          if (op === "resume" && countChatDeliveryGaps(store.recent, t.turn) >= MAX_CHAT_DELIVERY_GAPS) {
            fail("chat_delivery_retry_exhausted", 422);
          }
          if (
            (isStandaloneTextContract(t.responseContract) &&
              (op === "answer" || data.message || data.answer)) ||
            (data.contextUpdate !== undefined && (op !== "answer" || Boolean(t.responseContract)))
          ) {
            fail("task_kind_not_supported_by_operation", 422);
          }
          validateConversationRunCommon(t, op, data, runtime.supportsImages);
        },
        applyRunInput: async ({ store, data }) => {
          const hadNewMessage = Boolean(data.message);
          appendConversationMessageOnRun(store.task, data);
          if (hadNewMessage) {
            await host.cloudConsents.invalidateCarriedOverTaskCloudConsents(store.task.id, []);
            const inv = store.task.conversation.context?.investigation;
            if (inv?.allowExternalModel && store.task.runtimeBinding.location !== "local") {
              await host.cloudConsents.recordTurnInvestigationCloudConsents(
                store.task.id,
                store.task.runtimeBinding.id,
                inv.projects.flatMap((p) => p.grantIds),
              );
            }
          }
        },
      },
    ),

    experience_refine: defineTaskKindDescriptor(
      "experience_refine",
      (input, access) => createConversationTask(host, input, access),
      { execution: "bounded-model", execute: exec.executeConversation },
      {
        resolveEgressGrants: async (s) => {
          const t = s.task;
          if (
            t.kind === "experience_refine" &&
            t.refinement.projectContext &&
            /^ct_[a-f0-9]{32}$/.test(t.refinement.projectContext.sessionId)
          ) {
            const linked = await resolveRefinementProject(s, {
              loadAny: (pid) => host.loadAny(pid),
              checkRoot: (ps) => host.lineageBudget.checkRoot(ps),
            });
            if (linked) return linked.grants;
          }
          return s.grants;
        },
        validateRun: ({ store, op, data, runtime }) =>
          validateConversationRunCommon(store.task, op, data, runtime.supportsImages),
        applyRunInput: ({ store, data }) => appendConversationMessageOnRun(store.task, data),
      },
    ),

    mock_interview: defineTaskKindDescriptor(
      "mock_interview",
      (input, access) => createMockInterviewTask(host, input, access),
      { execution: "bounded-model", execute: exec.executeMockInterview },
      {
        holdsAccountClosing: () => true,
        validateRun: ({ data }) => {
          if (data.answer) fail("use_conversation_message", 422);
        },
        applyRunInput: ({ store, op, data }) => {
          const t = store.task;
          if (op !== "answer" && (data.message || data.interviewAction)) fail("interview_action_unexpected", 422);
          if (op === "answer") {
            if (t.interview.phase !== "interview" || !data.interviewAction) fail("interview_action_required", 422);
            if (data.interviewAction === "finish") {
              if (data.message) fail("interview_finish_has_no_answer", 422);
              t.interview.phase = "evaluation";
              event(t, "answer", "User explicitly ended this interview and requested a coaching receipt; no career fact is adopted.");
            } else {
              const message = data.message;
              if (
                !message ||
                message.role !== "user" ||
                !message.id.trim() ||
                !message.content.trim() ||
                message.attachments?.length ||
                message.references?.length ||
                message.actions?.length ||
                message.meta
              ) {
                fail("interview_plain_answer_required", 422);
              }
              if (t.conversation.messages.some((previous) => previous.id === message!.id)) {
                fail("duplicate_message_identity", 422);
              }
              if (!validChatMaterial({ messages: [...t.conversation.messages, message!] })) {
                fail("conversation_material_budget", 422);
              }
              t.conversation.messages.push(message!);
              t.turn++;
              delete t.reply;
              t.evidence = Array.from(new Map([...t.evidence, ...interviewSources(t)].map((item) => [item.id, item])).values());
              event(t, "answer", "Complete answer recorded as unverified interview self-report; shared root usage retained.");
            }
          }
        },
      },
    ),

    career_coach: defineTaskKindDescriptor(
      "career_coach",
      (input, access) => createCoachGuidanceTask(host, input, access),
      { execution: "bounded-model", execute: exec.executeCoachGuidance },
      { validateRun: ({ op, data }) => assertNoSingleDispatchMessageOrAnswer(op, data) },
    ),

    career_inventory: defineTaskKindDescriptor(
      "career_inventory",
      (input, access) => createInventoryProbeTask(host, input, access),
      { execution: "bounded-model", execute: exec.executeInventory },
      {
        validateRun: ({ store, op, data }) => {
          if (op !== "start" || data.answer || data.message || store.task.usage.modelCalls > 0) {
            fail("inventory_single_dispatch_only", 422);
          }
        },
      },
    ),

    jd_intake: defineTaskKindDescriptor(
      "jd_intake",
      (input, access) => createJdIntakeTask(host, input, access),
      { execution: "bounded-model", execute: exec.executeJdIntake },
      { validateRun: ({ op, data }) => assertNoSingleDispatchMessageOrAnswer(op, data) },
    ),

    jd_ocr: defineTaskKindDescriptor(
      "jd_ocr",
      (input, access) => createJdOcrTask(host, input, access),
      { execution: "bounded-model", execute: exec.executeJdOcr },
      {
        validateRun: ({ store, op, data, runtime }) => {
          assertNoSingleDispatchMessageOrAnswer(op, data);
          if (!runtime.supportsImages) fail("task_images_not_supported", 422);
          const t = store.task;
          if (
            t.uploadedImageIds.length !== t.request.images.length ||
            t.request.images.some((image) => !t.uploadedImageIds.includes(image.id))
          ) {
            fail("task_images_not_ready", 422);
          }
        },
      },
    ),

    studio_analysis: defineTaskKindDescriptor(
      "studio_analysis",
      (input, access) => createStudioAnalysisTask(host, input, access),
      { execution: "bounded-model", execute: exec.executeStudioAnalysis },
      {
        validateRun: async ({ store, op, data, access }) => {
          assertNoSingleDispatchMessageOrAnswer(op, data);
          await validateStudioAnalysisTask(host, store.task, access);
        },
      },
    ),

    studio_committee: defineTaskKindDescriptor(
      "studio_committee",
      (input, access) => createStudioCommitteeTask(host, input, access),
      { execution: "bounded-model", execute: exec.executeStudioCommittee },
      {
        holdsAccountClosing: () => true,
        validateRun: async ({ store, op, data, access }) => {
          assertNoSingleDispatchMessageOrAnswer(op, data);
          await validateStudioCommitteeTask(host, store.task, access);
        },
      },
    ),

    growth_practice: defineTaskKindDescriptor(
      "growth_practice",
      (input, access) => createGrowthPracticeTask(host, input, access),
      { execution: "explicit-step" },
    ),
  };
}
