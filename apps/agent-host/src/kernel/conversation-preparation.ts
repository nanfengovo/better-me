import {
  conversationTurnActivities, isConversationTask, resumeCandidateSource,
  type ChatSkillContext, type ConversationActivityData, type ConversationTask,
  type LocalChatBudgetReceipt, type TokenCounter,
} from "@better-me/agent-contracts";
import type { planLocalWindow } from "../tasks/local-resource-policy.js";
import { measureAgentInput, traceModelInput } from "./agent-execution-trace.js";
import { chatCheckpoint, deliveryStep } from "./chat-delivery.js";
import { chatHistoryProjection } from "./chat-history.js";
import type { ConversationExecutionHost } from "./conversation-executor.js";
import { resolveRefinementProject } from "./conversation-project.js";
import { experienceRefinePrompt, localRefinementTurn } from "./experience-refine.js";
import {
  freeChatPrompt, isLocalOllamaChatRetry, planChatDelivery, planChatIntent, planLocalFreeChat, requestedStrategy,
} from "./free-chat.js";
import { event, fail } from "./kernel-helpers.js";
import type { CareerTaskModelPhase } from "./model-protocol.js";
import { prepareResumeReading, selectedResume } from "./resume-reading.js";

/** Capture one dispatch against the revision checked and charged by the Host. */
export async function prepareConversationAttempt(
  host: ConversationExecutionHost,
  postSendChecks: number,
  windowTokens?: number,
  policy?: ReturnType<typeof planLocalWindow>,
  count?: TokenCounter,
) {
  const planned: {
    local?: { prompt: string; budget: LocalChatBudgetReceipt; beforeBytes: number; canLoadSkills: boolean; plainReply?: boolean };
    refinement?: ReturnType<typeof localRefinementTurn>;
    reading?: ReturnType<typeof prepareResumeReading>;
    skills?: ChatSkillContext;
    delivery?: ReturnType<typeof planChatDelivery>;
    intent?: ReturnType<typeof planChatIntent>;
  } = {};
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
    let modelActivity: ConversationActivityData | undefined;
    if (s.task.kind === "free_chat" && !s.task.responseContract) {
      const latest = s.task.conversation.messages.at(-1);
      if (latest?.interviewBriefing) requestedStrategy(s.task);
      const activity = conversationTurnActivities(s.task.events);
      const loaded = [...new Set(activity.flatMap(step => step.stage === "skills" ? step.skills ?? [] : []))];
      const checkpoint = chatCheckpoint(s.recent, s.task.turn);
      // A confirmed form already selects the conversation path. A later
      // delivery review can still require a replan for this same turn.
      const choosing = host.supportsChatPlanning && (checkpoint ? checkpoint.kind === "chat_replan" : !latest?.a2ui);
      const canLoad = (choosing || !loaded.length) && (await host.effectiveAvailable(s)).modelCalls >= 2;
      planned.skills = { loaded, canLoad };
      planned.delivery = planChatDelivery(s.task, s.recent, windowTokens, planned.skills, count);
      if (choosing) {
        planned.intent = planChatIntent(s.task, s.recent, planned.skills, windowTokens, count);
        planned.local = planned.intent.local;
        planned.skills.canLoad = planned.intent.canLoadSkills;
        modelActivity = { stage: "generating", delivery: "plan",
          skillCatalog: planned.skills.canLoad ? "offered" : loaded.length ? "using_loaded" : canLoad ? "context_budget" : "model_budget" };
      } else if (checkpoint?.kind === "chat_conversation" && checkpoint.resumeAdvice) {
        planned.reading = prepareResumeReading(s.task, s.recent, planned.skills, windowTokens, count);
        planned.local = planned.reading.material;
        modelActivity = { stage: "generating", reading: planned.reading.reading };
      } else if (planned.delivery) {
        const { phase, count, criteriaCount } = deliveryStep(planned.delivery.state);
        planned.local = planned.delivery.local;
        modelActivity = { stage: "generating", delivery: phase, criteriaCount, ...(count ? { expectedItems: count } : {}),
          ...(phase === "draft" && loaded.length ? { skillCatalog: "using_loaded" } : {}) };
      } else {
        planned.local = planLocalFreeChat(s.task, s.recent, windowTokens, planned.skills, count);
        if (planned.local) planned.skills.canLoad = planned.local.canLoadSkills;
        modelActivity = {
          stage: "generating",
          skillCatalog: loaded.length ? "using_loaded"
            : !canLoad ? "model_budget"
            : planned.skills.canLoad ? "offered" : "context_budget",
        };
      }
      if (planned.local && !planned.local.budget.fits && !planned.intent && !planned.reading
        && planned.delivery?.state.plan.action !== "visual_artifact"
        && s.task.conversation.context?.resumeEditContext?.experiences.some(e => e.claims.length)
        && !selectedResume(s.task, s.recent)) {
        planned.reading = prepareResumeReading(s.task, s.recent, planned.skills, windowTokens, count, true);
        planned.local = planned.reading.material;
        planned.delivery = undefined;
        modelActivity = { stage: "generating", reading: planned.reading.reading };
      }
      if (planned.local) {
        const { foldedTurns, historySelection } = chatHistoryProjection(s.task, windowTokens, count);
        if (foldedTurns) planned.local.budget.foldedTurns = foldedTurns;
        if (historySelection) planned.local.budget.historySelection = historySelection;
        if (policy) planned.local.budget.runtime = policy.profile;
      }
    }
    if (planned.local && !planned.local.budget.fits) {
      event(s.task, "decision", "Context budget exceeded before dispatch.", { stage: "stopped", reason: "budget", delivery: modelActivity?.delivery });
      s.task.events.at(-1)!.trace = { generation: s.runGeneration, outcome: "failed",
        context: measureAgentInput(planned.local.prompt, { budget: planned.local.budget }) };
      return;
    }
    if (s.task.kind === "experience_refine" && windowTokens) {
      planned.refinement = localRefinementTurn(s.task, windowTokens);
    }
    await host.reserve(s, "model");
    event(
      s.task,
      "model",
      `${s.task.kind} send ${s.task.usage.modelCalls}/${s.task.budget.maxModelCalls}; same root/runtime/ledger.`,
      modelActivity,
    );
    if (planned.local) {
      traceModelInput(s, planned.local.prompt, {
        beforeBytes: planned.local.beforeBytes,
        budget: planned.local.budget,
        reason: planned.intent || planned.reading ? "context_projection" : "history_window",
        projectedKind: planned.reading ? "resume" : planned.intent ? "memory" : "history",
      });
    } else if (planned.intent || planned.delivery) {
      traceModelInput(s, planned.intent?.prompt ?? planned.delivery!.prompt);
    }
  });
  if (planned.local && !planned.local.budget.fits) fail("local_chat_context_limit", 422);
  if (!isConversationTask(state.task)) fail("task_kind_not_supported_by_operation", 422);
  const task = state.task as ConversationTask;
  const localPlan = planned.local;
  const prompt = task.kind === "experience_refine" ? planned.refinement?.prompt ?? experienceRefinePrompt(task, state.recent)
    : planned.intent?.prompt ?? planned.delivery?.prompt ?? localPlan?.prompt ?? freeChatPrompt(task, state.recent, planned.skills);
  const boundSource = task.kind === "free_chat" ? resumeCandidateSource(task) : undefined;
  const contract = task.kind === "free_chat" ? task.responseContract : undefined;
  const phase: CareerTaskModelPhase =
    contract === "employer_discovery_v1" ? "employer_discovery" :
    contract === "job_search_comparison_v1"
      ? "job_search_comparison"
      : contract === "resume_replacement_v1"
        ? "resume_replacement"
        : contract === "resume_candidate_v1"
          ? "resume_candidate"
          : contract
            ? "resume_candidate_bound"
            : task.kind;
  const replyOnly = planned.skills?.canLoad === false;
  const delivery = planned.delivery?.state;
  const step = delivery && deliveryStep(delivery);
  const analysisContract = localPlan
    ? { mode: "local_free_chat_budget", retry: Boolean(task.partialOutput), replyOnly,
        ...(planned.intent ? { assess: true, allowResumeRead: planned.intent.allowResumeRead } : {}),
        ...(planned.reading ? { readingIds: planned.reading.ids, selectSources: planned.reading.select } : {}),
        ...(step ? { delivery: step } : {}),
        ...(localPlan.plainReply ? { plainReply: true } : {}),
        replyTokens: localPlan.budget.replyTokens, nativeWindow: windowTokens }
    : planned.refinement ? planned.refinement.schema
    : planned.intent ? { mode: "chat_intent", replyOnly }
    : step ? { mode: "chat_delivery", delivery: step }
    : task.kind === "free_chat" && isLocalOllamaChatRetry(task) ? { mode: "local_free_chat_retry", replyOnly }
    : replyOnly ? { mode: "chat_reply_only" } : undefined;
  return { state, task, planned, localPlan, prompt, boundSource, contract, phase, step, delivery, analysisContract };
}
