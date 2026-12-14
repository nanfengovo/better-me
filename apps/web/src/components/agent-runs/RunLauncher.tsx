import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { Activity, ArrowUpRight, Box, Brain, Layers3 } from "lucide-react";
import type { LlmConfig } from "@better-me/core";
import { captureIdentityLease, identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { useUiPreferences } from "../../lib/ui-preferences";
import { emitShellEvent, useShellEvent, type BetterMeShellEventMap } from "../../lib/shell-bus";
import { getEmptyPetTaskActivity, getPetTaskActivity, subscribePetTaskActivity } from "../../lib/pet-task-activity";
import "./run-launcher.css";

export type RunDestination = BetterMeShellEventMap["betterme:inspect-agent"];
const loadBrowser = () => import("./RunBrowser");
const Browser = lazy(loadBrowser);

export function inspectAgent(destination: RunDestination = {}) {
  emitShellEvent("betterme:inspect-agent", destination);
}

export function RunLauncher({ placement = "inline", taskId, sequence, tab, coveMode, label }: RunDestination & {
  placement?: "inline" | "menu" | "side" | "context";
  label?: string;
}) {
  const { t } = useUiPreferences();
  const activity = useSyncExternalStore(subscribePetTaskActivity, getPetTaskActivity, getEmptyPetTaskActivity);
  const running = activity.filter(item => item.phase === "running");
  const focus = taskId ?? (placement === "menu" && running.length === 1 ? running[0]?.id : undefined);
  const name = label ?? (placement === "inline" ? t("查看轨迹", "Inspect run") : t("执行透视", "Agent runs"));
  return <button type="button" className={`bm-run-trigger is-${placement}`} data-running={running.length > 0}
    aria-label={name} title={name} aria-haspopup="dialog" onFocus={() => void loadBrowser()}
    onPointerEnter={() => void loadBrowser()} onClick={() => inspectAgent({ taskId: focus, sequence, tab, coveMode })}>
    {coveMode ? <Box size={14}/> : tab === "context" ? <Layers3 size={14}/> : <Activity size={15}/>}<span>{name}</span>
    {placement === "inline" && <ArrowUpRight size={12}/>}
    {(placement === "menu" || placement === "side") && !coveMode && running.length > 0 && <b>{running.length}</b>}
  </button>;
}

/** Direct 1-click launcher for the 3D Multi-Agent Office & Local Roundtable. */
export function CoveLauncher({ placement = "side", taskId, label }: {
  placement?: "inline" | "menu" | "side" | "context";
  taskId?: string;
  label?: string;
}) {
  const { t } = useUiPreferences();
  const name = label ?? t("3D 工位", "3D Cove");
  return (
    <button
      type="button"
      className={`bm-run-trigger is-${placement}`}
      aria-label={t("打开 3D 多 Agent 工位与本地圆桌", "Open 3D Multi-Agent Cove & Roundtable")}
      title={t("打开 3D 多 Agent 工位（漫游 · 串门 · 共屏 · 本地圆桌）", "Open 3D Multi-Agent Cove & Roundtable")}
      aria-haspopup="dialog"
      onFocus={() => void loadBrowser()}
      onPointerEnter={() => void loadBrowser()}
      onClick={() => inspectAgent(taskId ? { taskId, coveMode: "task" } : { coveMode: "roundtable" })}
    >
      <Box size={14} />
      <span>{name}</span>
    </button>
  );
}

/** Direct 1-click launcher for the Memory Nebula & Source Grounding Workbench. */
export function MemoryNebulaLauncher({ placement = "side", label }: {
  placement?: "inline" | "menu" | "side" | "context";
  label?: string;
}) {
  const { t } = useUiPreferences();
  const name = label ?? t("记忆星云", "Memory");
  return (
    <button
      type="button"
      className={`bm-run-trigger is-${placement}`}
      aria-label={t("打开记忆星云（本地四臂召回与原文溯源）", "Open Memory Nebula")}
      title={t("打开记忆星云（本地四臂召回 · 遗忘曲线 · 连回原文）", "Open Memory Nebula")}
      aria-haspopup="dialog"
      onClick={() => emitShellEvent("betterme:open-memory-network")}
    >
      <Brain size={14} />
      <span>{name}</span>
    </button>
  );
}

/** One owner-bound host survives workspace navigation, even while the Agent sidebar is closed. */
export function AgentRunHost({ config }: { config?: LlmConfig }) {
  const [request, setRequest] = useState<{ destination: RunDestination; owner: string; key: number }>();
  useShellEvent("betterme:inspect-agent", destination => {
    if (captureIdentityLease().ownerId) setRequest(previous => ({
      destination: destination ?? {}, owner: identityGenerationSnapshot(), key: (previous?.key ?? 0) + 1,
    }));
  });
  const principal = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  if (!request || principal !== request.owner) return null;
  return <Suspense fallback={<div className="bm-runs-wait" role="status"><Activity size={18}/></div>}>
    <Browser key={request.key} initial={request.destination} config={config} onDismiss={() => setRequest(undefined)}/>
  </Suspense>;
}
