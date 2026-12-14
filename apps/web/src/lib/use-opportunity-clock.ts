import { useEffect, useState } from "react";
import type { Opportunity } from "./opportunities";
import { practiceQuestions, type InterviewActionNote } from "./interview-notes";

/** Reclassify at local midnight and just after an appointment. The periodic
 * check also covers device clock or timezone changes while the app stays open. */
export function useOpportunityClock(jobs: Opportunity[], enabled = true, onWake?: () => void, notes?: InterviewActionNote[]) {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    if (!enabled) return;
    let boundary: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    function stopTimers() {
      clearInterval(timer);
      timer = undefined;
      clearTimeout(boundary);
      boundary = undefined;
    }
    function tick() {
      clearTimeout(boundary);
      boundary = undefined;
      const current = new Date();
      const epoch = current.getTime();
      setNow(current.toISOString());
      if (document.visibilityState === "hidden") return;
      let next = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1).getTime();
      const include = (at?: string) => {
        if (!at) return;
        const time = Date.parse(at.length === 10 ? at + "T00:00:00" : at);
        if (time >= epoch && time < next) next = time + 1;
      };
      for (const { application } of jobs) {
        include(application.nextActionAt);
        for (const round of application.interviews ?? []) if (!round.state) include(round.scheduledAt);
      }
      for (const note of notes ?? []) {
        for (const { plan } of practiceQuestions(note)) if (plan && !plan.resolvedAt) include(plan.dueAt);
      }
      boundary = setTimeout(tick, Math.max(1, next - epoch));
    }
    function startInterval() {
      if (document.visibilityState === "hidden") return;
      if (timer === undefined) timer = setInterval(tick, 30_000);
    }
    function wake() {
      if (document.visibilityState === "hidden") {
        stopTimers();
        return;
      }
      tick();
      startInterval();
      onWake?.();
    }
    tick();
    startInterval();
    window.addEventListener("focus", wake);
    window.addEventListener("pageshow", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      stopTimers();
      window.removeEventListener("focus", wake);
      window.removeEventListener("pageshow", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [jobs, enabled, onWake, notes]);
  return now;
}
