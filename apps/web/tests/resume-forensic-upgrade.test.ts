import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultResumeView, projectResume, type FactBase, type ResumeView } from "@better-me/core";
import { RepoCrossAuditSummarySchema, type HarvestedProjectEvidence } from "@better-me/agent-contracts";
import { createInitialDocument, type BetterMeDocument } from "@better-me/storage";
import {
  auditBilingualAndCredentialConsistency,
  crossAuditResumeAgainstRepos,
} from "../src/lib/resume-forensic-audit";
import { buildProactiveResumeIntake } from "../src/lib/proactive-resume-intake";
import {
  compileAndVerifyRefactorPlan,
  createResumeAgentContext,
} from "../src/lib/resume-agent-context";
import {
  bindResumeProposalSources,
  getResumeRefactorReviewPlan,
  type ChatMessage,
} from "../src/services/agent-client";
import {
  buildAtsSafePrintableResumeHtml,
  buildForensicDiagnosisReportMarkdown,
  buildLocalEvidenceIndexMarkdown,
  verifyHtmlDigitalTextLayer,
} from "../src/lib/forensic-deliverables";

const t = (zh: string) => zh;

function createBenchmarkFixtureDoc(): { doc: BetterMeDocument; view: ResumeView } {
  const factBase: FactBase = {
    schemaVersion: 1,
    updatedAt: "2026-12-13T00:00:00.000Z",
    importSource: {
      fileName: "李明轩-全栈开发.pdf",
      importedAt: "2026-12-13T00:00:00.000Z",
      rawText: "OCR 恢复后的简历文本",
      ocrText: "OCR 恢复后的简历文本",
      unparsedLines: [],
      pdfAtsPreflight: {
        numPages: 2,
        extractedCharCount: 0,
        clickableLinkCount: 0,
        vectorPathOpCount: 1840,
        rasterImageOpCount: 0,
        fontTextOpCount: 0,
        diagnosis: "vector_outlined",
        severity: "critical",
      },
    },
    profile: {
      displayName: { zh: "测试候选人", en: "Alex Candidate" },
      headline: {
        zh: ".NET + Vue 全栈开发工程师（RCS / FMS）",
        en: "Full-Stack Developer with 3 years experience.. Familiar with AI,, and robotics.",
      },
      avatarUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      email: "private-test@example.invalid",
      phone: "13900009999",
      links: [{ label: "GitHub", url: "https://github.com/example/portfolio" }],
      traits: ["C#", ".NET 8", "Vue 3", "React", "TypeScript"],
      targetRoles: [{ zh: "全栈开发工程师" }],
      constraints: [],
    },
    experiences: [
      {
        id: "exp-rcs",
        type: "work",
        org: { zh: "某机器人自动化公司", en: "Robotics Corp" },
        title: { zh: ".NET 开发工程师", en: ".NET Software Engineer" },
        start: "2024-03",
        end: null,
        techStack: ["C#", "ABP", "EF Core", "Vue 3"],
        claims: [
          {
            id: "c-rcs-1",
            kind: "action",
            text: {
              zh: "参与 RCS 任务调度、设备管理模块，设计 Adapter 适配层并实现异常处理闭环。",
              en: "Developed task scheduling and device management modules with exception loop.",
            },
            tags: ["rcs"],
          },
        ],
      },
      {
        id: "exp-vision",
        type: "work",
        org: { zh: "某工业视觉公司", en: "Vision Robotics" },
        title: { zh: "软件工程师", en: "Software Engineer" },
        start: "2023-01",
        end: "2024-02",
        techStack: ["C#", "WPF"],
        claims: [
          {
            id: "c-ocr-1",
            kind: "action",
            text: {
              zh: "负责工件视觉检测链路，OCR 识别率达 90%，新设备接入周期降低 30%。",
              en: "Built workpiece inspection pipeline achieving 97% OCR accuracy and reducing onboarding time by 30%.",
            },
            tags: ["ocr"],
          },
        ],
      },
      {
        id: "exp-invest",
        type: "opensource",
        org: { zh: "InvestBrain", en: "InvestBrain" },
        title: { zh: "独立开发者", en: "Creator" },
        projectName: { zh: "InvestBrain 投资复盘工作台", en: "InvestBrain" },
        start: "2026-01",
        end: "2026-04",
        url: "https://github.com/example/investbrain",
        techStack: ["React", "TypeScript"],
        claims: [
          {
            id: "c-invest-1",
            kind: "action",
            text: {
              zh: "基于 React + TypeScript 构建投资复盘 PWA 应用。",
              en: "Built investment review PWA with React and TypeScript.",
            },
            tags: ["pwa"],
          },
        ],
      },
      {
        id: "exp-edu",
        type: "education",
        org: { zh: "某职业技术学院", en: "Vocational Institute" },
        title: {
          zh: "电子信息工程技术（大专）",
          en: "Associate Degree in Electronic Information Engineering",
        },
        start: "2019-09",
        end: "2022-06",
        techStack: [],
        claims: [],
      },
    ],
  };

  const view: ResumeView = {
    ...createDefaultResumeView(factBase, "2026-12-13T00:00:00.000Z"),
    id: "view-zh",
    name: "中文简历",
    locale: "zh",
    templateId: "clean-modern",
    profileVisibility: { photo: true, headline: true, email: true, phone: true, links: true },
  };

  const baseDoc = createInitialDocument("2026-12-13T00:00:00.000Z");
  const doc: BetterMeDocument = {
    ...baseDoc,
    activeResumeId: view.id,
    factBase,
    resumeViews: [view],
  };
  return { doc, view };
}

const sampleRepos: HarvestedProjectEvidence[] = [
  {
    id: "repo-fms",
    name: "FMS",
    relativePath: "FMS",
    detectedStack: ["C# / .NET", ".NET 10", "Vue 3", "PixiJS", "SignalR", "xUnit"],
    sourceVerified: true,
    sourceFileCount: 64,
    languageBreakdown: { "C#": 46, Vue: 12, TypeScript: 6 },
    gitActivity: { firstCommitDate: "2026-03-01", lastCommitDate: "2026-11-20", commitCount: 85, hasUncommittedChanges: false },
    testEvidence: {
      testFileCount: 6,
      testCaseCount: 20,
      frameworks: ["xUnit"],
      benchmarkSignals: ["含步进/响应延迟阈值断言（如 P95 毫秒级测试断言，属仿真或单测环境指标，面试须区分生产实测）"],
    },
    engineeringSignals: [
      {
        category: "scheduling_pathfinding",
        label: "多车任务分配、路径规划与交通死锁避让",
        summary: "检测到 A* / SIPP 路径搜索、Kuhn-Munkres/匈牙利任务匹配、路段互斥占用或死锁检测避让算法",
        evidenceFiles: ["src/Routing/AStarRouter.cs", "src/Scheduling/KuhnMunkresMatcher.cs"],
      },
    ],
    domainTags: ["robotics-scheduling", "realtime-observability"],
    depthScore: 78,
  },
  {
    id: "repo-erack",
    name: "ERack-RCS",
    relativePath: "RCS/ERack",
    detectedStack: ["C# / .NET", "ASP.NET Core / .NET 8", "ABP vNext", "Vue 3", "MES", "PLC"],
    sourceVerified: true,
    sourceFileCount: 120,
    languageBreakdown: { "C#": 88, Vue: 32 },
    gitActivity: { firstCommitDate: "2024-05-10", lastCommitDate: "2026-12-01", commitCount: 310, hasUncommittedChanges: true },
    engineeringSignals: [
      {
        category: "idempotency_conflict",
        label: "幂等防重与批量冲突预检",
        summary: "检测到重复工单/请求幂等识别、参数冲突拒绝或同批次编号预校验机制",
        evidenceFiles: ["Services/MesDispatchAppService.cs"],
      },
      {
        category: "retry_recovery",
        label: "分步异常恢复、跳过守卫与乱序回调聚合",
        summary: "检测到外部调用失败分次重试、可恢复步骤判定、关键步骤禁止跳过或同批乱序完成聚合逻辑",
        evidenceFiles: ["Services/TaskStepRecoveryService.cs"],
      },
      {
        category: "ai_diagnostic_fallback",
        label: "AI 辅助诊断、来源证据核验与规则回退",
        summary: "检测到跨源日志时间线/Text-to-SQL/Agent 证据绑定机制，并具备大模型不可用时的确定性规则回退",
        evidenceFiles: ["Diagnostics/CrossLogTimelineService.cs"],
      },
    ],
    domainTags: ["industrial-control", "backend-reliability", "stateful-recovery", "applied-ai"],
    depthScore: 86,
  },
  {
    id: "repo-invest",
    name: "InvestBrain",
    relativePath: "InvestBrain",
    detectedStack: ["React", "JavaScript", "SQLite WASM", "OPFS"],
    sourceVerified: true,
    sourceFileCount: 93,
    languageBreakdown: { JavaScript: 56, JSX: 35, TypeScript: 2 },
    gitActivity: { firstCommitDate: "2026-01-10", lastCommitDate: "2026-06-18", commitCount: 74, hasUncommittedChanges: false },
    domainTags: ["local-first-app"],
    depthScore: 42,
  },
];

test("P0 PDF vector_outlined 0-char trap, zh/en 90% vs 97% conflict, and CHSI Junior College credential checks work deterministically without PII", () => {
  const { doc, view } = createBenchmarkFixtureDoc();
  const projected = projectResume(doc.factBase, view);

  const audit = auditBilingualAndCredentialConsistency(doc.factBase);
  assert.equal(audit.pdfAtsPreflight?.diagnosis, "vector_outlined");
  assert.equal(audit.pdfAtsPreflight?.extractedCharCount, 0);
  assert.ok(audit.bilingualConflicts.some((c) => c.includes("90%") && c.includes("97%")), "must catch 90% vs 97% bilingual conflict");
  assert.ok(audit.bilingualConflicts.some((c) => c.includes("Junior College") && c.includes("Associate Degree")), "must catch CHSI Junior College wording");
  assert.ok(audit.bilingualConflicts.some((c) => c.includes("Engineering") && c.includes("Technology")), "must catch truncated major Technology");
  assert.ok(audit.bilingualConflicts.some((c) => c.includes("重复标点")), "must catch duplicate punctuation in English headline");
  assert.ok(audit.credibilityRisks.some((r) => r.includes("超链接数为 0")));

  const intake = buildProactiveResumeIntake(doc.factBase, view, projected, t);
  assert.equal(intake.findings[0]?.id, "pdf-vector-outlined", "P0 vector-outlined PDF trap must be top finding even after OCR");
  const serialized = JSON.stringify(intake);
  assert.ok(!serialized.includes("测试候选人"));
  assert.ok(!serialized.includes("private-test@example.invalid"));
  assert.ok(!serialized.includes("13900009999"));
});

test("crossAuditResumeAgainstRepos catches omitted FMS project, InvestBrain JS/JSX vs TS & 2026-04 vs 2026-06 drift, ERack dirty worktree & understated mechanisms, and 3-track ordering", () => {
  const { doc, view } = createBenchmarkFixtureDoc();
  const cross = crossAuditResumeAgainstRepos(doc.factBase, sampleRepos);

  assert.ok(cross.omittedHighValueProjects.some((s) => s.includes("FMS") && s.includes("20 项自动化测试")));
  assert.ok(cross.stackAndTimelineMismatches.some((s) => s.includes("InvestBrain") && s.includes("JavaScript 56") && s.includes("JSX 35")));
  assert.ok(cross.stackAndTimelineMismatches.some((s) => s.includes("2026-04") && s.includes("2026-06-18")));
  assert.ok(cross.stackAndTimelineMismatches.some((s) => s.includes("ERack-RCS") && s.includes("未提交修改")));
  assert.ok(cross.stackAndTimelineMismatches.some((s) => s.includes("FMS") && s.includes("P95")));
  assert.ok(cross.understatedMechanisms.some((s) => s.includes("幂等防重")));
  assert.ok(cross.understatedMechanisms.some((s) => s.includes("AI 辅助诊断")));
  assert.equal(cross.recommendedTrackOrdering.length, 3);

  const editCtx = createResumeAgentContext(doc.factBase, view, undefined, "2026-12-13", sampleRepos);
  assert.equal(editCtx.diagnostics?.pdfAtsPreflight?.diagnosis, "vector_outlined");
  assert.ok(editCtx.diagnostics?.repoCrossAudit?.omittedHighValueProjects.length);
  assert.ok(JSON.stringify(editCtx).length < 80_000, "enriched ResumeEditContext must stay well within 80KB contract");
});

test("authorized newAddition inserts omitted FMS project & RCS mechanism claim, blocks ungranted sourceProjectId, and exports ATS-verified 4-piece deliverable kit", () => {
  const { doc, view } = createBenchmarkFixtureDoc();
  const editCtx = createResumeAgentContext(doc.factBase, view, undefined, "2026-12-13", sampleRepos);

  const rawReply: ChatMessage = {
    id: "assistant-forensic-plan",
    role: "assistant",
    content: "已完成跨仓库取证与重构方案。",
    actions: [
      {
        type: "resume_refactor_plan",
        title: "工业软件与机器人调度全栈重构方案",
        subtitle: "补齐 FMS 调度仿真平台，深化 RCS 幂等与异常恢复",
        targetPageBudget: 2,
        headlineProposal: {
          originalText: ".NET + Vue 全栈开发工程师（RCS / FMS）",
          zh: ".NET 工业软件与机器人调度全栈工程师（RCS / 多系统集成 / AI 辅助诊断）",
          en: ".NET Full-Stack Engineer — Robotics Scheduling (RCS/FMS), Industrial Integration & Applied AI",
          rationale: "收敛分散标签，突出工业调度与复杂状态恢复主线。",
        },
        modules: [
          {
            id: "mod-rcs-update",
            sectionLabel: "RCS · 搬运任务编排与分步异常恢复",
            targetRef: { kind: "claim_text", experienceId: "exp-rcs", claimId: "c-rcs-1", locale: "zh" },
            proposedZh: "参与半导体电子料架与 RCS 系统研发，打通料架、立库、机台与传递窗搬运链路；针对临时通信故障设计分次重试、失败步骤追踪与关键派车步骤禁止跳过守卫。",
            proposedEn: "Co-developed semiconductor eRack & RCS workflows across racks, AS/RS, tools, and airlocks with staged retries, recoverable-step tracking, and skip guards on critical dispatch steps.",
            ownership: "team-slice",
            rationale: "用源码中已实现的步骤级恢复与禁止跳过守卫替代笼统的异常处理闭环。",
            evidenceFiles: ["Services/TaskStepRecoveryService.cs"],
            trackFit: ["industrial", "general-fullstack"],
            companionInterviewNote: {
              zh: "说明外部接口超时但物理设备可能已动作，因此派车步骤禁止直接跳过，需先核对在途状态；注意区分已联调上线版本与本地未提交细化逻辑。",
              en: "Explain that physical equipment may have partially executed on timeout, so critical dispatch steps forbid blind skipping.",
            },
          },
          {
            id: "mod-rcs-add-mes",
            sectionLabel: "RCS · 新增 MES 派工幂等与日志 AI 诊断回退",
            newAddition: {
              kind: "new_claim",
              sourceProjectId: "repo-erack",
              experienceId: "exp-rcs",
            },
            proposedZh: "负责 MES 派工接口幂等防重与参数冲突校验，并构建跨任务/接口/PLC 日志事件时间线诊断模块，支持大模型不可用时的规则引擎诊断回退。",
            proposedEn: "Implemented MES dispatch idempotency and conflict validation, plus a cross-log timeline diagnostic module with deterministic rule fallback when LLMs are unavailable.",
            ownership: "hand-coded",
            rationale: "增补 ERack 源码中极具区分度的幂等防重与工业 AI 规则回退案例。",
            evidenceFiles: ["Services/MesDispatchAppService.cs", "Diagnostics/CrossLogTimelineService.cs"],
            trackFit: ["industrial", "general-fullstack", "ai-application"],
          },
          {
            id: "mod-fms-add",
            sectionLabel: "新增项目 · AGV/AMR 车队调度与数字孪生仿真平台 (FMS)",
            newAddition: {
              kind: "new_project",
              sourceProjectId: "repo-fms",
              projectTitleZh: "AGV / AMR 车队调度与数字孪生仿真平台（FMS）",
              projectTitleEn: "AGV / AMR Fleet Management & Digital-Twin Simulation Platform (FMS)",
              roleTitleZh: "核心研发（仿真平台）",
              roleTitleEn: "Developer (Simulation Platform)",
              periodStart: "2026-03",
              periodEnd: "2026-11",
              techStack: [".NET 10", "C#", "Vue 3", "PixiJS", "SignalR"],
              simulationOnly: true,
            },
            proposedZh: "围绕多车物料搬运构建调度仿真平台，在合成地图场景中通过 20 项自动化测试验证 Kuhn-Munkres 任务匹配、A* 路径规划、窄道会车避让与 25 台仿真车辆步进耗时断言。",
            proposedEn: "Built a multi-vehicle fleet simulation platform verifying Kuhn-Munkres assignment, A* routing, narrow-corridor avoidance, and 25-vehicle step latency assertions across 20 automated tests on synthetic maps.",
            ownership: "ai-assisted-spec",
            rationale: "补齐本机最具竞争力的调度算法与仿真测试资产，同时严守仿真环境口径。",
            evidenceFiles: ["src/Routing/AStarRouter.cs", "src/Scheduling/KuhnMunkresMatcher.cs"],
            trackFit: ["industrial"],
            companionInterviewNote: {
              zh: "明确说明 25 车 P95 < 50ms 为合成地图仿真步进断言而非真实工厂产线指标，并坦诚说明架构设计与 AI 辅助编码分工。",
              en: "Clarify upfront that the 25-vehicle P95 < 50ms metric is a synthetic simulation assertion, not a live factory metric.",
            },
          },
          {
            id: "mod-ungranted-project",
            sectionLabel: "未授权项目（应被拦截）",
            newAddition: {
              kind: "new_project",
              sourceProjectId: "repo-not-granted",
              projectTitleZh: "未授权幽灵项目",
            },
            proposedZh: "不应通过绑定校验。",
            rationale: "测试未勾选仓库时的安全拦截。",
          },
        ],
      },
    ],
  };

  // Only authorize repo-fms and repo-erack
  const bound = bindResumeProposalSources(rawReply, editCtx, [sampleRepos[0]!, sampleRepos[1]!]);
  const plan = getResumeRefactorReviewPlan(bound.actions![0]!);
  assert.ok(plan);
  assert.equal(plan.modules.length, 3, "ungranted sourceProjectId module must be filtered out of reviewable plan");
  assert.ok(!plan.modules.some((m) => m.id === "mod-ungranted-project"));

  const selectedIds = new Set(["__headline__", ...plan.modules.map((m) => m.id)]);
  const { candidateDoc, report } = compileAndVerifyRefactorPlan(doc, plan, selectedIds, {
    autoTrimToBudget: true,
    now: "2026-12-13T12:00:00.000Z",
  });

  assert.equal(report.schemaValid, true, "compiled candidateDoc with inserted project & claim must pass DocumentSchema");
  assert.equal(report.enPhotoHidden, true);
  assert.equal(report.companionNotesAdded, 2);

  const fmsExp = candidateDoc.factBase.experiences.find((e) => e.id === "exp-repo-repo-fms");
  assert.ok(fmsExp, "new FMS project experience must be inserted into FactBase");
  const eduIdx = candidateDoc.factBase.experiences.findIndex((e) => e.type === "education");
  const fmsIdx = candidateDoc.factBase.experiences.findIndex((e) => e.id === "exp-repo-repo-fms");
  assert.ok(fmsIdx < eduIdx, "inserted project should be placed before education section");

  const rcsExp = candidateDoc.factBase.experiences.find((e) => e.id === "exp-rcs")!;
  assert.ok(rcsExp.claims.some((c) => c.id === "new-claim-mod-rcs-add-mes" && c.text.zh.includes("MES 派工接口幂等防重")));
  assert.ok(rcsExp.claims.some((c) => c.kind === "interview" && c.text.zh.includes("禁止直接跳过")));

  // Verify 4-piece deliverables
  const diagMd = buildForensicDiagnosisReportMarkdown({ doc: candidateDoc, plan, report, mountedProjects: sampleRepos });
  assert.match(diagMd, /正文已被转为矢量轮廓/);
  assert.match(diagMd, /三套岗位赛道简历排序方案/);
  assert.match(diagMd, /Services\/MesDispatchAppService\.cs/);

  const evidenceMd = buildLocalEvidenceIndexMarkdown({ doc: candidateDoc, plan, mountedProjects: sampleRepos });
  assert.match(evidenceMd, /⚠️ 含未提交修改/);
  assert.match(evidenceMd, /JavaScript: 56, JSX: 35, TypeScript: 2/);
  assert.match(evidenceMd, /合成地图仿真步进断言/);

  const zhHtml = buildAtsSafePrintableResumeHtml(candidateDoc, "zh");
  const enHtml = buildAtsSafePrintableResumeHtml(candidateDoc, "en");
  const zhCheck = verifyHtmlDigitalTextLayer(zhHtml);
  const enCheck = verifyHtmlDigitalTextLayer(enHtml);
  assert.equal(zhCheck.passesAtsTextLayer, true);
  assert.equal(enCheck.passesAtsTextLayer, true);
  assert.ok(zhCheck.clickableLinkCount >= 2, "exported HTML must preserve clickable mailto/GitHub links");
  assert.ok(zhHtml.includes("AGV / AMR 车队调度与数字孪生仿真平台"));
  assert.ok(enHtml.includes("Kuhn-Munkres assignment"));
  assert.ok(!zhHtml.includes("禁止直接跳过，需先核对在途状态"), "private interview defense notes must never leak into exported HTML resume");
  assert.ok(!enHtml.includes("data:image/png;base64"), "EN ATS HTML must never embed avatar photo");
});

test("a backend repository suggests checking concrete contributions, never invented career highlights", () => {
  const {doc}=createBenchmarkFixtureDoc();
  const ledger:HarvestedProjectEvidence={id:"inventory",name:"InventoryLedger",relativePath:"InventoryLedger",
    sourceVerified:true,sourceFileCount:3,detectedStack:[".NET"],domainTags:["backend-reliability"],
    engineeringSignals:[{category:"idempotency_conflict",label:"重复请求去重",summary:"发现重复请求判断",evidenceFiles:["Order.cs"]}]};
  const audit=crossAuditResumeAgainstRepos(doc.factBase,[ledger]);
  const text=audit.recommendedTrackOrdering.join(" ");
  assert.match(text,/InventoryLedger/);
  assert.match(text,/本人/);
  assert.doesNotMatch(text,/独立交付|实时推送|分布式异常补偿|工控经验/);
  assert.match(audit.omittedHighValueProjects.join(" "),/Order.cs/);
  const unverified=crossAuditResumeAgainstRepos(doc.factBase,[{...ledger,sourceVerified:false,sourceFileCount:0}]);
  assert.equal(unverified.recommendedRepoIds.length,0);
  assert.equal(unverified.recommendedTrackOrdering.length,0);
});

test("an identified but thin project gets mechanism-specific questions, including verification and team boundaries", () => {
  const {doc,view}=createBenchmarkFixtureDoc();
  const entry=doc.factBase.experiences[2]!;
  entry.projectName={zh:"ImportLedger"};
  entry.org={zh:"合成公司"};
  entry.techStack=["错误行定位"];
  entry.claims[0]!.text={zh:"参与项目开发。"};
  const repo:HarvestedProjectEvidence={id:"ledger", name:"ImportLedger",relativePath:"projects/ImportLedger",sourceVerified:true,
    sourceFileCount:2,detectedStack:["TypeScript"],engineeringSignals:[
      {category:"field_tooling_simulation",label:"批量导入校验",summary:"可能存在导入校验",evidenceFiles:["ImportRows.ts"]},
      {category:"retry_recovery",label:"重试恢复",summary:"可能存在重试",evidenceFiles:["RetryConsumer.ts"]},
    ]};
  const intake=buildProactiveResumeIntake(doc.factBase,view,projectResume(doc.factBase,view),t);
  const findings=intake.crossAuditRepos!([repo]);
  const questions=findings.understatedMechanisms;
  assert.equal(questions.length,2);
  assert.match(questions[0]!, /ImportRows\.ts.*本人.*团队/);
  assert.match(questions[0]!, /错误行|无效行/);
  assert.match(questions[1]!, /RetryConsumer\.ts.*重试.*验证/);
  assert.doesNotMatch(questions.join(" "),/源码含|技术深度低估/);
  const context=createResumeAgentContext(doc.factBase, view, undefined, "2026-12-15", [repo]);
  assert.deepEqual(context.diagnostics?.repoCrossAudit?.understatedMechanisms,questions);
});

test("shared parent folders and nearby domain terms cannot assign a project to unrelated work", () => {
  const {doc}=createBenchmarkFixtureDoc();
  const repo:HarvestedProjectEvidence={...sampleRepos[1]!,name:"OtherLedger", relativePath:"InvestBrain/OtherLedger"};
  const findings=crossAuditResumeAgainstRepos(doc.factBase,[repo]);
  assert.equal(findings.understatedMechanisms.length,0);
  const question=findings.omittedHighValueProjects[0]!;
  assert.match(question,/OtherLedger.*MesDispatchAppService\.cs/);
  assert.match(question,/重复|冲突/);
  assert.match(question,/本人.*团队.*验证/);
});

test("a tentative scan does not prove test execution, personal dates or framework choice", () => {
  const {doc}=createBenchmarkFixtureDoc();
  const data=crossAuditResumeAgainstRepos(doc.factBase,[sampleRepos[0]!,{...sampleRepos[2]!,detectedStack:["JavaScript"]}]);
  assert.match(data.omittedHighValueProjects[0]!, /未运行|未执行/);
  const warnings=data.stackAndTimelineMismatches.join(" ");
  assert.doesNotMatch(warnings,/React|建议更新项目周期/);
  assert.match(warnings,/本人.*参与/);
});

test("project questions fit the Agent contract even with long private paths and names", () => {
  const { doc, view } = createBenchmarkFixtureDoc();
  const large: HarvestedProjectEvidence = {
    ...sampleRepos[0]!,
    name: "测试候选人-" + "X".repeat(150),
    detectedStack: Array(5).fill("C".repeat(80)),
    engineeringSignals: [{
      ...sampleRepos[0]!.engineeringSignals![0]!,
      label: "调度".repeat(60),
      evidenceFiles: ["测试候选人/" + "nested/".repeat(22) + "Route.cs", "nested/".repeat(22) + "Task.cs"],
    }],
  };
  const context = createResumeAgentContext(doc.factBase, view, undefined, "2026-12-15", [large]);
  const report = RepoCrossAuditSummarySchema.parse(context.diagnostics?.repoCrossAudit);
  assert.match(report.omittedHighValueProjects[0]!, /Route\.cs.*本人.*验证/);
  assert.doesNotMatch(JSON.stringify(report), /测试候选人/);
});

test("a specific action in a claim already answers a lead but stack labels alone do not", () => {
  const { doc } = createBenchmarkFixtureDoc();
  const entry = doc.factBase.experiences[2]!;
  entry.techStack.push("批内去重");
  entry.claims[0]!.text = { zh: "参与开发。" };
  const repo = { ...sampleRepos[2]!, engineeringSignals: [sampleRepos[1]!.engineeringSignals![0]!] };
  assert.equal(crossAuditResumeAgainstRepos(doc.factBase, [repo]).understatedMechanisms.length, 1);
  entry.claims[0]!.text = { zh: "负责批内去重，按订单号检测重复流水并返回行号。" };
  assert.equal(crossAuditResumeAgainstRepos(doc.factBase, [repo]).understatedMechanisms.length, 0);
});

test("a repository can have both row validation and batch deduplication, unrelated simulation keywords do not close either lead", () => {
  const { doc } = createBenchmarkFixtureDoc();
  const entry = doc.factBase.experiences[2]!;
  const repo: HarvestedProjectEvidence = { ...sampleRepos[2]!, engineeringSignals: [
    { category: "idempotency_conflict", label: "批内去重", summary: "批内重复流水", evidenceFiles: ["importRows.js"] },
    { category: "field_tooling_simulation", label: "导入校验与错误行定位", summary: "定位无效行", evidenceFiles: ["importRows.js"] },
  ] };
  entry.claims[0]!.text = { zh: "负责接口仿真对接和支付请求幂等校验。" };
  const findings = crossAuditResumeAgainstRepos(doc.factBase, [repo]);
  assert.equal(findings.understatedMechanisms.length, 2);
  assert.match(findings.understatedMechanisms[0]!, /importRows\.js.*同一批/);
  entry.claims[0]!.text = { zh: "实现批内去重，返回异常行号并通过手工复测。" };
  assert.equal(crossAuditResumeAgainstRepos(doc.factBase, [repo]).understatedMechanisms.length, 0);
  const omitted = { ...repo, name: "ReconBatch", relativePath: "ReconBatch" };
  const leads = crossAuditResumeAgainstRepos(doc.factBase, [omitted]).omittedHighValueProjects;
  assert.match(leads[0]!, /importRows\.js.*同一批.*错误行/);
});

test("a partial English token does not attach a different repo to an existing entry", () => {
  const { doc } = createBenchmarkFixtureDoc();
  const audit = crossAuditResumeAgainstRepos(doc.factBase, [{ ...sampleRepos[1]!, name: "Brain", relativePath: "Brain" }]);
  assert.equal(audit.understatedMechanisms.length, 0);
  assert.match(audit.omittedHighValueProjects[0]!, /Brain/);
});
