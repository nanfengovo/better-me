import { useState } from "react";
import { Briefcase, FileText } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import { careerJobKey, careerTaskSlot, type CareerJobRequest } from "../../lib/career-task-session";
import { freezeOpportunityJd, peekOpportunityLibrary, readOpportunityLibrary, saveOpportunityLibrary } from "../../lib/opportunities";
import { emitShellEvent, useShellEvent } from "../../lib/shell-bus";
import type { TaskSessionProps, CareerTaskPanelProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import { jdIssue, JD_LIMIT } from "./sources";
import { reason } from "./messages";

function EditSavedJob({ jobId, tooLong }: { jobId: string; tooLong: boolean }) {
  const { t } = useUiPreferences();
  return (
    <button type="button" className="ct-secondary-btn" onClick={() => emitShellEvent("betterme:open-opportunity", { jobId })}>
      {tooLong ? t("回岗位选择 JD 范围", "Choose a range in the job") : t("回岗位补充 JD", "Add the job description")}
    </button>
  );
}

export function useJobPicker(props: TaskSessionProps, session: TaskSession) {
  const { workspaceKey, invalidJob, sourceOpportunityId, sourceResumeId, sourceFingerprint, resumeFields, slot, setLocalJob } = props;
  const { scope, requestedJob, setConsent, setError } = session;
  const { lastSetup, setDraftError } = session.drafts;
  const { persist } = scope;
  const { t } = useUiPreferences();
  const [manualJobOpen, setManualJobOpen] = useState(Boolean(invalidJob && !invalidJob.id));
  const [manualJobTitle, setManualJobTitle] = useState(invalidJob?.title ?? "");
  const [manualJobCompany, setManualJobCompany] = useState(invalidJob?.company ?? "");
  const [manualJobDesc, setManualJobDesc] = useState(invalidJob?.description ?? "");
  const [pickerIssue, setPickerIssue] = useState<CareerJobRequest | undefined>(invalidJob?.id ? invalidJob : undefined);
  const [savedJobs, setSavedJobs] = useState(() => (requestedJob ? [] : peekOpportunityLibrary().library.jobs));
  useShellEvent("betterme:opportunities-updated", () => {
    if (!requestedJob) {
      setSavedJobs(peekOpportunityLibrary().library.jobs);
      setPickerIssue(undefined);
    }
  });
  function pickJob(next: NonNullable<CareerTaskPanelProps["job"]>) {
    // Keep material typed before the first choice, but never move it from
    // one selected role to another or replace an existing role's draft.
    if (lastSetup.current && !requestedJob && (!sourceOpportunityId || sourceOpportunityId === next.id)) {
      const target = careerTaskSlot({ workspaceKey, sourceResumeId, sourceFingerprint, job: next }, resumeFields?.locale);
      try {
        if (!scope.storage.getItem(target) && !scope.storage.getItem(target + ":setup")) {
          if (!persist(target + ":setup", lastSetup.current)) {
            setDraftError(true);
            return;
          }
          persist(slot + ":setup", undefined);
        }
      } catch {
        setDraftError(true);
        return;
      }
    }
    setLocalJob(next);
  }
  function pickSavedJob(jobId: string) {
    setError("");
    setConsent("");
    try {
      scope.lease.assert();
      const { library, error: readError } = readOpportunityLibrary();
      if (readError) throw Error(readError);
      const picked = library.jobs.find((item) => item.id === jobId);
      if (!picked) throw Error(t("岗位已移除，请重新选择。", "This job was removed. Select another one."));
      if (jdIssue(picked.description, t)) {
        setPickerIssue(picked);
        return;
      }
      const { library: frozen, jdSnapshotId } = freezeOpportunityJd(library, jobId);
      if (!picked.jdSnapshots?.some((snapshot) => snapshot.id === jdSnapshotId)) {
        saveOpportunityLibrary(frozen);
        emitShellEvent("betterme:opportunities-updated");
      }
      pickJob({ id: picked.id, title: picked.title, company: picked.company, description: picked.description, version: jdSnapshotId });
    } catch (error) {
      setError(reason(error, t));
    }
  }
  const manualIssue = jdIssue(manualJobDesc, t);
  const applyManualJob = () => {
    const desc = manualJobDesc.trim();
    if (manualIssue) return;
    const title = manualJobTitle.trim() || t("粘贴的目标岗位", "Pasted target role");
    const pasted = { title, company: manualJobCompany.trim(), description: desc };
    pickJob({ id: `manual-${careerJobKey(pasted)}`, ...pasted });
    setManualJobOpen(false);
    setConsent("");
  };
  return {
    clearJob: () => {
      setLocalJob(undefined);
      setConsent("");
    },
    pickerIssue,
    setPickerIssue,
    savedJobs,
    pickSavedJob,
    manualJobOpen,
    setManualJobOpen,
    manualJobTitle,
    setManualJobTitle,
    manualJobCompany,
    setManualJobCompany,
    manualJobDesc,
    setManualJobDesc,
    manualIssue,
    applyManualJob,
  };
}

export function JobPicker({
  picker,
  job,
  localJob,
}: Pick<TaskSessionProps, "job" | "localJob"> & {
  picker: ReturnType<typeof useJobPicker>;
}) {
  const { t } = useUiPreferences();
  const activeJob = job ?? localJob;
  const [showSaved, setShowSaved] = useState(false);
  const {
    pickerIssue,
    setPickerIssue,
    savedJobs,
    pickSavedJob,
    manualJobOpen,
    setManualJobOpen,
    manualJobTitle,
    setManualJobTitle,
    manualJobCompany,
    setManualJobCompany,
    manualJobDesc,
    setManualJobDesc,
    manualIssue,
    applyManualJob,
    clearJob,
  } = picker;
  return (
    <>
      {activeJob?.description?.trim() ? (
        <div className="ct-job-card">
          <div className="ct-job-card-head">
            <Briefcase size={14} className="ct-job-icon" aria-hidden="true" />
            <div className="ct-job-meta">
              <strong>{activeJob.title}</strong>
              {activeJob.company && <span>{activeJob.company}</span>}
            </div>
            <span className="ct-pill-muted">
              {activeJob.id?.startsWith("manual-") || !activeJob.id
                ? t("粘贴原文", "Pasted description")
                : activeJob.version ? t("收藏快照", "Saved snapshot") : t("岗位来源", "Job source")}
            </span>
            {!job && localJob && (
              <button type="button" className="ct-inline-btn" onClick={clearJob}>
                {t("更换", "Change")}
              </button>
            )}
          </div>
          <details className="ct-job-snapshot">
            <summary>
              {t("查看岗位原文", "View job description")}
            </summary>
            <blockquote>{activeJob.description}</blockquote>
          </details>
        </div>
      ) : (
        <div className="ct-job-empty">
          <div className="ct-job-entry-actions">
            <button type="button" className="ct-job-entry" aria-expanded={showSaved && !manualJobOpen} onClick={() => {
              setManualJobOpen(false);
              setShowSaved(!showSaved || manualJobOpen);
            }} data-ct-job-entry={savedJobs.length > 0 ? "" : undefined}>
              <Briefcase size={18} aria-hidden="true" />
              <span>{t("选择已收藏岗位", "Choose a saved job")}</span>
            </button>
            <button type="button" className="ct-job-entry" aria-expanded={manualJobOpen} onClick={() => setManualJobOpen(!manualJobOpen)}
              data-ct-job-entry={savedJobs.length === 0 ? "" : undefined}>
              <FileText size={18} aria-hidden="true" />
              <span>{t("粘贴 JD 原文", "Paste JD text")}</span>
            </button>
          </div>
          {showSaved && !manualJobOpen && !savedJobs.length && (
            <p className="ct-empty-hint" role="status">{t("还没有收藏岗位，可以先粘贴岗位原文。", "No saved jobs yet. You can paste a job description instead.")}</p>
          )}
          {pickerIssue?.id && (
            <div className="ct-alert" role="alert">
              <p>
                {pickerIssue.title} · {jdIssue(pickerIssue.description, t)}
              </p>
              <EditSavedJob jobId={pickerIssue.id} tooLong={pickerIssue.description.length > JD_LIMIT} />
            </div>
          )}
          {(showSaved || Boolean(pickerIssue)) && !manualJobOpen && savedJobs.length > 0 && (
            <label className="ct-job-select-label">
              <span className="ct-sr-label">{t("从机会库选择岗位", "Pick a saved job")}</span>
              <select
                aria-label={t("从机会库选择岗位", "Pick a saved job")}
                value={pickerIssue?.id ?? ""}
                onChange={(e) => {
                  if (e.target.value) pickSavedJob(e.target.value);
                  else setPickerIssue(undefined);
                }}
              >
                <option value="">{t(`从机会库选择（${savedJobs.length} 个岗位）`, `Pick from Opportunities (${savedJobs.length} jobs)`)}</option>
                {savedJobs.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                    {item.company ? ` · ${item.company}` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {manualJobOpen && (
            <div className="ct-manual-job-form">
              <div className="ct-manual-job-row">
                <label>
                  {t("岗位名称", "Role title")}
                  <input
                    value={manualJobTitle}
                    onChange={(e) => setManualJobTitle(e.target.value)}
                    placeholder={t("如：Senior Full-Stack Engineer", "e.g. Senior Full-Stack Engineer")}
                    maxLength={200}
                  />
                </label>
                <label>
                  {t("公司（选填）", "Company (optional)")}
                  <input
                    value={manualJobCompany}
                    onChange={(e) => setManualJobCompany(e.target.value)}
                    placeholder={t("如：Microsoft / Bosch", "e.g. Microsoft / Bosch")}
                    maxLength={160}
                  />
                </label>
              </div>
              <label>
                {t("岗位原文 JD", "Job description")}
                <textarea
                  value={manualJobDesc}
                  onChange={(e) => setManualJobDesc(e.target.value)}
                  placeholder={t("粘贴职位描述与任职要求原文…", "Paste the job responsibilities and requirements…")}
                />
              </label>
              {manualIssue && (
                <p className="ct-alert" role="status">
                  {manualIssue}
                </p>
              )}
              <div className="ct-manual-job-actions">
                <button type="button" className="ct-primary-sm" disabled={!!manualIssue} onClick={applyManualJob}>
                  {t("使用此岗位", "Use this job")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
