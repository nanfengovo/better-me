import { useMemo, useState } from "react";
import {
  Calendar,
  Check,
  CheckCircle2,
  Compass,
  Copy,
  Download,
  FileEdit,
  Layers,
  Send,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import type { InterviewBriefingRef } from "@better-me/agent-contracts";
import type { StrategyBriefingData } from "../../services/agent-client";

export type { StrategyBriefingData };
const exampleRequest = {
  zh: "请按这套方案，直接写出我的 4 段核心面试中英双语逐字稿（含 2 分钟自我介绍、核心架构项目、求职动机与反问清单）。",
  en: "Write 4 ready-to-practice bilingual interview scripts based on this strategy.",
} as const;

export type StrategyFollowUp = (prompt: string, options: { interviewBriefing: InterviewBriefingRef }) => void;
type TranslateFn = (zh: string, en: string) => string;

// Keep edits with their source even when the companion sheet closes on send.
export function useStrategyRequest(briefing: StrategyBriefingData | null, t: TranslateFn) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const source = briefing?.source;
  if (!source) return;
  const key = JSON.stringify([source.messageId, source.actionIndex]);
  return {
    text: drafts[key] ?? t(exampleRequest.zh, exampleRequest.en),
    setText: (text: string) => setDrafts(current => ({ ...current, [key]: text })),
  };
}

export function formatStrategyBriefingMarkdown(data: StrategyBriefingData): string {
  const lines: string[] = [`# ${data.title}`];
  if (data.subtitle) lines.push(`> ${data.subtitle}`);
  lines.push("", data.executiveSummary, "");

  if (data.anchors.length > 0) {
    lines.push("## 核心锚点");
    for (const a of data.anchors) {
      lines.push(`- **${a.value} (${a.label})**：${a.detail}`);
    }
    lines.push("");
  }

  if (data.riskChecklist?.length) {
    lines.push("## 背调与离职止损清单");
    data.riskChecklist.forEach((item, idx) => {
      lines.push(`${idx + 1}. ${item}`);
    });
    lines.push("");
  }

  if (data.bilingualScripts?.length) {
    lines.push("## 标准中英双语面试/背调口径");
    for (const s of data.bilingualScripts) {
      lines.push(`### ${s.scenario}`);
      lines.push(`- **EN**: "${s.en}"`);
      lines.push(`- **中文**: ${s.zh}`);
      if (s.note) lines.push(`- *注意*: ${s.note}`);
      lines.push("");
    }
  }

  if (data.pathMatrix?.length) {
    lines.push("## 目标通道分层矩阵", "");
    lines.push("| 路径层级 | 目标企业画像 | 薪资区间 | 办公与 WLB | 破局打法 |");
    lines.push("| :--- | :--- | :--- | :--- | :--- |");
    for (const row of data.pathMatrix) {
      const esc = (v: string) => v.replace(/\|/g, "·").replace(/\r?\n/g, " ");
      lines.push(`| ${esc(row.tier)} | ${esc(row.targetProfile)} | ${esc(row.salaryRange)} | ${esc(row.workMode)} | ${esc(row.tactic)} |`);
    }
    lines.push("");
  }

  if (data.resumeRefactor?.length) {
    lines.push("## 简历重构对照表", "");
    lines.push("| 简历模块 | 当前问题信号 | 重构改写动作 |");
    lines.push("| :--- | :--- | :--- |");
    for (const row of data.resumeRefactor) {
      const esc = (v: string) => v.replace(/\|/g, "·").replace(/\r?\n/g, " ");
      lines.push(`| ${esc(row.section)} | ${esc(row.issue)} | ${esc(row.action)} |`);
    }
    lines.push("");
  }

  if (data.phases?.length) {
    lines.push("## 阶段节奏与兜底触发线");
    for (const p of data.phases) {
      lines.push(`- **${p.window} · ${p.title}**：${p.actions}${p.gate ? `（关键节点：${p.gate}）` : ""}`);
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}

export interface StrategyBriefingCanvasProps {
  briefing: StrategyBriefingData;
  isDark: boolean;
  t: TranslateFn;
  copiedId: string | null;
  onCopy: (text: string, id: string) => void;
  onClose: () => void;
  onOpenJobSearch?: (query?: string) => void;
  onNavigateToResume?: () => void;
  onSendFollowUp?: StrategyFollowUp;
  request?: ReturnType<typeof useStrategyRequest>;
  chatBusy?: boolean;
}

export function StrategyBriefingCanvas({
  briefing,
  isDark,
  t,
  copiedId,
  onCopy,
  onClose,
  onOpenJobSearch,
  onNavigateToResume,
  onSendFollowUp,
  request: sharedRequest,
  chatBusy = false,
}: StrategyBriefingCanvasProps) {
  const source = briefing.source;
  const localRequest = useStrategyRequest(briefing, t);
  const request = sharedRequest ?? localRequest;
  const fullMarkdown = useMemo(() => formatStrategyBriefingMarkdown(briefing), [briefing]);
  const derivedSearchQuery = useMemo(() => {
    const explicit = briefing.suggestedSearchQuery?.trim();
    if (explicit) return explicit;
    return undefined;
  }, [briefing.suggestedSearchQuery]);

  const handleDownloadMarkdown = () => {
    const blob = new Blob([fullMarkdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(briefing.title || "career-strategy-plan").replace(/[\\/:*?"<>|]/g, "-")}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div
      className="flex-1 flex flex-col min-h-0 overflow-hidden"
      data-testid="strategy-briefing-canvas"
    >
      {/* Top Canvas Header */}
      <div
        className={`px-5 py-3.5 border-b shrink-0 flex items-center justify-between gap-3 ${
          isDark ? "bg-[var(--ui-surface-raised,#2e3038)] border-[var(--ui-border,#484b58)]" : "bg-slate-50/90 border-slate-200"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
              isDark ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300" : "border-emerald-200 bg-emerald-50 text-emerald-700"
            }`}
          >
            <Sparkles size={14} />
          </span>
          <div className="min-w-0">
            <div className={`text-xs font-bold truncate ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
              {t("Task 策略执行画布 (Strategy Canvas)", "Task Strategy Briefing Canvas")}
            </div>
            <div className={`text-[10px] truncate ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
              {t("双栏结构化简报 · 支持一键导出与本地工作台联动", "Structured dual-pane briefing · local export & workspace handoff")}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onCopy(fullMarkdown, "strategy-canvas-md")}
            className={`agent-btn-press inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition cursor-pointer ${
              isDark
                ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface,#27282f)] text-[var(--ui-text-secondary,#c7cad4)] hover:text-white"
                : "border-slate-200 bg-white text-slate-700 hover:text-slate-900"
            }`}
          >
            {copiedId === "strategy-canvas-md" ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
            <span>{copiedId === "strategy-canvas-md" ? t("已复制", "Copied") : t("复制全文", "Copy MD")}</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadMarkdown}
            className={`agent-btn-press inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition cursor-pointer ${
              isDark
                ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface,#27282f)] text-[var(--ui-text-secondary,#c7cad4)] hover:text-white"
                : "border-slate-200 bg-white text-slate-700 hover:text-slate-900"
            }`}
          >
            <Download size={12} />
            <span>{t("导出 .md", "Export .md")}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("收起策略画布", "Close strategy canvas")}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition cursor-pointer ${
              isDark
                ? "border-[var(--ui-border,#484b58)] text-[var(--ui-text-muted,#a7adbd)] hover:text-white"
                : "border-slate-200 text-slate-500 hover:text-slate-900"
            }`}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Scrollable Canvas Document Body */}
      <div className="flex-1 min-h-0 overflow-y-auto agent-custom-scrollbar p-5 space-y-6">
        {/* Hero Title & Executive Summary */}
        <section className="space-y-2.5">
          <h2 className={`text-lg sm:text-xl font-extrabold tracking-tight leading-snug ${isDark ? "text-white" : "text-slate-900"}`}>
            {briefing.title}
          </h2>
          {briefing.subtitle && (
            <p className={`text-xs font-semibold ${isDark ? "text-emerald-300" : "text-emerald-700"}`}>
              {briefing.subtitle}
            </p>
          )}
          <p className={`text-xs leading-relaxed ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-600"}`}>
            {briefing.executiveSummary}
          </p>
        </section>

        {/* KPI Anchors */}
        {briefing.anchors.length > 0 && (
          <section className="grid gap-3 sm:grid-cols-3">
            {briefing.anchors.map((anchor, idx) => (
              <div
                key={`${anchor.label}-${idx}`}
                className={`rounded-2xl border p-3.5 space-y-1 ${
                  isDark
                    ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)]"
                    : "border-slate-200/90 bg-slate-50/70"
                }`}
              >
                <div className={`text-[10px] font-semibold uppercase tracking-wider ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                  {anchor.label}
                </div>
                <div className={`text-xl font-extrabold tracking-tight ${idx === 0 ? "text-blue-500 dark:text-blue-400" : idx === 1 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                  {anchor.value}
                </div>
                <p className={`text-[11px] leading-relaxed ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-600"}`}>
                  {anchor.detail}
                </p>
              </div>
            ))}
          </section>
        )}

        {/* Native BetterMe OS Handoff Bar */}
        {(onOpenJobSearch || onNavigateToResume || (onSendFollowUp && source)) && (
          <section
            className={`rounded-2xl border p-3 flex flex-wrap items-center gap-2 ${
              isDark ? "border-emerald-500/25 bg-emerald-500/8" : "border-emerald-200/80 bg-emerald-50/60"
            }`}
          >
            <span className={`text-[11px] font-bold mr-1 flex items-center gap-1 ${isDark ? "text-emerald-300" : "text-emerald-800"}`}>
              <Compass size={13} />
              {t("工作台一键联动：", "Workspace actions:")}
            </span>
            {onOpenJobSearch && (
              <button
                type="button"
                onClick={() => onOpenJobSearch(derivedSearchQuery)}
                className={`agent-btn-press inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
                  isDark
                    ? "border-emerald-400/35 bg-[var(--ui-surface,#27282f)] text-emerald-200 hover:border-emerald-400"
                    : "border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-50"
                }`}
              >
                <Search size={12} />
                <span>{t("去求职地图筛选目标岗位", "Explore matching roles in Atlas")}</span>
              </button>
            )}
            {onNavigateToResume && (
              <button
                type="button"
                onClick={onNavigateToResume}
                className={`agent-btn-press inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
                  isDark
                    ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface,#27282f)] text-[var(--ui-text,#edeef4)] hover:border-emerald-400/45"
                    : "border-slate-200 bg-white text-slate-800 hover:border-emerald-300"
                }`}
              >
                <FileEdit size={12} />
                <span>{t("打开简历工坊同步修改", "Open Resume Studio")}</span>
              </button>
            )}
            {onSendFollowUp && source && request && (
              <div className={`mt-1 flex w-full flex-col gap-2 rounded-xl border p-2.5 focus-within:ring-2 focus-within:ring-emerald-500/30 ${
                isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface,#27282f)] text-[var(--ui-text,#edeef4)]"
                  : "border-emerald-200 bg-white text-slate-800"
              }`}>
                <textarea
                  aria-label={t("基于此方案的需求", "Request for this strategy")}
                  placeholder={t("希望我根据这份方案做什么？", "What would you like me to do with this strategy?")}
                  rows={3}
                  className="w-full resize-y bg-transparent text-xs leading-relaxed outline-none"
                  value={request.text}
                  onChange={event => request.setText(event.currentTarget.value)}
                />
                <button
                  type="button"
                  disabled={chatBusy || !request.text.trim()}
                  onClick={() => onSendFollowUp(request.text, { interviewBriefing: source })}
                  className="agent-btn-press inline-flex items-center gap-1.5 self-end rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-45"
                >
                  <Send size={12} aria-hidden="true" />
                  {t("按此方案发送", "Send with strategy")}
                </button>
              </div>
            )}
          </section>
        )}

        {/* Risk Stop-Loss Checklist & Bilingual Scripts */}
        {(Boolean(briefing.riskChecklist?.length) || Boolean(briefing.bilingualScripts?.length)) && (
          <section className="space-y-3">
            <h3 className={`flex items-center gap-1.5 text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
              <ShieldAlert size={15} className="text-amber-500 shrink-0" />
              <span>{t("背调风控止损与双语标准话术", "Backcheck Safeguards & Bilingual Scripts")}</span>
            </h3>

            {briefing.riskChecklist && briefing.riskChecklist.length > 0 && (
              <ul className="space-y-1.5">
                {briefing.riskChecklist.map((item, idx) => (
                  <li
                    key={idx}
                    className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs leading-relaxed ${
                      isDark
                        ? "border-amber-500/25 bg-amber-500/6 text-[var(--ui-text,#edeef4)]"
                        : "border-amber-200/80 bg-amber-50/50 text-slate-800"
                    }`}
                  >
                    <CheckCircle2 size={13} className="mt-0.5 text-amber-500 shrink-0" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}

            {briefing.bilingualScripts && briefing.bilingualScripts.length > 0 && (
              <div className="space-y-2.5">
                {briefing.bilingualScripts.map((script, idx) => (
                  <div
                    key={idx}
                    className={`rounded-2xl border p-3.5 space-y-2 ${
                      isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)]" : "border-slate-200 bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-xs font-bold ${isDark ? "text-emerald-300" : "text-emerald-800"}`}>
                        {script.scenario}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onCopy(script.en, `script-en-${idx}`)}
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium cursor-pointer ${
                            isDark ? "border-[var(--ui-border,#484b58)] text-[var(--ui-text-secondary,#c7cad4)] hover:text-white" : "border-slate-200 text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          {copiedId === `script-en-${idx}` ? <Check size={10} className="text-emerald-500" /> : <Copy size={10} />}
                          <span>EN</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onCopy(script.zh, `script-zh-${idx}`)}
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium cursor-pointer ${
                            isDark ? "border-[var(--ui-border,#484b58)] text-[var(--ui-text-secondary,#c7cad4)] hover:text-white" : "border-slate-200 text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          {copiedId === `script-zh-${idx}` ? <Check size={10} className="text-emerald-500" /> : <Copy size={10} />}
                          <span>中文</span>
                        </button>
                      </div>
                    </div>
                    <blockquote
                      className={`border-l-2 pl-3 text-xs italic leading-relaxed ${
                        isDark ? "border-blue-400 text-slate-100" : "border-blue-500 text-slate-800"
                      }`}
                    >
                      “{script.en}”
                    </blockquote>
                    <p className={`text-xs leading-relaxed ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-600"}`}>
                      <strong className="font-semibold">{t("中文口径：", "ZH: ")}</strong>
                      {script.zh}
                    </p>
                    {script.note && (
                      <p className={`text-[11px] ${isDark ? "text-amber-300/90" : "text-amber-700"}`}>
                        💡 {script.note}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Target Path Matrix */}
        {briefing.pathMatrix && briefing.pathMatrix.length > 0 && (
          <section className="space-y-2.5">
            <h3 className={`flex items-center gap-1.5 text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
              <Layers size={15} className="text-blue-500 shrink-0" />
              <span>{t("目标路径分层与推进策略", "Target Employer Tier Matrix")}</span>
            </h3>
            <div className={`overflow-x-auto rounded-2xl border ${isDark ? "border-[var(--ui-border,#484b58)]" : "border-slate-200"}`}>
              <table className="w-full border-collapse text-left text-xs">
                <thead className={isDark ? "bg-[var(--ui-surface-raised,#2e3038)] text-slate-200" : "bg-slate-50 text-slate-700"}>
                  <tr>
                    <th className="px-3 py-2.5 font-bold">{t("路径类别", "Tier")}</th>
                    <th className="px-3 py-2.5 font-bold">{t("典型画像", "Profile")}</th>
                    <th className="px-3 py-2.5 font-bold whitespace-nowrap">{t("薪资", "Salary")}</th>
                    <th className="px-3 py-2.5 font-bold">{t("居家与 WLB", "Work Mode")}</th>
                    <th className="px-3 py-2.5 font-bold">{t("破局打法", "Tactic")}</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${isDark ? "divide-[var(--ui-border,#484b58)]" : "divide-slate-200"}`}>
                  {briefing.pathMatrix.map((row, idx) => (
                    <tr key={idx} className={isDark ? "bg-[var(--ui-surface,#27282f)]" : "bg-white"}>
                      <td className="px-3 py-2.5 font-semibold align-top">{row.tier}</td>
                      <td className="px-3 py-2.5 align-top leading-relaxed">{row.targetProfile}</td>
                      <td className="px-3 py-2.5 font-bold text-emerald-600 dark:text-emerald-400 align-top whitespace-nowrap">{row.salaryRange}</td>
                      <td className="px-3 py-2.5 align-top leading-relaxed">{row.workMode}</td>
                      <td className="px-3 py-2.5 align-top leading-relaxed">{row.tactic}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Resume Refactor Matrix */}
        {briefing.resumeRefactor && briefing.resumeRefactor.length > 0 && (
          <section className="space-y-2.5">
            <h3 className={`flex items-center gap-1.5 text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
              <FileEdit size={15} className="text-teal-500 shrink-0" />
              <span>{t("简历模块重构对照表", "Resume Refactor Matrix")}</span>
            </h3>
            <div className={`overflow-x-auto rounded-2xl border ${isDark ? "border-[var(--ui-border,#484b58)]" : "border-slate-200"}`}>
              <table className="w-full border-collapse text-left text-xs">
                <thead className={isDark ? "bg-[var(--ui-surface-raised,#2e3038)] text-slate-200" : "bg-slate-50 text-slate-700"}>
                  <tr>
                    <th className="px-3 py-2.5 font-bold">{t("模块", "Section")}</th>
                    <th className="px-3 py-2.5 font-bold">{t("当前误判信号", "Current Issue")}</th>
                    <th className="px-3 py-2.5 font-bold">{t("重构方向", "Refactor Action")}</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${isDark ? "divide-[var(--ui-border,#484b58)]" : "divide-slate-200"}`}>
                  {briefing.resumeRefactor.map((row, idx) => (
                    <tr key={idx} className={isDark ? "bg-[var(--ui-surface,#27282f)]" : "bg-white"}>
                      <td className="px-3 py-2.5 font-semibold align-top whitespace-nowrap">{row.section}</td>
                      <td className={`px-3 py-2.5 align-top leading-relaxed ${isDark ? "text-rose-200/90" : "text-rose-800"}`}>{row.issue}</td>
                      <td className="px-3 py-2.5 align-top leading-relaxed">{row.action}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Calendar Roadmap Phases */}
        {briefing.phases && briefing.phases.length > 0 && (
          <section className="space-y-2.5">
            <h3 className={`flex items-center gap-1.5 text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
              <Calendar size={15} className="text-indigo-500 shrink-0" />
              <span>{t("日历窗口节奏表与止损节点", "Calendar-Aware Execution Roadmap")}</span>
            </h3>
            <div className="space-y-2">
              {briefing.phases.map((phase, idx) => (
                <div
                  key={idx}
                  className={`rounded-2xl border p-3.5 flex flex-col sm:flex-row sm:items-baseline gap-2 sm:gap-4 ${
                    isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)]" : "border-slate-200 bg-slate-50/60"
                  }`}
                >
                  <div className="sm:w-36 shrink-0">
                    <span className="inline-block rounded-md bg-indigo-500/15 px-2 py-0.5 text-[11px] font-bold text-indigo-600 dark:text-indigo-300">
                      {phase.window}
                    </span>
                    <div className={`mt-1 text-xs font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
                      {phase.title}
                    </div>
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className={`text-xs leading-relaxed ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-700"}`}>
                      {phase.actions}
                    </p>
                    {phase.gate && (
                      <p className={`text-[11px] font-medium ${isDark ? "text-amber-300" : "text-amber-700"}`}>
                        ⚡ {t("止损/触发线：", "Trigger gate: ")}{phase.gate}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
