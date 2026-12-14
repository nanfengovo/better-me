import { useEffect, useMemo, useState } from "react";
import type { useAgentTaskRuntime } from "../../lib/agent-task-runtime";
import { captureIdentityLease } from "../../lib/identity";
import { localInvestigationBinding, type InvestigationFolder } from "../../services/chat-investigation";

/** A pending selection is private to one composer, thread, identity generation and model. */
export function useChatInvestigation(workspaceKey: string, rootScopeKey: string, latestId: string | undefined,
  runtime: ReturnType<typeof useAgentTaskRuntime>) {
  const binding = useMemo(() => localInvestigationBinding(runtime.runtime, runtime.preferredRuntimeId),
    [runtime.runtime, runtime.preferredRuntimeId]);
  const { signal } = captureIdentityLease();
  const key = JSON.stringify([workspaceKey, rootScopeKey, latestId, binding?.id]);
  const [state, setState] = useState<{ key: string; signal: AbortSignal; selected: InvestigationFolder[]; allowComputation: boolean }>();
  const [opened, setOpened] = useState<string>();
  useEffect(() => {
    const reset = () => { setState(undefined); setOpened(undefined); };
    reset();
    signal.addEventListener("abort", reset, { once: true });
    return () => signal.removeEventListener("abort", reset);
  }, [key, signal]);
  const selected = state?.key === key && state.signal === signal && !signal.aborted && binding ? state.selected : [];
  return {
    key, workspaceKey, rootScopeKey, binding, selected, allowComputation: selected.length > 0 && state?.allowComputation === true, open: opened === key,
    show: () => setOpened(key),
    close: () => setOpened(undefined),
    clear: () => setState(undefined),
    select: (folders: InvestigationFolder[], allowComputation = false) => setState({ key, signal, selected: folders, allowComputation }),
  };
}
export type ChatInvestigationPicker = ReturnType<typeof useChatInvestigation>;
