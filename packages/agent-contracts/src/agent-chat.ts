import { AdaptiveBlocksSchema } from "./adaptive-surface.js";
import { ReplyDocumentOrderSchema, ReplyDocumentFailureSchema } from "./reply-document-order.js";
import { ReplyDocumentBlocksSchema } from "./reply-document.js";
import { InteractiveUiModeSchema } from "./ui-catalog-registry.js";
import { A2uiCardSchema, A2uiSubmissionSchema, validA2uiSubmission } from "./a2ui.js";
import { z } from "zod";
import { InterviewBriefingRefSchema } from "./interview-scripts.js";
import { AgentExecutionEffortSchema, AgentExecutionSummarySchema, ConversationRunTraceSchema } from "./agent-execution-stream.js";
import { FactOwnershipLevelSchema, ResumeEditContextSchema, ResumeProposalTargetSchema, type ResumeEditContext, type ResumeProposalTarget } from "./resume-edit-context.js";
const target:z.ZodType<ResumeProposalTarget>=z.lazy(()=>ResumeProposalTargetSchema);
const editContext:z.ZodType<ResumeEditContext>=z.lazy(()=>ResumeEditContextSchema);

const HttpUrlSchema = z.string().url().refine((value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}, "URL must use http: or https:");

const SafeBadgeImageUrlSchema = z.string().refine((value) => {
  if (/^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(value)) return true;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}, "imageUrl must use http:, https:, or a safe raster data:image/ URL");

export const ClarificationOptionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(240),
}).strict();
export type ClarificationOption = z.infer<typeof ClarificationOptionSchema>;

export const ClarificationQuestionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  prompt: z.string().trim().min(1).max(500),
  whyItMatters: z.string().trim().max(360).optional(),
  recommendedOptionId: z.string().trim().min(1).max(64).optional(),
  selection: z.enum(["single", "multiple"]).default("single"),
  options: z.array(ClarificationOptionSchema).max(8).default([]),
  allowFreeText: z.boolean().default(true),
  placeholder: z.string().trim().max(240).optional(),
  canSkip: z.boolean().default(true),
}).strict();
export type ClarificationQuestion = z.infer<typeof ClarificationQuestionSchema>;

export const NextStepItemSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(320).optional(),
  prompt: z.string().trim().min(1).max(1600),
}).strict();
export type NextStepItem = z.infer<typeof NextStepItemSchema>;

export const StrategyBriefingAnchorSchema = z.object({
  label: z.string().trim().min(1).max(80),
  value: z.string().trim().min(1).max(80),
  detail: z.string().trim().max(280),
}).strict();
export type StrategyBriefingAnchor = z.infer<typeof StrategyBriefingAnchorSchema>;

export const StrategyBilingualScriptSchema = z.object({
  scenario: z.string().trim().min(1).max(140),
  en: z.string().trim().min(1).max(1000),
  zh: z.string().trim().min(1).max(800),
  note: z.string().trim().max(280).optional(),
}).strict();
export type StrategyBilingualScript = z.infer<typeof StrategyBilingualScriptSchema>;

export const StrategyPathTierSchema = z.object({
  tier: z.string().trim().min(1).max(120),
  targetProfile: z.string().trim().min(1).max(360),
  salaryRange: z.string().trim().min(1).max(80),
  workMode: z.string().trim().min(1).max(240),
  tactic: z.string().trim().min(1).max(360),
}).strict();
export type StrategyPathTier = z.infer<typeof StrategyPathTierSchema>;

export const StrategyResumeRefactorItemSchema = z.object({
  section: z.string().trim().min(1).max(120),
  issue: z.string().trim().min(1).max(360),
  action: z.string().trim().min(1).max(480),
}).strict();
export type StrategyResumeRefactorItem = z.infer<typeof StrategyResumeRefactorItemSchema>;

export const StrategyPhaseItemSchema = z.object({
  window: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(140),
  actions: z.string().trim().min(1).max(400),
  gate: z.string().trim().max(280).optional(),
}).strict();
export type StrategyPhaseItem = z.infer<typeof StrategyPhaseItemSchema>;

export const StrategyBriefingCardSchema = z.object({
  type: z.literal("strategy_briefing"),
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(320).optional(),
  executiveSummary: z.string().trim().min(1).max(900),
  anchors: z.array(StrategyBriefingAnchorSchema).min(1).max(4),
  riskChecklist: z.array(z.string().trim().min(1).max(360)).max(6).default([]),
  bilingualScripts: z.array(StrategyBilingualScriptSchema).max(64).default([]),
  pathMatrix: z.array(StrategyPathTierSchema).max(5).default([]),
  resumeRefactor: z.array(StrategyResumeRefactorItemSchema).max(8).default([]),
  phases: z.array(StrategyPhaseItemSchema).max(6).default([]),
});
export type StrategyBriefingCard = z.infer<typeof StrategyBriefingCardSchema>;

export const CompanionInterviewNoteSchema = z.object({
  zh: z.string().trim().min(1).max(1600),
  en: z.string().trim().max(1600).optional(),
}).strict();
export type CompanionInterviewNote = z.infer<typeof CompanionInterviewNoteSchema>;

export const HarvestedEngineeringSignalCategorySchema = z.enum([
  "idempotency_conflict",
  "retry_recovery",
  "scheduling_pathfinding",
  "industrial_protocol",
  "ai_diagnostic_fallback",
  "field_tooling_simulation",
  "local_first_persistence",
  "observability_audit",
]);
export type HarvestedEngineeringSignalCategory = z.infer<typeof HarvestedEngineeringSignalCategorySchema>;

export const HarvestedEngineeringSignalSchema = z.object({
  category: HarvestedEngineeringSignalCategorySchema,
  label: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(280),
  evidenceFiles: z.array(z.string().trim().min(1).max(180)).max(6).default([]),
}).strict();
export type HarvestedEngineeringSignal = z.infer<typeof HarvestedEngineeringSignalSchema>;

export const HarvestedGitActivitySchema = z.object({
  firstCommitDate: z.string().trim().max(32).optional(),
  lastCommitDate: z.string().trim().max(32).optional(),
  commitCount: z.number().int().nonnegative().optional(),
  hasUncommittedChanges: z.boolean().optional(),
}).strict();
export type HarvestedGitActivity = z.infer<typeof HarvestedGitActivitySchema>;

export const HarvestedTestEvidenceSchema = z.object({
  testFileCount: z.number().int().nonnegative(),
  testCaseCount: z.number().int().nonnegative(),
  frameworks: z.array(z.string().trim().min(1).max(60)).max(8).default([]),
  benchmarkSignals: z.array(z.string().trim().min(1).max(200)).max(6).default([]),
}).strict();
export type HarvestedTestEvidence = z.infer<typeof HarvestedTestEvidenceSchema>;

export const HarvestedProjectEvidenceSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(160),
  relativePath: z.string().trim().min(1).max(260),
  detectedStack: z.array(z.string().trim().min(1).max(80)).max(24).default([]),
  readmeSummary: z.string().trim().max(600).optional(),
  publicRepoUrl: HttpUrlSchema.optional(),
  ownershipHint: FactOwnershipLevelSchema.optional(),
  sourceVerified: z.boolean().optional(),
  sourceFileCount: z.number().int().nonnegative().optional(),
  languageBreakdown: z.record(z.string().trim().min(1).max(40), z.number().int().nonnegative()).optional(),
  gitActivity: HarvestedGitActivitySchema.optional(),
  testEvidence: HarvestedTestEvidenceSchema.optional(),
  engineeringSignals: z.array(HarvestedEngineeringSignalSchema).max(10).optional(),
  domainTags: z.array(z.string().trim().min(1).max(60)).max(8).optional(),
  depthScore: z.number().int().nonnegative().max(100).optional(),
}).strict();
export type HarvestedProjectEvidence = z.infer<typeof HarvestedProjectEvidenceSchema>;

export const ResumeRefactorTrackTagSchema = z.enum(["industrial", "general-fullstack", "ai-application"]);
export type ResumeRefactorTrackTag = z.infer<typeof ResumeRefactorTrackTagSchema>;

export const ResumeRefactorNewAdditionSchema = z.object({
  kind: z.enum(["new_project", "new_claim"]),
  sourceProjectId: z.string().trim().min(1).max(120),
  experienceId: z.string().trim().min(1).max(160).optional(),
  projectTitleZh: z.string().trim().min(1).max(200).optional(),
  projectTitleEn: z.string().trim().max(200).optional(),
  roleTitleZh: z.string().trim().max(160).optional(),
  roleTitleEn: z.string().trim().max(160).optional(),
  periodStart: z.string().trim().max(32).optional(),
  periodEnd: z.string().trim().max(32).optional(),
  techStack: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  simulationOnly: z.boolean().optional(),
}).strict();
export type ResumeRefactorNewAddition = z.infer<typeof ResumeRefactorNewAdditionSchema>;

export const ResumeRefactorModuleItemSchema = z.object({
  id: z.string().trim().min(1).max(80),
  sectionLabel: z.string().trim().min(1).max(160),
  targetRef: target.optional(),
  newAddition: ResumeRefactorNewAdditionSchema.optional(),
  originalText: z.string().max(12_000).optional(),
  proposedZh: z.string().trim().min(1).max(12_000),
  proposedEn: z.string().trim().max(12_000).optional(),
  ownership: FactOwnershipLevelSchema.optional(),
  rationale: z.string().trim().min(1).max(600),
  companionInterviewNote: CompanionInterviewNoteSchema.optional(),
  evidenceFiles: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  trackFit: z.array(ResumeRefactorTrackTagSchema).max(3).optional(),
}).strict();
export type ResumeRefactorModuleItem = z.infer<typeof ResumeRefactorModuleItemSchema>;

export const ResumeRefactorPlanCardSchema = z.object({
  type: z.literal("resume_refactor_plan"),
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(320).optional(),
  targetPageBudget: z.number().int().min(1).max(4).default(2),
  headlineProposal: z.object({
    originalText: z.string().max(1000).optional(),
    zh: z.string().trim().min(1).max(400),
    en: z.string().trim().max(400).optional(),
    rationale: z.string().trim().max(400),
  }).strict().optional(),
  modules: z.array(ResumeRefactorModuleItemSchema).min(1).max(24),
});
export type ResumeRefactorPlanCard = z.infer<typeof ResumeRefactorPlanCardSchema>;

export const ResumeShareRequestCardSchema = z.object({
  type: z.literal("resume_share_request"),
  title: z.string().trim().min(1).max(160),
  reason: z.string().trim().min(1).max(500),
  fieldsSummary: z.string().trim().max(320).optional(),
  continuePrompt: z.string().trim().min(1).max(800),
});
export type ResumeShareRequestCard = z.infer<typeof ResumeShareRequestCardSchema>;

const VisualEvidenceIdSchema = z.string().regex(/^r[1-9]\d{0,4}$/);
const VisualEvidenceAxisSchema = z.object({
  label: z.string().trim().min(1).max(64),
  evidenceIds: z.array(VisualEvidenceIdSchema).min(1).max(8),
}).strict();
const VisualArtifactEvidenceSchema = z.object({
  id: VisualEvidenceIdSchema,
  label: z.string().min(1).max(160),
  text: z.string().min(1).max(1200),
}).strict();

/** Local render parameters. HTML, scripts, external resources and model-assigned scores are outside this contract. */
export const VisualArtifactCardSchema = z.object({
  type: z.literal("visual_artifact"),
  title: z.string().trim().min(1).max(120),
  chart: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("radar"), metric: z.literal("resume_evidence_count"), axes: z.array(VisualEvidenceAxisSchema).min(3).max(8) }).strict(),
    z.object({ kind: z.literal("bar"), metric: z.literal("resume_evidence_count"), axes: z.array(VisualEvidenceAxisSchema).min(1).max(8) }).strict(),
  ]),
  /** The Host rebuilds these references from the authorized source. */
  evidence: z.array(VisualArtifactEvidenceSchema).min(1).max(24).optional(),
}).strict();
export type VisualArtifactCard = z.infer<typeof VisualArtifactCardSchema>;

/** Shared data contract. Cards are proposals, never permission to execute an effect. */
export const AgentActionCardSchema = z.discriminatedUnion("type", [
  z.object({ type:z.literal("company_card"), companyName:z.string(), ownership:z.string().optional(), jurisdiction:z.string().optional(), summary:z.string(), verified:z.boolean().default(false), officialUrl:HttpUrlSchema.optional() }),
  z.object({ type:z.literal("resume_proposal"), targetSection:z.string(), originalText:z.string().optional(), proposedText:z.string(), rationale:z.string(), targetRef:target.optional(), ownership:FactOwnershipLevelSchema.optional(), companionInterviewNote:CompanionInterviewNoteSchema.optional() }),
  z.object({ type:z.literal("job_match"), jobId:z.string().optional(), title:z.string(), company:z.string(), salary:z.string().optional(), location:z.string().optional(), highlight:z.string() }),
  z.object({ type:z.literal("interview_defense"), gapItem:z.string(), strategy:z.string(), sampleAnswer:z.string() }),
  z.object({ type:z.literal("badge_3d"), title:z.string(), highlight:z.string(), style:z.enum(["quantum_prism","cyber_neon","sunset_solitude"]).default("quantum_prism"), imageUrl:SafeBadgeImageUrlSchema.optional(), renderDurationMs:z.number().optional(), rationale:z.string().optional() }),
  z.object({ type:z.literal("clarification_bundle"), title:z.string().trim().min(1).max(160), summary:z.string().trim().max(500).optional(), questions:z.array(ClarificationQuestionSchema).min(1).max(5), submitLabel:z.string().trim().max(80).optional() }),
  z.object({ type:z.literal("next_steps"), title:z.string().trim().max(160).optional(), items:z.array(NextStepItemSchema).min(1).max(4) }),
  StrategyBriefingCardSchema,
  ResumeRefactorPlanCardSchema,
  ResumeShareRequestCardSchema,
  VisualArtifactCardSchema,
  A2uiCardSchema,
]);
export type AgentActionCard = z.infer<typeof AgentActionCardSchema>;
export const AgentActionTypeSchema = z.enum(AgentActionCardSchema.options.map(card => card.shape.type.value));
export const AgentMessageReasoningEffortSchema = AgentExecutionEffortSchema;
export type AgentMessageReasoningEffort = z.infer<typeof AgentMessageReasoningEffortSchema>;
export const AgentMessageMetaSchema = z.object({
  // Local source-derived replies are display history, never implicit future model input.
  localInvestigation: z.literal(true).optional(),
  provider:z.enum(["openai-compatible","gemini","ollama","antigravity","custom"]), providerLabel:z.string().optional(), model:z.string().min(1),
  // Describe the relationship only. Protocol labels, slot IDs and provider
  // session information are never copied into the persisted transcript.
  modelReport:z.enum(["matched","different","conflicting","invalid","not_reported","unverified"]).optional(),
  source:z.enum(["agent-host","browser-direct"]), status:z.enum(["ready","fallback","error","truncated"]),
  completeness:z.enum(["complete","partial","truncated","empty"]).optional(), observedAt:z.string().datetime().optional(), finishReason:z.string().optional(), warning:z.string().optional(),
  taskId:z.string().regex(/^ct_[a-f0-9]{32}$/).optional(),
  effort:AgentMessageReasoningEffortSchema.optional(),
  durationMs:z.number().nonnegative().optional(),
  executionSummary:AgentExecutionSummarySchema.optional(),
  runTrace:ConversationRunTraceSchema.optional(),
});
export type AgentMessageMeta = z.infer<typeof AgentMessageMetaSchema>;
export const AssistantTextReferenceSchema = z.object({
  type: z.literal("assistant_text"),
  messageId: z.string().regex(/\S/),
  text: z.string().regex(/\S/),
  sourceLabel: z.string().regex(/\S/).max(200),
  textOffset: z.number().int().nonnegative().optional(),
  comment: z.string().optional(),
}).strict();
export const ChatReferenceSchema = z.discriminatedUnion("type", [
  z.object({ type:z.literal("resume_text"), text:z.string().min(1), sourceLabel:z.string().min(1).max(200) }),
  AssistantTextReferenceSchema,
]);
export type ChatReference = z.infer<typeof ChatReferenceSchema>;
export type AssistantTextReference = Extract<ChatReference, { type: "assistant_text" }>;

export const ChatMessageSchema = z.object({
  adaptiveUi: z.literal(true).optional(),
  adaptive: AdaptiveBlocksSchema.optional(),
  id:z.string(), role:z.enum(["user","assistant","system"]), content:z.string(),
  attachments:z.array(z.object({ name:z.string().min(1).max(160), mimeType:z.string().regex(/^image\/(png|jpeg|webp)$/i).max(120), dataUrl:z.string().regex(/^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i).max(8_000_000) })).max(3).optional(),
  references:z.array(ChatReferenceSchema).max(5).optional(),
  interviewBriefing: InterviewBriefingRefSchema.optional(),
  // An output requested by a trusted UI affordance is a constraint, never a grant.
  requestedAction: AgentActionTypeSchema.optional(),
  // Optional user UI preference selected in the composer ("auto" | "interactive" | "text").
  uiMode: InteractiveUiModeSchema.optional(),
  a2ui: A2uiSubmissionSchema.optional(),
  actions:z.array(AgentActionCardSchema).optional(), blocks:ReplyDocumentBlocksSchema.optional(),documentOrder:ReplyDocumentOrderSchema.optional(),documentFailure:ReplyDocumentFailureSchema.optional(), meta:AgentMessageMetaSchema.optional(), createdAt:z.string().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export const ChatInvestigationSchema = z.object({
  // A turn-bound permission for pure computation on selected excerpts only.
  allowComputation: z.literal(true).optional(),
  // Explicit single-turn user opt-in allowing a non-local runtimeBinding to read sanitized excerpts of selected folders.
  allowExternalModel: z.literal(true).optional(),
  messageId: z.string().min(1).max(300),
  projects: z.array(z.object({
    sessionId: z.string().regex(/^ct_[a-f0-9]{32}$/),
    revision: z.number().int().positive(),
    grantIds: z.array(z.string().min(1).max(300)).min(1).max(12),
  }).strict()).min(1).max(12),
}).strict();
export const AgentChatContextSchema = z.object({
  investigation: ChatInvestigationSchema.optional(),
  currentJob:z.object({ title:z.string().optional(), company:z.string().optional(), location:z.string().optional(), description:z.string().optional() }).optional(),
  resumeSummary:z.object({ displayName:z.string().optional(), headline:z.string().optional(), skills:z.array(z.string()).optional(), recentExperience:z.string().optional() }).optional(),
  selectedText:z.string().optional(), resumeEditContext:editContext.optional(),
  sharedMemory:z.string().optional(),
  harvestedProjects:z.array(HarvestedProjectEvidenceSchema).max(24).optional(),
  workspaceSignals:z.object({
    referenceDate:z.string().max(32).optional(),
    localMarketNote:z.string().max(600).optional(),
  }).optional(),
});
export type AgentChatContext = z.infer<typeof AgentChatContextSchema>;

/** Keep the exact image payloads out of the text JSON only when transported as image parts. */
export function chatTextMaterial(value:{messages:ChatMessage[];context?:AgentChatContext}){
  return {...value,messages:value.messages.map(({adaptive:_surface, adaptiveUi:_capability, documentOrder: _order, documentFailure: _failure, ...message})=>({...message,attachments:message.attachments?.map(({name,mimeType})=>({name,mimeType}))}))};
}
export function validChatMaterial(value:{messages:ChatMessage[];context?:AgentChatContext}){
  // A selection comes from rendered Markdown. Bind its source by ID, but never
  // treat client-provided text or its label as verified evidence.
  const priorReplies = new Map<string, ChatMessage>();
  for (const [index, message] of value.messages.entries()) {
    if (message.a2ui && (message.role !== "user" || message.content !== "A2UI" || !validA2uiSubmission(value.messages[index - 1], message.a2ui))) return false;
    if (message.requestedAction && message.role !== "user") return false;
    if (message.adaptive && (message.role !== "assistant" || message.meta?.source !== "agent-host" || !message.meta.taskId || message.meta.status !== "ready" || message.actions?.length || message.blocks?.length)) return false;
    if ((message.uiMode || message.adaptiveUi) && message.role !== "user") return false;
    if (message.references?.some(reference => reference.type === "assistant_text"
      && (message.role !== "user" || !priorReplies.has(reference.messageId)))) return false;
    if (message.interviewBriefing) {
      const { messageId, actionIndex } = message.interviewBriefing;
      if (message.role !== "user" || !message.content.trim()
        || priorReplies.get(messageId)?.actions?.[actionIndex]?.type !== "strategy_briefing") return false;
    }
    if (message.role === "assistant") priorReplies.set(message.id, message);
  }
  const images=value.messages.flatMap(message=>message.attachments??[]);
  return JSON.stringify(chatTextMaterial(value)).length<=1_000_000
    && images.reduce((sum,image)=>sum+image.dataUrl.length,0)<=6_000_000
    && new TextEncoder().encode(JSON.stringify(value)).byteLength<=7*1024*1024
    && value.messages.every(message=>!message.attachments?.length||message.role==="user")
    && images.every(image=>image.dataUrl.toLowerCase().startsWith(`data:${image.mimeType.toLowerCase()};base64,`));
}
