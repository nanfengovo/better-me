import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FactBase, LlmConfig, ProjectedResume } from "@better-me/core";
import {
  projectOffersFromOpportunityLibrary,
  projectStarCardsFromFactBase,
  useInstalledMicroApps,
  type InstalledMicroApp,
} from "../../lib/micro-app-registry";
import { useStarHudSession } from "../../lib/star-hud-bridge";
import type { Opportunity } from "../../lib/opportunities";
import type { UiTranslator } from "../../lib/ui-preferences";
import { captureIdentityLease, currentPrincipal } from "../../lib/identity";
import { resolveUserDisplayName } from "../../lib/user-display-name";
import {
  buildSandboxedMicroApp,
  openReviewedPreset,
  PRESET_MICRO_APP_TEMPLATES,
  type BuiltMicroAppArtifact,
} from "../../services/sandbox-build-client";
import { useLocalAgentRuntime } from "../../lib/local-agent-runtime";
import { useAgentRouting } from "../../lib/agent-routing";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { resolveStudioActiveAgent } from "./autopilot-agent-resolver";
import { PERIMETER_20_SLOTS, STUDIO_20_NODES, localizeStudioNode } from "./autopilot-nodes";
import { opportunityToPipelineItem } from "./autopilot-pipeline-mappers";
import {
  computeNodeStageStatus,
  extractActiveJobSignalSlice,
  type AutopilotProjectionContext,
} from "./autopilot-stage-projector";
import type { AutopilotKernelTelemetry } from "./autopilot-telemetry";

export interface UseAutopilotStudioStateArgs {
  active: boolean;
  locale: "zh" | "en";
  t: UiTranslator;
  llmConfig?: LlmConfig;
  factBase?: FactBase;
  resume?: ProjectedResume;
  projectedResume?: ProjectedResume;
  initialOpportunityId?: string;
  opportunities: Opportunity[];
  kernelTelemetry: AutopilotKernelTelemetry;
  onOpenMicroApp?: (app: InstalledMicroApp) => void;
}

export function useAutopilotStudioState({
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
}: UseAutopilotStudioStateArgs) {
  const localRuntime = useLocalAgentRuntime();
  const routing = useAgentRouting();
  const { agent: betterMeAgent, snapshot: agentSnapshot } = useBetterMeAgent();
  const hasProjectAgentContext = Boolean(betterMeAgent || routing || llmConfig);
  const resolvedAgent = useMemo(
    () =>
      resolveStudioActiveAgent({
        routing,
        accountSelection: agentSnapshot ? { ...agentSnapshot.data.selection, ready: agentSnapshot.chatGptReady } : undefined,
        llmConfig,
        hasProjectAgentContext,
        localRuntime,
        t,
      }),
    [routing, agentSnapshot, llmConfig, hasProjectAgentContext, localRuntime, t],
  );
  const studioNodes = useMemo(
    () => STUDIO_20_NODES.map((node) => (node.id === 1 ? { ...node, name: resolvedAgent.cardName, sub: resolvedAgent.cardSub } : localizeStudioNode(node, t))),
    [resolvedAgent.cardName, resolvedAgent.cardSub, t],
  );

  const [workspaceMode, setWorkspaceMode] = useState<"studio" | "space3d" | "split">("studio");
  const [conveyorShiftMode, setConveyorShiftMode] = useState(false);
  const [autoLoopPlaying, setAutoLoopPlaying] = useState(false);
  const [activeNodeIdx, setActiveNodeIdx] = useState(12);
  const [terminalTab, setTerminalTab] = useState<"terminal" | "inspector">("terminal");
  const [consoleExpanded, setConsoleExpanded] = useState(false);

  const jobs = useMemo(() => opportunities.map((job, idx) => opportunityToPipelineItem(job, idx, t)), [opportunities, t]);
  const sourcedJobsCount = useMemo(() => opportunities.filter((job) => Boolean(job.sourceUrl)).length, [opportunities]);
  const hasBossJobs = useMemo(() => opportunities.some((job) => /boss|直聘/i.test(`${job.sourcePlatform} ${job.sourceUrl}`)), [opportunities]);
  const hasOfficialJobs = useMemo(
    () => opportunities.some((job) => job.publisherType === "company" || /greenhouse|lever|workday|smartrecruiters|ashby|careers/i.test(`${job.sourcePlatform} ${job.sourceUrl}`)),
    [opportunities],
  );
  const hasLinkedInJobs = useMemo(() => opportunities.some((job) => /linkedin/i.test(`${job.sourcePlatform} ${job.sourceUrl}`)), [opportunities]);
  const starHudState = useStarHudSession();
  const [activeJobId, setActiveJobId] = useState<string>(() => initialOpportunityId || opportunities[0]?.id || "");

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
  const activeResumeProjection = projectedResume ?? resume;
  const resumeSectionCount = activeResumeProjection?.experiences?.length ?? 0;

  const claimCount = useMemo(() => {
    let count = 0;
    if (factBase?.experiences) for (const exp of factBase.experiences) count += exp.claims?.length || 0;
    return count;
  }, [factBase]);

  const candidateOffers = useMemo(() => projectOffersFromOpportunityLibrary(opportunities), [opportunities]);
  const candidateStarCards = useMemo(() => projectStarCardsFromFactBase(factBase), [factBase]);
  const activeSignalSlice = useMemo(() => extractActiveJobSignalSlice(activeJob), [activeJob]);
  const projectionCtx = useMemo<AutopilotProjectionContext>(
    () => ({
      runtimeReady: resolvedAgent.ready,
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
    [activeJob, activeResumeProjection?.locale, claimCount, hasBossJobs, hasLinkedInJobs, hasOfficialJobs, installedMicroApps.length, jobs.length, kernelTelemetry, resolvedAgent.ready, resumeSectionCount, sourcedJobsCount, starHudState.cards.length],
  );
  const nodeStageStatuses = useMemo(() => studioNodes.map((node) => computeNodeStageStatus(node, projectionCtx)), [projectionCtx, studioNodes]);
  const verifiedStageCount = useMemo(() => nodeStageStatuses.filter((st) => st === "verified").length, [nodeStageStatuses]);

  const operatorName = resolveUserDisplayName(factBase, currentPrincipal(), { locale, fallback: t("本地用户", "Local user") });
  const operatorRole = factBase?.profile?.targetRoles?.[0]?.zh || t("职业方向未填写", "Target role not set");

  const triggerToast = useCallback((title: string, desc: string) => {
    setToast({ title, desc });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast((prev) => (prev?.title === title ? null : prev));
      toastTimer.current = null;
    }, 3800);
  }, []);

  useEffect(() => {
    if (!active || !resolvedAgent.ready || !autoLoopPlaying || workspaceMode === "space3d") return;
    const timer = setInterval(() => { setActiveNodeIdx((prev) => (prev + 1) % STUDIO_20_NODES.length); }, 2400);
    return () => clearInterval(timer);
  }, [active, autoLoopPlaying, workspaceMode, resolvedAgent.ready]);

  useEffect(() => { setAutoLoopPlaying(false); }, [resolvedAgent.iconId, resolvedAgent.consoleTitle, resolvedAgent.ready]);

  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || (e.target instanceof HTMLElement && e.target.closest("input,textarea,select,button,summary,[contenteditable=true],[role=button],[role=dialog]"))) return;
      if (e.code === "Space") {
        if (!resolvedAgent.ready) return;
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
  }, [active, consoleExpanded, resolvedAgent.ready]);

  const positionedCards = useMemo(() => {
    const spotlightSlotIndex = 2;
    const shouldRotate = conveyorShiftMode || autoLoopPlaying;
    return studioNodes.map((node, nodeIndex) => {
      const slotIndex = shouldRotate ? (nodeIndex - activeNodeIdx + spotlightSlotIndex + 20) % 20 : nodeIndex;
      return { node, nodeIndex, slotIndex, slot: PERIMETER_20_SLOTS[slotIndex]!, isSpotlight: nodeIndex === activeNodeIdx };
    });
  }, [activeNodeIdx, autoLoopPlaying, conveyorShiftMode, studioNodes]);

  const visibleCapabilityFlow = useMemo(() => {
    const list = [];
    for (let offset = -4; offset <= 0; offset++) {
      const idx = (activeNodeIdx + offset + STUDIO_20_NODES.length) % STUDIO_20_NODES.length;
      list.push({ ...studioNodes[idx]!, isCurrent: offset === 0 });
    }
    return list;
  }, [activeNodeIdx, studioNodes]);

  const openArtifact = useCallback(
    (app: InstalledMicroApp) => {
      if (onOpenMicroApp) onOpenMicroApp(app);
      else window.dispatchEvent(new window.CustomEvent("betterme:open-micro-app", { detail: app }));
    },
    [onOpenMicroApp],
  );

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

  const handleApproveArtifact = (artifact: BuiltMicroAppArtifact, pinToDock: boolean, authorizedRecordIds?: string[]) => {
    if (!pendingBuild.current || pendingBuild.current.signal.aborted || artifact !== pendingArtifact) return;
    try {
      pendingBuild.current.assert();
      openReviewedPreset(artifact, pinToDock, openArtifact, authorizedRecordIds);
      triggerToast(
        t(`已打开「${artifact.name}」`, `Opened ${artifact.name}`),
        pinToDock ? t("已按你的授权固定到应用 Dock。", "Pinned to the app Dock as you authorized.") : t("仅本次打开，未写入应用列表。", "Opened this time only; not added to the app list."),
      );
    } catch (err) {
      triggerToast(t("预设未打开", "Preset not opened"), err instanceof Error ? err.message : String(err));
    } finally {
      setIsPermissionModalOpen(false);
      setPendingArtifact(null);
    }
  };

  const progressPercent = Math.round(((activeNodeIdx + 1) / STUDIO_20_NODES.length) * 100);
  const barBlocks = 12;
  const filledBlocks = Math.round(((activeNodeIdx + 1) / STUDIO_20_NODES.length) * barBlocks);
  const asciiBar = "■".repeat(filledBlocks) + "░".repeat(barBlocks - filledBlocks);
  const spotlightSlot = positionedCards.find((c) => c.isSpotlight)?.slot ?? { row: 1, col: 3 };
  const courierRimPos = spotlightSlot.row === 1 ? "studio-courier-pos-top" : spotlightSlot.row === 6 ? "studio-courier-pos-bottom" : spotlightSlot.col === 1 ? "studio-courier-pos-left" : "studio-courier-pos-right";

  return {
    resolvedAgent,
    workspaceMode,
    setWorkspaceMode,
    conveyorShiftMode,
    setConveyorShiftMode,
    autoLoopPlaying,
    setAutoLoopPlaying,
    activeNodeIdx,
    setActiveNodeIdx,
    terminalTab,
    setTerminalTab,
    consoleExpanded,
    setConsoleExpanded,
    jobs,
    sourcedJobsCount,
    activeJob,
    setActiveJobId,
    activeNode,
    resumeSectionCount,
    claimCount,
    candidateOffers,
    candidateStarCards,
    activeSignalSlice,
    projectionCtx,
    nodeStageStatuses,
    verifiedStageCount,
    operatorName,
    operatorRole,
    installedMicroApps,
    buildStatus,
    buildingStep,
    buildingAppId,
    pendingArtifact,
    isPermissionModalOpen,
    setIsPermissionModalOpen,
    toast,
    setToast,
    triggerToast,
    positionedCards,
    visibleCapabilityFlow,
    openArtifact,
    handleTriggerSandboxBuild,
    handleApproveArtifact,
    progressPercent,
    asciiBar,
    spotlightSlot,
    courierRimPos,
  };
}
