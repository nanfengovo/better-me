import {
  chatContextStartId, LOCAL_CHAT_WINDOW, replayTurnStart, usesLocalChatBudget,
  type ChatMessage, type FreeChatTask, type TokenCounter,
} from "@better-me/agent-contracts";
import { currentSurfaceDefinitions } from "./a2ui-session.js";
import { evidenceTerms } from "./evidence-retrieval.js";

/** Legacy cloud replies may lack the local-source marker. The active local
 * directory binding identifies its reply even before a journal is refreshed. */
export function protectedInvestigationReplyIds(task: FreeChatTask): Set<string> {
  const messages = task.conversation.messages;
  const ids = new Set(messages.filter(m => m.meta?.localInvestigation).map(m => m.id));
  const messageId = task.conversation.context?.investigation?.messageId;
  if (messageId) {
    const index = messages.findIndex(m => m.id === messageId);
    if (index >= 0 && messages[index + 1]?.role === "assistant") ids.add(messages[index + 1]!.id);
  }
  // Older cloud-enabled builds omitted the marker. Completed investigation
  // turns have exact Host-produced decision receipts in the durable journal.
  // Use those receipts (not model content) even after the grant is retired.
  let turn = task.turn;
  for (const event of task.events.slice().reverse()) {
    if (event.kind === "answer") { turn--; continue; }
    if (event.kind !== "decision" || ![
      "已完成本轮只读核对，未写入档案或简历。",
      "本轮缺少可核对的证据，未验证结论。",
    ].includes(event.detail) || turn < 1) continue;
    const index = replayTurnStart(task, turn);
    if (index !== undefined && messages[index + 1]?.role === "assistant") ids.add(messages[index + 1]!.id);
  }
  return ids;
}

// Preserve the user's own instructions across a sharing change. Previous
// attachments, quotations, assistant output and cards must not enter retrieval.
export function sharedChatHistory(task: FreeChatTask): ChatMessage[] {
  const localReplies = protectedInvestigationReplyIds(task);
  const messages = !localReplies.size ? task.conversation.messages : task.conversation.messages
    .filter(m => !localReplies.has(m.id))
    .map(m => m.references ? { ...m, references: m.references.filter(ref =>
      ref.type !== "assistant_text" || !localReplies.has(ref.messageId)) } : m);
  const startId = chatContextStartId(task);
  if (!startId && !messages.some(m => m.a2ui || m.actions?.some(a => a.type === "a2ui"))) return messages;
  const floor = startId ? messages.findIndex(message => message.id === startId) : 0;
  const latest = messages.at(-1);
  // A surface checkpoint can contain a copy of a submitted form. Keep its
  // private journal record intact, and expose only the card being answered.
  const submitting = latest?.role === "user" ? latest.a2ui : undefined;
  return messages.flatMap((message, index) => {
    if (floor >= 0 && index >= floor) {
      if (message.a2ui && message !== latest) {
        const { a2ui: _private, ...plain } = message;
        return [plain];
      }
      if (!message.actions?.some(card => card.type === "a2ui")) return [message];
      const actions = message.actions.filter((card, i) => card.type !== "a2ui" ||
        (index === messages.length - 2 && submitting?.replyId === message.id && submitting.actionIndex === i));
      return [{ ...message, actions: actions.map(card => card.type === "a2ui" && submitting
        ? currentSurfaceDefinitions(card, submitting) : card) }];
    }
    if (message.role !== "user") return [];
    return [{ id: message.id, role: "user" as const, content: message.content }];
  });
}

// These markers only pin verbatim user messages. Never infer facts, merge
// conflicting instructions or turn a model's earlier prose into a user fact.
const constraint = /必须|务必|禁止|请勿|不得|不要|不能|不允许|不接受|不超过|至少|最多|限于|仅限|约束|底线|要求[：:]|保留原|严格|始终|\b(?:must|only|never|always|avoid|without|do not|don't|cannot|can't|no more than|at least|at most|keep|preserve|requirements?)\b/iu;
const limitation = /(?:只|仅)(?:能|用|写|保留|接受|负责|参与|协助|有|在|是|做)|未(?:曾|参与|负责|上线)|没有|从未|并非|\b(?:did not|didn't|was not|wasn't|not in|not responsible)\b/iu;
const correction = /更正|修正|纠正|澄清|改(?:成|为|到|回|主意)|撤回|取消|不再|实际(?:上|是|只)|换成|不是|以.{1,24}为准|\b(?:actually|correction|instead|replace|change to|amend|retract|no longer|rather than)\b/iu;

function size(message: ChatMessage, count?: TokenCounter) {
  const serialized = JSON.stringify({
    id: message.id, role: message.role, content: message.content,
    references: message.references, requestedAction: message.requestedAction,
  });
  return count ? count(serialized) : Math.ceil(Buffer.byteLength(serialized) / 2);
}

function relevantFirst(messages: ChatMessage[], latest: ChatMessage) {
  const comments = latest.references?.flatMap(ref => ref.type === "assistant_text" && ref.comment ? [ref.comment] : []);
  const query = new Set(evidenceTerms([latest.content, ...(comments ?? [])].join(" ")));
  const frequency = new Map<string, number>();
  const matches = messages.map(message => {
    const terms = [...new Set(evidenceTerms(message.content))].filter(term => query.has(term));
    for (const term of terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    return { message, terms };
  });
  // Rare matches carry more weight. Stable ties keep the newest message first.
  return matches.map(({ message, terms }) => ({
    message, score: terms.reduce((sum, term) => sum + 1 / frequency.get(term)!, 0),
  })).sort((a, b) => b.score - a.score).map(row => row.message);
}

export function chatHistoryProjection(task: FreeChatTask, windowTokens = LOCAL_CHAT_WINDOW, count?: TokenCounter) {
  const startId = chatContextStartId(task);
  const messages = sharedChatHistory(task);
  // Sharing applies to every provider, independently of local token folding.
  if (task.responseContract || !usesLocalChatBudget(task.runtimeBinding)) return { messages, foldedTurns: 0 };
  const latest = messages.at(-1);
  // Image dispatch and single-turn contracts have their own material checks.
  if (latest?.role !== "user" || messages.some(message => message.attachments?.length)) return { messages, foldedTurns: 0 };

  const previous = messages.slice(0, -1).filter(message => message.role === "user");
  if (previous.length <= 1) return { messages, foldedTurns: 0 };
  // Leave the majority of the window for tools, original evidence and generation.
  // Pinned turns may exceed this soft cap. The final wire budget will reject an
  // oversized required request explicitly rather than clipping its contents.
  const retained = new Set<ChatMessage>();
  const seen = new Set<string>();
  const optional: ChatMessage[] = [];
  let remaining = Math.floor(windowTokens / 5);
  for (const message of previous.slice().reverse()) {
    const anchored = message === previous[0] || message === previous.at(-1) || message.id === startId;
    const annotated = message.references?.length || message.requestedAction || message.interviewBriefing;
    if (!annotated) {
      if (!anchored && seen.has(message.content)) continue;
      seen.add(message.content);
    }
    if (anchored || annotated || constraint.test(message.content) || limitation.test(message.content) || correction.test(message.content)) {
      retained.add(message);
      remaining -= size(message, count);
    } else {
      optional.push(message);
    }
  }
  if (remaining > 0 && optional.length) {
    const costs = new Map(optional.map(message => [message, size(message, count)]));
    const allFit = [...costs.values()].reduce((sum, n) => sum + n, 0) <= remaining;
    const ordered = allFit ? optional : relevantFirst(optional, latest);
    for (const message of ordered) {
      const cost = costs.get(message)!;
      if (cost > remaining) continue;
      retained.add(message);
      remaining -= cost;
    }
  }
  const foldedTurns = previous.length - retained.size;
  if (!foldedTurns) return { messages, foldedTurns };
  // The immediately preceding reply can resolve a short follow-up. It stays
  // an assistant turn and is eligible for the existing reply-folding pass.
  const projected = messages.filter((message, index) => message === latest || retained.has(message)
    || message.role === "system" || (message.role === "assistant" && index === messages.length - 2));
  // Measure the two history selections on the same authorized text basis.
  // The current input, evidence, attachments and system rules are not history.
  const textBytes = (rows: ChatMessage[]) => rows.slice(0, -1).reduce((total, row) =>
    total + (row.role === "system" ? 0 : Buffer.byteLength(row.content)), 0);
  return { messages: projected, foldedTurns, historySelection: {
    candidateTextBytes: textBytes(messages),
    selectedTextBytes: textBytes(projected),
  } };
}

export function scopedLocalChatMessages(task: FreeChatTask, windowTokens = LOCAL_CHAT_WINDOW, count?: TokenCounter) {
  return chatHistoryProjection(task, windowTokens, count).messages;
}
