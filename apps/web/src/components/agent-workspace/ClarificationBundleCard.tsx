import { useMemo, useState } from "react";
import { Check, ListChecks, Loader2, Send, ShieldCheck, SkipForward } from "lucide-react";
import type { ClarificationQuestion } from "../../services/agent-client";
import { normalizeClarificationQuestions } from "../../lib/clarification-normalize";
import type { TranslateFn } from "./AgentReplyActionsCard";
import "./clarification-bundle.css";

export interface ClarificationBundleCardProps {
  cardKey: string;
  title: string;
  summary?: string;
  questions: ClarificationQuestion[];
  submitLabel?: string;
  answersOnly?: boolean;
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
  answersOnly = false,
): string {
  const lines = questions.map((question, index) => {
    const num = index + 1;
    const prefix = `${num}. ${question.prompt.replace(/[?？。.：:]+$/, "")}${t("：", ": ")}`;
    if (skipped[question.id]) {
      return answersOnly ? "" : prefix + t("暂时跳过", "Skipped for now");
    }
    const pickedLabels = (selectedIds[question.id] ?? [])
      .map((optionId) => question.options.find((opt) => opt.id === optionId)?.label)
      .filter((label): label is string => Boolean(label));
    const note = (freeTexts[question.id] ?? "").trim();
    // The questions themselves can reveal information inferred from the resume.
    if (answersOnly) return [...pickedLabels, note].filter(Boolean).join("\n");
    const choices = pickedLabels.join(t("、", ", "));
    if (choices && note) return prefix + choices + t(`（补充：${note}）`, ` (Note: ${note})`);
    return prefix + (choices || note || t("暂未填写", "Not specified"));
  });
  if (answersOnly) return lines.filter(Boolean).join("\n");
  return `${t("以下是我的澄清回答：", "Here are my clarification answers:")}\n${lines.join("\n")}`;
}

function renderOptionLabel(label: string) {
  const colonIdx = label.indexOf("：");
  if (colonIdx > 0 && colonIdx <= 22 && colonIdx < label.length - 1) {
    const lead = label.slice(0, colonIdx);
    const rest = label.slice(colonIdx);
    return (
      <span className="clarify-option-text">
        <span className="clarify-option-lead">{lead}</span>
        <span className="clarify-option-detail">{rest}</span>
      </span>
    );
  }
  return <span className="clarify-option-text">{label}</span>;
}

export function ClarificationBundleCard({
  cardKey,
  title,
  summary,
  questions,
  submitLabel,
  answersOnly = false,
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

  const normalizedQuestions = useMemo(() => normalizeClarificationQuestions(questions), [questions]);

  const isSubmitted = Boolean(submittedSummary);
  const isQuestionAnswered = (question: ClarificationQuestion): boolean => {
    const hasChoice = (selectedIds[question.id]?.length ?? 0) > 0;
    const hasText = (freeTexts[question.id]?.trim().length ?? 0) > 0;
    return hasChoice || hasText;
  };
  const answeredCount = normalizedQuestions.filter((q) => isQuestionAnswered(q) || Boolean(skipped[q.id])).length;
  const canSubmit = answersOnly ? normalizedQuestions.some(isQuestionAnswered) : answeredCount > 0;
  const progressRatio = normalizedQuestions.length > 0 ? Math.min(1, answeredCount / normalizedQuestions.length) : 0;
  const allAnswered = normalizedQuestions.length > 0 && answeredCount === normalizedQuestions.length;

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
    if (!onSubmit || disabled || submitting || isSubmitted || !canSubmit) return;
    const formatted = formatClarificationResponse(normalizedQuestions, selectedIds, freeTexts, skipped, t, answersOnly);
    if (!formatted) return;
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
    <section
      className={`clarify-card ${isDark ? "is-dark" : ""}`.trim()}
      data-testid="clarification-bundle-card"
      aria-label={title}
    >
      <header className="clarify-header">
        <div className="clarify-header-top">
          <div className="clarify-title-row">
            <span className="clarify-icon-badge" aria-hidden="true">
              <ListChecks size={13} />
            </span>
            <div className="clarify-title-copy">
              <h4 className="clarify-title">{title}</h4>
            </div>
          </div>
          <span
            className={`clarify-progress-pill ${
              isSubmitted ? "is-submitted" : allAnswered ? "is-complete" : ""
            }`.trim()}
          >
            {(isSubmitted || allAnswered) && <Check size={10} aria-hidden="true" />}
            <span>
              {isSubmitted
                ? t("已提交澄清", "Submitted")
                : t(`已答 ${answeredCount}/${normalizedQuestions.length}`, `${answeredCount}/${normalizedQuestions.length}`)}
            </span>
          </span>
        </div>
        {summary && <p className="clarify-summary">{summary}</p>}
        {!isSubmitted && (
          <div className="clarify-progress-track" aria-hidden="true">
            <div
              className="clarify-progress-fill"
              style={{ transform: `scaleX(${progressRatio})` }}
            />
          </div>
        )}
      </header>

      {!isSubmitted && (
        <>
          <div className="clarify-body">
            {normalizedQuestions.map((question, idx) => {
              const currentChoices = selectedIds[question.id] ?? [];
              const isSkipped = Boolean(skipped[question.id]);
              const answered = isQuestionAnswered(question);
              const isMultiple = question.selection === "multiple";
              const isCompactChips =
                question.options.length > 0 && question.options.every((opt) => opt.label.length <= 14);

              return (
                <fieldset
                  key={question.id}
                  className="clarify-question"
                  aria-label={question.prompt}
                  data-answered={answered ? "true" : undefined}
                  data-skipped={isSkipped ? "true" : undefined}
                >
                  <div className="clarify-q-head">
                    <legend className="clarify-q-legend">
                      <span className="clarify-q-index" aria-hidden="true">
                        {answered && !isSkipped ? <Check size={11} strokeWidth={2.6} /> : idx + 1}
                      </span>
                      <span className="clarify-q-prompt-wrap">
                        <span>{question.prompt}</span>
                        <span className={`clarify-q-mode ${question.options.length > 0 && isMultiple ? "is-multiple" : ""}`.trim()}>
                          {question.options.length === 0
                            ? t("简答", "Text")
                            : isMultiple
                              ? t("可多选", "Multi")
                              : t("单选", "Single")}
                        </span>
                      </span>
                    </legend>
                    {question.canSkip && (
                      <button
                        type="button"
                        aria-pressed={isSkipped}
                        disabled={disabled || submitting}
                        onClick={() => toggleSkip(question.id)}
                        className="clarify-skip"
                      >
                        <SkipForward size={10} aria-hidden="true" />
                        <span>{isSkipped ? t("已跳过", "Skipped") : t("跳过", "Skip")}</span>
                      </button>
                    )}
                  </div>

                  {question.whyItMatters && (
                    <p className="clarify-q-why">{question.whyItMatters}</p>
                  )}

                  {question.options.length > 0 && (
                    <div
                      className={`clarify-options ${isCompactChips ? "is-chips" : "is-list"}`}
                      role="group"
                      aria-label={question.prompt}
                    >
                      {question.options.map((option) => {
                        const active = currentChoices.includes(option.id);
                        return (
                          <button
                            key={option.id}
                            type="button"
                            aria-pressed={active}
                            disabled={disabled || submitting}
                            onClick={() => toggleOption(question, option.id)}
                            className="clarify-option"
                          >
                            <span
                              className={`clarify-option-indicator ${isMultiple ? "is-checkbox" : "is-radio"}`}
                              aria-hidden="true"
                            >
                              {isMultiple ? (
                                active ? <Check size={10} strokeWidth={3} /> : null
                              ) : (
                                <span className="clarify-option-dot" />
                              )}
                            </span>
                            {renderOptionLabel(option.label)}
                            {question.recommendedOptionId === option.id && (
                              <span className="clarify-recommendation">{t("推荐", "Recommended")}</span>
                            )}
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
                      className="clarify-input"
                    />
                  )}
                </fieldset>
              );
            })}

            {submitError && (
              <p role="alert" className="clarify-error">
                {submitError}
              </p>
            )}
          </div>

          <footer className="clarify-footer">
            <div className="clarify-privacy">
              <ShieldCheck size={12} aria-hidden="true" />
              <span>
                {t(
                  "提交后，答案将发到当前对话。",
                  "Your answers will be sent to this chat.",
                )}
              </span>
            </div>
            {onSubmit && (
              <div className="clarify-footer-actions">
                <button
                  type="button"
                  disabled={disabled || submitting || !canSubmit}
                  onClick={() => void handleSubmit()}
                  className="clarify-submit"
                >
                  {submitting ? (
                    <Loader2 size={13} className="clarify-submit-spin" aria-hidden="true" />
                  ) : (
                    <Send size={12} aria-hidden="true" />
                  )}
                  <span>
                    {submitting
                      ? t("正在提交…", "Submitting…")
                      : submitLabel || t("提交回答并继续分析", "Submit answers & continue")}
                  </span>
                </button>
              </div>
            )}
          </footer>
        </>
      )}
    </section>
  );
}
