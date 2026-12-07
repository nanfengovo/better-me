/** In-app navigation only. No authorization, model request or resume write is implied. */
export const OPEN_PROJECT_EVENT = "betterme:open-project-source";
export const SHOW_RESUME_EDITOR_EVENT = "betterme:show-resume-editor";
export const SHOW_RESUME_PREVIEW_EVENT = "betterme:show-resume-preview";
function dispatchWindowEvent(name: string, detail?: Record<string, unknown>) {
  if (typeof window === "undefined") return;
  const EventCtor = window.CustomEvent ?? CustomEvent;
  window.dispatchEvent(detail === undefined ? new EventCtor(name) : new EventCtor(name, { detail }));
}
export function showResumeEditor() { dispatchWindowEvent(SHOW_RESUME_EDITOR_EVENT); }
export function showResumePreview() { dispatchWindowEvent(SHOW_RESUME_PREVIEW_EVENT); }
export function openProjectSource(targetKey: string) {
  dispatchWindowEvent(OPEN_PROJECT_EVENT, { targetKey });
}
