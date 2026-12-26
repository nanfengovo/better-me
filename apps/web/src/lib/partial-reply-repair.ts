import { buildAdaptiveRepairPrompt, TEXT_REVIEW_MARKER } from "@better-me/agent-contracts";
import type { ChatMessage } from "../services/agent-client";

function plainUserTurn(message: ChatMessage | undefined, taskId?: string): message is ChatMessage {
  return Boolean(message?.role === "user" && message.content.trim()
    && (!message.hostTaskId || message.hostTaskId === taskId)
    && !message.attachments?.length && !message.references?.length && !message.actions?.length
    && !message.a2ui && !message.submittedA2ui && !message.requestedAction && !message.interviewBriefing
    && !message.phoneCollectionSessionId && !message.meta?.localInvestigation);
}

/** Never quote protected inputs, form submissions or a previous repair as the source. */
export function canRequestPartialReplyRepair(message: ChatMessage, previous: ChatMessage | undefined): previous is ChatMessage {
  return Boolean(message.role === "assistant" && message.meta?.source === "agent-host" && message.meta.status === "ready"
    && message.documentFailure && !message.meta.localInvestigation && !message.actions?.length
    && plainUserTurn(previous, message.meta.taskId)
    && !previous.content.includes(TEXT_REVIEW_MARKER)
    && !/\[(?:UI repair|UI feedback|Goal feedback)\]|^(?:请仅补齐上一条回复中未通过校验的第 |以下是我的澄清回答：|Here are my clarification answers:)/u.test(previous.content));
}

function positions(message: ChatMessage) {
  return [...new Set(message.documentFailure!.rejected)].sort((a, b) => a - b).map(index => index + 1).join("、");
}

export function partialRepairPrompt(reply: ChatMessage | undefined, previous: ChatMessage | undefined) {
  if (!reply || !canRequestPartialReplyRepair(reply, previous)) return;
  return buildAdaptiveRepairPrompt(positions(reply), reply.meta?.taskId ? previous.content : undefined);
}

/** Presentation only. Keep every Host message and its ID for continuation.
 * A zero count hides an older copy, the last copy shows the number of attempts. */
export function repairDisplayCounts(messages: readonly ChatMessage[]) {
  const counts = new Map<number, number>();
  messages.forEach((reply, index) => {
    if (!reply.documentFailure || !reply.meta?.taskId) return;
    const prompt = partialRepairPrompt(reply, messages[index - 1]);
    const first = messages[index + 1];
    if (!prompt || !plainUserTurn(first, reply.meta.taskId) ||
        (first.content !== prompt && first.content !== buildAdaptiveRepairPrompt(positions(reply)))) return;
    let last = index + 1;
    while (plainUserTurn(messages[last + 1], reply.meta.taskId) && messages[last + 1]!.content === first.content) {
      counts.set(last++, 0);
    }
    if (last > index + 1) counts.set(last, last - index);
  });
  return counts;
}

/** A stuck legacy flow has two or more matching requests immediately followed
 * by a clarification. Later questions and unrelated tasks have no such link. */
export function originalRepairDraft(messages: readonly ChatMessage[]) {
  const card = messages.at(-1);
  if (!card || card.role !== "assistant" || card.meta?.source !== "agent-host" || card.meta.status !== "ready" ||
      !card.meta.taskId || card.meta.localInvestigation || card.actions?.length !== 1 ||
      card.actions[0]?.type !== "clarification_bundle") return;
  const count = repairDisplayCounts(messages).get(messages.length - 2);
  if (!count) return;
  const failure = messages.at(-2 - count);
  const source = messages.at(-3 - count);
  if (failure?.meta?.taskId !== card.meta.taskId || !source) return;
  return { taskId: card.meta.taskId, replyId: card.id, userId: source.id, text: source.content };
}
