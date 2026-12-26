import type { WritingReply } from "@better-me/core/experience-writing";
import {
  conversationRunTrace, isConversationTask, type ConversationTask, type FreeChatReplyDecisionSchema,
  type FreeChatTask, type LocalChatBudgetReceipt,
} from "@better-me/agent-contracts";
import type { z } from "zod";
import { digest } from "../tasks/evidence.js";
import { providerDispatchIdentity, type ProviderObservation } from "../tasks/provider-observation.js";
import { nativeDispatchIdentity } from "../native-tools/dispatch-observation.js";
import type { ConversationExecutionHost } from "./conversation-executor.js";
import { freeChatVisualSourceHash } from "./free-chat.js";
import { decisionSequence, type ConversationValidationTiming } from "./conversation-validation-timing.js";
import { date, event, fail, hold } from "./kernel-helpers.js";

function modelReportForReply(observation?: ProviderObservation): import("@better-me/agent-contracts").AgentMessageMeta["modelReport"] {
  const identity = providerDispatchIdentity(observation) ?? nativeDispatchIdentity(observation?.nativeDispatch);
  if (!identity) return observation?.nativeDispatch ? "unverified" : undefined;
  if (identity.modelEvidence === "cli_argument") return "unverified";
  if (identity.modelEvidence !== "protocol_reported") return identity.modelEvidence;
  if (!identity.requestedModel || !identity.reportedModel) return "unverified";
  return identity.reportedModel === identity.requestedModel ? "matched" : "different";
}

export async function publishConversationReply(
  id: string,
  host: ConversationExecutionHost,
  decision: z.infer<typeof FreeChatReplyDecisionSchema>,
  { observation, finishReason, contextBudget, verifiedCriteria, refinementReply, fromHost, verifyLocalSources, verificationOutcome, partialDocument, adaptive, missingInteraction, validationTiming, afterCommit }: {
    afterCommit?: (store:import("./kernel-helpers.js").AnyStore)=>void;
    missingInteraction?: boolean;
    adaptive?: import("@better-me/agent-contracts").AdaptiveBlock[];
    partialDocument?: number[];
    validationTiming?: ConversationValidationTiming;
    verifyLocalSources?: (store: import("./kernel-helpers.js").AnyStore) => Promise<void>;
    observation?: ProviderObservation;
    finishReason?: string;
    contextBudget?: LocalChatBudgetReceipt;
    verifiedCriteria?: number;
    refinementReply?: WritingReply;
    fromHost?: boolean;
    verificationOutcome?: "insufficient_evidence";
  },
): Promise<void> {
  const partial=Boolean(partialDocument?.length || missingInteraction);
  const committed=await host.checkedAny(async s => {
    await verifyLocalSources?.(s);
    if (!isConversationTask(s.task)) fail("task_kind_not_supported_by_operation", 422);
    const current = s.task as ConversationTask;
    const before = decisionSequence(s);
    if (current.kind === "free_chat" && verifiedCriteria !== undefined) {
      event(current, "decision", "Delivery evidence checked against the submitted content.",
        { stage: "validating", assessment: "verified", criteriaCount: verifiedCriteria });
    } else if (decision.actions?.some(card => card.type === "resume_share_request" || card.type === "clarification_bundle")) {
      event(current, "decision", "Waiting for user input.", { stage: "validating", assessment: "needs_input" });
    }
    const isAntigravity = current.runtimeBinding.id.startsWith("antigravity:");
    const splitIdx = current.runtimeBinding.label.indexOf("·");
    const rawLeft = splitIdx > 0 ? current.runtimeBinding.label.slice(0, splitIdx).trim() : current.runtimeBinding.label.trim();
    const rawRight = splitIdx > 0 ? current.runtimeBinding.label.slice(splitIdx + 1).trim() : "";
    const bindingId = current.runtimeBinding.id;
    const inferredProvider: import("@better-me/agent-contracts").AgentMessageMeta["provider"] = isAntigravity ? "antigravity"
      : bindingId.startsWith("model:openai-compatible:") ? "openai-compatible"
      : bindingId.startsWith("model:gemini:") ? "gemini"
      : bindingId.startsWith("model:ollama:") || bindingId.startsWith("native-local:") ? "ollama"
      : "custom";
    const modelReport = fromHost ? undefined : modelReportForReply(observation);
    const effectiveDurationMs = observation?.durationMs ?? observation?.wallMs;
    const createdAt = date();
    const runTrace = current.kind === "free_chat" ? conversationRunTrace(current.events, createdAt) : undefined;
    const reply: NonNullable<FreeChatTask["reply"]> = {
      id: `msg_${digest([id, current.turn]).slice(0, 28)}`,
      role: "assistant",
      content: decision.content,
      ...(current.kind === "free_chat" && !current.responseContract && adaptive?.length ? {adaptive} : {}),
      ...(decision.actions?.length ? { actions: decision.actions } : {}),
      ...(current.kind === "free_chat" && !current.responseContract && decision.blocks?.length
        ? { blocks: decision.blocks.map(block => { if(block.kind==="textReview")return block; const {blockId:_modelId,...data}=block;return data; }) } : {}),
      ...(current.kind === "free_chat" && !current.responseContract && decision.documentOrder?.length ? { documentOrder: decision.documentOrder } : {}),
      ...(partialDocument?.length ? { documentFailure: {kind:"partial" as const, rejected:partialDocument} } : {}),
      createdAt,
      meta: {
        // The sensitivity follows the local source, not the model destination.
        ...(verifyLocalSources ? { localInvestigation: true as const } : {}),
        provider: fromHost ? "custom" : inferredProvider,
        providerLabel: fromHost ? "Agent Host" : rawRight ? rawLeft : current.runtimeBinding.label,
        model: fromHost ? "Agent Host" : observation?.executionSummary?.model ?? (rawRight || current.runtimeBinding.label),
        ...(modelReport ? { modelReport } : {}),
        source: "agent-host",
        status: "ready",
        observedAt: date(),
        taskId: current.id,
        ...(runTrace ? { runTrace: { ...runTrace, localTiming: observation?.localTiming, modelDurationMs: effectiveDurationMs, inputTokens: observation?.inputTokens, outputTokens: observation?.outputTokens, ...(contextBudget ? { contextBudget } : {}) } } : {}),
        ...(finishReason ? { finishReason, ...(!verificationOutcome && ["stop", "end_turn"].includes(finishReason) ? { completeness: "complete" as const } : {}) } : {}),
        ...(partial ? {completeness:"partial" as const} : {}),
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
    event(current, "decision", partial ? "部分交互未交付，已保留可用内容，未重新执行操作。" : verificationOutcome === "insufficient_evidence"
      ? "本轮缺少可核对的证据，未验证结论。"
      : verifyLocalSources
        ? "已完成本轮只读核对，未写入档案或简历。"
        : "Conversation reply ready; no tool, resume write or fact adoption executed. Next turn requires explicit user input.");
    validationTiming?.record(s, before, partial ? "partial" : "accepted");
  });
  try{afterCommit?.(committed);}catch{/* shadow observation cannot fail a published reply */}
}
