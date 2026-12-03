/** @jsxRuntime automatic */
import { memo, useCallback, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileDiff,
  Lock,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import type { BetterMeDocument } from "@better-me/storage";
import type { BoundResumeRefactorModuleItem } from "../../services/agent-client";
import { compileAndVerifyRefactorPlan } from "../../lib/resume-agent-context";
import type { TranslateFn } from "./AgentReplyActionsCard";

export interface ResumeRefactorPlanViewData {
  title: string;
  subtitle?: string;
  targetPageBudget: number;
  headlineProposal?: {
    originalText?: string;
    zh: string;
    en?: string;
    rationale: string;
  };
  modules: BoundResumeRefactorModuleItem[];
}

export interface ResumeRefactorCanvasProps {
  plan: ResumeRefactorPlanViewData;
  doc: BetterMeDocument;
  isDark: boolean;
  t: TranslateFn;
  copiedId: string | null;
  onCopy: (text: string, id: string) => void;
  onApplyDocument: (nextDoc: BetterMeDocument, summaryLabel: string) => Promise<boolean> | boolean;
  onClose: () => void;
}

function ownershipBadgeLabel(ownership: string | undefined, t: TranslateFn): { text: string; tone: string } | null {
  if (ownership === "hand-coded") {
    return { text: t("L1 · 独立手写/生产在用", "L1 · Hand-coded"), tone: "emerald" };
  }
  if (ownership === "team-slice") {
    return { text: t("L2 · 团队成果个人切片", "L2 · Team slice"), tone: "amber" };
  }
  if (ownership === "ai-assisted-spec") {
    return { text: t("L3 · Spec-Driven AI 架构主导", "L3 · Spec-Driven AI"), tone: "sky" };
  }
  return null;
}

const RefactorModuleCard = memo(function RefactorModuleCard({
  mod,
  canSelect,
  checked,
  isDark,
  localeFilter,
  t,
  onToggle,
}: {
  mod: BoundResumeRefactorModuleItem;
  canSelect: boolean;
  checked: boolean;
  isDark: boolean;
  localeFilter: "both" | "zh" | "en";
  t: TranslateFn;
  onToggle: (id: string) => void;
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
        <label className={`inline-flex items-center gap-2 text-xs font-bold ${canSelect ? "cursor-pointer" : "opacity-80"}`}>
          <input
            type="checkbox"
            disabled={!canSelect}
            checked={checked}
            onChange={() => onToggle(mod.id)}
            className="accent-teal-600"
          />
          <span>{mod.sectionLabel}</span>
        </label>

        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          {ownBadge && (
            <span className="rounded-full border border-teal-500/30 bg-teal-500/10 px-2 py-0.5 font-semibold text-teal-700 dark:text-teal-300">
              {ownBadge.text}
            </span>
          )}
          <span
            className={`rounded-full px-2 py-0.5 font-semibold ${
              canSelect
                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
            }`}
          >
            {canSelect
              ? t("已绑定原文 · 可直接写回", "Source verified")
              : t("补充建议 · 需手动添加经历", "Advisory · manual add")}
          </span>
        </div>
      </div>

      <div className="grid gap-2.5 md:grid-cols-2 text-xs">
        <div className={`rounded-lg border p-3 ${isDark ? "border-white/10 bg-black/20 text-slate-300" : "border-slate-200 bg-slate-50 text-slate-600"}`}>
          <div className="text-[10px] font-semibold opacity-70 mb-1">{t("原稿内容", "Current text")}</div>
          <p className="whitespace-pre-wrap leading-relaxed">{mod.originalText || t("（原简历未包含此条，来自本机项目证据补充建议）", "(New item suggested from supplemental evidence)")}</p>
        </div>

        <div className={`rounded-lg border p-3 space-y-2 ${isDark ? "border-teal-500/30 bg-teal-500/[0.07]" : "border-teal-200 bg-teal-50/50"}`}>
          {localeFilter !== "en" && (
            <div>
              <div className="text-[10px] font-semibold text-teal-700 dark:text-teal-300 mb-0.5">{t("中文主力版新稿", "Chinese primary version")}</div>
              <p className="whitespace-pre-wrap leading-relaxed">{mod.proposedZh}</p>
            </div>
          )}
          {localeFilter !== "zh" && mod.proposedEn && (
            <div className={localeFilter === "both" ? "pt-1.5 border-t border-teal-500/20" : ""}>
              <div className="text-[10px] font-semibold text-teal-700 dark:text-teal-300 mb-0.5">English Foreign-MNC ATS</div>
              <p className="whitespace-pre-wrap leading-relaxed">{mod.proposedEn}</p>
            </div>
          )}
        </div>
      </div>

      <p className={`text-[11px] leading-relaxed ${isDark ? "text-slate-400" : "text-slate-600"}`}>
        <strong>{t("改写依据：", "Rationale: ")}</strong>
        {mod.rationale}
      </p>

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

export function ResumeRefactorCanvas({
  plan,
  doc,
  isDark,
  t,
  copiedId,
  onCopy,
  onApplyDocument,
  onClose,
}: ResumeRefactorCanvasProps) {
  const initialSelected = useMemo(() => {
    const ids = new Set<string>();
    if (plan.headlineProposal) ids.add("__headline__");
    for (const mod of plan.modules) {
      if (mod.sourceVerified) ids.add(mod.id);
    }
    return ids;
  }, [plan]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(initialSelected);
  const [autoTrim, setAutoTrim] = useState(true);
  const [localeFilter, setLocaleFilter] = useState<"both" | "zh" | "en">("both");
  const [appliedSuccess, setAppliedSuccess] = useState(false);
  const [applyError, setApplyError] = useState("");

  const compiled = useMemo(
    () => compileAndVerifyRefactorPlan(doc, plan, selectedIds, { autoTrimToBudget: autoTrim }),
    [doc, plan, selectedIds, autoTrim],
  );
  const { report } = compiled;

  const toggleId = useCallback((id: string) => {
    setAppliedSuccess(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleApplyAll = async () => {
    setApplyError("");
    if (!report.schemaValid) {
      setApplyError(t("确定性 Schema 校验未通过，已拦截写入。", "Deterministic schema validation failed; write blocked."));
      return;
    }
    try {
      const ok = await onApplyDocument(
        compiled.candidateDoc,
        t(
          `采纳双语重构方案（${selectedIds.size} 项修改 · 附 ${report.companionNotesAdded} 条私有面试口径）`,
          `Applied bilingual refactor (${selectedIds.size} items · ${report.companionNotesAdded} private defense notes)`,
        ),
      );
      if (ok !== false) {
        setAppliedSuccess(true);
      } else {
        setApplyError(t("未能写入当前文档，请先处理其他窗口的编辑冲突。", "Could not apply changes; resolve any active conflict first."));
      }
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : t("写入失败，请重试。", "Failed to apply refactor plan."));
    }
  };

  const gateAllGreen =
    report.schemaValid &&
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
              {t("整份双语重构 Diff 审阅台", "Bilingual Resume Refactor Review")}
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
          aria-label={t("关闭双语重构审阅台", "Close refactor review")}
          className={`rounded-lg p-1.5 transition cursor-pointer ${
            isDark ? "text-slate-400 hover:bg-white/10 hover:text-white" : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
          }`}
        >
          <X size={16} />
        </button>
      </header>

      {/* Deterministic Compile Gate Strip */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-5 py-2.5 text-xs ${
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
              checked={autoTrim}
              onChange={(e) => setAutoTrim(e.target.checked)}
              className="accent-teal-600"
            />
            <Wand2 size={12} className="text-teal-500" />
            <span>{t(`超预算自动收敛至 ≤${report.targetPageBudget} 页`, `Auto-trim views to ≤${report.targetPageBudget}p`)}</span>
          </label>

          <div className="inline-flex rounded-lg border border-slate-300/60 dark:border-white/15 p-0.5">
            {(["both", "zh", "en"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setLocaleFilter(mode)}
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
          </div>
        </div>
      </div>

      {/* Scrollable Modules Diff Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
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
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">
                {t("双语同步写入", "Bilingual sync")}
              </span>
            </div>
            <div className="grid gap-2.5 md:grid-cols-2 text-xs">
              {plan.headlineProposal.originalText && (
                <div className={`rounded-lg border p-2.5 ${isDark ? "border-white/10 bg-black/20 text-slate-300" : "border-slate-200 bg-white text-slate-600"}`}>
                  <div className="text-[10px] font-semibold opacity-70 mb-1">{t("当前原稿", "Original")}</div>
                  <div>{plan.headlineProposal.originalText}</div>
                </div>
              )}
              <div className={`rounded-lg border p-2.5 space-y-1 ${isDark ? "border-teal-500/35 bg-teal-500/10" : "border-teal-200 bg-teal-50/60"}`}>
                <div className="text-[10px] font-semibold text-teal-600 dark:text-teal-300">{t("重构定位（中 / 英）", "Refactored (ZH / EN)")}</div>
                {localeFilter !== "en" && <div className="font-semibold">{plan.headlineProposal.zh}</div>}
                {localeFilter !== "zh" && plan.headlineProposal.en && <div className="font-mono text-[11.5px] opacity-90">{plan.headlineProposal.en}</div>}
              </div>
            </div>
            <p className={`text-[11px] ${isDark ? "text-slate-400" : "text-slate-500"}`}>{plan.headlineProposal.rationale}</p>
          </section>
        )}

        {plan.modules.map((mod) => {
          const canSelect = Boolean(mod.sourceVerified && mod.targetRef);
          const checked = canSelect && selectedIds.has(mod.id);
          return (
            <RefactorModuleCard
              key={mod.id}
              mod={mod}
              canSelect={canSelect}
              checked={checked}
              isDark={isDark}
              localeFilter={localeFilter}
              t={t}
              onToggle={toggleId}
            />
          );
        })}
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
                "已同步写回唯一事实库，并自动配置好「中文主力版」与「English ATS (2-Page)」双视图！",
                "Applied to FactBase and provisioned both Chinese & English ATS views!",
              )}
            </span>
          ) : (
            <span className={isDark ? "text-slate-400" : "text-slate-600"}>
              {t(
                `已勾选 ${selectedIds.size} 项可写回模块 · 含 ${report.companionNotesAdded} 条伴生面试防守口径`,
                `${selectedIds.size} verified module(s) selected · ${report.companionNotesAdded} private defense script(s)`,
              )}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onCopy(formatRefactorPlanMarkdown(plan), "refactor-plan-md")}
            className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium cursor-pointer ${
              isDark ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            {copiedId === "refactor-plan-md" ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />}
            <span>{copiedId === "refactor-plan-md" ? t("已复制对照稿", "Copied") : t("复制完整对照 Markdown", "Copy Diff Markdown")}</span>
          </button>

          <button
            type="button"
            disabled={selectedIds.size === 0}
            onClick={() => void handleApplyAll()}
            data-testid="apply-bilingual-refactor-btn"
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-teal-600 px-4 text-xs font-bold text-white shadow-xs transition hover:bg-teal-500 disabled:opacity-45 cursor-pointer"
          >
            <Check size={13} />
            <span>
              {appliedSuccess
                ? t("已写入简历（可再次更新）", "Applied to Resume")
                : t("采纳选中模块并生成中英双视图", "Apply Selected & Provision Bilingual Views")}
            </span>
          </button>
        </div>
      </footer>
    </div>
  );
}
