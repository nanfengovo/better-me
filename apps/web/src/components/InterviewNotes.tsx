import { useContext, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { inventoryDigest } from "@better-me/agent-contracts";
import type { StudioLocalRuntime } from "@better-me/agent-contracts/career-studio";
import { currentAnswerReview, InterviewNoteConflictError, openInterviewNotes, subscribeInterviewNotes, type InterviewNote, type InterviewQuestion } from "../lib/interview-notes";
import { opportunityDateTimeInput, parseOpportunityDateTimeInput, type InterviewInvitation, type Opportunity } from "../lib/opportunities";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { useUiPreferences } from "../lib/ui-preferences";
import { useConfirm } from "./ConfirmationDialog";
import { InterviewNoteFocus, InterviewNoteWriteStatus, localOpportunityZone } from "./OpportunityActivity";
import { InterviewPractice, type InterviewPracticeDraft } from "./InterviewPractice";
import { InterviewAnswerPanel } from "./InterviewAnswerReview";
import "./interview-notes.css";

export interface InterviewNotesProps {
  job: Opportunity;
  workspaceKey: string;
  claims: readonly { id: string; text: string }[];
  round: Pick<InterviewInvitation, "id" | "round" | "scheduledAt" | "timeZone" | "applicationId">;
  materialLabel: string;
  sourceFingerprint?: string;
  renderAnalysis: (note: InterviewNote) => ReactNode;
}

function blankQuestion(): InterviewQuestion {
  return { id: crypto.randomUUID(), question: "", answer: "", improve: "" };
}

function readNote(store: ReturnType<typeof openInterviewNotes>) {
  try {
    return { note: store.read(), error: "" };
  } catch (failure) {
    return { note: undefined, error: failure instanceof Error ? failure.message : "无法读取面试笔记。" };
  }
}

export function InterviewNotes(props: InterviewNotesProps) {
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const identity = JSON.stringify([generation, props.workspaceKey, props.job.id, props.round.id]);
  return <InterviewNoteSession key={identity} {...props} />;
}

function InterviewNoteSession({ job, workspaceKey, claims, round, materialLabel, sourceFingerprint, renderAnalysis }: InterviewNotesProps) {
  const { t } = useUiPreferences();
  const confirm = useConfirm();
  const focus = useContext(InterviewNoteFocus);
  const reportWriteStatus = useContext(InterviewNoteWriteStatus);
  const container = useRef<HTMLElement>(null);
  const saving = useRef(false);
  const [store] = useState(() => openInterviewNotes({ workspace: workspaceKey, jobId: job.id, interviewId: round.id }));
  const [initial] = useState(() => readNote(store));
  const [note, setNote] = useState(initial.note);
  const [error, setError] = useState(initial.error);
  const [blocked, setBlocked] = useState(!!initial.error);
  const [unsaved, setUnsaved] = useState(false);
  // Keep the editor at the round level so collapsing the question list cannot discard an unfinished answer.
  const [practice, setPractice] = useState<{ questionId: string; editor: InterviewPracticeDraft }>();
  const [runtime, setRuntime] = useState<StudioLocalRuntime>();
  const hasUnwritten = unsaved || !!practice;
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(initial.note?.status !== "committed");
  const source = job.application.interviews?.find(item => item.id === round.id);
  const [defaultTime] = useState(() => {
    if (source?.completedAt) return source.completedAt;
    if (source?.kind === "direct") return source.occurredAt;
    if (round.scheduledAt && Date.parse(round.scheduledAt) <= Date.now()) return round.scheduledAt;
    return new Date().toISOString();
  });
  const [time, setTime] = useState(() => opportunityDateTimeInput(initial.note?.occurredAt ?? defaultTime));
  const [questions, setQuestions] = useState<InterviewQuestion[]>(() => initial.note?.questions ?? [blankQuestion()]);
  const claimIndex = useMemo(() => new Map(claims.map(claim => [claim.id, claim.text])), [claims]);
  const staleClaims = new Set(questions.filter(item => {
    if (!item.claimId) return false;
    const text = claimIndex.get(item.claimId);
    return !text || inventoryDigest(text) !== item.claimHash;
  }).map(item => item.id));

  function loadSaved(next?: InterviewNote) {
    setPractice(undefined);
    setNote(next);
    setTime(opportunityDateTimeInput(next?.occurredAt ?? defaultTime));
    setQuestions(next?.questions ?? [blankQuestion()]);
    setEditing(next?.status !== "committed");
    setBlocked(false);
    setUnsaved(false);
    setError("");
  }
  const receiveExternalChange = useEffectEvent(() => {
    if (saving.current) return;
    const latest = readNote(store);
    if (latest.error) { setBlocked(true); setError(latest.error); return; }
    if (latest.note?.revision === note?.revision) return;
    if (hasUnwritten || blocked || (expanded && editing)) {
      setBlocked(true);
      setUnsaved(true);
      setError(t("另一窗口已更新这轮笔记。当前输入留在本页，可先下载再读取最新版本。", "This interview changed elsewhere. Download your text before loading the latest version."));
      return;
    }
    loadSaved(latest.note);
  });
  useEffect(() => subscribeInterviewNotes(() => receiveExternalChange(), {
    workspace: workspaceKey, jobId: job.id, interviewId: round.id,
  }), [workspaceKey, job.id, round.id]);
  useEffect(() => {
    if (!hasUnwritten) return;
    reportWriteStatus?.(round.id, true);
    function protect(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ""; }
    window.addEventListener("beforeunload", protect);
    return () => {
      reportWriteStatus?.(round.id, false);
      window.removeEventListener("beforeunload", protect);
    };
  }, [hasUnwritten, reportWriteStatus, round.id]);

  const openTarget = useEffectEvent((id: string) => {
    if (id !== round.id && !questions.some(item => item.id === id)) return;
    setExpanded(true);
    window.requestAnimationFrame(() => {
      const root = container.current;
      if (!root) return;
      const item = [...root.querySelectorAll<HTMLElement>("[data-interview-question-id]")].find(node => node.dataset.interviewQuestionId === id);
      const target = item ?? root.querySelector<HTMLElement>("textarea") ?? root;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "nearest" });
    });
  });
  useEffect(() => {
    if (focus?.section === "review" && focus.itemId) openTarget(focus.itemId);
  }, [focus]);

  function persist(next: InterviewQuestion[], nextTime: string, status: InterviewNote["status"]) {
    setQuestions(next);
    setTime(nextTime);
    if (blocked) { setUnsaved(true); return; }
    saving.current = true;
    try {
      const occurredAt = parseOpportunityDateTimeInput(nextTime, note?.occurredAt ?? defaultTime);
      if (!occurredAt) throw new Error(t("请填写实际面试时间，以便保存。", "Enter the interview time to save."));
      const result = store.save({ occurredAt, questions: next }, note?.revision ?? 0, status);
      setNote(result);
      setError("");
      setUnsaved(false);
      if (status === "committed") loadSaved(result);
    } catch (failure) {
      setUnsaved(true);
      if (failure instanceof InterviewNoteConflictError) setBlocked(true);
      setError(failure instanceof Error ? failure.message : t("本次输入尚未保存，请重试。", "Your latest changes are unsaved. Try again."));
    } finally {
      saving.current = false;
    }
  }
  function change(id: string, patch: Partial<InterviewQuestion>) {
    persist(questions.map(row => row.id === id ? { ...row, ...patch } : row), time, "draft");
  }
  function savePractice(commit: () => InterviewNote) {
    if (blocked) return;
    saving.current = true;
    try {
      loadSaved(commit());
    } catch (failure) {
      if (failure instanceof InterviewNoteConflictError) setBlocked(true);
      setError(failure instanceof Error ? failure.message : t("练习记录未保存，请重试。", "Could not save practice. Try again."));
    } finally { saving.current = false; }
  }
  async function reload() {
    if (hasUnwritten && !await confirm(t("读取最新版本将放弃本页未保存的输入。", "Loading the latest version will discard unsaved text here."),
      { confirmLabel: t("读取最新版本", "Load latest") })) return;
    const latest = readNote(store);
    if (latest.error) { setError(latest.error); return; }
    loadSaved(latest.note);
  }
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ time, timeZone: localOpportunityZone, questions, practice }, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "betterme-interview-draft.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function discard() {
    if (!note || !await confirm(t("放弃本轮未提交的修改？已保存的正式笔记可以恢复。", "Discard this draft and restore any previously saved notes?"),
      { confirmLabel: t("放弃草稿", "Discard draft") })) return;
    try {
      saving.current = true;
      const restored = store.discardDraft(note.revision);
      loadSaved(restored);
      setExpanded(!!restored);
    } catch (failure) {
      setBlocked(true);
      setError(failure instanceof Error ? failure.message : t("请先读取最新版本。", "Load the latest version first."));
    } finally { saving.current = false; }
  }
  async function remove() {
    if (!note || blocked || hasUnwritten) return;
    const message = t(
      `永久删除当前简历文档中「${round.round}」的笔记、草稿、历史版本及全部练习和复测记录？此操作无法撤销。其他文档和轮次的笔记将保留。`,
      `Permanently delete notes, drafts, saved versions, practice and retests for “${round.round}” in this document? This cannot be undone. Other documents and rounds are kept.`,
    );
    if (!await confirm(message, { title: t("删除本轮笔记", "Delete notes for this round"), confirmLabel: t("永久删除笔记", "Delete permanently"), danger: true })) return;
    try {
      saving.current = true;
      store.delete(note.revision);
      loadSaved();
      setExpanded(false);
    } catch (failure) {
      if (failure instanceof InterviewNoteConflictError) setBlocked(true);
      setError(failure instanceof Error ? failure.message : t("笔记删除失败，请核对本机记录。", "Could not delete the notes. Check local records."));
    } finally { saving.current = false; }
  }

  return <section ref={container} data-interview-note-id={round.id} data-interview-note-unsaved={hasUnwritten} className="interview-notes" tabIndex={-1}>
    <header>
      <div>
        <strong>{round.round}</strong>
        <small>{materialLabel}{note && ` · ${note.questions.length} ${t("题", "questions")}`}</small>
      </div>
      <button type="button" className="studio-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? t("收起笔记", "Collapse notes") : !note ? t("记下面试", "Take notes")
          : note.status === "draft" ? t("继续记录", "Resume notes") : t("查看笔记", "View notes")}
      </button>
    </header>
    {error && <div role="alert" className="interview-note-error">
      <span>{error}</span>
      {(blocked || hasUnwritten) && <button type="button" className="studio-button" onClick={download}>{t("下载本页草稿", "Download draft")}</button>}
      {blocked && <button type="button" className="studio-button" onClick={() => void reload()}>{t("读取最新版本", "Load latest")}</button>}
    </div>}
    {expanded && <>
      <div className="interview-note-meta">
        {editing ? <label>{t("实际面试时间", "Interviewed at")}<input type="datetime-local" value={time} onChange={event => persist(questions, event.target.value, "draft")} /></label>
          : <time dateTime={note?.occurredAt}>{time.replace("T", " ")}</time>}
        <small>{localOpportunityZone}</small>
        <span role="status">{practice ? t("练习未保存", "Practice unsaved") : unsaved ? t("未保存", "Unsaved") : note?.status === "draft" ? t("草稿已保存在本机", "Draft saved locally") : note ? t("已保存", "Saved") : ""}</span>
        {!editing && <button className="studio-button" type="button" disabled={!!practice || blocked}
          title={practice ? t("请先保存或取消练习", "Save or cancel the exercise first") : undefined}
          onClick={() => setEditing(true)}>{t("编辑笔记", "Edit notes")}</button>}
      </div>
      {questions.map((item, index) => {
        const stale = staleClaims.has(item.id);
        const original = item.claimId ? claimIndex.get(item.claimId) : undefined;
        return <article key={item.id} tabIndex={-1} data-interview-question-id={item.id}>
          {editing ? <>
            <label>{t("面试问题", "Interview question")}<textarea rows={2} maxLength={12000} value={item.question} onChange={event => change(item.id, { question: event.target.value })} /></label>
            <label>{t("我的回答", "My answer")}<textarea rows={3} maxLength={12000} value={item.answer} onChange={event => change(item.id, { answer: event.target.value })} /></label>
            <label>{t("待改进", "What to improve")}<textarea rows={2} maxLength={12000} value={item.improve} onChange={event => change(item.id, { improve: event.target.value })} /></label>
            {(claims.length > 0 || item.claimId) && <label>{t("关联简历原句", "Link a resume claim")}
              <select value={stale ? "stale" : item.claimId ?? ""} onChange={event => {
                const claimId = event.target.value;
                const text = claimIndex.get(claimId);
                change(item.id, { claimId: text ? claimId : undefined, claimHash: text ? inventoryDigest(text) : undefined });
              }}>
                <option value="">{t("暂不关联", "Leave unlinked")}</option>
                {stale && <option value="stale" disabled>{t("原句已变化，请重新选择", "Claim changed. Choose again.")}</option>}
                {claims.map(claim => <option key={claim.id} value={claim.id}>{claim.text}</option>)}
              </select>
            </label>}
            {original && !stale && <label>{t("核对重点", "Review focus")}
              <select value={item.topic ?? "clarity"} onChange={event => change(item.id, { topic: event.target.value as InterviewQuestion["topic"] })}>
                <option value="clarity">{t("表达与证据", "Clarity and evidence")}</option>
                <option value="contribution">{t("本人职责", "My contribution")}</option>
                <option value="metrics">{t("指标与测试条件", "Metrics and test conditions")}</option>
                <option value="architecture">{t("架构取舍与异常处理", "Design trade-offs and failures")}</option>
              </select>
            </label>}
            {questions.length > 1 && !item.plan && <button type="button" className="studio-button" onClick={async () => {
              if ((item.question || item.answer || item.improve) && !await confirm(t("从本轮笔记移除这个问题和回答？", "Remove this question and answer?"), { confirmLabel: t("移除本题", "Remove question") })) return;
              persist(questions.filter(row => row.id !== item.id), time, "draft");
            }}>{t("移除本题", "Remove question")}</button>}
          </> : <>
            <h4>{index + 1}. {item.question}</h4>
            {item.answer && <p><strong>{t("我的回答", "My answer")}</strong>{item.answer}</p>}
            {item.improve && <p><strong>{t("待改进", "What to improve")}</strong>{item.improve}</p>}
          </>}
          {stale ? <p role="alert">{t("关联的原句已变化，请在笔记中重新核对或取消关联。", "The linked claim changed. Review it or remove the link.")}</p>
            : original && <blockquote>{original}</blockquote>}
          {!editing && note?.status === "committed" && !blocked && !practice && !stale && item.answer.trim() &&
            <InterviewAnswerPanel key={JSON.stringify([sourceFingerprint, note.revision])}
              note={note} question={item} claim={original} sourceFingerprint={sourceFingerprint} runtime={runtime}
              onSelect={setRuntime}
              onSave={review => savePractice(() => store.saveAnswerReview(item.id, review, note.revision, sourceFingerprint))} />}
          {!editing && note?.status === "committed" && <InterviewPractice note={note} question={item} store={store}
            suggestion={stale ? undefined : currentAnswerReview(note, item, sourceFingerprint)}
            disabled={blocked || (!!practice && practice.questionId !== item.id)}
            editor={practice?.questionId === item.id ? practice.editor : undefined}
            setEditor={editor => setPractice(editor ? { questionId: item.id, editor } : undefined)}
            onSave={savePractice} onError={setError} />}
        </article>;
      })}
      {editing ? <footer>
        <button type="button" className="studio-button" disabled={questions.length >= 100} onClick={() => persist([...questions, blankQuestion()], time, "draft")}>{t("添加问题", "Add question")}</button>
        {note?.status === "draft" && !blocked && <button type="button" className="studio-button" onClick={() => void discard()}>{t("放弃草稿", "Discard draft")}</button>}
        <button type="button" className="studio-button primary" disabled={blocked || staleClaims.size > 0 || questions.some(item => !item.question.trim())}
          onClick={() => persist(questions, time, "committed")}>{t("保存面试笔记", "Save interview notes")}</button>
      </footer> : note?.status === "committed" && !blocked && !staleClaims.size && renderAnalysis(note)}
      {note && <details className="interview-note-manage">
        <summary>{t("管理笔记", "Manage notes")}</summary>
        <button type="button" className="studio-button" disabled={blocked || hasUnwritten} onClick={() => void remove()}>
          {t("删除本轮笔记", "Delete notes for this round")}
        </button>
      </details>}
    </>}
  </section>;
}
