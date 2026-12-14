import {
  careerTaskSourceFingerprint, projectResume, projectedResumeToMarkdown, resolveResumeFactBase, type ResumeView,
} from "@better-me/core";
import { DocumentSchema, type BetterMeDocument, type DocumentVersion } from "@better-me/storage";
import { projectedResumeToDocx } from "./docx-export";
import { resolveEditionLink } from "./job-journey";
import { currentJdSnapshot, type Opportunity, type OpportunityMaterial } from "./opportunities";

export type EditionMaterial = Omit<OpportunityMaterial, "id" | "createdAt">;

type Selection = {
  document: BetterMeDocument;
  jobId: string;
  jobs: readonly Opportunity[];
  resumeId: string;
  versions: DocumentVersion[];
  confirmedLink: (view: ResumeView) => string | null;
};

function receiptKey(view: ResumeView) {
  const receipt = view.careerTaskReceipt;
  return receipt && JSON.stringify([receipt.id, receipt.taskId, receipt.contentHash, receipt.snapshotHash,
    receipt.approvalHash, receipt.sourceFingerprint, receipt.job.id, receipt.job.version, receipt.savedAt]);
}

/** Resolve only the requested edition. An edited approval can still be recovered from its exact history entry. */
export async function resolveOpportunityEdition({ document, jobId, jobs, resumeId, versions, confirmedLink }: Selection) {
  const workspace = document.documentId;
  if (!workspace || !jobs.some(job => job.id === jobId)) throw Error("岗位或文档已变化，请重新打开投递单。");
  const live = document.resumeViews.find(view => view.id === resumeId);
  const linked = (view: ResumeView) => {
    const receipt = view.careerTaskReceipt;
    if (receipt && (receipt.resumeId !== view.id || !view.isolatedFactBase
      || (view.targetJdId && receipt.job.id && receipt.job.id !== view.targetJdId))) return false;
    return resolveEditionLink(view, jobs, confirmedLink(view)).linked === jobId;
  };
  if (live && !linked(live)) throw Error("这份简历与当前岗位的关联未核实，请先核对版本。");
  let source = document;
  let view = live;
  let historyId: string | undefined;
  let origin: "manual" | "approved" | "edited" | "removed" = "manual";
  if (!live || live.careerTaskReceipt) {
    const history = versions.flatMap(version => {
      if (version.document.documentId !== workspace) return [];
      const saved = version.document.resumeViews.find(row => row.id === resumeId);
      if (!saved?.careerTaskReceipt || !linked(saved)) return [];
      if (live && receiptKey(live) !== receiptKey(saved)) return [];
      return [{ version, saved }];
    });
    if (!live && new Set(history.map(row => receiptKey(row.saved))).size > 1) {
      throw Error("同一编号有多份不同的批准记录，请先在版本历史中核对。");
    }
    const unchanged = live && await careerTaskSourceFingerprint(document, resumeId) === live.careerTaskReceipt!.snapshotHash;
    origin = unchanged ? "approved" : live ? "edited" : "removed";
    // Prefer the first matching checkpoint so later unrelated edits do not change the pinned version ID.
    history.sort((a, b) => Date.parse(a.version.createdAt) - Date.parse(b.version.createdAt));
    for (const { version, saved } of history) {
      if (await careerTaskSourceFingerprint(version.document, resumeId) !== saved.careerTaskReceipt!.snapshotHash) continue;
      historyId = version.id;
      view = saved;
      source = version.document;
      break;
    }
    if (!unchanged && !historyId) throw Error("原批准稿已修改或移除，历史里找不到匹配的版本。请打开版本历史核对。");
  }
  if (!view || !DocumentSchema.safeParse(source).success) throw Error("请先核对这份简历的必填内容。");
  const facts = resolveResumeFactBase(source.factBase, view);
  const resume = projectResume(facts, view);
  const material: EditionMaterial = {
    resumeViewId: view.id, resumeName: view.name, locale: view.locale,
    resumeUpdatedAt: facts.updatedAt > view.updatedAt ? facts.updatedAt : view.updatedAt,
    markdown: projectedResumeToMarkdown(resume),
  };
  const prepared = view.careerTaskReceipt?.job.version;
  if (view.careerTaskReceipt) {
    material.preparedJdSnapshotId = prepared && jobs.find(job => job.id === jobId)?.jdSnapshots?.some(row => row.id === prepared)
      ? prepared : null;
  }
  if (historyId && view.careerTaskReceipt) {
    material.officialVersion = { documentId: workspace, versionId: historyId, contentHash: view.careerTaskReceipt.snapshotHash };
  }
  return { origin, resume, material };
}

export type ResolvedEdition = Awaited<ReturnType<typeof resolveOpportunityEdition>>;

export function matchingEditionMaterial(job: Opportunity, material: EditionMaterial) {
  const prepared = material.preparedJdSnapshotId !== undefined ? material.preparedJdSnapshotId : currentJdSnapshot(job)?.id;
  return job.materials.find(row => row.resumeViewId === material.resumeViewId && row.locale === material.locale
    && row.preparedJdSnapshotId === prepared
    && row.resumeName === material.resumeName && row.markdown === material.markdown
    && row.officialVersion?.documentId === material.officialVersion?.documentId
    && row.officialVersion?.contentHash === material.officialVersion?.contentHash);
}

export async function downloadOpportunityEdition(edition: ResolvedEdition, assertCurrent: () => void) {
  const file = await projectedResumeToDocx(edition.resume, { includePhoto: false });
  assertCurrent();
  const url = URL.createObjectURL(file.blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    // eslint-disable-next-line no-control-regex -- Keep the job-specific filename portable.
    const name = edition.material.resumeName.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").trim().replace(/ 定制版$/, "");
    const label = Array.from(name).slice(0, 64).join("").replace(/\s+\S*$/, part => name.length > 64 ? "" : part);
    const revision = edition.material.officialVersion?.contentHash.slice(0, 8);
    link.download = label ? file.filename.replace(/\.docx$/, () => `-${[label, edition.material.locale.toUpperCase(), revision].filter(Boolean).join("-")}.docx`) : file.filename;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return file.diagnostics;
}
