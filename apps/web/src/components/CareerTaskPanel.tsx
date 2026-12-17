import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { RefreshCw, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { captureIdentityLease, capturePrivateStorage, identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { useUiPreferences } from "../lib/ui-preferences";
import { careerJobKey, careerTaskSlot } from "../lib/career-task-session";
import { peekOpportunityLibrary } from "../lib/opportunities";
import { defaultCareerTaskClient } from "../services/career-task-client";
import { CapturedNotes } from "./DraftMemoryFeedback";
import { CorrectionMemoryPanel } from "./CorrectionMemoryPanel";
import { JD_LIMIT, jdIssue } from "./career-task/sources";
import { readJson } from "./career-task/taskStorage";
import { phaseText, observedTime } from "./career-task/messages";
import type { CareerTaskPanelProps, EditionReceiver, TaskSessionProps } from "./career-task/types";
import { useTaskSession } from "./career-task/useTaskSession";
import { useTaskSetup } from "./career-task/useTaskSetup";
import { useTaskAuthorization } from "./career-task/useTaskAuthorization";
import { taskExecution } from "./career-task/taskExecution";
import { useTaskBranches } from "./career-task/useTaskBranches";
import { taskReview } from "./career-task/taskReview";
import { JobPicker } from "./career-task/JobPicker";
import { TaskAgreement } from "./career-task/TaskAgreement";
import { ResumeFieldPicker, TaskFocus, TaskMaterials } from "./career-task/TaskSources";
import { ContinueTask, LaunchTask, ModelActions, SetupBudget } from "./career-task/TaskRuntime";
import { TaskRun } from "./career-task/TaskRun";
import { TaskReviewSection } from "./career-task/TaskReviewSection";
import { TaskTools, InstalledTools } from "./career-task/TaskTools";
import { TaskFacts } from "./career-task/TaskFacts";
import { TaskHistory } from "./career-task/TaskHistory";
import { TaskEvidence } from "./career-task/TaskEvidence";
import "./career-task-panel.css";

export type { CareerTaskPanelProps } from "./career-task/types";

export default function CareerTaskPanel(props: CareerTaskPanelProps) {
  const identityKey = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  return <JobSession key={JSON.stringify([identityKey, props.workspaceKey, careerJobKey(props.job)])} {...props} />;
}
export { CareerTaskPanel };

function JobSession(props: CareerTaskPanelProps) {
  const { t } = useUiPreferences();
  const editionReceiver = useRef<EditionReceiver | undefined>(undefined);
  const pickerFocusPending = useRef(false);
  const [scope] = useState(() => ({ lease: captureIdentityLease(), storage: capturePrivateStorage() }));
  const pickerKey = careerTaskSlot({ workspaceKey: props.workspaceKey, sourceResumeId: props.sourceResumeId }) + ":picker";
  const [localJob, updateLocalJob] = useState<CareerTaskPanelProps["job"]>(() => {
    if (props.job || !scope.lease.ownerId || scope.lease.signal.aborted) return;
    const stored = readJson(scope.storage, pickerKey);
    const savedPointer = z.object({ id: z.string(), version: z.string() }).strict().safeParse(stored);
    if (typeof stored === "string" || savedPointer.success) {
      try {
        const id = savedPointer.success ? savedPointer.data.id : stored;
        const version = savedPointer.success ? savedPointer.data.version : undefined;
        const saved = peekOpportunityLibrary().library.jobs.find((item) => item.id === id);
        const snapshot = version ? saved?.jdSnapshots?.find((item) => item.id === version) : saved;
        if (saved && snapshot && !jdIssue(snapshot.description, t)) {
          return { id: saved.id, title: snapshot.title, company: snapshot.company, description: snapshot.description, version };
        }
      } catch {
        return;
      }
    }
    const pasted = z
      .object({
        id: z.string().startsWith("manual-"),
        title: z.string().max(200),
        company: z.string().max(160),
        description: z.string().max(JD_LIMIT),
      })
      .strict()
      .safeParse(stored);
    if (pasted.success) return pasted.data;
  });
  function setLocalJob(next: CareerTaskPanelProps["job"]) {
    pickerFocusPending.current = true;
    updateLocalJob(next);
    if (!scope.lease.ownerId || scope.lease.signal.aborted) return;
    try {
      if (!next) scope.storage.removeItem(pickerKey);
      else scope.storage.setItem(pickerKey, JSON.stringify(next.id?.startsWith("manual-") ? next : { id: next.id, version: next.version }));
    } catch {
      /* The picker remains usable when the browser blocks storage. */
    }
  }
  const suppliedIssue = props.job && jdIssue(props.job.description, t);
  const suppliedJob = suppliedIssue ? undefined : props.job;
  const job = suppliedJob ?? localJob;
  const mismatch = Boolean(props.sourceOpportunityId && job && props.sourceOpportunityId !== job.id);
  const { onTaskChange } = props;
  useEffect(() => {
    if (mismatch) onTaskChange?.(undefined);
  }, [mismatch, onTaskChange]);
  if (mismatch && job) {
    return (
      <section className="career-task-panel" aria-label={t("职业任务", "Career task")}>
        <div className="ct-scroll">
          <h2>{job.title}</h2>
          <p role="status">
            {t(
              "当前简历属于另一个岗位。请切换到该岗位的简历或通用底稿。",
              "The current resume belongs to a different job. Switch to this job’s resume or a general resume.",
            )}
          </p>
          {props.onSelectJobBase && (
            <button
              className="ct-primary"
              type="button"
              onClick={() => props.onSelectJobBase?.(localJob?.id?.startsWith("manual-") ? "" : (job.id ?? ""))}
            >
              {t("切换到适用底稿", "Switch to a matching resume")}
            </button>
          )}
          {!suppliedJob && (
            <button type="button" onClick={() => setLocalJob(undefined)}>
              {t("更换岗位", "Change job")}
            </button>
          )}
        </div>
      </section>
    );
  }
  const slot = careerTaskSlot({ ...props, job: job ?? props.job }, props.resumeFields?.locale);
  return (
    <TaskSession
      key={slot}
      {...props}
      job={suppliedJob}
      invalidJob={suppliedIssue && !job ? props.job : undefined}
      editionReceiver={editionReceiver}
      pickerFocusPending={pickerFocusPending}
      client={props.client ?? defaultCareerTaskClient}
      slot={slot}
      localJob={localJob}
      setLocalJob={setLocalJob}
    />
  );
}

function TaskSession(props: TaskSessionProps) {
  const { t, locale } = useUiPreferences();
  const phase = phaseText(t);
  const session = useTaskSession(props);
  const setup = useTaskSetup(props, session);
  const access = useTaskAuthorization(props, session, setup);
  const execute = taskExecution(props, session, setup, access, t);
  const branches = useTaskBranches(props, session, access);
  const review = taskReview(props, session, access, t);
  const { task, list, busy, loading, working, notice, error, choose, refresh, sourceMatches, uncertain, client } = session;
  const { draftError } = session.drafts;
  const scroll = useRef<HTMLDivElement>(null);
  function focusStep(step: "job" | "materials") {
    const target = scroll.current?.querySelector<HTMLElement>(
      step === "job" ? "[data-ct-job-entry]" : ".ct-fields-heading",
    );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest" });
  }
  useEffect(() => {
    if (task || !props.pickerFocusPending.current) return;
    props.pickerFocusPending.current = false;
    focusStep(setup.hasJob ? "materials" : "job");
  }, [props.pickerFocusPending, setup.hasJob, task]);
  const modelActions = <ModelActions activeJob={session.activeJob} onOpenAiConfig={props.onOpenAiConfig} onEditJobResume={props.onEditJobResume} />;

  return (
    <section className="career-task-panel" aria-label={t("职业任务", "Career task")} aria-busy={busy}>
      <div ref={scroll} className="ct-scroll">
        <header className="ct-header">
          <div className="ct-header-title">
            <span className="ct-kicker">
              <ShieldCheck size={13} aria-hidden="true" />
              {t("职业任务", "Career task")}
            </span>
            <h2>{task ? task.job.title : t("准备岗位简历", "Prepare a tailored resume")}</h2>
          </div>
          <button
            type="button"
            className="ct-refresh-btn"
            disabled={busy}
            onClick={() => void refresh()}
            title={t("刷新任务与回执状态", "Refresh task and receipt status")}
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>{t("刷新状态", "Refresh status")}</span>
          </button>
        </header>
        {error && (
          <p role="alert" className="ct-alert">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="ct-notice">
            {notice}
          </p>
        )}
        {draftError && (
          <p role="alert" className="ct-alert">
            {t(
              "未发送的内容暂时无法保存在本机，请先复制文字再切换。",
              "This unsent draft could not be saved locally. Copy your text before switching.",
            )}
          </p>
        )}
        {working && (
          <p role="status" className="ct-notice">
            {t(`正在${working}，等待确认…`, `Currently ${working}; waiting for confirmation…`)}
          </p>
        )}
        {loading && (
          <p role="status" className="ct-notice">
            {t("正在读取本账号的任务记录…", "Reading this account’s task records…")}
          </p>
        )}
        <TaskFocus setup={setup} session={session} />
        {!task && (
          <>
            <section className="ct-card ct-job-stage">
              <div className="ct-card-head">
                <span className="ct-step-badge" aria-hidden="true">1</span>
                <h3>{t("目标岗位", "Target job")}</h3>
              </div>
              <JobPicker picker={setup.picker} job={props.job} localJob={props.localJob} />
            </section>
            {setup.hasJob && (
              <>
                <ResumeFieldPicker setup={setup} sourceResumeName={props.sourceResumeName} resumeFields={props.resumeFields} onSelectionChange={() => session.setConsent("")} />
                <TaskMaterials setup={setup} model={access.model} busy={busy} setConsent={session.setConsent} />
                <TaskAgreement panel={props} session={session} setup={setup} />
                <SetupBudget session={session} setup={setup} access={access} modelActions={modelActions} />
              </>
            )}
          </>
        )}
        {task && (
          <>
            <TaskRun
              session={session}
              setup={setup}
              branches={branches}
              initialTaskId={props.initialTaskId}
              initialRestoreSequence={props.initialRestoreSequence}
              onProtectSourceVersion={props.onProtectSourceVersion}
            />
            <ContinueTask session={session} setup={setup} access={access} execute={execute} modelActions={modelActions} />
            <TaskReviewSection
              session={session}
              review={review}
              fields={setup.fields}
              prepareInvestigation={setup.prepareInvestigation}
              onEditionAction={props.onEditionAction}
              onReconcile={props.onReconcile}
              sourceProjection={props.sourceProjection}
              resumeFields={props.resumeFields}
            />
            <TaskTools session={session} setup={setup} />
            {task.workflow && sourceMatches && (task.status === "awaiting_review" || task.status === "completed") && (
              <>
                {task.autoMemory !== false && client.listCorrections && client.changeCorrection && task.status === "awaiting_review" && (
                  <CapturedNotes key={task.id + ":" + task.revision} task={task} client={client} />
                )}
                <CorrectionMemoryPanel
                  key={`correction-review:${task.id}`}
                  task={task}
                  client={client}
                  disabled={busy || Boolean(uncertain)}
                  scope={{ workspaceKey: task.workspaceKey, resumeId: task.resume.id, sourceFingerprint: task.resume.sourceFingerprint }}
                />
              </>
            )}
            <TaskFacts session={session} onCommitFact={props.onCommitFact} onReconcile={props.onReconcile} />
            <TaskHistory
              session={session}
              branches={branches}
              review={review}
              onShareSource={props.onShareSource}
              onReadSourceVersion={props.onReadSourceVersion}
              onProtectSourceVersion={props.onProtectSourceVersion}
            />
            <TaskEvidence task={task} evidenceById={session.evidenceById} />
          </>
        )}
        {list.length > 0 && (
          <details className="ct-card ct-section">
            <summary>{t(`本工作区任务记录（${list.length}）`, `Workspace task records (${list.length})`)}</summary>
            <ul className="ct-history">
              {list.map((item) => (
                <li key={item.id}>
                  <button type="button" disabled={busy || item.id === task?.id} onClick={() => choose(item)}>
                    {item.job.title} · {phase[item.status]} · <time dateTime={item.updatedAt}>{observedTime(item.updatedAt, locale, t)}</time>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        <InstalledTools session={session} setup={setup} />
      </div>
      {!task && <LaunchTask session={session} setup={setup} access={access} execute={execute} focusStep={focusStep} />}
    </section>
  );
}
