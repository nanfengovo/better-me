import type { ResumeView } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";

/** Never guess which edition is intended when the active binding is invalid. */
export function activeRefactorResumeView(doc: BetterMeDocument): ResumeView {
  const matches = doc.resumeViews.filter((view) => view.id === doc.activeResumeId);
  if (matches.length !== 1) throw new Error("无法确定当前简历，请重新选择版本。");
  return matches[0]!;
}

/** Locale is a projection of the same edition, including its private facts and visibility choices. */
export function selectRefactorResumeView(doc: BetterMeDocument, locale: "zh" | "en"): ResumeView {
  const active = activeRefactorResumeView(doc);
  return {
    ...active,
    locale,
    ...(locale === "en" ? { profileVisibility: { ...active.profileVisibility, photo: false } } : {}),
  };
}
