/** @jsxRuntime automatic */
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  FileCode2,
  FileDiff,
  FileText,
  Lock,
  PlusCircle,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import { inventoryDigest, type HarvestedProjectEvidence } from "@better-me/agent-contracts";
import type { BetterMeDocument } from "@better-me/storage";
import type { BoundResumeRefactorModuleItem, ResumeRefactorPlanViewData } from "../../services/agent-client";
import type { RefactorBlocker } from "../../lib/refactor-plan-write";
import { compileAndVerifyRefactorPlan } from "../../lib/resume-agent-context";

type ForensicDeliverablesModule = typeof import("../../lib/forensic-deliverables");
import type { TranslateFn } from "./AgentReplyActionsCard";

export interface ResumeRefactorCanvasProps {
  plan: ResumeRefactorPlanViewData;
  doc: BetterMeDocument;
  mountedProjects?: readonly HarvestedProjectEvidence[];
  isDark: boolean;
  t: TranslateFn;
  copiedId: string | null;
  onCopy: (text: string, id: string) => void;
  onApplyDocument: (nextDoc: BetterMeDocument, summaryLabel: string, source: BetterMeDocument) => Promise<boolean> | boolean;
  onClose: () => void;
}

function ownershipBadgeLabel(ownership: string | undefined, t: TranslateFn): { text: string; tone: string } | null {
  if (ownership === "hand-coded") {
    return { text: t("L1 · 本人编写", "L1 · Hand-coded"), tone: "emerald" };
  }
  if (ownership === "team-slice") {
    return { text: t("L2 · 团队成果个人切片", "L2 · Team slice"), tone: "amber" };
  }
  if (ownership === "ai-assisted-spec") {
    return { text: t("L3 · AI 辅助开发", "L3 · Spec-Driven AI"), tone: "sky" };
  }
  return null;
}

const projectFields = [
  ["projectTitleZh", "项目名称", "Project name", 200],
  ["roleTitleZh", "本人角色", "Your role", 160],
  ["periodStart", "开始月份（YYYY-MM）", "Start (YYYY-MM)", 32],
  ["periodEnd", "结束月份（YYYY-MM 或至今）", "End (YYYY-MM or present)", 32],
  ["projectTitleEn", "英文项目名（选填）", "English project name (optional)", 200],
  ["roleTitleEn", "英文角色（选填）", "English role (optional)", 160],
] as const;
type ProjectField = typeof projectFields[number][0];
type ProjectOverrides = Partial<Record<ProjectField, string>>;

function blockerMessage(issue: RefactorBlocker, t: TranslateFn) {
  switch (issue.code) {
    case "unbound": return t("无法确认原稿版本，请在当前简历重新生成建议。", "Regenerate suggestions for the current résumé to verify the source version.");
    case "approved": return t("已确认的投递稿不能直接改写，请先创建副本。", "Duplicate this approved edition before editing.");
    case "incomplete": return t("请补齐项目名称、本人角色和有效的起止月份，结束时间不能早于开始时间。", "Enter a project name, role and valid dates in chronological order.");
    case "unverified": return t("来源未经核验，请取消勾选。", "Deselect this item. Its source could not be verified.");
    case "unsupported": return t("原文不足以支持新稿中的数字、贡献或交付范围。请取消勾选，补充本人事实后重新生成。", "The source does not support the new figures, contribution or delivery scope. Deselect the item and add the missing facts before regenerating.");
    case "confirmation": return t("请在此项中确认本人贡献，或取消勾选。", "Confirm your contribution below or deselect this item.");
    case "hidden": return t("此项在当前版本中不可见。请先显示相应模块或取消勾选。", "Show the section in this edition or deselect this item.");
    case "budget": return t("勾选的要点超过自动精简上限，请关闭自动精简或减少勾选。", "Selected edits exceed the limit. Turn off auto-trimming or select fewer edits.");
    case "collision": return t("编号或内容与已有记录冲突，请核对后重新生成。", "An existing record conflicts with this item. Review it and regenerate.");
    case "stale": return t("原稿已变更，请取消勾选或重新生成建议。", "The source has changed. Deselect this item or regenerate suggestions.");
  }
}

const RefactorModuleCard = memo(function RefactorModuleCard({
  mod,
  checked,
  isDark,
  localeFilter,
  t,
  onToggle,
  onProjectChange,
  confirmed,
  onConfirm,
}: {
  mod: BoundResumeRefactorModuleItem;
  checked: boolean;
  confirmed: boolean;
  onConfirm: (id: string, checked: boolean) => void;
  isDark: boolean;
  localeFilter: "both" | "zh" | "en";
  t: TranslateFn;
  onToggle: (id: string) => void;
  onProjectChange: (id: string, key: ProjectField, value: string) => void;
}) {
  const ownBadge = ownershipBadgeLabel(mod.ownership, t);
  return (
    <section
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 240px" }}
      className={`rounded-xl border p-4 space-y-2.5 transition ${
        checked
          ? isDark
            ? "border-teal-500/40 bg-teal-500/[0.04]"
            : "border-teal-300 bg-teal-50/25"
          : isDark
            ? "border-white/10 bg-white/[0.02]"
            : "border-slate-200 bg-white"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold">
          <input
            type="checkbox"
            checked={checked}
            onChange={() => onToggle(mod.id)}
            className="accent-teal-600"
          />
          <span>{mod.sectionLabel}</span>
        </label>

        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          {mod.newAddition && (
            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/35 bg-indigo-500/12 px-2 py-0.5 font-semibold text-indigo-700 dark:text-indigo-300">
              <PlusCircle size={10} />
              {mod.newAddition.kind === "new_project"
                ? t("新增项目（待本人确认）", "New project (confirm contribution)")
                : t("新增源码机制要点", "New Repo-Backed Mechanism")}
            </span>
          )}
          {mod.newAddition?.simulationOnly && (
            <span className="rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
              {t("仿真测试环境指标", "Simulation Benchmark")}
            </span>
          )}
          {mod.trackFit?.map((track) => (
            <span
              key={track}
              className="rounded-full border border-slate-400/35 bg-slate-500/10 px-2 py-0.5 font-medium text-slate-700 dark:text-slate-300"
            >
              {track === "industrial"
                ? t("工业/调度赛道", "Industrial Track")
                : track === "general-fullstack"
                  ? t("通用后端/全栈", "General Full-Stack")
                  : t("AI 应用赛道", "Applied AI Track")}
            </span>
          ))}
          {ownBadge && (
            <span className="rounded-full border border-teal-500/30 bg-teal-500/10 px-2 py-0.5 font-semibold text-teal-700 dark:text-teal-300">
              {ownBadge.text}
            </span>
          )}
        </div>
      </div>

      {mod.newAddition?.kind === "new_project" && (
        <fieldset disabled={!checked} className="grid gap-2 md:grid-cols-2 text-xs">
          <legend className="mb-2 font-semibold">{t("确认项目事实", "Confirm project details")}</legend>
          {projectFields.map(([key, zh, en, max]) => (
            <label key={key} className="grid gap-1">
              <span>{t(zh, en)}</span>
              <input name={key} value={mod.newAddition?.[key] ?? ""} maxLength={max}
                className="rounded border border-slate-400/50 bg-transparent px-2 py-1.5"
                onChange={e => onProjectChange(mod.id, key, e.target.value)} />
            </label>
          ))}
        </fieldset>
      )}

      <div className="grid gap-2.5 md:grid-cols-2 text-xs">
        <div className={`rounded-lg border p-3 ${isDark ? "border-white/10 bg-black/20 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600"}`}>
          <div className="text-[10px] font-semibold opacity-70 mb-1">
            {mod.newAddition ? t("源码取证来源", "Repo Evidence Source") : t("原稿内容", "Current text")}
          </div>
          <p className="whitespace-pre-wrap leading-relaxed">
            {mod.newAddition
              ? [
                  mod.newAddition.projectTitleZh || mod.newAddition.sourceProjectId,
                  mod.newAddition.techStack?.length ? `(${mod.newAddition.techStack.join(" · ")})` : "",
                  t("原简历未展开，基于已授权本机仓库增补", "Omitted in original resume; added from authorized local repo"),
                ]
                  .filter(Boolean)
                  .join(" — ")
              : mod.originalText || t("此字段暂无原文", "This field is empty")}
          </p>
        </div>

        <div className={`rounded-lg border p-3 space-y-2 ${isDark ? "border-teal-500/30 bg-teal-500/[0.07]" : "border-teal-200 bg-teal-50/50"}`}>
          {localeFilter !== "en" && (
            <div>
              <div className="text-[10px] font-semibold text-teal-700 dark:text-teal-300 mb-0.5">{t("中文改写", "Chinese edit")}</div>
              <p className="whitespace-pre-wrap leading-relaxed">{mod.proposedZh}</p>
            </div>
          )}
          {localeFilter !== "zh" && mod.proposedEn?.trim() && (
            <div className={localeFilter === "both" ? "pt-1.5 border-t border-teal-500/20" : ""}>
              <div className="text-[10px] font-semibold text-teal-700 dark:text-teal-300 mb-0.5">English ATS</div>
              <p className="whitespace-pre-wrap leading-relaxed">{mod.proposedEn}</p>
            </div>
          )}
          {localeFilter === "en" && !mod.proposedEn?.trim() && <p>{t("此项暂无英文稿", "No English edit for this item")}</p>}
        </div>
      </div>

      <p className={`text-[11px] leading-relaxed ${isDark ? "text-slate-400" : "text-slate-600"}`}>
        <strong>{t("改写依据：", "Rationale: ")}</strong>
        {mod.rationale}
      </p>

      {mod.evidenceFiles && mod.evidenceFiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
          <span className="inline-flex items-center gap-1 font-semibold opacity-75">
            <Code2 size={11} />
            {t("复习证据路径：", "Evidence files:")}
          </span>
          {mod.evidenceFiles.map((fp) => (
            <code
              key={fp}
              className={`rounded px-1.5 py-0.5 font-mono ${
                isDark ? "bg-white/10 text-teal-200" : "bg-slate-100 text-slate-700"
              }`}
            >
              {fp}
            </code>
          ))}
        </div>
      )}

      {mod.newAddition && checked && (
        <label className="flex items-start gap-2 text-xs leading-relaxed cursor-pointer">
          <input type="checkbox" name="confirm-contribution" checked={confirmed}
            onChange={event => onConfirm(mod.id, event.target.checked)} className="mt-0.5 accent-teal-600" />
          <span>{t("我已核对项目资料和新增内容，确认这些工作由我完成，职责和验证环境准确。", "I reviewed the project and confirm my contribution, role and validation environment.")}</span>
        </label>
      )}

      {mod.companionInterviewNote && (
        <div
          className={`rounded-lg border p-2.5 text-xs space-y-1 ${
            isDark ? "border-amber-500/30 bg-amber-500/[0.07] text-amber-100" : "border-amber-200 bg-amber-50/70 text-slate-800"
          }`}
        >
          <div className="flex items-center gap-1.5 text-[10.5px] font-bold text-amber-600 dark:text-amber-300">
            <Lock size={11} />
            <span>{t("伴生面试诚实防守口径（采纳后存为仅自己可见的 interview 要点，导出自动隐藏）", "Private Interview Defense Note (saved as hidden interview claim on apply)")}</span>
          </div>
          {localeFilter !== "en" && <p className="leading-relaxed">{mod.companionInterviewNote.zh}</p>}
          {localeFilter !== "zh" && mod.companionInterviewNote.en && (
            <p className="leading-relaxed opacity-90 italic">EN: &ldquo;{mod.companionInterviewNote.en}&rdquo;</p>
          )}
        </div>
      )}
    </section>
  );
});

export function formatRefactorPlanMarkdown(plan: ResumeRefactorPlanViewData): string {
  const lines: string[] = [`# ${plan.title}`];
  if (plan.subtitle) lines.push(`> ${plan.subtitle}`);
  lines.push("");
  if (plan.headlineProposal) {
    lines.push("## 个人定位头衔 (Headline)");
    if (plan.headlineProposal.originalText) lines.push(`- **原稿**：${plan.headlineProposal.originalText}`);
    lines.push(`- **中文新稿**：${plan.headlineProposal.zh}`);
    if (plan.headlineProposal.en) lines.push(`- **English ATS**：${plan.headlineProposal.en}`);
    lines.push(`- **改写理由**：${plan.headlineProposal.rationale}`, "");
  }
  lines.push("## 逐模块改写与伴生面试防守口径", "");
  for (const mod of plan.modules) {
    lines.push(`### ${mod.sectionLabel}${mod.ownership ? ` [${mod.ownership}]` : ""}`);
    if (mod.originalText) lines.push(`- **原稿**：${mod.originalText}`);
    lines.push(`- **中文新稿**：${mod.proposedZh}`);
    if (mod.proposedEn) lines.push(`- **English ATS**：${mod.proposedEn}`);
    lines.push(`- **理由**：${mod.rationale}`);
    if (mod.companionInterviewNote) {
      lines.push(`- **伴生面试口径 (中文)**：${mod.companionInterviewNote.zh}`);
      if (mod.companionInterviewNote.en) {
        lines.push(`- **Interview Script (EN)**：${mod.companionInterviewNote.en}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}

export function ResumeRefactorCanvas(props: ResumeRefactorCanvasProps) {
  return <RefactorReview key={inventoryDigest([props.plan, props.mountedProjects])} {...props} />;
}

function RefactorReview({
  plan: originalPlan,
  doc,
  mountedProjects = [],
  isDark,
  t,
  copiedId,
  onCopy,
  onApplyDocument,
  onClose,
}: ResumeRefactorCanvasProps) {
  const [edits, setEdits] = useState(() => new Map<string, ProjectOverrides>());
  const [confirmedAdditionIds, setConfirmedAdditionIds] = useState(new Set<string>());
  const onConfirm = useCallback((id: string, checked: boolean) => {
    setConfirmedAdditionIds(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const onProjectChange = useCallback((id: string, key: ProjectField, value: string) => {
    onConfirm(id, false);
    setEdits(previous => new Map(previous).set(id, { ...previous.get(id), [key]: value }));
  }, [onConfirm]);
  const plan = useMemo(() => ({
    ...originalPlan,
    modules: originalPlan.modules.map(mod => mod.newAddition?.kind === "new_project" && edits.has(mod.id)
      ? { ...mod, newAddition: { ...mod.newAddition, ...edits.get(mod.id) } } : mod),
  }), [originalPlan, edits]);
  const initialSelected = useMemo(() => {
    const ids = new Set<string>();
    if (plan.headlineProposal) ids.add("__headline__");
    for (const mod of plan.modules) {
      ids.add(mod.id);
    }
    return ids;
  }, [plan]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(initialSelected);
  const [autoTrim, setAutoTrim] = useState(true);
  const [localeFilter, setLocaleFilter] = useState<"both" | "zh" | "en">("both");
  const hasEnglishEdits = Boolean(plan.headlineProposal?.en?.trim()) || plan.modules.some((mod) => Boolean(mod.proposedEn?.trim()));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{
    source: BetterMeDocument; result: ReturnType<typeof compileAndVerifyRefactorPlan>;
  } | null>(null);
  const [applyError, setApplyError] = useState("");

  const selectedPlan = useMemo(() => ({
    ...plan, modules: plan.modules.filter(mod => selectedIds.has(mod.id)),
    headlineProposal: selectedIds.has("__headline__") ? plan.headlineProposal : undefined,
  }), [plan, selectedIds]);
  const appliedSuccess = saved && (doc === saved.source || doc === saved.result.candidateDoc);
  const compiled = useMemo(
    () => appliedSuccess ? saved.result : compileAndVerifyRefactorPlan(doc, plan, selectedIds, {
      autoTrimToBudget: autoTrim, requireBinding: true, mountedProjects, confirmedAdditionIds,
    }),
    [doc, plan, selectedIds, autoTrim, appliedSuccess, saved, mountedProjects, confirmedAdditionIds],
  );
  const { report } = compiled;
  const blocked = !selectedIds.size || !report.schemaValid || report.blockers.length > 0;
  const locked = saving || Boolean(appliedSuccess);

  const [deliverablesMod, setDeliverablesMod] = useState<ForensicDeliverablesModule | null>(null);
  useEffect(() => {
    let active = true;
    void import("../../lib/forensic-deliverables").then((mod) => {
      if (active) setDeliverablesMod(mod);
    });
    return () => {
      active = false;
    };
  }, []);

  const htmlChecks = useMemo(() => {
    if (blocked || !deliverablesMod) return [];
    return (["zh", "en"] as const).map(locale => {
      const html = deliverablesMod.buildAtsSafePrintableResumeHtml(compiled.candidateDoc, locale);
      return { locale, check: deliverablesMod.verifyHtmlDigitalTextLayer(html) };
    });
  }, [blocked, compiled.candidateDoc, deliverablesMod]);

  const triggerBrowserDownload = useCallback((content: string, filename: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename.replace(/[\\/:*?"<>|]/g, "-");
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  const handleDownloadDiagnosisReport = useCallback(() => {
    void (deliverablesMod ? Promise.resolve(deliverablesMod) : import("../../lib/forensic-deliverables")).then(
      (mod) => {
        const md = mod.buildForensicDiagnosisReportMarkdown({
          doc: compiled.candidateDoc,
          plan: selectedPlan,
          report,
          mountedProjects,
        });
        triggerBrowserDownload(md, `${plan.title || "简历诊断与改写建议"}-诊断报告.md`, "text/markdown;charset=utf-8");
      },
    );
  }, [compiled.candidateDoc, deliverablesMod, mountedProjects, plan.title, selectedPlan, report, triggerBrowserDownload]);

  const handleDownloadEvidenceIndex = useCallback(() => {
    void (deliverablesMod ? Promise.resolve(deliverablesMod) : import("../../lib/forensic-deliverables")).then(
      (mod) => {
        const md = mod.buildLocalEvidenceIndexMarkdown({
          doc: compiled.candidateDoc,
          plan: selectedPlan,
          mountedProjects,
        });
        triggerBrowserDownload(md, `${plan.title || "本地源码证据索引"}-源码证据与面试手册.md`, "text/markdown;charset=utf-8");
      },
    );
  }, [compiled.candidateDoc, deliverablesMod, mountedProjects, plan.title, selectedPlan, triggerBrowserDownload]);

  const handleDownloadEditableHtml = useCallback(
    (locale: "zh" | "en") => {
      void (deliverablesMod ? Promise.resolve(deliverablesMod) : import("../../lib/forensic-deliverables")).then(
        (mod) => {
          const html = mod.buildAtsSafePrintableResumeHtml(compiled.candidateDoc, locale);
          const suffix = locale === "en" ? "English-ATS-Editable.html" : "中文可编辑文字层版.html";
          triggerBrowserDownload(html, `${plan.title || "Resume"}-${suffix}`, "text/html;charset=utf-8");
        },
      );
    },
    [compiled.candidateDoc, deliverablesMod, plan.title, triggerBrowserDownload],
  );

  const toggleId = useCallback((id: string) => {
    setApplyError("");
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleApplyAll = async () => {
    if (blocked || locked) return;
    setApplyError("");
    setSaving(true);
    try {
      const ok = await onApplyDocument(
        compiled.candidateDoc,
        t(
          `采纳双语重构方案（${selectedIds.size} 项修改 · 附 ${report.companionNotesAdded} 条私有面试口径）`,
          `Applied bilingual refactor (${selectedIds.size} items · ${report.companionNotesAdded} private defense notes)`,
        ),
        doc,
      );
      if (ok !== false) {
        setSaved({ source: doc, result: compiled });
      } else {
        setApplyError(t("文档已变更，请核对最新内容并处理窗口间的编辑冲突。", "The document changed. Review the latest edits and resolve any conflicts."));
      }
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : t("写入失败，请重试。", "Failed to apply refactor plan."));
    } finally {
      setSaving(false);
    }
  };

  const gateAllGreen =
    !blocked && htmlChecks.length === 2 && htmlChecks.every(({ check }) => check.passesAtsTextLayer) &&
    report.withinPageBudget &&
    report.enPhotoHidden &&
    report.headerAntiPatterns.length === 0 &&
    report.sensitiveHits.length === 0;

  return (
    <div
      className={`flex h-full max-h-[86dvh] flex-col overflow-hidden ${
        isDark ? "bg-[var(--ui-surface,#1d1f27)] text-[var(--ui-text,#edeef4)]" : "bg-white text-slate-900"
      }`}
      data-testid="resume-refactor-canvas"
    >
      {/* Header */}
      <header
        className={`flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4 ${
          isDark ? "border-white/10 bg-white/[0.02]" : "border-slate-200 bg-slate-50/70"
        }`}
      >
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 rounded-full bg-teal-500/15 px-2.5 py-0.5 font-semibold text-teal-600 dark:text-teal-300">
              <FileDiff size={12} />
              {t("简历改写审阅", "Résumé Edit Review")}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold ${
                gateAllGreen
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
              }`}
            >
              <ShieldCheck size={12} />
              {gateAllGreen
                ? t("确定性编译验收：全绿通过", "Compile Gate: All checks passed")
                : t("确定性编译验收：含待关注项", "Compile Gate: Review warnings")}
            </span>
          </div>
          <h2 className="text-base font-bold leading-snug">{plan.title}</h2>
          {plan.subtitle && (
            <p className={`text-xs ${isDark ? "text-slate-400" : "text-slate-600"}`}>{plan.subtitle}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("关闭改写审阅", "Close refactor review")}
          className={`rounded-lg p-1.5 transition cursor-pointer ${
            isDark ? "text-slate-400 hover:bg-white/10 hover:text-white" : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
          }`}
        >
          <X size={16} />
        </button>
      </header>

      {/* Deterministic Compile Gate Strip */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-5 py-2.5 text-xs tabular-nums ${
          isDark ? "border-white/10 bg-black/20" : "border-slate-200 bg-slate-100/70"
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-md border px-2 py-0.5 font-mono ${report.schemaValid ? "border-emerald-500/30 text-emerald-600 dark:text-emerald-300" : "border-rose-500/40 text-rose-500"}`}>
            Schema: {report.schemaValid ? "OK" : "ERR"}
          </span>
          <span className={`rounded-md border px-2 py-0.5 font-mono ${report.withinPageBudget ? "border-emerald-500/30 text-emerald-600 dark:text-emerald-300" : "border-amber-500/40 text-amber-600 dark:text-amber-300"}`}>
            {t(
              `中文 ${report.zhClaimCount} 条/${report.zhEstimatedPages} 页 · 英文 ${report.enClaimCount} 条/${report.enEstimatedPages} 页（预算 ≤${report.targetPageBudget} 页）`,
              `ZH ${report.zhClaimCount}/${report.zhEstimatedPages}p · EN ${report.enClaimCount}/${report.enEstimatedPages}p (≤${report.targetPageBudget}p)`,
            )}
          </span>
          <span className="rounded-md border border-emerald-500/30 px-2 py-0.5 text-emerald-600 dark:text-emerald-300">
            {report.enPhotoHidden ? t("英文 ATS 照片已隐藏", "EN ATS photo hidden") : t("注意：照片仍可见", "Photo visible")}
          </span>
          {htmlChecks.map(({ locale, check }) => (
            <span key={locale} data-testid="ats-text-check" className={check.passesAtsTextLayer ? "text-teal-600 dark:text-teal-300" : "text-amber-700 dark:text-amber-300"}>
              {locale.toUpperCase()} · {deliverablesMod?.textLayerBadge(check, t("zh", "en") === "zh" ? "zh" : "en")}
            </span>
          ))}
          {report.sensitiveHits.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 px-2 py-0.5 text-amber-600 dark:text-amber-300">
              <AlertTriangle size={11} />
              {t(`命中 ${report.sensitiveHits.length} 处保密客户词`, `${report.sensitiveHits.length} NDA term hit(s)`)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={locked}
              checked={autoTrim}
              onChange={(e) => setAutoTrim(e.target.checked)}
              className="accent-teal-600"
            />
            <Wand2 size={12} className="text-teal-500" />
            <span>{t(`自动精简未修改的要点（目标 ${report.targetPageBudget} 页）`, `Trim unchanged points (target ${report.targetPageBudget}p)`)}</span>
          </label>

          {hasEnglishEdits && <div className="inline-flex rounded-lg border border-slate-300/60 dark:border-white/15 p-0.5">
            {(["both", "zh", "en"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setLocaleFilter(mode)}
                aria-pressed={localeFilter === mode}
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold cursor-pointer ${
                  localeFilter === mode
                    ? "bg-teal-600 text-white"
                    : isDark
                      ? "text-slate-300 hover:text-white"
                      : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {mode === "both" ? t("双语对照", "Bilingual") : mode === "zh" ? t("中文", "ZH") : "EN ATS"}
              </button>
            ))}
          </div>}
        </div>
      </div>

      {/* Scrollable Modules Diff Body */}
      <fieldset disabled={locked} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
        {report.blockers.length > 0 && (
          <ul role="alert" className="space-y-1 rounded-lg bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
            {report.blockers.map((issue, index) => (
              <li key={index}><strong>{issue.label}</strong> · {blockerMessage(issue, t)}
                {issue.current && <p>{t("当前内容", "Current text")} · {issue.current}</p>}
              </li>
            ))}
          </ul>
        )}
        {plan.headlineProposal && (
          <section
            className={`rounded-xl border p-4 space-y-2.5 ${
              isDark ? "border-white/12 bg-white/[0.03]" : "border-slate-200 bg-slate-50/50"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedIds.has("__headline__")}
                  onChange={() => toggleId("__headline__")}
                  className="accent-teal-600"
                />
                <Sparkles size={13} className="text-teal-500" />
                <span>{t("抬头定位升级 (Profile Headline)", "Profile Headline Repositioning")}</span>
              </label>
            </div>
            <div className="grid gap-2.5 md:grid-cols-2 text-xs">
              {plan.headlineProposal.originalText && (
                <div className={`rounded-lg border p-2.5 ${isDark ? "border-white/10 bg-black/20 text-slate-300" : "border-slate-200 bg-white text-slate-600"}`}>
                  <div className="text-[10px] font-semibold opacity-70 mb-1">{t("当前原稿", "Original")}</div>
                  <div>{plan.headlineProposal.originalText}</div>
                </div>
              )}
              <div className={`rounded-lg border p-2.5 space-y-1 ${isDark ? "border-teal-500/35 bg-teal-500/10" : "border-teal-200 bg-teal-50/60"}`}>
                <div className="text-[10px] font-semibold text-teal-600 dark:text-teal-300">{t("建议稿", "Suggested edit")}</div>
                {localeFilter !== "en" && <div className="font-semibold">{plan.headlineProposal.zh}</div>}
                {localeFilter !== "zh" && plan.headlineProposal.en?.trim() && <div className="font-mono text-[11.5px] opacity-90">{plan.headlineProposal.en}</div>}
                {localeFilter === "en" && !plan.headlineProposal.en?.trim() && <p>{t("此项暂无英文稿", "No English edit for this item")}</p>}
              </div>
            </div>
            <p className={`text-[11px] ${isDark ? "text-slate-400" : "text-slate-500"}`}>{plan.headlineProposal.rationale}</p>
          </section>
        )}

        {plan.modules.map((mod) => (
          <RefactorModuleCard
            key={mod.id}
            mod={mod}
            checked={selectedIds.has(mod.id)}
            isDark={isDark}
            localeFilter={localeFilter}
            t={t}
            onToggle={toggleId}
            onProjectChange={onProjectChange}
            confirmed={confirmedAdditionIds.has(mod.id)}
            onConfirm={onConfirm}
          />
        ))}
      </fieldset>

      {/* 4-Piece Closed-Loop Deliverable Kit Bar */}
      <div
        data-testid="forensic-deliverables-bar"
        className={`flex flex-wrap items-center justify-between gap-2 border-t px-5 py-2.5 text-[11px] ${
          isDark ? "border-white/10 bg-teal-950/20" : "border-slate-200 bg-teal-50/40"
        }`}
      >
        <span className="font-semibold text-teal-700 dark:text-teal-300 inline-flex items-center gap-1.5">
          <Download size={12} />
          {t("导出选中内容（文字层自检仅适用于 HTML）", "Export selection (text checks cover HTML only)")}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={blocked || !deliverablesMod}
            data-testid="export-forensic-report-btn"
            onClick={handleDownloadDiagnosisReport}
            className={`bm-btn-press inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40 ${
              isDark ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            <FileText size={11} />
            <span>{t("1. 诊断与改写报告 (.md)", "1. Diagnosis Report (.md)")}</span>
          </button>
          <button
            type="button"
            disabled={blocked || !deliverablesMod}
            data-testid="export-evidence-index-btn"
            onClick={handleDownloadEvidenceIndex}
            className={`bm-btn-press inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40 ${
              isDark ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            <Code2 size={11} />
            <span>{t("2. 源码证据与面试手册 (.md)", "2. Evidence & Interview Index (.md)")}</span>
          </button>
          <button
            type="button"
            disabled={blocked || !deliverablesMod}
            data-testid="export-zh-html-btn"
            onClick={() => handleDownloadEditableHtml("zh")}
            className={`bm-btn-press inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40 ${
              isDark ? "border-teal-500/35 bg-teal-500/10 text-teal-200 hover:bg-teal-500/20" : "border-teal-300 bg-white text-teal-800 hover:bg-teal-50"
            }`}
          >
            <FileCode2 size={11} />
            <span>{t("3. 中文可编辑 A4 HTML", "3. Chinese A4 HTML")}</span>
          </button>
          <button
            type="button"
            disabled={blocked || !deliverablesMod}
            data-testid="export-en-html-btn"
            onClick={() => handleDownloadEditableHtml("en")}
            className={`bm-btn-press inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40 ${
              isDark ? "border-teal-500/35 bg-teal-500/10 text-teal-200 hover:bg-teal-500/20" : "border-teal-300 bg-white text-teal-800 hover:bg-teal-50"
            }`}
          >
            <FileCode2 size={11} />
            <span>{t("4. 英文 ATS A4 HTML", "4. English ATS HTML")}</span>
          </button>
        </div>
      </div>

      {/* Footer */}
      <footer
        className={`flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3.5 ${
          isDark ? "border-white/10 bg-white/[0.02]" : "border-slate-200 bg-slate-50"
        }`}
      >
        <div className="text-xs">
          {applyError ? (
            <span className="text-rose-500 font-medium">{applyError}</span>
          ) : appliedSuccess ? (
            <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-semibold">
              <CheckCircle2 size={14} />
              {t(
                "已将所选修改应用到当前简历。",
                "Selected edits applied to the current résumé.",
              )}
            </span>
          ) : (
            <span className={isDark ? "text-slate-400" : "text-slate-600"}>
              {t(
                `已勾选 ${selectedIds.size} 项修改 · 含 ${report.companionNotesAdded} 条伴生面试防守口径`,
                `${selectedIds.size} item(s) selected · ${report.companionNotesAdded} private defense script(s)`,
              )}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onCopy(formatRefactorPlanMarkdown(plan), "refactor-plan-md")}
            className={`bm-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40 ${
              isDark ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            {copiedId === "refactor-plan-md" ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />}
            <span>{copiedId === "refactor-plan-md" ? t("已复制对照稿", "Copied") : t("复制完整对照 Markdown", "Copy Diff Markdown")}</span>
          </button>

          <button
            type="button"
            disabled={blocked || locked}
            onClick={() => void handleApplyAll()}
            data-testid="apply-bilingual-refactor-btn"
            className="bm-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-teal-600 px-4 text-xs font-bold text-white shadow-xs hover:bg-teal-500 disabled:opacity-45 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40"
          >
            <Check size={13} />
            <span>
              {appliedSuccess
                ? t("已应用", "Applied to Resume")
                : t("应用到当前简历", "Apply to Current Résumé")}
            </span>
          </button>
        </div>
      </footer>
    </div>
  );
}
