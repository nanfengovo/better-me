import { useEffect, useMemo, useState } from "react";
import type { useAgentTaskRuntime } from "../../lib/agent-task-runtime";
import { captureIdentityLease } from "../../lib/identity";
import { investigationBinding, type InvestigationFolder } from "../../services/chat-investigation";

/** A pending selection is private to one composer, thread, identity generation and model. */
export function useChatInvestigation(workspaceKey: string, rootScopeKey: string, latestId: string | undefined,
  runtime: ReturnType<typeof useAgentTaskRuntime>) {
  const binding = useMemo(() => investigationBinding(runtime.runtime, runtime.preferredRuntimeId),
    [runtime.runtime, runtime.preferredRuntimeId]);
  const isExternalModel = Boolean(binding && binding.location !== "local");
  const { signal } = captureIdentityLease();
  const key = JSON.stringify([workspaceKey, rootScopeKey, latestId, binding?.id]);
  const [state, setState] = useState<{
    key: string;
    signal: AbortSignal;
    selected: InvestigationFolder[];
    allowComputation: boolean;
    allowExternalModel: boolean;
  }>();
  const [opened, setOpened] = useState<string>();
  useEffect(() => {
    const reset = () => { setState(undefined); setOpened(undefined); };
    reset();
    signal.addEventListener("abort", reset, { once: true });
    return () => signal.removeEventListener("abort", reset);
  }, [key, signal]);
  const activeState = state?.key === key && state.signal === signal && !signal.aborted && binding ? state : undefined;
  const selected = activeState?.selected ?? [];
  return {
    key,
    workspaceKey,
    rootScopeKey,
    binding,
    isExternalModel,
    selected,
    allowComputation: selected.length > 0 && activeState?.allowComputation === true,
    allowExternalModel: selected.length > 0 && isExternalModel && activeState?.allowExternalModel === true,
    open: opened === key,
    show: () => setOpened(key),
    close: () => setOpened(undefined),
    clear: () => setState(undefined),
    select: (folders: InvestigationFolder[], allowComputation = false, allowExternalModel = false) =>
      setState({ key, signal, selected: folders, allowComputation, allowExternalModel }),
  };
}
export type ChatInvestigationPicker = ReturnType<typeof useChatInvestigation>;
