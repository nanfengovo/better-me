import { useCallback, useEffect, useState, type RefObject } from "react";
import type { MapBucket } from "@better-me/opportunities";

// Delegate at the workspace boundary. Only mounted rows are touched, and hovering
// does not change search, move the camera, or rerender the job list.
export function useCardPreview(workspace: RefObject<HTMLElement | null>, cities?: readonly MapBucket[]) {
  const [highlightedJobId, highlight] = useState<string>();
  const onPreviewCities = useCallback((group?: readonly MapBucket[]) => {
    const jobs = new Set(group?.flatMap(city => city.jobIds));
    workspace.current?.querySelectorAll<HTMLElement>("[data-atlas-job]").forEach(row => {
      row.classList.toggle("is-map-preview", jobs.has(row.dataset.atlasJob ?? ""));
    });
  }, [workspace]);
  useEffect(() => {
    const root = workspace.current;
    if (!root) return;
    const id = (target: EventTarget | null) => target instanceof Element
      ? target.closest<HTMLElement>("[data-atlas-job]")?.dataset.atlasJob : undefined;
    function enter(event: MouseEvent | FocusEvent) {
      const next = id(event.target);
      if (next && next !== id(event.relatedTarget)) highlight(next);
    }
    function exit(event: MouseEvent | FocusEvent) {
      const current = id(event.target);
      if (current && current !== id(event.relatedTarget)) highlight(id(event.relatedTarget));
    }
    root.addEventListener("mouseover", enter);
    root.addEventListener("focusin", enter);
    root.addEventListener("mouseout", exit);
    root.addEventListener("focusout", exit);
    // Browser scroll events may arrive after mouseover/focusin. Reconcile once after a
    // list scroll settles, including when a virtual row has changed under a still pointer.
    let settling: ReturnType<typeof setTimeout> | undefined;
    function clear(event: Event) {
      if (!(event.target instanceof Element) || !event.target.matches(".atlas-results")) return;
      if (!settling) { onPreviewCities(); highlight(undefined); }
      clearTimeout(settling);
      settling = setTimeout(() => {
        settling = undefined;
        const row = root?.querySelector("[data-atlas-job]:hover") ??
          root?.querySelector("[data-atlas-job] :focus-visible");
        highlight(id(row ?? null));
      }, 100);
    }
    root.addEventListener("scroll", clear, true);
    return () => {
      root.removeEventListener("mouseover", enter);
      root.removeEventListener("focusin", enter);
      root.removeEventListener("mouseout", exit);
      root.removeEventListener("focusout", exit);
      root.removeEventListener("scroll", clear, true);
      clearTimeout(settling);
      onPreviewCities();
    };
  }, [workspace, onPreviewCities, cities]);
  return { highlightedJobId, onPreviewCities };
}
