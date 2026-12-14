import { useEffect, useMemo, useRef, useState } from "react";
import { captureIdentityLease } from "../../lib/identity";
import { publicAssetUrl } from "../../lib/public-assets";
import { defaultTaskLedgerClient } from "../../services/agent-task-scope";
import { canPresent, coveActor, coveRoster, linkAliases, type CoveRoster } from "./cove-model";
import { CoveRoundtable } from "./CoveRoundtable";
import type { ViewProps } from "./NodeDetails";

type Props = Pick<ViewProps, "task" | "trace" | "t"> & {
  latest: boolean;
  atEnd: boolean;
  active?: boolean;
  initialRoundtable?: boolean;
};
type Group = { key: string; roster?: CoveRoster; failed?: boolean };

const TERMINAL_TASK_STATUSES = new Set<Props["task"]["status"]>(["completed", "failed", "revoked"]);

function isTerminalRosterState(roster: CoveRoster | undefined, taskStatus: Props["task"]["status"]): boolean {
  if (!roster || !TERMINAL_TASK_STATUSES.has(taskStatus)) return false;
  if (roster.fresher && roster.fresher.actor.status !== "done" && roster.fresher.actor.status !== "error") return false;
  return roster.peers.every(peer => peer.status === "done" || peer.status === "error");
}

export function CoveView(props: Props) {
  const { task, t, initialRoundtable } = props;
  const scope = JSON.stringify([task.ownerId, task.id]);
  const [room, setRoom] = useState<string | undefined>(() => (initialRoundtable && canPresent(task) ? scope : undefined));
  if (room && room !== scope) setRoom(undefined);
  if (room === scope && canPresent(task)) {
    return <CoveRoundtable t={t} owner={task.ownerId} close={() => setRoom(undefined)}/>;
  }
  return <TaskStage {...props} key={scope} enter={() => setRoom(scope)}/>;
}

function TaskStage({ task, trace, t, latest, atEnd, active = true, enter }: Props & { enter: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [group, setGroup] = useState<Group>();
  const [invalid, invalidate] = useState(false);
  const actor = useMemo(() => coveActor(task, trace, t, atEnd), [task, trace, t, atEnd]);
  const scope = !invalid && latest && canPresent(task) && task.rootLedger ? task.rootScopeKey : undefined;
  const language = t("zh", "en");
  const key = scope && JSON.stringify([task.ownerId, scope, task.rootLedger?.rootTaskId, task.id, language]);
  // Invalidate before a child can receive a stale snapshot, including when a
  // user scrubs away from live events and later jumps back to the latest.
  if (group && group.key !== key) setGroup(undefined);
  const enabled = !!group && group.key === key;
  const roster = enabled ? group.roster : undefined;
  const primary = roster?.fresher && roster.fresher.revision > task.revision ? roster.fresher.actor : actor;
  const snapshot = useMemo(() => ({
    type: "cove:snapshot",
    actors: primary ? [primary, ...(roster?.peers ?? [])] : [],
    active: primary ? roster?.active ?? 0 : -1,
    links: roster?.links ?? [],
  }), [primary, roster]);

  // The ledger is read-only. Only the explicit live group view polls it.
  // Serialize reads and stop when hidden, replaying, terminal, or switching identity.
  const current = useRef(task);
  current.current = task;
  const refreshRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!scope || !enabled || !key) return;
    const lease = captureIdentityLease();
    const controller = new AbortController();
    const alias = linkAliases();
    let timer: number | undefined;
    let pending = false;
    let settled = false;
    function stop() {
      refreshRef.current = undefined;
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    }
    function reset() {
      stop();
      invalidate(true);
    }
    const commit = (next: Group) => setGroup(old => old?.key === key && JSON.stringify(old) !== JSON.stringify(next) ? next : old);
    async function refresh() {
      if (!scope || !key || pending || controller.signal.aborted || document.visibilityState === "hidden") return;
      pending = true;
      settled = false;
      try {
        const ledger = await defaultTaskLedgerClient.read(scope, controller.signal);
        if (controller.signal.aborted) return;
        const roster = coveRoster(current.current, ledger?.members ?? [], t, alias);
        // An authoritative response with no eligible owner/root/selection
        // must also clear the old selected actor, not only the peers.
        if (!roster) {
          settled = true;
          invalidate(true);
          stop();
          return;
        }
        settled = isTerminalRosterState(roster, current.current.status);
        commit({ key, roster });
      } catch {
        if (!controller.signal.aborted) commit({ key, failed: true });
      } finally {
        pending = false;
        if (!controller.signal.aborted && !document.hidden && !settled) timer = window.setTimeout(refresh, 5000);
      }
    }
    function visibility() {
      window.clearTimeout(timer);
      if (!document.hidden) void refresh();
    }
    if (lease.signal.aborted || lease.ownerId !== current.current.ownerId) {
      reset();
      return;
    }
    refreshRef.current = () => {
      window.clearTimeout(timer);
      settled = false;
      void refresh();
    };
    lease.signal.addEventListener("abort", reset, { once: true });
    document.addEventListener("visibilitychange", visibility);
    void refresh();
    return () => {
      stop();
      lease.signal.removeEventListener("abort", reset);
    };
  }, [scope, enabled, key, t]);

  const lastRevisionTriggerRef = useRef<{ key: string | undefined; revision: number }>({ key, revision: task.revision });
  useEffect(() => {
    const prev = lastRevisionTriggerRef.current;
    lastRevisionTriggerRef.current = { key, revision: task.revision };
    if (prev.key === key && prev.revision !== task.revision && enabled) {
      refreshRef.current?.();
    }
  }, [key, task.revision, enabled]);

  const lastVisibleRef = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const origin = window.location.origin;
    const child = frame.current?.contentWindow;
    if (!child || origin === "null") return;
    const isVisible = () => active && !document.hidden;
    const postVisibility = (visible: boolean) => {
      lastVisibleRef.current = visible;
      child.postMessage({ type: "cove:visibility", visible }, origin);
    };
    const initialVisible = isVisible();
    if (lastVisibleRef.current === undefined) {
      lastVisibleRef.current = initialVisible;
      if (!initialVisible) postVisibility(false);
    } else if (lastVisibleRef.current !== initialVisible) {
      postVisibility(initialVisible);
    }
    const onVisibility = () => {
      const visible = isVisible();
      if (lastVisibleRef.current !== visible) postVisibility(visible);
    };
    const onReady = (e: MessageEvent) => {
      if (e.source === child && e.origin === origin && e.data?.type === "cove:ready") {
        const visible = isVisible();
        lastVisibleRef.current = visible;
        if (!visible) postVisibility(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("message", onReady);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("message", onReady);
    };
  }, [active]);

  useEffect(() => {
    const origin = window.location.origin;
    const child = frame.current?.contentWindow;
    if (!child || origin === "null") return;
    const send = () => child.postMessage(snapshot, origin);
    const ready = (e: MessageEvent) => {
      if (e.source === child && e.origin === origin && e.data?.type === "cove:ready") send();
    };
    window.addEventListener("message", ready);
    send();
    return () => window.removeEventListener("message", ready);
  }, [snapshot]);

  if (!actor || invalid) return <p className="ai-sub">{t("当前任务暂无可展示的执行记录。", "No execution events available.")}</p>;
  return <>
    <div className="ai-cove-group">
      {key && <button type="button" aria-pressed={enabled} onClick={() => setGroup(enabled ? undefined : { key })}>{t("同组任务", "Task group")}</button>}
      <button type="button" onClick={enter}>{t("本地圆桌", "Local roundtable")}</button>
      {enabled && <span role="status">{group.failed ? t("同组记录暂不可用，将自动重试", "Group unavailable. Retrying…")
        : !roster ? t("正在读取…", "Loading…") : roster.peers.length
          ? t(`同步中 · ${roster.peers.length + 1}/${roster.total} 个任务 · ${roster.links.length} 次交接`, `Live · ${roster.peers.length + 1}/${roster.total} tasks · ${roster.links.length} handoffs`)
          : t("同步中 · 暂无其他任务", "Live · no other tasks")}</span>}
    </div>
    <iframe ref={frame} className="ai-cove-frame" loading="lazy" referrerPolicy="no-referrer"
      src={publicAssetUrl("agent-cove/index.html") + (language === "en" ? "?lang=en" : "")} title={t("3D 执行工位", "3D task desk")}/>
  </>;
}
