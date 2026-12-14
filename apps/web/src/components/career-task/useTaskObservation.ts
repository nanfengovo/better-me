import { taskAgUiInterruptId, type TaskAgUiProgress } from "@better-me/agent-contracts";
import { useEffect, useRef, useState, type RefObject } from "react";
import { type CareerTask } from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { CareerTaskError, type CareerTaskClient } from "../../services/career-task-client";
import { reason } from "./messages";
type Observation = {
  client: CareerTaskClient;
  pollIntervalMs: number;
  taskRef: RefObject<CareerTask | undefined>;
  adoptRef: RefObject<(next: CareerTask) => void>;
  setError: (message: string) => void;
  setUncertain: (value: boolean) => void;
};

/** Keep a single stream per live task. Reconcile its cursor with a durable read. */
export function useTaskObservation({ client, pollIntervalMs, taskRef, adoptRef, setError, setUncertain }: Observation) {
  const { t } = useUiPreferences();
  const task = taskRef.current;
  const [progress, setProgress] = useState<TaskAgUiProgress[]>([]);
  const [liveElapsed, setLiveElapsed] = useState<{ id: string; seconds: number }>();
  const observedId = task?.id,
    observedStatus = task?.status;
  const confirmedInterrupt = useRef<string | null>(null);
  useEffect(() => {
    if (!observedId || (observedStatus !== "running" && observedStatus !== "awaiting_answer")) return;
    const id = observedId,
      ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const next = await client.get(id, ctrl.signal);
      if (!ctrl.signal.aborted && taskRef.current?.id === id) adoptRef.current(next);
    };
    const tick = async () => {
      try {
        await read();
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setError(reason(e, t));
        setUncertain(true);
        // A stale client or invalid owner needs manual reconciliation, not a reconnect loop.
        if (e instanceof CareerTaskError && (e.code === "invalid_response" || (e.status && e.status < 500))) return;
      }
      if (!ctrl.signal.aborted && taskRef.current?.id === id && taskRef.current.status === "running") void observe();
    };
    const observe = async () => {
      try {
        await client.observe?.(
          id,
          ctrl.signal,
          async (state) => {
            if (ctrl.signal.aborted || taskRef.current?.id !== id) return;
            if (state.status === "running") {
              const seconds = Math.floor(state.usage.activeMs / 1000);
              setLiveElapsed((previous) => (previous?.id === id && previous.seconds === seconds ? previous : { id, seconds }));
            }
            if (state.status === "awaiting_answer")
              confirmedInterrupt.current = taskAgUiInterruptId({ id, revision: state.revision, status: state.status });
            if (
              state.status !== taskRef.current?.status ||
              state.cursor !== (taskRef.current?.events.at(-1)?.sequence ?? 0) ||
              state.revision !== taskRef.current?.revision
            )
              await read();
          },
          taskRef.current?.events.at(-1)?.sequence ?? 0,
          (item) => {
            if (ctrl.signal.aborted || taskRef.current?.id !== id) return;
            if (!item) {
              setProgress([]);
              return;
            }
            if (item.sequence <= (taskRef.current.events.at(-1)?.sequence ?? 0)) return;
            setProgress((old) => [...old, item].slice(-200));
          },
        );
      } catch {
        // The view can always reconcile against the durable task.
      }
      if (!ctrl.signal.aborted && taskRef.current?.status === "running") timer = setTimeout(tick, pollIntervalMs);
    };
    void observe();
    return () => {
      if (timer) clearTimeout(timer);
      ctrl.abort();
    };
  }, [observedId, observedStatus, client, pollIntervalMs, t, taskRef, adoptRef, setError, setUncertain]);
  function reconcileProgress(next: CareerTask) {
    setProgress((items) =>
      items.length ? items.filter((item) => item.taskId === next.id && item.sequence > (next.events.at(-1)?.sequence ?? 0)) : items,
    );
  }
  return { progress, liveElapsed, confirmedInterrupt, reconcileProgress };
}
