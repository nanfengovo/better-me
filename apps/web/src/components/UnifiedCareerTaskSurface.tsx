import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { CareerTask } from "@better-me/agent-contracts";
import type { CareerTaskPanelProps } from "./CareerTaskPanel";
import { capturePrivateStorage } from "../lib/identity";
import { AgentSurface, useAgentSidebar } from "./AgentSidebar";

const LazyCareerTaskPanel = lazy(() => import("./CareerTaskPanel"));

function hasStoredCareerTask(workspaceKey: string): boolean {
  try {
    return Boolean(capturePrivateStorage().getItem(`career-task.v1:${encodeURIComponent(workspaceKey)}`));
  } catch {
    return false;
  }
}

/** One mounted observer/controller outside route and resume-page lifetimes. The Host owns execution. */
export function UnifiedCareerTaskSurface(props: Omit<CareerTaskPanelProps, "job" | "initialObjective" | "onTaskChange">) {
  const sidebar = useAgentSidebar();
  const setTaskState = sidebar?.setTaskState;
  const shouldActivateNow =
    !sidebar ||
    sidebar.open ||
    Boolean(sidebar.taskRequest) ||
    hasStoredCareerTask(props.workspaceKey);
  const [activated, setActivated] = useState(shouldActivateNow);

  useEffect(() => {
    if (shouldActivateNow && !activated) {
      setActivated(true);
    }
  }, [shouldActivateNow, activated]);

  const observe = useCallback(
    (task: CareerTask | undefined) => {
      setTaskState?.(task ? { id: task.id, status: task.status } : undefined);
    },
    [setTaskState],
  );

  if (!activated && !shouldActivateNow) return null;

  return (
    <AgentSurface name="task">
      <Suspense fallback={null}>
        <LazyCareerTaskPanel
          key={sidebar?.taskRequest?.inspect?.key}
          initialTaskId={sidebar?.taskRequest?.inspect?.id}
          initialRestoreSequence={sidebar?.taskRequest?.inspect?.restoreSequence}
          {...props}
          job={sidebar?.taskRequest?.job}
          initialObjective={sidebar?.taskRequest?.objective}
          initialFocus={sidebar?.taskRequest?.focus}
          onTaskChange={observe}
        />
      </Suspense>
    </AgentSurface>
  );
}
