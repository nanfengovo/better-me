import { acceptsSelfContainedPresentation, asksForExternalEvidence } from "./presentation-coverage.js";
import { hasExplicitPresentationRequest, explicitPresentationKind } from "./reply-document-acceptance.js";
import {
  conversationTurnActivities, isConversationTask, resumeCandidateSource, usesLocalChatBudget,
  type ChatSkillContext, type ConversationActivityData, type ConversationTask,
  type LocalChatBudgetReceipt, type TokenCounter,
} from "@better-me/agent-contracts";
import type { planLocalWindow } from "../tasks/local-resource-policy.js";
import { measureAgentInput, traceModelInput } from "./agent-execution-trace.js";
import { chatCheckpoint, deliveryStep } from "./chat-delivery.js";
import { chatHistoryProjection } from "./chat-history.js";
import { buildNativeFreeChatMessages } from "./native-chat-messages.js";
import type { ConversationExecutionHost } from "./conversation-executor.js";
import { resolveRefinementProject } from "./conversation-project.js";
import { experienceRefinePrompt, localRefinementTurn } from "./experience-refine.js";
import {
  freeChatPrompt, isLocalOllamaChatRetry, planChatDelivery, planChatIntent, planLocalFreeChat, requestedStrategy, requestsVisualArtifact,
} from "./free-chat.js";
import { event, fail } from "./kernel-helpers.js";
import type { CareerTaskModelPhase } from "./model-protocol.js";
import { prepareResumeReading, selectedResume } from "./resume-reading.js";

const STRICT_DELIVERY_CONSTRAINT_RE =
  /(?:\d+|[一二两三四五六七八九十百]+)\s*(?:条|项|点|段|句|道|题|篇|轮|种)|\d+\s*(?:个|份)|逐字|双语|中英|每行一|严格按|只用|\b(?:exact(?:ly)?|verbatim|bilingual|in english|one per line|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:items|points|steps|questions|lines|options|examples|suggestions))\b/iu;

export function shouldUseDirectFreeChat(
  task: Extract<ConversationTask, { kind: "free_chat" }>,
  latest: ConversationTask["conversation"]["messages"][number] | undefined,
  checkpoint: ReturnType<typeof chatCheckpoint>,
): boolean {
  if (checkpoint || !latest || latest.role !== "user") return false;
  if (task.responseContract || latest.a2ui || latest.requestedAction || latest.interviewBriefing || latest.references?.length) return false;
  if (task.conversation.messages.some(message => message.attachments?.length)) return false;
  if (requestsVisualArtifact(task)) return false;
  const context = task.conversation.context;
  if (context && (context.resumeEditContext || context.investigation || context.resumeSummary || context.currentJob || context.selectedText || context.harvestedProjects?.length || context.sharedMemory)) return false;
  if (requestedStrategy(task) || asksForExternalEvidence(latest.content)) return false;
  // A display directive is not authorization to investigate, nor evidence that the input is complete.
  // Ambiguous and multiple views continue through ordinary planning, not the restricted reply schema.
  if (hasExplicitPresentationRequest(latest.content)) return acceptsSelfContainedPresentation(latest.content, explicitPresentationKind(latest.content));
  if (STRICT_DELIVERY_CONSTRAINT_RE.test(latest.content)) return false;
  return true;
}

/** Capture one dispatch against the revision checked and charged by the Host. */
export async function prepareConversationAttempt(
  host: ConversationExecutionHost,
  postSendChecks: number,
  windowTokens?: number,
  policy?: ReturnType<typeof planLocalWindow>,
  count?: TokenCounter,
  measuredRunnerWindow?: number,
  coldRunner = false,
) {
  const planned: {
    local?: { prompt: string; budget: LocalChatBudgetReceipt; beforeBytes: number; canLoadSkills: boolean; plainReply?: boolean };
    refinement?: ReturnType<typeof localRefinementTurn>;
    reading?: ReturnType<typeof prepareResumeReading>;
    skills?: ChatSkillContext;
    delivery?: ReturnType<typeof planChatDelivery>;
    intent?: ReturnType<typeof planChatIntent>;
    directFreeChat?: boolean;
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
      // A confirmed form already selects the conversation path. Source-free ordinary
      // multi-turn chats skip the extra intent-planning round-trip and enter
      // free_chat directly (where the model can still emit plan_delivery or
      // load_skills when needed). A later delivery review can still replan.
      // Full native guidance defaults only on a measured, loaded runner.
      // Its adaptive per-call window can be smaller; the native compiler still
      // enforces that exact effective token budget with compact guidance fallback.
      const availableModelCalls = (await host.effectiveAvailable(s)).modelCalls;
      const freeTask = s.task;
      const local = usesLocalChatBudget(freeTask.runtimeBinding);
      const explicitDirect = process.env.BETTERME_DIRECT_FREE_CHAT === "1";
      const presentation=explicitPresentationKind(latest?.content??"");
      const eligible=shouldUseDirectFreeChat(freeTask, latest, checkpoint);
      const fitsNative=(window=windowTokens)=>Boolean(buildNativeFreeChatMessages({
        task:freeTask,recent:s.recent,windowTokens:window,count,presentation,
        skills:{loaded,canLoad:!loaded.length && availableModelCalls>=2},
      }));
      // Idle /api/ps is not absent capability. Native Ollama will explicitly set
      // num_ctx, num_predict, truncate:false and shift:false on the actual dispatch.
      // Never infer a larger cold context from the model's advertised capacity.
      const boundedPresentation=()=>Boolean(windowTokens && windowTokens>=4096 && process.env.BETTERME_NATIVE_CHAT_MESSAGES!=="0"
        && ((measuredRunnerWindow??0)>=4096 || coldRunner) && fitsNative(coldRunner?Math.min(windowTokens,4096):windowTokens));

      const directFreeChat = host.directFreeChatFastPath === true
        && eligible
        && (!local || (presentation ? boundedPresentation() : explicitDirect || ((measuredRunnerWindow ?? 0)>=4096 && (process.env.BETTERME_NATIVE_CHAT_MESSAGES==="0" || fitsNative()))));
      planned.directFreeChat = directFreeChat;
      const choosing = host.supportsChatPlanning && (checkpoint ? checkpoint.kind === "chat_replan" : !latest?.a2ui && !directFreeChat);
      const canLoad = (choosing || !loaded.length) && availableModelCalls >= 2;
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
        planned.local = planLocalFreeChat(s.task, s.recent, windowTokens, planned.skills, count, directFreeChat && hasExplicitPresentationRequest(latest?.content ?? ""));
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
        ...(localPlan.plainReply ? { plainReply: true, ...(explicitPresentationKind(task.conversation.messages.at(-1)?.content ?? "") ? { presentation: explicitPresentationKind(task.conversation.messages.at(-1)?.content ?? "") } : {}) } : {}),
        ...(planned.directFreeChat ? { directNative: true } : {}),
        replyTokens: localPlan.budget.replyTokens, nativeWindow: windowTokens }
    : planned.refinement ? planned.refinement.schema
    : planned.intent ? { mode: "chat_intent", replyOnly }
    : step ? { mode: "chat_delivery", delivery: step }
    : task.kind === "free_chat" && isLocalOllamaChatRetry(task) ? { mode: "local_free_chat_retry", replyOnly }
    : replyOnly ? { mode: "chat_reply_only" } : undefined;
  return { state, task, planned, localPlan, prompt, boundSource, contract, phase, step, delivery, analysisContract };
}
