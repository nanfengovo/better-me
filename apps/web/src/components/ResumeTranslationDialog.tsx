import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, AlertTriangle, ArrowRight, Check, Cpu, Languages, ShieldCheck, Square, X } from "lucide-react";
import type { FactBase, LlmConfig, ResumeView } from "@better-me/core";
import type { FreeChatTask } from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { useAgentTaskRuntime } from "../lib/agent-task-runtime";
import { captureIdentityLease } from "../lib/identity";
import { defaultFreeChatTaskClient } from "../services/free-chat-task-client";
import { assertTaskScope } from "../services/agent-task-scope";
import { needsResumeTranslation, parseTranslationReply, resumeTranslationFields, translationPrompt, validTranslation, type TranslationCandidate, type TranslationField } from "../lib/resume-translation";
import "./resume-translation-dialog.css";

type Attempt = { fields: TranslationField[]; message: { id: string; role: "user"; content: string }; model: string; editRevision: number };

function TranslationStage({ active }: { active: boolean }) {
  return <div className="rt-stage" data-state={active ? "active" : "paused"} aria-hidden="true">
    <div className="rt-stage-card" lang="zh"><b>中</b><i /><i /><i /></div>
    <div className="rt-stage-bridge">
      <span className="rt-stage-halo" />
      <span className="rt-stage-emblem"><Languages size={24} /></span>
      <span className="rt-stage-stream"><i /><i /><i /></span>
    </div>
    <div className="rt-stage-card rt-stage-target" lang="en"><b>EN</b><i /><i /><i /></div>
  </div>;
}

export function ResumeTranslationDialog({ base, view, workspaceKey, rootScopeKey, config, readEditRevision, onClose, onApply, client = defaultFreeChatTaskClient }: {
  base: FactBase; view: ResumeView; workspaceKey: string; rootScopeKey: string; config: LlmConfig; onClose: () => void;
  readEditRevision: () => number;
  onApply: (fields: TranslationField[], candidates: TranslationCandidate[]) => void;
  client?: typeof defaultFreeChatTaskClient;
}) {
  const { t } = useUiPreferences();
  const runtime = useAgentTaskRuntime(config);
  const available = useMemo(() => resumeTranslationFields(base, view), [base, view]);
  const missing = available.filter(needsResumeTranslation);
  const existing = available.length - missing.length;
  const coverage = available.length ? existing / available.length : 1;
  const [attempt, setAttempt] = useState<Attempt>();
  const [task, setTask] = useState<FreeChatTask>();
  const [candidates, setCandidates] = useState<TranslationCandidate[]>();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const observer = useRef<AbortController | undefined>(undefined);
  const lease = useRef(captureIdentityLease());
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => { observer.current?.abort(); node?.close(); };
  }, []);
  const active = busy || task?.status === "running";
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const showTimer = Boolean(attempt && active && !candidates);
  useEffect(() => {
    if (!showTimer) return;
    const started = performance.now();
    let previous = 0;
    const interval = setInterval(() => {
      const seconds = Math.floor((performance.now() - started) / 1000);
      const delta = seconds - previous;
      previous = seconds;
      setElapsedSeconds(elapsed => elapsed + delta);
    }, 1000);
    return () => clearInterval(interval);
  }, [showTimer]);

  const clear = () => { setAttempt(undefined); setCandidates(undefined); setTask(undefined); setError(""); setChosen(new Set()); };
  const readResult = (current: Attempt, content: string) => {
    const result = parseTranslationReply(content, current.fields);
    setCandidates(result);
    setChosen(new Set(result.filter((candidate, index) => validTranslation(current.fields[index]!.zh, candidate.en)).map(candidate => candidate.id)));
  };
  const receiveTask = (current: Attempt, next: FreeChatTask) => {
    lease.current.assert();
    assertTaskScope(next, rootScopeKey);
    const message = next.conversation.messages[0];
    if (next.workspaceKey !== workspaceKey || message?.id !== current.message.id || message?.content !== current.message.content) throw new Error("任务与本次简历原文不一致，未采用。");
    setTask(next);
  };
  async function run(reconcile = false) {
    if (observer.current || active && !reconcile) return;
    const controller = new AbortController();
    observer.current = controller; setBusy(true); setError("");
    try {
      lease.current.assert();
      if (reconcile) {
        if (!attempt) return;
        const found = await client.find(workspaceKey, attempt.message.id, controller.signal);
        if (!found) throw new Error("尚未找到原任务；未重新发送。请稍后核对。");
        const next = await client.observe(found, controller.signal, value => receiveTask(attempt, value));
        if (next.status === "awaiting_answer" && next.reply) readResult(attempt, next.reply.content);
        else throw new Error(`任务状态：${next.status}，没有完整候选。原任务记录已保留。`);
      } else {
        runtime.assertSelected();
        if (!missing.length) return;
        const current: Attempt = { fields: missing, editRevision: readEditRevision(), model: runtime.label, message: { id: crypto.randomUUID(), role: "user", content: translationPrompt(missing) } };
        setElapsedSeconds(0);
        setAttempt(current); setTask(undefined); setCandidates(undefined);
        const reply = await client.send({ messages: [current.message], workspaceKey, rootScopeKey, runtime: runtime.runtime, preferredRuntimeId: runtime.preferredRuntimeId, signal: controller.signal, onTask: next => receiveTask(current, next) });
        controller.signal.throwIfAborted(); lease.current.assert(); readResult(current, reply.content);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : t("任务未完成，请核对原任务。", "The task is incomplete; check the original task."));
    } finally {
      if (observer.current === controller) { observer.current = undefined; setBusy(false); }
    }
  }
  async function stop() {
    if (!task || !attempt) return;
    try {
      const stopped = await client.pause(task.id);
      receiveTask(attempt, stopped);
      observer.current?.abort(); observer.current = undefined; setBusy(false);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "停止结果尚未确认。"); }
  }
  const reviewed = (candidates ?? []).filter(candidate => chosen.has(candidate.id));
  const validIds = new Set(candidates?.filter((candidate, index) =>
    validTranslation(attempt!.fields[index]!.zh, candidate.en)).map(candidate => candidate.id));
  const allValid = reviewed.every(candidate => validIds.has(candidate.id));
  const invalidCount = (candidates?.length ?? 0) - validIds.size;
  const phase = candidates ? "review" : attempt ? "running" : "setup";
  const currentStep = ["setup", "running", "review"].indexOf(phase);
  const elapsed = [Math.floor(elapsedSeconds / 60), elapsedSeconds % 60].map(value => String(value).padStart(2, "0")).join(":");
  const runningStep = elapsedSeconds < 2 ? 0 : elapsedSeconds < 12 ? 1 : 2;
  const canRestart = task && !["running", "ready"].includes(task.status);
  const apply = () => {
    try {
      lease.current.assert();
      if (attempt!.editRevision !== readEditRevision()) {
        clear();
        setError(t("生成候选后简历已有编辑或恢复，请按当前版本重新生成。", "The resume was edited or restored after these drafts were generated. Generate new drafts from the current version."));
        return;
      }
      onApply(attempt!.fields, reviewed);
      onClose();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "未写入英文候选。"); }
  };
  return <dialog className="resume-translation-dialog" ref={dialog} aria-labelledby="resume-translation-title" onCancel={event => { event.preventDefault(); if (!active) onClose(); }}>
    <header className="rt-header">
      <span className="rt-icon"><Languages size={22} /></span>
      <div><h2 id="resume-translation-title">{t("生成英文简历", "Generate English resume")}</h2><p>{t("同一份简历，两种语言", "One resume, two languages")}</p></div>
      <ol className="rt-steps" aria-label={t("翻译步骤", "Translation steps")}>
        {[t("准备", "Setup"), t("生成", "Generate"), t("核对", "Review")].map((label, index) =>
          <li key={label} aria-current={index === currentStep ? "step" : undefined} data-complete={index < currentStep}>
            {index < currentStep ? <Check size={12} aria-hidden="true" /> : <span className="rt-dot" aria-hidden="true" />}
            {label}
          </li>)}
      </ol>
      <button type="button" className="rt-close" aria-label={t("关闭", "Close")} disabled={active} onClick={onClose}><X size={18} /></button>
    </header>
    <div className="rt-body">
      <div className="rt-phase" key={phase}>
        {!attempt && <>
          <div className="rt-setup-hero">
            <div className="rt-flow">
              <div className="rt-flow-card">
                <span lang="zh">中文</span><strong>{t("已完成原稿", "Source resume")}</strong>
              </div>
              <span className="rt-flow-arrow" aria-hidden="true"><ArrowRight size={16} /></span>
              <div className="rt-flow-card rt-flow-target">
                <span lang="en">English</span><strong>{t("英文候选", "English drafts")}</strong>
              </div>
            </div>
            <div className="rt-counts">
              <div data-pending={missing.length > 0}>
                <strong>{missing.length}</strong><span>{t("待翻译字段", "To translate")}</span>
              </div>
              <div className="rt-count-existing">
                <strong>{existing}</strong><span>{t("保留现有英文", "Already in English")}</span>
              </div>
            </div>
            <div className="rt-coverage">
              <div className="rt-coverage-bar" aria-hidden="true">
                <span style={{ transform: `scaleX(${coverage})` }} />
              </div>
              <span>{missing.length
                ? t(`已有英文 ${existing} / ${available.length}`, `English coverage ${existing} / ${available.length}`)
                : t("全部已完成", "All complete")}</span>
            </div>
          </div>
          <div className="rt-guarantees">
            <p>{t("Agent 将为当前简历显示的姓名、职位、项目和经历等双语字段生成适合海外求职的英文表达。", "The Agent drafts professional English for international applications, covering visible bilingual fields such as names, job titles, projects, and experience.")}</p>
            <ul role="list">
              <li><Check size={14} aria-hidden="true" />{t("保留现有英文", "Keeps existing English")}</li>
              <li><Check size={14} aria-hidden="true" />{t("日期与数字原样保留", "Preserves dates & numbers")}</li>
              <li><ShieldCheck size={14} aria-hidden="true" />{t("不发联系方式与隐藏经历", "Excludes contacts & hidden items")}</li>
            </ul>
          </div>
          <div className="rt-model-card">
            <div className="rt-model">
              <span className="rt-model-icon" aria-hidden="true"><Cpu size={15} /></span>
              <span>{t("本次使用", "Model")}</span>
              <strong>{runtime.label}</strong>
            </div>
            <p className="rt-auth-note">
              <ShieldCheck size={15} aria-hidden="true" />
              <span>{missing.length
                ? t("点击生成即允许将这批中文字段交给上述模型处理。不发送隐藏经历、联系方式或未授权资料。", "Generate authorizes the selected model to process these Chinese fields only. Hidden experiences, contact details and unrelated files are not sent.")
                : t("当前显示范围内的双语字段已有英文，可直接切换 English 预览。", "All visible bilingual fields already have English. Switch to English to preview.")}</span>
            </p>
          </div>
          {runtime.error && missing.length > 0 && <p role="alert" className="rt-error"><AlertCircle size={16} aria-hidden="true" />{runtime.error}</p>}
        </>}
        {attempt && !candidates && <div className="rt-running">
          <TranslationStage active={active} />
          <h3 role="status">{active ? t("正在生成英文候选", "Generating English drafts") : t("尚未获得完整候选", "Drafts not ready")}</h3>
          <div className="rt-metadata">
            <span className="rt-pill">{attempt.model}</span>
            <span className="rt-pill">{t(`${attempt.fields.length} 个字段`, `${attempt.fields.length} fields`)}</span>
            {active && <span className="rt-pill" role="timer">{t(`已耗时 ${elapsed}`, `Elapsed ${elapsed}`)}</span>}
          </div>
          {active && <div className="rt-progress">
            <p>{t("预计流程阶段", "Estimated workflow stage")}</p>
            <ol aria-label={t("预计流程阶段", "Estimated workflow stage")}>
              {[t("整理中文字段", "Preparing fields"), t("撰写专业英文", "Drafting English"), t("核对数字与格式", "Verifying details")].map((label, index) =>
                <li key={label} aria-current={index === runningStep ? "step" : undefined}>
                  <span className="rt-dot" aria-hidden="true" />{label}
                </li>)}
            </ol>
          </div>}
          <p className="rt-pill rt-reassurance"><ShieldCheck size={14} aria-hidden="true" />{t("生成过程中不会修改中文原稿或现有英文。", "Your source and existing English remain unchanged.")}</p>
        </div>}
        {attempt && candidates && <>
          <div className="rt-review-heading">
            <h3>{t("核对英文候选", "Review English drafts")}</h3>
            <span className="rt-pill">{reviewed.length} / {candidates.length}</span>
            <div className="rt-select-all">
              <button type="button" onClick={() => setChosen(new Set(validIds))}>{t("选中所有可采用项", "Select valid drafts")}</button>
              <button type="button" onClick={() => setChosen(new Set())}>{t("取消全选", "Deselect all")}</button>
            </div>
            <p>{t("请核对姓名、公司名称和技术术语。数字不一致或仍含中文的候选须修正后才能采用。", "Confirm names, organizations and technical terms. Fix numeric differences or remaining Chinese before applying.")}</p>
          </div>
          <div className="rt-review-list">{attempt.fields.map((field, index) => {
            const candidate = candidates[index]!, valid = validIds.has(field.id);
            const compact = !field.zh.includes("\n") && field.zh.length <= 32 && !candidate.en.includes("\n") && candidate.en.length <= 52;
            return <article className="rt-row" key={field.id} data-compact={compact ? "true" : undefined}>
              <div className="rt-row-label"><label><input type="checkbox" checked={chosen.has(field.id)} disabled={!valid} onChange={event => setChosen(previous => { const next = new Set(previous); if (event.target.checked) next.add(field.id); else next.delete(field.id); return next; })} />{t(field.label, field.labelEn)}</label>{valid
                ? <span className="rt-pill rt-valid"><Check size={13} aria-hidden="true" />{t("可采用", "Ready")}</span>
                : <span className="rt-pill rt-warning"><AlertTriangle size={13} aria-hidden="true" />{t("需核对", "Needs review")}</span>}</div>
              <div className="rt-pair">
                <div className="rt-pair-cell">
                  <span className="rt-pair-caption"><span aria-hidden="true">ZH</span>{t("中文原文", "Chinese source")}</span>
                  <p className="rt-pair-source" lang="zh">{field.zh}</p>
                </div>
                <div className="rt-pair-cell">
                  <span className="rt-pair-caption"><span aria-hidden="true">EN</span>{t("English 译文", "English translation")}</span>
                  <textarea aria-invalid={!valid} aria-label={`${t(field.label, field.labelEn)} ${index + 1} English`} lang="en"
                    rows={compact ? 1 : Math.min(6, Math.max(2, candidate.en.split("\n").length, Math.ceil(candidate.en.length / 55)))}
                    value={candidate.en} onChange={event => {
                      const en = event.target.value;
                      setCandidates(previous => previous?.map(item => item.id === field.id ? { ...item, en } : item));
                      if (!validTranslation(field.zh, en)) setChosen(previous => { const next = new Set(previous); next.delete(field.id); return next; });
                    }} />
                </div>
              </div>
            </article>;
          })}</div>
        </>}
      </div>
      {error && <p className="rt-error" role="alert"><AlertCircle size={16} aria-hidden="true" />{error}</p>}
    </div>
    <footer className="rt-footer">
      <button type="button" className="rt-secondary" disabled={active} onClick={onClose}>{t("关闭", "Close")}</button>
      <div className="rt-footer-status" role={phase === "review" ? "status" : undefined}>
        {phase === "setup" && <span className="rt-pill">{missing.length
          ? t(`共 ${missing.length} 项待生成`, `${missing.length} fields ready`)
          : t("已有完整英文", "English complete")}</span>}
        {phase === "running" && <span className="rt-footer-running" data-active={active}>
          <span className="rt-dot" aria-hidden="true" />
          {active ? t(`正在生成 · ${elapsed}`, `Generating · ${elapsed}`) : t("等待核对原任务", "Check original task")}
        </span>}
        {candidates && <>
          <span>{t(`已选 ${reviewed.length} / ${candidates.length} 项`, `${reviewed.length} / ${candidates.length} selected`)}</span>
          {invalidCount > 0 && <span className="rt-pill rt-warning"><AlertTriangle size={13} aria-hidden="true" />{t(`${invalidCount} 项需修正`, `${invalidCount} to fix`)}</span>}
        </>}
      </div>
      <div className="rt-footer-actions">
        {active && task && <button type="button" className="rt-secondary rt-danger-soft" onClick={() => void stop()}><Square size={13} aria-hidden="true" />{t("停止任务", "Stop task")}</button>}
        {!attempt && <button type="button" className="rt-primary" disabled={active || !missing.length || !!runtime.error} onClick={() => void run()}><Languages size={16} />{t("生成英文候选", "Generate English drafts")}</button>}
        {attempt && !candidates && !active && <><button type="button" className="rt-secondary" onClick={() => void run(true)}>{t("核对原任务", "Check task")}</button>{canRestart && <button type="button" className="rt-primary" onClick={clear}>{t("重新生成", "Start over")}</button>}</>}
        {candidates && <button type="button" className="rt-primary" disabled={!reviewed.length || !allValid} onClick={apply}><Check size={16} />{t(`采用 ${reviewed.length} 项并预览`, `Apply ${reviewed.length} & preview`)}</button>}
      </div>
    </footer>
  </dialog>;
}
