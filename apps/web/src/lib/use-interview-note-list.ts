import { useEffect, useState, useSyncExternalStore } from "react";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "./identity";
import { observeInterviewActions, type InterviewActionNote } from "./interview-notes";

const empty: InterviewActionNote[] = [];

export function useInterviewNoteList(workspace: string | undefined, active = true) {
  const identity = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const [snapshot, setSnapshot] = useState<{ workspace: string; identity: string; notes: InterviewActionNote[] }>();
  useEffect(() => {
    if (!active || !workspace || !currentPrincipal()) return;
    const observer = observeInterviewActions(workspace, notes => {
      if (identityGenerationSnapshot() === identity) setSnapshot({ workspace, identity, notes });
    });
    const refresh = () => {
      if (identityGenerationSnapshot() !== identity) return;
      try {
        observer.refresh();
      } catch {
        // A locked note store must not suppress the ordinary interview queue.
        setSnapshot(undefined);
      }
    };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      observer.unsubscribe();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [workspace, identity, active]);
  return active && snapshot && snapshot.identity === identity && snapshot.workspace === workspace ? snapshot.notes : empty;
}
