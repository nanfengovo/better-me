import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import type { FactBase, ProjectedResume, LlmConfig } from "@better-me/core";
import useSWR from "swr";
import {
  projectOffersFromOpportunityLibrary,
  projectStarCardsFromFactBase,
  useInstalledMicroApps,
  type InstalledMicroApp,
} from "../lib/micro-app-registry";
import {
  CITY_SOCIAL_PRESETS,
  evaluateCompensationPackage,
  type CompensationCityId,
} from "../lib/compensation-economics";
import {
  syncStarHudSession,
  toggleStarHudSession,
  useStarHudSession,
} from "../lib/star-hud-bridge";
import {
  readOpportunityLibrary,
  type Opportunity,
} from "../lib/opportunities";
import { useUiPreferences } from "../lib/ui-preferences";
import { captureIdentityLease, currentPrincipal } from "../lib/identity";
import { resolveUserDisplayName } from "../lib/user-display-name";
import {
  buildSandboxedMicroApp,
  openReviewedPreset,
  PRESET_MICRO_APP_TEMPLATES,
  type BuiltMicroAppArtifact,
} from "../services/sandbox-build-client";
import { MicroAppPermissionModal } from "./MicroAppPermissionModal";
import { SandboxCodingLab } from "./SandboxCodingLab";
import {
  EMPTY_AUTOPILOT_TELEMETRY,
  fetchAutopilotKernelTelemetry,
  type AutopilotKernelTelemetry,
} from "./autopilot/autopilot-telemetry";
import { AutopilotNodeInspector } from "./autopilot/AutopilotNodeInspector";
import { AutopilotJdGuardPanel, AutopilotStarDrillPanel } from "./autopilot/AutopilotInlinePanels";
import {
  computeNodeStageStatus,
  extractActiveJobSignalSlice,
  formatNodeFlowSummary,
  type AutopilotProjectionContext,
} from "./autopilot/autopilot-stage-projector";
import {
  Play,
  Pause,
  SkipForward,
  SkipBack,
  ShieldCheck,
  Terminal,
  ChevronRight,
  RotateCw,
  Orbit,
  BookmarkCheck,
  Eye,
  Layers,
  Zap,
  Lock,
  Code2,
  Activity,
  Sun,
  Moon,
  Sliders,
  Loader2,
  CheckCircle2,
  Mic,
  Maximize2,
  Minimize2,
  X,
} from "lucide-react";
import { openSystemSettings } from "../lib/settings-navigation";
import { isStaticPublicPreview } from "../lib/runtime-mode";
import { useLocalAgentRuntime } from "../lib/local-agent-runtime";
import { useAgentRouting } from "../lib/agent-routing";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { resolveStudioActiveAgent } from "./autopilot/autopilot-agent-resolver";
import { StudioRuntimeIcon } from "./StudioRuntimeIcon";
import "./autopilot-studio.css";
import {
  AGENT_KERNELS,
  AgentTotemIcon,
  AgentMascotSprite,
  type AgentKernelConfig,
} from "./autopilot/AutopilotAgentSprites";
import {
  PERIMETER_20_SLOTS,
  STUDIO_20_NODES,
  AUTOPILOT_CARDS,
  getNodeTagBadge,
  localizeStudioNode,
  type StudioNode,
} from "./autopilot/autopilot-nodes";
import { BlueprintMicroChamber } from "./autopilot/BlueprintMicroChamber";
import { CyberJobCard3D, type JobPipelineItem } from "./autopilot/CyberJobCard3D";
import {
  opportunityToPipelineItem,
  stageLabel,
} from "./autopilot/autopilot-pipeline-mappers";
import { Button, EmptyState } from "../design-system";

export {
  AGENT_KERNELS,
  AgentTotemIcon,
  AgentMascotSprite,
  type AgentKernelConfig,
  STUDIO_20_NODES,
  AUTOPILOT_CARDS,
  getNodeTagBadge,
  type StudioNode,
  type JobPipelineItem,
};

// Real opportunity library mappers live in ./autopilot/autopilot-pipeline-mappers.ts

// ============================================================================
// 9. 主工作区组件：AutopilotStudioWorkspace
// ============================================================================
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
  const active = props.active ?? true;
  const ownerId = currentPrincipal()?.id;
  const libraryKey = ownerId ? ["studio:opportunity-library", ownerId] : "studio:opportunity-library";
  const { data: libraryState, mutate } = useSWR(active ? libraryKey : null, () => readOpportunityLibrary(), { refreshInterval: 5_000 });
  const staticPreview = isStaticPublicPreview();
  const { data: kernelTelemetry, mutate: mutateTelemetry } = useSWR(active && ownerId && !staticPreview ? ["studio:kernel-telemetry", ownerId] : null, ([, summaryOwner]) => fetchAutopilotKernelTelemetry(summaryOwner), { refreshInterval: 8_000 });
  useEffect(() => {
    if (!active) return;
    const sync = () => { void mutate(); void mutateTelemetry(); };
    window.addEventListener("betterme:opportunities-updated", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("betterme:opportunities-updated", sync);
      window.removeEventListener("storage", sync);
    };
  }, [active, mutate, mutateTelemetry]);
  const jobs = libraryState?.library?.jobs ?? [];
  return (
    <AutopilotWorkbenchPrototype
      {...props}
      active={active}
      opportunities={jobs}
      loadingOpportunities={!libraryState}
      opportunityError={libraryState?.error}
      kernelTelemetry={kernelTelemetry}
      onRefreshOpportunities={active ? () => { void mutate(); void mutateTelemetry(); } : undefined}
    />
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
  opportunities = [],
  loadingOpportunities = false,
  opportunityError = "",
  kernelTelemetry = EMPTY_AUTOPILOT_TELEMETRY,
  onRefreshOpportunities,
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
}) {
  const { locale, theme, setTheme, t } = useUiPreferences();

  // 1. 工坊身份实时适配当前项目所选 Agent（统一 CLI 底座 → ChatGPT 套餐 → 已配置 API/本机模型 → 独立运行回退）
  const localRuntime = useLocalAgentRuntime();
  const routing = useAgentRouting();
  const { agent: betterMeAgent, snapshot: agentSnapshot } = useBetterMeAgent();
  const hasProjectAgentContext = Boolean(betterMeAgent || routing || llmConfig);
  const resolvedAgent = useMemo(
    () =>
      resolveStudioActiveAgent({
        routing,
        accountSelection: agentSnapshot
          ? {
              ...agentSnapshot.data.selection,
              ready: agentSnapshot.chatGptReady,
            }
          : undefined,
        llmConfig,
        hasProjectAgentContext,
        localRuntime,
        t,
      }),
    [routing, agentSnapshot, llmConfig, hasProjectAgentContext, localRuntime, t],
  );
  const runtimeName = resolvedAgent.cardName;
  const runtimeStatus = resolvedAgent.statusLabel;
  const runtimeReady = resolvedAgent.ready;
  const currentAgent: AgentKernelConfig = resolvedAgent.kernel;
  const agentTextColor = theme === "light" ? resolvedAgent.lightAccentHex : currentAgent.primaryHex;
  const studioNodes = useMemo(
    () =>
      STUDIO_20_NODES.map((node) =>
        node.id === 1
          ? { ...node, name: resolvedAgent.cardName, sub: resolvedAgent.cardSub }
          : localizeStudioNode(node, t),
      ),
    [resolvedAgent.cardName, resolvedAgent.cardSub, t],
  );

  // 2. 工作台模式 ('studio' | 'space3d' | 'split')
  const [workspaceMode, setWorkspaceMode] = useState<"studio" | "space3d" | "split">("studio");

  // 3. 20-节点环流履带控制（默认固定物理槽位保护空间记忆；播放巡检或手动开启时旋转）
  const [conveyorShiftMode, setConveyorShiftMode] = useState(false);
  const [autoLoopPlaying, setAutoLoopPlaying] = useState(false);
  const [activeNodeIdx, setActiveNodeIdx] = useState(12); // 默认聚焦 #13 ATS / 版式
  const [terminalTab, setTerminalTab] = useState<"terminal" | "inspector">("terminal");
  const [consoleExpanded, setConsoleExpanded] = useState(false);
  const [sandboxSubTab, setSandboxSubTab] = useState<"presets" | "coding">("presets");

  // 4. 真实岗位队列与 3D 卡状态
  const jobs = useMemo(() => opportunities.map((job, idx) => opportunityToPipelineItem(job, idx, t)), [opportunities, t]);
  const sourcedJobsCount = useMemo(() => opportunities.filter((job) => Boolean(job.sourceUrl)).length, [opportunities]);
  const hasBossJobs = useMemo(
    () => opportunities.some((job) => /boss|直聘/i.test(`${job.sourcePlatform} ${job.sourceUrl}`)),
    [opportunities],
  );
  const hasOfficialJobs = useMemo(
    () =>
      opportunities.some(
        (job) =>
          job.publisherType === "company" ||
          /greenhouse|lever|workday|smartrecruiters|ashby|careers/i.test(`${job.sourcePlatform} ${job.sourceUrl}`),
      ),
    [opportunities],
  );
  const hasLinkedInJobs = useMemo(
    () => opportunities.some((job) => /linkedin/i.test(`${job.sourcePlatform} ${job.sourceUrl}`)),
    [opportunities],
  );
  const starHudState = useStarHudSession();

  const [activeJobId, setActiveJobId] = useState<string>(() => initialOpportunityId || opportunities[0]?.id || "");
  const [flipped3DMap, setFlipped3DMap] = useState<Record<string, boolean>>({});
  const [space3DLayout, setSpace3DLayout] = useState<"grid" | "carousel">("grid");

  // 5. 模拟器参数 (#19 薪酬与时薪)
  const [simBaseK, setSimBaseK] = useState(42);
  const [simMonths, setSimMonths] = useState(15);
  const [simWeeklyHours, setSimWeeklyHours] = useState(40);
  const [simCommuteMinutes, setSimCommuteMinutes] = useState(30);
  const [simCity, setSimCity] = useState<CompensationCityId>("shanghai");

  // 6. 挂载沙箱应用列表 (#20 沙箱应用工坊)
  const installedMicroApps = useInstalledMicroApps();
  const [buildStatus, setBuildStatus] = useState<"idle" | "building" | "success" | "error">("idle");
  const [buildingStep, setBuildingStep] = useState<string>("");
  const [buildingAppId, setBuildingAppId] = useState<string | null>(null);
  const [pendingArtifact, setPendingArtifact] = useState<BuiltMicroAppArtifact | null>(null);
  const [isPermissionModalOpen, setIsPermissionModalOpen] = useState(false);
  const pendingBuild = useRef<ReturnType<typeof captureIdentityLease> | null>(null);

  const [toast, setToast] = useState<{ title: string; desc: string } | null>(null);
  const toastTimer = useRef<number | null>(null);
  useEffect(() => () => { if (toastTimer.current !== null) window.clearTimeout(toastTimer.current); }, []);

  const activeJob = useMemo(() => jobs.find((j) => j.id === activeJobId) || jobs[0] || null, [jobs, activeJobId]);
  const activeNode = studioNodes[activeNodeIdx]!;
  const collected3DJobs = jobs;
  const activeResumeProjection = projectedResume ?? resume;
  const resumeSectionCount = activeResumeProjection?.experiences?.length ?? 0;

  // FactBase claim count & summary
  const claimCount = useMemo(() => {
    let count = 0;
    if (factBase?.experiences) {
      for (const exp of factBase.experiences) count += exp.claims?.length || 0;
    }
    return count;
  }, [factBase]);

  const candidateOffers = useMemo(() => projectOffersFromOpportunityLibrary(opportunities), [opportunities]);
  const candidateStarCards = useMemo(() => projectStarCardsFromFactBase(factBase), [factBase]);
  const activeSignalSlice = useMemo(() => extractActiveJobSignalSlice(activeJob), [activeJob]);
  const projectionCtx = useMemo<AutopilotProjectionContext>(
    () => ({
      runtimeReady,
      activeJob,
      savedJobsCount: jobs.length,
      sourcedJobsCount,
      hasBossJobs,
      hasOfficialJobs,
      hasLinkedInJobs,
      claimCount,
      resumeEntryCount: resumeSectionCount,
      isAtsEnMode: activeResumeProjection?.locale === "en",
      installedMicroAppsCount: installedMicroApps.length,
      starHudSynced: starHudState.cards.length > 0,
      telemetry: kernelTelemetry,
    }),
    [
      activeJob,
      activeResumeProjection?.locale,
      claimCount,
      hasBossJobs,
      hasLinkedInJobs,
      hasOfficialJobs,
      installedMicroApps.length,
      jobs.length,
      kernelTelemetry,
      resumeSectionCount,
      runtimeReady,
      sourcedJobsCount,
      starHudState.cards.length,
    ],
  );
  const nodeStageStatuses = useMemo(
    () => studioNodes.map((node) => computeNodeStageStatus(node, projectionCtx)),
    [projectionCtx, studioNodes],
  );
  const verifiedStageCount = useMemo(
    () => nodeStageStatuses.filter((st) => st === "verified").length,
    [nodeStageStatuses],
  );

  const operatorName = resolveUserDisplayName(factBase, currentPrincipal(), {
    locale,
    fallback: t("本地用户", "Local user"),
  });
  const operatorRole = factBase?.profile?.targetRoles?.[0]?.zh || t("职业方向未填写", "Target role not set");

  const triggerToast = useCallback((title: string, desc: string) => {
    setToast({ title, desc });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast((prev) => (prev?.title === title ? null : prev));
      toastTimer.current = null;
    }, 3800);
  }, []);

  // 自动环流定时器
  useEffect(() => {
    if (!active || !runtimeReady || !autoLoopPlaying || workspaceMode === "space3d") return;
    const timer = setInterval(() => {
      setActiveNodeIdx((prev) => (prev + 1) % STUDIO_20_NODES.length);
    }, 2400);
    return () => clearInterval(timer);
  }, [active, autoLoopPlaying, workspaceMode, runtimeReady]);

  useEffect(() => { setAutoLoopPlaying(false); }, [resolvedAgent.iconId, resolvedAgent.consoleTitle, runtimeReady]);

  // 键盘快捷键 (Space 暂停/继续，左右箭头单步)
  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || (e.target instanceof HTMLElement && e.target.closest("input,textarea,select,button,summary,[contenteditable=true],[role=button],[role=dialog]"))) return;
      if (e.code === "Space") {
        if (!runtimeReady) return;
        e.preventDefault();
        setAutoLoopPlaying((p) => !p);
      } else if (e.code === "ArrowRight") {
        setAutoLoopPlaying(false);
        setActiveNodeIdx((p) => (p + 1) % STUDIO_20_NODES.length);
      } else if (e.code === "ArrowLeft") {
        setAutoLoopPlaying(false);
        setActiveNodeIdx((p) => (p - 1 + STUDIO_20_NODES.length) % STUDIO_20_NODES.length);
      } else if (e.code === "Escape" && consoleExpanded) {
        e.preventDefault();
        setConsoleExpanded(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active, consoleExpanded, runtimeReady]);

  // 20 张卡片在 6x6 外环物理槽位坐标映射
  const positionedCards = useMemo(() => {
    const spotlightSlotIndex = 2; // Top Row, Col 3
    const shouldRotate = conveyorShiftMode || autoLoopPlaying;
    return studioNodes.map((node, nodeIndex) => {
      const slotIndex = shouldRotate
        ? (nodeIndex - activeNodeIdx + spotlightSlotIndex + 20) % 20
        : nodeIndex;
      const slot = PERIMETER_20_SLOTS[slotIndex]!;
      const isSpotlight = nodeIndex === activeNodeIdx;
      return {
        node,
        nodeIndex,
        slotIndex,
        slot,
        isSpotlight,
      };
    });
  }, [activeNodeIdx, autoLoopPlaying, conveyorShiftMode, studioNodes]);

  // 当前节点附近的能力流程，用于导航。
  const visibleCapabilityFlow = useMemo(() => {
    const list = [];
    for (let offset = -4; offset <= 0; offset++) {
      const idx = (activeNodeIdx + offset + STUDIO_20_NODES.length) % STUDIO_20_NODES.length;
      list.push({
        ...studioNodes[idx]!,
        isCurrent: offset === 0,
      });
    }
    return list;
  }, [activeNodeIdx, studioNodes]);

  // 切换至 3D 机会金库查看已收藏卡片
  const handleOpen3DVault = () => {
    setWorkspaceMode("space3d");
    triggerToast(
      t(`✦ 已切换至 3D 机会金库 (${collected3DJobs.length})`, `Switched to 3D opportunity vault (${collected3DJobs.length})`),
      t("仅展示本地机会库已保存的真实岗位与当前状态。", "Showing only real saved opportunities and current stages from your local library.")
    );
  };

  const openArtifact = (app: InstalledMicroApp) => {
    if (onOpenMicroApp) onOpenMicroApp(app);
    else window.dispatchEvent(new window.CustomEvent("betterme:open-micro-app", { detail: app }));
  };
  const handleOpenInstalledApp = openArtifact;

  // The Host verifies and compiles a pinned preset. Only the user's next action can open it.
  const handleTriggerSandboxBuild = async (appId: string) => {
    const template = PRESET_MICRO_APP_TEMPLATES[appId];
    if (!template || (pendingBuild.current && !pendingBuild.current.signal.aborted && buildStatus === "building")) return;
    const lease = captureIdentityLease();
    pendingBuild.current = lease;
    setPendingArtifact(null);
    setIsPermissionModalOpen(false);
    setBuildingAppId(appId);
    setBuildStatus("building");
    setBuildingStep(t("正在请求本机宿主核对内置模板并编译…", "Asking the local host to check and compile the built-in template…"));
    try {
      const artifact = await buildSandboxedMicroApp({ appId, ...template });
      lease.assert();
      if (pendingBuild.current !== lease) return;
      setBuildingStep(t("宿主检查通过，等待你的运行或固定授权。", "Host check passed; waiting for you to run it or authorize pinning."));
      setPendingArtifact(artifact);
      setBuildStatus("success");
      setIsPermissionModalOpen(true);
    } catch (err) {
      if (lease.signal.aborted || pendingBuild.current !== lease) return;
      setBuildStatus("error");
      triggerToast(t("预设未构建", "Preset not built"), err instanceof Error ? err.message : String(err));
    } finally {
      if (pendingBuild.current === lease) setBuildingAppId(null);
    }
  };

  const handleApproveArtifact = (
    artifact: BuiltMicroAppArtifact,
    pinToDock: boolean,
    authorizedRecordIds?: string[],
  ) => {
    if (!pendingBuild.current || pendingBuild.current.signal.aborted || artifact !== pendingArtifact) return;
    try {
      pendingBuild.current.assert();
      openReviewedPreset(artifact, pinToDock, openArtifact, authorizedRecordIds);
      triggerToast(t(`已打开「${artifact.name}」`, `Opened ${artifact.name}`), pinToDock ? t("已按你的授权固定到应用 Dock。", "Pinned to the app Dock as you authorized.") : t("仅本次打开，未写入应用列表。", "Opened this time only; not added to the app list."));
    } catch (err) {
      triggerToast(t("预设未打开", "Preset not opened"), err instanceof Error ? err.message : String(err));
    } finally {
      setIsPermissionModalOpen(false);
      setPendingArtifact(null);
    }
  };

  // #19 真实 7 级个税 + 五险一金 + 通勤净时薪精算
  const compEconomics = useMemo(
    () =>
      evaluateCompensationPackage({
        monthlyBaseCny: simBaseK * 1000,
        bonusMonths: simMonths,
        city: simCity,
        weeklyHours: simWeeklyHours,
        commuteOneWayMinutes: simCommuteMinutes,
      }),
    [simBaseK, simCity, simCommuteMinutes, simMonths, simWeeklyHours],
  );
  const netHourlyWage = compEconomics.trueNetHourlyTotalValueCny;

  // 底部 ASCII 块状进度条
  const progressPercent = Math.round(((activeNodeIdx + 1) / STUDIO_20_NODES.length) * 100);
  const barBlocks = 12;
  const filledBlocks = Math.round(((activeNodeIdx + 1) / STUDIO_20_NODES.length) * barBlocks);
  const asciiBar = "■".repeat(filledBlocks) + "░".repeat(barBlocks - filledBlocks);
  const spotlightSlot = positionedCards.find((c) => c.isSpotlight)?.slot ?? { row: 1, col: 3 };
  const courierRimPos =
    spotlightSlot.row === 1
      ? "studio-courier-pos-top"
      : spotlightSlot.row === 6
        ? "studio-courier-pos-bottom"
        : spotlightSlot.col === 1
          ? "studio-courier-pos-left"
          : "studio-courier-pos-right";

  if (active === false) {
    return <div data-theme={theme} className="studio-workshop" hidden aria-hidden="true" />;
  }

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
      {/* Toast 提示横幅 */}
      {toast && (
        <div
          style={{
            borderColor: currentAgent.primaryHex,
            boxShadow: `0 16px 40px -8px rgba(0,0,0,0.85), 0 0 28px ${currentAgent.glowRgba}`,
          }}
          className="fixed bottom-16 left-1/2 -translate-x-1/2 z-[130] w-96 max-w-[calc(100vw-32px)] p-3.5 rounded-2xl bg-[#0A101A]/95 border backdrop-blur-2xl flex items-start gap-3 animate-in fade-in slide-in-from-bottom-2 duration-200"
        >
          <div className="p-1.5 rounded-xl bg-white/[0.04] border border-white/10 shrink-0">
            <StudioRuntimeIcon agentId={currentAgent.id} className="w-8 h-7" />
          </div>
          <div className="font-mono text-xs leading-relaxed min-w-0 flex-1">
            <div style={{ color: currentAgent.primaryHex }} className="font-bold">
              {toast.title}
            </div>
            <div className="text-slate-300 mt-0.5 font-sans text-[11.5px]">{toast.desc}</div>
          </div>
          <button
            type="button"
            aria-label={t("关闭提示", "Dismiss notification")}
            onClick={() => setToast(null)}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-[color,background-color,transform] duration-150 active:scale-[0.97] shrink-0"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* ====================================================================
          1. 顶部单行精密命令栏（严格单行对齐，释放主舞台垂直呼吸感）
         ==================================================================== */}
      <header className="studio-topbar relative z-30 px-4 pt-2 pb-1 flex items-center justify-between gap-2 shrink-0">
        {/* 左侧：身份徽章 + 工坊标题锁定 */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            style={{
              backgroundColor: "var(--ap-tone-31)",
              borderColor: "var(--ap-tone-32)",
            }}
            className={`h-9 px-2.5 rounded-full border flex items-center gap-2 shrink-0 backdrop-blur-md ${
              theme === "light"
                ? "shadow-[0_1px_3px_rgba(15,23,42,0.05),inset_0_1px_0_rgba(255,255,255,0.95)]"
                : "shadow-[0_4px_14px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.1)]"
            }`}
          >
            <div
              style={{
                borderColor: currentAgent.primaryHex,
              }}
              className="w-6 h-6 rounded-full bg-[#0B121D] border-[1.5px] flex items-center justify-center relative shrink-0"
            >
              <span className="font-sans font-bold text-[10.5px] text-white leading-none">
                {/[\u4e00-\u9fff]/.test(operatorName.slice(0, 1)) ? operatorName.slice(0, 1) : operatorName.slice(0, 2).toUpperCase()}
              </span>
              <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 ring-[1.5px] ring-[#0B121D]" />
            </div>
            <div className="flex items-center gap-1.5 min-w-0">
              <span className={`text-[12px] font-semibold tracking-[-0.01em] whitespace-nowrap ${theme === "light" ? "text-slate-900" : "text-white"}`}>
                {operatorName}
              </span>
              <span className={`hidden 2xl:inline text-[11px] truncate max-w-[140px] ${theme === "light" ? "text-slate-500" : "text-slate-400"}`}>
                · {operatorRole}
              </span>
              <span className={`px-1.5 py-[1px] rounded-full border text-[9.5px] font-mono font-semibold tabular-nums whitespace-nowrap ${
                theme === "light"
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200/90"
                  : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
              }`}>
                FactBase {claimCount}
              </span>
            </div>
          </div>

          <span className={`hidden xl:block w-px h-4 shrink-0 ${theme === "light" ? "bg-slate-300/70" : "bg-white/12"}`} aria-hidden="true" />

          <div className="studio-topbar-title flex items-center gap-2 min-w-0">
            <h1 className={`text-[13px] font-semibold tracking-[-0.015em] truncate whitespace-nowrap m-0 ${
              theme === "light" ? "text-slate-900" : "text-slate-100"
            }`}>
              {t("求职全链路自动化工坊", "End-to-end job-search automation studio")}
            </h1>
            <span className={`studio-topbar-status hidden xl:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap border ${
              runtimeReady
                ? theme === "light"
                  ? "bg-white/80 border-slate-200/90 text-slate-600"
                  : "bg-white/[0.05] border-white/10 text-slate-300"
                : theme === "light"
                  ? "bg-amber-50/90 border-amber-200 text-amber-800"
                  : "bg-amber-500/10 border-amber-400/25 text-amber-300"
            }`}>
              <span className={`w-1.5 h-1.5 rounded-full ${runtimeReady ? "bg-emerald-500" : "bg-amber-400"}`} />
              <span>{runtimeReady ? t("本机就绪", "Local ready") : runtimeStatus}</span>
            </span>
          </div>
        </div>

        {/* 右侧：真实岗位队列 + 遥测胶囊 + 工具操作组（严格单行，容器查询渐进精简） */}
        <div className="studio-topbar-actions flex items-center gap-1.5 shrink-0">
          {/* 队列岗位快速切换胶囊 */}
          <div className={`studio-topbar-queue flex items-center gap-1 h-9 px-1.5 rounded-full border backdrop-blur-md ${
            theme === "light"
              ? "bg-white/86 border-slate-200/90 shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
              : "bg-[#121A26]/90 border-white/12"
          }`}>
            {jobs.length > 0 ? (
              jobs.slice(0, 3).map((j) => (
                <button
                  key={j.id}
                  type="button"
                  data-queue-job-id={j.id}
                  onClick={() => {
                    setActiveJobId(j.id);
                    triggerToast(t(`✦ 目标切换：${j.company}`, `Target switched: ${j.company}`), t(`岗位「${j.role}」已载入控制台`, `${j.role} loaded into console`));
                  }}
                  className={`studio-topbar-queue-item h-6 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors ${
                    activeJob?.id === j.id
                      ? theme === "light"
                        ? "bg-slate-900 text-white font-semibold"
                        : "bg-white/16 text-white font-semibold"
                      : theme === "light"
                        ? "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                        : "text-slate-400 hover:text-slate-100 hover:bg-white/8"
                  }`}
                >
                  {j.shortName}
                </button>
              ))
            ) : (
              <span className={`studio-topbar-queue-empty px-2 text-[11px] whitespace-nowrap ${theme === "light" ? "text-slate-500" : "text-slate-400"}`}>
                {t("未接入真实岗位", "No real jobs yet")}
              </span>
            )}
            {onOpenOpportunitySources && (
              <button
                type="button"
                onClick={onOpenOpportunitySources}
                className="h-6 px-2.5 rounded-full text-[11px] font-semibold bg-[#0B74DE] text-white hover:bg-[#0964C2] shadow-[0_1px_4px_rgba(11,116,222,0.28)] whitespace-nowrap transition-[transform,background-color] duration-150 active:scale-[0.97]"
              >
                {t("接入真实岗位", "Connect real opportunities")}
              </button>
            )}
          </div>

          {/* 精炼遥测胶囊 */}
          <div
            className={`studio-live-summary hidden md:flex items-center gap-1.5 h-9 px-3 rounded-full border font-mono text-[10.5px] tabular-nums whitespace-nowrap shrink-0 backdrop-blur-md ${
              theme === "light"
                ? "bg-white/82 border-slate-200/90 text-slate-600 shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
                : "bg-[#121A26]/90 border-white/12 text-slate-300"
            }`}
            aria-label={t("真实数据概览", "Real data summary")}
            title={t(`${jobs.length} 岗位（${sourcedJobsCount} 带来源）· FactBase ${claimCount} 条要点`, `${jobs.length} jobs (${sourcedJobsCount} sourced) · ${claimCount} FactBase claims`)}
          >
            <span className="flex items-center gap-1.5 shrink-0">
              <span className={`w-1.5 h-1.5 rounded-full ${jobs.length > 0 ? "bg-emerald-500" : "bg-slate-400"}`} />
              <span className="font-semibold">{jobs.length}{t(" 岗", " jobs")}</span>
            </span>
            {sourcedJobsCount > 0 && (
              <>
                <span className="opacity-30">·</span>
                <span className={`${theme === "light" ? "text-amber-700" : "text-amber-300"} font-semibold`}>{sourcedJobsCount}{t(" 溯源", " src")}</span>
              </>
            )}
            {kernelTelemetry.authenticated && (
              <>
                <span className="opacity-30">·</span>
                <span className={`${theme === "light" ? "text-emerald-700" : "text-emerald-300"} font-semibold`}>
                  {t(`${kernelTelemetry.totalTasks} 任务`, `${kernelTelemetry.totalTasks} tasks`)}
                </span>
              </>
            )}
          </div>

          {onRefreshOpportunities && (
            <button
              type="button"
              onClick={onRefreshOpportunities}
              aria-label={t("刷新数据", "Refresh")}
              title={t("刷新真实机会与任务状态", "Refresh opportunities & kernel telemetry")}
              className="studio-header-btn h-9 w-9 rounded-full border flex items-center justify-center shrink-0 backdrop-blur-md"
            >
              <RotateCw className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            </button>
          )}

          {/* 系统设置快捷入口 */}
          <button
            type="button"
            onClick={() => openSystemSettings("tools")}
            className="studio-header-btn h-9 px-3 rounded-full border flex items-center gap-1.5 font-sans text-[11.5px] font-semibold whitespace-nowrap shrink-0 backdrop-blur-md"
            title={t("在系统设置中配置本地 CLI Agent 与大模型内核", "Configure local CLI agents and model kernels in System settings")}
          >
            <Sliders className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
            <span>{t("设置", "Settings")}</span>
          </button>

          {/* 浅色/深色模式一键切换 */}
          <button
            type="button"
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            className="studio-header-btn studio-header-icon-btn h-9 w-9 rounded-full border flex items-center justify-center shrink-0 backdrop-blur-md"
            title={theme === "light" ? t("切换深色模式", "Switch to dark mode") : t("切换浅色模式", "Switch to light mode")}
          >
            {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
        </div>
      </header>

      {/* ====================================================================
          2. 中央主舞台：20-NODE 环流工坊 OR 3D 机会金库
         ==================================================================== */}
      <section
        aria-label={t("工坊主视图", "Studio stage")}
        className="studio-stage relative z-10 flex-1 min-h-0 w-full px-3 pt-1.5 pb-1 flex items-center justify-center"
      >
        {workspaceMode === "studio" && (
          <div className="studio-ring-grid relative w-full h-full max-w-[1580px] grid grid-cols-6 grid-rows-6 gap-2">
            {/* 游走 AI Mascot 精灵（内嵌聚焦卡片右上角，绝不超出卡片边框或遮挡顶栏与节点标签） */}
            <div
              hidden={!runtimeReady || consoleExpanded}
              data-testid="studio-agent-courier"
              style={{
                gridRowStart: spotlightSlot.row,
                gridColumnStart: spotlightSlot.col,
              }}
              className={`studio-agent-courier ${courierRimPos} pointer-events-none relative z-30 w-full h-full`}
            >
              <div className="studio-agent-courier__badge">
                <StudioRuntimeIcon agentId={currentAgent.id} className="w-3.5 h-3.5" />
              </div>
            </div>

            {/* 20 张外环技能卡片（桌面 display:contents 归位 6×6 环形槽；移动端/极窄屏自动切换横向滑动卡片带） */}
            <div className="studio-nodes-track" role="region" aria-label={t("20 节点工序轨道", "20-node pipeline track")}>
            {positionedCards.map(({ node, nodeIndex, slot, isSpotlight }) => {
              const stageStatus = nodeStageStatuses[nodeIndex] ?? "idle";
              return (
              <button
                type="button"
                hidden={consoleExpanded}
                aria-pressed={isSpotlight}
                key={node.id}
                data-node-id={node.id}
                data-stage-status={stageStatus}
                aria-label={t(`打开 ${node.code} ${node.name}`, `Open ${node.code} ${node.name}`)}
                onClick={(e) => {
                  setAutoLoopPlaying(false);
                  setActiveNodeIdx(nodeIndex);
                  setTerminalTab("inspector");
                  if (typeof e.currentTarget.scrollIntoView === "function" && typeof window !== "undefined" && window.innerWidth <= 820) {
                    e.currentTarget.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
                  }
                }}
                style={{
                  gridRowStart: slot.row,
                  gridColumnStart: slot.col,
                  borderColor: isSpotlight
                    ? "var(--ap-tone-12)"
                    : "var(--ap-tone-33)",
                }}
                className={`studio-node-card relative rounded-[14px] border p-2 flex flex-col justify-between overflow-hidden cursor-pointer transition-[transform,border-color,opacity,box-shadow,background-color] duration-180 ease-[cubic-bezier(0.23,1,0.32,1)] group active:scale-[0.98] ${
                  isSpotlight ? "z-20" : ""
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`studio-node-halo pointer-events-none absolute inset-0 rounded-[13px] transition-opacity duration-180 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                    isSpotlight ? "opacity-100 is-active" : "opacity-0"
                  }`}
                />
                {/* 顶部微排版（中文标题用无衬线体，工序码用等宽数字） */}
                <div className={`relative z-10 flex items-center gap-1.5 min-w-0 ${isSpotlight && runtimeReady ? "pr-5" : ""}`}>
                  <span
                    className={`font-mono tabular-nums px-1.5 py-[1px] rounded-full text-[9.5px] font-bold shrink-0 ${
                      isSpotlight
                        ? "studio-node-code-active"
                        : theme === "light"
                          ? "bg-slate-100/90 text-slate-600 border border-slate-200/80"
                          : "bg-[#1C2636] text-slate-300 border border-white/10"
                    }`}
                  >
                    {node.code}
                  </span>
                  <span className={`font-sans text-[11.5px] font-semibold tracking-[-0.01em] truncate ${
                    isSpotlight
                      ? theme === "light"
                        ? "text-[#0B5CAB] font-bold"
                        : "text-sky-300 font-bold"
                      : theme === "light"
                        ? "text-slate-800"
                        : "text-slate-100"
                  }`}>
                    {node.name}
                  </span>
                </div>

                {/* 能力描述 */}
                <div className="my-0.5">
                  <div className={`font-sans text-[10px] truncate ${theme === "light" ? "text-slate-500" : "text-slate-400"}`}>
                    {node.sub}
                  </div>
                </div>

                {/* 下半部微缩蓝图舱 (自动适配深色黑曜石 / 浅色钛金风 + 四态真实回执灯) */}
                <BlueprintMicroChamber
                  type={node.vizType}
                  isSpotlight={isSpotlight}
                  code={node.code}
                  agent={currentAgent}
                  theme={theme}
                  stageStatus={stageStatus}
                  tagLabel={node.tag}
                />
              </button>
              );
            })}
            </div>

            {/* 中央 4x4 控制台/深度工件工作台（支持一键临时专注展开，Esc 还原） */}
            <div
              style={{
                backgroundColor: "var(--ap-tone-34)",
                borderColor: "var(--ap-tone-36)",
                boxShadow: theme === "light"
                  ? "0 18px 46px -14px rgba(15, 23, 42, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.96)"
                  : "0 24px 64px -14px rgba(4, 8, 18, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.22)",
              }}
              className={`studio-central-console ${
                consoleExpanded
                  ? "row-start-1 row-end-7 col-start-1 col-end-7"
                  : "row-start-2 row-end-6 col-start-2 col-end-6"
              } rounded-[20px] border flex flex-col overflow-hidden z-20`}
            >
              {/* 控制台顶栏（基于 @container console 自适应压缩，任何窗口宽度下零碰撞） */}
              <div
                style={{
                  backgroundColor: "var(--ap-tone-35)",
                  borderColor: "var(--ap-tone-36)",
                }}
                className="studio-console-topbar h-11 px-3 border-b flex items-center justify-between gap-2 shrink-0 text-xs select-none"
              >
                {/* 顶栏左侧品牌 + 分段 Tab */}
                <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => openSystemSettings(resolvedAgent.settingsSection)}
                    title={resolvedAgent.detailSpec}
                    aria-label={t(`${runtimeName}，打开 Agent 设置`, `${runtimeName}, open Agent settings`)}
                    className="studio-agent-trigger flex items-center gap-1.5 font-semibold whitespace-nowrap shrink min-w-0"
                    style={{ color: agentTextColor }}
                  >
                    <StudioRuntimeIcon agentId={currentAgent.id} className="w-5 h-5 shrink-0" />
                    <span className="truncate font-sans text-[12px] tracking-[-0.01em] flex items-center min-w-0">
                      <span className="studio-console-agent-base shrink-0">{resolvedAgent.cardName}</span>
                      {resolvedAgent.consoleTitle.startsWith(`${resolvedAgent.cardName} · `) && (
                        <span className="studio-console-agent-suffix truncate font-mono text-[11px] opacity-80">
                          {resolvedAgent.consoleTitle.slice(resolvedAgent.cardName.length)}
                        </span>
                      )}
                    </span>
                    <Sliders className="w-3 h-3 shrink-0 opacity-65" aria-hidden="true" />
                  </button>

                  {/* 视图分段控件 */}
                  <div className="studio-console-tab-group flex items-center gap-0.5 p-[3px] rounded-full border shrink-0">
                    <button
                      type="button"
                      onClick={() => setTerminalTab("terminal")}
                      className={`px-2.5 py-1 rounded-full font-sans text-[11px] font-semibold whitespace-nowrap transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] flex items-center gap-1 ${
                        terminalTab === "terminal"
                          ? "studio-dock-pill-active"
                          : "studio-console-tab-btn"
                      }`}
                    >
                      <Terminal className="w-3 h-3 shrink-0" />
                      <span>{t("能力流程", "Flow")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTerminalTab("inspector")}
                      className={`px-2.5 py-1 rounded-full font-sans text-[11px] font-semibold whitespace-nowrap transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] flex items-center gap-1 ${
                        terminalTab === "inspector"
                          ? "studio-dock-pill-active"
                          : "studio-console-tab-btn"
                      }`}
                    >
                      <Eye className="w-3 h-3 shrink-0" />
                      <span className="studio-console-tab-long">{t("深度工件舱", "Artifact inspector")}</span>
                      <span className="studio-console-tab-short">{t("工件", "Node")}</span>
                      <span className="font-mono tabular-nums opacity-75">#{activeNode.code}</span>
                    </button>
                  </div>
                </div>

                {/* 顶栏右侧快捷操作 */}
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleOpen3DVault}
                    className="studio-console-vault-btn px-2 py-1 rounded-full text-[11px] font-sans font-semibold border whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] flex items-center gap-1"
                  >
                    <Orbit className="w-3 h-3 shrink-0" />
                    <span className="studio-console-vault-long">{t("3D 机会金库", "3D vault")}</span>
                    <span className="studio-console-vault-short">3D</span>
                    <span className="font-mono tabular-nums opacity-80">({collected3DJobs.length})</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={consoleExpanded}
                    aria-label={consoleExpanded ? t("还原 20 节点外环", "Restore 20-node ring") : t("展开中央工作舱", "Expand central console")}
                    title={consoleExpanded ? t("还原 20 节点外环 (Esc)", "Restore 20-node ring (Esc)") : t("临时铺满工作舱 (Esc 还原)", "Expand console (Esc to restore)")}
                    onClick={() => setConsoleExpanded((v) => !v)}
                    className="studio-console-vault-btn studio-console-expand-btn p-1.5 rounded-full border shrink-0 transition-transform duration-150 active:scale-[0.97] flex items-center justify-center"
                  >
                    {consoleExpanded ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
                  </button>

                  <div className="studio-console-status-pill flex items-center gap-1.5 text-slate-500 font-sans text-[11px] whitespace-nowrap shrink-0 pl-0.5">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${runtimeReady ? "bg-emerald-500" : "bg-slate-400"}`} />
                    <span role="status">{runtimeStatus}</span>
                  </div>
                </div>
              </div>

              {/* 控制台内容区（中文用系统无衬线体，仅数字与模型码用等宽字体） */}
              <div className="flex-1 min-h-0 overflow-y-auto p-3.5 font-sans text-xs leading-relaxed">
                {terminalTab === "terminal" ? (
                  <div className="space-y-3">
                    {/* 精简双行驾驶舱状态条：确保下方主卡零截断完整落在一屏内 */}
                    <div
                      style={{
                        backgroundColor: "var(--ap-tone-37)",
                        borderColor: "var(--ap-tone-36)",
                      }}
                      className={`px-3.5 py-2.5 rounded-2xl border flex items-center gap-3 ${
                        theme === "light"
                          ? "shadow-[0_2px_10px_-4px_rgba(15,23,42,0.05),inset_0_1px_0_rgba(255,255,255,0.96)]"
                          : "shadow-[0_8px_22px_-8px_rgba(4,8,18,0.45),inset_0_1px_0_rgba(255,255,255,0.12)]"
                      }`}
                    >
                      <div className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 p-1.5 ${
                        theme === "light" ? "bg-white border-slate-200/80 shadow-xs" : "bg-white/[0.04] border-white/10"
                      }`}>
                        <StudioRuntimeIcon agentId={currentAgent.id} className="w-7 h-7" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <h2 className={`text-[13px] font-semibold tracking-[-0.015em] flex items-center gap-2 m-0 ${
                            theme === "light" ? "text-slate-900" : "text-white"
                          }`}>
                            <span>{t("BetterMe Autopilot 工作台", "BetterMe Autopilot workbench")} · {operatorName}</span>
                            <span className={`text-[10.5px] px-2 py-[1px] rounded-full border font-medium ${
                              theme === "light"
                                ? "bg-sky-50 text-sky-800 border-sky-200/90"
                                : "bg-cyan-500/15 text-cyan-300 border-cyan-500/30"
                            }`}>
                              {t("真实数据模式", "Real data")} · {runtimeStatus}
                            </span>
                          </h2>
                          <div className={`flex items-center gap-1 text-[10.5px] font-mono tabular-nums font-semibold ${
                            theme === "light"
                              ? "text-emerald-700 bg-emerald-50/90 px-2 py-[1px] rounded-full border border-emerald-200/80"
                              : "text-emerald-300 bg-emerald-500/10 px-2 py-[1px] rounded-full border border-emerald-500/25"
                          }`}>
                            <Lock className="w-2.5 h-2.5" />
                            <span>{t(`FactBase ${claimCount} 要点 · ${resumeSectionCount} 段经历`, `FactBase ${claimCount} · ${resumeSectionCount} entries`)}</span>
                          </div>
                        </div>

                        <div className={`text-[11px] flex items-center justify-between gap-2 flex-wrap ${
                          theme === "light" ? "text-slate-500" : "text-slate-400"
                        }`}>
                          <div className="flex items-center gap-2 min-w-0 flex-wrap">
                            <span className={theme === "light" ? "text-slate-700 font-medium" : "text-slate-200"}>{operatorRole}</span>
                            <span className="opacity-40">·</span>
                            <span className="font-mono text-[10.5px] truncate">{resolvedAgent.detailSpec}</span>
                            <button
                              type="button"
                              onClick={() => openSystemSettings(resolvedAgent.settingsSection)}
                              className={`text-[10.5px] font-medium hover:underline inline-flex items-center gap-1 ${
                                theme === "light" ? "text-[#0B5CAB]" : "text-cyan-400"
                              }`}
                            >
                              <span>{t("切换 Agent", "Switch Agent")} ›</span>
                            </button>
                          </div>
                          <span className="text-[10.5px] opacity-80">
                            {t("沙箱边界受控 · 本人确认投递", "Sandboxed · Human-confirmed delivery")}
                          </span>
                        </div>
                      </div>
                    </div>

                    {opportunityError && (
                      <div
                        role="alert"
                        className={`p-3 rounded-xl border text-xs font-mono ${
                          theme === "light"
                            ? "bg-rose-50 border-rose-200 text-rose-800"
                            : "bg-rose-950/30 border-rose-500/35 text-rose-200"
                        }`}
                      >
                        <strong>{t("读取本地机会库失败：", "Failed to read local opportunity library: ")}</strong>
                        <span>{opportunityError}</span>
                      </div>
                    )}

                    {/* 当前聚焦的真实岗位摘要或空状态引导 */}
                    {activeJob ? (
                      <div className="space-y-2.5">
                        <div className={`p-3 rounded-xl border flex items-center justify-between gap-2 flex-wrap ${
                          theme === "light"
                            ? "bg-slate-50 border-slate-200 text-slate-800"
                            : "bg-black/40 border-white/10 text-cyan-300"
                        }`}>
                          <div className={`flex items-center gap-2 font-mono min-w-0 ${
                            theme === "light" ? "text-slate-900 font-semibold" : "text-cyan-300"
                          }`}>
                            <span className="font-bold text-cyan-600">&gt;</span>
                            <span className="truncate">/autopilot --target="{activeJob.company}" --pipeline=real</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setTerminalTab("inspector")}
                            className={`text-[10px] hover:underline flex items-center gap-1 font-mono font-bold shrink-0 ${
                              theme === "light" ? "text-amber-700" : "text-amber-300"
                            }`}
                          >
                            <span>{t(`[展开 #${activeNode.code} 工件]`, `[Expand #${activeNode.code} artifact]`)}</span>
                            <ChevronRight className="w-3 h-3" />
                          </button>
                        </div>

                        {jobs.length > 1 && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {jobs.map((j) => (
                              <button
                                key={j.id}
                                type="button"
                                onClick={() => setActiveJobId(j.id)}
                                className={`px-2 py-1 rounded-lg border text-[10.5px] font-mono transition-[transform,opacity,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${
                                  activeJob.id === j.id
                                    ? "bg-cyan-500 text-slate-950 border-cyan-400 font-bold"
                                    : theme === "light"
                                      ? "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
                                      : "bg-white/[0.04] border-white/10 text-slate-300 hover:bg-white/[0.08]"
                                }`}
                              >
                                {j.company} · {j.role}
                              </button>
                            ))}
                          </div>
                        )}

                        <div
                          data-job-id={activeJob.id}
                          className={`p-3.5 rounded-xl border space-y-2 ${
                            theme === "light"
                              ? "bg-white border-slate-200 shadow-sm text-slate-800"
                              : "bg-black/45 border-white/10 text-slate-200"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2 flex-wrap">
                            <div className="min-w-0">
                              <div className={`text-sm font-bold truncate ${theme === "light" ? "text-slate-900" : "text-white"}`}>
                                {activeJob.role}
                              </div>
                              <div className={`text-[11px] ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                                {activeJob.company} · {activeJob.sourcePlatform}
                              </div>
                            </div>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                              theme === "light"
                                ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                                : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                            }`}>
                              {stageLabel(activeJob.stage3D, t)}
                            </span>
                          </div>

                          <div className={`flex flex-wrap gap-2 text-[10.5px] font-mono ${theme === "light" ? "text-slate-600" : "text-slate-300"}`}>
                            <span>{t("地点: ", "Location: ")}{activeJob.city}</span>
                            <span>•</span>
                            <span>{t("薪资: ", "Salary: ")}{activeJob.salary}</span>
                            <span>•</span>
                            <span>{activeJob.workHours}</span>
                            <span>•</span>
                            <span>{t(`材料 ${activeJob.materialsCount} · 沟通 ${activeJob.communicationsCount}`, `Materials ${activeJob.materialsCount} · Comms ${activeJob.communicationsCount}`)}</span>
                          </div>

                          <div className={`text-[11px] ${theme === "light" ? "text-slate-700" : "text-slate-300"}`}>
                            {activeJob.nextAction}
                          </div>

                          <div className="pt-1 flex items-center gap-2 flex-wrap">
                            {onAnalyzeOpportunity && (
                              <button
                                type="button"
                                onClick={() => onAnalyzeOpportunity(activeJob.sourceJob)}
                                className="studio-dock-pill-active px-3.5 py-1.5 rounded-full text-[11px] font-bold transition-[transform,opacity,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
                              >
                                {t("送入顾问核验", "Run Advisor review")} ➔
                              </button>
                            )}
                            {onOpenOpportunity && (
                              <button
                                type="button"
                                onClick={() => onOpenOpportunity(activeJob.id)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-[transform,opacity,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${
                                  theme === "light"
                                    ? "bg-slate-100 border-slate-300 text-slate-800 hover:bg-slate-200"
                                    : "bg-white/10 border-white/15 text-slate-100 hover:bg-white/15"
                                }`}
                              >
                                {t("核对岗位记录", "Open saved record")}
                              </button>
                            )}
                            {activeJob.sourceUrl && (
                              <a
                                href={activeJob.sourceUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[11px] text-cyan-500 hover:underline font-mono ml-auto"
                              >
                                {t("查看原始发布链接", "Original source URL")} ↗
                              </a>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : loadingOpportunities ? (
                      <div className={`p-4 rounded-xl border text-xs font-mono ${
                        theme === "light" ? "bg-slate-50 border-slate-200 text-slate-600" : "bg-black/40 border-white/10 text-slate-400"
                      }`}>
                        {t("正在读取本地已保存的真实岗位…", "Loading locally saved opportunities…")}
                      </div>
                    ) : (
                      <EmptyState
                        compact
                        align="start"
                        icon={<Orbit size={18} />}
                        title={t("当前还没有接入真实岗位", "No real opportunities saved yet")}
                        description={t("本工坊严格只绑定本地真实机会库与 FactBase 事实经历；在保存首批岗位前，不注入任何模拟公司、薪资、ATS 分数或背调结论。", "This studio binds strictly to your saved opportunities and local FactBase—no demo companies, salaries, ATS scores, or synthetic checks are generated.")}
                        actions={<>
                          {onOpenOpportunitySources && (
                            <Button variant="primary" size="xs" onClick={onOpenOpportunitySources}>
                              {t("接入真实岗位", "Connect real opportunities")}
                            </Button>
                          )}
                          {onRefreshOpportunities && (
                            <Button variant="secondary" size="xs" onClick={onRefreshOpportunities}>
                              {t("刷新机会库", "Refresh library")}
                            </Button>
                          )}
                        </>}
                      />
                    )}

                    {/* 能力流程导航 */}
                    <div className="space-y-2 pt-1 font-mono">
                      {visibleCapabilityFlow.map((item) => (
                        <div key={item.id} className="space-y-0.5">
                          <div className={`flex items-center justify-between ${
                            theme === "light" ? "text-slate-800" : "text-slate-200"
                          }`}>
                            <div className="flex items-center gap-2">
                              <span
                                style={{ color: item.isCurrent ? currentAgent.primaryHex : "#64748B" }}
                                className="font-bold"
                              >
                                ●
                              </span>
                              <span className={`font-bold ${theme === "light" ? "text-slate-900" : "text-white"}`}>
                                #{item.code} {item.name}
                              </span>
                              <span className={`text-[11px] ${theme === "light" ? "text-slate-500" : "text-slate-400"}`}>
                                ({item.cmdTitle})
                              </span>
                            </div>
                          </div>
                          <div className={`pl-4 flex items-center justify-between gap-2 text-[11px] ${
                            theme === "light" ? "text-slate-600" : "text-slate-400"
                          }`}>
                            <span className="truncate">⎿ {formatNodeFlowSummary(item, projectionCtx, activeSignalSlice, t)}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveNodeIdx(item.id - 1);
                                setTerminalTab("inspector");
                              }}
                              className={`hover:underline font-bold shrink-0 ${
                                theme === "light" ? "text-cyan-700 hover:text-cyan-900" : "text-cyan-400"
                              }`}
                            >
                              {t("[查看工件 ➔]", "[Inspect node ➔]")}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  /* 深度工件舱 (Inspector) */
                  <div className="space-y-4">
                    {/* Node 01: 当前项目所选 Agent 与推理底座实时回执 */}
                    {activeNode.id === 1 && (
                      <div className={`p-3.5 rounded-xl border space-y-2.5 ${
                        theme === "light" ? "bg-slate-50 border-slate-200 shadow-sm" : "bg-black/45 border-white/10"
                      }`}>
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <StudioRuntimeIcon agentId={currentAgent.id} className="w-8 h-8 shrink-0" />
                            <div className="min-w-0">
                              <div className={`text-xs font-bold truncate ${theme === "light" ? "text-slate-900" : "text-white"}`}>
                                {resolvedAgent.consoleTitle}
                              </div>
                              <div className={`text-[11px] truncate ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                                {resolvedAgent.sourceDescription}
                              </div>
                            </div>
                          </div>
                          <span className={`text-[10px] px-2 py-0.5 rounded border font-bold ${
                            runtimeReady
                              ? theme === "light"
                                ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                                : "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                              : theme === "light"
                                ? "bg-amber-100 text-amber-900 border-amber-300"
                                : "bg-amber-500/20 text-amber-300 border-amber-500/30"
                          }`}>
                            {runtimeStatus}
                          </span>
                        </div>
                        <div className={`text-[11px] font-mono ${theme === "light" ? "text-slate-700" : "text-slate-300"}`}>
                          {t("当前生效规格：", "Active spec: ")}{resolvedAgent.detailSpec}
                        </div>
                        <div className="flex items-center gap-2 flex-wrap pt-0.5">
                          <button
                            type="button"
                            onClick={() => openSystemSettings("tools")}
                            className="studio-header-btn px-2.5 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1.5"
                          >
                            <Sliders className="w-3 h-3 text-cyan-500" />
                            <span>{t("切换统一 Agent 来源 (CLI / 底座)", "Switch Agent source (CLI / base)")}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openSystemSettings("connections")}
                            className="studio-header-btn px-2.5 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1.5"
                          >
                            <Code2 className="w-3 h-3 text-emerald-500" />
                            <span>{t("配置 API 模型 / ChatGPT 套餐", "Configure API model / ChatGPT plan")}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Node 06: JD 隐藏字符与逆向注入本地净化台 */}
                    {activeNode.id === 6 && (
                      <AutopilotJdGuardPanel theme={theme} activeJob={activeJob} />
                    )}

                    {/* Node 18: FactBase 真实项目 STAR 内联对练舱 */}
                    {activeNode.id === 18 && (
                      <AutopilotStarDrillPanel
                        theme={theme}
                        cards={candidateStarCards}
                        onProjectToHud={(activeIdx, lang) => {
                          const selectedCard = candidateStarCards[activeIdx];
                          void syncStarHudSession({
                            cards: candidateStarCards,
                            activeCardId: selectedCard?.id,
                            lang,
                            open: true,
                          });
                          triggerToast(
                            t("✦ 已投射至 STAR 提词 HUD", "Projected to STAR HUD"),
                            t("可按 ⌘+Shift+H 随时切换置顶毛玻璃提词窗", "Press ⌘+Shift+H anytime to toggle HUD"),
                          );
                        }}
                      />
                    )}

                    {/* Node 11: 简历润色 FactBase 绑定视图 */}
                    {activeNode.id === 11 && (
                      <div className="space-y-3">
                        <div className={`flex items-center justify-between pb-2 border-b gap-2 flex-wrap ${
                          theme === "light" ? "border-slate-200" : "border-white/10"
                        }`}>
                          <h3 className={`text-sm font-bold flex items-center gap-2 ${
                            theme === "light" ? "text-slate-900" : "text-cyan-300"
                          }`}>
                            <Code2 className="w-4 h-4 text-cyan-500" />
                            <span>{t(`结构化 Diff 准备 · 绑定本地 FactBase (${claimCount} 条要点)`, `Structured diff setup · linked to local FactBase (${claimCount} claims)`)}</span>
                          </h3>
                          <span className={`text-[10px] px-2 py-0.5 rounded border ${
                            theme === "light"
                              ? "bg-emerald-100 text-emerald-900 border-emerald-300 font-bold"
                              : "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                          }`}>
                            {t("0 虚构参数 · 仅保留事实锚定", "0 invented parameters · grounded in FactBase only")}
                          </span>
                        </div>

                        {activeJob ? (
                          <div className={`p-3.5 rounded-xl border space-y-2.5 ${
                            theme === "light" ? "bg-slate-50 border-slate-200 shadow-sm" : "bg-black/50 border-white/10"
                          }`}>
                            <div className="flex items-center justify-between text-[11px] gap-2 flex-wrap">
                              <span className={`font-bold ${theme === "light" ? "text-slate-900" : "text-white"}`}>
                                {activeJob.company} · {activeJob.role}
                              </span>
                              <span className="text-cyan-500 font-mono">
                                {t(`已存档材料 ${activeJob.materialsCount} 份 · 当前简历 ${resumeSectionCount} 段经历`, `Archived materials: ${activeJob.materialsCount} · Resume entries: ${resumeSectionCount}`)}
                              </span>
                            </div>
                            <p className={`text-[11px] leading-relaxed ${theme === "light" ? "text-slate-600" : "text-slate-300"}`}>
                              {t("结构化 old -> new 改写 Diff 仅在你将此真实岗位送入本地顾问并完成 FactBase 对齐后生成，此处不预设虚构改写结果。", "Structured old -> new rewrite diffs are produced only after Advisor reviews this saved job against your FactBase; no synthetic rewrites are pre-filled.")}
                            </p>
                            <div className="flex items-center gap-2 flex-wrap pt-1">
                              {onAnalyzeOpportunity && (
                                <button
                                  type="button"
                                  onClick={() => onAnalyzeOpportunity(activeJob.sourceJob)}
                                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-cyan-500 text-slate-950 hover:bg-cyan-400 transition-[transform,opacity,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
                                >
                                  {t("送入顾问生成 Diff 建议", "Send to Advisor for rewrite diffs")}
                                </button>
                              )}
                              {onOpenOpportunity && (
                                <button
                                  type="button"
                                  onClick={() => onOpenOpportunity(activeJob.id)}
                                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-[transform,opacity,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${
                                    theme === "light"
                                      ? "bg-white border-slate-300 text-slate-700 hover:bg-slate-100"
                                      : "bg-white/10 border-white/15 text-slate-200 hover:bg-white/15"
                                  }`}
                                >
                                  {t("查看岗位与已存档材料", "View job & materials")}
                                </button>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className={`p-3.5 rounded-xl border text-[11px] ${
                            theme === "light" ? "bg-slate-50 border-slate-200 text-slate-600" : "bg-black/40 border-white/10 text-slate-400"
                          }`}>
                            {t("请先保存并选择一个真实岗位，再生成基于 FactBase 的结构化简历润色 Diff。", "Save and select a real opportunity first before generating FactBase-anchored resume diffs.")}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Node 13: ATS / 版式与真实材料体检 */}
                    {activeNode.id === 13 && (
                      <div className="space-y-3">
                        <div className={`flex items-center justify-between pb-2 border-b gap-2 flex-wrap ${
                          theme === "light" ? "border-slate-200" : "border-white/10"
                        }`}>
                          <h3 className={`text-sm font-bold flex items-center gap-2 ${
                            theme === "light" ? "text-slate-900" : "text-cyan-300"
                          }`}>
                            <BookmarkCheck className="w-4 h-4 text-cyan-500" />
                            <span>{t("简历版式与真实投递材料状态", "Resume layout and real application material status")}</span>
                          </h3>
                          <span className={`text-[10px] font-bold ${
                            theme === "light" ? "text-emerald-700" : "text-emerald-400"
                          }`}>
                            {t("只展示本地真实计数 · 无预填评分", "Live local counts only · no pre-filled scores")}
                          </span>
                        </div>

                        <div className="grid grid-cols-3 gap-3 tabular-nums">
                          <div className={`p-3 rounded-xl border text-center ${
                            theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"
                          }`}>
                            <div className={`text-xl font-black ${theme === "light" ? "text-emerald-700" : "text-emerald-400"}`}>
                              {resumeSectionCount}
                            </div>
                            <div className={`text-[10px] mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                              {t("当前投影简历经历", "Projected resume entries")}
                            </div>
                          </div>
                          <div className={`p-3 rounded-xl border text-center ${
                            theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"
                          }`}>
                            <div className={`text-xl font-black ${theme === "light" ? "text-cyan-700" : "text-cyan-400"}`}>
                              {claimCount}
                            </div>
                            <div className={`text-[10px] mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                              {t("FactBase 可用事实要点", "Available FactBase claims")}
                            </div>
                          </div>
                          <div className={`p-3 rounded-xl border text-center ${
                            theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"
                          }`}>
                            <div className={`text-xl font-black ${theme === "light" ? "text-amber-700" : "text-amber-400"}`}>
                              {activeJob ? activeJob.materialsCount : 0}
                            </div>
                            <div className={`text-[10px] mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                              {t("该岗位已存档材料快照", "Archived job snapshots")}
                            </div>
                          </div>
                        </div>

                        <div className={`p-3 rounded-xl border text-[11px] space-y-2 ${
                          theme === "light" ? "bg-slate-50 border-slate-200 text-slate-700" : "bg-[#0B121C] border-[#1E2E42] text-slate-300"
                        }`}>
                          {activeJob ? (
                            <>
                              <div className="font-bold">
                                {activeJob.company} · {activeJob.role}
                              </div>
                              <div>
                                {t("如需核查该岗位的关键词覆盖与版式适配，请送入顾问运行实时比对，不要依赖预设虚假百分比。", "Run Advisor against this saved job to inspect keyword fit and formatting with real execution receipts.")}
                              </div>
                            </>
                          ) : (
                            <div>
                              {t("保存真实岗位并在顾问中心执行分析后，这里会关联对应岗位的材料快照数量。", "Save a real opportunity and analyze it in Advisor to track archived material snapshots here.")}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Node 10: 企业来源与原始链接核对 */}
                    {activeNode.id === 10 && (
                      <div className="space-y-3">
                        <div className={`flex items-center justify-between pb-2 border-b gap-2 flex-wrap ${
                          theme === "light" ? "border-slate-200" : "border-white/10"
                        }`}>
                          <h3 className={`text-sm font-bold flex items-center gap-2 ${
                            theme === "light" ? "text-slate-900" : "text-cyan-300"
                          }`}>
                            <ShieldCheck className="w-4 h-4 text-cyan-500" />
                            <span>
                              {activeJob
                                ? `${activeJob.company} · ${t("来源与原始记录核对", "Source and provenance check")}`
                                : t("企业来源与原始记录核对", "Source and provenance check")}
                            </span>
                          </h3>
                          <span className={`text-[10px] font-bold ${
                            theme === "light" ? "text-emerald-700" : "text-emerald-400"
                          }`}>
                            {t("以已保存记录与原链接为准", "Grounded in saved record & source URL")}
                          </span>
                        </div>

                        {activeJob ? (
                          <>
                            <div className="grid grid-cols-2 gap-3 text-[11px]">
                              <div className={`p-3 rounded-xl border ${
                                theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"
                              }`}>
                                <span className={theme === "light" ? "text-slate-500" : "text-slate-400"}>{t("采集来源平台：", "Source platform: ")}</span>
                                <div className={`font-bold mt-1 ${theme === "light" ? "text-slate-900" : "text-white"}`}>
                                  {activeJob.sourcePlatform}
                                </div>
                              </div>
                              <div className={`p-3 rounded-xl border ${
                                theme === "light" ? "bg-slate-50 border-slate-200" : "bg-black/40 border-white/10"
                              }`}>
                                <span className={theme === "light" ? "text-slate-500" : "text-slate-400"}>{t("地点 / 披露薪资：", "Location / disclosed salary: ")}</span>
                                <div className={`font-bold mt-1 ${theme === "light" ? "text-slate-900" : "text-white"}`}>
                                  {activeJob.city} · {activeJob.salary}
                                </div>
                              </div>
                            </div>

                            <div className={`p-3 rounded-xl border text-[11px] ${
                              theme === "light"
                                ? "bg-cyan-50 border-cyan-200 text-cyan-950"
                                : "bg-cyan-950/25 border-cyan-500/30 text-cyan-200"
                            }`}>
                              <div className={`font-bold mb-1 ${theme === "light" ? "text-cyan-800" : "text-cyan-400"}`}>
                                {t("原始发布链接：", "Original posting URL: ")}
                              </div>
                              {activeJob.sourceUrl ? (
                                <a href={activeJob.sourceUrl} target="_blank" rel="noreferrer" className="underline break-all">
                                  {activeJob.sourceUrl}
                                </a>
                              ) : (
                                <p>{t("未附带原始链接；工商信息、劳动仲裁与真伪验证需打开原站点或由用户自行补录。", "No source URL saved yet; verify company registration and original posting manually or link its URL.")}</p>
                              )}
                            </div>

                            <div className={`p-3 rounded-xl border text-[11px] space-y-2 ${
                              theme === "light"
                                ? "bg-slate-50 border-slate-200 text-slate-700"
                                : "bg-black/40 border-white/10 text-slate-300"
                            }`}>
                              <div className="font-bold">
                                {t(`沟通记录 (${activeJob.communicationsCount}) · 下一步跟进：`, `Communications (${activeJob.communicationsCount}) · Next action:`)}
                              </div>
                              <p>{activeJob.nextAction}</p>
                            </div>
                          </>
                        ) : (
                          <div className={`p-3.5 rounded-xl border text-[11px] ${
                            theme === "light" ? "bg-slate-50 border-slate-200 text-slate-600" : "bg-black/40 border-white/10 text-slate-400"
                          }`}>
                            {t("保存真实岗位后，此处会展示其采集来源、发布链接与沟通记录。", "Save a real opportunity to inspect its source platform, original link, and follow-up records here.")}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Node 19: 薪酬与时薪模拟器 */}
                    {activeNode.id === 19 && (
                      <div className="space-y-3.5">
                        <div className={`flex items-center justify-between gap-2 flex-wrap pb-2 border-b ${
                          theme === "light" ? "border-slate-200" : "border-white/10"
                        }`}>
                          <h3 className={`text-sm font-bold flex items-center gap-2 ${
                            theme === "light" ? "text-slate-900" : "text-cyan-300"
                          }`}>
                            <Activity className="w-4 h-4 text-cyan-500" />
                            <span>{t("7级个税 + 五险一金 + 通勤真实净时薪测算", "7-Bracket IIT + Social Fund + Commute True Hourly")}</span>
                          </h3>
                          <div className="flex items-center gap-1 flex-wrap font-mono text-[10px]">
                            {(Object.keys(CITY_SOCIAL_PRESETS) as CompensationCityId[]).map((cid) => (
                              <button
                                key={cid}
                                type="button"
                                onClick={() => setSimCity(cid)}
                                className={`px-2 py-0.5 rounded border transition-colors ${
                                  simCity === cid
                                    ? "bg-cyan-500 text-slate-950 border-cyan-400 font-bold"
                                    : theme === "light"
                                      ? "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                                      : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
                                }`}
                              >
                                {cid === "shanghai"
                                  ? t("上海", "SH")
                                  : cid === "suzhou_sip"
                                    ? t("苏州园区", "SZ-SIP")
                                    : cid === "beijing"
                                      ? t("北京", "BJ")
                                      : cid === "shenzhen"
                                        ? t("深圳", "SZ")
                                        : t("杭州", "HZ")}
                              </button>
                            ))}
                          </div>
                        </div>

                        {activeJob && (
                          <div className={`p-2.5 rounded-xl border text-[11px] flex items-center justify-between gap-2 ${
                            theme === "light" ? "bg-slate-50 border-slate-200 text-slate-700" : "bg-black/35 border-white/10 text-slate-300"
                          }`}>
                            <span>{t(`参考岗位 (${activeJob.company}) 披露薪资：`, `Disclosed salary for ${activeJob.company}: `)}</span>
                            <strong>{activeJob.salary}</strong>
                          </div>
                        )}

                        <div
                          style={{
                            backgroundColor: "var(--ap-tone-38)",
                            borderColor: "var(--ap-tone-39)",
                          }}
                          className="p-3.5 rounded-xl border flex items-center justify-between gap-3 flex-wrap"
                        >
                          <div>
                            <div className={`text-[10px] ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                              {t("真实税后综合净时薪 (含单位公积金 / 计入通勤耗时)", "True post-tax hourly value (incl. employer fund & commute)")}
                            </div>
                            <div className={`text-3xl font-black mt-1 tabular-nums ${
                              theme === "light" ? "text-amber-600" : "text-amber-400"
                            }`}>
                              ¥{netHourlyWage} / hr
                            </div>
                            <div className={`text-[10.5px] font-mono mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-300"}`}>
                              {t(
                                `年税后纯现金 ¥${compEconomics.annualNetCashCny.toLocaleString()} · 双边公积金 ¥${compEconomics.annualDualSideFundCny.toLocaleString()}`,
                                `Net cash ¥${compEconomics.annualNetCashCny.toLocaleString()} · Dual fund ¥${compEconomics.annualDualSideFundCny.toLocaleString()}`,
                              )}
                            </div>
                          </div>
                          <div className="text-right">
                            <span className={`px-2 py-1 rounded font-bold text-xs border inline-block ${
                              theme === "light"
                                ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                                : "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                            }`}>
                              {compEconomics.optimalTaxMode === "separate"
                                ? t("年终单独计税更优", "Separate bonus tax optimal")
                                : t("年终并入综合更优", "Combined bonus tax optimal")}
                            </span>
                            <div className={`text-[10px] mt-1 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                              {t("用户参数模拟，非岗位实际待遇承诺", "User slider model, not an offer guarantee")}
                            </div>
                          </div>
                        </div>

                        {compEconomics.cliffWarning && (
                          <div className={`p-2.5 rounded-lg border text-[10.5px] font-mono ${
                            theme === "light" ? "bg-amber-50 border-amber-300 text-amber-900" : "bg-amber-950/35 border-amber-500/40 text-amber-200"
                          }`}>
                            {t(
                              `⚠ 年终奖盲区提示：当前年终超出 ¥${compEconomics.cliffWarning.threshold.toLocaleString()} 临界点 ¥${compEconomics.cliffWarning.excessAmount.toLocaleString()}，若谈入日常月薪可少缴税 ¥${compEconomics.cliffWarning.netGainIfTrimmedToThreshold.toLocaleString()}。`,
                              `⚠ Bonus cliff: exceeds ¥${compEconomics.cliffWarning.threshold.toLocaleString()} by ¥${compEconomics.cliffWarning.excessAmount.toLocaleString()}; shifting excess to base saves ¥${compEconomics.cliffWarning.netGainIfTrimmedToThreshold.toLocaleString()}.`,
                            )}
                          </div>
                        )}

                        {/* 滑块调节 */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-[11px]">
                          <div>
                            <div className={`flex justify-between mb-1 ${
                              theme === "light" ? "text-slate-700 font-bold" : "text-slate-300"
                            }`}>
                              <span>{t(`月薪 Base: ${simBaseK}k`, `Monthly base: ${simBaseK}k`)}</span>
                              <span className={theme === "light" ? "text-cyan-800" : "text-cyan-400"}>
                                {t(`税前总包: ¥${simBaseK * simMonths}k`, `Gross: ¥${simBaseK * simMonths}k`)}
                              </span>
                            </div>
                            <input
                              type="range"
                              min="20"
                              max="80"
                              value={simBaseK}
                              onChange={(e) => setSimBaseK(Number(e.target.value))}
                              className="w-full accent-cyan-500"
                            />
                          </div>

                          <div>
                            <div className={`flex justify-between mb-1 ${
                              theme === "light" ? "text-slate-700 font-bold" : "text-slate-300"
                            }`}>
                              <span>{t(`年终月数: ${simMonths} 薪`, `Package months: ${simMonths}`)}</span>
                              <span className={theme === "light" ? "text-cyan-800" : "text-cyan-400"}>
                                {t(`月均税后现金: ¥${compEconomics.monthlyNetCashAvgCny.toLocaleString()}`, `Avg net/mo: ¥${compEconomics.monthlyNetCashAvgCny.toLocaleString()}`)}
                              </span>
                            </div>
                            <input
                              type="range"
                              min="12"
                              max="24"
                              value={simMonths}
                              onChange={(e) => setSimMonths(Number(e.target.value))}
                              className="w-full accent-cyan-500"
                            />
                          </div>

                          <div>
                            <div className={`flex justify-between mb-1 ${
                              theme === "light" ? "text-slate-700 font-bold" : "text-slate-300"
                            }`}>
                              <span>{t(`每周工时: ${simWeeklyHours}h`, `Weekly hours: ${simWeeklyHours}h`)}</span>
                              <span className={theme === "light" ? "text-emerald-700" : "text-emerald-400"}>
                                {t("50 工作周/年", "50 wks/yr")}
                              </span>
                            </div>
                            <input
                              type="range"
                              min="35"
                              max="60"
                              step="2.5"
                              value={simWeeklyHours}
                              onChange={(e) => setSimWeeklyHours(Number(e.target.value))}
                              className="w-full accent-amber-500"
                            />
                          </div>

                          <div>
                            <div className={`flex justify-between mb-1 ${
                              theme === "light" ? "text-slate-700 font-bold" : "text-slate-300"
                            }`}>
                              <span>{t(`单程通勤: ${simCommuteMinutes} 分钟`, `One-way commute: ${simCommuteMinutes}m`)}</span>
                              <span className={theme === "light" ? "text-emerald-700" : "text-emerald-400"}>
                                {t("240 通勤日/年", "240 days/yr")}
                              </span>
                            </div>
                            <input
                              type="range"
                              min="0"
                              max="90"
                              step="5"
                              value={simCommuteMinutes}
                              onChange={(e) => setSimCommuteMinutes(Number(e.target.value))}
                              className="w-full accent-amber-500"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Node 20: 沙箱应用工坊（原位双分段 + 2×2 双列网格，零遮挡） */}
                    {activeNode.id === 20 && (
                      <div className="space-y-3">
                        <div className={`flex flex-col gap-2 pb-2 border-b ${
                          theme === "light" ? "border-slate-200" : "border-white/10"
                        }`}>
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <h3 className={`text-sm font-bold flex items-center gap-2 ${
                              theme === "light" ? "text-slate-900" : "text-cyan-300"
                            }`}>
                              <Layers className="w-4 h-4 text-cyan-500 shrink-0" />
                              <span>
                                {sandboxSubTab === "presets"
                                  ? t("内置微应用 · 手工选择预设", "Built-in micro-apps · pick a preset manually")
                                  : t("本地模型编码实验台 · QuickJS 隔离验证", "Local model coding lab · QuickJS verification")}
                              </span>
                            </h3>

                            <div className="flex items-center gap-1.5">
                              <div className={`flex items-center gap-1 p-0.5 rounded-full border text-[10.5px] font-mono ${
                                theme === "light" ? "bg-slate-100 border-slate-300" : "bg-black/40 border-white/15"
                              }`}>
                                <button
                                  type="button"
                                  onClick={() => setSandboxSubTab("presets")}
                                  className={`px-2.5 py-0.5 rounded-full font-bold transition-transform duration-150 active:scale-[0.97] ${
                                    sandboxSubTab === "presets"
                                      ? "studio-dock-pill-active"
                                      : theme === "light"
                                        ? "text-slate-600 hover:text-slate-900"
                                        : "text-slate-300 hover:text-white"
                                  }`}
                                >
                                  {t(`微应用舱 (${Object.keys(PRESET_MICRO_APP_TEMPLATES).length})`, `Micro-apps (${Object.keys(PRESET_MICRO_APP_TEMPLATES).length})`)}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSandboxSubTab("coding")}
                                  className={`px-2.5 py-0.5 rounded-full font-bold transition-transform duration-150 active:scale-[0.97] ${
                                    sandboxSubTab === "coding"
                                      ? "studio-dock-pill-active"
                                      : theme === "light"
                                        ? "text-slate-600 hover:text-slate-900"
                                        : "text-slate-300 hover:text-white"
                                  }`}
                                >
                                  {t("QuickJS 实验台", "QuickJS Lab")}
                                </button>
                              </div>
                            </div>
                          </div>

                          {sandboxSubTab === "presets" && (
                            <div className="flex items-center justify-between gap-2 flex-wrap text-[10px] font-mono">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className={`px-2 py-0.5 rounded border ${
                                  theme === "light" ? "bg-slate-100 text-slate-700 border-slate-300" : "bg-white/5 text-slate-300 border-white/10"
                                }`}>
                                  {t("① 核对内置模板", "1. Check built-in template")}
                                </span>
                                <span className="text-slate-400">➔</span>
                                <span className={`px-2 py-0.5 rounded border ${
                                  theme === "light" ? "bg-cyan-50 text-cyan-800 border-cyan-300" : "bg-cyan-950/40 text-cyan-300 border-cyan-500/30"
                                }`}>
                                  {t("② 宿主编译与回执", "2. Host compiles & signs receipt")}
                                </span>
                                <span className="text-slate-400">➔</span>
                                <span className={`px-2 py-0.5 rounded border ${
                                  theme === "light" ? "bg-amber-50 text-amber-800 border-amber-300" : "bg-amber-950/40 text-amber-300 border-amber-500/30"
                                }`}>
                                  {t("③ 勾选记录并打开", "3. Pick records & open")}
                                </span>
                              </div>
                              <span className={`px-2 py-0.5 rounded font-bold ${
                                theme === "light"
                                  ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                                  : "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                              }`}>
                                {t("不调用模型", "No model call")}
                              </span>
                            </div>
                          )}
                        </div>

                        {sandboxSubTab === "presets" ? (
                          <>
                            {/* 实时编译状态横幅 */}
                            {buildStatus === "building" && (
                              <div className={`p-3 rounded-xl border flex items-center gap-3 animate-pulse ${
                                theme === "light"
                                  ? "bg-cyan-50 border-cyan-300 text-cyan-900"
                                  : "bg-cyan-950/40 border-cyan-500/40 text-cyan-200"
                              }`}>
                                <Loader2 className="w-4 h-4 animate-spin text-cyan-500 shrink-0" />
                                <div className="text-xs font-mono">
                                  <div className="font-bold">{t("正在等待内置预设构建回执", "Waiting for the built-in preset build receipt")}</div>
                                  <div className="text-[11px] opacity-80 mt-0.5">{buildingStep}</div>
                                </div>
                              </div>
                            )}

                            {/* 2×2 双列紧凑微应用矩阵：首屏零遮挡看全 4 套实战工具 */}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                              {Object.entries(PRESET_MICRO_APP_TEMPLATES).map(([appId, tmpl]) => {
                                const isInstalled = installedMicroApps.some((a) => a.appId === appId);
                                const installedApp = installedMicroApps.find((a) => a.appId === appId);
                                const isCompilingThis = buildingAppId === appId;

                                return (
                                  <div
                                    key={appId}
                                    className={`p-3 rounded-xl border flex flex-col justify-between transition-colors duration-150 ${
                                      isInstalled
                                        ? theme === "light"
                                          ? "bg-emerald-50/50 border-emerald-300 shadow-sm"
                                          : "bg-emerald-950/20 border-emerald-500/30"
                                        : theme === "light"
                                          ? "bg-slate-50 border-slate-200 hover:border-slate-300"
                                          : "bg-black/40 border-white/10 hover:border-white/20"
                                    }`}
                                  >
                                    <div className="flex items-start gap-2.5 min-w-0">
                                      <div className="w-8 h-8 rounded-lg flex items-center justify-center text-lg bg-gradient-to-br from-amber-400 to-cyan-400 shadow-sm shrink-0">
                                        {tmpl.icon}
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                          <span className={`font-bold text-xs ${theme === "light" ? "text-slate-900" : "text-white"}`}>
                                            {tmpl.name}
                                          </span>
                                          <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-black/10 dark:bg-white/10 text-slate-500 dark:text-slate-400">
                                            v{tmpl.version}
                                          </span>
                                          {isInstalled && (
                                            <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5">
                                              <CheckCircle2 size={11} />
                                              {installedApp?.pinnedToDock ? t("已固定", "Pinned") : t("已安装", "Installed")}
                                            </span>
                                          )}
                                        </div>
                                        <p className={`text-[11px] mt-1 line-clamp-2 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                                          {tmpl.description}
                                        </p>
                                      </div>
                                    </div>

                                    <div className="mt-2.5 pt-2 border-t flex items-center justify-between gap-2 flex-wrap border-black/5 dark:border-white/5">
                                      <div className="flex items-center gap-1 flex-wrap text-[9.5px] font-mono opacity-85">
                                        <Lock size={10} className="text-cyan-500 shrink-0" />
                                        {tmpl.grantedScopes.map((scope) => (
                                          <span
                                            key={scope}
                                            className={`px-1.5 py-0.5 rounded ${
                                              theme === "light"
                                                ? "bg-slate-200/80 text-slate-700"
                                                : "bg-white/10 text-slate-300"
                                            }`}
                                          >
                                            {scope}
                                          </span>
                                        ))}
                                      </div>

                                      <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                                        {isInstalled && installedApp ? (
                                          <>
                                            <button
                                              type="button"
                                              onClick={() => handleOpenInstalledApp(installedApp)}
                                              className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-gradient-to-r from-emerald-500 to-cyan-500 text-slate-950 hover:brightness-110 shadow flex items-center gap-1 transition-transform duration-150 active:scale-[0.97]"
                                            >
                                              <span>{t("唤起沙箱", "Launch")} ➔</span>
                                            </button>
                                            <button
                                              type="button"
                                              disabled={buildStatus === "building"}
                                              onClick={() => handleTriggerSandboxBuild(appId)}
                                              className={`px-2 py-1 rounded-lg text-[10.5px] font-medium border transition-[transform,opacity,border-color] duration-150 active:scale-[0.97] ${
                                                theme === "light"
                                                  ? "border-slate-300 text-slate-600 hover:bg-slate-100"
                                                  : "border-white/10 text-slate-400 hover:bg-white/10"
                                              }`}
                                              title={t("请宿主重新核对并编译内置模板", "Ask the host to re-check and compile")}
                                            >
                                              {t("重编", "Rebuild")}
                                            </button>
                                          </>
                                        ) : (
                                          <button
                                            type="button"
                                            disabled={buildStatus === "building"}
                                            onClick={() => handleTriggerSandboxBuild(appId)}
                                            className="studio-dock-pill-active px-3 py-1 rounded-full text-[11px] font-bold flex items-center gap-1 transition-[transform,opacity,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] disabled:opacity-50"
                                          >
                                            {isCompilingThis ? (
                                              <>
                                                <Loader2 size={11} className="animate-spin" />
                                                <span>{t("等待回执…", "Building…")}</span>
                                              </>
                                            ) : (
                                              <>
                                                <Zap size={11} />
                                                <span>{t("编译并审阅权限", "Compile & review")} ➔</span>
                                              </>
                                            )}
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </>
                        ) : (
                          <SandboxCodingLab />
                        )}
                      </div>
                    )}

                    {/* 其余节点的实时 AgentTaskKernel 运行状态面板 + 岗位实证切片 */}
                    {![10, 11, 13, 19, 20].includes(activeNode.id) && (
                      <AutopilotNodeInspector
                        node={activeNode}
                        theme={theme}
                        savedJobsCount={jobs.length}
                        claimCount={claimCount}
                        telemetry={kernelTelemetry}
                        activeJob={activeJob}
                        onOpenOpportunitySources={onOpenOpportunitySources}
                        onAnalyzeActiveJob={activeJob && onAnalyzeOpportunity ? () => onAnalyzeOpportunity(activeJob.sourceJob) : undefined}
                        onOpenActiveRecord={activeJob && onOpenOpportunity ? () => onOpenOpportunity(activeJob.id) : undefined}
                        onOpenStarHud={() => toggleStarHudSession(candidateStarCards)}
                      />
                    )}
                  </div>
                )}
              </div>

              {/* 控制台底部状态栏 */}
              <div
                style={{
                  backgroundColor: "var(--ap-tone-35)",
                  borderColor: "var(--ap-tone-36)",
                }}
                className={`min-h-8 py-1.5 px-3 sm:px-4 border-t flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[10px] shrink-0 ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${autoLoopPlaying ? "bg-emerald-400 animate-pulse" : "bg-cyan-500"}`} />
                  <span className="truncate">
                    {activeJob
                      ? t(`当前目标：${activeJob.company} · ${activeJob.role}`, `Active target: ${activeJob.company} · ${activeJob.role}`)
                      : t("未选定目标岗位 · ←/→ 切换节点 · Space 巡览工序", "No target job selected · ←/→ step nodes · Space to preview")}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                  <span>{t(`实证点亮 ${verifiedStageCount}/20`, `Verified ${verifiedStageCount}/20`)}</span>
                  <span>•</span>
                  <span>{jobs.length}{t(" 岗位", " jobs")} · FactBase {claimCount}</span>
                  <span>•</span>
                  <span style={{ color: agentTextColor }} className="font-bold">
                    {currentAgent.shortName}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 3D 机会金库模式 */}
        {(workspaceMode === "space3d" || workspaceMode === "split") && (
          <div className="w-full h-full max-w-[1400px] overflow-y-auto p-4 flex flex-col justify-between">
            <div className={`flex items-center justify-between pb-3 border-b gap-2 flex-wrap ${
              theme === "light" ? "border-slate-200" : "border-white/10"
            }`}>
              <div className="font-mono">
                <h2 className={`text-base font-bold flex items-center gap-2 ${
                  theme === "light" ? "text-slate-900" : "text-white"
                }`}>
                  <Orbit className="w-4 h-4 text-cyan-500" />
                  <span>{t(`3D 机会金库 · 立体背调卡册 (${collected3DJobs.length})`, `3D opportunity vault · research card album (${collected3DJobs.length})`)}</span>
                </h2>
                <p className={`text-[11px] ${theme === "light" ? "text-slate-600" : "text-slate-400"}`}>
                  {t("仅展示本地机会库已保存的真实岗位；支持 3D 悬停光影、180° 翻转查看跟进与材料快照，并一键送入顾问。", "Displays only real saved opportunities; hover for 3D lighting, flip 180° for follow-up & materials, or send directly to Advisor.")}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSpace3DLayout(space3DLayout === "grid" ? "carousel" : "grid")}
                  className="studio-vault-secondary-btn px-3 py-1 rounded-lg text-xs font-mono border whitespace-nowrap"
                >
                  {space3DLayout === "grid" ? t("切换 3D 环视轮播", "Switch to 3D carousel") : t("切换 2x2 网格", "Switch to 2x2 grid")}
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspaceMode("studio")}
                  className="studio-vault-primary-btn px-3 py-1 rounded-lg text-xs font-mono font-bold whitespace-nowrap shadow"
                >
                  {t("返回 20-Node 工坊", "Back to the 20-Node studio")}
                </button>
              </div>
            </div>

            {/* 3D 卡片网格或真实空状态 */}
            {collected3DJobs.length > 0 ? (
              <div className={`grid gap-4 my-auto py-4 ${
                space3DLayout === "carousel"
                  ? "grid-cols-1 md:grid-cols-2 max-w-[920px] mx-auto w-full"
                  : "grid-cols-1 md:grid-cols-2 lg:grid-cols-4"
              }`}>
                {collected3DJobs.map((j) => (
                  <CyberJobCard3D
                    key={j.id}
                    job={j}
                    agent={currentAgent}
                    isFlipped={Boolean(flipped3DMap[j.id])}
                    stageLabelText={stageLabel(j.stage3D, t)}
                    onToggleFlip={() => setFlipped3DMap((p) => ({ ...p, [j.id]: !p[j.id] }))}
                    onAnalyze={onAnalyzeOpportunity}
                    onOpenRecord={onOpenOpportunity}
                    onInspectInStudio={(id) => {
                      setActiveJobId(id);
                      setWorkspaceMode("studio");
                      triggerToast(t(`✦ 载入工坊：${j.company}`, `Studio loaded: ${j.company}`), t("已载入该真实岗位与执行节点", "Loaded saved opportunity into studio"));
                    }}
                    theme={theme}
                  />
                ))}
              </div>
            ) : (
              <div className={`my-auto mx-auto max-w-lg p-6 rounded-2xl border text-center space-y-3 ${
                theme === "light" ? "bg-white border-slate-200 shadow-sm text-slate-700" : "bg-[#0B121D] border-[#1E2E42] text-slate-300"
              }`}>
                <div className={`text-base font-bold ${theme === "light" ? "text-slate-900" : "text-white"}`}>
                  {t("3D 机会金库暂无真实收藏岗位", "No real saved opportunities in the 3D vault yet")}
                </div>
                <p className="text-xs leading-relaxed opacity-85">
                  {t("接入并保存任意真实招聘岗位后，系统会在这里生成对应 3D 机会立体卡，零虚构公司与薪资。", "Save any real job opportunity to see its 3D opportunity card here—no demo companies or fabricated pay are injected.")}
                </p>
                <div className="flex items-center justify-center gap-2 pt-1">
                  {onOpenOpportunitySources && (
                    <button
                      type="button"
                      onClick={onOpenOpportunitySources}
                      className="studio-vault-primary-btn px-3.5 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap"
                    >
                      {t("接入真实岗位", "Connect real opportunities")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setWorkspaceMode("studio")}
                    className="studio-vault-secondary-btn px-3.5 py-1.5 rounded-lg text-xs font-bold border whitespace-nowrap"
                  >
                    {t("返回 20-Node 工坊", "Back to the 20-Node studio")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* ====================================================================
          3. 底部 CONTROL TRAY & DOCK 栏
         ==================================================================== */}
      <footer
        aria-label={t("工坊控制 Dock", "Studio control Dock")}
        className="studio-dock relative z-30 px-4 pt-1 pb-2 flex items-center justify-between gap-2 shrink-0 font-sans text-xs select-none"
      >
        {/* 左侧：当前循环节点信息（精炼不截断） */}
        <div className="studio-dock__panel studio-dock__status flex items-center gap-1.5">
          <div className="flex items-center gap-1.5 font-semibold whitespace-nowrap shrink-0" style={{ color: agentTextColor }}>
            <span>✦</span>
            <span>{currentAgent.shortName}</span>
          </div>
          <span className="opacity-35 shrink-0">·</span>
          <span className={theme === "light" ? "text-slate-700 font-medium" : "text-slate-300"}>
            <span className="font-mono tabular-nums opacity-75">#{activeNode.code}</span> {activeNode.name}
          </span>
        </div>

        {/* 中间：ASCII 进度条与模式切换 */}
        <div className="studio-dock__panel studio-dock__modes hidden md:flex items-center gap-2 shrink-0">
          <div className={`hidden 2xl:flex items-center gap-1.5 text-[11px] tabular-nums whitespace-nowrap shrink-0 ${
            theme === "light" ? "text-slate-600" : "text-slate-400"
          }`}>
            <span className={`font-bold ${theme === "light" ? "text-cyan-700" : "text-cyan-400"}`}>{asciiBar}</span>
            <span>{progressPercent}%</span>
          </div>

          <div className={`studio-dock__mode-group flex items-center gap-1 p-0.5 rounded-full border shrink-0 ${
            theme === "light" ? "bg-slate-100/90 border-slate-300/80" : "bg-[#0E141F] border-white/12"
          }`}>
            <button
              type="button"
              onClick={() => setWorkspaceMode("studio")}
              className={`studio-dock-pill px-2.5 py-1 rounded-full text-[10.5px] font-bold whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${
                workspaceMode === "studio"
                  ? "studio-dock-pill-active"
                  : "studio-dock-mode-btn"
              }`}
            >
              {t("20-Node 工坊", "20-Node studio")}
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceMode("space3d")}
              className={`studio-dock-pill px-2.5 py-1 rounded-full text-[10.5px] font-bold whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] ${
                workspaceMode === "space3d"
                  ? "studio-dock-pill-active"
                  : "studio-dock-mode-btn"
              }`}
            >
              {t(`3D 机会金库 (${collected3DJobs.length})`, `3D opportunity vault (${collected3DJobs.length})`)}
            </button>
            <button
              type="button"
              onClick={() => toggleStarHudSession(candidateStarCards)}
              className="studio-dock-pill studio-dock-hud-btn px-2.5 py-1 rounded-full text-[10.5px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
              title={t("切换/呼出 STAR 面试置顶提词 HUD 悬浮窗 (快捷键 ⌘+Shift+H)", "Toggle the STAR interview prompter HUD (shortcut ⌘+Shift+H)")}
            >
              <Mic className="w-3 h-3 text-emerald-500 shrink-0" />
              <span>{t("STAR 提词 HUD", "STAR prompter HUD")}</span>
            </button>
          </div>
        </div>

        {/* 右侧：步进控制器与 Dock 入口 */}
        <div className="studio-dock__panel studio-dock__controls flex items-center gap-1.5 shrink-0">
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                setAutoLoopPlaying(false);
                setActiveNodeIdx((p) => (p - 1 + STUDIO_20_NODES.length) % STUDIO_20_NODES.length);
              }}
              className="studio-dock-step-btn p-1.5 rounded-full border shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
              title={t("上一步", "Previous")}
            >
              <SkipBack className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setAutoLoopPlaying((p) => !p)}
              disabled={!runtimeReady}
              title={runtimeReady ? t("仅预览工序，不执行真实任务", "Preview the process only; no real task is run") : t("请先在系统设置中配置可用 Agent", "Configure an available Agent in System settings first")}
              className={`studio-dock-pill px-2.5 py-1 rounded-full font-bold flex items-center gap-1 whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] disabled:cursor-not-allowed ${
                autoLoopPlaying ? "studio-dock-pill-active" : "studio-dock-play-btn"
              }`}
            >
              {autoLoopPlaying ? <Pause className="w-3.5 h-3.5 shrink-0" /> : <Play className="w-3.5 h-3.5 shrink-0" />}
              <span>{!runtimeReady ? t("Agent 未就绪", "Agent not ready") : autoLoopPlaying ? t("预览中", "Previewing") : t("播放工序", "Play process")}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setAutoLoopPlaying(false);
                setActiveNodeIdx((p) => (p + 1) % STUDIO_20_NODES.length);
              }}
              className="studio-dock-step-btn p-1.5 rounded-full border shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
              title={t("下一步", "Next")}
            >
              <SkipForward className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => toggleStarHudSession(candidateStarCards)}
            className="studio-dock-pill studio-dock-hud-btn studio-mobile-hud-btn px-2.5 py-1 rounded-full text-[10.5px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
            title={t("呼出 STAR 提词 HUD (⌘+Shift+H)", "Toggle STAR prompter HUD (⌘+Shift+H)")}
          >
            <Mic className="w-3 h-3 text-emerald-500 shrink-0" />
            <span>{t("STAR HUD", "STAR HUD")}</span>
          </button>

          <button
            type="button"
            onClick={() => setConveyorShiftMode((p) => !p)}
            data-active={conveyorShiftMode ? "true" : undefined}
            className="studio-dock-pill studio-dock-toggle-btn studio-conveyor-toggle px-2.5 py-1 rounded-full text-[10.5px] border whitespace-nowrap shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
          >
            {t("履带旋转: ", "Conveyor rotation: ")}{conveyorShiftMode ? "ON" : "OFF"}
          </button>

          {/* 沙箱微应用挂载提示 */}
          <div className="studio-dock-pill studio-dock-microapps hidden xl:flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[10.5px] whitespace-nowrap shrink-0">
            <Layers className="w-3 h-3 text-cyan-500 shrink-0" />
            <span>{t(`已安装微应用 (${installedMicroApps.length})`, `Installed micro-apps (${installedMicroApps.length})`)}</span>
          </div>
        </div>
      </footer>

      {/* 沙箱应用安全审计与授权门禁 (HITL Gate) */}
      <MicroAppPermissionModal
        artifact={pendingArtifact}
        isOpen={isPermissionModalOpen}
        onClose={() => setIsPermissionModalOpen(false)}
        onApprove={handleApproveArtifact}
        candidateOffers={candidateOffers}
        candidateStarCards={candidateStarCards}
      />
    </div>
  );
}
