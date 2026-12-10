/** @jsxRuntime automatic */
import { lazy, Suspense, useState } from "react";
import { ArrowDownUp, ChevronDown } from "lucide-react";
import type { CareerTaskResumeCommand, FactBase, LlmConfig, ProjectedResume, ResumeView } from "@better-me/core";
import type { DrawerJobContext } from "./JdMatchDrawer";
import { downloadResumeMarkdown } from "../lib/resume-markdown-download";
import { useUiPreferences } from "../lib/ui-preferences";
import "./resume-replacement.css";

const ReplacementSetup = lazy(() => import("./ResumeReplacementSetup"));

type Save = (command: CareerTaskResumeCommand, assertSelection: () => void) => Promise<void>;
export type EditionReadbackNotice = {
  phase: "saving" | "checking" | "unknown" | "absent" | "changed" | "confirmed";
  message: string; editionId: string;
  verifiedFile?: { projected: ProjectedResume; name: string };
};
export type ResumeReplacementProps = {
  facts: FactBase; view: ResumeView; projected: ProjectedResume; fingerprint?: string;
  workspaceKey: string; initialJob?: DrawerJobContext; config: LlmConfig; onSave: Save;
  readback?: EditionReadbackNotice; onCheckReadback?: () => void;
};
const isEdition = (view: ResumeView) => view.careerTaskReceipt?.taskId.startsWith("replace-one-");

export function ResumeReplacementEditor(props: ResumeReplacementProps) {
  const { view, projected, initialJob } = props;
  const { t } = useUiPreferences();
  const [open, setOpen] = useState(Boolean(initialJob) || Boolean(view.targetJdId && !isEdition(view)));
  const notice = props.readback;
  const reviewingSavedEdition = notice?.editionId === view.id;
  const waiting = notice?.phase === "checking" || notice?.phase === "unknown";
  return <section className="rr-editor no-print" aria-label={t("岗位选材", "Job-specific selection")}>
    {notice && <div className="rr-saved" role={notice.phase === "unknown" ? "alert" : "status"}>
      <span>{notice.message}</span>
      {notice.phase === "unknown" && <button type="button" onClick={props.onCheckReadback}>{t("重新核对保存记录", "Check saved record")}</button>}
      {notice.verifiedFile && !reviewingSavedEdition && <button type="button" onClick={() => downloadResumeMarkdown(notice.verifiedFile!.projected, notice.verifiedFile!.name)}>{t("导出已核对岗位版 MD", "Download verified edition (MD)")}</button>}
    </div>}
    {isEdition(view) && (!reviewingSavedEdition || notice?.phase === "confirmed") && <div className="rr-saved"><span>{t("已保存岗位版", "Saved job edition")} · {view.careerTaskReceipt!.job.title}</span>
      <button type="button" onClick={() => downloadResumeMarkdown(projected, view.name)}>{t("导出岗位版 MD", "Download edition (MD)")}</button></div>}
    <button type="button" className="rr-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
      <ArrowDownUp size={16}/><strong>{t("针对岗位替换一条经历", "Improve one bullet for a job")}</strong><ChevronDown size={14}/>
    </button>
    {open && !waiting && <Suspense fallback={<div className="rr-body" role="status">{t("正在打开选材工具…", "Opening selection tools…")}</div>}><ReplacementSetup {...props} /></Suspense>}
  </section>;
}
