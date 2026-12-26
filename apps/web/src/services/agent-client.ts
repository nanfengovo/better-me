import { addsUnsupportedJobTool, canCiteJdMaterial, decomposeJdText, type LlmConfig } from "@better-me/core";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { agentOrigin, ownedFetch as fetch, captureIdentity } from "../lib/identity";
import type { UiTranslator } from "../lib/ui-preferences";
import { isPlaceholderScript } from "@better-me/agent-contracts";
import type {
  AgentChatContext,
  AgentExecutionEvent,
  AgentExecutionSummary,
  AgentMessageReasoningEffort,
  ChatReference,
  CompanionInterviewNote,
  ConversationRunTrace,
  FactOwnershipLevel,
  FreeChatTask,
  HarvestedProjectEvidence,
  InterviewBriefingRef,
  JdMatchTask,
  JdMatchMaterial,
  ResumeEditContext,
  ResumeProposalTarget,
  ResumeRefactorModuleItem,
  ResumeRefactorPlanCard,
  StrategyBilingualScript,
  StrategyBriefingAnchor,
  StrategyPathTier,
  StrategyPhaseItem,
  StrategyResumeRefactorItem,
  TaskAgUiProjection,
  RuntimeAgentInfo,
  VisualArtifactCard,
} from "@better-me/agent-contracts";
import { bindRefactorProject, refactorProject, type RefactorBinding } from "../lib/refactor-plan-source";
import { findResumeContextSource } from "../lib/resume-agent-context";
import { formatNativeSelectionLabel } from "../lib/agent-task-runtime";
import { createFreeChatTaskClient, defaultFreeChatTaskClient } from "./free-chat-task-client";
import { understandingModelRuntime, type UnderstandingRuntime } from "./understanding-client";
import { createJdMatchTaskClient,defaultJdMatchTaskClient } from "./jd-match-task-client";
import { AgentTaskClientError } from "./agent-task-transport";
import { buildProbeCacheKey, invalidateProbeCache, runDedupedProbe } from "./probe-cache";

export interface MatchProposal {
  id: string;
  jdItem: string;
  evidenceType: "verified" | "claimed" | "gap";
  profileEntryId?: string;
  suggestion: string;
  rationale: string;
  evidenceIds?:string[];
}

export type ProposalDecision =
  | { status: "accepted" }
  | { status: "rejected"; reason?: string }
  | { status: "edited"; editedSuggestion: string };

export interface StructuredJd {
  title: string;
  company: string;
  location: string;
  requirements: string[];
  responsibilities?: string[];
  qualifications?: string[];
  preferences: string[];
  compensationRaw: string | null;
  techStack: string[];
}

export interface ClarificationOption {
  id: string;
  label: string;
}

export interface ClarificationQuestion {
  id: string;
  prompt: string;
  whyItMatters?: string;
  recommendedOptionId?: string;
  selection: "single" | "multiple";
  options: ClarificationOption[];
  allowFreeText: boolean;
  placeholder?: string;
  canSkip: boolean;
}

export interface NextStepItem {
  id: string;
  label: string;
  description?: string;
  prompt: string;
}

export type BoundResumeRefactorModuleItem = ResumeRefactorModuleItem & {
  sourceVerified?: boolean;
  sourceIssue?: "missing_target" | "not_shared" | "original_mismatch";
};

export type ResumeRefactorPlanViewData = Omit<ResumeRefactorPlanCard, "type" | "modules"> & {
  refactorBinding?: RefactorBinding;
  modules: BoundResumeRefactorModuleItem[];
};

export interface AgentActionCard {
  type: "company_card" | "resume_proposal" | "job_match" | "interview_defense" | "badge_3d" | "clarification_bundle" | "next_steps" | "strategy_briefing" | "resume_refactor_plan" | "resume_share_request" | "visual_artifact" | "a2ui";
  messages?: import("@better-me/agent-contracts").A2uiCard["messages"];
  chart?: VisualArtifactCard["chart"];
  evidence?: VisualArtifactCard["evidence"];
  companyName?: string;
  ownership?: string;
  claimOwnership?: FactOwnershipLevel;
  companionInterviewNote?: CompanionInterviewNote;
  jurisdiction?: string;
  summary?: string;
  verified?: boolean;
  officialUrl?: string;
  targetSection?: string;
  originalText?: string;
  proposedText?: string;
  rationale?: string;
  targetRef?: ResumeProposalTarget;
  /** Set only by bindResumeProposalSources after matching an explicitly shared field. */
  sourceVerified?: boolean;
  sourceIssue?: "missing_target" | "not_shared" | "original_mismatch";
  jobId?: string;
  title?: string;
  subtitle?: string;
  executiveSummary?: string;
  anchors?: StrategyBriefingAnchor[];
  riskChecklist?: string[];
  bilingualScripts?: StrategyBilingualScript[];
  pathMatrix?: StrategyPathTier[];
  resumeRefactor?: StrategyResumeRefactorItem[];
  phases?: StrategyPhaseItem[];
  targetPageBudget?: number;
  headlineProposal?: ResumeRefactorPlanCard["headlineProposal"];
  refactorBinding?: RefactorBinding;
  modules?: BoundResumeRefactorModuleItem[];
  company?: string;
  salary?: string;
  location?: string;
  highlight?: string;
  gapItem?: string;
  strategy?: string;
  sampleAnswer?: string;
  style?: "quantum_prism" | "cyber_neon" | "sunset_solitude";
  imageUrl?: string;
  renderDurationMs?: number;
  questions?: ClarificationQuestion[];
  submitLabel?: string;
  items?: NextStepItem[];
  reason?: string;
  fieldsSummary?: string;
  continuePrompt?: string;
}

export type AgentResponseSource = "agent-host" | "browser-direct";
export type AgentResponseStatus = "ready" | "fallback" | "error" | "truncated";

/** Safe, non-secret provenance shown beside every assistant response. */
export interface AgentMessageMeta {
  localInvestigation?: true;
  modelReport?: import("@better-me/agent-contracts").AgentMessageMeta["modelReport"];
  provider: LlmConfig["provider"] | "antigravity";
  providerLabel: string;
  model: string;
  source: AgentResponseSource;
  status: AgentResponseStatus;
  completeness?: "complete" | "partial" | "truncated" | "empty";
  observedAt: string;
  finishReason?: string;
  taskId?: string;
  warning?: string;
  effort?: AgentMessageReasoningEffort;
  durationMs?: number;
  executionSummary?: AgentExecutionSummary;
  runTrace?: ConversationRunTrace;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  /** Local navigation handle. It is never inferred from a model's response text. */
  phoneCollectionSessionId?: string;
  /** Verified Host receipt associated with this user turn; UI recovery only. */
  hostTaskId?: string;
  attachments?: Array<{ name: string; mimeType: string; dataUrl: string }>;
  references?: ChatReference[];
  interviewBriefing?: InterviewBriefingRef;
  requestedAction?: AgentActionCard["type"];
  adaptiveUi?: true;
  adaptive?: import("@better-me/agent-contracts").AdaptiveBlock[];
  uiMode?: import("@better-me/agent-contracts").InteractiveUiMode;
  a2ui?: import("@better-me/agent-contracts").A2uiSubmission;
  /** Local-only marker. A user can also write the literal text "A2UI". */
  submittedA2ui?: true;
  actions?: AgentActionCard[];
  blocks?: import("@better-me/agent-contracts").ReplyUiBlock[];
  documentOrder?: import("@better-me/agent-contracts").ReplyDocumentOrder;
  documentFailure?: import("@better-me/agent-contracts").ReplyDocumentFailure;
  createdAt?: string;
  meta?: AgentMessageMeta;
}

export interface StrategyBriefingData {
  source?: InterviewBriefingRef;
  title: string;
  subtitle?: string;
  executiveSummary: string;
  anchors: StrategyBriefingAnchor[];
  riskChecklist?: string[];
  bilingualScripts?: StrategyBilingualScript[];
  pathMatrix?: StrategyPathTier[];
  resumeRefactor?: StrategyResumeRefactorItem[];
  phases?: StrategyPhaseItem[];
  suggestedSearchQuery?: string;
}

export function strategyBriefingData(action: AgentActionCard | undefined, messageId: string, actionIndex: number): StrategyBriefingData | null {
  if (action?.type !== "strategy_briefing" || !action.title || !action.executiveSummary || !action.anchors?.length) return null;
  return {
    source: { messageId, actionIndex },
    title: action.title, subtitle: action.subtitle, executiveSummary: action.executiveSummary, anchors: action.anchors,
    riskChecklist: action.riskChecklist,
    bilingualScripts: action.bilingualScripts?.filter(row =>
      !isPlaceholderScript(row.scenario) && !isPlaceholderScript(row.zh) && !isPlaceholderScript(row.en)),
    pathMatrix: action.pathMatrix, resumeRefactor: action.resumeRefactor, phases: action.phases,
  };
}

export function hasInterviewBriefing(messages: readonly ChatMessage[], source: InterviewBriefingRef): boolean {
  const reply = messages.find(message => message.role === "assistant" && message.id === source.messageId);
  return reply?.actions?.[source.actionIndex]?.type === "strategy_briefing";
}

/** A consent card can continue only the request immediately preceding that reply. */
export function continuedAction(messages: readonly ChatMessage[], cardKey: string, prompt: string) {
  const reply = messages.at(-1);
  const request = messages.at(-2);
  if (reply?.role !== "assistant" || request?.role !== "user" || !request.requestedAction) return;
  if (!cardKey.startsWith(reply.id + ":share:") || request.content !== prompt) return;
  return request.requestedAction;
}

/** Preserve every authorized historical image; the task transports exact bytes as image parts. */
export function chatMessagesForRequest(messages: ChatMessage[]): ChatMessage[] {
  return messages.map(({ hostTaskId: _hostTaskReceipt, phoneCollectionSessionId: _localPhoneSession, submittedA2ui: _localSubmission, blocks: _presentation, adaptive: _surface, ...message }) => {
    // Only the UI journal contains redacted form slots, never the Host protocol.
    if (message.actions?.some(action => action.type === "a2ui" && !action.messages)) {
      message.actions = message.actions.filter(action => action.type !== "a2ui" || action.messages);
    }
    if (!message.actions?.some((action) => action.type === "resume_refactor_plan")) return message;
    return {
      ...message,
      actions: message.actions.map((action) => {
        if (action.type !== "resume_refactor_plan") return action;
        const { sourceVerified: _headlineVerified, refactorBinding: _localBinding, modules, ...plan } = action;
        return {
          ...plan,
          modules: modules?.map(({ sourceVerified: _moduleVerified, sourceIssue: _moduleIssue, ...module }) => module),
        };
      }),
    };
  });
}

/** Inline answers travel with their own excerpts, so no extra prompt is needed. */
export function referenceOnlyPrompt(references: ChatReference[], t: UiTranslator): string {
  if (!references.length || references.some(ref => ref.type === "assistant_text" && ref.comment?.trim())) return "";
  return references.some(ref => ref.type === "assistant_text")
    ? t("请进一步解释我引用的内容。", "Please explain the quoted passage in more detail.")
    : t("请结合引用的简历内容帮我分析。", "Please analyze the quoted resume text.");
}

export type { ChatReference };
export type ResumeTextReference = Extract<ChatReference, { type: "resume_text" }>;

export interface JdMatchStartResponse {
  status: "awaiting_review" | "complete";
  threadId: string;
  proposals: MatchProposal[];
  structuredJd?: StructuredJd;
  errors: string[];
  backend: "agent-host" | "browser-fallback";
}

export interface JdMatchResumeResponse {
  status: "complete";
  threadId: string;
  accepted: MatchProposal[];
  edited: MatchProposal[];
  gaps: MatchProposal[];
  errors: string[];
}

function currentAgentHostUrl(): string {
  return agentOrigin();
}
function currentAgentToken(): string {
  return readRuntimeConnection()?.agentToken ?? "better-me-agent-token";
}
export interface LocalRuntimeInfo {
  id: string;
  name: string;
  status: "available" | "not-installed" | "needs-config" | "error";
  canRun?: boolean;
  readiness?: RuntimeAgentInfo["readiness"];
  version?: string;
  resolvedCommand?: string;
  detail?: string;
  capabilities: string[];
}

export interface LocalAgentRun {
  id: string;
  workflow: string;
  runtimeId: string;
  status: "queued" | "running" | "awaiting_approval" | "paused" | "completed" | "failed" | "cancelled";
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  runDirectory: string;
  outputDirectory: string;
  isolation?: "process" | "os-sandbox" | "none";
  allowedReadPaths?: string[];
  error?: string;
}

export interface LocalAgentRunStatusResponse {
  run: LocalAgentRun;
  latestSequence: number;
  /** Complete normalized assistant answer, separate from process logs. */
  output?: string;
  /** Raw stdout/stderr capture for diagnostics; never render as the answer. */
  rawOutput?: string;
}

export interface LocalAgentEvent {
  id: string;
  runId: string;
  sequence: number;
  type: string;
  timestamp: string;
  agentId?: string;
  payload: Record<string, unknown>;
}

export interface StartLocalAgentRunParams {
  runtimeId: string;
  workflow?: string;
  prompt: string;
  contextPack?: {
    role: string;
    task: string;
    artifactRefs?: string[];
    toolAllowlist?: string[];
    redactedFields?: string[];
    content?: Record<string, unknown>;
    characterBudget?: number;
  };
  allowedReadPaths?: string[];
  timeoutMs?: number;
  sandboxMode?: "auto" | "required" | "disabled";
  baseUrl?: string;
}

export interface StartLocalAgentRunResponse {
  run: LocalAgentRun;
  eventsUrl: string;
  statusUrl: string;
}

/** Finding a CLI binary does not grant permission to run it on a shared host. */
function applicableRuntimeStatus(runtimes: unknown): LocalRuntimeInfo[] {
  if (!Array.isArray(runtimes)) return [];
  return (runtimes as LocalRuntimeInfo[]).map(runtime =>
    runtime?.status === "available" && runtime.canRun === false && runtime.readiness === "unsupported"
      ? { ...runtime, status: "needs-config" }
      : runtime);
}

export function listLocalAgentRuntimes(baseUrl = currentAgentHostUrl()): Promise<LocalRuntimeInfo[]> {
  return runDedupedProbe(
    buildProbeCacheKey("agent:runtimes", { baseUrl }),
    async () => {
      const res = await fetch(`${baseUrl}/api/v1/agent/runtimes`, {
        headers: { Authorization: `Bearer ${currentAgentToken()}` },
        signal: AbortSignal.timeout(3_500),
      });
      if (!res.ok) throw new Error(`agent_host_${res.status}`);
      const data = await res.json() as { runtimes?: LocalRuntimeInfo[] };
      return applicableRuntimeStatus(data.runtimes);
    },
    { ttlMs: 10_000 },
  );
}

export async function scanLocalAgentRuntimes(baseUrl = currentAgentHostUrl()): Promise<LocalRuntimeInfo[]> {
  const res = await fetch(`${baseUrl}/api/v1/agent/runtimes/scan`, {
    method: "POST",
    headers: { Authorization: `Bearer ${currentAgentToken()}` },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`agent_host_${res.status}`);
  invalidateProbeCache("agent:runtimes");
  invalidateProbeCache("system:engines");
  const data = await res.json() as { runtimes?: LocalRuntimeInfo[] };
  return applicableRuntimeStatus(data.runtimes);
}

/** @deprecated New execution must use a task with an explicit shared root/runtime. */
export async function startLocalAgentRun(_params: StartLocalAgentRunParams): Promise<StartLocalAgentRunResponse> {
  throw new AgentTaskClientError("独立 CLI 执行入口已退役，请通过统一任务发送；未调用其他接口。", "runtime_run_moved_to_tasks");
}

export async function getLocalAgentRun(runId: string, baseUrl = currentAgentHostUrl()): Promise<LocalAgentRunStatusResponse> {
  const res = await fetch(`${baseUrl}/api/v1/agent/runs/${encodeURIComponent(runId)}`, {
    headers: { Authorization: `Bearer ${currentAgentToken()}` },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`agent_run_status_${res.status}`);
  return res.json() as Promise<LocalAgentRunStatusResponse>;
}

export async function cancelLocalAgentRun(runId: string, baseUrl = currentAgentHostUrl()): Promise<{ run: LocalAgentRun }> {
  const res = await fetch(`${baseUrl}/api/v1/agent/runs/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${currentAgentToken()}` },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`agent_run_cancel_${res.status}`);
  return res.json() as Promise<{ run: LocalAgentRun }>;
}

function emitSseFrame(frame: string, onEvent: (event: LocalAgentEvent) => void): void {
  const data: string[] = [];
  let eventId = "";
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith("id:")) eventId = line.slice(3).trim();
    if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (data.length === 0) return;
  try {
    const event = JSON.parse(data.join("\n")) as LocalAgentEvent;
    if (!event.id && eventId) event.id = eventId;
    if (Number.isFinite(event.sequence)) onEvent(event);
  } catch {
    // Keepalive/comment frames and malformed third-party output are ignored.
  }
}

export async function streamLocalAgentRun(params: {
  runId: string;
  after?: number;
  signal?: AbortSignal;
  baseUrl?: string;
  onEvent: (event: LocalAgentEvent) => void;
}): Promise<void> {
  const assertIdentity = captureIdentity();
  const query = new URLSearchParams();
  if (typeof params.after === "number" && params.after >= 0) query.set("after", String(params.after));
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const res = await fetch(`${params.baseUrl ?? currentAgentHostUrl()}/api/v1/agent/runs/${encodeURIComponent(params.runId)}/events${suffix}`, {
    headers: { Authorization: `Bearer ${currentAgentToken()}`, Accept: "text/event-stream" },
    signal: params.signal,
  });
  if (!res.ok) throw new Error(`agent_run_events_${res.status}`);
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      assertIdentity();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        // A callback may synchronously lock or switch identity within this batch.
        assertIdentity();
        emitSseFrame(frame, params.onEvent);
        assertIdentity();
      }
    }
    buffer += decoder.decode();
    assertIdentity();
    if (buffer.trim()) emitSseFrame(buffer, params.onEvent);
    assertIdentity();
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export interface CareerWorkflowArtifact {
  id: string;
  type: string;
  version: number;
  runId: string;
  sourceRefs: string[];
  payload: Record<string, unknown>;
}

export interface CareerWorkflowResponse {
  status: "awaiting_approval" | "complete";
  threadId: string;
  workers: Array<{ id: string; status: string; runtimeId?: string; detail?: string }>;
  artifacts: CareerWorkflowArtifact[];
  coverage: { attempted: number; completed: number; missing: string[] };
  errors: string[];
  stepLog: string[];
  approval?: { status: "approved" | "rejected"; actorScope?: string; expectedRevision?: number; idempotencyKey?: string };
}

/** @deprecated New execution is owned by /tasks. This compatibility seam never dispatches. */
export async function startCareerWorkflow(_params: {
  threadId: string;
  task: string;
  workspaceId?: string;
  requestedRuntimeId?: string;
  baseUrl?: string;
}): Promise<CareerWorkflowResponse> {
  throw new AgentTaskClientError("旧职业工作流已只读；请使用统一任务入口，原历史和审批记录不会自动重放。", "career_workflow_moved_to_tasks");
}

/** @deprecated Existing approvals are history, not permission to resume a retired graph. */
export async function resumeCareerWorkflow(_params: {
  threadId: string;
  approval: { status: "approved" | "rejected"; approvedArtifactRefs?: string[]; actorScope: string; expectedRevision?: number; idempotencyKey: string };
  baseUrl?: string;
}): Promise<CareerWorkflowResponse> {
  throw new AgentTaskClientError("旧职业工作流已只读；旧审批不再启动执行，原记录仍可核对。", "career_workflow_moved_to_tasks");
}

export interface LegacyCareerWorkflowCheckpoint {
  legacy: true; readOnly: true; threadId: string; checkpointId: string;
  state: Record<string, unknown>; pendingWrites: unknown[];
}
/** Read full owner-scoped history without creating a task or recovering consent. */
export async function getLegacyCareerWorkflow(params: { threadId: string; baseUrl?: string; signal?: AbortSignal }): Promise<LegacyCareerWorkflowCheckpoint> {
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(params.threadId)) throw new AgentTaskClientError("旧工作流标识无效，未读取或修改任何记录。", "invalid_thread_id");
  const res = await fetch(`${params.baseUrl ?? currentAgentHostUrl()}/api/v1/agent/workflows/career/state/${params.threadId}`, {
    headers: { Authorization: `Bearer ${currentAgentToken()}` }, signal: params.signal ? AbortSignal.any([params.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new AgentTaskClientError("旧工作流记录尚未读取；未重试、启动或恢复任务。", res.status === 404 ? "thread_not_found" : "legacy_workflow_unavailable");
  const value: unknown = await res.json();
  if (!value || typeof value !== "object" || !("legacy" in value) || value.legacy !== true || !("readOnly" in value) || value.readOnly !== true
    || !("threadId" in value) || value.threadId !== params.threadId || !("checkpointId" in value) || typeof value.checkpointId !== "string"
    || !("state" in value) || !value.state || typeof value.state !== "object" || Array.isArray(value.state) || !("pendingWrites" in value) || !Array.isArray(value.pendingWrites))
    throw new AgentTaskClientError("旧工作流记录格式不完整，未采用；没有启动任务。", "invalid_response");
  return value as LegacyCareerWorkflowCheckpoint;
}

export type AgentHostHealthProbe = "online" | "authorization-required" | "recovering" | "down";

export function probeAgentHostHealth(baseUrl = currentAgentHostUrl()): Promise<AgentHostHealthProbe> {
  return runDedupedProbe(
    buildProbeCacheKey("agent:health", { baseUrl }),
    async () => {
      try {
        const runtime = readRuntimeConnection();
        const hosted = runtime?.mode === "docker" && runtime.origin === baseUrl;
        const res = await fetch(`${baseUrl}/api/v1/agent/health`, {
          method: "GET",
          ...(hosted && runtime.sessionAuth ? { credentials: "same-origin" as const }
            : { headers: { Authorization: `Bearer ${currentAgentToken()}` } }),
          signal: AbortSignal.timeout(hosted ? 6000 : 1500),
        });
        if (res.status === 401 || res.status === 403) return "authorization-required";
        if (hosted && res.status === 503 && res.headers.get("content-type")?.includes("application/json")) {
          const failure: unknown = await res.json();
          return failure && typeof failure === "object" && "error" in failure && failure.error === "service_recovering"
            ? "recovering" : "down";
        }
        if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return "down";
        const payload: unknown = await res.json();
        return payload && typeof payload === "object" && "status" in payload && payload.status === "ok"
          && (!("service" in payload) || payload.service === "agent-host") ? "online" : "down";
      } catch {
        return "down";
      }
    },
    { ttlMs: 3_000 },
  );
}

export async function checkAgentHostHealth(baseUrl = currentAgentHostUrl()): Promise<boolean> {
  return (await probeAgentHostHealth(baseUrl)) === "online";
}

export async function startJdMatch(params: {
  threadId: string;
  rawJd: string;
  allowedProfileEntryIds: string[];
  sessionClaims?: Record<string, string>;
  llmConfig: LlmConfig;
  baseUrl?: string;
  workspaceKey?:string;rootScopeKey?:string;parentTaskId?:string;consent?:true;
  runtime?:UnderstandingRuntime;preferredRuntimeId?:string;signal?:AbortSignal;
  onTask?:(task:JdMatchTask)=>void;
}): Promise<JdMatchStartResponse> {
  const isConfigured = Boolean(params.llmConfig.apiKey?.trim()) || params.llmConfig.provider === "ollama";
  if (!isConfigured&&!params.runtime) {
    return executeClientSideJdMatch(
      params.rawJd,
      params.allowedProfileEntryIds,
      params.sessionClaims,
      params.llmConfig
    );
  }

  if(params.consent!==true)throw new AgentTaskClientError("请先明确授权当前岗位与简历资料，未自动发送模型请求。","jd_consent_required");
  const client=params.baseUrl?createJdMatchTaskClient({baseUrl:params.baseUrl}):defaultJdMatchTaskClient;
  const task=await client.match({workspaceKey:params.workspaceKey??"jd-analysis",rootScopeKey:params.rootScopeKey,parentTaskId:params.parentTaskId,consent:true,
    matching:{rawJd:params.rawJd,allowedProfileEntryIds:params.allowedProfileEntryIds,sessionClaims:params.sessionClaims??{}},
    runtime:params.runtime??understandingModelRuntime(params.llmConfig),preferredRuntimeId:params.preferredRuntimeId,signal:params.signal,onTask:params.onTask});
  return {status:task.status==="completed"?"complete":"awaiting_review",threadId:task.id,proposals:task.result!.proposals,structuredJd:task.structuredJd,errors:[],backend:"agent-host"};
}

export async function resumeJdMatch(params: {
  threadId: string;
  decisions: Record<string, ProposalDecision>;
  llmConfig: LlmConfig;
  currentProposals: MatchProposal[];
  matching?:JdMatchMaterial;
  baseUrl?: string;
}): Promise<JdMatchResumeResponse> {
  if(!/^ct_[a-f0-9]{32}$/.test(params.threadId))throw new AgentTaskClientError("这是旧图或本地分析记录，不能静默迁移旧许可；原记录保留。","legacy_jd_review_required");
  if(!params.matching)throw new AgentTaskClientError("缺少当前岗位与简历范围核对，未确认旧结果。","jd_scope_required");
  const client=params.baseUrl?createJdMatchTaskClient({baseUrl:params.baseUrl}):defaultJdMatchTaskClient;
  const task=await client.review(params.threadId,params.decisions,params.currentProposals,params.matching),proposals=task.result!.proposals;
  const accepted = proposals.filter(
    (p) => params.decisions[p.id]?.status === "accepted"
  );
  const edited = proposals
    .filter((p) => params.decisions[p.id]?.status === "edited")
    .map((p) => {
      const d = params.decisions[p.id] as { status: "edited"; editedSuggestion: string };
      return { ...p, suggestion: d.editedSuggestion };
    });
  const gaps = proposals.filter((p) => p.evidenceType === "gap");

  return {
    status: "complete",
    threadId: params.threadId,
    accepted,
    edited,
    gaps,
    errors: [],
  };
}

export interface AgentChatRequest {
  messages: ChatMessage[];
  llmConfig: LlmConfig;
  signal?: AbortSignal;
  context?: AgentChatContext;
  allowContextUpdate?: boolean;
  baseUrl?: string;
  workspaceKey?: string;
  rootScopeKey?: string;
  parentTaskId?: string;
  handoffTaskId?: string;
  clarificationReplyTo?: string;
  runtime?: UnderstandingRuntime;
  preferredRuntimeId?: string;
  onTask?: (task: FreeChatTask) => void;
  onFinalReplyReceipt?: (receipt: { taskId:string; replyId:string }) => void;
  onAgUiState?: (state: TaskAgUiProjection) => void;
  onExecutionEvent?: (event: AgentExecutionEvent) => void;
}

export async function sendAgentChat(params: AgentChatRequest): Promise<ChatMessage> {
  const client = params.baseUrl ? createFreeChatTaskClient({ baseUrl: params.baseUrl }) : defaultFreeChatTaskClient;
  const effectiveRuntime = params.runtime ?? understandingModelRuntime(params.llmConfig);
  const reply = await client.send({
    ...params,
    workspaceKey: params.workspaceKey ?? "advisor",
    runtime: effectiveRuntime,
  });
  const fallbackProvider: AgentMessageMeta["provider"] =
    effectiveRuntime.kind === "antigravity" ? "antigravity" : "custom";
  const fallbackProviderLabel =
    effectiveRuntime.kind === "antigravity"
      ? "Antigravity"
      : effectiveRuntime.kind === "native"
        ? formatNativeSelectionLabel({
            profileId: effectiveRuntime.runtimeId,
            model: effectiveRuntime.model,
          })
        : "Agent Host";
  const fallbackModel =
    effectiveRuntime.kind === "antigravity"
      ? effectiveRuntime.model
      : effectiveRuntime.kind === "native"
        ? (effectiveRuntime.model || effectiveRuntime.runtimeId)
        : "selected runtime";
  return bindResumeProposalSources(
    {
      ...reply,
      meta: {
        ...reply.meta,
        provider: reply.meta?.provider ?? fallbackProvider,
        providerLabel: reply.meta?.providerLabel ?? fallbackProviderLabel,
        model: reply.meta?.model ?? fallbackModel,
        source: "agent-host",
        status: reply.meta?.status ?? "ready",
        observedAt: reply.meta?.observedAt ?? new Date().toISOString(),
      },
    },
    params.context?.resumeEditContext,
    params.context?.harvestedProjects,
  );
}
export const pauseAgentChatTask=(id:string)=>defaultFreeChatTaskClient.pause(id);

export interface PublicLinkReachabilityItem {
  url: string;
  ok: boolean;
  status?: number;
  reason?: string;
}

export async function scanLocalProjectDirectory(
  directoryPath: string,
  redactTerms: string[] = [],
  baseUrl = currentAgentHostUrl(),
): Promise<{ rootPath: string; projects: HarvestedProjectEvidence[] }> {
  const res = await fetch(`${baseUrl}/api/v1/agent/evidence-harvester/scan-local-dir`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${currentAgentToken()}`,
    },
    body: JSON.stringify({ directoryPath, redactTerms }),
    signal: AbortSignal.timeout(8_000),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; rootPath?: string; projects?: HarvestedProjectEvidence[] };
  if (!res.ok) {
    throw new Error(data.error || `agent_host_${res.status}`);
  }
  return {
    rootPath: data.rootPath ?? directoryPath,
    projects: Array.isArray(data.projects) ? data.projects : [],
  };
}

export async function checkPublicResumeLinks(
  urls: string[],
  baseUrl = currentAgentHostUrl(),
): Promise<PublicLinkReachabilityItem[]> {
  const res = await fetch(`${baseUrl}/api/v1/agent/evidence-harvester/check-links`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${currentAgentToken()}`,
    },
    body: JSON.stringify({ urls }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; results?: PublicLinkReachabilityItem[] };
  if (!res.ok) {
    throw new Error(data.error || `agent_host_${res.status}`);
  }
  return Array.isArray(data.results) ? data.results : [];
}

export function isReviewableRefactorModule(module: BoundResumeRefactorModuleItem): boolean {
  return module.sourceVerified === true && Boolean(module.targetRef || module.newAddition);
}

export function getResumeRefactorReviewPlan(action: AgentActionCard): ResumeRefactorPlanViewData | null {
  if (action.type !== "resume_refactor_plan" || !action.title) return null;
  const modules = action.modules?.filter(isReviewableRefactorModule) ?? [];
  const headlineProposal = action.sourceVerified === true ? action.headlineProposal : undefined;
  if (!modules.length && !headlineProposal) return null;
  return { title: action.title, subtitle: action.subtitle, targetPageBudget: action.targetPageBudget ?? 2, headlineProposal, modules, refactorBinding: action.refactorBinding };
}

export function bindResumeProposalSources(
  reply: ChatMessage,
  context?: ResumeEditContext,
  harvestedProjects?: readonly HarvestedProjectEvidence[],
): ChatMessage {
  if (!reply.actions?.length) return reply;
  return {
    ...reply,
    actions: reply.actions.map((action) => {
      if (action.type === "resume_refactor_plan" && action.modules?.length) {
        const headline = action.headlineProposal;
        const sharedHeadline = context?.profile.headline?.text;
        return {
          ...action,
          refactorBinding: undefined,
          sourceVerified: Boolean(headline && sharedHeadline && headline.originalText === sharedHeadline),
          modules: action.modules.map((mod) => {
            const citesProject = mod.newAddition || mod.evidenceFiles?.length;
            const project = citesProject ? refactorProject(mod, harvestedProjects) : undefined;
            if (citesProject && !project) {
              return { ...mod, sourceVerified: false, sourceIssue: "not_shared" as const };
            }
            if (mod.newAddition) {
              const { kind, experienceId } = mod.newAddition;
              const validTarget = kind === "new_project"
                ? experienceId === undefined
                : context?.experiences.filter(e => e.id === experienceId).length === 1;
              if (!context || mod.targetRef || !validTarget) {
                return { ...mod, sourceVerified: false, sourceIssue: "not_shared" as const };
              }
              return bindRefactorProject({ ...mod, sourceVerified: true }, project);
            }
            if (!mod.targetRef || !context) {
              return { ...mod, sourceVerified: false, sourceIssue: mod.targetRef ? ("not_shared" as const) : ("missing_target" as const) };
            }
            const originalText = findResumeContextSource(context, mod.targetRef);
            if (originalText === undefined) {
              return { ...mod, sourceVerified: false, sourceIssue: "not_shared" as const };
            }
            const sourceVerified = !mod.originalText || mod.originalText === originalText;
            return bindRefactorProject({
              ...mod,
              originalText,
              sourceVerified,
              ...(!sourceVerified ? { sourceIssue: "original_mismatch" as const } : {}),
            }, project);
          }),
        };
      }
      if (action.type !== "resume_proposal") return action;
      const claimOwnership = (action.ownership === "hand-coded" || action.ownership === "team-slice" || action.ownership === "ai-assisted-spec")
        ? action.ownership
        : action.claimOwnership;
      if (!action.targetRef || !context) {
        const { targetRef: _target, originalText: _original, sourceVerified: _verified, sourceIssue: _issue, ...readOnly } = action;
        return { ...readOnly, ...(claimOwnership ? { claimOwnership } : {}), sourceVerified: false, sourceIssue: action.targetRef ? "not_shared" : "missing_target" };
      }
      const originalText = findResumeContextSource(context, action.targetRef);
      if (originalText === undefined) {
        const { targetRef: _untrustedTarget, originalText: _untrustedOriginal, sourceVerified: _verified, sourceIssue: _issue, ...readOnly } = action;
        return { ...readOnly, ...(claimOwnership ? { claimOwnership } : {}), sourceVerified: false, sourceIssue: "not_shared" };
      }
      const sourceVerified = action.originalText === originalText;
      return { ...action, ...(claimOwnership ? { claimOwnership } : {}), originalText, sourceVerified, ...(!sourceVerified ? { sourceIssue: "original_mismatch" as const } : {}) };
    }),
  };
}

// Local deterministic diagnostics only. No browser model or paid fallback exists.
async function executeClientSideJdMatch(
  rawJd: string,
  _allowedProfileEntryIds: string[],
  sessionClaims: Record<string, string> | undefined,
  _llmConfig: LlmConfig
): Promise<JdMatchStartResponse> {
    // No-model path: a JD supplies requirements, not applicant evidence. An
    // overlapping word is only a lead for a question, never verification.
    const lines = rawJd.split(/\r?\n/).filter(line => !/^\s*(?:https?:\/\/|www\.|\/\/|@)/i.test(line));
    const jd = decomposeJdText(lines.join("\n"));
    const items = [...jd.hardRequirements, ...jd.responsibilities, ...jd.preferredQualifications];
    const claims = Object.entries(sessionClaims ?? {});
    const proposals: MatchProposal[] = items.map((item, index) => {
      const overlap = claims.some(([key, text]) =>
        canCiteJdMaterial(item.originalQuote, key, text) && !addsUnsupportedJobTool(item.originalQuote, [text])
        && (item.category === "education" || text.includes(item.originalQuote)
          || item.keywords.some(word => text.toLowerCase().includes(word.toLowerCase()))));
      return {
        id: `prop-local-${index}-${Date.now()}`, jdItem: item.originalQuote,
        evidenceType: overlap ? "claimed" : "gap",
        suggestion: overlap
          ? "当前文本有用词重合。若确是相关经历，请说明交付对象和由你完成的那一步。"
          : "当前材料未提供对应依据。如果确实做过，请补一个可核对的实例。",
        rationale: overlap ? "词语相似不是本人贡献或业绩的证明；有可靠统计才写改善幅度。" : "这是当前材料的空白，不表示候选人没有该能力。",
      };
    });
    return {
      status: "awaiting_review", threadId: `thread-local-${Date.now()}`, proposals,
      structuredJd: {
        title: jd.title, company: jd.company, location: jd.location,
        requirements: jd.hardRequirements.map(x => x.originalQuote), responsibilities: jd.responsibilities.map(x => x.originalQuote),
        qualifications: jd.hardRequirements.map(x => x.originalQuote), preferences: jd.preferredQualifications.map(x => x.originalQuote),
        compensationRaw: null, techStack: jd.detectedTechStack,
      },
      errors: items.length ? [] : ["没有可分析的岗位正文，请粘贴实际职责或任职要求。"], backend: "browser-fallback",
    };
  }

