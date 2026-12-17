import { useId } from "react";
import { Check, Database, ListChecks, Lock, ShieldCheck } from "lucide-react";
import { isProjectFactOther, type RecordedProjectFact, type UnderstandingQuestion } from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";

type Props = {
  question: UnderstandingQuestion;
  options: string[];
  answer: string;
  disabled: boolean;
  saving: boolean;
  onOptions: (ids: string[]) => void;
  onAnswer: (answer: string) => void;
  onConfirm: () => void;
};
export function ProjectFactReview({ question, options, answer, disabled, saving, onOptions, onAnswer, onConfirm }: Props) {
  const id = useId();
  const { t } = useUiPreferences();
  const selected = question.options.filter(option => options.includes(option.id));
  const other = selected.some(option => isProjectFactOther(option.label));
  const showAnswer = !question.options.length || other;
  const ready = showAnswer ? Boolean(answer.trim()) : selected.length > 0;
  return <section className="understanding-fact-card" aria-labelledby={`${id}-title`}>
    <header><span className="understanding-fact-icon"><ListChecks size={19} aria-hidden="true" /></span><div>
      <p className="understanding-fact-kicker">{t("下一步 · 核对项目事实", "Next · Verify a project fact")}</p>
      <h3 id={`${id}-title`}>{question.text}</h3>
    </div></header>
    {question.options.length > 0 && <fieldset className="understanding-fact-options" aria-labelledby={`${id}-title`} disabled={disabled}>
      {question.options.map(option => <label key={option.id} data-selected={options.includes(option.id)}>
        <input name={id} type={question.allowMultiple ? "checkbox" : "radio"} value={option.id} checked={options.includes(option.id)}
          onChange={event => onOptions(question.allowMultiple
            ? event.target.checked ? [...options, option.id] : options.filter(value => value !== option.id)
            : [option.id])} />
        <span>{option.label}</span>
      </label>)}
    </fieldset>}
    {showAnswer && <label className="understanding-fact-answer">{t("你的说明", "Your answer")}
      <input type="text" maxLength={2000} value={answer} disabled={disabled} onChange={event => onAnswer(event.target.value)}
        placeholder={t("填写实际情况", "Enter what the project actually uses")} />
    </label>}
    <footer>
      <span><Lock size={13} aria-hidden="true" />{t("仅保存项目背景 · 不发送、不改简历", "Saves background locally · no model call or resume change")}</span>
      <button type="button" className="understanding-primary" disabled={disabled || !ready} onClick={onConfirm}>
        <Check size={15} aria-hidden="true" />{saving ? t("正在确认…", "Confirming…") : t("确认项目事实", "Confirm project fact")}
      </button>
    </footer>
  </section>;
}
export function ProjectFactReceipts({ facts }: { facts: Array<{ id: string; fact: RecordedProjectFact }> }) {
  const { t } = useUiPreferences();
  const latest = facts.at(-1);
  if (!latest) return null;
  return <section className="understanding-fact-receipts" aria-label={t("已确认项目事实", "Confirmed project facts")}>
    <header><ShieldCheck size={16} aria-hidden="true" /><strong>{t("已确认项目事实", "Confirmed project facts")}</strong><span>{t("仅项目背景", "Background only")}</span></header>
    <div><Database size={15} aria-hidden="true" /><strong>{latest.fact.answer}</strong><span>{latest.fact.question.text}</span></div>
    {facts.length > 1 && <details><summary>{t(`查看其余 ${facts.length - 1} 条事实`, `View ${facts.length - 1} other facts`)}</summary>
      <dl>{facts.slice(0, -1).map(({ id, fact }) => <div key={id}><dt>{fact.question.text}</dt><dd>{fact.answer}</dd></div>)}</dl>
    </details>}
  </section>;
}
