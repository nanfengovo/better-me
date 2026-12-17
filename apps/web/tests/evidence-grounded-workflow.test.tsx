/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultResumeView, projectResume, projectedResumeToRenderCvYaml, type FactBase } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";
import { projectedResumeToDocx } from "../src/lib/docx-export";
import {
  applyFactAuditDecisionToFactBase,
  applyResumeProposal,
  compileAndVerifyRefactorPlan,
} from "../src/lib/resume-agent-context";
import { buildProactiveResumeIntake, formatFactAuditDecisionSummary } from "../src/lib/proactive-resume-intake";
import { scanResumeSensitiveTerms, type SensitiveTermRule } from "../src/lib/local-privacy-guard";

const t = (zh: string) => zh;

function sampleFactBase(): FactBase {
  return {
    schemaVersion: 1,
    updatedAt: "2026-11-30T10:00:00.000Z",
    profile: {
      displayName: { zh: "林知行", en: "Zhixing Lin" },
      headline: { zh: "C# / .NET / Vue 3 / TypeScript 开发工程师", en: "C# Developer" },
      traits: ["服务 HeliosSemi 与 NordicChip 等工业客户"],
      traitTranslations: {
        "服务 HeliosSemi 与 NordicChip 等工业客户": "Served HeliosSemi and NordicChip industrial clients",
      },
      links: [{ label: "GitHub", url: "https://github.com/example/sample-portfolio" }],
      targetRoles: [],
      constraints: ["不出差"],
    },
    experiences: [
      {
        id: "exp-starriver",
        type: "work",
        org: { zh: "星河智控有限公司", en: "StarRiver Automation" },
        title: { zh: "全栈开发工程师", en: "Full-Stack Engineer" },
        start: "2024-06",
        end: "2026-08",
        techStack: ["ASP.NET Core 8", "ABP vNext", "Vue 3"],
        claims: [
          {
            id: "c-estimate",
            kind: "action",
            text: { zh: "设计设备适配层，新设备接入周期降低 30%，代码复用率提升 40%。" },
            tags: [],
          },
          {
            id: "c-verified",
            kind: "metric",
            text: { zh: "稳定支撑最多 24 台不同类型调度节点并发运行。" },
            metric: { value: 24, unit: "台", confirmed: true },
            tags: [],
          },
        ],
      },
      {
        id: "proj-betterme",
        type: "opensource",
        org: { zh: "BetterMe — Local-First AI Agent 工作台" },
        title: { zh: "独立开发者" },
        start: "2026-03",
        end: null,
        techStack: ["TypeScript", "React", "Electron", "MCP"],
        claims: [
          {
            id: "c-bm",
            kind: "action",
            text: { zh: "构建 Local-First 个人职业 AI Agent 工作台。" },
            tags: [],
          },
        ],
      },
    ],
  };
}

test("buildProactiveResumeIntake flags unverified percentages as audit items instead of celebrating them as strengths", () => {
  const fb = sampleFactBase();
  const view = createDefaultResumeView(fb, fb.updatedAt);
  const projected = projectResume(fb, view);
  const intake = buildProactiveResumeIntake(fb, view, projected, t, {
    sensitiveRules: [
      { id: "r-nordic", term: "NordicChip", policy: "redact_all" },
      { id: "r-helios", term: "HeliosSemi", policy: "allow_zh_public_redact_en" },
    ],
  });

  // Only the 1 confirmed metric (24 台) counts as verified strength; unconfirmed 30%/40% enters findings + factAuditItems!
  assert.ok(intake.strengths.some((s) => s.includes("1 条经你本人确认基线")));
  assert.ok(intake.findings.some((f) => f.id === "unverified-metrics"));
  assert.ok(intake.findings.some((f) => f.id === "nda-sensitive-terms"));
  assert.ok(intake.factAuditItems.some((item) => item.claimId === "c-estimate" && item.signalKind === "unverified_metric"));
  assert.ok(intake.factAuditItems.some((item) => item.experienceId === "proj-betterme" && item.signalKind === "ai_vibe_project"));

  // Apply 1-click audit decisions directly to FactBase
  const estimateItem = intake.factAuditItems.find((i) => i.claimId === "c-estimate")!;
  const bmItem = intake.factAuditItems.find((i) => i.experienceId === "proj-betterme")!;
  let updatedFb = applyFactAuditDecisionToFactBase(fb, estimateItem, "estimate_remove");
  updatedFb = applyFactAuditDecisionToFactBase(updatedFb, bmItem, "ai_assisted_spec");

  assert.equal(updatedFb.experiences[1]!.ownership, "ai-assisted-spec");
  assert.ok(updatedFb.experiences[0]!.claims[0]!.tags.includes("estimate-needs-rewrite"));

  const summary = formatFactAuditDecisionSummary(
    intake.factAuditItems,
    { [estimateItem.id]: "estimate_remove", [bmItem.id]: "ai_assisted_spec" },
    t,
  );
  assert.match(summary, /必须删除该百分比/);
  assert.match(summary, /ai-assisted-spec/);
});

test("scanResumeSensitiveTerms supports allow_zh_public_redact_en split policy for HeliosSemi vs redact_all for NordicChip", () => {
  const fb = sampleFactBase();
  const rules: SensitiveTermRule[] = [
    { id: "r-helios", term: "HeliosSemi", policy: "allow_zh_public_redact_en", replacementEn: "Tier-1 global industrial clients" },
    { id: "r-nordic", term: "NordicChip", policy: "redact_all" },
  ];

  const zhView = createDefaultResumeView(fb, fb.updatedAt);
  const enView = { ...zhView, id: "en-view", locale: "en" as const, templateId: "en-ats" };

  const zhHits = scanResumeSensitiveTerms(projectResume(fb, zhView), rules);
  const enHits = scanResumeSensitiveTerms(projectResume(fb, enView), rules);

  // In ZH: NordicChip is flagged, HeliosSemi is allowed
  assert.equal(zhHits.some((h) => h.term === "NordicChip"), true);
  assert.equal(zhHits.some((h) => h.term === "HeliosSemi"), false);

  // In EN: BOTH HeliosSemi and NordicChip are flagged!
  assert.equal(enHits.some((h) => h.term === "NordicChip"), true);
  assert.equal(enHits.some((h) => h.term === "HeliosSemi"), true);
});

test("applyResumeProposal and compileAndVerifyRefactorPlan save ownership & companion interview notes privately (excluded from exports)", () => {
  const fb = sampleFactBase();
  const view = createDefaultResumeView(fb, fb.updatedAt);
  const doc: BetterMeDocument = {
    documentId: "doc-test",
    factBase: fb,
    resumeViews: [view],
    activeResumeId: view.id,
  };

  // This test exercises preservation of reviewed ownership, not a model assigning it.
  fb.experiences[0]!.claims[0]!.ownership = "hand-coded";
  // 1. Single proposal approval with ownership + companionInterviewNote
  const singleApplied = applyResumeProposal(doc, {
    targetRef: { kind: "claim_text", experienceId: "exp-starriver", claimId: "c-estimate", locale: "zh" },
    originalText: "设计设备适配层，新设备接入周期降低 30%，代码复用率提升 40%。",
    proposedText: "设计并落地 Adapter 设备适配层，隔离外围协议差异并支撑多产线复用。",
    ownership: "hand-coded",
    companionInterviewNote: {
      zh: "原简历 30%/40% 系粗略估算已删除，面试重点讲 Adapter 接口抽象。",
      en: "Removed unmeasured estimates; walk through the Adapter abstraction instead.",
    },
  });
  assert.equal(singleApplied.ok, true);
  if (!singleApplied.ok) return;

  const isoBase = singleApplied.document.resumeViews[0]!.isolatedFactBase!;
  const updatedClaim = isoBase.experiences[0]!.claims.find((c) => c.id === "c-estimate")!;
  assert.equal(updatedClaim.ownership, "hand-coded");
  const defenseClaim = isoBase.experiences[0]!.claims.find((c) => c.kind === "interview");
  assert.ok(defenseClaim, "Private companion interview claim was created");

  // Confirm projected resume & RenderCV export strip `kind === "interview"`!
  const projectedAfter = projectResume(singleApplied.document.factBase, singleApplied.document.resumeViews[0]!);
  assert.ok(!JSON.stringify(projectedAfter).includes("原简历 30%/40% 系粗略估算已删除"));
  const rendercv = projectedResumeToRenderCvYaml(projectedAfter);
  assert.ok(!rendercv.yaml.includes("原简历 30%/40% 系粗略估算已删除"));

  // 2. Whole-resume bilingual refactor compile gate + auto-provisioning ZH & EN ATS views
  const { candidateDoc, report } = compileAndVerifyRefactorPlan(
    doc,
    {
      title: "双语去现场化重构",
      targetPageBudget: 2,
      headlineProposal: {
        originalText: "C# / .NET / Vue 3 / TypeScript 开发工程师",
        zh: "全栈开发工程师（.NET / Vue 3 / AI 应用）",
        en: "Full-Stack Software Engineer (.NET / TypeScript / Vue 3)",
        rationale: "拓宽窄头衔",
      },
      modules: [
        {
          id: "m1",
          sectionLabel: "BetterMe 项目归属重构",
          targetRef: { kind: "claim_text", experienceId: "proj-betterme", claimId: "c-bm", locale: "zh" },
          originalText: "构建 Local-First 个人职业 AI Agent 工作台。",
          proposedZh: "独立定义 FactBase 单事实源数据架构，以 Spec-Driven 方式结合 AI Coding Agent 完成端到端验收。",
          proposedEn: "Defined the FactBase local-first architecture and drove full-cycle verification via Spec-Driven AI-assisted engineering.",
          ownership: "ai-assisted-spec",
          rationale: "诚实标注 Spec-Driven 归属度",
          companionInterviewNote: {
            zh: "坦诚说明架构与产品自己主导，编码采用 Spec-Driven AI 辅助交付。",
            en: "Explain that product architecture and verification were owned directly using Spec-Driven AI-assisted coding.",
          },
        },
      ],
    },
    new Set(["__headline__", "m1"]),
    { sensitiveRules: [] },
  );

  assert.equal(report.schemaValid, true);
  assert.equal(report.withinPageBudget, true);
  assert.equal(report.enPhotoHidden, true);
  assert.equal(report.companionNotesAdded, 1);
  assert.equal(candidateDoc.resumeViews.some((v) => v.locale === "zh"), true);
  assert.equal(candidateDoc.resumeViews.some((v) => v.locale === "en" && v.templateId === "en-ats"), true);
  // Suppress unused import check if any
  assert.equal(typeof projectedResumeToDocx, "function");
});
