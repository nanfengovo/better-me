import { createDefaultResumeView, resolveResumeFactBase, snapshotResumeFacts } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";

export function duplicateResumeView(document: BetterMeDocument, id: string, options: { name?: string; targetJdId?: string } = {}): BetterMeDocument {
  const source = document.resumeViews.find((view) => view.id === id);
  if (!source) throw new Error("找不到这份简历，请重新选择。");
  const { careerTaskReceipt: _originalApproval, ...contents } = source;
  const view = { ...structuredClone(contents), id: crypto.randomUUID(), name: options.name?.trim() || `${source.name} · 副本`, updatedAt: new Date().toISOString() };
  if (options.targetJdId) {
    view.targetJdId = options.targetJdId;
    view.isolatedFactBase = snapshotResumeFacts(resolveResumeFactBase(document.factBase, source));
  }
  return { ...document, activeResumeId: view.id, resumeViews: [...document.resumeViews, view] };
}

/** Separate legacy job drafts on first use, preserving their current wording and layout. */
export function isolateJobDraft(document: BetterMeDocument): BetterMeDocument {
  const active = document.resumeViews.find(view => view.id === document.activeResumeId);
  if (!active?.targetJdId || active.isolatedFactBase) return document;
  const snapshot = snapshotResumeFacts(document.factBase);
  return {
    ...document,
    resumeViews: document.resumeViews.map(view => view === active ? { ...view, isolatedFactBase: snapshot } : view),
  };
}

export function selectJobBase(document: BetterMeDocument, jobId: string): BetterMeDocument {
  const active = document.resumeViews.find(view => view.id === document.activeResumeId);
  const general = document.resumeViews.filter(view => !view.targetJdId && !view.careerTaskReceipt);
  // Use the last work on this job, even when the editor currently shows another job.
  const latest = document.resumeViews.filter(view => !!jobId && view.targetJdId === jobId)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || Number(!!b.careerTaskReceipt) - Number(!!a.careerTaskReceipt))[0];
  const source = latest ?? general.find(view => view === active) ?? general[0];
  if (!source) return addResumeView(document);
  return isolateJobDraft(source === active ? document : { ...document, activeResumeId: source.id });
}

export function openJobDraft(document: BetterMeDocument, job: { id: string; company: string; title: string }): BetterMeDocument {
  const base = selectJobBase(document, job.id);
  const active = base.resumeViews.find(view => view.id === base.activeResumeId);
  if (active?.targetJdId === job.id && !active.careerTaskReceipt) return base;
  return duplicateResumeView(base, base.activeResumeId, { name: `${job.company} · ${job.title}`, targetJdId: job.id });
}

/** Switching language uses a separate view. It never mutates a master or signed receipt. */
export function selectJobLanguage(document: BetterMeDocument, jobId: string, locale: "zh" | "en") {
  const source = document.resumeViews.find(view => view.id === document.activeResumeId);
  if (!source || !jobId || source.locale === locale || (source.targetJdId && source.targetJdId !== jobId)) return document;
  const existing = document.resumeViews.filter(view => view.locale === locale &&
    (view.targetJdId === jobId || (!source.targetJdId && !view.targetJdId && !view.careerTaskReceipt)))
    .sort((a, b) => Number(!!b.targetJdId) - Number(!!a.targetJdId) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
  if (existing) return isolateJobDraft({ ...document, activeResumeId: existing.id });
  const copy = duplicateResumeView(document, source.id, { targetJdId: jobId, name: source.name + (locale === "en" ? " · EN" : " · 中文") });
  const view = copy.resumeViews.at(-1)!;
  view.locale = locale;
  view.templateId = locale === "en" ? "en-ats" : "zh-classic";
  return copy;
}

export function addResumeView(document: BetterMeDocument): BetterMeDocument {
  const view = createDefaultResumeView(document.factBase);
  view.id = crypto.randomUUID();
  view.name = `我的简历 ${document.resumeViews.length + 1}`;
  return { ...document, resumeViews: [...document.resumeViews, view], activeResumeId: view.id };
}

export function removeResumeView(document: BetterMeDocument, id: string): BetterMeDocument {
  if (document.resumeViews.length <= 1) throw new Error("至少需要保留一份简历。");
  if (!document.resumeViews.some((view) => view.id === id)) throw new Error("找不到这份简历。");
  const views = document.resumeViews.filter((view) => view.id !== id);
  return { ...document, resumeViews: views, activeResumeId: document.activeResumeId === id ? views[0]!.id : document.activeResumeId };
}

export function resumeNamesByOpportunity(document: BetterMeDocument): Record<string, string[]> {
  const names: Record<string, string[]> = Object.create(null);
  for (const view of document.resumeViews) {
    if (view.targetJdId) (names[view.targetJdId] ??= []).push(view.name);
  }
  return names;
}
