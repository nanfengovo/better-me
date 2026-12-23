import { checkOrderedWire, preparePartialReplyDocument, stripTrailingPresentationFragment } from "./ordered-reply.js";
import { resolveReplyDataReference, type ReplyDocumentOrder } from "@better-me/agent-contracts";
import { bindSimulationSourceSeries } from "./simulation-source.js";
import { ReplyDocumentValidationError, normalizeReplyDocumentDraft, validateReplyDocumentCandidate, validateExplicitPresentation, explicitPresentationKind, cleanPresentationProse } from "./reply-document-acceptance.js";
import { ResumeReplacementSelectionSchema } from "@better-me/core";
import type { WritingReply } from "@better-me/core/experience-writing";
import {
  EmployerDiscoveryStepSchema,
  FreeChatReplyDecisionSchema,
  JobSearchComparisonProgramSchema,
  ResumeCandidateSchema,
  isCareerTask,
  resumeCandidateBoundSchema,
  usesLocalChatBudget,
  reviewResumeCandidateAttribution,
  reviewResumeCandidateWorkCoverage,
  type TokenCounter,
  type UnderstandingGrant,
} from "@better-me/agent-contracts";
import type { z } from "zod";
import type { EvidenceBroker } from "../understanding/evidence-broker.js";
import { CareerTaskError, safeCode } from "../tasks/evidence.js";
import { providerJournalFields } from "../tasks/provider-observation.js";
import { planLocalWindow, type ChatResources } from "../tasks/local-resource-policy.js";
import { finishResumePage } from "./resume-reading.js";
import { traceModelReturn } from "./agent-execution-trace.js";
import { experienceRefineReply } from "./experience-refine.js";
import { continueA2ui } from "./a2ui-session.js";
import { freeChatActions, freeChatImages, isSourceFreeLocalChat, normalizeOverEscapedMarkdown, parseFreeChatWire, repairFreeChatJsonEnvelope, requestsVisualArtifact, verifyReplyDocumentScope } from "./free-chat.js";
import { chatCheckpoint, countChatDeliveryGaps, deliveryCheckpoint, DeliveryGap, MAX_CHAT_DELIVERY_GAPS, readDeliveryDraft, readDeliveryPlan, verifyDelivery } from "./chat-delivery.js";
import { acceptResumeShareInterruption, decideChatStep, inspectChatCards, missingVisualSource, readCardDraft } from "./chat-decision.js";
import { event, fail, recordToolResult, type AnyChange, type AnyStore } from "./kernel-helpers.js";
import { modelFinishReason, modelOutputIncomplete, modelOutputText, PlainChatReplySchema, type CareerTaskModelOutput, type CareerTaskReasoner } from "./model-protocol.js";
import { prepareConversationAttempt } from "./conversation-preparation.js";
import { recheckRefinementProject, type RefinementProjectLookupDeps } from "./conversation-project.js";
import { publishConversationReply } from "./conversation-reply.js";
import { runChatInvestigation } from "./chat-investigation.js";
import { buildNativeFreeChatMessages } from "./native-chat-messages.js";

export { resolveRefinementProject, type RefinementProjectLookupDeps } from "./conversation-project.js";

export interface ConversationExecutionHost extends RefinementProjectLookupDeps {
  signal: AbortSignal;
  broker: EvidenceBroker;
  inspectAny?: (fn: AnyChange) => Promise<AnyStore>;
  checkedAny: (fn: AnyChange) => Promise<AnyStore>;
  reserve: (s: AnyStore, kind: "model" | "tool") => Promise<void>;
  effectiveAvailable: (s: AnyStore) => Promise<{ modelCalls: number; toolCalls?: number }>;
  requireTools: (s: AnyStore, toolCalls: number) => Promise<void>;
  checkEgress?: (grants: readonly UnderstandingGrant[], signal?: AbortSignal) => Promise<void>;
  preserveOverflow: (
    s: AnyStore,
    output: string,
    runGeneration?: number,
    providerFields?: ReturnType<typeof providerJournalFields>,
  ) => Promise<void>;
  reasoner: CareerTaskReasoner;
  readChatResources?: (signal: AbortSignal) => Promise<ChatResources | undefined>;
  resolveLocalTokenCounter?: (signal: AbortSignal) => Promise<TokenCounter | undefined>;
  readLocalChatWindow?: (signal: AbortSignal) => Promise<number | undefined>;
  supportsChatPlanning?: boolean;
  directFreeChatFastPath?: boolean;
  investigationTrial?: import("./investigation-method.js").InvestigationTrial;
}

export async function executeConversationTask(id: string, host: ConversationExecutionHost): Promise<void> {
  const snapshot = await (host.inspectAny ?? host.checkedAny)(() => false);
  const initialTask = snapshot.task;
  if (initialTask.kind === "free_chat" && !initialTask.responseContract && requestsVisualArtifact(initialTask)) {
    const blocker = missingVisualSource(initialTask);
    if (blocker) return publishConversationReply(id, host, blocker, { fromHost: true });
  }
  const localChat = initialTask.kind === "free_chat" && !initialTask.responseContract
    && usesLocalChatBudget(initialTask.runtimeBinding) && !freeChatImages(initialTask).length;
  const resources = localChat ? await host.readChatResources?.(host.signal) : undefined;
  const availableWindow = initialTask.kind === "experience_refine" ? await host.readLocalChatWindow?.(host.signal)
    : host.readChatResources ? resources?.runner.window
    : localChat ? await host.readLocalChatWindow?.(host.signal) : undefined;
  const count = availableWindow ? await host.resolveLocalTokenCounter?.(host.signal) : undefined;
  const policy = localChat && resources ? planLocalWindow(initialTask, resources, count) : undefined;
  const windowTokens = policy?.window ?? availableWindow;
  const measuredRunnerWindow = resources?.runner.state === "loaded" ? resources.runner.window : undefined;
  if (initialTask.kind === "free_chat" && initialTask.conversation.context?.investigation) {
    return runChatInvestigation(host, initialTask, windowTokens, count);
  }
  const linked = initialTask.kind === "experience_refine" && !!initialTask.refinement.projectContext;
  for (;;) {
    const postSendChecks = linked ? await recheckRefinementProject(host, true) : 0;
    const { state, task, planned, localPlan, prompt, boundSource, contract, phase, step, delivery, analysisContract } =
      await prepareConversationAttempt(host, postSendChecks, windowTokens, policy, count, measuredRunnerWindow, resources?.runner.state === "idle");
    const started = performance.now();
    // Decide from the current turn after context updates, not the snapshot used
    // earlier to bind the runtime. Evidence-bearing replies are never previewed.
    const context = task.conversation.context;
    const allowProvisionalReply = task.kind === "free_chat" && phase === "free_chat"
      && !context?.investigation && !context?.resumeSummary && !context?.resumeEditContext
      && !context?.selectedText && !context?.harvestedProjects?.length
      && !task.conversation.messages.at(-1)?.references?.length;
    const nativeMessages =
      task.kind === "free_chat" &&
      !task.responseContract &&
      phase === "free_chat" &&
      !planned.intent &&
      !planned.delivery &&
      !planned.reading
        ? buildNativeFreeChatMessages({
            task,
            recent: state.recent,
            skills: planned.skills,
            windowTokens,
            count,
            images: freeChatImages(task),
            presentation: localPlan?.plainReply ? explicitPresentationKind(task.conversation.messages.at(-1)?.content ?? "") : undefined,
          })
        : undefined;
    const response: CareerTaskModelOutput = await host.reasoner(prompt, host.signal, phase, freeChatImages(task),
      boundSource, analysisContract, undefined, undefined, undefined, allowProvisionalReply, nativeMessages);
    const elapsedMs = Math.ceil(performance.now() - started);
    const output = modelOutputText(response);
    const finishReason = modelFinishReason(response);
    const providerFields = providerJournalFields(response, task.usage.modelCalls);
    // Preserve the complete transport output before parsing or rejecting it.
    await host.checkedAny(async s => {
      if (task.kind === "free_chat" && !modelOutputIncomplete(response) && output.length <= 126000) {
        event(s.task, "receipt", "The model reply was received and is being validated.", { stage: "validating" });
      }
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
      traceModelReturn(s, elapsedMs, response, prompt);
      if (output.length > 126000) {
        await host.preserveOverflow(s, output, s.runGeneration, providerFields);
        return;
      }
      s.recent.push({ kind: `${task.kind}_output`, turn: task.turn, output, finishReason, ...(planned.reading ? { delivery: "resume_reading" } : planned.intent ? { delivery: "plan" } : step ? { delivery: step.phase } : {}), ...providerFields });
      if (!isCareerTask(s.task) && s.task.kind !== "growth_practice" && modelOutputIncomplete(response)) {
        s.task.partialOutput = { text: output, finishReason };
      }
    });
    if (output.length > 126000) fail("decision_output_budget", 413);
    if (modelOutputIncomplete(response)) fail("model_output_incomplete", 422);
    if (linked) await recheckRefinementProject(host, false);
    let decision: z.infer<typeof FreeChatReplyDecisionSchema>;
    let partialDocument: number[] | undefined;
    let refinementReply: WritingReply | undefined;
    let attribution: ReturnType<typeof reviewResumeCandidateAttribution> | undefined;
    let workCoverage: ReturnType<typeof reviewResumeCandidateWorkCoverage> | undefined;
    try {
      if (task.kind === "experience_refine") {
        refinementReply = experienceRefineReply(task, planned.refinement ? planned.refinement.decode(output) : output);
        decision = { kind: "reply", content: JSON.stringify(refinementReply) };
      } else if (task.responseContract === "employer_discovery_v1") {
        if (!EmployerDiscoveryStepSchema.safeParse(JSON.parse(output)).success) fail("invalid_employer_discovery", 422);
        decision = { kind: "reply", content: output };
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
        let wire: unknown;
        try {
          wire = JSON.parse(repairFreeChatJsonEnvelope(output));
          if(task.kind==="free_chat"&&explicitPresentationKind(task.conversation.messages.at(-1)?.content??"")==="simulation")wire=bindSimulationSourceSeries(wire,task.conversation.messages.at(-1)?.content??"");
        } catch (error) {
          // Only a supplemental page already has verified findings to deliver.
          if (!planned.reading?.supplement || !(error instanceof SyntaxError)) throw error;
        }
        if (allowProvisionalReply && task.kind === "free_chat" && !task.responseContract && !planned.intent && !planned.delivery && !planned.reading && !step && !requestsVisualArtifact(task) && !task.conversation.messages.at(-1)?.requestedAction) {
          const retries=state.recent.filter(row=>row && typeof row==="object" && "kind" in row && row.kind==="free_chat_rejected" && "turn" in row && row.turn===task.turn && (!("runGeneration" in row)||row.runGeneration===state.runGeneration)).length;
          const partial = preparePartialReplyDocument(wire,{allowTextOnly: retries>=2});
          if (partial) {wire=partial.wire;partialDocument=partial.rejected;}
        }
        if (localPlan?.plainReply) {
          wire = normalizeReplyDocumentDraft(wire);
          validateReplyDocumentCandidate(wire);
          checkOrderedWire(wire);
          const plain = PlainChatReplySchema.safeParse(wire);
          if (!plain.success) fail("invalid_plain_chat_reply", 422);
          decision = { ...plain.data, content: normalizeOverEscapedMarkdown(plain.data.content) };
        } else if (planned.intent) {
          const result = decideChatStep(task, wire, planned.skills!, planned.intent.retry, planned.intent.allowResumeRead);
          if (result.next) {
            await host.checkedAny(async s => {
              if (result.load.length) {
                event(s.task, "decision", "Loaded conversation guidance: " + result.load.join(", "),
                  { stage: "skills", skills: result.load });
              }
              if (result.next.kind === "chat_conversation" && result.next.resumeAdvice && result.next.scope) {
                await host.reserve(s, "tool");
                event(s.task, "tool_call", "read_resume · read granted snapshot");
                const toolCall = s.task.events.at(-1)!;
                const selected = result.next.scope.requested.length > 0;
                toolCall.trace = { generation: s.runGeneration, publicTool: {
                  name: "read_resume", args: { scope: selected ? "selected" : "granted" },
                } };
                recordToolResult(s, toolCall.sequence, "ok", selected
                  ? "Read selected résumé sources from the authorized version." : "Read all granted résumé sections.");
              }
              const intent = result.next;
              if (intent.kind === "chat_conversation" && !intent.action && !intent.resumeAdvice && intent.constraints
                && intent.constraints.layout === "literal" && intent.constraints.count > 0
                && (!intent.constraints.topics?.length || intent.constraints.topics.length === intent.constraints.count)
                && isSourceFreeLocalChat(task)) {
                // The literal counted request already has a verified set of
                // constraints. Skip a second plan, not delivery review.
                const plan = readDeliveryPlan({ kind: "plan_delivery", ...intent.constraints })!;
                s.recent.push(deliveryCheckpoint(task.turn, { plan }));
                event(s.task, "decision", "Recorded delivery criteria for this turn: " + plan.criteria.length);
              } else {
                s.recent.push(intent);
                if (intent.kind === "chat_delivery") {
                  event(s.task, "decision", "Recorded delivery criteria for this turn: " + intent.state.plan.criteria.length);
                }
              }
            });
            continue;
          }
          decision = result.reply;
        } else if (planned.reading) {
          const result = finishResumePage(planned.reading, wire);
          let supplement = false;
          await host.checkedAny(async s => {
            if (result.retry && (await host.effectiveAvailable(s)).modelCalls > 0) {
              supplement = true;
              s.recent.push(result.retry);
              event(s.task, "decision", "Retry missing résumé suggestions once against unused evidence.",
                { stage: "retry", reason: "invalid_reply" });
            }
            if (result.checkpoint) s.recent.push(result.checkpoint);
            if (result.preview && s.task.kind === "free_chat" && !s.task.readingPreview) {
              s.task.readingPreview = { turn: task.turn, sourceFingerprint: task.sourceFingerprint, content: result.preview };
            }
            event(s.task, "decision", result.rejected
              ? "Rejected résumé supplement: " + result.rejected + ". Retained verified suggestions."
              : "Validated read-only résumé evidence.", { stage: "validating", reading: result.progress });
          });
          if (result.checkpoint || supplement) continue;
          localPlan!.budget = { ...localPlan!.budget, reading: result.progress };
          decision = { kind: "reply", content: result.content };
        } else if (delivery?.items) {
          const content = verifyDelivery(delivery, wire);
          decision = delivery.proposedReply ?? { kind: "reply", content };
        } else if (delivery) {
          const draft = delivery.plan.action ? readCardDraft(task, delivery.plan, wire)
            : { items: readDeliveryDraft(delivery.plan, wire, delivery.partial) };
          await host.checkedAny(s => {
            const accepted = delivery.partial?.accepted;
            const tokens = providerFields.providerObservation?.outputTokens;
            const priorTokens = delivery.partial?.tokenBound ?? (accepted ? Math.ceil(Buffer.byteLength(JSON.stringify(accepted)) / 2) : 0);
            s.recent.push(deliveryCheckpoint(task.turn, {
              plan: delivery.plan, ...draft, draftBudget: localPlan?.budget,
              draftTokens: tokens ? tokens + priorTokens : undefined,
            }));
          });
          continue;
        } else {
          const checkpoint = chatCheckpoint(state.recent, task.turn);
          const requiredAction = checkpoint?.kind === "chat_conversation" ? checkpoint.action : undefined;
          const plan = readDeliveryPlan(wire, checkpoint);
          if (plan) {
            if (requiredAction) fail("requested_action_missing", 422);
            await host.checkedAny(s => {
              s.recent.push(deliveryCheckpoint(task.turn, { plan }));
              event(s.task, "decision", "Recorded delivery criteria for this turn: " + plan.criteria.length);
            });
            continue;
          }
          const reply = parseFreeChatWire(continueA2ui(wire, task.conversation.messages));
          if (reply.kind === "load_skills") {
            if (!planned.skills?.canLoad) fail("chat_skill_lookup_unavailable", 422);
            await host.checkedAny(s => {
              event(s.task, "decision", "Loaded conversation guidance: " + reply.skills.join(", "),
                { stage: "skills", skills: reply.skills });
            });
            continue;
          }
          const consent = acceptResumeShareInterruption(task, reply, requiredAction);
          if (consent) {
            decision = consent;
          } else {
            if (requiredAction && !reply.actions?.some(card => card.type === requiredAction)) fail("requested_action_missing", 422);
            // A free-form reply cannot attest to a requested number of items.
            // A real interaction card may still interrupt to collect missing input.
            if (checkpoint?.kind === "chat_conversation" && checkpoint.constraints?.count && !reply.actions?.length) {
              const plan = readDeliveryPlan({ kind: "plan_delivery", ...checkpoint.constraints })!;
              await host.checkedAny(s => { s.recent.push(deliveryCheckpoint(task.turn, { plan })); });
              continue;
            }
            const inspected = host.supportsChatPlanning
              ? inspectChatCards(task, reply, checkpoint?.kind === "chat_conversation" ? checkpoint.constraints?.criteria : undefined)
              : undefined;
            if (inspected?.review) {
              await host.checkedAny(s => { s.recent.push(deliveryCheckpoint(task.turn, inspected.review)); });
              continue;
            }
            decision = inspected?.question ?? { ...reply, actions: freeChatActions(task, reply) };
          }
        }
      }
      if (task.kind === "free_chat") {
        verifyReplyDocumentScope(task, decision);
        if (!contract && !requestsVisualArtifact(task) && !planned.reading) {
          const request = task.conversation.messages.at(-1)?.content ?? "";
          // Partial is a Host-issued disposition, never a model claim of completion.
          if (!partialDocument) validateExplicitPresentation(request, decision);
          let content = cleanPresentationProse(request, decision);
          if (decision.blocks?.length) content = stripTrailingPresentationFragment(content, request);
          if (decision.documentOrder) {
            const documentOrder: ReplyDocumentOrder = [];
            for (const part of decision.documentOrder) {
              if (part.kind !== "text") { documentOrder.push(part); continue; }
              const text = decision.blocks?.length ? stripTrailingPresentationFragment(part.text, request) : part.text;
              if (text.trim()) documentOrder.push({...part,text});
            }
            const blocks=decision.blocks??[];
            const plain=documentOrder.map(part=>part.kind==="text"?part.text:part.kind==="value"?resolveReplyDataReference(blocks,part.ref).display:"").filter(Boolean).join("\n\n");
            decision = { ...decision, documentOrder, content: plain || "请查看回复中的组件。" };
          } else decision = { ...decision, content: content || "请查看回复中的组件。" };
        }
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
          item.turn === task.turn && (!planned.reading || ("page" in item && item.page === planned.reading.reading.page)) && (!("runGeneration" in item) || item.runGeneration === state.runGeneration),
      ).length;
      const code = error instanceof SyntaxError ? "invalid_json" : task.kind === "experience_refine" ? "invalid_experience_reply" : safeCode(error);
      const replan = host.supportsChatPlanning && delivery?.items && error instanceof DeliveryGap;
      const needsInput = code === "delivery_input_required";
      const deliveryLimit = replan && !needsInput
        && countChatDeliveryGaps(state.recent, task.turn) + 1 >= MAX_CHAT_DELIVERY_GAPS;
      await host.checkedAny(s => {
        if (replan) {
          s.recent.push({ kind: "chat_replan", turn: task.turn, plan: delivery.plan,
            feedback: error.feedback, needsInput });
        } else if (delivery && error instanceof DeliveryGap) {
          const feedback = [delivery.feedback, error.feedback].filter(Boolean).join("\n").slice(-800);
          const partial = error.partial;
          const tokens = providerFields.providerObservation?.outputTokens;
          if (partial && tokens) {
            const estimated = Math.ceil(Buffer.byteLength(JSON.stringify(partial.accepted)) / 2);
            partial.tokenBound = Math.min(estimated, (delivery.partial?.tokenBound ?? 0) + tokens);
          }
          s.recent.push(deliveryCheckpoint(task.turn, { plan: delivery.plan, feedback, partial }));
        } else if (delivery?.items) {
          const reviewFeedback = "上次证据无效。返回 outcome、omissions 及 " + delivery.plan.criteria.length
            + " 条 checks。每项通过时用 quote 选择正文中不同的短引。省略 itemNos，由系统定位。缺项请如实报告。";
          s.recent.push(deliveryCheckpoint(task.turn, { ...delivery, reviewFeedback }));
        }
        s.recent.push({
          kind: `${task.kind}_rejected`,
          ...(planned.reading ? { page: planned.reading.reading.page } : {}),
          turn: task.turn,
          code,
          ...(error instanceof ReplyDocumentValidationError ? { feedback: error.feedback } : {}),
          ...(task.kind === "free_chat" ? { runGeneration: state.runGeneration } : {}),
          ...(step ? { delivery: step.phase } : {}),
          ...(attribution?.length ? { attribution } : {}),
          ...(workCoverage?.missingCurrentGroups.length ? { workCoverage } : {}),
          ...(task.kind === "experience_refine" && error instanceof Error ? { validation: error.message } : {}),
        });
        event(s.task, "decision", `Rejected conversational output: ${code}; complete output retained.`,
          task.kind === "free_chat" && !contract && rejected < 2 && !deliveryLimit ? { stage: "retry", reason: "invalid_reply",
            assessment: replan ? "replan" : delivery?.items ? "invalid_evidence" : undefined } : undefined);
      });
      if (contract === "employer_discovery_v1") fail("invalid_employer_discovery", 422);
      if (contract === "job_search_comparison_v1") fail("invalid_job_search_comparison", 422);
      if (contract === "resume_replacement_v1") fail("invalid_resume_replacement", 422);
      if (deliveryLimit) fail("chat_delivery_retry_exhausted", 422);
      if (rejected >= 2) fail("decision_repair_exhausted", 422);
      continue;
    }
    await publishConversationReply(id, host, decision, {
      observation: providerFields.providerObservation,
      finishReason,
      contextBudget: delivery?.draftBudget ?? localPlan?.budget,
      verifiedCriteria: delivery?.items ? delivery.plan.criteria.length : undefined,
      partialDocument,
      refinementReply,
    });
    return;
  }
}
