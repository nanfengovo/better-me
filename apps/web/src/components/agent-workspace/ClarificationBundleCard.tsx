import { useState } from "react";
import { Check, CheckCircle2, HelpCircle, Send, SkipForward } from "lucide-react";
import type { ClarificationQuestion } from "../../services/agent-client";
import type { TranslateFn } from "./AgentReplyActionsCard";

export interface ClarificationBundleCardProps {
  cardKey: string;
  title: string;
  summary?: string;
  questions: ClarificationQuestion[];
  submitLabel?: string;
  isDark: boolean;
  t: TranslateFn;
  disabled?: boolean;
  submittedSummary?: string;
  onSubmit?: (cardKey: string, formattedAnswer: string) => Promise<boolean> | boolean | void;
}

export function formatClarificationResponse(
  questions: readonly ClarificationQuestion[],
  selectedIds: Readonly<Record<string, string[]>>,
  freeTexts: Readonly<Record<string, string>>,
  skipped: Readonly<Record<string, boolean>>,
  t: TranslateFn,
): string {
  const lines = questions.map((question, index) => {
    const num = index + 1;
    if (skipped[question.id]) {
      return `${num}. ${question.prompt}：${t("暂时跳过", "Skipped for now")}`;
    }
    const pickedLabels = (selectedIds[question.id] ?? [])
      .map((optionId) => question.options.find((opt) => opt.id === optionId)?.label)
      .filter((label): label is string => Boolean(label));
    const note = (freeTexts[question.id] ?? "").trim();
    if (pickedLabels.length > 0 && note) {
      return `${num}. ${question.prompt}：${pickedLabels.join("、")}（${t("补充", "Note")}：${note}）`;
    }
    if (pickedLabels.length > 0) {
      return `${num}. ${question.prompt}：${pickedLabels.join("、")}`;
    }
    if (note) {
      return `${num}. ${question.prompt}：${note}`;
    }
    return `${num}. ${question.prompt}：${t("暂未填写", "Not specified")}`;
  });
  return `${t("以下是我的澄清回答：", "Here are my clarification answers:")}\n${lines.join("\n")}`;
}

export function ClarificationBundleCard({
  cardKey,
  title,
  summary,
  questions,
  submitLabel,
  isDark,
  t,
  disabled = false,
  submittedSummary,
  onSubmit,
}: ClarificationBundleCardProps) {
  const [selectedIds, setSelectedIds] = useState<Record<string, string[]>>({});
  const [freeTexts, setFreeTexts] = useState<Record<string, string>>({});
  const [skipped, setSkipped] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const isSubmitted = Boolean(submittedSummary);
  const answeredCount = questions.filter((q) => {
    const hasChoice = (selectedIds[q.id]?.length ?? 0) > 0;
    const hasText = (freeTexts[q.id]?.trim().length ?? 0) > 0;
    return hasChoice || hasText || Boolean(skipped[q.id]);
  }).length;

  const toggleOption = (question: ClarificationQuestion, optionId: string) => {
    if (disabled || submitting || isSubmitted) return;
    setSubmitError(null);
    setSkipped((prev) => (prev[question.id] ? { ...prev, [question.id]: false } : prev));
    setSelectedIds((prev) => {
      const current = prev[question.id] ?? [];
      if (question.selection === "multiple") {
        const next = current.includes(optionId)
          ? current.filter((id) => id !== optionId)
          : [...current, optionId];
        return { ...prev, [question.id]: next };
      }
      const next = current.includes(optionId) ? [] : [optionId];
      return { ...prev, [question.id]: next };
    });
  };

  const handleFreeTextChange = (questionId: string, value: string) => {
    if (disabled || submitting || isSubmitted) return;
    setSubmitError(null);
    setSkipped((prev) => (prev[questionId] ? { ...prev, [questionId]: false } : prev));
    setFreeTexts((prev) => ({ ...prev, [questionId]: value }));
  };

  const toggleSkip = (questionId: string) => {
    if (disabled || submitting || isSubmitted) return;
    setSubmitError(null);
    setSkipped((prev) => {
      const nextSkipped = !prev[questionId];
      if (nextSkipped) {
        setSelectedIds((choices) => ({ ...choices, [questionId]: [] }));
        setFreeTexts((texts) => ({ ...texts, [questionId]: "" }));
      }
      return { ...prev, [questionId]: nextSkipped };
    });
  };

  const handleSubmit = async () => {
    if (!onSubmit || disabled || submitting || isSubmitted || answeredCount === 0) return;
    const formatted = formatClarificationResponse(questions, selectedIds, freeTexts, skipped, t);
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await onSubmit(cardKey, formatted);
      if (result === false) {
        setSubmitError(t("发送未完成，你的选择已保留，可直接重试。", "Sending did not finish. Your selections are preserved; try again."));
      }
    } catch (error) {
      setSubmitError(
        error instanceof Error
          ? error.message
          : t("发送失败，你的选择已保留，可直接重试。", "Failed to send. Your selections are preserved; try again."),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="clarification-bundle-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className={`flex items-center gap-1.5 font-bold text-xs ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
            <HelpCircle size={14} className={isDark ? "text-emerald-400 shrink-0" : "text-emerald-600 shrink-0"} />
            <span>{title}</span>
          </div>
          {summary && (
            <p className={`text-[11px] leading-relaxed ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
              {summary}
            </p>
          )}
        </div>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
            isSubmitted
              ? isDark
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-emerald-200 bg-emerald-50 text-emerald-800"
              : isDark
                ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)] text-[var(--ui-text-muted,#a7adbd)]"
                : "border-slate-200 bg-slate-50 text-slate-600"
          }`}
        >
          {isSubmitted
            ? t("已提交澄清", "Submitted")
            : t(`已答 ${answeredCount}/${questions.length} · 仅用于收敛方案`, `${answeredCount}/${questions.length} answered · read-only`)}
        </span>
      </div>

      {isSubmitted ? (
        <div
          className={`rounded-xl border p-3 text-[11px] leading-relaxed whitespace-pre-wrap ${
            isDark
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-100"
              : "border-emerald-200 bg-emerald-50/70 text-emerald-950"
          }`}
        >
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-emerald-600 dark:text-emerald-300">
            <CheckCircle2 size={13} />
            <span>{t("已作为下一轮回答提交", "Sent as your next reply")}</span>
          </div>
          {submittedSummary}
        </div>
      ) : (
        <div className="space-y-3">
          {questions.map((question, idx) => {
            const currentChoices = selectedIds[question.id] ?? [];
            const isSkipped = Boolean(skipped[question.id]);
            return (
              <fieldset
                key={question.id}
                className={`rounded-xl border p-3 space-y-2 ${
                  isDark
                    ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)]/75"
                    : "border-slate-200/90 bg-slate-50/60"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <legend className={`text-xs font-semibold leading-snug ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
                    <span className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded-md bg-emerald-500/15 font-mono text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                      {idx + 1}
                    </span>
                    {question.prompt}
                    {question.selection === "multiple" && (
                      <span className={`ml-1.5 text-[10px] font-normal ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                        ({t("可多选", "Multi-select")})
                      </span>
                    )}
                  </legend>
                  {question.canSkip && (
                    <button
                      type="button"
                      aria-pressed={isSkipped}
                      disabled={disabled || submitting}
                      onClick={() => toggleSkip(question.id)}
                      className={`shrink-0 inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[10px] font-medium transition-colors duration-150 cursor-pointer disabled:opacity-40 ${
                        isSkipped
                          ? isDark
                            ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                            : "border-amber-300 bg-amber-50 text-amber-800"
                          : isDark
                            ? "border-[var(--ui-border,#484b58)] text-[var(--ui-text-muted,#a7adbd)] hover:text-white"
                            : "border-slate-200 bg-white text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      <SkipForward size={10} />
                      <span>{isSkipped ? t("已跳过", "Skipped") : t("跳过", "Skip")}</span>
                    </button>
                  )}
                </div>

                {question.whyItMatters && (
                  <p className={`text-[11px] leading-relaxed ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                    {question.whyItMatters}
                  </p>
                )}

                {question.options.length > 0 && (
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label={question.prompt}>
                    {question.options.map((option) => {
                      const active = currentChoices.includes(option.id);
                      return (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={active}
                          disabled={disabled || submitting}
                          onClick={() => toggleOption(question, option.id)}
                          className={`agent-btn-press inline-flex min-h-8 items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-medium transition-[background-color,border-color,color,transform] duration-150 cursor-pointer disabled:opacity-40 ${
                            active
                              ? isDark
                                ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200 shadow-xs"
                                : "border-emerald-500 bg-emerald-50 text-emerald-900 shadow-2xs"
                              : isDark
                                ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface,#27282f)] text-[var(--ui-text-secondary,#c7cad4)] hover:border-emerald-500/40 hover:text-white"
                                : "border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:text-slate-900"
                          }`}
                        >
                          {active && <Check size={11} className="shrink-0 text-emerald-500" />}
                          <span>{option.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {question.allowFreeText && (
                  <input
                    type="text"
                    value={freeTexts[question.id] ?? ""}
                    disabled={disabled || submitting}
                    onChange={(event) => handleFreeTextChange(question.id, event.target.value)}
                    aria-label={t(`第 ${idx + 1} 题补充说明`, `Question ${idx + 1} note`)}
                    placeholder={
                      question.placeholder ||
                      (question.options.length > 0
                        ? t("其他情况或补充说明（选填）…", "Other details or notes (optional)…")
                        : t("输入你的真实情况…", "Type your answer…"))
                    }
                    className={`w-full h-9 rounded-xl border px-3 text-xs outline-none transition-colors duration-150 disabled:opacity-50 ${
                      isDark
                        ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-input,#22232a)] text-[var(--ui-text,#edeef4)] placeholder:text-[var(--ui-text-muted,#a7adbd)] focus:border-emerald-500"
                        : "border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:border-emerald-600"
                    }`}
                  />
                )}
              </fieldset>
            );
          })}

          {submitError && (
            <p role="alert" className="text-[11px] text-rose-500">
              {submitError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className={`text-[10px] ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
              {t("提交后仅作为你的下一条对话发送，不会自动修改简历或执行外部动作。", "Submits only as your next chat reply; does not edit your resume or run tools.")}
            </span>
            {onSubmit && (
              <button
                type="button"
                disabled={disabled || submitting || answeredCount === 0}
                onClick={() => void handleSubmit()}
                className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-xs font-bold text-white shadow-xs transition-[background-color,transform,opacity] duration-150 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <Send size={12} />
                <span>{submitting ? t("正在提交…", "Submitting…") : submitLabel || t("提交回答并继续分析", "Submit answers & continue")}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
