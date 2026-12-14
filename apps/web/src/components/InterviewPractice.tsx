import type { InterviewNote, InterviewQuestion, openInterviewNotes } from "../lib/interview-notes";
import type { InterviewAnswerReview } from "@better-me/agent-contracts/career-studio";
import { currentPracticeAttempts, nextInterviewAction } from "../lib/interview-practice";
import { opportunityDateTimeInput, parseOpportunityDateTimeInput } from "../lib/opportunities";
import { useUiPreferences } from "../lib/ui-preferences";

type Props = {
  question: InterviewQuestion;
  suggestion?: InterviewAnswerReview;
  note: InterviewNote;
  store: ReturnType<typeof openInterviewNotes>;
  editor?: InterviewPracticeDraft;
  setEditor: (editor: InterviewPracticeDraft | undefined) => void;
  onSave: (change: () => InterviewNote) => void;
  onError: (message: string) => void;
  disabled: boolean;
};

export type InterviewPracticeDraft =
  | { kind: "plan"; revision: number; criterion: string; due: string }
  | { kind: "practice" | "retest"; revision: number; id: string; prompt: string; answer: string;
      evidence: string; verdict: "" | "met" | "retry"; independent: boolean };

function nextMorning() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  return date.toISOString();
}

export function InterviewPractice({ question, suggestion, note, store, editor, setEditor, onSave, onError, disabled }: Props) {
  const { t } = useUiPreferences();
  if (note.status !== "committed") return null;
  const { id, plan } = question;
  const next = nextInterviewAction(question);
  const currentAttempts = currentPracticeAttempts(question);
  const last = currentAttempts.at(-1);
  const canRetest = currentAttempts.some(attempt => attempt.kind === "practice");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const stamp = (value: string) => opportunityDateTimeInput(value).replace("T", " ");

  function startPlan() {
    setEditor({ kind: "plan", revision: note.revision, criterion: plan?.criterion ?? question.improve.slice(0, 2000),
      due: opportunityDateTimeInput(plan?.dueAt ?? nextMorning()) });
  }
  function startAttempt(kind: "practice" | "retest") {
    setEditor({ kind, revision: note.revision, id: crypto.randomUUID(), prompt: "", answer: "", evidence: "", verdict: "", independent: false });
  }
  function submit(draft: InterviewPracticeDraft) {
    onSave(() => {
      if (draft.kind === "plan") {
        const dueAt = parseOpportunityDateTimeInput(draft.due, plan?.dueAt);
        if (!dueAt) throw Error(t("请选择下次练习时间。", "Choose when to practice."));
        return store.plan(id, { criterion: draft.criterion.trim(), dueAt }, draft.revision);
      }
      return store.attempt(id, {
        id: draft.id, kind: draft.kind, ...(draft.kind === "retest" ? { prompt: draft.prompt.trim() } : {}),
        answer: draft.answer.trim(), evidence: draft.evidence.trim(), met: draft.verdict === "met",
        independent: draft.kind === "retest" && draft.independent,
      }, draft.revision);
    });
  }
  const valid = editor && (editor.kind === "plan"
    ? editor.criterion.trim() && editor.due
    : editor.answer.trim() && editor.evidence.trim() && editor.verdict &&
      (editor.kind !== "retest" || editor.prompt.trim() && editor.independent));
  const reviewLabel = t("独立换题复测", "Independent retest");
  const practiceLabel = t("记录练习", "Log practice");
  return <section className="opportunity-activity-form" data-question-practice={id} aria-label={t("练习与复测", "Practice and retest")}>
    {plan && <>
      <strong>{plan.resolvedAt ? t("独立复测已达标", "Independent retest passed") :
        next === "retest" ? t("下一步 · 独立换题复测", "Next · Independent retest") :
        last ? t("下一步 · 针对未达标项补练", "Next · Practice the missed criterion") : t("下一步 · 练习原题", "Next · Practice the original question")}</strong>
      <p>{plan.criterion}</p>
      {!plan.resolvedAt && <time dateTime={plan.dueAt}>{stamp(plan.dueAt)} · {zone}</time>}
      {last && <p>{t("上次判断依据", "Last assessment evidence")} · {last.evidence}</p>}
    </>}
    {!editor && <div className="opportunity-detail-actions">
      {!plan ? <button type="button" className="studio-button" disabled={disabled} onClick={startPlan}>{t("安排练习", "Plan practice")}</button>
        : plan.resolvedAt ?
          <button type="button" className="studio-button" disabled={disabled} onClick={() => onSave(() => store.restore(id, note.revision))}>{t("重新安排复测", "Reopen retest")}</button>
          : <>
            <button type="button" className={next === "practice" ? "studio-button primary" : "studio-button"} disabled={disabled}
              onClick={() => startAttempt("practice")}>{practiceLabel}</button>
            {canRetest && <button type="button" className={next === "retest" ? "studio-button primary" : "studio-button"} disabled={disabled}
              onClick={() => startAttempt("retest")}>{reviewLabel}</button>}
            <button type="button" className="studio-button" disabled={disabled} onClick={startPlan}>{t("调整计划", "Edit plan")}</button>
          </>}
    </div>}
    {editor && <fieldset className="opportunity-activity-form" disabled={disabled}>
      <legend>{editor.kind === "plan" ? t("练习计划", "Practice plan") : editor.kind === "retest" ? reviewLabel : practiceLabel}</legend>
      {editor.kind === "plan" ? <>
        {suggestion && editor.criterion !== suggestion.criterion && <div>
          <p>{suggestion.gap}</p>
          <p>{suggestion.criterion}</p>
          <button type="button" className="studio-button" onClick={() => setEditor({ ...editor, criterion: suggestion.criterion })}>
            {t("采用建议标准", "Use suggested criterion")}
          </button>
        </div>}
        <label>{t("达标标准", "Success criterion")}<textarea rows={2} maxLength={2000} value={editor.criterion}
          onChange={event => setEditor({ ...editor, criterion: event.target.value })} /></label>
        <label>{t("下次练习或复测时间", "Next practice or retest")} · {zone}<input type="datetime-local" value={editor.due}
          onChange={event => setEditor({ ...editor, due: event.target.value })} /></label>
      </> : <>
        {editor.kind === "retest" && suggestion && !editor.prompt && !plan?.attempts.some(attempt => attempt.prompt === suggestion.followUp) &&
          <button type="button" className="studio-button" onClick={() => setEditor({ ...editor, prompt: suggestion.followUp })}>
            {suggestion.fallback ? t("使用范围核对题", "Use the scope question") : t("使用本机生成的新题", "Use the locally generated question")}
          </button>}
        {editor.kind === "retest" && <label>{t("新题题面", "New question")}<textarea rows={2} maxLength={12000} value={editor.prompt}
          placeholder={t("换一道考查同一能力的新题", "Use a different question testing the same skill")}
          onChange={event => setEditor({ ...editor, prompt: event.target.value })} /></label>}
        <label>{t("本次回答", "Your answer")}<textarea rows={3} maxLength={12000} value={editor.answer}
          onChange={event => setEditor({ ...editor, answer: event.target.value })} /></label>
        <label>{t("自评结果", "Self-assessment")}<select value={editor.verdict}
          onChange={event => setEditor({ ...editor, verdict: event.target.value as typeof editor.verdict })}>
          <option value="">{t("选择结果", "Select an outcome")}</option>
          <option value="met">{t("达到标准", "Met the criterion")}</option>
          <option value="retry">{t("仍需练习", "Needs practice")}</option>
        </select></label>
        <label>{t("判断依据", "Assessment evidence")}<textarea rows={2} maxLength={4000} value={editor.evidence}
          placeholder={t("引用回答中的关键句，说明哪里达标或还缺什么", "Quote your answer and explain what met the criterion or was missing")}
          onChange={event => setEditor({ ...editor, evidence: event.target.value })} /></label>
        {editor.kind === "retest" && <label className="activity-check"><input type="checkbox" checked={editor.independent}
          onChange={event => setEditor({ ...editor, independent: event.target.checked })} />
          {t("我独立完成了这道新题，作答时未参考答案或提示", "I answered this new question independently, without a solution or hints")}</label>}
      </>}
      <div className="opportunity-detail-actions">
        <button type="button" className="studio-button" onClick={() => { setEditor(undefined); onError(""); }}>{t("取消", "Cancel")}</button>
        <button type="button" className="studio-button primary" disabled={!valid} onClick={() => submit(editor)}>
          {editor.kind === "plan" ? t("保存计划", "Save plan") : editor.kind === "retest" ? t("保存复测", "Save retest") : t("保存练习", "Save practice")}
        </button>
      </div>
    </fieldset>}
    {!!plan?.attempts.length && <details>
      <summary>{t(`练习与复测记录（${plan.attempts.length}）`, `Practice history (${plan.attempts.length})`)}</summary>
      <p>{t("原始问题", "Original question")} · {question.question}</p>
      {plan.attempts.map(attempt => <article key={attempt.id}>
        <strong>{attempt.kind === "practice" ? t("练习", "Practice") : reviewLabel} · {attempt.met ? t("自评达标", "Self-assessed pass") : t("仍需练习", "Needs practice")}</strong>
        <time dateTime={attempt.at}> · {stamp(attempt.at)}</time>
        {attempt.criterion && <p>{t("当时的标准", "Criterion at the time")} · {attempt.criterion}</p>}
        {attempt.prompt && <p>{attempt.prompt}</p>}
        <p>{attempt.answer}</p>
        <p>{t("判断依据", "Assessment evidence")} · {attempt.evidence}</p>
      </article>)}
    </details>}
  </section>;
}
