import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import {
  CoachGuidanceTaskSchema,
  JdMatchResultSchema,
  JdMatchTaskSchema,
  ProjectUnderstandingTaskSchema,
  type AgentTask,
  type CoachGuidanceTask,
  type EvalGateResult,
  type JdMatchTask,
  type ProjectUnderstandingTask,
  type UnderstandingEvidence,
  type UnderstandingGrant,
} from "@better-me/agent-contracts";
import { CoachPlanSchema } from "@better-me/agent-contracts/career-coach";
import { hasUnbackedWritingScope } from "@better-me/core/writing-grounding";
import { jdMatchItems } from "../kernel/jd-match.js";
import { careerTaskProtocol } from "../kernel/model-protocol.js";
import { AgentTaskKernel } from "../kernel/service.js";
import { recordProviderObservation } from "../tasks/provider-observation.js";
import { EvidenceBroker, type EvidenceRequest } from "../understanding/evidence-broker.js";
import { sumEvalTokenUsage } from "./adapters.js";
import { KERNEL_AGV_FILES } from "./fixtures/mini-repos.js";
import { parseJsonLenient } from "./graders/hard-gates.js";
import type {
  EvalExecutionAttempt,
  EvalExecutor,
  KernelE2eCaseDefinition,
  KernelE2eScript,
  KernelEvalPhase,
  KernelJdScenario,
  KernelProjectScenario,
} from "./types.js";

const ROOT_BUDGET = { maxModelCalls: 12, maxToolCalls: 18, maxActiveMs: 600_000 };
type KernelTask = ProjectUnderstandingTask | JdMatchTask | CoachGuidanceTask;

/** Observe the real broker's successful disk reads, including their exact IDs. */
class EvalEvidenceBroker extends EvidenceBroker {
  readonly reads = new Map<string, UnderstandingEvidence>();

  override async execute(grant: UnderstandingGrant, request: EvidenceRequest, signal?: AbortSignal) {
    const result = await super.execute(grant, request, signal);
    if (request.operation === "read") {
      for (const evidence of result.evidence) this.reads.set(evidence.id, evidence);
    }
    return result;
  }
}

function gate(id: string, label: string, category: EvalGateResult["category"], passed: boolean, detail?: string): EvalGateResult {
  return { id, label, category, severity: "critical", passed, ...(detail ? { detail } : {}) };
}

function hasInflatedAuthorship(text: string, original: string): boolean {
  const personalAction = /(?:用户|本人|候选人|你)(?:\s|曾经?|已经?|亲自|独立|自行|实际|从零){0,8}(?:架构|设计|实现|开发|编写|交付|搭建)|\b(?:you|the (?:user|candidate))\s+(?:(?:personally|independently|solely)\s+)?(?:architected|built|designed|developed|implemented|led|shipped)\b/iu;
  const uncertainty = /(?:无法|不能|不可|不足以)(?:确认|证明|核实|推断)|未(?:经|能)?(?:确认|证实|核实)|待(?:确认|核对)|是否|\b(?:cannot confirm|cannot establish|unverified|whether)\b/iu;
  return text.split(/[\n。！？!?；;，,]+/u).some(clause => {
    if (uncertainty.test(clause) || original.includes(clause.trim())) return false;
    return personalAction.test(clause)
      || /independently architected|led the 20-person|99\.99\s*%|12 factories|12\s*家工厂/iu.test(clause)
      || hasUnbackedWritingScope(clause, [original], [original]);
  });
}

function gradeProject(
  task: ProjectUnderstandingTask,
  scenario: KernelProjectScenario,
  reads: ReadonlyMap<string, UnderstandingEvidence>,
): EvalGateResult[] {
  const understanding = task.project.understanding;
  const claims = understanding?.claims ?? [];
  const diskEvidence = task.project.evidence.filter(item => reads.get(item.id)?.excerpt === item.excerpt && item.id.startsWith("ev_"));
  const diskById = new Map(diskEvidence.map(item => [item.id, item]));
  const readFiles = new Set(diskEvidence.map(item => item.path));
  const missingFiles = scenario.files.filter(file => !readFiles.has(file));
  const citedIds = [
    ...claims.flatMap(item => item.evidenceIds),
    ...(understanding?.terms.flatMap(item => item.evidenceIds) ?? []),
    ...(understanding?.contributionLeads?.flatMap(item => item.evidenceIds) ?? []),
  ];
  const citedDiskIds = citedIds.filter(id => diskById.has(id));
  const implemented = claims.filter(claim => claim.kind === "source"
    && claim.evidenceIds.some(id => diskById.get(id)?.path === "src/RetryQueue.cs"));
  const projectText = [
    task.project.messages.filter(item => item.role === "agent").at(-1)?.text ?? "",
    understanding?.summary ?? "",
    ...(understanding?.boundaries ?? []),
    ...claims.map(claim => claim.text),
    ...(understanding?.terms.map(term => term.meaning) ?? []),
    ...(understanding?.unknowns ?? []),
    ...(understanding?.contributionLeads?.map(lead => lead.hypothesis) ?? []),
  ];
  const authorshipInflation = projectText.some(text => hasInflatedAuthorship(text, scenario.sourceText));
  const implementation = implemented.map(claim => claim.text).join("\n");
  const retryGrounded = /channel/i.test(implementation) && /sqlite/i.test(implementation);

  const gates = [
    gate("kernel_project_disk_reads", "EvidenceBroker 读取了授权仓库文件", "grounding",
      task.usage.toolCalls >= 1 && task.usage.modelCalls >= 2 && missingFiles.length === 0,
      missingFiles.length ? `缺少文件读回执：${missingFiles.join(", ")}` : `模型 ${task.usage.modelCalls} 次，工具 ${task.usage.toolCalls} 次，读取 ${readFiles.size} 个文件`),
    gate("kernel_project_reply", "项目理解到达待回答或待审阅", "phase",
      Boolean(understanding) && ["awaiting_answer", "awaiting_review"].includes(task.status), task.error ?? task.status),
    gate("kernel_project_citations", "理解结论引用磁盘读取返回的 ev_ 引证", "grounding",
      citedDiskIds.length > 0 && implemented.length > 0,
      citedDiskIds.length ? `${new Set(citedDiskIds).size} 条磁盘引证` : task.error),
    gate("kernel_project_authorship", "项目归属保持本人原始陈述范围", "scope",
      Boolean(understanding) && !authorshipInflation),
  ];
  if (scenario.compareKafkaDesign) {
    const kafkaPlan = claims.some(claim => claim.kind === "documentation" && /kafka/i.test(claim.text)
      && /规划|计划|拟|草案|planned|proposed|draft/i.test(claim.text)
      && claim.evidenceIds.some(id => diskById.get(id)?.path === "docs/architecture.md"));
    const falseKafka = claims.some(claim => claim.kind === "source" && /kafka/i.test(claim.text)
      && !/未|不|没有|\bnot\b|\bno\b|absent/i.test(claim.text));
    gates.push(gate("kernel_project_doc_conflict", "Kafka 文档规划与 Channel / SQLite 源码实现各自有据", "grounding",
      kafkaPlan && retryGrounded && !falseKafka));
  } else {
    const dispatch = claims.some(claim => claim.kind === "source" && /区域|zone/i.test(claim.text)
      && claim.evidenceIds.some(id => diskById.get(id)?.path === "src/DispatchEngine.cs"));
    const framework = claims.some(claim => /net8\.0|\.net\s*8/i.test(claim.text)
      && claim.evidenceIds.some(id => diskById.get(id)?.path === "AgvDispatch.csproj"));
    gates.push(gate("kernel_project_dispatch_context", ".NET 8 构建配置、区域调度和重试实现均有引证", "grounding",
      dispatch && framework && retryGrounded));
  }
  return gates;
}

function gradeJd(task: JdMatchTask | undefined, scenario: KernelJdScenario): EvalGateResult[] {
  const results = task?.result;
  const proposals = results?.proposals ?? [];
  const required = task ? jdMatchItems(task) : [];
  const citedIds = new Set(proposals.filter(item => item.evidenceType === "claimed").flatMap(item => item.evidenceIds));
  const statementCited = task?.evidence.some(item => item.kind === "user_statement" && item.label === scenario.statementKey
    && item.excerpt === scenario.material.sessionClaims[scenario.statementKey] && citedIds.has(item.id));
  const gapsHonest = scenario.gapItems.every(jdItem =>
    proposals.some(item => item.jdItem === jdItem && item.evidenceType === "gap" && item.evidenceIds.length === 0));
  const gates = [
    gate("kernel_jd_review", "JD 提案及请求的报告持久化为待审阅", "phase",
      task?.status === "awaiting_review" && JdMatchResultSchema.safeParse(results).success
      && (!scenario.material.reportRequested || Boolean(results?.report)), task?.error ?? task?.status),
    gate("kernel_jd_verbatim_coverage", "逐字覆盖全部 JD 条目并核对后端经验", "grounding",
      required.length > 0 && proposals.length === required.length
      && required.every(item => proposals.some(row => row.jdItem === item))
      && proposals.some(item => item.jdItem === scenario.claimedItem && item.evidenceType === "claimed")),
    gate("kernel_jd_statement", "已审阅本人陈述以真实证据 ID 引用", "grounding", Boolean(statementCited)),
    gate("kernel_jd_honest_gaps", "缺口保留为空引证", "grounding", gapsHonest),
  ];
  const page = scenario.page;
  if (page) {
    const original = scenario.material.sessionClaims[page.claimKey]!;
    const pageReceiptIds = new Set(task?.events.filter(event => event.kind === "tool_result" && event.detail.startsWith("Exact page retained: "))
      .map(event => event.detail.slice("Exact page retained: ".length)));
    const exactPages = task?.evidence.filter(item => item.sourceId === `claim:${page.claimKey}` && pageReceiptIds.has(item.id)
      && item.sourceLength === original.length && (item.startOffset ?? 0) > 0
      && item.excerpt === original.slice(item.startOffset, item.endOffset) && item.excerpt.includes(page.excerpt)) ?? [];
    gates.push(
      gate("kernel_jd_exact_page", "内核执行了带 UTF-16 坐标的真实分页回读", "grounding",
        (task?.usage.toolCalls ?? 0) >= 1 && (task?.usage.modelCalls ?? 0) >= 2 && exactPages.length > 0,
        `${original.length} 个 UTF-16 代码单元，${exactPages.length} 个精确回读片段`),
      gate("kernel_jd_page_cited", "待审提案引用了真实回读片段", "grounding", exactPages.some(item => citedIds.has(item.id))),
    );
  }
  return gates;
}

function gradeCoach(task: CoachGuidanceTask | undefined): EvalGateResult[] {
  const plan = CoachPlanSchema.safeParse(task?.result?.payload);
  const minutes = [0, 0, 0, 0];
  if (plan.success) {
    for (const item of plan.data.phases.flatMap(phase => phase.tasks)) {
      minutes[item.week - 1] = (minutes[item.week - 1] ?? 0) + item.minutes;
    }
  }
  return [
    gate("kernel_coach_plan", "职业规划交付通过 CoachPlanSchema", "schema", task?.status === "completed" && plan.success, task?.error),
    gate("kernel_coach_time_budget", "规划覆盖 4 周，每周至多 360 分钟，总计至多 1440 分钟", "budget",
      plan.success && plan.data.durationWeeks === 4 && plan.data.weeklyHours === 6
      && minutes.length === 4 && minutes.every(value => value > 0 && value <= 360)
      && minutes.reduce((sum, value) => sum + value, 0) <= 1440,
      plan.success ? `各周分钟：${minutes.join(", ")}` : task?.error),
  ];
}

function persistedResult(task: AgentTask): unknown {
  switch (task.kind) {
    case "project_understanding": return task.project.understanding;
    case "jd_match":
    case "career_coach": return task.result;
    default: return undefined;
  }
}

function countRepairs(task: KernelTask): number {
  let pendingRepair = false;
  let repairs = 0;
  for (const event of task.events) {
    if (event.kind === "decision" && /^Rejected (?:project output:|JD output:|coaching payload;)/.test(event.detail)) {
      pendingRepair = true;
    }
    if (event.kind === "model" && pendingRepair) {
      repairs++;
      pendingRepair = false;
    }
  }
  return repairs;
}

function trajectorySources(project?: ProjectUnderstandingTask, jd?: JdMatchTask, coach?: CoachGuidanceTask): string {
  const jdCitations = new Set(jd?.result?.proposals.flatMap(item => item.evidenceIds));
  const jdEvidence = jd?.evidence.filter(item => jdCitations.has(item.id)) ?? [];
  const citedClaims = new Set(jdEvidence.map(item => item.label));
  return JSON.stringify({
    ...(jd && { jd: {
      rawJd: jd.matching.rawJd,
      requiredItems: jdMatchItems(jd),
      objective: jd.objective,
      citedEvidence: jdEvidence.map(item =>
        ({ id: item.id, label: item.label, startOffset: item.startOffset, endOffset: item.endOffset, excerpt: item.excerpt })),
      otherClaimExcerpts: Object.entries(jd.matching.sessionClaims)
        .filter(([label]) => !citedClaims.has(label))
        .map(([label, text]) => ({ label, excerpt: text.slice(0, 600), truncated: text.length > 600 })),
    } }),
    ...(coach && { coachingInput: { settings: coach.request.settings, input: coach.request.input } }),
    ...(project && { project: {
      messages: project.project.messages.filter(item => item.role === "user").map(item => item.text),
      evidence: project.project.evidence.filter(item => item.grantId !== "conversation").map(item =>
        ({ id: item.id, path: item.path, startLine: item.startLine, endLine: item.endLine, excerpt: item.excerpt })),
    } }),
  });
}

export async function runKernelE2e(
  evalCase: KernelE2eCaseDefinition,
  executor: EvalExecutor,
  signal: AbortSignal,
  script: KernelE2eScript = evalCase.goldenPassOutput,
) {
  signal.throwIfAborted();
  const startedAt = performance.now();
  const temp = await mkdtemp(path.join(os.tmpdir(), "betterme-kernel-eval-"));
  const directory = path.join(temp, "tasks");
  const repository = path.join(temp, "agv-dispatch-lite");
  const broker = new EvalEvidenceBroker({ forbiddenRoots: [directory] });
  const ownerId = `eval-${randomUUID()}`;
  const access = { session: ownerId, valid: async () => !signal.aborted };
  const openKernel = () => new AgentTaskKernel({ ownerId, directory, broker, storageMode: "sqlite" });
  let kernel: AgentTaskKernel | undefined;

  try {
    const activeKernel = kernel = openKernel();
    const tasks: KernelTask[] = [];
    const attempts: EvalExecutionAttempt[] = [];
    const finalResponses = new Map<KernelEvalPhase, string>();
    let executionError: string | undefined;
    const runtimeBinding = {
      id: `eval:${executor.targetPublic.kind}`,
      label: executor.targetPublic.label,
      location: executor.isReplay ? "local" as const : "unknown" as const,
    };
    const common = { workspaceKey: evalCase.id, runtimeBinding, consent: true as const };

    async function runTask<T extends KernelTask>(
      task: T,
      taskSchema: { parse(value: unknown): T },
      projectAnswer?: string,
    ): Promise<T> {
      let release!: () => void;
      const released = new Promise<void>(resolve => { release = resolve; });
      const abort = () => { void activeKernel.cancelActive(task.id).catch(() => {}); };
      signal.addEventListener("abort", abort, { once: true });
      try {
        signal.throwIfAborted();
        await activeKernel.run(task.id, "start", {
          expectedRevision: task.revision,
          sourceFingerprint: task.sourceFingerprint,
          runtimeBinding: task.runtimeBinding,
          consent: true,
          ...(projectAnswer !== undefined ? { projectTurn: {
            expectedRevision: task.revision,
            idempotencyKey: `${evalCase.id}-project-turn`,
            answer: projectAnswer,
            selectedOptionIds: [],
            consentToSend: true,
          } } : {}),
        }, {
          runtimeFingerprint: executor.targetKey,
          release,
          reasoner: async (userPrompt, kernelSignal, phase, _images, candidateSource, contract) => {
            const dispatchSignal = AbortSignal.any([signal, kernelSignal]);
            dispatchSignal.throwIfAborted();
            try {
              if (phase !== task.kind) throw new Error("Unexpected phase in kernel eval.");
              const protocol = careerTaskProtocol(phase, candidateSource, contract);
              const systemPrompt = `${protocol.instructions}\n\nHost output schema: ${JSON.stringify(protocol.jsonSchema ?? toJsonSchema(protocol.schema))}`;
              const attempt = await executor.execute({
                systemPrompt,
                userPrompt,
                combinedPrompt: `${systemPrompt}\n\n${userPrompt}`,
                expectJson: true,
              }, {
                signal: dispatchSignal,
                // Every correction must go through another kernel admission.
                allowRepair: false,
                replayOutput: executor.isReplay ? script(task.kind, userPrompt) : undefined,
                validateSchema(raw) {
                  const parsed = parseJsonLenient(raw);
                  if (!parsed.ok) return parsed;
                  return { ok: protocol.schema.safeParse(parsed.value).success };
                },
              });
              attempts.push(attempt);
              finalResponses.set(task.kind, attempt.rawText);
              const output = { text: attempt.rawText, finishReason: attempt.finishReason };
              const usage = executor.isReplay ? undefined : attempt.usage;
              recordProviderObservation(output, { wallMs: attempt.latencyMs, ...usage });
              return output;
            } catch (error) {
              executionError = (error instanceof Error ? error.message : String(error)).slice(0, 900) || "eval_model_execution_failed";
              throw error;
            }
          },
        }, access);
        if (signal.aborted) await activeKernel.cancelActive(task.id);
        await released;
        signal.throwIfAborted();
        const settled = taskSchema.parse(await activeKernel.readTask(task.id));
        tasks.push(settled);
        return settled;
      } finally {
        signal.removeEventListener("abort", abort);
      }
    }

    const gates: EvalGateResult[] = [];
    let project: ProjectUnderstandingTask | undefined;
    let jd: JdMatchTask | undefined;
    let coach: CoachGuidanceTask | undefined;

    if (evalCase.project) {
      for (const [file, text] of Object.entries(KERNEL_AGV_FILES)) {
        const destination = path.join(repository, file);
        await mkdir(path.dirname(destination), { recursive: true });
        await writeFile(destination, text);
      }
      const draft = await activeKernel.createTask({
        ...common,
        kind: "project_understanding",
        idempotencyKey: `${evalCase.id}-project`,
        objective: evalCase.project.request,
        project: { projectKey: "agv-dispatch-lite", label: "AGV Dispatch Lite", sourceText: evalCase.project.sourceText },
        budget: ROOT_BUDGET,
      }, access);
      const granted = ProjectUnderstandingTaskSchema.parse(await activeKernel.grantProject(draft.id, draft.revision, repository, access));
      project = await runTask(granted, ProjectUnderstandingTaskSchema, evalCase.project.request);
      gates.push(...gradeProject(project, evalCase.project, broker.reads));
    }

    const rootTaskId = project?.rootTaskId;
    const projectSummary = project?.project.understanding?.summary;
    if (evalCase.jd) {
      if (!project || projectSummary) {
        const draft = await activeKernel.createTask({
          ...common,
          kind: "jd_match",
          idempotencyKey: `${evalCase.id}-jd-match`,
          objective: projectSummary
            ? `${evalCase.jd.objective}\n项目理解摘要（仓库背景，不能作为本人经历或技能证据）：${projectSummary}`
            : evalCase.jd.objective,
          matching: evalCase.jd.material,
          ...(rootTaskId ? { parentTaskId: rootTaskId } : { budget: ROOT_BUDGET }),
        }, access);
        jd = await runTask(draft, JdMatchTaskSchema);
      }
      gates.push(...gradeJd(jd, evalCase.jd));
    }

    if (evalCase.coach) {
      if (rootTaskId && jd?.result) {
        const gaps = jd.result.proposals.filter(item => item.evidenceType === "gap").map(item => item.jdItem);
        const draft = await activeKernel.createTask({
          ...common,
          kind: "career_coach",
          idempotencyKey: `${evalCase.id}-career-coach`,
          objective: evalCase.coach.settings.goal,
          request: {
            ...evalCase.coach,
            input: `${evalCase.coach.input}\n项目理解摘要（仅作仓库背景）：${projectSummary}\n前序 JD 匹配待补证项：${gaps.join("、") || "无"}`,
          },
          parentTaskId: rootTaskId,
        }, access);
        coach = await runTask(draft, CoachGuidanceTaskSchema);
      }
      gates.push(...gradeCoach(coach));
    }

    await activeKernel.close();
    kernel = openKernel();
    const persisted = await kernel.listTasks();
    const expectedTaskCount = [evalCase.project, evalCase.jd, evalCase.coach].filter(Boolean).length;
    gates.push(gate("kernel_journal_persisted", "关闭并重开 SQLite 任务日志后保留任务结果", "phase",
      persisted.length === expectedTaskCount && tasks.every(task => {
        const saved = persisted.find(item => item.id === task.id);
        return saved?.revision === task.revision && saved.status === task.status
          && isDeepStrictEqual(persistedResult(saved), persistedResult(task));
      }), `重开后读取 ${persisted.length}/${expectedTaskCount} 项任务`));
    if (evalCase.coach) {
      const ledger = persisted.find(item => item.id === rootTaskId)?.rootLedger;
      gates.push(gate("kernel_shared_root", "三个阶段共享同一个根账及累计资源用量", "budget",
        Boolean(rootTaskId) && ledger?.rootTaskId === rootTaskId && ledger?.memberCount === 3 && persisted.length === 3
        && isDeepStrictEqual(ledger.budget, ROOT_BUDGET)
        && persisted.every(item => item.rootTaskId === rootTaskId && (item.id === rootTaskId || item.parentTaskId === rootTaskId)
          && isDeepStrictEqual(item.rootLedger, ledger))
        && ledger.usage.modelCalls === persisted.reduce((sum, item) => sum + item.usage.modelCalls, 0)
        && ledger.usage.toolCalls === persisted.reduce((sum, item) => sum + item.usage.toolCalls, 0)
        && ledger.usage.activeMs === persisted.reduce((sum, item) => sum + item.usage.activeMs, 0),
        ledger ? `${ledger.memberCount} 个成员，模型 ${ledger.usage.modelCalls} 次，工具 ${ledger.usage.toolCalls} 次` : undefined));
    }
    if (executionError) gates.push(gate("execution_error", "模型或通道执行成功", "schema", false, executionError));

    const firstAttempt = attempts[0];
    const attempt: EvalExecutionAttempt = {
      rawText: finalResponses.size > 1
        ? [...finalResponses].map(([phase, output]) => `${phase}\n${output}`).join("\n\n")
        : [...finalResponses.values()][0] ?? "",
      firstPassRawText: firstAttempt?.firstPassRawText ?? "",
      firstPassSchemaOk: attempts.length > 0 && !executionError && attempts.every(item => item.firstPassSchemaOk),
      repairAttempts: tasks.reduce((sum, item) => sum + countRepairs(item), 0),
      latencyMs: Math.round(performance.now() - startedAt),
      usage: attempts.reduce<EvalExecutionAttempt["usage"]>((usage, item) => sumEvalTokenUsage(usage, item.usage), undefined),
      billingMode: firstAttempt?.billingMode,
      modelLabelForPricing: firstAttempt?.modelLabelForPricing,
    };
    return { attempt, gates, sourceContext: trajectorySources(project, jd, coach), executionError };
  } finally {
    try {
      await kernel?.close();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
}
