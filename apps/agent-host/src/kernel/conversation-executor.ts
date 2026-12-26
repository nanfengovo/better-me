import {normalizeControlWire} from "./response-controls.js";
import {probeHtmlInteraction} from "./html-interaction-proof.js";
import {linkedVisualRequest} from "./linked-visual-request.js";
import {probeCatalogInteraction,independentlyValidCatalogSiblings,type CatalogInteractionProof} from "./catalog-interaction-proof.js";
import {parseSourceFreeMarkdownReply,failedMarkdownFenceDelivery,stripLeadingMarkdownReasoning} from "./markdown-reply-wire.js";
import { authorProtocolVersion, lowerProgramBodyReply } from "./cloud-ui-author-profile.js";
import { ProgramRegionCandidateAttempt } from "./program-region-attempt.js";
import { candidateUiRoute, type ShadowCandidateRoute, type ShadowAuthorReceipt } from "./ui-capability-shadow.js";
import { ConversationValidationTiming, decisionSequence } from "./conversation-validation-timing.js";
import { sealTextReviewReplyBlocks, parseTextReviewWire } from "./text-review.js";
import { hasRevision } from "./adaptive-continuation.js";
import { parseAdaptiveReply } from "./adaptive-wire.js";
import { parseTextOnlyReply } from "./text-only-reply.js";
import { canAuthorProgramUi, ProgramReplyCandidateAttempt, sealProgramReplyBlocks } from "./program-reply.js";
import { checkOrderedWire, preparePartialReplyDocument, partialPresentationStatus, stripTrailingPresentationFragment } from "./ordered-reply.js";
import { resolveReplyDataReference, scanInteractiveUiMarkdown, type ReplyDocumentOrder } from "@better-me/agent-contracts";
import { bindSimulationSourceSeries } from "./simulation-source.js";
import { ReplyDocumentValidationError, replyWireSchemaFeedback, hasExplicitPresentationRequest, normalizeReplyDocumentDraft, validateReplyDocumentCandidate, validateExplicitPresentation, explicitPresentationKind, cleanPresentationProse } from "./reply-document-acceptance.js";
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
import { nativeDispatchIdentity } from "../native-tools/dispatch-observation.js";
import { planLocalWindow, type ChatResources } from "../tasks/local-resource-policy.js";
import { finishResumePage } from "./resume-reading.js";
import { traceModelInput, traceModelReturn } from "./agent-execution-trace.js";
import { experienceRefineReply } from "./experience-refine.js";
import { continueA2ui } from "./a2ui-session.js";
import { freeChatActions, freeChatImages, isSourceFreeLocalChat, normalizeOverEscapedMarkdown, parseFreeChatWire, repairFreeChatJsonEnvelope, requestsVisualArtifact, verifyReplyDocumentScope } from "./free-chat.js";
import { chatCheckpoint, countChatDeliveryGaps, deliveryCheckpoint, DeliveryGap, MAX_CHAT_DELIVERY_GAPS, readDeliveryDraft, readDeliveryPlan, verifyDelivery } from "./chat-delivery.js";
import { acceptResumeShareInterruption, assertIndependentPresentationAction, decideChatStep, inspectChatCards, isIndependentPresentation, missingVisualSource, readCardDraft } from "./chat-decision.js";
import { event, fail, recordToolResult, type AnyChange, type AnyStore } from "./kernel-helpers.js";
import { isBoundSourceFreeNativeReply } from "./source-free-native-capability.js";
import { modelFinishReason, modelOutputIncomplete, modelOutputText, nativePlainReplyFallback, PlainChatReplySchema, type CareerTaskModelOutput, type CareerTaskReasoner } from "./model-protocol.js";
import { prepareConversationAttempt } from "./conversation-preparation.js";
import { recheckRefinementProject, type RefinementProjectLookupDeps } from "./conversation-project.js";
import { publishConversationReply } from "./conversation-reply.js";
import { runChatInvestigation } from "./chat-investigation.js";
import { planReplyBlockRepair, applySameRunReplyBlockRepair } from "./reply-block-repair.js";
import { isExplicitSourceFreeReply,isSourceFreeReplyCandidate } from "./presentation-coverage.js";
import { buildNativeFreeChatMessages } from "./native-chat-messages.js";

export { resolveRefinementProject, type RefinementProjectLookupDeps } from "./conversation-project.js";

export interface ConversationExecutionHost extends RefinementProjectLookupDeps {
  observeUiShadow?: (store:AnyStore,receipt:ShadowAuthorReceipt)=>void;
  signal: AbortSignal;
  broker: EvidenceBroker;
  inspectAny?: (fn: AnyChange) => Promise<AnyStore>;
  checkedAny: (fn: AnyChange) => Promise<AnyStore>;
  reserve: (s: AnyStore, kind: "model" | "tool") => Promise<void>;
  effectiveAvailable: (s: AnyStore) => Promise<{ modelCalls: number; toolCalls?: number; activeMs?: number }>;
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
  sourceFreeNativeReply?: import("./kernel-helpers.js").SourceFreeNativeReplyCapability;
  investigationTrial?: import("./investigation-method.js").InvestigationTrial;
}

// This is an automatic retry admission ceiling, not a first-call timeout.
const INTERACTIVE_RETRY_WINDOW_MS=120_000;
type RetryShortfall="interactive_retry_time_budget"|"interactive_retry_model_budget"|"interactive_retry_scope_or_contract"|"interactive_retry_attempt_limit";
function interactiveRetryShortfall(available:{modelCalls:number;activeMs?:number},elapsedMs:number,lastModelMs:number):RetryShortfall|undefined {
  const estimate=Math.max(1_000,lastModelMs);
  if(elapsedMs+estimate>INTERACTIVE_RETRY_WINDOW_MS||available.activeMs!==undefined&&available.activeMs<estimate)
    return "interactive_retry_time_budget";
  if(available.modelCalls<1)return "interactive_retry_model_budget";
  return undefined;
}

export async function executeConversationTask(id: string, host: ConversationExecutionHost): Promise<void> {
  const turnStarted=performance.now();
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
  let authorAttempts=0;
  let turnModelCalls=0;
  for (;;) {
    const postSendChecks = linked ? await recheckRefinementProject(host, true) : 0;
    const { state, task, planned, localPlan, prompt, boundSource, contract, phase, step, delivery, analysisContract } =
      await prepareConversationAttempt(host, postSendChecks, windowTokens, policy, count, measuredRunnerWindow, resources?.runner.state === "idle");
    turnModelCalls++;
    const assertTurnCallBudget = (next?: "delivery") => {
      // A conversational response can commit a delivery plan or review.
      // Count all calls already made against that same five-call ceiling.
      const maxTurnCalls = planned.intent || planned.delivery || next === "delivery" ? 5 : 3;
      if (task.kind === "free_chat" && !planned.reading && !task.responseContract && turnModelCalls >= maxTurnCalls) {
        fail("decision_repair_exhausted", 422);
      }
    };
    const started = performance.now();
    // Decide from the current turn after context updates, not the snapshot used
    // earlier to bind the runtime. Evidence-bearing replies are never previewed.
    // A source restriction narrows model input but must never widen preview permissions.
    const allowProvisionalReply = !planned.textReview && task.kind === "free_chat" && phase === "free_chat"
      && state.task.kind === "free_chat" && isSourceFreeReplyCandidate(state.task)
      && !planned.intent && !planned.delivery && !planned.reading && !step
      && !freeChatImages(task).length;
    const nativeMessages = planned.cloudPresentationMessages ?? (
      task.kind === "free_chat" &&
      !task.responseContract &&
      phase === "free_chat" &&
      !planned.intent &&
      !planned.delivery &&
      !planned.reading && !planned.textReview && !planned.adaptive
        ? buildNativeFreeChatMessages({
            task,
            recent: state.recent,
            skills: planned.skills,
            windowTokens,
            count,
            images: freeChatImages(task),
            presentation: localPlan?.plainReply ? explicitPresentationKind(task.conversation.messages.at(-1)?.content ?? "") : undefined,
          })
        : undefined);
    const singlePass=Boolean(planned.adaptive) || planned.cloudPresentation && planned.cloudUiMode==="text" && !planned.cloudUiAuthorProfile;
    const authorScope=!singlePass&&allowProvisionalReply&&!task.responseContract&&!planned.intent&&!planned.delivery&&!planned.reading&&!step;
    let firstAuthor=authorScope?++authorAttempts===1:false;
    let authorCall=task.usage.modelCalls;
    let shadowRoute:ShadowCandidateRoute="unknown";
    const interactiveAuthor=authorScope&&task.kind==="free_chat"&&
      (Boolean(planned.cloudUiAuthorProfile)||isIndependentPresentation(task)||state.task.kind==="free_chat"&&isExplicitSourceFreeReply(state.task)&&hasExplicitPresentationRequest(task.conversation.messages.at(-1)?.content??""));
    const shadowRelevant=()=>authorScope&&(shadowRoute!=="unknown"||Boolean(planned.cloudUiAuthorProfile)||isIndependentPresentation(task));
    const observe=(store:AnyStore,observation:ReturnType<typeof providerJournalFields>["providerObservation"],code?:string,terminal?:ShadowAuthorReceipt["terminal"])=>{
      if(!shadowRelevant())return;
      try{host.observeUiShadow?.(store,{call:authorCall,first:firstAuthor,route:shadowRoute,observation,code,terminal,attemptCount:authorAttempts,...(planned.cloudUiAuthorProfile?{authorProtocolVersion:authorProtocolVersion(planned.cloudUiAuthorProfile)}:{})});}catch{/* fail open */}
    };
    const programAuthority = planned.cloudPresentation && state.task.kind === "free_chat" ? state.task : task;
    const programPreviewEligible=!singlePass && allowProvisionalReply && !task.responseContract && !planned.intent && !planned.delivery
      && !planned.reading && !step && !freeChatImages(task).length && canAuthorProgramUi(programAuthority);
    const regionMode=planned.cloudUiAuthorProfile==="program-region-experiment";
    const regions=regionMode&&programPreviewEligible?new ProgramRegionCandidateAttempt(programAuthority,host.signal):undefined;
    const candidate = !regionMode&&programPreviewEligible
      ? new ProgramReplyCandidateAttempt(programAuthority,host.signal,undefined,undefined,(planned.cloudUiAuthorProfile==="program-tree-experiment"||planned.cloudUiAuthorProfile==="program-jsx-experiment")) : undefined;
    try {
    const response: CareerTaskModelOutput = await host.reasoner(prompt, host.signal, phase, freeChatImages(task),
      boundSource, analysisContract, undefined, undefined, undefined, allowProvisionalReply, nativeMessages, regions?.observe??candidate?.observe);
    candidate?.markReasonerReturned();regions?.markReasonerReturned();
    const elapsedMs = Math.ceil(performance.now() - started);
    const output = modelOutputText(response);
    let finishReason = modelFinishReason(response);
    let providerFields = providerJournalFields(response, task.usage.modelCalls);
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
    let timing = new ConversationValidationTiming(state.runGeneration, task.usage.modelCalls);
    let repairDisposition=false;
    let patchDispatching=false;
    let repairPartial: ReturnType<typeof planReplyBlockRepair>;
    let decision: z.infer<typeof FreeChatReplyDecisionSchema>;
    let scopedPartial: z.infer<typeof FreeChatReplyDecisionSchema>|undefined;
    let rawMarkdownAttempted=false,rawMarkdownAccepted=false;
    let catalogFenceCandidate:string|undefined;
    let missingControlProse:string|undefined;
    let normalizedForm:string|undefined;
    let catalogProofCandidate:CatalogInteractionProof|undefined;
    let patchFailureCode:string|undefined;
    let missingInteraction=false;
    let adaptive: import("@better-me/agent-contracts").AdaptiveBlock[] | undefined;
    let partialDocument: number[] | undefined;
    let regionPartialNotice:string|undefined;
    let refinementReply: WritingReply | undefined;
    let attribution: ReturnType<typeof reviewResumeCandidateAttribution> | undefined;
    let workCoverage: ReturnType<typeof reviewResumeCandidateWorkCoverage> | undefined;
    try {
      if (task.kind === "experience_refine") {
        refinementReply = timing.sync("business_contract", () => experienceRefineReply(task, planned.refinement ? planned.refinement.decode(output) : output));
        decision = { kind: "reply", content: JSON.stringify(refinementReply) };
      } else if (task.responseContract === "employer_discovery_v1") {
        timing.sync("business_contract", () => { if (!EmployerDiscoveryStepSchema.safeParse(JSON.parse(output)).success) fail("invalid_employer_discovery", 422); });
        decision = { kind: "reply", content: output };
      } else if (task.responseContract === "job_search_comparison_v1") {
        timing.sync("business_contract", () => { if (!JobSearchComparisonProgramSchema.safeParse(JSON.parse(output)).success) fail("invalid_job_search_comparison", 422); });
        decision = { kind: "reply", content: output };
      } else if (task.responseContract === "resume_replacement_v1") {
        timing.sync("business_contract", () => { if (!ResumeReplacementSelectionSchema.safeParse(JSON.parse(output)).success) fail("invalid_resume_replacement", 422); });
        decision = { kind: "reply", content: output };
      } else if (task.responseContract) {
        const schema = task.responseContract === "resume_candidate_v1" ? ResumeCandidateSchema : resumeCandidateBoundSchema(boundSource);
        const candidate = timing.sync("wire_parse", () => JSON.parse(output));
        timing.sync("business_contract", () => { if (!schema.safeParse(candidate).success) fail("invalid_resume_candidate", 422); });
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
          const surface = planned.adaptive ? await parseAdaptiveReply(output,
            planned.adaptive.request, !allowProvisionalReply, host.signal, planned.adaptive.attributed, planned.adaptive.flags.adaptivePlot) : undefined;
          if(surface){
            adaptive=surface.adaptive;
            missingInteraction=surface.missingInteraction || !!planned.adaptive && !hasRevision(planned.adaptive, surface.adaptive);
            if(surface.rejected.length)partialDocument=surface.rejected;
          }
          wire = timing.sync("wire_parse", () => {
            if(planned.textReview)return parseTextReviewWire(output,task);
            if(singlePass){
              const accepted=surface?.wire ?? parseTextOnlyReply(output);
              rawMarkdownAccepted=true;
              return accepted;
            }
            const responseControl=planned.responseControl&&task.kind==="free_chat"?
              {kind:planned.responseControl,request:task.conversation.messages.at(-1)?.content??""}:undefined;
            const markdownWire=planned.cloudPresentation&&!planned.cloudUiAuthorProfile&&(planned.cloudUiMode==="auto"||planned.cloudUiMode==="interactive");
            try{
              if(markdownWire){
                if(responseControl){
                  const clean=stripLeadingMarkdownReasoning(output);
                  // Only the current relay's in-process identity can authorize a missing closing fence.
                  const identity=nativeDispatchIdentity(providerFields.providerObservation?.nativeDispatch);
                  const verifiedLocal=identity&&"verifiedLocal" in identity&&identity.verifiedLocal&&
                    task.runtimeBinding.model===identity.reportedModel&&
                    task.runtimeBinding.id===`native-local:${identity.executorId}:${identity.reportedModel}`.slice(0,300);
                  const normalized=normalizeControlWire(clean,responseControl.kind,verifiedLocal?finishReason:undefined);
                  if(normalized!==clean){
                    normalizedForm=normalized;
                    rawMarkdownAttempted=true;
                    const accepted=parseSourceFreeMarkdownReply(normalized,responseControl);
                    rawMarkdownAccepted=true;
                    return accepted;
                  }
                }
                const fencedJson=/^\s*```json\s*\r?\n([\s\S]+?)\r?\n```\s*$/iu.exec(output);
                const jsonCandidate=fencedJson?.[1]??output;
                if(fencedJson||/^\s*(?:<think>[\s\S]*?<\/think>\s*|[\s\S]*?<channel\|>\s*)?\{/iu.test(output)){
                  return JSON.parse(repairFreeChatJsonEnvelope(jsonCandidate));
                }
                rawMarkdownAttempted=true;
                const accepted=parseSourceFreeMarkdownReply(output,responseControl);
                rawMarkdownAccepted=true;
                return accepted;
              }
              return JSON.parse(repairFreeChatJsonEnvelope(output));
            }
            catch(error){
              const cap=host.sourceFreeNativeReply;
              // Only a Host-admitted native, original source-free reply can
              // recover formatting-only failure. Never recover requested UI,
              // private history, explicit actions, or an unbound adapter.
              const original=state.task;
              const isCloudSourceFree=original.kind==="free_chat"&&original.runtimeBinding.location==="cloud"&&isSourceFreeReplyCandidate(original);
              const isNativeSourceFree=original.kind==="free_chat"&&isBoundSourceFreeNativeReply(cap,original.runtimeBinding)&&
                (original.runtimeBinding.id.startsWith("native-local:")||original.conversation.messages.at(-1)?.uiMode?isSourceFreeReplyCandidate(original):isExplicitSourceFreeReply(original));
              if(!(error instanceof SyntaxError)||!planned.cloudPresentation||planned.cloudUiAuthorProfile||
                original.kind!=="free_chat"||(!isCloudSourceFree&&!isNativeSourceFree))throw error;
              if(markdownWire){rawMarkdownAttempted=true;const accepted=parseSourceFreeMarkdownReply(output,responseControl);rawMarkdownAccepted=true;return accepted;}
              if(hasExplicitPresentationRequest(original.conversation.messages.at(-1)?.content??"")||
                isIndependentPresentation(original))throw error;
              const prose=nativePlainReplyFallback(output);
              if(!prose)throw error;
              return prose;
            }
          });
          shadowRoute=candidateUiRoute(wire);
          if(!planned.textReview&&task.kind==="free_chat"&&explicitPresentationKind(task.conversation.messages.at(-1)?.content??"")==="simulation")wire=timing.sync("source_binding", () => bindSimulationSourceSeries(wire,task.conversation.messages.at(-1)?.content??""));
        } catch (error) {
          // Only a supplemental page already has verified findings to deliver.
          if (!planned.reading?.supplement || !(error instanceof SyntaxError)) throw error;
        }
        if(planned.cloudUiAuthorProfile==="program-body-experiment"||planned.cloudUiAuthorProfile==="program-tree-experiment"||planned.cloudUiAuthorProfile==="program-jsx-experiment")wire=lowerProgramBodyReply(wire,planned.cloudUiAuthorProfile==="program-jsx-experiment"?"jsx-v1":planned.cloudUiAuthorProfile==="program-tree-experiment"?"tree-v1":"body-v1");
        wire = timing.sync("text_patch_anchor", () => sealTextReviewReplyBlocks(wire,task));
        const hasProgram = wire && typeof wire === "object" && "blocks" in wire && Array.isArray(wire.blocks)
          && wire.blocks.some(block => block && typeof block === "object" && block.kind === "program");
        // The new cloud route is admitted against the original owner-bound
        // metadata. Use that same authority for program sealing, not the
        // wire-scoped task (which can omit a shared résumé for this turn).
        // Legacy and local routes retain their existing scope semantics.
        if(regionMode){
          if(!regions)throw new ReplyDocumentValidationError("program_ui_not_available","Region author requires the existing source-free local program authority.");
          const explicitSurface=hasExplicitPresentationRequest(task.conversation.messages.at(-1)?.content??"");
          const sealed=await timing.probe("program_probe",()=>regions.seal(wire,programAuthority,{preserveOptionalProse:!explicitSurface}));
          wire=sealed.wire;
          if(sealed.acceptedCount||sealed.failureCode)shadowRoute="program";
          if(sealed.partial){
            partialDocument=[sealed.acceptedCount];
            const request=task.conversation.messages.at(-1)?.content??"";
            if(explicitSurface)regionPartialNotice=/\p{Script=Han}/u.test(request)
              ?"本轮保留已验证的前 "+sealed.acceptedCount+" 个区域；后续区域未通过校验，未完整交付。"
              :"The first "+sealed.acceptedCount+" verified regions are retained; subsequent regions did not pass validation and the surface is incomplete.";
          }
          if(sealed.failureCode)await host.checkedAny(s=>{
            s.recent.push({kind:"free_chat_rejected",turn:task.turn,runGeneration:state.runGeneration,repairStage:"region_prefix",
              code:sealed.failureCode,acceptedCount:sealed.acceptedCount,...(sealed.failureFeedback?{feedback:sealed.failureFeedback}:{})});
            event(s.task,"decision","Region author stopped: "+sealed.failureCode+(sealed.failureFeedback?": "+sealed.failureFeedback:"")+"; independently validated prefix regions: "+sealed.acceptedCount+".",{stage:"validating"});
          });
          await regions.dispose();timing.noteProgramCandidate(regions.timing());
        }else{
          wire = hasProgram ? await timing.probe("program_probe", () => sealProgramReplyBlocks(wire, programAuthority, host.signal, candidate,(planned.cloudUiAuthorProfile==="program-tree-experiment"||planned.cloudUiAuthorProfile==="program-jsx-experiment")))
            : await sealProgramReplyBlocks(wire, programAuthority, host.signal, candidate,(planned.cloudUiAuthorProfile==="program-tree-experiment"||planned.cloudUiAuthorProfile==="program-jsx-experiment"));
          if(candidate){await candidate.dispose();timing.noteProgramCandidate(candidate.timing());}
        }
        // The program experiment measures first-pass generation only;
        // do not spend another request repairing an experimental candidate.
        // The first thin slice admits only the original direct cloud API run,
        // one fresh source-free request, and a fully parsed declarative candidate.
        // Never inherit a permission from the wire-scoped presentation copy.
        if(firstAuthor && !planned.cloudUiAuthorProfile && interactiveAuthor && planned.cloudPresentation && !planned.textReview && state.task.kind==="free_chat" &&
          state.task.runtimeBinding.location==="cloud" && state.task.runtimeBinding.id.startsWith("model:") &&
          state.task.conversation.messages.length===1 && isExplicitSourceFreeReply(state.task) &&
          task.usage.modelCalls===1 && task.usage.toolCalls===0 && !requestsVisualArtifact(task)){
          const originalTask=state.task;
          const originalRequest=originalTask.conversation.messages[0]!.content;
          const scope={ownerId:state.task.ownerId,taskId:task.id,turn:task.turn,generation:state.runGeneration,sourceFingerprint:state.task.sourceFingerprint};
          const repair=planReplyBlockRepair(wire,scope);
          if(repair){
            repairPartial=repair;repairDisposition=true;
            // Original request and sanitized projection only; no previous raw
            // candidate, accepted block values, internal scope or provider data.
            const repairPrompt=JSON.stringify({originalRequest,repair:repair.request});
            let admitted=false;
            const firstCode=repair.request.rejected[0]!.code;
            // Check the complete binding under the current Host writer lease
            // both before dispatch and after the exact synchronous return.
            const assertRepairAuthority=(s:AnyStore,call:number)=>{
              if(s.task.kind!=="free_chat"||s.task.id!==scope.taskId||s.task.ownerId!==scope.ownerId||s.task.turn!==scope.turn||
                s.runGeneration!==scope.generation||s.task.sourceFingerprint!==scope.sourceFingerprint||s.runtimeHash!==state.runtimeHash||
                s.task.runtimeBinding.id!==state.task.runtimeBinding.id||s.task.usage.modelCalls!==call||s.task.usage.toolCalls!==0||
                s.task.conversation.messages.length!==1||s.task.conversation.messages[0]?.id!==originalTask.conversation.messages[0]?.id||
                s.task.conversation.messages[0]?.content!==originalRequest||!isExplicitSourceFreeReply(s.task)||host.signal.aborted)fail("stale_task_turn",409);
            };
            const charged=await host.checkedAny(async s=>{
              assertRepairAuthority(s,authorCall);
              const available=await host.effectiveAvailable(s);
              const shortfall=interactiveRetryShortfall(available,Math.ceil(performance.now()-turnStarted),elapsedMs);
              // Preserve actual bounded rejection evidence even when a second
              // call cannot be admitted; these are Host-validated slot paths.
              const before=decisionSequence(s);
              s.recent.push({kind:"free_chat_rejected",turn:task.turn,runGeneration:state.runGeneration,repairStage:"initial",
                code:firstCode,slots:repair.request.rejected,feedback:repair.request.rejected.map(slot=>"slot "+slot.index+": "+slot.feedback).join("; ").slice(0,800),
                ...(shortfall?{retryStop:shortfall}:{})});
              event(s.task,"decision",shortfall
                ? "Declarative component rejected; automatic repair stopped: "+shortfall+"."
                : "Declarative component rejected; repair only verified failed slots.",
                shortfall?{stage:"validating"}:{stage:"retry",reason:"invalid_reply"});
              // Capture the actual original validator rejection, not an invented
              // rejected receipt. All accepted slots remain immutable in repair.
              try{timing.sync("document_candidate",()=>validateReplyDocumentCandidate(normalizeReplyDocumentDraft(wire)));}catch(error){if(!(error instanceof ReplyDocumentValidationError))throw error;}
              timing.record(s,before,"rejected");
              if(shortfall)return;
              await host.reserve(s,"model");
              event(s.task,"model",`Declarative slot repair ${s.task.usage.modelCalls}/${s.task.budget.maxModelCalls}; same root/runtime/ledger.`,{stage:"generating"});
              traceModelInput(s,repairPrompt);admitted=true;
            });
            observe(charged,providerFields.providerObservation,firstCode);
            if(admitted){
              firstAuthor=false;authorAttempts++;authorCall=charged.task.usage.modelCalls;
              timing=new ConversationValidationTiming(state.runGeneration,authorCall);
              const repairStart=performance.now();
              patchDispatching=true;
              const repaired=await host.reasoner(repairPrompt,host.signal,"free_chat",undefined,undefined,{mode:"reply_block_repair"},undefined,undefined,undefined,false);
              patchDispatching=false;
              const patchText=modelOutputText(repaired);
              finishReason=modelFinishReason(repaired);providerFields=providerJournalFields(repaired,authorCall);
              await host.checkedAny(async s=>{
                assertRepairAuthority(s,authorCall);
                traceModelReturn(s,Math.ceil(performance.now()-repairStart),repaired,repairPrompt);
                if(patchText.length>126000){await host.preserveOverflow(s,patchText,s.runGeneration,providerFields);return;}
                s.recent.push({kind:"free_chat_output",turn:task.turn,delivery:"reply_block_repair",output:patchText,finishReason,...providerFields});
              });
              let rejectedPatch:{code:string;validationCode?:string;feedback?:string;index?:number}|undefined;
              if(!modelOutputIncomplete(repaired)&&patchText.length<=126000){
                try{
                  const patch=timing.sync("wire_parse",()=>JSON.parse(patchText));
                  const result=timing.sync("document_candidate",()=>applySameRunReplyBlockRepair(repair.receipt,scope,patch));
                  if(result.ok){
                    const parsed=PlainChatReplySchema.safeParse(result.wire);
                    if(!parsed.success)throw new ReplyDocumentValidationError("invalid_plain_chat_reply",replyWireSchemaFeedback(parsed.error.issues));
                    timing.sync("authority_scope",()=>verifyReplyDocumentScope(task,parsed.data));
                    timing.sync("presentation_semantics",()=>validateExplicitPresentation(originalRequest,parsed.data));
                    wire=result.wire;repairDisposition=false;
                  }else{
                    rejectedPatch={code:result.reason,...(result.diagnostic?{validationCode:result.diagnostic.code,feedback:result.diagnostic.feedback,index:result.diagnostic.index}:{})};
                  }
                }catch(error){
                  if(error instanceof ReplyDocumentValidationError)rejectedPatch={code:error.code,feedback:error.feedback.slice(0,800)};
                  else if(error instanceof SyntaxError)rejectedPatch={code:"invalid_json"};
                  else throw error;
                }
              }else rejectedPatch={code:patchText.length>126000?"decision_output_budget":"model_output_incomplete"};
              if(rejectedPatch){
                patchFailureCode=rejectedPatch.code;
                const rejectedStore=await host.checkedAny(s=>{
                  const before=decisionSequence(s);
                  s.recent.push({kind:"free_chat_rejected",turn:task.turn,runGeneration:state.runGeneration,repairStage:"patch",...rejectedPatch});
                  event(s.task,"decision","Declarative slot repair rejected: "+rejectedPatch.code+". No further automatic repair.",{stage:"validating"});
                  timing.record(s,before,"rejected");
                });
                observe(rejectedStore,providerFields.providerObservation,patchFailureCode);
              }
            }
            if(repairDisposition){
              wire=repair.receipt.partial;partialDocument=repair.request.rejected.map(slot=>slot.index);
            }
          }
        }
        if (!adaptive && allowProvisionalReply && task.kind === "free_chat" && !task.responseContract && !planned.intent && !planned.delivery && !planned.reading && !step && !requestsVisualArtifact(task) && !task.conversation.messages.at(-1)?.requestedAction) {
          const retries=state.recent.filter(row=>row && typeof row==="object" && "kind" in row && row.kind==="free_chat_rejected" && "turn" in row && row.turn===task.turn && (!("runGeneration" in row)||row.runGeneration===state.runGeneration)).length;
          // Optional presentation must not force another model call just to
          // recover display blocks. Keep meaningful prose with an explicit
          // Host partial receipt; a requested surface still needs its checks.
          const presentationRequired=hasExplicitPresentationRequest(task.conversation.messages.at(-1)?.content??"");
          const partial = timing.sync("partial_document", () => preparePartialReplyDocument(wire,{allowTextOnly: !presentationRequired||retries>=2&&!isIndependentPresentation(task)}));
          if (partial) {wire=partial.wire;partialDocument=partial.rejected;}
        }
        if (planned.adaptive || planned.textReview || planned.cloudPresentation || localPlan?.plainReply) {
          wire = timing.sync("draft_normalize", () => normalizeReplyDocumentDraft(wire));
          timing.sync("document_candidate", () => validateReplyDocumentCandidate(wire));
          timing.sync("document_order", () => checkOrderedWire(wire));
          const plain = timing.sync("reply_schema", () => {
            const result = PlainChatReplySchema.safeParse(wire);
            if (!result.success) fail("invalid_plain_chat_reply", 422);
            return result;
          });
          decision = { ...plain.data, content: rawMarkdownAccepted?plain.data.content:normalizeOverEscapedMarkdown(plain.data.content) };
        } else if (planned.intent) {
          const result = timing.sync("intent_decision", () => decideChatStep(task, wire, planned.skills!, planned.intent!.retry, planned.intent!.allowResumeRead));
          if (result.next) {
            await host.checkedAny(async s => {
              const before = decisionSequence(s);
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
              timing.record(s, before, "accepted");
            });
            assertTurnCallBudget();
            continue;
          }
          decision = result.reply;
        } else if (planned.reading) {
          const result = timing.sync("resume_read_validation", () => finishResumePage(planned.reading!, wire));
          let supplement = false;
          await host.checkedAny(async s => {
            const before = decisionSequence(s);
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
            if (result.checkpoint || supplement) timing.record(s, before, result.rejected ? "partial" : "accepted");
          });
          if (result.checkpoint || supplement) continue;
          localPlan!.budget = { ...localPlan!.budget, reading: result.progress };
          decision = { kind: "reply", content: result.content };
        } else if (delivery?.items) {
          const content = timing.sync("delivery_verify", () => verifyDelivery(delivery, wire));
          decision = delivery.proposedReply ?? { kind: "reply", content };
        } else if (delivery) {
          const draft = timing.sync("delivery_draft", () => delivery.plan.action ? readCardDraft(task, delivery.plan, wire)
            : { items: readDeliveryDraft(delivery.plan, wire, delivery.partial) });
          await host.checkedAny(s => {
            const before = decisionSequence(s);
            const accepted = delivery.partial?.accepted;
            const tokens = providerFields.providerObservation?.outputTokens;
            const priorTokens = delivery.partial?.tokenBound ?? (accepted ? Math.ceil(Buffer.byteLength(JSON.stringify(accepted)) / 2) : 0);
            s.recent.push(deliveryCheckpoint(task.turn, {
              plan: delivery.plan, ...draft, draftBudget: localPlan?.budget,
              draftTokens: tokens ? tokens + priorTokens : undefined,
            }));
            timing.record(s, before, "accepted");
          });
          assertTurnCallBudget();
          continue;
        } else {
          const checkpoint = chatCheckpoint(state.recent, task.turn);
          const requiredAction = checkpoint?.kind === "chat_conversation" ? checkpoint.action : undefined;
          const plan = timing.sync("delivery_plan", () => readDeliveryPlan(wire, checkpoint));
          if (plan) {
            assertIndependentPresentationAction(task,plan.action);
            if (requiredAction) fail("requested_action_missing", 422);
            await host.checkedAny(s => {
              const before = decisionSequence(s);
              s.recent.push(deliveryCheckpoint(task.turn, { plan }));
              event(s.task, "decision", "Recorded delivery criteria for this turn: " + plan.criteria.length);
              timing.record(s, before, "accepted");
            });
            assertTurnCallBudget("delivery");
            continue;
          }
          const reply = timing.sync("free_chat_wire", () => parseFreeChatWire(continueA2ui(wire, task.conversation.messages)));
          if (reply.kind === "load_skills") {
            if(isIndependentPresentation(task)&&reply.skills.some(id=>!task.conversation.messages.at(-1)?.content.toLowerCase().includes(id)))
              throw new ReplyDocumentValidationError("presentation_requires_reply_document","The specified local presentation has complete supplied data. Return a typed block; do not load an unrelated skill interview.");
            if (!planned.skills?.canLoad) fail("chat_skill_lookup_unavailable", 422);
            await host.checkedAny(s => {
              const before = decisionSequence(s);
              event(s.task, "decision", "Loaded conversation guidance: " + reply.skills.join(", "),
                { stage: "skills", skills: reply.skills });
              timing.record(s, before, "accepted");
            });
            assertTurnCallBudget();
            continue;
          }
          const consent = timing.sync("resume_scope", () => acceptResumeShareInterruption(task, reply, requiredAction));
          if (consent) {
            decision = consent;
          } else {
            if (requiredAction && !reply.actions?.some(card => card.type === requiredAction)) fail("requested_action_missing", 422);
            // A free-form reply cannot attest to a requested number of items.
            // A real interaction card may still interrupt to collect missing input.
            if (checkpoint?.kind === "chat_conversation" && checkpoint.constraints?.count && !reply.actions?.length) {
              const plan = readDeliveryPlan({ kind: "plan_delivery", ...checkpoint.constraints })!;
              await host.checkedAny(s => { const before = decisionSequence(s); s.recent.push(deliveryCheckpoint(task.turn, { plan })); timing.record(s, before, "accepted"); });
              assertTurnCallBudget("delivery");
              continue;
            }
            const inspected = host.supportsChatPlanning
              ? timing.sync("chat_cards", () => inspectChatCards(task, reply, checkpoint?.kind === "chat_conversation" ? checkpoint.constraints?.criteria : undefined))
              : undefined;
            if (inspected?.review) {
              await host.checkedAny(s => { const before = decisionSequence(s); s.recent.push(deliveryCheckpoint(task.turn, inspected.review)); timing.record(s, before, "accepted"); });
              assertTurnCallBudget("delivery");
              continue;
            }
            decision = inspected?.question ?? { ...reply, actions: freeChatActions(task, reply) };
          }
        }
      }
      if (task.kind === "free_chat") {
        timing.sync("authority_scope", () => verifyReplyDocumentScope(task, decision));
        if(partialDocument?.length&&decision.blocks?.length&&!decision.actions?.length)scopedPartial=decision;
        if (!planned.adaptive && !planned.textReview && !contract && !requestsVisualArtifact(task) && !planned.reading) {
          const request = task.conversation.messages.at(-1)?.content ?? "";
          const latestUiMode = planned.cloudUiMode ?? task.conversation.messages.at(-1)?.uiMode;
          // Partial is a Host-issued disposition, never a model claim of completion.
          const explicitForm=task.conversation.messages.at(-1)?.requestedAction==="a2ui" && decision.actions?.some(card=>card.type==="a2ui");
          if (latestUiMode !== "text" && !explicitForm && !repairDisposition && (!partialDocument || isIndependentPresentation(task))) {
            const segments=scanInteractiveUiMarkdown(decision.content);
            const catalogAuthored=segments.some(s=>s.kind==="interactive-ui");
            const htmlAuthored=segments.some(s=>s.kind==="interactive-html");
            if(planned.cloudPresentation&&!planned.cloudUiAuthorProfile&&(catalogAuthored||htmlAuthored))catalogFenceCandidate=decision.content;
            if((planned.responseControl||linkedVisualRequest(request))&&!catalogAuthored&&!htmlAuthored&&!decision.actions?.length&&decision.content.trim()){
              // The user requested a control, but the model may have provided
              // only a useful question or passage. No automatic second charge.
              missingControlProse=parseSourceFreeMarkdownReply(decision.content).content;
            }
            const catalogProof=catalogAuthored?await timing.probe("presentation_semantics",()=>probeCatalogInteraction(decision.content,request,host.signal)):undefined;
            catalogProofCandidate=catalogProof;
            const htmlProof=htmlAuthored&&!catalogAuthored&&!decision.blocks?.length&&!decision.actions?.length&&
                !planned.responseControl&&hasExplicitPresentationRequest(request)
              ?await timing.probe("presentation_semantics",()=>probeHtmlInteraction(decision.content,host.signal)):undefined;
            timing.sync("presentation_semantics", () => validateExplicitPresentation(request, decision,catalogProof,htmlProof));
          }
          // For ordinary prose with optional display failures, the partial
          // receipt/banner already identifies unavailable components. Keep
          // the useful text and its order rather than overwriting the answer.
          const partialStatus=regionPartialNotice??(partialDocument?.length&&(repairDisposition||hasExplicitPresentationRequest(request))?(partialPresentationStatus(request,decision.blocks?.length??0)??(repairDisposition
            ? /\p{Script=Han}/u.test(request)?"本轮只保留通过校验的组件，其余组件未通过。":"Only validated components are retained; other components did not pass validation."
            :undefined)):undefined);
          if(partialStatus) {
            // Publish only Host-confirmed status, never the discarded author's
            // claim that unavailable components are actually interactive.
            decision={...decision,content:partialStatus,documentOrder:[{kind:"text",text:partialStatus},...(decision.blocks??[]).map((_,index)=>({kind:"block" as const,index}))]};
          }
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
            const embeddedUi=scanInteractiveUiMarkdown(content).some(part=>part.kind==="interactive-ui");
            if(!blocks.length&&documentOrder.every(part=>part.kind==="text")){
              // A text-only order has no structural references to preserve.
              // Never let a model's compatibility summary replace independent
              // content (including the newer catalog's Markdown JSX blocks).
              // Exact containment suppresses duplication; distinct prose is
              // always retained, without guessing which text was a summary.
              const authored=content.trim();
              const ordered=plain.trim();
              let merged=ordered.includes(authored)?ordered:authored;
              if(merged!==ordered)for(const part of documentOrder){
                const fragment=part.kind==="text"?part.text.trim():"";
                if(fragment&&!merged.includes(fragment))merged=[merged,fragment].filter(Boolean).join("\n\n");
              }
              if(merged===ordered&&!embeddedUi)decision={...decision,documentOrder,content:merged};
              else {
                // A stale order would cause the actual renderer to ignore
                // content again. Remove it rather than embedding JSX into a
                // typed order text field (which forbids component declarations).
                const {documentOrder:_oldOrder,...rest}=decision;
                decision={...rest,content:merged};
              }
            }else {
              // The typed order can render typed blocks and value references,
              // but not independent catalog UI fences hidden in legacy prose.
              // Reject the competing declarations instead of marking a lost
              // interface as complete. The author may choose either layout.
              if(embeddedUi)throw new ReplyDocumentValidationError("invalid_reply_document_order","A Markdown interactive catalog fence in content cannot share a competing typed documentOrder. Use standalone content with its closed catalog JSX fences, or a typed blocks/documentOrder layout that contains the complete deliverable.");
              decision = { ...decision, documentOrder, content: plain || "请查看回复中的组件。" };
            }
          } else decision = { ...decision, content: content || "请查看回复中的组件。" };
        }
      }
    } catch (error) {
      if(candidate){await candidate.dispose();timing.noteProgramCandidate(candidate.timing());}
      if(regions){await regions.dispose();timing.noteProgramCandidate(regions.timing());}
      // A budget stop after committing a checkpoint is not a rejected model output.
      if (patchDispatching || error instanceof CareerTaskError &&
          (error.status !== 422 || error.code === "decision_repair_exhausted")) throw error;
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
      // Once this explicitly negotiated raw wire actually attempted a surface,
      // a failed fence cannot justify automatically replaying the entire turn.
      // No legacy JSON/structured/business path participates in this branch.
      let rawFenceFailure=error instanceof ReplyDocumentValidationError&&
        (rawMarkdownAttempted&&code==="invalid_plain_chat_reply"||(rawMarkdownAccepted||catalogFenceCandidate!==undefined)&&/^(?:requested_|invalid_reply_document_|invalid_presentation_layout)/u.test(code))
        ?failedMarkdownFenceDelivery(catalogFenceCandidate??normalizedForm??output):undefined;
      if(!rawFenceFailure&&missingControlProse&&(code==="requested_surface_control_missing"||code==="requested_text_control_missing"||code==="requested_presentation_missing")){
        rawFenceFailure={rejected:[0],prose:missingControlProse};
      }
      const replan = host.supportsChatPlanning && delivery?.items && error instanceof DeliveryGap;
      const needsInput = code === "delivery_input_required";
      const deliveryLimit = replan && !needsInput
        && countChatDeliveryGaps(state.recent, task.turn) + 1 >= MAX_CHAT_DELIVERY_GAPS;
      let retryStop:RetryShortfall|undefined;
      const rejectedStore=await host.checkedAny(async s => {
        const before = decisionSequence(s);
        if(rawFenceFailure)retryStop="interactive_retry_scope_or_contract";
        else if(interactiveAuthor&&!repairPartial){
          // Confirmed policy/source violations and unknown 422 results are
          // not repairable UI schema errors. Never blindly replay them.
          const repairable=(error instanceof ReplyDocumentValidationError&&
            /^(?:requested_|invalid_reply_document_|invalid_presentation_layout|invalid_simulation_draft|invalid_comparison_cells|presentation_requires_reply_document|presentation_unrelated_resume_request|comparison_source_coverage|duplicate_presentation_view|simulation_)/.test(code)&&
            code!=="requested_text_editor_source_scope")||["invalid_json","invalid_plain_chat_reply","invalid_free_chat_reply"].includes(code);
          retryStop=!repairable?"interactive_retry_scope_or_contract"
            :authorAttempts>=2||planned.cloudUiAuthorProfile?"interactive_retry_attempt_limit"
            :interactiveRetryShortfall(await host.effectiveAvailable(s),Math.ceil(performance.now()-turnStarted),elapsedMs);
        }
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
          ...(error instanceof ReplyDocumentValidationError ? { feedback: error.feedback.slice(0,800) } : {}),
          ...(retryStop?{retryStop}:{}),
          ...(task.kind === "free_chat" ? { runGeneration: state.runGeneration } : {}),
          ...(step ? { delivery: step.phase } : {}),
          ...(attribution?.length ? { attribution } : {}),
          ...(workCoverage?.missingCurrentGroups.length ? { workCoverage } : {}),
          ...(task.kind === "experience_refine" && error instanceof Error ? { validation: error.message } : {}),
        });
        event(s.task, "decision", `Rejected conversational output: ${code}; complete output retained.`+(planned.textReview?" Automatic text review retry stopped.":retryStop?" Automatic interactive repair stopped: "+retryStop+".":""),
          task.kind === "free_chat" && !contract && !planned.textReview && !singlePass && rejected < 2 && !deliveryLimit && !retryStop ? { stage: "retry", reason: "invalid_reply",
            assessment: replan ? "replan" : delivery?.items ? "invalid_evidence" : undefined } : undefined);
        timing.record(s, before, "rejected");
      });
      observe(rejectedStore,providerFields.providerObservation,code);
      if(planned.adaptive?.flags.adaptivePlot && task.kind==="free_chat" && code==="invalid_plain_chat_reply"){
        const content=/\p{Script=Han}/u.test(task.conversation.messages.at(-1)?.content??"")
          ? "模型未生成可验证的曲线和联动指标。已停止生成，未展示未经验证的数值。可以按原问题重新生成。"
          : "The model did not produce a verifiable curve with linked measurements. No unverified values are shown. You can retry the original request.";
        await publishConversationReply(id,host,{kind:"reply",content},{fromHost:true,partialDocument:[0],
          observation:providerFields.providerObservation,finishReason});
        return;
      }
      if(singlePass)fail("invalid_plain_chat_reply",422);
      if (contract === "employer_discovery_v1") fail("invalid_employer_discovery", 422);
      if (contract === "job_search_comparison_v1") fail("invalid_job_search_comparison", 422);
      if (contract === "resume_replacement_v1") fail("invalid_resume_replacement", 422);
      if (deliveryLimit) fail("chat_delivery_retry_exhausted", 422);
      if(rawFenceFailure && task.kind==="free_chat"){
        // A balanced but syntactically invalid surface can fail before
        // catalogFenceCandidate is set. Preserve only freshly proven siblings.
        let retained=0;
        const syntaxFailure=rawMarkdownAttempted&&code==="invalid_plain_chat_reply";
        const guestFailure=catalogProofCandidate&&!catalogProofCandidate.valid&&code==="requested_surface_invalid_state";
        if(rawFenceFailure.catalogOrdinals?.length&&rawFenceFailure.rejected.length>1&&(syntaxFailure||guestFailure)){
          const source=catalogFenceCandidate??output;
          const keep=await independentlyValidCatalogSiblings(source,task.conversation.messages.at(-1)?.content??"",catalogProofCandidate,host.signal);
          const recovered=keep.size?failedMarkdownFenceDelivery(source,keep):undefined;
          if(recovered?.prose&&recovered.rejected.length<rawFenceFailure.rejected.length){retained=rawFenceFailure.rejected.length-recovered.rejected.length;rawFenceFailure=recovered;}
        }
        if(!rawFenceFailure.prose)fail(code,422);
        const request=task.conversation.messages.at(-1)?.content??"";
        const notice=/\p{Script=Han}/u.test(request)
          ?retained?"本轮交互界面未完整通过校验，已停止自动重试。以下保留可安全交付的文字及独立验证的部分组件；未通过的交互未交付。":"本轮交互界面未通过校验，未交付可操作组件，已停止自动重试。以下仅保留原回复中可安全保留的文字。"
          :retained?"The interactive surface is incomplete; automatic retry stopped. Safe text and independently verified components are retained; rejected interaction is not delivered.":"The interactive surface did not pass validation. No interactive component was delivered and automatic retry was stopped. Only the safe text of the original reply is retained below.";
        const partial={kind:"reply" as const,content:notice+"\n\n"+rawFenceFailure.prose};
        // Reapply the same final authority and canonical schema guards, without
        // pretending the missing surface passed presentation requirements.
        const validated=PlainChatReplySchema.safeParse(partial);
        if(!validated.success)fail(code,422);
        verifyReplyDocumentScope(task,partial);
        await publishConversationReply(id,host,partial,{partialDocument:rawFenceFailure.rejected,observation:providerFields.providerObservation,finishReason,
          afterCommit:s=>observe(s,providerFields.providerObservation,code,"partial")});return;
      }
      if(retryStop&&interactiveAuthor){
        const request=task.conversation.messages.at(-1)?.content??"";
        const blocks=scopedPartial?.blocks??[];
        const content=/\p{Script=Han}/u.test(request)
          ? (blocks.length?"本轮仅保留已验证的组件，交互界面尚未完整交付。":"本轮交互界面未通过校验，未交付可操作组件。")+
            (retryStop==="interactive_retry_time_budget"?"为避免长时间重复生成，已停止自动重试。":"已停止自动重试。")
          : (blocks.length?"Only independently validated components are retained; the requested surface is incomplete.":"The interactive surface did not pass validation; no interactive component was delivered.")+
            (retryStop==="interactive_retry_time_budget"?" Automatic repair stopped to avoid another long generation.":" Automatic repair stopped.");
        await publishConversationReply(id,host,{kind:"reply",content,...(blocks.length?{blocks}:{}),
          documentOrder:[{kind:"text",text:content},...blocks.map((_,index)=>({kind:"block" as const,index}))]},
          {fromHost:true,partialDocument:partialDocument?.length?partialDocument:[0],observation:providerFields.providerObservation,finishReason,
            afterCommit:s=>observe(s,providerFields.providerObservation,code,"partial")});
        return;
      }
      // Only a source-complete local presentation may end with an honest Host
      // notice instead of an opaque repair-exhausted error. Never recover an
      // unvalidated model candidate or turn a failed action into a receipt.
      if(task.kind==="free_chat" && allowProvisionalReply && !contract && !planned.intent && !planned.delivery && !planned.reading && !step && isIndependentPresentation(task)) {
        const request=task.conversation.messages.at(-1)?.content??"";
        const kind=explicitPresentationKind(request);
        const presentationError=error instanceof ReplyDocumentValidationError && /^(?:requested_|invalid_reply_document_|invalid_presentation_layout)/.test(code);
        const repeated=state.recent.some(item=>item && typeof item==="object" && "kind" in item && item.kind==="free_chat_rejected" && "turn" in item && item.turn===task.turn && "code" in item && item.code===code && (!("runGeneration" in item)||item.runGeneration===state.runGeneration));
        const repairableWire=["invalid_json","invalid_plain_chat_reply","invalid_free_chat_reply"].includes(code);
        if((kind==="canvas"||kind==="composition") && (presentationError && repeated && rejected>=1 || rejected>=2 && (presentationError||repairableWire))) {
          const content=/\p{Script=Han}/u.test(request)
            ? "本轮交互界面没有通过校验，未能完整交付。本次降级未重发外部操作；你可以继续对话要求重新生成。"
            : "The interactive surface did not pass validation and is incomplete. This fallback did not redispatch an external action. You can request another generation in the next turn.";
          await publishConversationReply(id,host,{kind:"reply",content},{fromHost:true,partialDocument:[0],observation:providerFields.providerObservation,finishReason,afterCommit:s=>observe(s,providerFields.providerObservation,code,"partial")});
          return;
        }
      }
      if(planned.textReview){
        const content=code==="invalid_text_review"
          ?"本轮修改建议未通过原稿锚定校验或结构校验，未生成可采纳的差异。原稿保留不变，未自动重试。"
          :"本轮文本评阅回复未通过格式校验，未生成可采纳的差异。原稿保留不变，未自动重试。";
        await publishConversationReply(id,host,{kind:"reply",content},{fromHost:true,partialDocument:[0],observation:providerFields.providerObservation,finishReason});return;
      }
      const identicalLocalOutputs=task.kind==="free_chat"&&task.runtimeBinding.id.startsWith("native-local:")
        ? rejectedStore.recent.filter(item=>item&&typeof item==="object"&&"kind" in item&&item.kind==="free_chat_output"&&"turn" in item&&item.turn===task.turn&&"output" in item&&item.output===output).length
        : 0;
      if (repairPartial || rejected >= 2 || (rejected >= 1 && identicalLocalOutputs >= 2)) fail("decision_repair_exhausted", 422);
      assertTurnCallBudget();
      continue;
    }
    await publishConversationReply(id, host, decision, {
      observation: providerFields.providerObservation,
      finishReason,
      contextBudget: delivery?.draftBudget ?? localPlan?.budget,
      verifiedCriteria: delivery?.items ? delivery.plan.criteria.length : undefined,
      partialDocument, adaptive, missingInteraction,
      refinementReply,
      validationTiming: timing,
      afterCommit:s=>observe(s,providerFields.providerObservation,patchFailureCode,partialDocument?.length||missingInteraction?"partial":"complete"),
    });
    return;
    } finally { await candidate?.dispose();await regions?.dispose(); }
  }
}
