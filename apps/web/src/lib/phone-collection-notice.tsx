import {
  createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode,
} from "react";
import { projectPhoneCollectionAgUi, type TaskAgUiProjection } from "@better-me/agent-contracts";
import type { CompanionPhoneNotice } from "./agent-companion-bridge";
import type { PhoneCollectSessionState } from "../services/phone-use-client";
import { identityGenerationSnapshot, privateStorage, subscribeIdentityChange } from "./identity";
import { useUiPreferences } from "./ui-preferences";

export type PhoneCollectionNotice = CompanionPhoneNotice & { reveal: (sessionId: string) => void };
type Request = { sessionId: string; identity: string; reveal: boolean };
type Panel = {
  request: Request | null;
  consumed: (request: Request) => void;
  display: (session: PhoneCollectSessionState | null) => void;
};
const NoticeContext = createContext<PhoneCollectionNotice | null>(null);
const PanelContext = createContext<Panel | null>(null);
const listeners = new Set<(request: Request) => void>();
// A paused run changes only on an explicit command (possibly in a different window).
export const PAUSED_COLLECTION_REFRESH_MS = 30_000;
const seenKey = "phoneCollection:lastSeen";

function notify(sessionId: string, reveal: boolean) {
  if (!sessionId.trim()) return;
  const request = { sessionId, identity: identityGenerationSnapshot(), reveal };
  for (const listener of listeners) listener(request);
}

export function trackPhoneCollection(sessionId: string) { notify(sessionId, false); }
export function revealPhoneCollection(sessionId: string) { notify(sessionId, true); }
export function usePhoneCollectionPanel() { return useContext(PanelContext); }
export function usePhoneCollectionNotice() { return useContext(NoticeContext); }

function receipt(session: PhoneCollectSessionState) {
  return [session.sessionId, session.status, session.criteriaVersion ?? 1,
    session.jobs.length, session.reviewedJobs?.length ?? 0].join("/");
}

export function PhoneCollectionNoticeProvider({ children }: { children: ReactNode }) {
  const identity = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);

  const { t } = useUiPreferences();
  const [tracked, track] = useState<Request | null>(null);
  const [request, setRequest] = useState<Request | null>(null);
  const [displayed, display] = useState<PhoneCollectSessionState | null>(null);
  const [notice, publish] = useState<PhoneCollectionNotice | null>(null);
  const panel = useMemo<Panel>(() => ({
    request, display, consumed: target => setRequest(current => current === target ? null : current),
  }), [request]);
  const visibleId = displayed?.sessionId;
  useLayoutEffect(() => subscribeIdentityChange(() => {
    track(null);
    setRequest(null);
    display(null);
    publish(null);
  }), []);

  useEffect(() => {
    const receive = (next: Request) => {
      if (next.identity !== identity) return;
      if (next.reveal) setRequest(next);
      else {
        publish(null);
        track(next);
      }
    };
    listeners.add(receive);
    return () => { listeners.delete(receive); };
  }, [identity]);

  useEffect(() => {
    if (!displayed || displayed.status === "running" || displayed.status === "paused_for_human" || identityGenerationSnapshot() !== identity) return;
    try { privateStorage.setItem(seenKey, receipt(displayed)); } catch { /* Storage may be disabled. */ }
  }, [displayed, identity]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const current = () => !signal.aborted && identity === identityGenerationSnapshot();
    // The Host owns execution. This subscription is alive even when the mirror
    // and drawer have never mounted. Only fetch full results on a state change.
    async function observe() {
      const { getPhoneCollectionStatus, observePhoneCollection, formatPhoneUseErrorMessage } =
        await import("../services/phone-use-client");
      if (!current()) return;
      const session = await getPhoneCollectionStatus(tracked?.sessionId, signal);
      if (!current()) return;
      if (!session || session.status === "idle" || session.sessionId === visibleId
        || (tracked && session.sessionId !== tracked.sessionId)) {
        publish(null);
        return;
      }
      const { sessionId, maxJobs } = session;
      const update = (progress: TaskAgUiProjection) => {
        const counts = progress.phoneCollection;
        if (!current() || !counts || progress.taskId !== sessionId) return;
        const show = (label: string, detail?: string) => publish({
          sessionId, label, detail, reveal: revealPhoneCollection,
          tone: progress.status === "running" && !counts.waitingForLock ? "running" : "attention",
        });
        const tally = t(`符合 ${counts.matched} / ${maxJobs}`, `Matched ${counts.matched} / ${maxJobs}`);
        if (counts.waitingForLock && progress.status === "running") {
          show(t("等待 iPhone 锁屏", "Waiting for iPhone lock"), tally);
        } else if (progress.status === "running") {
          show(t("手机查岗进行中", "Phone search running"),
            t(`已核验 ${counts.scanned} · ${tally}`, `Checked ${counts.scanned} · ${tally}`));
        } else if (progress.action === "resume") {
          show(t("手机查岗待接管", "Phone search needs attention"), session.pauseMessage || tally);
        } else {
          try {
            if (privateStorage.getItem(seenKey) === receipt(session)) return publish(null);
          } catch { /* Still surface the result without persistent acknowledgement. */ }
          if (progress.status === "failed" && !counts.reviewable) {
            show(t("手机查岗中断", "Phone search interrupted"),
              formatPhoneUseErrorMessage(session.error, t, t("点击查看中断原因", "View the interruption")));
          } else if (counts.reviewable) {
            show(t(`${counts.reviewable} 条岗位待审阅`, counts.reviewable === 1 ? "Review 1 job" : `Review ${counts.reviewable} jobs`),
              progress.status === "failed" ? t("采集中断，已保留结果", "Interrupted, results retained") : tally);
          } else if (session.status === "completed") {
            show(t("查岗结束，暂无符合岗位", "No matching jobs"), tally);
          } else publish(null);
        }
      };
      update(projectPhoneCollectionAgUi(session));
      if (session.status === "running") {
        let terminal = false;
        await observePhoneCollection(sessionId, signal, async progress => {
          if (progress.status === "running") update(progress);
          else terminal = true;
        });
        // Resolve the exact run after a terminal event. Back off on an unexpected EOF.
        if (!current()) return;
        if (terminal) track({ identity, sessionId, reveal: false });
        else timer = setTimeout(refresh, 1500);
      } else if (session.status === "paused_for_human") {
        timer = setTimeout(refresh, PAUSED_COLLECTION_REFRESH_MS);
      }
    }
    function refresh() {
      void observe().catch(() => {
        if (current()) timer = setTimeout(refresh, 2500);
      });
    }
    if (tracked && (tracked.identity !== identity || visibleId === tracked.sessionId)) publish(null);
    else refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [identity, t, tracked, visibleId]);

  return <PanelContext.Provider value={panel}>
    <NoticeContext.Provider value={notice}>{children}</NoticeContext.Provider>
  </PanelContext.Provider>;
}
