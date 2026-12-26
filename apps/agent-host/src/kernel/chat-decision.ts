import {
  AgentActionCardSchema, FreeChatReplyDecisionSchema, ResumeShareRequestCardSchema,
  type AgentActionCard, type ChatSkillContext, type FreeChatTask,
} from "@better-me/agent-contracts";
import { CareerTaskError } from "../tasks/evidence.js";
import {
  ChatIntentSchema, ResumeIntentSchema, DeliveryGap, readDeliveryPlan, type ChatCheckpoint, type DeliveryPlan,
} from "./chat-delivery.js";
import { bindResumeScope } from "./resume-map.js";
import { excludesCurrentResume, freeChatActions, requestsVisualArtifact, resumeVisualEvidence } from "./free-chat.js";
import { explicitPresentationKind, ReplyDocumentValidationError } from "./reply-document-acceptance.js";
import { acceptsSelfContainedPresentation, asksForExternalEvidence } from "./presentation-coverage.js";

type Action = AgentActionCard["type"];
type Replan = Extract<ChatCheckpoint, { kind: "chat_replan" }>;

// Editing actions require shared fields. Charts have their own check for
// citable experience statements.
const inputRequirements: Partial<Record<Action, "resumeEditContext">> = {
  resume_refactor_plan: "resumeEditContext",
  resume_proposal: "resumeEditContext",
};

function requestMaterial(task: FreeChatTask, askForAccess: boolean, question: string, explanation?: string): ReturnType<typeof FreeChatReplyDecisionSchema.parse> {
  const original = task.conversation.messages.at(-1)!.content.trim();
  const zh = /\p{Script=Han}/u.test(original);
  if (askForAccess && excludesCurrentResume(task)) {
    // Incompatible explicit source/evidence directives: never grant/request the
    // excluded source or publish a purported evidence-based result.
    return requestMaterial(task,false,zh?"本轮不读取当前简历。请提供可使用的其他原始材料，或改为不依赖个人经历的示例。":"The current résumé is excluded for this turn. Provide another permitted source or request a general example.");
  }
  if (askForAccess && ResumeShareRequestCardSchema.shape.continuePrompt.safeParse(original).success) {
    const reason = zh ? "这项任务需要当前简历的原文。请确认是否共享，再继续处理。" :
      "This task needs your current résumé. Would you like to share it for this request?";
    return FreeChatReplyDecisionSchema.parse({ kind: "reply", content: reason, actions: [{
      type: "resume_share_request", title: zh ? "共享当前简历" : "Share current résumé", reason,
      fieldsSummary: zh ? "当前简历中的个人简介、技能和经历要点" : "Summary, skills and experience in the current résumé",
      continuePrompt: original,
    }] });
  }
  const prompt = askForAccess
    ? (zh ? "请在对话顶部确认简历共享范围，再继续原任务。" : "Review résumé sharing above before continuing the original request.")
    : question || (zh ? "请提供需要处理的原始材料。" : "Please provide the source material for this request.");
  const title = zh ? "还需要一项信息" : "More information needed";
  return FreeChatReplyDecisionSchema.parse({ kind: "reply", content: explanation ?? title, actions: [{
    type: "clarification_bundle", title, questions: [{ id: "material", prompt, allowFreeText: true, canSkip: true }],
  }] });
}

function hasSharedFields(task: FreeChatTask) {
  const context = task.conversation.context?.resumeEditContext;
  return Boolean(context?.profile.headline || context?.experiences.some(exp => exp.claims.length));
}

/** A source-complete declaration is not a résumé-evidence artifact even if a
 * model incorrectly chooses the similarly named visual_artifact action. */
export function isIndependentPresentation(task: FreeChatTask): boolean {
  const latest=task.conversation.messages.at(-1);
  return !task.responseContract && latest?.role==="user" && !latest.requestedAction && !latest.a2ui && !latest.interviewBriefing && !latest.attachments?.length && !latest.references?.length
    && !requestsVisualArtifact(task) && acceptsSelfContainedPresentation(latest.content,explicitPresentationKind(latest.content));
}
function unrelatedPresentationAction(task:FreeChatTask,action:Action|undefined):boolean {
  return isIndependentPresentation(task) && (action==="visual_artifact"||action==="resume_share_request"||action==="a2ui");
}
export function assertIndependentPresentationAction(task:FreeChatTask,action:Action|undefined):void{
  if(!isIndependentPresentation(task) && action && ["visual_artifact","resume_share_request","resume_refactor_plan","resume_proposal"].includes(action) && excludesCurrentResume(task))
    throw new ReplyDocumentValidationError("resume_source_excluded","The current résumé is excluded. Do not request it, read it or produce résumé-backed actions. Use permitted information only.");
  if(unrelatedPresentationAction(task,action))throw new ReplyDocumentValidationError(
    "presentation_requires_reply_document","The supplied presentation data are sufficient. Return a typed ReplyDocument in blocks; visual_artifact is for personal résumé evidence; A2UI is for actual submitted forms, not local simulation controls. Do not request unrelated material.");
}

export function missingVisualSource(task: FreeChatTask) {
  if (isIndependentPresentation(task)) return;
  if (excludesCurrentResume(task)) return requestMaterial(task,true,"");
  if (resumeVisualEvidence(task).length > 0) return;
  if (!task.conversation.context?.resumeEditContext) return requestMaterial(task, true, "");
  const zh = /\p{Script=Han}/u.test(task.conversation.messages.at(-1)!.content);
  return requestMaterial(task, false,
    zh ? "请补充一条可引用的工作或项目经历，再继续生成技能图。"
      : "Add a work or project detail that can be cited, then continue the skills chart.",
    zh ? "当前已共享的简历没有可引用的经历。" : "The shared résumé has no experience details to cite.");
}

/** An inferred interaction format can yield to a missing, verified prerequisite. */
export function acceptResumeShareInterruption(task: FreeChatTask, reply: ReturnType<typeof FreeChatReplyDecisionSchema.parse>, requiredAction?: Action) {
  if (excludesCurrentResume(task) || isIndependentPresentation(task) || requiredAction !== "clarification_bundle" || task.conversation.messages.at(-1)?.requestedAction
    || hasSharedFields(task) || reply.actions?.length !== 1 || reply.actions[0]?.type !== "resume_share_request") return;
  return requestMaterial(task, true, "");
}

export function decideChatStep(task: FreeChatTask, value: unknown, skills: ChatSkillContext, retry?: Replan, allowResumeRead = false) {
  const parsed = allowResumeRead ? ResumeIntentSchema.safeParse(value) : ChatIntentSchema.safeParse(value);
  if (!parsed.success) throw new CareerTaskError("invalid_chat_intent", 422);
  const { operation, question, skills: selected, action, correctionQuote, read, ...spec } = { read: [] as string[], ...parsed.data };
  const visual = requestsVisualArtifact(task);
  const latest = task.conversation.messages.at(-1);
  const requested = latest?.requestedAction ?? (visual ? "visual_artifact" : undefined) ?? retry?.plan.action
    ?? (action === "text" ? undefined : action);
  if (isIndependentPresentation(task)) {
    // Source-complete local display requires no additional inferred form,
    // résumé evidence or skill interview, and does not need a counted prose
    // delivery. Explicit user action requests are excluded by the predicate.
    const explicitlyNamed=selected.filter(id=>latest?.content.toLowerCase().includes(id)&&!skills.loaded.includes(id));
    return { load: skills.canLoad?explicitlyNamed:[], next: { kind:"chat_conversation",turn:task.turn,constraints:{...spec,count:0} } as const };
  }
  if(excludesCurrentResume(task) && !latest?.requestedAction && !visual &&
    (operation==="请求授权当前简历" || operation==="简历诊断" || requested==="resume_share_request" || requested==="visual_artifact" || (requested && inputRequirements[requested]))) {
    if(asksForExternalEvidence(latest?.content??"")) return {reply:requestMaterial(task,true,"")};
    // The model's inferred résumé prerequisite contradicts the user's source
    // scope. Continue without private material, not with a fake permission card.
    return {load:[],next:{kind:"chat_conversation",turn:task.turn,constraints:spec} as const};
  }
  const visualBlocker = requested === "visual_artifact" ? missingVisualSource(task) : undefined;
  if (visualBlocker) return { reply: visualBlocker };
  const required = requested && inputRequirements[requested];
  const askForAccess = requested === "resume_share_request" || (!hasSharedFields(task) && (required || operation === "请求授权当前简历"));
  if (askForAccess || operation === "索取缺失原始资料" || retry?.needsInput) {
    return { reply: requestMaterial(task, Boolean(askForAccess), question) };
  }
  const load = selected.filter(id => !skills.loaded.includes(id));
  if (load.length && !skills.canLoad) throw new CareerTaskError("chat_skill_lookup_unavailable", 422);
  if (!retry && operation === "简历诊断" && !task.conversation.messages.at(-1)?.requestedAction && !visual
      && spec.count <= 3 && spec.languages.length <= 1 && !spec.topics?.length) {
    return { load, next: { kind: "chat_conversation", turn: task.turn, resumeAdvice: true, scope: bindResumeScope(task, read), constraints: spec } as const };
  }
  if (!retry && (requested === "a2ui" || requested === "clarification_bundle" || (!requested && operation === "对话交互"))) {
    return { load, next: { kind: "chat_conversation", turn: task.turn, action: requested, constraints: spec } as const };
  }
  // A correction may change the approach but cannot quietly waive an
  // obligation or turn a rejected deliverable into an unchecked plain reply.
  const correction = retry && correctionQuote && task.conversation.messages.at(-1)?.content.includes(correctionQuote);
  const plan = retry && !correction ? retry.plan : readDeliveryPlan({ kind: "plan_delivery", ...spec, action: requested })!;
  return { load, next: { kind: "chat_delivery", turn: task.turn, state: { plan, feedback: retry?.feedback } } as const };
}

/** Keep output text separate from metadata, source text and action instructions. */
function cardText(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value] : [];
  if (typeof value === "number") return [String(value)];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) =>
    ["type", "title", "id", "targetRef", "newAddition", "evidenceFiles", "trackFit", "originalText", "continuePrompt", "imageUrl", "evidence", "evidenceIds",
      "sectionLabel", "targetSection", "rationale", "ownership", "style", "kind", "metric", "prompt"].includes(key)
      ? [] : cardText(child));
}

function cardEvidence(card: AgentActionCard) {
  if (card.type === "visual_artifact") return [...card.chart.axes.map(axis => axis.label), card.title];
  if (card.type === "resume_refactor_plan" && card.modules.some(row => !row.targetRef && !row.newAddition)) {
    throw new DeliveryGap("unverified_delivery_evidence", "Use an exact shared targetRef for edits. Additions require a unique, shared sourceVerified project ID. Include a shared experienceId only for new_claim.");
  }
  const items = cardText(card);
  if (!items.length) throw new DeliveryGap("invalid_delivery_item", "The card must contain usable content.");
  return items;
}

/** A conversational response can also propose deliverables. Give those the
 * same review as a planned artifact before publishing any part of the reply. */
export function inspectChatCards(task: FreeChatTask, reply: ReturnType<typeof FreeChatReplyDecisionSchema.parse>, criteria?: string[]) {
  for(const card of reply.actions??[])assertIndependentPresentationAction(task,card.type);
  const outputs = reply.actions?.filter(card => card.type !== "clarification_bundle" && card.type !== "resume_share_request" && card.type !== "a2ui");
  if (!outputs?.length) return;
  if (outputs.some(card => card.type === "visual_artifact")) {
    const blocker = missingVisualSource(task);
    if (blocker) return { question: blocker };
  }
  if (!hasSharedFields(task) && outputs.some(card => inputRequirements[card.type])) {
    return { question: requestMaterial(task, true, "") };
  }
  const actions = freeChatActions(task, reply);
  const cards = actions?.filter(card => card.type !== "clarification_bundle" && card.type !== "resume_share_request" && card.type !== "a2ui") ?? [];
  const plan = readDeliveryPlan({ kind: "plan_delivery", action: outputs[0]!.type, count: outputs.length, criteria })!;
  return { review: { plan, items: cards.flatMap(cardEvidence), proposedReply: { ...reply, actions } } };
}

export function readCardDraft(task: FreeChatTask, plan: DeliveryPlan, wire: unknown) {
  assertIndependentPresentationAction(task,plan.action);
  const parsed = AgentActionCardSchema.safeParse(wire);
  if (!parsed.success || parsed.data.type !== plan.action) {
    throw new DeliveryGap("invalid_delivery_draft", "Return the required " + plan.action + " card with all required fields.");
  }
  const card: AgentActionCard | undefined = freeChatActions(task, { kind: "reply", content: "", actions: [parsed.data] })?.[0];
  if (!card) throw new CareerTaskError("invalid_delivery_draft", 422);
  const content = ("title" in card && card.title) || "请查看下方内容。";
  return { proposedReply: { kind: "reply" as const, content, actions: [card] }, items: cardEvidence(card) };
}
