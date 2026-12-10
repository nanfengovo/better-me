import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { LlmConfig } from "@better-me/core";
import { useAgentTaskRuntime } from "./agent-task-runtime";
import { getSelectedPetEffortForm, identifyBoundPetAgent, identifySelectedPetAgent, type PetAgentIdentity } from "./pet-agent-identity";
import { getEmptyPetTaskActivity, getPetTaskActivity, subscribePetTaskActivity } from "./pet-task-activity";

type PetAgentSignal = { agentIdentity?: PetAgentIdentity; followAgentAvailable: boolean };
const Context = createContext<PetAgentSignal>({ followAgentAvailable: false });

export function usePetAgentSignal() { return useContext(Context); }

export function PetAgentSignalProvider({ config, workspaceKey, children }: {
  config: LlmConfig;
  workspaceKey: string;
  children: ReactNode;
}) {
  const { runtime, preferredRuntimeId, error } = useAgentTaskRuntime(config);
  const observations = useSyncExternalStore(subscribePetTaskActivity, getPetTaskActivity, getEmptyPetTaskActivity);
  const picked = useMemo(() => identifySelectedPetAgent(runtime, preferredRuntimeId), [runtime, preferredRuntimeId]);
  const selectedEffort = getSelectedPetEffortForm(runtime, config);
  const value = useMemo<PetAgentSignal>(() => {
    const workspaceTasks = observations.filter(entry => entry.scopeKey === workspaceKey || entry.scopeKey.startsWith(`${workspaceKey}:session:`));
    workspaceTasks.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
    for (const task of workspaceTasks) {
      if (task.phase !== "running") continue;
      const active = identifyBoundPetAgent(task.binding);
      const effortForm = task.confirmedEffort === "max" ? "xhigh" : task.confirmedEffort ?? "default";
      if (active) return {
        agentIdentity: { ...active, effortForm, phase: "running" },
        followAgentAvailable: true,
      };
    }
    const latest = workspaceTasks[0];
    const attention = latest?.phase === "attention" && identifyBoundPetAgent(latest.binding);
    const matchesSelection = attention && attention.provider === picked?.provider && attention.model === picked?.model;
    return {
      followAgentAvailable: true,
      ...(picked ? { agentIdentity: { ...picked, effortForm: selectedEffort, phase: error || matchesSelection ? "attention" : "selected" } } : {}),
    };
  }, [error, observations, picked, selectedEffort, workspaceKey]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}
