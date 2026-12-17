import type { CareerTaskEvidence, MockInterviewReceipt, MockInterviewTask } from "@better-me/agent-contracts";
import { extractGroundedQuantities, verifyGroundedRewrite } from "@better-me/core/writing-grounding";

type ReviewSources = Pick<MockInterviewTask, "matching" | "conversation" | "evidence">;
type Assessment = MockInterviewReceipt["answers"][number];

function matchesFrozenSpan(source: CareerTaskEvidence, original: string) {
  const { excerpt, startOffset, endOffset, sourceLength } = source;
  if (source.revokedSource || !excerpt.trim() || (sourceLength !== undefined && sourceLength !== original.length)) return false;
  if (startOffset === undefined && endOffset === undefined) return excerpt === original;
  return startOffset !== undefined && startOffset >= 0 && endOffset === startOffset + excerpt.length
    && original.slice(startOffset, endOffset) === excerpt;
}

/** Only a receipt's references can pair a frozen resume bullet to an answer.
 * The prompt, assistant's question, similar wording and coaching are not evidence. */
export function interviewReview(task: ReviewSources, item: Assessment) {
  const messages = task.conversation.messages;
  const index = messages.findIndex(message => message.id === item.answerId);
  const message = messages[index];
  if (!message || message.role !== "user" || !item.quote.trim() || messages.some((m, i) => i !== index && m.id === message.id)) return;
  const ids = new Set(item.evidenceIds);
  const references = new Map<string, CareerTaskEvidence | null>();
  const revoked = new Set<string>();
  for (const source of task.evidence) {
    if (source.revokedSource && source.sourceId) revoked.add(source.sourceId);
    if (ids.has(source.id)) references.set(source.id, references.has(source.id) ? null : source);
  }
  const citations = [...references.values()].filter((source): source is CareerTaskEvidence =>
    !!source && !!source.sourceId && !revoked.has(source.sourceId));
  if (!citations.some(source => source.kind === "user_statement" && source.sourceId === "answer:" + message.id
    && matchesFrozenSpan(source, message.content) && source.excerpt.includes(item.quote))) return;
  const { allowedProfileEntryIds, sessionClaims } = task.matching;
  const choices = [...new Set(allowedProfileEntryIds)].flatMap(id => {
    if (revoked.has("claim:" + id)) return [];
    const text = Object.hasOwn(sessionClaims, id) && sessionClaims[id];
    return text && text.trim() ? [{id, text}] : [];
  });
  const cited = choices.flatMap(({ id, text }) => {
    const spans = citations.filter(source => source.kind === "resume" && source.sourceId === "claim:" + id
      && source.label === id && matchesFrozenSpan(source, text));
    if (!spans.length) return [];
    return [{id, text, partial: !spans.some(source => source.excerpt === text)}];
  });
  const previous = messages[index - 1];
  return {
    number: messages.slice(0, index + 1).filter(m => m.role === "user").length,
    question: previous?.role === "assistant" ? previous.content : undefined,
    answer: message.content, cited, choices,
  };
}

const otherRoles = [
  /(?:团队|同事|其他人|他人|小组|平台组|我们)(?:主要|实际|共同)?(?:负责|主导|完成|实现|开发|编写|部署|设计)/u,
  /\b(?:teams?|teammates?|colleagues?|vendors?|we|they)\s+(?:owned|led|handled|developed|implemented|designed|deployed|wrote|(?:was|were) responsible)\b/iu,
  /\bby (?:the |my |our )?(?:team|teammate|colleague|vendor)\b/iu,
];
function needsRoleCheck(original: string, answer: string) {
  const parts = answer.split(/[，,。；;!\n]|\.(?=\s|$)|\b(?:whereas|while|but)\b/iu).map(value => value.trim());
  // Preserve an explicitly stated personal action even when another clause names a teammate.
  if (parts.includes(original.trim().replace(/[。.]+$/u, ""))) return false;
  return parts.some(part => otherRoles.some(role => role.test(part)));
}

function measurements(text: string) {
  const normalized = text.normalize("NFKC");
  return extractGroundedQuantities(normalized, {ignoreVersionsAndDates:true, collapseGenericUnits:true}).map(({key,index,end}) => {
    const prefix = normalized.slice(Math.max(0, index - 32), index).split(/[。;,!\n]/u).at(-1)!.trim();
    const suffix = normalized.slice(end, end + 10).trim();
    const start = /(?:从|由|\bfrom)$/iu.test(prefix) || /^(?:[升降]?[到至]|→|->|to\b)/iu.test(suffix);
    const endpoint = start ? "start" : /(?:到|至|→|->|\bto)$/iu.test(prefix) ? "end" : "";
    const trend = /提升|上升|增加|增长|升至|升到|\b(?:rose|grew|increased|raised)\b/iu.test(prefix) ? "up"
      : /下降|降低|减少|缩短|降至|降到|\b(?:fell|decreased|dropped|reduced|cut)\b/iu.test(prefix) ? "down" : "";
    return {key, endpoint, trend};
  });
}

/** The core quantity check preserves values and counts, but not their role in a comparison. */
function changedDirection(original: string, answer: string) {
  const claimed = measurements(original);
  if (!claimed.length) return false;
  const reported = measurements(answer);
  return claimed.some(({key, endpoint, trend}) => {
    const matches = reported.filter(item => item.key === key);
    return matches.length > 0 && matches.every(item =>
      (endpoint && item.endpoint && endpoint !== item.endpoint) || (trend && item.trend && trend !== item.trend));
  });
}

/** Compare against this answer only. A missing detail merits a question,
 * never a verdict about the claim or a change to the resume. */
export function resumeReviewChecks(original: string, answer: string) {
  const comparison = verifyGroundedRewrite(original, [answer]);
  const direction = changedDirection(original, answer);
  return {
    scope: comparison.unbackedScope || comparison.unbackedImplementation || comparison.unbackedStrongerClaims || needsRoleCheck(original, answer),
    numbers: comparison.uncitedNumbers.length > 0 || direction,
    direction,
    limits: /尚未|并未|没有|没做|未核实|未验证|不负责|不是我|我没|我只|仅在|只在|只负责|协助|测试环境|预发布|预生产|压测|沙盒|仿真|\b(?:not|never|only|assisted|staging|sandbox|unverified|test environment|load test|[a-z]+n['’]t)\b/i.test(answer),
  };
}
