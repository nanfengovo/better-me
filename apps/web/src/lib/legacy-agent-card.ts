import { isPlaceholderScript } from "@better-me/agent-contracts";
import type { AgentActionCard, ChatMessage, ClarificationQuestion } from "../services/agent-client";
import { normalizeClarificationQuestions } from "./clarification-normalize";

export type LegacyAgentCardKind = "resume_share_request" | "visual_artifact";
export type LegacyClarificationBundleAction = NonNullable<ChatMessage["actions"]>[number] & {
  type: "clarification_bundle";
  title: string;
  questions: ClarificationQuestion[];
};

const BETTERME_CARD_TYPES = new Set([
  "clarification_bundle",
  "strategy_briefing",
  "next_steps",
  "resume_refactor_plan",
  "resume_share_request",
  "visual_artifact",
  "company_card",
  "resume_proposal",
  "job_match",
  "interview_defense",
  "badge_3d",
]);

export function isEmptyInterviewDefense(action: AgentActionCard): boolean {
  return action.type === "interview_defense" && isPlaceholderScript(action.sampleAnswer ?? "");
}

function parseExactAssistantJsonObject(message: ChatMessage): Record<string, unknown> | undefined {
  if (message.role !== "assistant" || message.meta?.source !== "agent-host") return undefined;
  const content = message.content.trim();
  if (!content.startsWith("{") || !content.endsWith("}") || content.length > 32_000) return undefined;
  try {
    const parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

// A stored caption can identify a failed delivery. It cannot source or authorize a chart.
export function legacyAgentCardKind(message: ChatMessage): LegacyAgentCardKind | undefined {
  const value = parseExactAssistantJsonObject(message);
  if (!value) return undefined;
  const kind = value.type;
  if (typeof value.title !== "string" || message.actions?.some(action => action.type === kind)) return undefined;
  if (kind === "visual_artifact" && Array.isArray((value.chart as { axes?: unknown } | undefined)?.axes)) return kind;
  if (kind === "resume_share_request" && typeof value.continuePrompt === "string") return kind;
  return undefined;
}

/** Recovers a legacy or local-model raw JSON `clarification_bundle` dumped directly in `message.content`. */
export function recoverLegacyClarificationCard(message: ChatMessage): LegacyClarificationBundleAction | undefined {
  if (message.actions?.some(action => action.type === "clarification_bundle")) return undefined;
  const obj = parseExactAssistantJsonObject(message);
  if (!obj || obj.type !== "clarification_bundle" || !Array.isArray(obj.questions) || obj.questions.length === 0) {
    return undefined;
  }
  const questions: ClarificationQuestion[] = obj.questions
    .slice(0, 5)
    .map((rawQ, idx): ClarificationQuestion | undefined => {
      if (!rawQ || typeof rawQ !== "object" || Array.isArray(rawQ)) return undefined;
      const q = rawQ as Record<string, unknown>;
      const prompt = typeof q.prompt === "string" ? q.prompt.trim() : typeof q.question === "string" ? q.question.trim() : "";
      if (!prompt) return undefined;
      const id =
        typeof q.id === "number" && Number.isFinite(q.id)
          ? `q${q.id}`
          : typeof q.id === "string" && q.id.trim()
            ? q.id.trim()
            : `q_${idx + 1}`;
      const options = Array.isArray(q.options)
        ? q.options
            .slice(0, 8)
            .map((opt, optIdx) => {
              if (typeof opt === "string" && opt.trim()) return { id: `opt_${optIdx + 1}`, label: opt.trim() };
              if (opt && typeof opt === "object" && !Array.isArray(opt)) {
                const o = opt as Record<string, unknown>;
                const label = typeof o.label === "string" ? o.label.trim() : typeof o.text === "string" ? o.text.trim() : "";
                if (!label) return undefined;
                const optId = typeof o.id === "number" ? `opt_${o.id}` : typeof o.id === "string" && o.id.trim() ? o.id.trim() : `opt_${optIdx + 1}`;
                return { id: optId, label };
              }
              return undefined;
            })
            .filter((item): item is { id: string; label: string } => Boolean(item))
        : [];
      return {
        id,
        prompt,
        ...(typeof q.whyItMatters === "string" && q.whyItMatters.trim() ? { whyItMatters: q.whyItMatters.trim() } : {}),
        selection: q.selection === "multiple" ? "multiple" : "single",
        options,
        allowFreeText: typeof q.allowFreeText === "boolean" ? q.allowFreeText : true,
        ...(typeof q.placeholder === "string" && q.placeholder.trim() ? { placeholder: q.placeholder.trim() } : {}),
        canSkip: typeof q.canSkip === "boolean" ? q.canSkip : true,
      };
    })
    .filter((item): item is ClarificationQuestion => Boolean(item));
  if (questions.length === 0) return undefined;
  const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "请确认关键信息";
  const summaryRaw = typeof obj.summary === "string" ? obj.summary : typeof obj.description === "string" ? obj.description : undefined;
  const summary = summaryRaw?.trim() ? summaryRaw.trim() : undefined;
  const submitLabel = typeof obj.submitLabel === "string" && obj.submitLabel.trim() ? obj.submitLabel.trim() : undefined;
  return {
    type: "clarification_bundle",
    title,
    ...(summary ? { summary } : {}),
    questions: normalizeClarificationQuestions(questions),
    ...(submitLabel ? { submitLabel } : {}),
  };
}

/** Replaces raw BetterMe card JSON in `message.content` when the card is already rendered (via `actions` or recovery). */
export function sanitizeDuplicateCardJsonContent(message: ChatMessage, recoveredClarify?: LegacyClarificationBundleAction): string {
  const obj = parseExactAssistantJsonObject(message);
  if (!obj) return message.content;
  const kind = typeof obj.type === "string" ? obj.type : undefined;
  if (!kind || !BETTERME_CARD_TYPES.has(kind)) return message.content;
  const hasMatchingCard =
    Boolean(recoveredClarify && kind === "clarification_bundle")
    || Boolean(message.actions?.some(action => action.type === kind));
  if (!hasMatchingCard) return message.content;
  const lead =
    (typeof obj.description === "string" && obj.description.trim())
    || (typeof obj.summary === "string" && obj.summary.trim())
    || (typeof obj.executiveSummary === "string" && obj.executiveSummary.trim())
    || (typeof obj.title === "string" && obj.title.trim())
    || "";
  return lead;
}

/** Keep original message bytes for history checks, copy and speech. */
export function presentChatReply(message: ChatMessage, current: boolean) {
  const legacy = recoverLegacyClarificationCard(message);
  const actions = legacy ? [...(message.actions ?? []), legacy] : message.actions ?? [];
  return {
    actions,
    displayContent: sanitizeDuplicateCardJsonContent(message, legacy),
    clarificationReplyTo: current && !legacy && message.meta?.taskId && actions.some(card => card.type === "clarification_bundle")
      ? message.id : undefined,
  };
}
