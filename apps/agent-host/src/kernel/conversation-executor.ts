import { ResumeReplacementSelectionSchema } from "@better-me/core";
import type { WritingReply } from "@better-me/core/experience-writing";
import {
  FreeChatReplyDecisionSchema,
  JobSearchComparisonProgramSchema,
  ResumeCandidateSchema,
  isCareerTask,
  isConversationTask,
  resumeCandidateBoundSchema,
  resumeCandidateSource,
  reviewResumeCandidateAttribution,
  reviewResumeCandidateWorkCoverage,
  type ConversationTask,
  type FreeChatTask,
  type ProjectUnderstandingTask,
  type UnderstandingGrant,
} from "@better-me/agent-contracts";
import type { z } from "zod";
import type { EvidenceBroker, EvidenceResult } from "../understanding/evidence-broker.js";
import { CareerTaskError, digest, safeCode } from "../tasks/evidence.js";
import { providerJournalFields } from "../tasks/provider-observation.js";
import { experienceRefinePrompt, experienceRefineReply } from "./experience-refine.js";
import { freeChatActions, freeChatImages, freeChatPrompt, freeChatVisualSourceHash, parseFreeChatReply } from "./free-chat.js";
import { date, event, fail, hold, projectStore, type AnyChange, type AnyStore, type Store } from "./kernel-helpers.js";
import { modelFinishReason, modelOutputIncomplete, modelOutputText, type CareerTaskModelOutput, type CareerTaskReasoner } from "./model-protocol.js";
import { projectFiles } from "./project-executor.js";
import { understandingHash } from "./project-understanding.js";

export interface RefinementProjectLookupDeps {
  loadAny: (id: string) => Promise<AnyStore>;
  checkRoot: (s: AnyStore) => Promise<unknown>;
}

export async function resolveRefinementProject(
  s: AnyStore,
  deps: RefinementProjectLookupDeps,
): Promise<Store<ProjectUnderstandingTask> | undefined> {
  if (s.task.kind !== "experience_refine" || !s.task.refinement.projectContext) return undefined;
  const context = s.task.refinement.projectContext;
  // Legacy sessions retain the explicit browser compatibility check until
  // their own migration; a new kernel consensus has one Host authority.
  if (!/^ct_[a-f0-9]{32}$/.test(context.sessionId)) return undefined;
  const project = projectStore(await deps.loadAny(context.sessionId));
  const session = project.task.project;
  await deps.checkRoot(project);
  if (
    project.task.status !== "completed" ||
    session.phase !== "confirmed" ||
    session.revision !== context.revision ||
    session.summaryHash !== context.summaryHash ||
    session.confirmation?.revision !== context.revision ||
    session.confirmation.summaryHash !== context.summaryHash ||
    !session.understanding ||
    understandingHash(session.understanding) !== context.summaryHash ||
    understandingHash(context.understanding) !== context.summaryHash
  ) {
    fail("project_context_changed");
  }
  return project;
}

export interface ConversationExecutionHost extends RefinementProjectLookupDeps {
  signal: AbortSignal;
  broker: EvidenceBroker;
  checkedAny: (fn: AnyChange) => Promise<AnyStore>;
  reserve: (s: AnyStore, kind: "model" | "tool") => Promise<void>;
  requireTools: (s: AnyStore, toolCalls: number) => Promise<void>;
  checkEgress?: (grants: readonly UnderstandingGrant[], signal?: AbortSignal) => Promise<void>;
  preserveOverflow: (
    s: AnyStore,
    output: string,
    runGeneration?: number,
    providerFields?: ReturnType<typeof providerJournalFields>,
  ) => Promise<void>;
  reasoner: CareerTaskReasoner;
}

async function recheckRefinementProject(host: ConversationExecutionHost, preflightForModel = false): Promise<number> {
  let project: Store<ProjectUnderstandingTask> | undefined;
  let files: ReturnType<typeof projectFiles> = [];
  await host.checkedAny(async s => {
    project = await resolveRefinementProject(s, host);
    if (!project) return;
    files = projectFiles(project);
    if (preflightForModel && files.length) await host.requireTools(s, 2 * files.length);
  });
  if (!project) return 0;
  for (const item of files) {
    const grant = project.grants.find(g => g.id === item.grantId && !g.revokedAt);
    if (!grant) fail("project_context_changed");
    await host.checkedAny(async s => {
      await resolveRefinementProject(s, host);
      await host.reserve(s, "tool");
      event(s.task, "tool_call", "Revalidate confirmed kernel project background; not personal evidence.");
    });
    let result: EvidenceResult;
    try {
      result = await host.broker.execute(
        grant!,
        { operation: "read", path: item.path, startLine: item.startLine, endLine: item.startLine },
        host.signal,
      );
    } catch {
      host.signal.throwIfAborted();
      fail("project_context_changed");
    }
    if (!result!.evidence.some(value => value.hash === item.hash)) fail("project_context_changed");
  }
  await host.checkedAny(async s => {
    await resolveRefinementProject(s, host);
  });
  return files.length;
}

export async function executeConversationTask(id: string, host: ConversationExecutionHost): Promise<void> {
  for (;;) {
    const postSendChecks = await recheckRefinementProject(host, true);
    const state = await host.checkedAny(async s => {
      if (Buffer.byteLength(JSON.stringify(s)) > 8 * 1024 * 1024) fail("task_storage_budget");
      if (host.checkEgress) {
        const linked = await resolveRefinementProject(s, host);
        if (linked) await host.checkEgress(linked.grants, host.signal);
      }
      if (postSendChecks) {
        await resolveRefinementProject(s, host);
        await host.requireTools(s, postSendChecks);
      }
      await host.reserve(s, "model");
      event(
        s.task,
        "model",
        `${s.task.kind} send ${s.task.usage.modelCalls}/${s.task.budget.maxModelCalls}; same root/runtime/ledger.`,
      );
    });
    if (!isConversationTask(state.task)) fail("task_kind_not_supported_by_operation", 422);
    const task = state.task as ConversationTask;
    const prompt = task.kind === "experience_refine" ? experienceRefinePrompt(task, state.recent) : freeChatPrompt(task, state.recent);
    const boundSource = task.kind === "free_chat" ? resumeCandidateSource(task) : undefined;
    const contract = task.kind === "free_chat" ? task.responseContract : undefined;
    const phase =
      contract === "job_search_comparison_v1"
        ? "job_search_comparison"
        : contract === "resume_replacement_v1"
          ? "resume_replacement"
          : contract === "resume_candidate_v1"
            ? "resume_candidate"
            : contract
              ? "resume_candidate_bound"
              : task.kind;
    const response: CareerTaskModelOutput = await host.reasoner(prompt, host.signal, phase, freeChatImages(task), boundSource);
    const output = modelOutputText(response);
    const finishReason = modelFinishReason(response);
    const providerFields = providerJournalFields(response, task.usage.modelCalls);
    // Preserve the complete transport output before parsing or rejecting it.
    await host.checkedAny(async s => {
      if (task.kind === "experience_refine") {
        const observation = providerFields.providerObservation;
        event(
          s.task,
          "receipt",
          `模型已返回 · ${
            observation?.inputTokens !== undefined && observation.outputTokens !== undefined
              ? `输入 ${observation.inputTokens} / 输出 ${observation.outputTokens} tokens`
              : "未上报 token"
          } · 开始校验候选与引用`,
        );
      }
      if (output.length > 126000) {
        await host.preserveOverflow(s, output, s.runGeneration, providerFields);
        return;
      }
      s.recent.push({ kind: `${task.kind}_output`, turn: task.turn, output, finishReason, ...providerFields });
      if (!isCareerTask(s.task) && s.task.kind !== "growth_practice" && modelOutputIncomplete(response)) {
        s.task.partialOutput = { text: output, finishReason };
      }
    });
    if (output.length > 126000) fail("decision_output_budget", 413);
    if (modelOutputIncomplete(response)) fail("model_output_incomplete", 422);
    await recheckRefinementProject(host, false);
    let decision: z.infer<typeof FreeChatReplyDecisionSchema>;
    let refinementReply: WritingReply | undefined;
    let attribution: ReturnType<typeof reviewResumeCandidateAttribution> | undefined;
    let workCoverage: ReturnType<typeof reviewResumeCandidateWorkCoverage> | undefined;
    try {
      if (task.kind === "experience_refine") {
        refinementReply = experienceRefineReply(task, output);
        decision = { kind: "reply", content: JSON.stringify(refinementReply) };
      } else if (task.responseContract === "job_search_comparison_v1") {
        if (!JobSearchComparisonProgramSchema.safeParse(JSON.parse(output)).success) fail("invalid_job_search_comparison", 422);
        decision = { kind: "reply", content: output };
      } else if (task.responseContract === "resume_replacement_v1") {
        if (!ResumeReplacementSelectionSchema.safeParse(JSON.parse(output)).success) fail("invalid_resume_replacement", 422);
        decision = { kind: "reply", content: output };
      } else if (task.responseContract) {
        const schema = task.responseContract === "resume_candidate_v1" ? ResumeCandidateSchema : resumeCandidateBoundSchema(boundSource);
        const candidate = JSON.parse(output);
        if (!schema.safeParse(candidate).success) fail("invalid_resume_candidate", 422);
        if (task.responseContract === "resume_candidate_v4" || task.responseContract === "resume_candidate_v5") {
          attribution = reviewResumeCandidateAttribution(boundSource, candidate);
          if (task.responseContract === "resume_candidate_v5") workCoverage = reviewResumeCandidateWorkCoverage(boundSource, candidate);
          if (attribution.length) fail("candidate_source_attribution_conflict", 422);
          if (workCoverage?.missingCurrentGroups.length) fail("candidate_current_work_omitted", 422);
        }
        // Preserve the exact full wire, including whitespace. No exporter repairs.
        decision = { kind: "reply", content: output };
      } else {
        const reply = parseFreeChatReply(output);
        decision = { ...reply, actions: freeChatActions(task, reply) };
      }
    } catch (error) {
      if (error instanceof CareerTaskError && error.status !== 422) throw error;
      const rejected = state.recent.filter(
        item =>
          typeof item === "object" &&
          item !== null &&
          "kind" in item &&
          item.kind === `${task.kind}_rejected` &&
          "turn" in item &&
          item.turn === task.turn,
      ).length;
      const code = error instanceof SyntaxError ? "invalid_json" : task.kind === "experience_refine" ? "invalid_experience_reply" : safeCode(error);
      await host.checkedAny(s => {
        s.recent.push({
          kind: `${task.kind}_rejected`,
          turn: task.turn,
          code,
          ...(attribution?.length ? { attribution } : {}),
          ...(workCoverage?.missingCurrentGroups.length ? { workCoverage } : {}),
          ...(task.kind === "experience_refine" && error instanceof Error ? { validation: error.message } : {}),
        });
        event(s.task, "decision", `Rejected conversational output: ${code}; complete output retained.`);
      });
      if (contract === "job_search_comparison_v1") fail("invalid_job_search_comparison", 422);
      if (contract === "resume_replacement_v1") fail("invalid_resume_replacement", 422);
      if (rejected >= 2) fail("decision_repair_exhausted", 422);
      continue;
    }
    await host.checkedAny(s => {
      if (!isConversationTask(s.task)) fail("task_kind_not_supported_by_operation", 422);
      const current = s.task as ConversationTask;
      const observation = providerFields.providerObservation;
      const isAntigravity = current.runtimeBinding.id.startsWith("antigravity:");
      const splitIdx = current.runtimeBinding.label.indexOf("·");
      const rawLeft = splitIdx > 0 ? current.runtimeBinding.label.slice(0, splitIdx).trim() : current.runtimeBinding.label.trim();
      const rawRight = splitIdx > 0 ? current.runtimeBinding.label.slice(splitIdx + 1).trim() : "";
      const lowerBinding = current.runtimeBinding.label.toLowerCase();
      const inferredProvider: "antigravity" | "gemini" | "ollama" | "openai-compatible" | "custom" =
        isAntigravity
          ? "antigravity"
          : /generativelanguage\.googleapis\.com|\bgemini\b/.test(lowerBinding)
            ? "gemini"
            : /localhost|127\.0\.0\.1|\[::1\]|\bollama\b/.test(lowerBinding)
              ? "ollama"
              : /api\.openai\.com|chatgpt|\bopenai\b|deepseek|openrouter|anthropic/.test(lowerBinding)
                ? "openai-compatible"
                : "custom";
      const effectiveDurationMs = observation?.durationMs ?? observation?.wallMs;
      const reply: NonNullable<FreeChatTask["reply"]> = {
        id: `msg_${digest([id, current.turn]).slice(0, 28)}`,
        role: "assistant",
        content: decision.content,
        ...(decision.actions?.length ? { actions: decision.actions } : {}),
        createdAt: date(),
        meta: {
          provider: inferredProvider,
          providerLabel: rawRight ? rawLeft : current.runtimeBinding.label,
          model: observation?.executionSummary?.model ?? (rawRight || current.runtimeBinding.label),
          source: "agent-host",
          status: "ready",
          observedAt: date(),
          taskId: current.id,
          ...(finishReason ? { finishReason, ...(["stop", "end_turn"].includes(finishReason) ? { completeness: "complete" as const } : {}) } : {}),
          ...(observation?.effort ? { effort: observation.effort } : {}),
          ...(isAntigravity && effectiveDurationMs !== undefined ? { durationMs: effectiveDurationMs } : {}),
          ...(isAntigravity && observation?.executionSummary ? { executionSummary: observation.executionSummary } : {}),
        },
      };
      if (current.conversation.messages.some(message => message.id === reply.id)) fail("duplicate_message_identity", 422);
      current.conversation.messages.push(reply);
      current.reply = reply;
      if (current.kind === "free_chat" && reply.actions?.some(card => card.type === "visual_artifact")) {
        const sourceHash = freeChatVisualSourceHash(current);
        if (sourceHash) current.lastVisualArtifact = { messageId: reply.id, sourceHash };
      }
      if (current.kind === "experience_refine") current.refinementReply = refinementReply;
      delete current.partialOutput;
      hold(s, "awaiting_answer");
      event(current, "decision", "Conversation reply ready; no tool, resume write or fact adoption executed. Next turn requires explicit user input.");
    });
    return;
  }
}
