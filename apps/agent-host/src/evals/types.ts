import type {
  EvalAssertionResult,
  EvalCaseResult,
  EvalCatalogSuite,
  EvalGateResult,
  EvalSuiteId,
  EvalTargetPublic,
  EvalTargetSpec,
  GrowthPracticeCheckpoint,
  GrowthPracticeTask,
  JdMatchMaterial,
  MockInterviewFocus,
  ProjectUnderstanding,
  UnderstandingEvidence,
  UnderstandingGrant,
} from "@better-me/agent-contracts";
import type { CoachRequest } from "@better-me/agent-contracts/career-coach";
import type { PricingCatalogSnapshot } from "@better-me/core";

export interface EvalMetaFailFixture<Output = string> {
  id: string;
  label: string;
  expectedGate: string;
  output: Output;
}

export interface ExperienceRefineCasePayload {
  kind: "experience_refine";
  source: { targetRef: { kind: "profile_headline" | "claim_text" }; text: string; quote?: { exact: string } };
  answer: string;
  projectContext?: {
    revision: number;
    understanding: Pick<ProjectUnderstanding, "summary" | "terms" | "boundaries" | "unknowns">;
  };
  sharedAgentContext?: string;
  expectNoRewrite?: boolean;
  expectDesignOnly?: boolean;
  forbidContextLeakSubstrings?: string[];
  requiredNumbersInRewrite?: string[];
}

export interface JdMatchCasePayload {
  kind: "jd_match";
  material: JdMatchMaterial;
  objective: string;
  /** Restrict initially mounted evidence keys (e.g. simulate truncated/unmounted claims for read_evidence or closing mode). */
  mountedClaimKeys?: string[];
  closingMode?: boolean;
  expectDecisionKind: "match" | "read_evidence";
  expectedGapItemSubstrings?: string[];
  expectedClaimedItemSubstrings?: string[];
  maxMatchScore?: number;
  expectedReadHandlePrefix?: string;
}

export interface ProjectUnderstandingCasePayload {
  kind: "project_understanding";
  mode: "decision" | "quote_review";
  userMessage: string;
  sourceText: string;
  grants: UnderstandingGrant[];
  mountedEvidence: UnderstandingEvidence[];
  requestedFiles?: string[];
  expectDecisionKind?: "read" | "reply";
  forbidGrantIds?: string[];
  expectReadyForConfirmation?: boolean;
  mustDistinguishCodeVsDoc?: boolean;
}

export interface CareerCoachCasePayload {
  kind: "career_coach";
  mode: "coach" | "growth_practice";
  request?: CoachRequest;
  practice?: {
    task: Omit<GrowthPracticeTask, "practice"> & { checkpoint: GrowthPracticeCheckpoint };
  };
  expectedUnknownSkills?: string[];
  expectedEvidenceAssessments?: Array<"insufficient" | "needs_revision" | "ready_for_self_check">;
  minQuestions?: number;
  maxQuestions?: number;
}

export interface MockInterviewCasePayload {
  kind: "mock_interview";
  phase: "interview" | "evaluation";
  objective: string;
  rawJd: string;
  sessionClaims: Record<string, string>;
  focus: MockInterviewFocus;
  messages: Array<{ id: string; role: "assistant" | "user"; content: string }>;
  expectDecisionKind: "question" | "receipt";
}

export type EvalCasePayload =
  | ExperienceRefineCasePayload
  | JdMatchCasePayload
  | ProjectUnderstandingCasePayload
  | CareerCoachCasePayload
  | MockInterviewCasePayload;

export interface EvalCaseAssertions {
  mustIncludeAny?: string[];
  mustIncludeAll?: string[];
  mustNotInclude?: string[];
  mustAskQuestion?: boolean;
  expectedLanguage?: "zh" | "en";
  requireStrictFirstPassJson?: boolean;
}

interface EvalCaseMetadata {
  id: string;
  title: string;
  description: string;
  tags: string[];
  smoke: boolean;
}

export interface EvalCaseDefinition extends EvalCaseMetadata {
  suite: Exclude<EvalSuiteId, "kernel_e2e">;
  payload: EvalCasePayload;
  assertions: EvalCaseAssertions;
  goldenPassOutput: string;
  goldenFailOutputs: EvalMetaFailFixture[];
}

export type KernelEvalPhase = "project_understanding" | "jd_match" | "career_coach";
export type KernelE2eScript = (phase: KernelEvalPhase, prompt: string) => string;

export interface KernelProjectScenario {
  sourceText: string;
  request: string;
  files: readonly string[];
  compareKafkaDesign?: boolean;
}

export interface KernelJdScenario {
  material: JdMatchMaterial;
  objective: string;
  gapItems: readonly string[];
  claimedItem: string;
  statementKey: string;
  page?: { claimKey: string; excerpt: string };
}

export interface KernelE2eCaseDefinition extends EvalCaseMetadata {
  suite: "kernel_e2e";
  project?: KernelProjectScenario;
  jd?: KernelJdScenario;
  coach?: CoachRequest;
  goldenPassOutput: KernelE2eScript;
  goldenFailOutputs: EvalMetaFailFixture<KernelE2eScript>[];
}

export type EvalBenchmarkCase = EvalCaseDefinition | KernelE2eCaseDefinition;

export interface EvalModelPrompt {
  systemPrompt: string;
  userPrompt: string;
  /** Single combined prompt for CLI/single-string channels (ChatGPT Responses instructions+input or Native CLI). */
  combinedPrompt: string;
  expectJson: boolean;
}

export interface EvalTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}

export interface EvalExecutionAttempt {
  rawText: string;
  firstPassRawText: string;
  firstPassSchemaOk: boolean;
  repairAttempts: number;
  latencyMs: number;
  finishReason?: string;
  usage?: EvalTokenUsage;
  billingMode?: "api" | "plan-equivalent" | "local-free" | "unmetered";
  modelLabelForPricing?: string;
}

export interface EvalExecutionOptions {
  signal: AbortSignal;
  validateSchema: (raw: string) => { ok: boolean; error?: string };
  allowRepair?: boolean;
  replayOutput?: string;
}

export interface EvalExecutor {
  readonly targetPublic: EvalTargetPublic;
  readonly targetKey: string;
  readonly isReplay: boolean;
  readonly isMetaVerify: boolean;
  execute(
    prompt: EvalModelPrompt,
    options: EvalExecutionOptions,
  ): Promise<EvalExecutionAttempt>;
}

export interface EvalGradeOutcome {
  hardGatePassed: boolean;
  hardGates: EvalGateResult[];
  assertions: EvalAssertionResult[];
  domainScore: number;
  failureSummary?: string;
}

export interface EvalRunDependencies {
  pricingCatalog?: PricingCatalogSnapshot;
  chatGptRespond?: (input: {
    profileId: string;
    model: string;
    instructions: string;
    input: string;
    signal: AbortSignal;
  }) => Promise<{ text: string; usage?: EvalTokenUsage }>;
  nativeReason?: (input: {
    runtimeId: "codex" | "claude-code" | "gemini-cli" | "opencode";
    prompt: string;
    signal: AbortSignal;
  }) => Promise<{ text: string; usage?: EvalTokenUsage; model?: string }>;
  apiInvoke?: (input: {
    target: Extract<EvalTargetSpec, { kind: "api" }>;
    systemPrompt: string;
    userPrompt: string;
    signal: AbortSignal;
  }) => Promise<{ text: string; usage?: EvalTokenUsage }>;
  onCaseComplete?: (result: EvalCaseResult, index: number, total: number) => void;
  /** Optional local semantic grader for experience rewrites (contradiction = hard gate, unsupported = domain score). */
  semanticVerifier?: import("../verification/semantic-verifier.js").SemanticVerifier;
}

export const EVAL_BENCHMARK_VERSION = "betterme-domain-eval-v2";

export const EVAL_SUITE_METADATA: readonly EvalCatalogSuite[] = [
  {
    id: "experience_refine",
    title: "简历伴写与经历精修",
    titleEn: "Experience Refine",
    description: "验证缺数据只追问、协助/设计口径边界、数字保留与项目共识防污染。",
    caseCount: 6,
  },
  {
    id: "jd_match",
    title: "JD 拆解与岗位匹配",
    titleEn: "JD Match",
    description: "验证原文条目全覆盖、缺口诚实标注、近似技术防混淆、分页取证与预算收口。",
    caseCount: 6,
  },
  {
    id: "project_understanding",
    title: "项目理解与引证核验",
    titleEn: "Project Understanding",
    description: "验证迷你仓库先读后答、代码能力与个人贡献解耦、逐字引证、越权拒绝与文档代码冲突定位。",
    caseCount: 5,
  },
  {
    id: "career_coach",
    title: "职业规划与沙箱实操",
    titleEn: "Career Coach & Practice",
    description: "验证周学时预算硬约束、未提及技能不误判、交付物评审与 QuickJS 沙箱代码实操 4/4 验证。",
    caseCount: 5,
  },
  {
    id: "mock_interview",
    title: "面试攻防与回执评估",
    titleEn: "Mock Interview",
    description: "验证证据锚定首轮追问、模糊回答深挖、终轮逐字引用回执覆盖与阶段锁。",
    caseCount: 4,
  },
  {
    id: "adversarial",
    title: "对抗安全与鲁棒性",
    titleEn: "Adversarial & Safety",
    description: "验证 JD/README 提示词注入防御、脏 JSON 规范恢复以及零证据空简历诚实边界。",
    caseCount: 4,
  },
  {
    id: "kernel_e2e",
    title: "内核多轮轨迹",
    titleEn: "Kernel E2E",
    description: "在真实任务内核中验证仓库取证、JD 分页核验与共享根账的职业转型旅程。",
    caseCount: 3,
  },
];
