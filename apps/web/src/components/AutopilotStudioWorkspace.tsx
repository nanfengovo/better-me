import { lazy, Suspense, startTransition, useEffect, useRef, useState } from "react";
import type { FactBase, ProjectedResume, LlmConfig } from "@better-me/core";
import useSWR from "swr";
import type { InstalledMicroApp } from "../lib/micro-app-registry";
import { toggleStarHudSession } from "../lib/star-hud-bridge";
import { readOpportunityLibrary, type Opportunity } from "../lib/opportunities";
import { useUiPreferences } from "../lib/ui-preferences";
import { currentPrincipal } from "../lib/identity";
import { MicroAppPermissionModal } from "./MicroAppPermissionModal";
import {
  EMPTY_AUTOPILOT_TELEMETRY,
  fetchAutopilotKernelTelemetry,
  type AutopilotKernelTelemetry,
} from "./autopilot/autopilot-telemetry";
import {
  Play,
  Pause,
  Palette,
  SkipForward,
  SkipBack,
  Terminal,
  RotateCw,
  Orbit,
  Eye,
  Layers,
  Sun,
  Moon,
  Sliders,
  Mic,
  Maximize2,
  Minimize2,
  X,
} from "lucide-react";
import { openSystemSettings } from "../lib/settings-navigation";
import { isStaticPublicPreview } from "../lib/runtime-mode";
import { StudioRuntimeIcon } from "./StudioRuntimeIcon";
import "./autopilot-studio.css";
import { AGENT_KERNELS, type AgentKernelConfig } from "./autopilot/AutopilotAgentSprites";
import { STUDIO_20_NODES, type StudioNode } from "./autopilot/autopilot-nodes";
import type { JobPipelineItem } from "./autopilot/CyberJobCard3D";
import { stageLabel } from "./autopilot/autopilot-pipeline-mappers";
import { AutopilotRingNodes } from "./autopilot/AutopilotRingNodes";
import { AutopilotFlowView } from "./autopilot/AutopilotFlowView";
import { AutopilotNodePanels } from "./autopilot/AutopilotNodePanels";
import { AutopilotVault3DView } from "./autopilot/AutopilotVault3DView";
import { useAutopilotStudioState } from "./autopilot/useAutopilotStudioState";

export {
  AGENT_KERNELS,
  type AgentKernelConfig,
  STUDIO_20_NODES,
  type StudioNode,
  type JobPipelineItem,
};

const EMPTY_OPPORTUNITIES: Opportunity[] = [];
const DesignStudio = lazy(() => import("./design-studio/DesignStudio").then(m => ({default:m.DesignStudio})));

export type AutopilotStudioWorkspaceProps = {
  active?: boolean;
  llmConfig?: LlmConfig;
  factBase?: FactBase;
  resume?: ProjectedResume;
  projectedResume?: ProjectedResume;
  targetQuery?: string;
  initialOpportunityId?: string;
  onOpenMicroApp?: (app: InstalledMicroApp) => void;
  onOpenOpportunity?: (id: string) => void;
  onOpenOpportunitySources?: () => void;
  onAnalyzeOpportunity?: (job: Opportunity) => void;
  onOpenApp?: (appId: string) => void;
  onNavigateToDraft?: () => void;
  onClose?: () => void;
};

export function AutopilotStudioWorkspace(props: AutopilotStudioWorkspaceProps) {
  const [designStudioOpen,setDesignStudioOpen]=useState(false);
  const workspaceActive=props.active??true;
  const active = workspaceActive&&!designStudioOpen;
  const {t}=useUiPreferences();
  const ownerId = currentPrincipal()?.id;
  const libraryKey = ownerId ? ["studio:opportunity-library", ownerId] : "studio:opportunity-library";
  // Retain the current owner's snapshot while hidden instead of toggling
  // through empty jobs and rebuilding the entire visible workbench.
  const isPaused = () => !active;
  const { data: libraryState, mutate } = useSWR(libraryKey, () => readOpportunityLibrary(), {
    refreshInterval: active ? 5_000 : 0,
    isPaused,
  });
  const staticPreview = isStaticPublicPreview();
  const { data: kernelTelemetry, mutate: mutateTelemetry } = useSWR(
    ownerId && !staticPreview ? ["studio:kernel-telemetry", ownerId] : null,
    ([, summaryOwner]) => fetchAutopilotKernelTelemetry(summaryOwner),
    { refreshInterval: active ? 8_000 : 0, isPaused },
  );
  const wasHidden = useRef(false);
  useEffect(() => {
    if (!active) {
      wasHidden.current = true;
      return;
    }
    const sync = () => { void mutate(); void mutateTelemetry(); };
    // A return should restore controls on the cached render, not compete
    // with refresh work on the same frame. A quick switch cancels the refresh.
    const resumeRefresh = wasHidden.current ? window.setTimeout(sync, 200) : undefined;
    wasHidden.current = false;
    window.addEventListener("betterme:opportunities-updated", sync);
    window.addEventListener("storage", sync);
    return () => {
      if (resumeRefresh !== undefined) window.clearTimeout(resumeRefresh);
      window.removeEventListener("betterme:opportunities-updated", sync);
      window.removeEventListener("storage", sync);
    };
  }, [active, mutate, mutateTelemetry]);
  const jobs = libraryState?.library?.jobs ?? EMPTY_OPPORTUNITIES;
  return (
    <>
    <div style={{display:designStudioOpen?"none":"contents"}} hidden={designStudioOpen}>
    <AutopilotWorkbenchPrototype
      {...props}
      onOpenDesignStudio={()=>setDesignStudioOpen(true)}
      active={active}
      opportunities={jobs}
      loadingOpportunities={!libraryState}
      opportunityError={libraryState?.error}
      kernelTelemetry={kernelTelemetry}
      onRefreshOpportunities={active ? () => { void mutate(); void mutateTelemetry(); } : undefined}
    />
    </div>
    {designStudioOpen&&<Suspense fallback={<div role="status">{t("正在打开设计工作室…","Opening Design Studio…")}</div>}><DesignStudio active={workspaceActive} onClose={()=>setDesignStudioOpen(false)}/></Suspense>}
    </>
  );
}

export function AutopilotWorkbenchPrototype({
  active = true,
  llmConfig,
  factBase,
  resume,
  projectedResume,
  targetQuery: _targetQuery = "",
  initialOpportunityId,
  opportunities = EMPTY_OPPORTUNITIES,
  loadingOpportunities = false,
  opportunityError = "",
  kernelTelemetry = EMPTY_AUTOPILOT_TELEMETRY,
  onRefreshOpportunities,
  onOpenDesignStudio,
  onOpenMicroApp,
  onOpenOpportunity,
  onOpenOpportunitySources,
  onAnalyzeOpportunity,
  onOpenApp: _onOpenApp,
  onNavigateToDraft: _onNavigateToDraft,
  onClose: _onClose,
}: AutopilotStudioWorkspaceProps & {
  opportunities?: Opportunity[];
  loadingOpportunities?: boolean;
  opportunityError?: string;
  kernelTelemetry?: AutopilotKernelTelemetry;
  onRefreshOpportunities?: () => void;
  onOpenDesignStudio?: () => void;
}) {
  const { locale, theme, setTheme, t } = useUiPreferences();
  const isHappyDom = typeof navigator !== "undefined" && /HappyDOM/i.test(navigator.userAgent || "");
  const [ringAwake, setRingAwake] = useState(() => isHappyDom || typeof window === "undefined");
  useEffect(() => {
    if (!active || ringAwake || isHappyDom || typeof window === "undefined") return;
    const raf = window.requestAnimationFrame(() => {
      startTransition(() => setRingAwake(true));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [active, ringAwake, isHappyDom]);
  const st = useAutopilotStudioState({
    active,
    locale,
    t,
    llmConfig,
    factBase,
    resume,
    projectedResume,
    initialOpportunityId,
    opportunities,
    kernelTelemetry,
    onOpenMicroApp,
  });

  const { resolvedAgent, activeJob, activeNode, jobs } = st;
  const runtimeName = resolvedAgent.cardName;
  const runtimeStatus = resolvedAgent.statusLabel;
  const runtimeReady = resolvedAgent.ready;
  const currentAgent: AgentKernelConfig = resolvedAgent.kernel;
  const agentTextColor = theme === "light" ? (resolvedAgent.lightAccentHex || "#925509") : currentAgent.primaryHex;
  const activeJobStageLabel = activeJob ? stageLabel(activeJob.stage3D, t) : "";

  const handleOpen3DVault = () => {
    st.setWorkspaceMode("space3d");
    st.triggerToast(
      t(`✦ 已切换至 3D 机会金库 (${jobs.length})`, `Switched to 3D opportunity vault (${jobs.length})`),
      t("仅展示本地机会库已保存的真实岗位与当前状态。", "Showing only real saved opportunities and current stages from your local library."),
    );
  };

  // The KeepAliveSlot controls immediate visibility; active pauses effects
  // without tearing down the 20-node DOM on each switch.
  return (
    <div
      style={{
        backgroundColor: "var(--ap-tone-28)",
        backgroundImage: `
          ${currentAgent.ambientBg},
          radial-gradient(${"var(--ap-tone-29)"} 1px, transparent 0),
          linear-gradient(to right, ${"var(--ap-tone-30)"} 1px, transparent 1px),
          linear-gradient(to bottom, ${"var(--ap-tone-30)"} 1px, transparent 1px)
        `,
        backgroundSize: "100% 100%, 16px 16px, 64px 64px, 64px 64px",
      }}
      data-theme={theme}
      className={`studio-workshop relative w-full h-full min-h-0 overflow-hidden flex flex-col justify-between select-none font-sans ${theme === "light" ? "text-slate-900" : "text-slate-100"}`}
    >
      {st.toast && (
        <div
          style={{ borderColor: currentAgent.primaryHex, boxShadow: `0 16px 40px -8px rgba(0,0,0,0.85), 0 0 28px ${currentAgent.glowRgba}` }}
          className="fixed bottom-16 left-1/2 -translate-x-1/2 z-[130] w-96 max-w-[calc(100vw-32px)] p-3.5 rounded-2xl bg-[#0A101A]/95 border backdrop-blur-2xl flex items-start gap-3 animate-in fade-in slide-in-from-bottom-2 duration-200"
        >
          <div className="p-1.5 rounded-xl bg-white/[0.04] border border-white/10 shrink-0"><StudioRuntimeIcon agentId={currentAgent.id} className="w-8 h-7" /></div>
          <div className="font-mono text-xs leading-relaxed min-w-0 flex-1">
            <div style={{ color: currentAgent.primaryHex }} className="font-bold">{st.toast.title}</div>
            <div className="text-slate-300 mt-0.5 font-sans text-[11.5px]">{st.toast.desc}</div>
          </div>
          <button type="button" aria-label={t("关闭提示", "Dismiss notification")} onClick={() => st.setToast(null)} className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-[color,background-color,transform] duration-150 active:scale-[0.97] shrink-0"><X size={14} /></button>
        </div>
      )}

      <header className="studio-topbar relative z-30 px-4 pt-2 pb-1 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div style={{ backgroundColor: "var(--ap-tone-31)", borderColor: "var(--ap-tone-32)" }} title={st.operatorName} className={`studio-operator h-9 px-2.5 rounded-full border flex items-center gap-2 shrink-0 backdrop-blur-md ${theme === "light" ? "shadow-[0_1px_3px_rgba(15,23,42,0.05),inset_0_1px_0_rgba(255,255,255,0.95)]" : "shadow-[0_4px_14px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.1)]"}`}>
            <div style={{ borderColor: currentAgent.primaryHex }} className="w-6 h-6 rounded-full bg-[#0B121D] border-[1.5px] flex items-center justify-center relative shrink-0">
              <span className="font-sans font-bold text-[10.5px] text-white leading-none">{/[\u4e00-\u9fff]/.test(st.operatorName.slice(0, 1)) ? st.operatorName.slice(0, 1) : st.operatorName.slice(0, 2).toUpperCase()}</span>
              <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 ring-[1.5px] ring-[#0B121D]" />
            </div>
            <div className="flex items-center gap-1.5 min-w-0">
              <span className={`studio-operator-name text-[12px] font-semibold tracking-[-0.01em] whitespace-nowrap ${theme === "light" ? "text-slate-900" : "text-white"}`}>{st.operatorName}</span>
              <span className={`hidden 2xl:inline text-[11px] truncate max-w-[140px] ${theme === "light" ? "text-slate-500" : "text-slate-400"}`}>· {st.operatorRole}</span>
              <span className={`px-1.5 py-[1px] rounded-full border text-[9.5px] font-mono font-semibold tabular-nums whitespace-nowrap ${theme === "light" ? "bg-emerald-50 text-emerald-700 border-emerald-200/90" : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"}`}>FactBase {st.claimCount}</span>
            </div>
          </div>

          <span className={`hidden xl:block w-px h-4 shrink-0 ${theme === "light" ? "bg-slate-300/70" : "bg-white/12"}`} aria-hidden="true" />

          <div className="studio-topbar-title flex items-center gap-2 min-w-0">
            <h1 className={`text-[13px] font-semibold tracking-[-0.015em] truncate whitespace-nowrap m-0 ${theme === "light" ? "text-slate-900" : "text-slate-100"}`}>{t("求职全链路自动化工坊", "End-to-end job-search automation studio")}</h1>
            <span className={`studio-topbar-status hidden xl:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap border ${runtimeReady ? (theme === "light" ? "bg-white/80 border-slate-200/90 text-slate-600" : "bg-white/[0.05] border-white/10 text-slate-300") : theme === "light" ? "bg-amber-50/90 border-amber-200 text-amber-800" : "bg-amber-500/10 border-amber-400/25 text-amber-300"}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${runtimeReady ? "bg-emerald-500" : "bg-amber-400"}`} />
              <span>{runtimeReady ? t("本机就绪", "Local ready") : runtimeStatus}</span>
            </span>
          </div>
        </div>

        <div className="studio-topbar-actions flex items-center gap-1.5 shrink-0">
          <div className={`studio-topbar-queue flex items-center gap-1 h-9 px-1 rounded-full border backdrop-blur-md ${theme === "light" ? "bg-white/86 border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)]" : "bg-[#121A26]/90 border-white/12"}`}>
            {jobs.length > 0 ? (
              jobs.slice(0, 3).map((j) => (
                <button key={j.id} type="button" data-queue-job-id={j.id} onClick={() => { st.setActiveJobId(j.id); st.triggerToast(t(`✦ 目标切换：${j.company}`, `Target switched: ${j.company}`), t(`岗位「${j.role}」已载入控制台`, `${j.role} loaded into console`)); }} className={`studio-topbar-queue-item h-7 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors ${activeJob?.id === j.id ? (theme === "light" ? "bg-slate-900 text-white font-semibold" : "bg-white/16 text-white font-semibold") : theme === "light" ? "text-slate-600 hover:text-slate-900 hover:bg-slate-100" : "text-slate-400 hover:text-slate-100 hover:bg-white/8"}`}>
                  {j.shortName}
                </button>
              ))
            ) : (
              <span className={`studio-topbar-queue-empty px-2 text-[11px] whitespace-nowrap ${theme === "light" ? "text-slate-500" : "text-slate-400"}`}>{t("未接入真实岗位", "No real jobs yet")}</span>
            )}
            {onOpenOpportunitySources && (
              <button type="button" onClick={onOpenOpportunitySources} className="studio-topbar-connect-btn h-7 px-3 rounded-full text-[11.5px] font-semibold bg-[#0B74DE] text-white hover:bg-[#0964C2] shadow-[0_1px_4px_rgba(11,116,222,0.28)] whitespace-nowrap transition-[transform,background-color] duration-150 active:scale-[0.97]">
                {t("接入真实岗位", "Connect real opportunities")}
              </button>
            )}
          </div>

          <div className={`studio-live-summary hidden md:flex items-center gap-1.5 h-9 px-3 rounded-full border font-mono text-[10.5px] tabular-nums whitespace-nowrap shrink-0 backdrop-blur-md ${theme === "light" ? "bg-white/82 border-slate-200/90 text-slate-600 shadow-[0_1px_3px_rgba(15,23,42,0.04)]" : "bg-[#121A26]/90 border-white/12 text-slate-300"}`} aria-label={t("真实数据概览", "Real data summary")} title={t(`${jobs.length} 岗位（${st.sourcedJobsCount} 带来源）· FactBase ${st.claimCount} 条要点`, `${jobs.length} jobs (${st.sourcedJobsCount} sourced) · ${st.claimCount} FactBase claims`)}>
            <span className="flex items-center gap-1.5 shrink-0">
              <span className={`w-1.5 h-1.5 rounded-full ${jobs.length > 0 ? "bg-emerald-500" : "bg-slate-400"}`} />
              <span className="font-semibold">{jobs.length}{t(" 岗", " jobs")}</span>
            </span>
            {st.sourcedJobsCount > 0 && (<><span className="opacity-30">·</span><span className={`${theme === "light" ? "text-amber-700" : "text-amber-300"} font-semibold`}>{st.sourcedJobsCount}{t(" 溯源", " src")}</span></>)}
            {kernelTelemetry.authenticated && (<><span className="opacity-30">·</span><span className={`${theme === "light" ? "text-emerald-700" : "text-emerald-300"} font-semibold`}>{t(`${kernelTelemetry.totalTasks} 任务`, `${kernelTelemetry.totalTasks} tasks`)}</span></>)}
            <span className="sr-only">{t(`事实库要点${st.claimCount}`, `Fact-base claims ${st.claimCount}`)}</span>
          </div>

          {onRefreshOpportunities && (
            <button type="button" onClick={onRefreshOpportunities} aria-label={t("刷新数据", "Refresh")} title={t("刷新真实机会与任务状态", "Refresh opportunities & kernel telemetry")} className="studio-header-btn h-9 w-9 rounded-full border flex items-center justify-center shrink-0 backdrop-blur-md">
              <RotateCw className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            </button>
          )}
          {onOpenDesignStudio&&<button type="button" data-testid="open-design-studio" aria-label={t("打开设计工作室","Open Design Studio")} title={t("浏览组件、编辑设计主题","Browse components and edit design themes")} onClick={onOpenDesignStudio} className="studio-header-btn h-9 px-3 rounded-full border flex items-center gap-1.5 font-sans text-[11.5px] font-semibold whitespace-nowrap shrink-0"><Palette className="w-3.5 h-3.5"/><span>{t("设计","Design Studio")}</span></button>}
          <button type="button" onClick={() => openSystemSettings("tools")} className="studio-header-btn h-9 px-3 rounded-full border flex items-center gap-1.5 font-sans text-[11.5px] font-semibold whitespace-nowrap shrink-0 backdrop-blur-md" title={t("在系统设置中配置模型与工具", "Configure models and tools in System settings")}>
            <Sliders className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
            <span>{t("设置", "Settings")}</span>
          </button>
          <button type="button" onClick={() => setTheme(theme === "light" ? "dark" : "light")} className="studio-header-btn studio-header-icon-btn h-9 w-9 rounded-full border flex items-center justify-center shrink-0 backdrop-blur-md" title={theme === "light" ? t("切换深色模式", "Switch to dark mode") : t("切换浅色模式", "Switch to light mode")}>
            {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
        </div>
      </header>

      <section aria-label={t("工坊主视图", "Studio stage")} className="studio-stage relative z-10 flex-1 min-h-0 w-full px-3 pt-1.5 pb-1 flex items-center justify-center">
        {st.workspaceMode === "studio" && (
          <div className="studio-ring-grid relative w-full h-full max-w-[2560px] grid grid-cols-6 grid-rows-6 gap-2">
            {ringAwake && (
              <AutopilotRingNodes
                active={active}
                theme={theme}
                t={t}
                runtimeReady={runtimeReady}
                consoleExpanded={st.consoleExpanded}
                spotlightSlot={st.spotlightSlot}
                courierRimPos={st.courierRimPos}
                currentAgent={currentAgent}
                positionedCards={st.positionedCards}
                nodeStageStatuses={st.nodeStageStatuses}
                onSelectNode={(idx) => { st.setAutoLoopPlaying(false); st.setActiveNodeIdx(idx); st.setTerminalTab("inspector"); }}
              />
            )}

            <div
              style={{
                backgroundColor: "var(--ap-tone-34)",
                borderColor: "var(--ap-tone-36)",
                boxShadow: theme === "light" ? "0 18px 46px -14px rgba(15, 23, 42, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.96)" : "0 24px 64px -14px rgba(4, 8, 18, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.22)",
              }}
              className={`studio-central-console ${st.consoleExpanded ? "row-start-1 row-end-7 col-start-1 col-end-7" : "row-start-2 row-end-6 col-start-2 col-end-6"} rounded-[20px] border flex flex-col overflow-hidden z-20`}
            >
              <div style={{ backgroundColor: "var(--ap-tone-35)", borderColor: "var(--ap-tone-36)" }} className="studio-console-topbar h-11 px-3 border-b flex items-center justify-between gap-2 shrink-0 text-xs select-none">
                <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                  <button type="button" onClick={() => openSystemSettings(resolvedAgent.settingsSection)} title={resolvedAgent.detailSpec} aria-label={t(`${runtimeName}，打开 Agent 设置`, `${runtimeName}, open Agent settings`)} className="studio-agent-trigger flex items-center gap-1.5 font-semibold whitespace-nowrap shrink min-w-0" style={{ color: agentTextColor }}>
                    <StudioRuntimeIcon agentId={currentAgent.id} className="w-5 h-5 shrink-0" />
                    <span className="truncate font-sans text-[12px] tracking-[-0.01em] flex items-center min-w-0">
                      <span className="studio-console-agent-base shrink-0">{resolvedAgent.cardName}</span>
                      {resolvedAgent.consoleTitle.startsWith(`${resolvedAgent.cardName} · `) && (
                        <span className="studio-console-agent-suffix truncate font-mono text-[11px] opacity-80">{resolvedAgent.consoleTitle.slice(resolvedAgent.cardName.length)}</span>
                      )}
                    </span>
                    <Sliders className="w-3 h-3 shrink-0 opacity-65" aria-hidden="true" />
                  </button>

                  <div className="studio-console-tab-group flex items-center gap-0.5 p-[3px] rounded-full border shrink-0">
                    <button type="button" onClick={() => st.setTerminalTab("terminal")} className={`px-2.5 py-1 rounded-full font-sans text-[11px] font-semibold whitespace-nowrap transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] flex items-center gap-1 ${st.terminalTab === "terminal" ? "studio-dock-pill-active" : "studio-console-tab-btn"}`}>
                      <Terminal className="w-3 h-3 shrink-0" />
                      <span>{t("能力流程", "Flow")}</span>
                    </button>
                    <button type="button" onClick={() => st.setTerminalTab("inspector")} className={`px-2.5 py-1 rounded-full font-sans text-[11px] font-semibold whitespace-nowrap transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] flex items-center gap-1 ${st.terminalTab === "inspector" ? "studio-dock-pill-active" : "studio-console-tab-btn"}`}>
                      <Eye className="w-3 h-3 shrink-0" />
                      <span className="studio-console-tab-long">{t("深度工件舱", "Artifact inspector")}</span>
                      <span className="studio-console-tab-short">{t("工件", "Node")}</span>
                      <span className="font-mono tabular-nums opacity-75">#{activeNode.code}</span>
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" onClick={handleOpen3DVault} className="studio-console-vault-btn px-2 py-1 rounded-full text-[11px] font-sans font-semibold border whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] flex items-center gap-1">
                    <Orbit className="w-3 h-3 shrink-0" />
                    <span className="studio-console-vault-long">{t("3D 机会金库", "3D vault")}</span>
                    <span className="studio-console-vault-short">3D</span>
                    <span className="font-mono tabular-nums opacity-80">({jobs.length})</span>
                  </button>
                  <button type="button" aria-pressed={st.consoleExpanded} aria-label={st.consoleExpanded ? t("还原 20 节点外环", "Restore 20-node ring") : t("展开中央工作舱", "Expand central console")} title={st.consoleExpanded ? t("还原 20 节点外环 (Esc)", "Restore 20-node ring (Esc)") : t("临时铺满工作舱 (Esc 还原)", "Expand console (Esc to restore)")} onClick={() => st.setConsoleExpanded((v) => !v)} className="studio-console-vault-btn studio-console-expand-btn p-1.5 rounded-full border shrink-0 transition-transform duration-150 active:scale-[0.97] flex items-center justify-center">
                    {st.consoleExpanded ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
                  </button>
                  <div className="studio-console-status-pill flex items-center gap-1.5 text-slate-500 font-sans text-[11px] whitespace-nowrap shrink-0 pl-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${runtimeReady ? "bg-emerald-500" : "bg-slate-400"}`} />
                    <span role="status">{runtimeStatus}</span>
                  </div>
                </div>
              </div>

              <div className="studio-console-content flex-1 min-h-0 overflow-y-auto p-3.5 font-sans text-xs leading-relaxed">
                {st.terminalTab === "terminal" ? (
                  <AutopilotFlowView
                    theme={theme} t={t} currentAgent={currentAgent} resolvedAgent={resolvedAgent}
                    operatorName={st.operatorName} operatorRole={st.operatorRole} runtimeStatus={runtimeStatus}
                    claimCount={st.claimCount} resumeSectionCount={st.resumeSectionCount}
                    opportunityError={opportunityError} loadingOpportunities={loadingOpportunities}
                    jobs={jobs} activeJob={activeJob} activeJobStageLabel={activeJobStageLabel}
                    activeNode={activeNode} visibleCapabilityFlow={st.visibleCapabilityFlow}
                    projectionCtx={st.projectionCtx} activeSignalSlice={st.activeSignalSlice}
                    onSelectJob={st.setActiveJobId}
                    onInspectNode={(idx) => { st.setActiveNodeIdx(idx); st.setTerminalTab("inspector"); }}
                    onOpenInspector={() => st.setTerminalTab("inspector")}
                    onAnalyzeOpportunity={onAnalyzeOpportunity} onOpenOpportunity={onOpenOpportunity}
                    onOpenOpportunitySources={onOpenOpportunitySources} onRefreshOpportunities={onRefreshOpportunities}
                  />
                ) : (
                  <AutopilotNodePanels
                    theme={theme} t={t} activeNode={activeNode} currentAgent={currentAgent} resolvedAgent={resolvedAgent}
                    runtimeReady={runtimeReady} runtimeStatus={runtimeStatus} activeJob={activeJob}
                    savedJobsCount={jobs.length} claimCount={st.claimCount} resumeSectionCount={st.resumeSectionCount}
                    kernelTelemetry={kernelTelemetry} candidateStarCards={st.candidateStarCards}
                    installedMicroApps={st.installedMicroApps} buildStatus={st.buildStatus} buildingAppId={st.buildingAppId}
                    buildingBannerTitle={t("正在等待内置预设构建回执", "Waiting for the built-in preset build receipt")}
                    buildingStep={st.buildingStep} onTriggerToast={st.triggerToast} onOpenInstalledApp={st.openArtifact}
                    onTriggerSandboxBuild={(id) => void st.handleTriggerSandboxBuild(id)}
                    onOpenOpportunitySources={onOpenOpportunitySources} onAnalyzeOpportunity={onAnalyzeOpportunity} onOpenOpportunity={onOpenOpportunity}
                  />
                )}
              </div>

              <div style={{ backgroundColor: "var(--ap-tone-35)", borderColor: "var(--ap-tone-36)" }} className={`studio-console-footer min-h-8 py-1.5 px-3 sm:px-4 border-t flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[10px] shrink-0 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${st.autoLoopPlaying ? "bg-emerald-400 animate-pulse" : "bg-cyan-500"}`} />
                  <span className="truncate">{activeJob ? t(`当前目标：${activeJob.company} · ${activeJob.role}`, `Active target: ${activeJob.company} · ${activeJob.role}`) : t("未选定目标岗位 · ←/→ 切换节点 · Space 巡览工序", "No target job selected · ←/→ step nodes · Space to preview")}</span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                  <span>{t(`实证点亮 ${st.verifiedStageCount}/20`, `Verified ${st.verifiedStageCount}/20`)}</span>
                  <span>•</span>
                  <span>{jobs.length}{t(" 岗位", " jobs")} · FactBase {st.claimCount}</span>
                  <span>•</span>
                  <span style={{ color: agentTextColor }} className="font-bold">{currentAgent.shortName}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {active && (st.workspaceMode === "space3d" || st.workspaceMode === "split") && (
          <AutopilotVault3DView
            theme={theme} t={t} jobs={jobs} currentAgent={currentAgent}
            onAnalyzeOpportunity={onAnalyzeOpportunity} onOpenOpportunity={onOpenOpportunity} onOpenOpportunitySources={onOpenOpportunitySources}
            onBackToStudio={() => st.setWorkspaceMode("studio")}
            onInspectInStudio={(id, company) => {
              st.setActiveJobId(id);
              st.setWorkspaceMode("studio");
              st.triggerToast(t(`✦ 载入工坊：${company}`, `Studio loaded: ${company}`), t("已载入该真实岗位与执行节点", "Loaded saved opportunity into studio"));
            }}
          />
        )}
      </section>

      <footer aria-label={t("工坊控制 Dock", "Studio control Dock")} className="studio-dock relative z-30 px-4 pt-1 pb-2 flex items-center justify-between gap-2 shrink-0 font-sans text-xs select-none">
        <div className="studio-dock__panel studio-dock__status flex items-center gap-1.5">
          <div className="flex items-center gap-1.5 font-semibold whitespace-nowrap shrink-0" style={{ color: agentTextColor }}>
            <span>✦</span><span>{currentAgent.shortName}</span>
          </div>
          <span className="opacity-35 shrink-0">·</span>
          <span className={theme === "light" ? "text-slate-700 font-medium" : "text-slate-300"}><span className="font-mono tabular-nums opacity-75">#{activeNode.code}</span> {activeNode.name}</span>
        </div>

        <div className="studio-dock__panel studio-dock__modes hidden md:flex items-center gap-2 shrink-0">
          <div className={`hidden 2xl:flex items-center gap-1.5 text-[11px] tabular-nums whitespace-nowrap shrink-0 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
            <span className={`font-bold ${theme === "light" ? "text-cyan-700" : "text-cyan-400"}`}>{st.asciiBar}</span>
            <span>{st.progressPercent}%</span>
          </div>
          <div className={`studio-dock__mode-group flex items-center gap-1 p-0.5 rounded-full border shrink-0 ${theme === "light" ? "bg-slate-100/90 border-slate-300/80" : "bg-[#0E141F] border-white/12"}`}>
            <button type="button" onClick={() => st.setWorkspaceMode("studio")} className={`studio-dock-pill px-2.5 py-1 rounded-full text-[10.5px] font-bold whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${st.workspaceMode === "studio" ? "studio-dock-pill-active" : "studio-dock-mode-btn"}`}>{t("20-Node 工坊", "20-Node studio")}</button>
            <button type="button" onClick={() => st.setWorkspaceMode("space3d")} className={`studio-dock-pill px-2.5 py-1 rounded-full text-[10.5px] font-bold whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${st.workspaceMode === "space3d" ? "studio-dock-pill-active" : "studio-dock-mode-btn"}`}>{t(`3D 机会金库 (${jobs.length})`, `3D opportunity vault (${jobs.length})`)}</button>
            <button type="button" onClick={() => toggleStarHudSession(st.candidateStarCards)} className="studio-dock-pill studio-dock-hud-btn px-2.5 py-1 rounded-full text-[10.5px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]" title={t("切换/呼出 STAR 面试置顶提词 HUD 悬浮窗 (快捷键 ⌘+Shift+H)", "Toggle the STAR interview prompter HUD (shortcut ⌘+Shift+H)")}>
              <Mic className="w-3 h-3 text-emerald-500 shrink-0" />
              <span>{t("STAR 提词 HUD", "STAR prompter HUD")}</span>
            </button>
          </div>
        </div>

        <div className="studio-dock__panel studio-dock__controls flex items-center gap-1.5 shrink-0">
          <div className="flex items-center gap-1 shrink-0">
            <button type="button" onClick={() => { st.setAutoLoopPlaying(false); st.setActiveNodeIdx((p) => (p - 1 + STUDIO_20_NODES.length) % STUDIO_20_NODES.length); }} className="studio-dock-step-btn p-1.5 rounded-full border shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]" title={t("上一步", "Previous")}><SkipBack className="w-3.5 h-3.5" /></button>
            <button type="button" onClick={() => st.setAutoLoopPlaying((p) => !p)} disabled={!runtimeReady} title={runtimeReady ? t("仅预览工序，不执行真实任务", "Preview the process only; no real task is run") : t("请先在系统设置中配置可用 Agent", "Configure an available Agent in System settings first")} className={`studio-dock-pill px-2.5 py-1 rounded-full font-bold flex items-center gap-1 whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] disabled:cursor-not-allowed ${st.autoLoopPlaying ? "studio-dock-pill-active" : "studio-dock-play-btn"}`}>
              {st.autoLoopPlaying ? <Pause className="w-3.5 h-3.5 shrink-0" /> : <Play className="w-3.5 h-3.5 shrink-0" />}
              <span>{!runtimeReady ? t("Agent 未就绪", "Agent not ready") : st.autoLoopPlaying ? t("预览中", "Previewing") : t("播放工序", "Play process")}</span>
            </button>
            <button type="button" onClick={() => { st.setAutoLoopPlaying(false); st.setActiveNodeIdx((p) => (p + 1) % STUDIO_20_NODES.length); }} className="studio-dock-step-btn p-1.5 rounded-full border shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]" title={t("下一步", "Next")}><SkipForward className="w-3.5 h-3.5" /></button>
          </div>
          <button type="button" onClick={() => toggleStarHudSession(st.candidateStarCards)} className="studio-dock-pill studio-dock-hud-btn studio-mobile-hud-btn px-2.5 py-1 rounded-full text-[10.5px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]" title={t("呼出 STAR 提词 HUD (⌘+Shift+H)", "Toggle STAR prompter HUD (⌘+Shift+H)")}><Mic className="w-3 h-3 text-emerald-500 shrink-0" /><span>{t("STAR HUD", "STAR HUD")}</span></button>
          <button type="button" onClick={() => st.setConveyorShiftMode((p) => !p)} data-active={st.conveyorShiftMode ? "true" : undefined} className="studio-dock-pill studio-dock-toggle-btn studio-conveyor-toggle px-2.5 py-1 rounded-full text-[10.5px] border whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]">{t("履带旋转: ", "Conveyor rotation: ")}{st.conveyorShiftMode ? "ON" : "OFF"}</button>
          <div className="studio-dock-pill studio-dock-microapps hidden xl:flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[10.5px] whitespace-nowrap shrink-0">
            <Layers className="w-3 h-3 text-cyan-500 shrink-0" />
            <span>{t(`已安装微应用 (${st.installedMicroApps.length})`, `Installed micro-apps (${st.installedMicroApps.length})`)}</span>
          </div>
        </div>
      </footer>

      <MicroAppPermissionModal artifact={st.pendingArtifact} isOpen={st.isPermissionModalOpen} onClose={() => st.setIsPermissionModalOpen(false)} onApprove={st.handleApproveArtifact} candidateOffers={st.candidateOffers} candidateStarCards={st.candidateStarCards} />
    </div>
  );
}
