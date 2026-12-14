import { createContext, useState, type FormEvent } from "react";
import {
  changeInterviewSchedule, currentJdSnapshot, dismissPendingSubmission, opportunityDateTimeInput, parseOpportunityDateTimeInput, parseZonedInterviewTime,
  recordDirectInterview, recordInterviewInvitation, recordSubmission, recordSubmissionPending,
  type InterviewInvitation, type Opportunity, type OpportunityLibrary, type OpportunityMaterial, type PendingSubmissionInput,
} from "../lib/opportunities";
import { interviewTimeInput, needsMaterialConfirmation, type ScheduleChange } from "../lib/application-records";
import { useUiPreferences } from "../lib/ui-preferences";
import type { OpportunityActionTarget } from "../lib/continuity-inbox";

export const localOpportunityZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export const InterviewNoteFocus = createContext<OpportunityActionTarget | null>(null);
export const InterviewNoteWriteStatus = createContext<((roundId: string, unsaved: boolean) => void) | null>(null);
export type ActivityEditor = { kind: "submission" | "invitation" | "direct" | "schedule"; id: string };
type ActivityProps = {
  job: Opportunity;
  library: OpportunityLibrary;
  editor: ActivityEditor | null;
  preparedMaterial?: OpportunityMaterial;
  disabled: boolean;
  onCancel: () => void;
  onCommit: (next: OpportunityLibrary, notice: string) => boolean;
  onVerify: (id: string) => void;
  onManageRound: (id: string) => void;
};

function stamp(value: string) {
  return opportunityDateTimeInput(value).replace("T", " ");
}

function SubmissionForm({ job, library, editor, preparedMaterial, disabled, onCancel, onCommit }: ActivityProps & { editor: ActivityEditor }) {
  const { t } = useUiPreferences();
  const pending = job.application.pendingSubmissions?.find(item => item.id === editor.id);
  const [time, setTime] = useState(() => opportunityDateTimeInput(pending ? pending.estimatedAt : new Date().toISOString()));
  const [channel, setChannel] = useState(pending?.channel || job.application.channel || (job.sourcePlatform !== "手动录入" ? job.sourcePlatform : ""));
  const [selection, setMaterial] = useState<string>();
  const material = selection ?? (pending ? pending.materialId ?? "external" : preparedMaterial?.id ?? "");
  const selected = job.materials.find(row => row.id === material);
  const prepared = job.jdSnapshots?.find(row => row.id === selected?.preparedJdSnapshotId);
  const [sameFile, setSameFile] = useState(false);
  const [version, setVersion] = useState(() => {
    if (pending?.jdBasis === "selected") return "snapshot:" + pending.jdSnapshotId;
    return pending && pending.jdBasis !== "material" ? "unknown" : "auto";
  });
  const lateMaterial = needsMaterialConfirmation(selected, time);
  const versionDiffers = prepared && prepared.id !== currentJdSnapshot(job)?.id;
  const [error, setError] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    if (disabled || !action) return;
    try {
      const occurredAt = parseOpportunityDateTimeInput(time, pending?.estimatedAt);
      const input = {
        id: editor.id, channel: channel.trim(), materialId: material === "external" ? undefined : material,
        jdChoice: version === "current" || version === "unknown" ? version
          : version.startsWith("snapshot:") ? { snapshotId: version.slice("snapshot:".length) } : "material",
      } satisfies PendingSubmissionInput;
      if (action === "unknown" && !pending) {
        onCommit(recordSubmissionPending(library, job.id, { ...input, estimatedAt: occurredAt }), t("已标记为待核实，请先查看平台记录。", "Marked for verification. Check your platform records first."));
        return;
      }
      if (action !== "confirmed") return;
      if (!occurredAt) throw new Error(t("请填写实际投递时间。", "Enter the actual submission time."));
      const next = recordSubmission(library, job.id, { ...input, occurredAt, confirmed: true, sameFileConfirmed: sameFile });
      onCommit(next, t("已记录投递和所用材料。", "Submission and materials recorded."));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("投递记录保存失败。", "Could not record this submission."));
    }
  }
  function markNotSent() {
    try {
      if (pending) onCommit(dismissPendingSubmission(library, job.id, pending.id), t("已核实本次未投递。", "Confirmed as not submitted."));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("核实结果保存失败。", "Could not save your verification."));
    }
  }
  return <form className="opportunity-activity-form" data-submission-form onSubmit={submit}>
    <h3>{pending ? t("核实投递结果", "Verify submission") : t("记录实际投递", "Record a submission")}</h3>
    <p>{t(`请按平台记录填写。时间使用本机时区 ${localOpportunityZone}。`, `Check your platform record. Times are local to ${localOpportunityZone}.`)}</p>
    <div className="opportunity-form-grid">
      <label>{t("实际投递时间", "Submitted at")}<input type="datetime-local" value={time} onChange={event => { setTime(event.target.value); setSameFile(false); }} />
        {pending?.estimatedAt && <small>{t("已带入上次填写的时间，请按平台记录核对。", "Check the saved time against your platform record.")}</small>}
      </label>
      <label>{t("投递渠道", "Submission channel")}<input required maxLength={500} placeholder={t("公司官网、内推或平台", "Careers site, referral or platform")} value={channel} onChange={event => setChannel(event.target.value)} /></label>
    </div>
    <label>{t("投递材料", "Resume used")}<select required value={material} onChange={event => {
      setMaterial(event.target.value); setSameFile(false); setVersion("auto");
    }}>
      <option value="">{t("选择实际提交的材料", "Select the submitted resume")}</option>
      {job.materials.map(item => <option key={item.id} value={item.id}>{item.resumeName} · {item.locale.toUpperCase()} · {stamp(item.createdAt)}</option>)}
      <option value="external">{t("外部材料 / 版本不详", "External resume / version unknown")}</option>
    </select></label>
    {lateMaterial && <>
      <p>{t("材料快照晚于投递时间。请改选历史文件、选择版本不详，或核实后确认。", "This snapshot is newer than the submission. Choose an earlier file, mark it unknown, or verify it.")}</p>
      <label className="activity-check"><input type="checkbox" checked={sameFile} onChange={event => setSameFile(event.target.checked)} />
        {t("确认是当时使用的同一份材料", "I verified that this is the same file")}
      </label>
    </>}
    {(versionDiffers || lateMaterial || !prepared || (job.jdSnapshots?.length ?? 0) > 1 || version !== "auto") && material && <>
      <label>{t("投递时的 JD", "Job description at submission")}<select value={version} onChange={event => setVersion(event.target.value)}>
        <option value="auto">{prepared && !lateMaterial ? t("沿用准备时的版本", "Use the preparation snapshot") : t("版本待核实", "Unverified version")}</option>
        {job.jdSnapshots?.map(snapshot => <option value={"snapshot:" + snapshot.id} key={snapshot.id}>
          {stamp(snapshot.capturedAt)} · {snapshot.title} · {snapshot.description.slice(0, 40)}
        </option>)}
        <option value="current">{t("已核实为当前 JD", "Verified current JD")}</option>
        <option value="unknown">{t("版本不详", "Unknown version")}</option>
      </select></label>
      {versionDiffers && version === "auto" && <p>{t("准备简历后岗位已更新，请核对上述版本。", "The posting changed after preparation. Check the version above.")}</p>}
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="opportunity-detail-actions">
      <button className="studio-button" type="button" onClick={onCancel}>{t("取消", "Cancel")}</button>
      {pending
        ? <button className="studio-button" type="button" disabled={disabled} onClick={markNotSent}>{t("确认未提交", "Confirm not submitted")}</button>
        : <button className="studio-button" type="submit" value="unknown" disabled={disabled}>{t("结果待核实", "Result unknown")}</button>}
      <button className="studio-button primary" type="submit" value="confirmed" disabled={disabled}>{t("确认已投递", "Confirm submitted")}</button>
    </div>
  </form>;
}

function ScheduleForm({ job, library, round, disabled, onCancel, onCommit }: ActivityProps & { round: InterviewInvitation }) {
  const { t } = useUiPreferences();
  const [action, setAction] = useState<ScheduleChange["action"]>(() =>
    round.scheduledAt && Date.parse(round.scheduledAt) <= Date.now() ? "complete" : "schedule");
  const [zone, setZone] = useState(round.timeZone);
  const [time, setTime] = useState(() => round.scheduledAt ? interviewTimeInput(round.scheduledAt, round.timeZone) : "");
  const [actualTime, setActualTime] = useState(() => opportunityDateTimeInput(
    round.scheduledAt && Date.parse(round.scheduledAt) <= Date.now() ? round.scheduledAt : new Date().toISOString(),
  ));
  const [error, setError] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !(event.nativeEvent as SubmitEvent).submitter) return;
    try {
      let change: ScheduleChange;
      if (action === "schedule") change = { action, scheduledAt: parseZonedInterviewTime(time, zone.trim()), timeZone: zone.trim() };
      else if (action === "complete") {
        const completedAt = parseOpportunityDateTimeInput(actualTime, round.scheduledAt);
        if (!completedAt) throw Error(t("请填写实际面试时间。", "Enter the actual interview time."));
        change = { action, completedAt };
      } else change = { action };
      const next = changeInterviewSchedule(library, job.id, round.id, change);
      onCommit(next, t("已更新本轮面试安排。", "Interview updated."));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("未能更新面试安排。", "Could not update this interview."));
    }
  }
  return <form className="opportunity-activity-form" data-round-schedule onSubmit={submit}>
    <label>{t("更新本轮", "Update round")}<select value={action} onChange={event => {
      setAction(event.target.value as ScheduleChange["action"]); setError("");
    }}>
      <option value="schedule">{round.scheduledAt ? t("改期", "Reschedule") : t("确认面试时间", "Confirm time")}</option>
      <option value="complete">{t("已面试", "Completed")}</option>
      <option value="cancel">{t("取消本轮面试", "Cancel interview")}</option>
    </select></label>
    {action === "schedule" && <div className="opportunity-form-grid">
      <label>{t("面试时区", "Interview time zone")}<input required value={zone} onChange={event => setZone(event.target.value)} /></label>
      <label>{t("面试时间", "Interview time")}<input type="datetime-local" required value={time} onChange={event => setTime(event.target.value)} /></label>
    </div>}
    {action === "complete" && <label>{t("实际面试时间", "Interviewed at")}<input type="datetime-local" required value={actualTime} onChange={event => setActualTime(event.target.value)} /><small>{localOpportunityZone}</small></label>}
    {action === "cancel" && <p>{t("将结束本轮提醒，已有笔记仍可查看。", "This ends the reminder and keeps your notes.")}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="opportunity-detail-actions">
      <button className="studio-button" type="button" onClick={onCancel}>{t("返回", "Back")}</button>
      <button className="studio-button primary" type="submit" disabled={disabled}>{action === "cancel" ? t("确认取消面试", "Confirm cancellation") : t("保存安排", "Save changes")}</button>
    </div>
  </form>;
}

function InvitationForm({ job, library, editor, disabled, onCancel, onCommit }: ActivityProps & { editor: ActivityEditor }) {
  const { t } = useUiPreferences();
  const direct = editor.kind === "direct";
  const applications = job.application.applications ?? [];
  const [application, setApplication] = useState(applications.length === 1 ? applications[0]!.id : "");
  const [round, setRound] = useState("");
  const [invited, setInvited] = useState(() => opportunityDateTimeInput(new Date().toISOString()));
  const [pending, setPending] = useState(false);
  const [time, setTime] = useState("");
  const [zone, setZone] = useState(localOpportunityZone);
  const [channel, setChannel] = useState("");
  const [summary, setSummary] = useState("");
  const [closePrevious, setClosePrevious] = useState(false);
  const [error, setError] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !(event.nativeEvent as SubmitEvent).submitter) return;
    try {
      const occurredAt = parseOpportunityDateTimeInput(invited);
      if (!occurredAt) throw new Error(t("请填写实际发生时间。", "Enter the actual time."));
      if (direct) {
        const next = recordDirectInterview(library, job.id, {
          id: editor.id, applicationId: application || undefined, round: round.trim(), occurredAt,
          timeZone: localOpportunityZone, confirmed: true,
        });
        onCommit(next, t("已记录面试轮次，可以开始记笔记。", "Interview round saved. Start your notes."));
        return;
      }
      const timeZone = zone.trim();
      const scheduledAt = pending ? undefined : parseZonedInterviewTime(time, timeZone);
      const next = recordInterviewInvitation(library, job.id, {
        id: editor.id, applicationId: application || undefined, round: round.trim(), occurredAt, scheduledAt, timeZone,
        channel: channel.trim(), summary: summary.trim(), closePrevious, confirmed: true,
      });
      onCommit(next, t("面试邀约已记录，沟通记录和投递阶段已同步。", "Invitation recorded with the communication and application stage."));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("面试邀约保存失败。", "Could not save your invitation."));
    }
  }
  return <form className="opportunity-activity-form" data-invitation-form onSubmit={submit}>
    <h3>{direct ? t("直接记面试", "Log an interview") : t("记录面试邀约", "Record interview invitation")}</h3>
    {applications.length > 0 && <label>{t("关联投递", "Related submission")}<select value={application} onChange={event => setApplication(event.target.value)}>
      <option value="">{t("暂不关联", "Leave unlinked")}</option>
      {applications.map(item => <option key={item.id} value={item.id}>{stamp(item.occurredAt)} · {item.channel} · {job.materials.find(row => row.id === item.materialId)?.resumeName || t("版本不详", "Unknown version")}</option>)}
    </select></label>}
    <div className="opportunity-form-grid">
      <label>{t("面试轮次", "Interview round")}<input required maxLength={200} value={round} placeholder={t("例如：技术一面", "Technical screen")} onChange={event => setRound(event.target.value)} /></label>
      <label>{direct ? t("实际面试时间", "Interviewed at") : t("收到邀约时间", "Invitation received")}<input type="datetime-local" required value={invited} onChange={event => setInvited(event.target.value)} /><small>{localOpportunityZone}</small></label>
      {!direct && <label>{t("面试时区", "Interview time zone")}<input list="interview-zones" required value={zone} onChange={event => setZone(event.target.value)} /></label>}
      {!direct && !pending && <label>{t("面试时间", "Interview time")}<input type="datetime-local" required value={time} onChange={event => setTime(event.target.value)} /></label>}
    </div>
    {!direct && <>
    <datalist id="interview-zones">{["Asia/Shanghai", "Asia/Singapore", "Asia/Tokyo", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "UTC"].map(item => <option key={item} value={item} />)}</datalist>
    <label className="activity-check"><input type="checkbox" checked={pending} onChange={event => setPending(event.target.checked)} />{t("面试时间待定", "Time to be arranged")}</label>
    <label>{t("邀约渠道", "Invitation channel")}<input maxLength={300} placeholder={t("邮件、电话、招聘平台", "Email, phone or platform")} value={channel} onChange={event => setChannel(event.target.value)} /></label>
    <label>{t("邀约备注", "Invitation notes")}<textarea rows={2} maxLength={2000} value={summary} onChange={event => setSummary(event.target.value)} /></label>
    {!!(job.application.nextActionAt || job.application.nextAction) && <label className="activity-check">
      <input type="checkbox" checked={closePrevious} onChange={event => setClosePrevious(event.target.checked)} />{t("结束上一条跟进提醒", "Close the previous follow-up")} · {job.application.nextAction || stamp(job.application.nextActionAt!)}
    </label>}
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="opportunity-detail-actions">
      <button className="studio-button" type="button" onClick={onCancel}>{t("取消", "Cancel")}</button>
      <button className="studio-button primary" type="submit" disabled={disabled}>{direct ? t("保存轮次并记笔记", "Save round and take notes") : t("保存面试邀约", "Save invitation")}</button>
    </div>
  </form>;
}

export function OpportunityActivity(props: ActivityProps) {
  const { job, disabled, editor, onVerify } = props;
  const { t, locale } = useUiPreferences();
  const history = job.application.applications ?? [];
  const invitations = job.application.interviews ?? [];
  return <>
    <section className="opportunity-activity" data-opportunity-section="delivery" tabIndex={-1}>
      {editor?.kind === "submission" && <SubmissionForm key={editor.id} {...props} editor={editor} />}
      {job.application.pendingSubmissions?.map(item => <div data-application-id={item.id} key={item.id} tabIndex={-1}>
        <strong>{t("结果待核实", "Verification needed")}</strong> · {item.channel} · {stamp(item.recordedAt)}
        {!editor && (job.application.pendingSubmissions?.length ?? 0) > 1 && <button className="studio-button" type="button" disabled={disabled} onClick={() => onVerify(item.id)}>{t("核实本次记录", "Verify this record")}</button>}
      </div>)}
      {history.length > 0 && <h3>{t("投递记录", "Submissions")} · {history.length}</h3>}
      {[...history].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt)).map(item => {
        const material = job.materials.find(row => row.id === item.materialId);
        const snapshot = job.jdSnapshots?.find(row => row.id === item.jdSnapshotId);
        return <details key={item.id} data-application-id={item.id} tabIndex={-1}>
          <summary>{stamp(item.occurredAt)} · {item.channel} · {material?.resumeName || t("外部材料 / 版本不详", "External resume / version unknown")}</summary>
          <p>{t("登记时间", "Recorded")} · {stamp(item.recordedAt)} · {localOpportunityZone}</p>
          {material && <details><summary>{t("查看投递材料", "View submitted resume")} · {material.locale.toUpperCase()}</summary><pre>{material.markdown}</pre></details>}
          {item.sameFileConfirmed && <p>{t("已确认补录材料与投递文件相同", "The later snapshot was confirmed as the submitted file")}</p>}
          {item.jdBasis === "unknown" ? <p>{t("投递时的 JD 版本不详", "Job description at submission unknown")}</p>
            : snapshot && <details><summary>{item.jdBasis === "material" ? t("查看准备时的 JD", "View preparation JD")
              : item.jdBasis ? t("查看当时 JD", "View JD at submission") : t("查看记录所附 JD", "View attached JD")}</summary><pre>{snapshot.description}</pre></details>}
        </details>;
      })}
      {!history.length && job.application.submittedAt && <p>{t("历史投递", "Legacy submission")} · {stamp(job.application.submittedAt)} · {job.application.channel || t("渠道待核对", "Channel unknown")}</p>}
    </section>
    <section className="opportunity-activity" data-opportunity-section="interview" tabIndex={-1}>
      {(editor?.kind === "direct" || editor?.kind === "invitation") && <InvitationForm key={editor.id} {...props} editor={editor} />}
      {invitations.length > 0 && <h3>{t("面试轮次", "Interview rounds")} · {invitations.length}</h3>}
      {[...invitations].reverse().map(item => {
        const application = history.find(row => row.id === item.applicationId);
        return <article key={item.id} data-interview-id={item.id} tabIndex={-1}>
          <strong>{item.round}</strong> · {item.state === "cancelled" ? t("已取消", "Cancelled")
            : item.kind === "direct" || item.completedAt ? t("已面试", "Completed") + " · " + stamp(item.completedAt ?? item.occurredAt)
            : item.scheduledAt
            ? new Date(item.scheduledAt).toLocaleString(locale === "en" ? "en-US" : "zh-CN", { timeZone: item.timeZone, dateStyle: "medium", timeStyle: "short" })
            : t("面试时间待定", "Time to be arranged")} · {item.completedAt || item.kind === "direct" ? localOpportunityZone : item.timeZone}
          <p>{item.channel} {item.summary}</p>
          {application && <small>{t("关联投递", "Related submission")} · {stamp(application.occurredAt)} · {application.channel}</small>}
          {item.changes && <details><summary>{t("变更记录", "Changes")}</summary>
            {item.changes.map((change, index) => <p key={index}>{stamp(change.recordedAt)} · {change.action === "cancel" ? t("取消", "Cancelled")
              : change.action === "complete" ? t("已面试", "Completed") : t("更新安排", "Rescheduled")}
              {" · "}{change.previousScheduledAt ? t("原定 ", "Previously ") + interviewTimeInput(change.previousScheduledAt, change.previousTimeZone).replace("T", " ")
                + " " + change.previousTimeZone : t("原时间待定", "Previously pending")}</p>)}
          </details>}
          {item.kind !== "direct" && !item.state && !editor && <button className="studio-button" type="button" disabled={disabled} onClick={() => props.onManageRound(item.id)}>
            {item.scheduledAt ? t("更新面试安排", "Manage interview") : t("确认面试时间", "Confirm time")}
          </button>}
          {editor?.kind === "schedule" && editor.id === item.id && <ScheduleForm {...props} round={item} />}
        </article>;
      })}
    </section>
  </>;
}
