import { ReplyDocumentOrderSchema } from "./reply-document-order.js";
import { ReplyDocumentBlocksSchema } from "./reply-document.js";
import { z } from "zod";
import { AgentReplayOriginSchema, type AgentReplayOrigin } from "./task-replay.js";
import { InventoryProbeRequestSchema, InventoryProbeResultSchema } from "./career-inventory.js";
import { ResumeCandidateResponseContractSchema, ResumeCandidateSourceBindingSchema, validateResumeCandidateBinding } from "./resume-candidate.js";
export * from "./resume-candidate.js";
import { WritingReplySchema, type WritingReply } from "@better-me/core/experience-writing";
import { ResumeProposalTargetSchema } from "./resume-edit-context.js";
import { ProjectUnderstandingSchema, UnderstandingCreateSchema, UnderstandingSessionSchema, UnderstandingTurnSchema, UnderstandingDecisionSchema, type UnderstandingSession } from "./project-understanding.js";
import { AgentActionCardSchema, AgentChatContextSchema, ChatMessageSchema, validChatMaterial } from "./agent-chat.js";
import { JdMatchMaterialSchema, JdMatchResultSchema, JdMatchReviewSchema, JdMatchStructuredSchema } from "./jd-match.js";
import { MemoryMount } from "./task-memory.js";
import { MockInterviewFocusSchema,MockInterviewLanguageSchema,MockInterviewReceiptSchema,MockInterviewTrackSchema } from "./mock-interview.js";
import { CoachPayloadSchema, type CoachGeneration, type CoachRequest } from "./career-coach.js";
import { CoachRequestSchema } from "./career-coach-protocol.js";
import { JdIntakeRequestSchema, JdIntakeResultSchema, type JdIntakeRequest, type JdIntakeResult } from "./jd-intake.js";
import { JdOcrRequestSchema, JdOcrResultSchema, type JdOcrRequest, type JdOcrResult } from "./jd-ocr.js";
import { StudioAnalysisRequestSchema, type StudioAnalysisRequest } from "./studio-analysis.js";
import { StudioCommitteeBudgetRequirementSchema, StudioCommitteeRequestSchema, type StudioCommitteeBudgetRequirement } from "./career-studio.js";
import { GrowthPracticeTaskCreateSchema, GrowthPracticeTaskSchema, type GrowthPracticeTask, type GrowthPracticeTaskCreate } from "./growth-practice.js";
import { CommitteeReportSchema, type CommitteeReport } from "@better-me/core/career-intelligence";
export * from "./studio-analysis.js";
import { CAREER_TASK_DEFAULT_BUDGET, FREE_CHAT_DEFAULT_BUDGET, CareerTaskBudgetSchema, CareerTaskCreateSchema, CareerTaskRunSchema, CareerTaskSchema, CareerTaskEvidenceSchema, CareerTaskEventSchema, CareerTaskStatusSchema, CareerRuntimeBindingSchema, TaskRootLedgerSchema, type TaskLineage, type CareerTask } from "./career-task.js";

const id=z.string().trim().min(1).max(300);
const standaloneContract = z.enum(["resume_replacement_v1", "job_search_comparison_v1", "employer_discovery_v1"]);
const conversationResponseContract = z.union([ResumeCandidateResponseContractSchema, standaloneContract]);
export function isStandaloneTextContract(value?: string): value is z.infer<typeof standaloneContract> {
  return value !== undefined && Object.hasOwn(standaloneContract.enum, value);
}
/** Free conversation has no job/resume placeholders and grants no tools or record writes. */
export const FreeChatTaskCreateSchema=z.object({
  kind:z.literal("free_chat"),workspaceKey:id,objective:z.string().min(1).max(12000),
  parentTaskId:id.optional(),rootScopeKey:id.optional(),
  handoff:z.object({sourceRevision:z.number().int().positive()}).strict().optional(),
  responseContract:conversationResponseContract.optional(),
  candidateSource:ResumeCandidateSourceBindingSchema.optional(),
  conversation:z.object({messages:z.array(ChatMessageSchema).min(1),context:AgentChatContextSchema.optional()}).strict(),
  runtimeBinding:CareerRuntimeBindingSchema,budget:CareerTaskBudgetSchema.default(FREE_CHAT_DEFAULT_BUDGET),consent:z.literal(true),idempotencyKey:z.string().min(8).max(160),
}).strict().superRefine((value,ctx)=>{
  if(!value.conversation.messages.some(message=>message.role==="user"))ctx.addIssue({code:"custom",message:"user message required"});
  if(new Set(value.conversation.messages.map(message=>message.id)).size!==value.conversation.messages.length)ctx.addIssue({code:"custom",message:"duplicate message identity"});
  if(!validChatMaterial(value.conversation))ctx.addIssue({code:"custom",message:"conversation task material budget or image contract exceeded; no bytes are discarded"});
  if (value.conversation.messages.some(message => message.adaptive))
    ctx.addIssue({code:"custom",message:"adaptive views are generated only by the Host"});
  const investigation = value.conversation.context?.investigation;
  const latest = value.conversation.messages.at(-1);
  if (investigation && ((value.runtimeBinding.location !== "local" && !investigation.allowExternalModel) || value.responseContract ||
    latest?.role !== "user" || latest.id !== investigation.messageId || latest.requestedAction || latest.attachments?.length || latest.a2ui)) {
    ctx.addIssue({ code:"custom", message:"investigation requires the current local text turn" });
  }
  if(value.handoff){
    const [message]=value.conversation.messages;
    if(!value.parentTaskId||!value.rootScopeKey||value.responseContract||value.candidateSource||value.conversation.context||value.conversation.messages.length!==1
      ||message?.role!=="user"||!message.content.trim()||message.attachments?.length||message.references?.length||message.actions?.length||message.meta){
      ctx.addIssue({code:"custom",message:"model handoff requires one text-only user turn and an associated source"});
    }
  }
  if(isStandaloneTextContract(value.responseContract)){
    const [first]=value.conversation.messages;
    if(value.conversation.context || value.conversation.messages.length!==1 || first?.role!=="user" || !first.content.trim()
      || first.attachments?.length || first.references?.length || first.actions?.length)
      ctx.addIssue({code:"custom",message:"single-turn response contract requires one standalone text request"});
    if (value.responseContract === "employer_discovery_v1" && (value.parentTaskId || !first ||
        Object.keys(first).some(key => !["id", "role", "content", "createdAt"].includes(key)))) {
      ctx.addIssue({code:"custom",message:"employer discovery accepts a new, plain-text request only"});
    }
  }
  validateResumeCandidateBinding(value,ctx);
});
export type FreeChatTaskCreate=z.input<typeof FreeChatTaskCreateSchema>;
export type FreeChatTaskInput=z.infer<typeof FreeChatTaskCreateSchema>;
export const FreeChatReplyDecisionSchema=z.object({kind:z.literal("reply"),content:z.string().min(1),actions:z.array(AgentActionCardSchema).optional(),blocks:ReplyDocumentBlocksSchema.optional(),documentOrder:ReplyDocumentOrderSchema.optional()}).strict();
const FreeChatVisualArtifactBindingSchema = z.object({ messageId: id, sourceHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const TaskOutputArtifactSchema=z.object({id:z.string().regex(/^out_[a-f0-9]{32}$/),bytes:z.number().int().nonnegative(),hash:z.string().regex(/^[a-f0-9]{64}$/),createdAt:z.string()}).strict();
export type TaskOutputArtifact=z.infer<typeof TaskOutputArtifactSchema>;
export type FreeChatTask=TaskLineage & Pick<CareerTask,"id"|"ownerId"|"workspaceKey"|"objective"|"revision"|"status"|"createdAt"|"updatedAt"|"runtimeBinding"|"budget"|"usage"|"events"|"error"> & {
  kind:"free_chat";responseContract?:z.infer<typeof conversationResponseContract>;candidateSource?:z.infer<typeof ResumeCandidateSourceBindingSchema>;sourceFingerprint:string;conversation:FreeChatTaskInput["conversation"];turn:number;reply?:z.infer<typeof ChatMessageSchema>;partialOutput?:{text:string;finishReason?:string};outputArtifacts?:TaskOutputArtifact[];
  readingPreview?: { turn: number; sourceFingerprint: string; content: string };
  lastVisualArtifact?: z.infer<typeof FreeChatVisualArtifactBindingSchema>;
  handoffHistoryCount?: number;
  contextStartId?: string;
  replay?: AgentReplayOrigin;
};
const conversationTaskRecord=z.object({
  replay: AgentReplayOriginSchema.optional(),
  id,ownerId:id,workspaceKey:id,objective:z.string().min(1).max(12000),revision:z.number().int().positive(),status:CareerTaskStatusSchema,
  rootScopeKey:id.optional(),rootTaskId:id.optional(),parentTaskId:id.optional(),rootLedger:TaskRootLedgerSchema.optional(),
  createdAt:z.string(),updatedAt:z.string(),runtimeBinding:CareerRuntimeBindingSchema,budget:CareerTaskBudgetSchema,
  usage:z.object({modelCalls:z.number().int().nonnegative(),toolCalls:z.number().int().nonnegative(),activeMs:z.number().int().nonnegative()}),
  events:z.array(CareerTaskEventSchema),error:z.string().optional(),
  kind:z.literal("free_chat"),sourceFingerprint:id,conversation:z.object({messages:z.array(ChatMessageSchema),context:AgentChatContextSchema.optional()}).strict(),turn:z.number().int().positive(),reply:ChatMessageSchema.optional(),
  partialOutput:z.object({text:z.string(),finishReason:z.string().optional()}).optional(),
  outputArtifacts:z.array(TaskOutputArtifactSchema).optional(),
});
export const FreeChatTaskSchema:z.ZodType<FreeChatTask,unknown>=conversationTaskRecord.extend({
  readingPreview: z.object({ turn:z.number().int().positive(), sourceFingerprint:id, content:z.string().min(1).max(1000) }).strict().optional(),
  responseContract:conversationResponseContract.optional(),candidateSource:ResumeCandidateSourceBindingSchema.optional(),lastVisualArtifact:FreeChatVisualArtifactBindingSchema.optional(),handoffHistoryCount:z.number().int().nonnegative().optional(),contextStartId:id.optional()}).superRefine(validateResumeCandidateBinding);
export const ExperienceRefinementSchema=z.object({
  source:z.object({targetRef:z.lazy(()=>ResumeProposalTargetSchema),text:z.string(),label:z.string().max(2000),
    quote:z.object({exact:z.string().min(1),prefix:z.string().max(32),suffix:z.string().max(32),start:z.number().int().nonnegative(),end:z.number().int().positive()}).strict().optional(),
  }).strict().superRefine(({text,quote},ctx)=>{if(quote&&(text.slice(quote.start,quote.end)!==quote.exact||quote.end>text.length||quote.end<=quote.start||text.slice(Math.max(0,quote.start-32),quote.start)!==quote.prefix||text.slice(quote.end,quote.end+32)!==quote.suffix))ctx.addIssue({code:"custom",message:"selected source anchor changed"});}),
  projectContext:z.object({sessionId:id,revision:z.number().int().positive(),summaryHash:z.string().min(1),understanding:ProjectUnderstandingSchema}).strict().optional(),
  sharedProjectBackgroundOnly:z.string().optional(),
}).strict();
const refinementConversation=z.object({messages:z.array(ChatMessageSchema).min(1)}).strict();
export const ExperienceRefineTaskCreateSchema=z.object({
  kind:z.literal("experience_refine"),workspaceKey:id,objective:z.string().min(1).max(12000),refinement:ExperienceRefinementSchema,
  parentTaskId:id.optional(),rootScopeKey:id.optional(),
  conversation:refinementConversation,runtimeBinding:CareerRuntimeBindingSchema,budget:CareerTaskBudgetSchema.default(CAREER_TASK_DEFAULT_BUDGET),consent:z.literal(true),
  supplementConfirmed:z.literal(true),idempotencyKey:z.string().min(8).max(160),
}).strict().superRefine((value,ctx)=>{
  if(value.conversation.messages.length!==1||value.conversation.messages[0]?.role!=="user"||value.conversation.messages[0]?.attachments?.length||value.conversation.messages[0]?.references?.length)ctx.addIssue({code:"custom",message:"one exact confirmed supplement required; no implicit attachment grant"});
  if(!validChatMaterial(value.conversation)||JSON.stringify(value.refinement).length>1_000_000)ctx.addIssue({code:"custom",message:"refinement material budget exceeded; no bytes discarded"});
});
export type ExperienceRefineTaskCreate=z.input<typeof ExperienceRefineTaskCreateSchema>;
export type ExperienceRefineTask=Omit<FreeChatTask,"kind"> & {kind:"experience_refine";refinement:z.infer<typeof ExperienceRefinementSchema>;refinementReply?:WritingReply};
export const ExperienceRefineTaskSchema:z.ZodType<ExperienceRefineTask,unknown>=conversationTaskRecord.extend({kind:z.literal("experience_refine"),refinement:ExperienceRefinementSchema,refinementReply:WritingReplySchema.optional()});
export type ConversationTask=FreeChatTask|ExperienceRefineTask;
/** A local-only project draft has no model destination until its first authorized run. */
export const PROJECT_PREPARATION_RUNTIME={id:"project:unbound",label:"未绑定 · 资料准备",location:"unknown" as const};
export const ProjectUnderstandingTaskCreateSchema=z.object({
  preparationFor:z.literal("free_chat").optional(),
  kind:z.literal("project_understanding"),workspaceKey:id,objective:z.string().min(1).max(12000),parentTaskId:id.optional(),rootScopeKey:id.optional(),
  project:UnderstandingCreateSchema.omit({workspaceKey:true}).strict(),runtimeBinding:CareerRuntimeBindingSchema.default(PROJECT_PREPARATION_RUNTIME),
  budget:CareerTaskBudgetSchema.default(CAREER_TASK_DEFAULT_BUDGET),consent:z.literal(true),idempotencyKey:z.string().min(8).max(160),
}).strict();
export type ProjectUnderstandingTaskCreate=z.input<typeof ProjectUnderstandingTaskCreateSchema>;
export type ProjectUnderstandingTask=Omit<FreeChatTask,"kind"|"conversation"|"turn"|"reply"> & {kind:"project_understanding";project:UnderstandingSession};
export const ProjectUnderstandingTaskSchema:z.ZodType<ProjectUnderstandingTask,unknown>=conversationTaskRecord.omit({conversation:true,turn:true,reply:true}).extend({kind:z.literal("project_understanding"),project:UnderstandingSessionSchema});
/** Also covers pre-upgrade project drafts prepared but never dispatched. Once
 * a turn starts, even if its model call fails, its destination remains fixed. */
export function canBindPreparedProject(task:AgentTask):boolean {
  return task.kind==="project_understanding"&&task.status==="ready"&&(
    task.runtimeBinding.id===PROJECT_PREPARATION_RUNTIME.id
    || (task.project.turnCount===0&&task.usage.modelCalls===0&&task.usage.toolCalls===0&&task.usage.activeMs===0)
  );
}
/** Paging is explicit. A manifest handle grants no path and is not itself citable evidence. */
export const ProjectUnderstandingTaskDecisionSchema=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("read"),requests:z.array(z.object({
    grantId:id,operation:z.enum(["list","search","read","read_evidence"]),path:z.string().max(2000).default(""),query:z.string().max(200).optional(),
    startLine:z.number().int().positive().optional(),endLine:z.number().int().positive().optional(),offset:z.number().int().nonnegative().optional(),length:z.number().int().positive().max(4000).optional(),
  }).strict()).min(1).max(8),
    // Advisory investigation focus, not a command or an authorization. Optional
    // for existing providers and persisted read decisions.
    focus:z.object({question:z.string().trim().min(1).max(500),expectedEvidence:z.string().trim().min(1).max(500)}).strict().optional(),
  }).strict(),UnderstandingDecisionSchema.options[1],
]);
export type ProjectUnderstandingTaskDecision=z.infer<typeof ProjectUnderstandingTaskDecisionSchema>;
export const JdMatchTaskCreateSchema=z.object({
  kind:z.literal("jd_match"),workspaceKey:id,objective:z.string().min(1).max(12000),parentTaskId:id.optional(),rootScopeKey:id.optional(),
  matching:JdMatchMaterialSchema,runtimeBinding:CareerRuntimeBindingSchema,budget:CareerTaskBudgetSchema.default(CAREER_TASK_DEFAULT_BUDGET),
  consent:z.literal(true),idempotencyKey:z.string().min(8).max(160),
}).strict();
export type JdMatchTaskCreate=z.input<typeof JdMatchTaskCreateSchema>;
export type JdMatchTask=Omit<FreeChatTask,"kind"|"conversation"|"turn"|"reply"> & {
  kind:"jd_match";matching:z.infer<typeof JdMatchMaterialSchema>;structuredJd:z.infer<typeof JdMatchStructuredSchema>;
  evidence:CareerTask["evidence"];result?:z.infer<typeof JdMatchResultSchema>;review?:z.infer<typeof JdMatchReviewSchema>;
};
export const JdMatchTaskSchema:z.ZodType<JdMatchTask,unknown>=conversationTaskRecord.omit({conversation:true,turn:true,reply:true}).extend({
  kind:z.literal("jd_match"),matching:JdMatchMaterialSchema,structuredJd:JdMatchStructuredSchema,
  evidence:z.array(CareerTaskEvidenceSchema),result:JdMatchResultSchema.optional(),review:JdMatchReviewSchema.optional(),
});
export const MockInterviewTaskCreateSchema=z.object({
  kind:z.literal("mock_interview"),workspaceKey:id,objective:z.string().min(1).max(12000),parentTaskId:id,rootScopeKey:id.optional(),
  parentSourceFingerprint:id,focus:MockInterviewFocusSchema,runtimeBinding:CareerRuntimeBindingSchema,
  // Optional mode; absent means the legacy Chinese technical interview (no default injected, so legacy input hashes are unchanged).
  interviewLanguage:MockInterviewLanguageSchema.optional(),interviewTrack:MockInterviewTrackSchema.optional(),
  budget:CareerTaskBudgetSchema.default(CAREER_TASK_DEFAULT_BUDGET),consent:z.literal(true),idempotencyKey:z.string().min(8).max(160),
}).strict();
export type MockInterviewTaskCreate=z.input<typeof MockInterviewTaskCreateSchema>;
export type MockInterviewTask=Omit<FreeChatTask,"kind"> & {
  memoryMount?: MemoryMount;
  kind:"mock_interview";matching:z.infer<typeof JdMatchMaterialSchema>;evidence:CareerTask["evidence"];
  interview:{focus:z.infer<typeof MockInterviewFocusSchema>;parentSourceFingerprint:string;phase:"interview"|"evaluation";receipt?:z.infer<typeof MockInterviewReceiptSchema>;
    interviewLanguage?:z.infer<typeof MockInterviewLanguageSchema>;interviewTrack?:z.infer<typeof MockInterviewTrackSchema>};
};
export const MockInterviewTaskSchema:z.ZodType<MockInterviewTask,unknown>=conversationTaskRecord.extend({
  memoryMount: MemoryMount.optional(),
  kind:z.literal("mock_interview"),matching:JdMatchMaterialSchema,evidence:z.array(CareerTaskEvidenceSchema),
  interview:z.object({focus:MockInterviewFocusSchema,parentSourceFingerprint:id,phase:z.enum(["interview","evaluation"]),receipt:MockInterviewReceiptSchema.optional(),
    interviewLanguage:MockInterviewLanguageSchema.optional(),interviewTrack:MockInterviewTrackSchema.optional()}).strict(),
});
/** A frozen explicitly authorized coaching operation; no browser inference or writes. */
export const CoachGuidanceTaskCreateSchema=z.object({
  kind:z.literal("career_coach"),workspaceKey:id,objective:z.string().min(1).max(12000),parentTaskId:id.optional(),rootScopeKey:id.optional(),
  request:CoachRequestSchema,runtimeBinding:CareerRuntimeBindingSchema,budget:CareerTaskBudgetSchema.default(CAREER_TASK_DEFAULT_BUDGET),
  consent:z.literal(true),idempotencyKey:z.string().min(8).max(160),
}).strict().superRefine((value,ctx)=>{if(JSON.stringify(value.request).length>1_000_000)ctx.addIssue({code:"custom",message:"coaching material budget exceeded; no bytes discarded"});});
export type CoachGuidanceTaskCreate=z.input<typeof CoachGuidanceTaskCreateSchema>;
export type CoachGuidanceTask=Omit<FreeChatTask,"kind"|"conversation"|"reply"> & {kind:"career_coach";request:CoachRequest;result?:CoachGeneration};
export const CoachGuidanceTaskSchema:z.ZodType<CoachGuidanceTask,unknown>=conversationTaskRecord.omit({conversation:true,reply:true}).extend({
  kind:z.literal("career_coach"),request:CoachRequestSchema,
  result:z.object({payload:CoachPayloadSchema,model:z.object({provider:z.string(),name:z.string(),generatedAt:z.string()}).strict()}).strict().optional(),
});
export const JdIntakeTaskCreateSchema=z.object({
  kind:z.literal("jd_intake"),workspaceKey:id,objective:z.string().min(1).max(12000),parentTaskId:id.optional(),rootScopeKey:id.optional(),
  request:JdIntakeRequestSchema,runtimeBinding:CareerRuntimeBindingSchema,budget:CareerTaskBudgetSchema.default(CAREER_TASK_DEFAULT_BUDGET),
  consent:z.literal(true),idempotencyKey:z.string().min(8).max(160),
}).strict();
export type JdIntakeTaskCreate=z.input<typeof JdIntakeTaskCreateSchema>;
export type JdIntakeTask=Omit<FreeChatTask,"kind"|"conversation"|"reply"> & {kind:"jd_intake";request:JdIntakeRequest;result?:JdIntakeResult};
export const JdIntakeTaskSchema:z.ZodType<JdIntakeTask,unknown>=conversationTaskRecord.omit({conversation:true,reply:true}).extend({kind:z.literal("jd_intake"),request:JdIntakeRequestSchema,result:JdIntakeResultSchema.optional()});
export const JdOcrTaskCreateSchema=z.object({
  kind:z.literal("jd_ocr"),workspaceKey:id,objective:z.string().min(1).max(12000),parentTaskId:id.optional(),rootScopeKey:id.optional(),
  request:JdOcrRequestSchema,runtimeBinding:CareerRuntimeBindingSchema,budget:CareerTaskBudgetSchema.default(CAREER_TASK_DEFAULT_BUDGET),
  consent:z.literal(true),idempotencyKey:z.string().min(8).max(160),
}).strict();
export type JdOcrTaskCreate=z.input<typeof JdOcrTaskCreateSchema>;
export type JdOcrTask=Omit<FreeChatTask,"kind"|"conversation"|"reply"> & {kind:"jd_ocr";request:JdOcrRequest;uploadedImageIds:string[];result?:JdOcrResult};
export const JdOcrTaskSchema:z.ZodType<JdOcrTask,unknown>=conversationTaskRecord.omit({conversation:true,reply:true}).extend({kind:z.literal("jd_ocr"),request:JdOcrRequestSchema,uploadedImageIds:z.array(z.string().regex(/^img_[a-f0-9]{32}$/)).max(6),result:JdOcrResultSchema.optional()});
export const StudioAnalysisTaskCreateSchema=z.object({
  kind:z.literal("studio_analysis"),workspaceKey:id,objective:z.string().min(1).max(12000),parentTaskId:id.optional(),rootScopeKey:id,
  request:StudioAnalysisRequestSchema,runtimeBinding:CareerRuntimeBindingSchema,budget:CareerTaskBudgetSchema.default(CAREER_TASK_DEFAULT_BUDGET),
  consent:z.literal(true),idempotencyKey:z.string().min(8).max(160),
}).strict();
export type StudioAnalysisTaskCreate=z.input<typeof StudioAnalysisTaskCreateSchema>;
export type StudioAnalysisTask=Omit<FreeChatTask,"kind"|"conversation"|"reply"> & {kind:"studio_analysis";request:StudioAnalysisRequest;result?:{output:Record<string,unknown>;contextId:string;inputHash:string;runtime:StudioAnalysisRequest["runtime"];adopted:false}};
export const StudioAnalysisTaskSchema:z.ZodType<StudioAnalysisTask,unknown>=conversationTaskRecord.omit({conversation:true,reply:true}).extend({kind:z.literal("studio_analysis"),request:StudioAnalysisRequestSchema,
  result:z.object({output:z.record(z.string(), z.unknown()),contextId:z.string(),inputHash:z.string(),runtime:StudioAnalysisRequestSchema.shape.runtime,adopted:z.literal(false)}).strict().optional()});
export const StudioCommitteeTaskCreateSchema=StudioAnalysisTaskCreateSchema.extend({kind:z.literal("studio_committee"),request:StudioCommitteeRequestSchema});
export type StudioCommitteeTaskCreate=z.input<typeof StudioCommitteeTaskCreateSchema>;
export type StudioCommitteeTask=Omit<StudioAnalysisTask,"kind"|"request"|"result"> & {kind:"studio_committee";request:z.infer<typeof StudioCommitteeRequestSchema>;result?:CommitteeReport;budgetRequirement?:StudioCommitteeBudgetRequirement};
export const StudioCommitteeTaskSchema:z.ZodType<StudioCommitteeTask,unknown>=conversationTaskRecord.omit({conversation:true,reply:true}).extend({
  kind:z.literal("studio_committee"),request:StudioCommitteeRequestSchema,result:CommitteeReportSchema.optional(),budgetRequirement:StudioCommitteeBudgetRequirementSchema.optional(),
});
export const InventoryTaskCreateSchema=JdIntakeTaskCreateSchema.extend({kind:z.literal("career_inventory"),request:InventoryProbeRequestSchema});
export type InventoryTaskCreate=z.input<typeof InventoryTaskCreateSchema>;
export type InventoryTask=Omit<JdIntakeTask,"kind"|"request"|"result"> & {kind:"career_inventory";request:z.infer<typeof InventoryProbeRequestSchema>;result?:z.infer<typeof InventoryProbeResultSchema>};
export const InventoryTaskSchema:z.ZodType<InventoryTask,unknown>=conversationTaskRecord.omit({conversation:true,reply:true}).extend({kind:z.literal("career_inventory"),request:InventoryProbeRequestSchema,result:InventoryProbeResultSchema.optional()});
export type AgentTask=CareerTask|ConversationTask|ProjectUnderstandingTask|JdMatchTask|MockInterviewTask|CoachGuidanceTask|JdIntakeTask|JdOcrTask|StudioAnalysisTask|StudioCommitteeTask|GrowthPracticeTask|InventoryTask;
export type AgentTaskCreate=import("./career-task.js").CareerTaskCreate|FreeChatTaskCreate|ExperienceRefineTaskCreate|ProjectUnderstandingTaskCreate|JdMatchTaskCreate|MockInterviewTaskCreate|CoachGuidanceTaskCreate|JdIntakeTaskCreate|JdOcrTaskCreate|StudioAnalysisTaskCreate|StudioCommitteeTaskCreate|GrowthPracticeTaskCreate|InventoryTaskCreate;
export const AgentTaskSchema=z.union([CareerTaskSchema,FreeChatTaskSchema,ExperienceRefineTaskSchema,ProjectUnderstandingTaskSchema,JdMatchTaskSchema,MockInterviewTaskSchema,CoachGuidanceTaskSchema,JdIntakeTaskSchema,JdOcrTaskSchema,StudioAnalysisTaskSchema,StudioCommitteeTaskSchema,GrowthPracticeTaskSchema,InventoryTaskSchema]);

export const AGENT_TASK_SUMMARY_LIMIT = 6;
export const AGENT_TASK_STAGE_SUMMARY_LIMIT = 3;
const AgentTaskSummarySchema = z.object({
  id,
  kind: z.enum(["resume_tailor", "free_chat", "experience_refine", "project_understanding", "jd_match",
    "mock_interview", "career_coach", "jd_intake", "jd_ocr", "studio_analysis", "studio_committee",
    "growth_practice", "career_inventory"] satisfies NonNullable<AgentTask["kind"]>[]),
  status: CareerTaskStatusSchema,
  title: z.string().max(160),
  updatedAt: z.string(),
}).strict();
export type AgentTaskSummary = z.infer<typeof AgentTaskSummarySchema>;
export const AgentRunPageSchema = z.object({
  ownerId: id,
  total: z.number().int().nonnegative(),
  tasks: z.array(AgentTaskSummarySchema).max(100),
}).strict();
export const AgentTaskListSummarySchema = z.object({
  ownerId: id,
  totalTasks: z.number().int().nonnegative(),
  runningCount: z.number().int().nonnegative(),
  readyCount: z.number().int().nonnegative(),
  awaitingCount: z.number().int().nonnegative(),
  completedCount: z.number().int().nonnegative(),
  pausedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  tasks: z.array(AgentTaskSummarySchema).max(AGENT_TASK_SUMMARY_LIMIT),
  // Bound recent results per kind, including kinds absent from the global top six.
  recentByKind: z.array(AgentTaskSummarySchema).max(AgentTaskSummarySchema.shape.kind.options.length * AGENT_TASK_STAGE_SUMMARY_LIMIT),
}).strict();
export type AgentTaskListSummary = z.infer<typeof AgentTaskListSummarySchema>;

export const AgentTaskCreateSchema=z.union([CareerTaskCreateSchema,FreeChatTaskCreateSchema,ExperienceRefineTaskCreateSchema,ProjectUnderstandingTaskCreateSchema,JdMatchTaskCreateSchema,MockInterviewTaskCreateSchema,CoachGuidanceTaskCreateSchema,JdIntakeTaskCreateSchema,JdOcrTaskCreateSchema,StudioAnalysisTaskCreateSchema,StudioCommitteeTaskCreateSchema,GrowthPracticeTaskCreateSchema,InventoryTaskCreateSchema]);
export const AgentTaskRunSchema=CareerTaskRunSchema.extend({
  message:ChatMessageSchema.refine(message=>!message.adaptive, "Only Host replies carry adaptive views").optional(),
  contextUpdate:z.union([AgentChatContextSchema,z.null()]).optional(),
  supplementConfirmed:z.literal(true).optional(),
  projectTurn:UnderstandingTurnSchema.optional(),
  interviewAction:z.enum(["answer","finish"]).optional(),
}).strict();
export function isCareerTask(task:AgentTask):task is CareerTask{return !task.kind || task.kind==="resume_tailor";}
export function isConversationTask(task:AgentTask):task is ConversationTask{return task.kind==="free_chat"||task.kind==="experience_refine";}
export function agentTaskSourceFingerprint(task:AgentTask){return isCareerTask(task)?task.resume.sourceFingerprint:task.sourceFingerprint;}

/** Accept a new user message on this thread without replaying the stopped turn. */
export function canContinueStoppedFreeChat(task: FreeChatTask): boolean {
  if (task.responseContract) return false;
  const latest = task.conversation.messages.at(-1);
  const rejectedSurface = task.error === "invalid_plain_chat_reply" && latest?.role === "user" && latest.adaptiveUi === true;
  return task.status === "paused" || task.status === "interrupted" ||
    (task.status === "failed" && (rejectedSurface || task.error === "chat_delivery_retry_exhausted" || task.error === "decision_repair_exhausted"));
}
