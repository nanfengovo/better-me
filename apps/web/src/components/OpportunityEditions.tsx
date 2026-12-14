import { useEffect, useRef, useState } from "react";
import { careerTaskSourceFingerprint, type ResumeView } from "@better-me/core";
import type { BetterMeDocument, DocumentVersion } from "@better-me/storage";
import { captureIdentityLease, capturePrivateStorage } from "../lib/identity";
import { editionLinkKey, resolveEditionLink } from "../lib/job-journey";
import { peekOpportunityLibrary, type Opportunity } from "../lib/opportunities";
import {
  downloadOpportunityEdition, matchingEditionMaterial, resolveOpportunityEdition,
  type EditionMaterial, type ResolvedEdition,
} from "../lib/opportunity-edition";
import { useUiPreferences } from "../lib/ui-preferences";
import { resolveResumeTemplate, ResumeTemplate } from "./ResumeTemplate";

export type EditionActionRequest = { resumeId: string; action: "preview" | "export" | "apply"; requestId: string };

type Props = {
  document: BetterMeDocument;
  job: Opportunity;
  listHistoryVersions: () => Promise<DocumentVersion[]>;
  request?: EditionActionRequest;
  applicationPending?: boolean;
  onRequestConsumed?: (requestId: string) => void;
  onPinMaterial: (material: EditionMaterial, existingMaterialId?: string) => boolean | Promise<boolean>;
};

export function OpportunityEditions(props: Props) {
  const { t } = useUiPreferences();
  const { document, job, request, applicationPending } = props;
  const verifyFirst = t("请先核实上次投递结果，再点击「去投递」选择本次材料。", "Verify the previous outcome, then select this resume again.");
  const [scope] = useState(() => ({ lease: captureIdentityLease(), storage: capturePrivateStorage() }));
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ResolvedEdition>();
  const [archived, setArchived] = useState<ResumeView[]>([]);
  const [edited, setEdited] = useState<string[]>([]);
  const latest = useRef(props);
  latest.current = props;
  const mounted = useRef(false);
  const processing = useRef(false);
  const consumed = useRef("");
  const panel = useRef<HTMLElement>(null);
  const workspace = document.documentId;
  const active = !!workspace && !!scope.lease.ownerId && !scope.lease.signal.aborted;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    // Keep only the missing view for each archived approval. Re-read history on action.
    void latest.current.listHistoryVersions().then(versions => {
      if (cancelled || scope.lease.signal.aborted) return;
      const seen = new Set(latest.current.document.resumeViews.map(view => view.id));
      const missing: ResumeView[] = [];
      const jobs = peekOpportunityLibrary().library.jobs;
      for (const version of versions) {
        if (version.document.documentId !== workspace) continue;
        for (const view of version.document.resumeViews) {
          if (!view.careerTaskReceipt || seen.has(view.id)) continue;
          seen.add(view.id);
          const link = resolveEditionLink(view, jobs);
          if (link.linked === job.id || link.candidates.includes(job.id)) missing.push(view);
        }
      }
      setArchived(missing);
    }).catch(() => { /* An explicit action reports a history read failure. */ });
    return () => { cancelled = true; };
  }, [active, workspace, job.id, scope]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const jobs = peekOpportunityLibrary().library.jobs;
    const candidates = document.resumeViews.filter(view => {
      if (!view.careerTaskReceipt) return false;
      const link = resolveEditionLink(view, jobs);
      return link.linked === job.id || link.candidates.includes(job.id);
    });
    void Promise.all(candidates.map(async view => {
      const hash = await careerTaskSourceFingerprint(document, view.id).catch(() => undefined);
      return hash === view.careerTaskReceipt?.snapshotHash ? [] : [view.id];
    })).then(ids => { if (!cancelled) setEdited(ids.flat()); });
    return () => { cancelled = true; };
  }, [active, document, job.id]);

  function confirmedLink(view: ResumeView) {
    if (!workspace || !view.careerTaskReceipt) return null;
    try { return scope.storage.getItem(editionLinkKey(workspace, view)); }
    catch { return null; }
  }

  function associate(view: ResumeView, previous: string | null) {
    if (!workspace) return;
    try {
      scope.lease.assert();
      const key = editionLinkKey(workspace, view);
      if (scope.storage.getItem(key) !== previous) throw Error();
      if (previous === job.id) scope.storage.removeItem(key);
      else scope.storage.setItem(key, job.id);
      setPreview(undefined);
      setError("");
      setNotice(previous === job.id ? t("已解除关联", "Unlinked") : t("已关联历史版本", "Edition linked"));
    } catch { setError(t("关联状态有变化，请重新打开本岗位。", "Reopen the job to refresh its links.")); }
  }

  function editionLabel(origin: ResolvedEdition["origin"]) {
    switch (origin) {
      case "manual": return t("当前手工稿", "Current manual draft");
      case "approved": return t("原批准稿", "Approved edition");
      case "edited": return t("保存后有编辑，使用历史中的原批准稿", "Edited since approval. Using the original approval from history.");
      case "removed": return t("现稿已移除，使用历史中的原批准稿", "Removed from current views. Using the original approval from history.");
    }
  }

  async function run(resumeId: string, action: EditionActionRequest["action"]) {
    if (!active || processing.current) return;
    if (action === "apply" && applicationPending) {
      setError(verifyFirst);
      return;
    }
    processing.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    if (preview?.material.resumeViewId !== resumeId) setPreview(undefined);
    const current = document.resumeViews.find(view => view.id === resumeId);
    const selected = current ?? archived.find(view => view.id === resumeId);
    const priorLink = selected && confirmedLink(selected);
    const assertCurrent = () => {
      scope.lease.assert();
      if (!mounted.current || latest.current.document !== document || latest.current.job.id !== job.id
        || (selected && confirmedLink(selected) !== priorLink)) {
        throw Error(t("岗位或稿件已变更，请重新选择。", "The role or edition changed. Select it again."));
      }
    };
    try {
      const versions = !current || current.careerTaskReceipt ? await props.listHistoryVersions() : [];
      assertCurrent();
      const edition = await resolveOpportunityEdition({
        document, resumeId, versions, jobId: job.id, jobs: peekOpportunityLibrary().library.jobs, confirmedLink,
      });
      assertCurrent();
      const label = editionLabel(edition.origin);
      if (action === "preview") {
        setPreview(edition);
      } else if (action === "export") {
        const diagnostics = await downloadOpportunityEdition(edition, assertCurrent);
        setNotice([label, t("已生成 DOCX 下载", "DOCX download created"), ...diagnostics].join(" · "));
      } else {
        if (latest.current.applicationPending) throw Error(verifyFirst);
        const existing = matchingEditionMaterial(job, edition.material);
        const pinned = await props.onPinMaterial(edition.material, existing?.id);
        if (!pinned) throw Error(t("请核对投递单的保存提示后重试。", "Check the application sheet before retrying."));
        if (mounted.current) setNotice(label + t(" · 已选为本次投递材料", " · Selected for this application"));
      }
    } catch (failure) {
      if (mounted.current && !scope.lease.signal.aborted) {
        setError(failure instanceof Error ? failure.message : t("无法读取此版本，请重试。", "This edition could not be read. Try again."));
      }
    } finally {
      processing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!active || !request || consumed.current === request.requestId) return;
    // Reject immediately, even while another document is being exported.
    // Releasing the pending outcome must never replay a previous apply click.
    if (applicationPending && request.action === "apply") {
      consumed.current = request.requestId;
      latest.current.onRequestConsumed?.(request.requestId);
      panel.current?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (busy) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || processing.current) return;
      consumed.current = request.requestId;
      void runRef.current(request.resumeId, request.action);
      latest.current.onRequestConsumed?.(request.requestId);
      panel.current?.scrollIntoView?.({ block: "nearest" });
    });
    return () => { cancelled = true; };
  }, [active, request, busy, applicationPending]);

  if (!active) return null;
  const jobs = peekOpportunityLibrary().library.jobs;
  const rows = [...document.resumeViews, ...archived.filter(saved => !document.resumeViews.some(view => view.id === saved.id))].flatMap(view => {
    if (!view.targetJdId && !view.careerTaskReceipt) return [];
    const confirmed = confirmedLink(view);
    const { linked, candidates } = resolveEditionLink(view, jobs, confirmed);
    if (linked !== job.id && !candidates.includes(job.id)) return [];
    return [{ view, confirmed, linked: linked === job.id, removed: !document.resumeViews.includes(view) }];
  });
  if (!rows.length && !request && !busy && !error && !notice && !preview) return null;
  return <section className="opportunity-editions" ref={panel} aria-busy={busy}>
    <h3>{t("本岗位简历", "Resumes for this job")}</h3>
    {applicationPending && <p role="status">{verifyFirst}</p>}
    {rows.map(({ view, confirmed, linked, removed }) => <article className="opportunity-material" key={view.id} data-resume-id={view.id}>
      <strong>{view.name}</strong>
      <small>{view.locale} · {editionLabel(removed ? "removed" : edited.includes(view.id) ? "edited" : view.careerTaskReceipt ? "approved" : "manual")} · {new Date(view.careerTaskReceipt?.savedAt ?? view.updatedAt).toLocaleString()}</small>
      <div style={{ flexWrap: "wrap" }}>
        {linked && <>
          <button type="button" className="studio-button" disabled={busy} onClick={() => void run(view.id, "preview")}>{t("预览这版", "Preview this edition")}</button>
          <button type="button" className="studio-button" title={t("下载无照片 DOCX", "Download DOCX without photo")} disabled={busy} onClick={() => void run(view.id, "export")}>{t("导出这版", "Export this edition")}</button>
          <button type="button" className="studio-button primary" disabled={busy || applicationPending} onClick={() => void run(view.id, "apply")}>{t("去投递", "Prepare application")}</button>
        </>}
        {(!linked || confirmed === job.id) && <button type="button" className="studio-button" disabled={busy} onClick={() => associate(view, confirmed)}>
          {confirmed === job.id ? t("解除关联", "Unlink") : t("确认属于此岗位", "Link to this job")}
        </button>}
      </div>
    </article>)}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {preview && <section aria-label={t("岗位简历预览", "Job resume preview")}>
      <div className="opportunity-section-heading">
        <h3>{preview.material.resumeName} · {editionLabel(preview.origin)}</h3>
        <button type="button" className="studio-button" onClick={() => setPreview(undefined)}>{t("收起预览", "Close preview")}</button>
      </div>
      <div style={{ maxHeight: "58vh", overflow: "auto" }}>
        <div className="resume-preview-scale" style={{ zoom: 0.8 }}>
          <ResumeTemplate resume={preview.resume} templateId={resolveResumeTemplate(preview.resume.templateId)} showAvatar={false} />
        </div>
      </div>
    </section>}
  </section>;
}
