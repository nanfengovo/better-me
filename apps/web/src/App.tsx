import { lazy, memo, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type SyntheticEvent } from "react";
import { currentPrincipal, privateStorage as localStorage } from "./lib/identity";
import { resolveUserAvatarInitial } from "./lib/user-display-name";
import { useWorkspaceNavigation } from "./lib/workspace-navigation";
import {
  projectResume,
  scanFactBase,
  getJdMatchReadiness,
  LlmConfigSchema,
  resolveResumeFactBase,
  careerTaskSourceFingerprint,
  type FactBase,
  type LlmConfig,
  type ClaimIssue,
} from "@better-me/core";
import { Loader2, ShieldCheck } from "lucide-react";
import type { BackgroundWatchTarget } from "./components/BackgroundJobWatch";
import { resumeDiscoveryCriteria } from "./lib/resume-discovery-criteria";
import type { ResumeDiscoverySelection } from "./components/ResumeJobDiscoveryDialog";
import { inventorySource } from "./lib/inventory-source";
import { inventoryClient } from "./services/inventory-client";
import { careerJobSnapshotVersion, inventoryKey, type InventoryView, type TrainingMockInterviewSource } from "@better-me/agent-contracts";
import "./components/career-inventory.css";
import { showResumeEditor } from "./lib/agent-navigation";
import { DEFAULT_LLM_CONFIG, upgradeGeminiDefault } from "./lib/llm-config";
import type { DrawerJobContext } from "./components/JdMatchDrawer";
import type { TrainingRequirementSelection } from "./components/CareerTrainingPanel";
import type { AgentTaskView } from "./components/AgentTaskNavigation";
import { openSystemSettings } from "./lib/settings-navigation";
import type { MatchProposal, ResumeTextReference } from "./services/agent-client";
import { computeResumeWritingDerived, isCompleteBetterMeDocument } from "./lib/resume-agent-context";
import "./components/CareerStudioWorkspace.css";
import "./components/agent-guide.css";
import "./components/workspace-refinements.css";
import "./components/resume-paper.css";
import "./components/preview-toolbar.css";
import "./components/template-gallery.css";
import "./components/resume-themes.css";
import { useConfirm } from "./components/ConfirmationDialog";
import type { OpportunitySeed } from "./components/OpportunityWorkspace";
import { resumeNamesByOpportunity } from "./lib/resume-views";
import { opportunityDecisionCareerJob, peekOpportunityLibrary } from "./lib/opportunities";
import { useDocumentPersistence } from "./lib/useDocumentPersistence";
import { isStaticPublicPreview } from "./lib/runtime-mode";
import { useUiPreferences } from "./lib/ui-preferences";
import { WorkspacePreferences } from "./components/WorkspacePreferences";
import { WorkspaceMenu } from "./components/WorkspaceMenu";
import { createPreviewFollowChannel, type PreviewFollowTarget } from "./lib/preview-follow";
import { createIssueNavigation, type IssueNavigationRequest } from "./lib/issue-navigation";
import { formatShortcut, isEditableOrOverlayShortcutTarget, isMacPlatform, matchesShortcut, useShortcuts } from "./lib/shortcuts";
import { useDocumentUndo } from "./lib/useDocumentUndo";
import { LocalAgentRuntimeProvider } from "./lib/local-agent-runtime";
import type { InventoryWritingControl } from "./components/ResumeWritingCopilot";
import { writingTargetKey, type WritingSource } from "./lib/resume-copilot";
import { reviewResumeEdition } from "./lib/resume-editorial-review";
import { AgentSourceBridge, BetterMeAgentProvider, useBetterMeAgent } from "./lib/betterme-agent/react";
import { AgentSidebarProvider, useAgentSidebar } from "./components/AgentSidebar";
import { DesktopShell } from "./components/desktop/DesktopShell";
import { computeDesktopResumeTelemetry, useDesktopLiveCounts } from "./lib/desktop-live-telemetry";
import "./components/desktop/desktop.css";
import { RecoverableModule } from "./components/atlas/RecoverableModule";
import { emitShellEvent } from "./lib/shell-bus";
import { downloadJson, useResumeDocumentController } from "./lib/use-resume-document-controller";
import { useCareerTaskBridge } from "./lib/use-career-task-bridge";
import { buildWorkspaceCommandItems } from "./lib/command-palette-items";
import type { JdSelectionState } from "./components/GlobalWorkspaceOverlays";
import { ResumeStudioPane } from "./app-shell/ResumeStudioPane";
import { KeepAliveSlot, useAfterPaintValue } from "./app-shell/KeepAliveSlot";
import { StudioBootShell } from "./app-shell/StudioBootShell";
import {
  loadAgentTaskNavigation,
  loadAgentWorkspace,
  loadAtlasWorkspace,
  loadAutopilotStudioWorkspace,
  loadCareerStudioWorkspace,
  loadContinuityHomeWorkspace,
  loadGlobalWorkspaceOverlays,
  loadGrowthWorkspace,
  loadKnowledgeHubWorkspace,
  loadOpportunityWorkspace,
  preloadDesktopTarget,
  preloadWorkspacePage,
  scheduleIdleWorkspaceWarmup,
  msSinceLastUserActivity,
} from "./app-shell/workspace-preload";
import { useIdleCoalescedValue } from "./lib/useIdleCoalescedValue";
import { getResolvedFirstRunGuide, isFirstRunGuidePending, loadFirstRunGuide } from "./lib/first-run-guide-loader";
import { isPerfMonitorOpen, setPerfWorkspace, subscribePerfMonitor } from "./lib/perf-monitor";

const GlobalWorkspaceOverlays = lazy(loadGlobalWorkspaceOverlays);
const LazyNetworkSettingsModal = lazy(() => import("./components/NetworkSettingsModal").then(module => ({ default: module.NetworkSettingsModal })));
const PerfMonitorOverlay = lazy(() => import("./app-shell/PerfMonitorOverlay").then(module => ({ default: module.PerfMonitorOverlay })));
const FirstRunGuide = lazy(loadFirstRunGuide);
const EMPTY_ISSUES: ClaimIssue[] = [];
const AgentTaskNavigation = lazy(loadAgentTaskNavigation);
const AgentTopBarStatus = lazy(() => import("./components/AgentTopBarStatus").then(module => ({ default: module.AgentTopBarStatus })));
const BackgroundJobWatchCenter = lazy(() => import("./components/BackgroundJobWatch").then(module => ({ default: module.BackgroundJobWatchCenter })));
const UnifiedCareerTaskSurface = lazy(() => import("./components/UnifiedCareerTaskSurface").then(module => ({ default: module.UnifiedCareerTaskSurface })));
const ContinuityHomeWorkspace = lazy(loadContinuityHomeWorkspace);
function AtlasWorkspace(props: ComponentProps<typeof import("./components/AtlasWorkspace").default>) {
  return <RecoverableModule load={loadAtlasWorkspace} componentProps={props} label="岗位地图" onExit={props.onOpenOpportunitySources} />;
}
const CareerStudioWorkspace = lazy(loadCareerStudioWorkspace);
const GrowthJourneyWorkspace = memo(lazy(loadGrowthWorkspace));
const AgentWorkspace = lazy(loadAgentWorkspace);
const OpportunityWorkspace = memo(lazy(loadOpportunityWorkspace));
const KnowledgeHubWorkspace = memo(lazy(loadKnowledgeHubWorkspace));
const AutopilotStudioWorkspace = lazy(loadAutopilotStudioWorkspace);

function NetworkSettingsModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  if (!isOpen) return null;
  return (
    <Suspense fallback={null}>
      <LazyNetworkSettingsModal isOpen={isOpen} onClose={onClose} />
    </Suspense>
  );
}

function hasSavedActiveCareerTask(workspaceKey: string): boolean {
  try {
    return Boolean(localStorage.getItem(`career-task.v1:${encodeURIComponent(workspaceKey)}`));
  } catch {
    return false;
  }
}

function DeferredCareerTaskSurface(props: ComponentProps<typeof UnifiedCareerTaskSurface>) {
  const sidebar = useAgentSidebar();
  const activeNow = Boolean(sidebar?.open || sidebar?.taskRequest);
  const [mounted, setMounted] = useState(() => hasSavedActiveCareerTask(props.workspaceKey));
  if (activeNow && !mounted) {
    setMounted(true);
  }
  if (!mounted && !activeNow) return null;
  return (
    <Suspense fallback={null}>
      <UnifiedCareerTaskSurface {...props} />
    </Suspense>
  );
}

const FrozenGlobalOverlays = memo(
  function FrozenGlobalOverlays({
    overlayProps,
  }: {
    activeNow: boolean;
    overlayProps: ComponentProps<typeof GlobalWorkspaceOverlays>;
  }) {
    return <GlobalWorkspaceOverlays {...overlayProps} />;
  },
  (prev, next) => !prev.activeNow && !next.activeNow,
);

function DeferredWorkspaceOverlays({
  hasOpenOverlay,
  overlayProps,
}: {
  hasOpenOverlay: boolean;
  overlayProps: ComponentProps<typeof GlobalWorkspaceOverlays>;
}) {
  const sidebar = useAgentSidebar();
  const { snapshot } = useBetterMeAgent();
  const activeNow = Boolean(hasOpenOverlay || sidebar?.open || snapshot?.centerOpen);
  const [mounted, setMounted] = useState(false);
  if (activeNow && !mounted) {
    setMounted(true);
  }
  useEffect(() => {
    if (mounted) return;
    const onOpenCompanion = () => {
      setMounted(true);
      sidebar?.show("conversation", "companion");
    };
    window.addEventListener("betterme:open-companion", onOpenCompanion);
    return () => window.removeEventListener("betterme:open-companion", onOpenCompanion);
  }, [mounted, sidebar]);
  if (!mounted && !activeNow) return null;
  return (
    <Suspense fallback={null}>
      <FrozenGlobalOverlays activeNow={activeNow} overlayProps={overlayProps} />
    </Suspense>
  );
}

const AccountControlsSlot = memo(function AccountControlsSlot({
  avatarInitial,
  eligible,
  onPrepare,
}: {
  avatarInitial: string;
  eligible: boolean;
  onPrepare: () => void;
}) {
  const [guideReady, setGuideReady] = useState(() => Boolean(getResolvedFirstRunGuide()) || isFirstRunGuidePending());

  const EagerGuide = getResolvedFirstRunGuide();
  const handleAiConfig = useCallback(() => openSystemSettings("connections"), []);
  const renderTrigger = useCallback(
    (start: () => void) => (
      <WorkspaceMenu initial={avatarInitial} onGuide={start} onAiConfig={handleAiConfig} />
    ),
    [avatarInitial, handleAiConfig],
  );

  if (EagerGuide) {
    return <EagerGuide eligible={eligible} onPrepare={onPrepare} renderTrigger={renderTrigger} />;
  }

  if (!guideReady) {
    return (
      <div
        onPointerEnter={() => {
          void loadFirstRunGuide().catch(() => {});
          setGuideReady(true);
        }}
        onFocusCapture={() => {
          void loadFirstRunGuide().catch(() => {});
          setGuideReady(true);
        }}
      >
        <WorkspaceMenu
          initial={avatarInitial}
          onGuide={() => setGuideReady(true)}
          onAiConfig={handleAiConfig}
        />
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <WorkspaceMenu initial={avatarInitial} onGuide={() => {}} onAiConfig={handleAiConfig} />
      }
    >
      <FirstRunGuide eligible={eligible} onPrepare={onPrepare} renderTrigger={renderTrigger} />
    </Suspense>
  );
});

const LLM_CONFIG_KEY = "better-me:llm-config";
const identityClone = <T,>(value: T): T => value;

const ANCHOR_LABELS: Record<string, string> = {
  profile: "个人信息",
  "profile:displayName": "姓名",
  "profile:headline": "个人简介",
  "profile:photo": "头像照片",
  "profile:education": "教育背景",
  "profile:location": "所在地",
  "profile:email": "邮箱",
  "profile:phone": "电话",
  "profile:links": "相关链接",
  "profile:targetRoles": "目标岗位",
  "profile:traits": "核心优势",
  "section:summary": "个人概况",
  "section:skills": "专业技能",
  "section:experience": "工作经历",
  "section:education": "教育背景",
  "section:opensource": "项目与作品",
  "section:other": "其他经历",
};

export function App() {
  const { t, locale } = useUiPreferences();
  const confirm = useConfirm();
  const {
    doc,
    liveDocStore,
    commitPendingUpdate,
    ready,
    loadError,
    status,
    update,
    replace,
    restoreField,
    checkpoint,
    protectEdit,
    saveReviewedVersion,
    readOfficialForReview,
    flush,
    history,
    autoSaveSettings,
    setAutoSaveSettings,
    autoSavePreferenceError,
  } = useDocumentPersistence();
  const { shortcuts } = useShortcuts();
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const docUndo = useDocumentUndo<NonNullable<typeof doc>>(50, identityClone, isCommandPaletteOpen);
  const { page, setPage, workspaceTab, setWorkspaceTab, agentMode, setAgentMode, recovery: navigationRecovery } = useWorkspaceNavigation();
  const deferredPage = useAfterPaintValue(page);
  const deferredAgentMode = useAfterPaintValue(agentMode);
  const navigatePage = useCallback((next: typeof page) => {
    commitPendingUpdate();
    preloadWorkspacePage(next);
    setPage(next);
  }, [commitPendingUpdate, setPage]);
  const switchWorkspaceTab = useCallback(
    (next: typeof workspaceTab | ((prev: typeof workspaceTab) => typeof workspaceTab)) => {
      commitPendingUpdate();
      setWorkspaceTab(prev => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (resolved === "design") preloadDesktopTarget("resume-design");
        return resolved;
      });
    },
    [commitPendingUpdate, setWorkspaceTab],
  );

  const [studioInitialized, setStudioInitialized] = useState(agentMode === "studio");
  const [agentGrowthInitialized, setAgentGrowthInitialized] = useState(page === "agent" && agentMode === "growth");
  const [agentNavigation, setAgentNavigation] = useState<{ view: AgentTaskView; id: number; trainingRequirement?: TrainingRequirementSelection }>();
  const [mockInterviewTrainingSeed, setMockInterviewTrainingSeed] = useState<TrainingMockInterviewSource>();
  const openAgentArea = useCallback((area: "growth" | "studio") => {
    preloadDesktopTarget(area === "studio" ? "agent-studio" : "growth");
    setAgentMode(area);
  }, [setAgentMode]);
  const openPracticeFromInterviewAnswer = useCallback((source: TrainingMockInterviewSource) => {
    preloadWorkspacePage("growth");
    setMockInterviewTrainingSeed(source);
    setPage("growth");
  }, [setPage]);

  const [focused, setFocusedState] = useState(false);
  const setFocused = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setTimeout(() => {
      startTransition(() => {
        setFocusedState(prev => {
          const resolved = typeof next === "function" ? next(prev) : next;
          return resolved === prev ? prev : resolved;
        });
      });
    }, 0);
  }, []);
  const [resumeDiscovery, setResumeDiscovery] = useState<ResumeDiscoverySelection>();
  const [jobSearch, setJobSearch] = useState<{ initialMessage?: string }>();
  const openJobSearch = useCallback((initialMessage?: string) => setJobSearch({ initialMessage }), []);
  const [backgroundWatch, setBackgroundWatch] = useState<BackgroundWatchTarget>();

  const [homeInitialized, setHomeInitialized] = useState(page === "home");
  const [resumeInitialized, setResumeInitialized] = useState(page === "resume");
  const [atlasInitialized, setAtlasInitializedState] = useState(page === "atlas");
  const setAtlasInitialized = useCallback((value: boolean) => {
    startTransition(() => setAtlasInitializedState(value));
  }, []);
  const [opportunitiesInitialized, setOpportunitiesInitialized] = useState(page === "opportunities");
  const [resourcesInitialized, setResourcesInitialized] = useState(page === "resources");
  const [growthInitialized, setGrowthInitialized] = useState(page === "growth");
  const [autopilotInitialized, setAutopilotInitialized] = useState(page === "autopilot");
  const [agentAdvisorInitialized, setAgentAdvisorInitialized] = useState(page === "agent" && agentMode === "advisor");
  const [perfHudEverOpened, setPerfHudEverOpened] = useState(() => isPerfMonitorOpen());
  useEffect(() => {
    setPerfWorkspace(page);
    if (page === "atlas") setAtlasInitialized(true);
  }, [page, agentMode, setAtlasInitialized]);
  useEffect(() => {
    if (deferredPage === "home") setHomeInitialized(true);
    if (deferredPage === "resume") setResumeInitialized(true);
    if (deferredPage === "atlas") setAtlasInitializedState(true);
    if (deferredPage === "opportunities") setOpportunitiesInitialized(true);
    if (deferredPage === "resources") setResourcesInitialized(true);
    if (deferredPage === "growth") setGrowthInitialized(true);
    if (deferredPage === "autopilot") setAutopilotInitialized(true);
    if (deferredPage === "agent" && deferredAgentMode === "advisor") setAgentAdvisorInitialized(true);
    if (deferredPage === "agent" && deferredAgentMode === "growth") setAgentGrowthInitialized(true);
    if (deferredPage === "agent" && deferredAgentMode === "studio") setStudioInitialized(true);
  }, [deferredPage, deferredAgentMode]);
  const hasReadyDocument = Boolean(ready && doc);
  const [bgDerivedReady, setBgDerivedReady] = useState(
    () => typeof window === "undefined" || typeof window.requestIdleCallback !== "function",
  );
  useEffect(() => {
    if (!hasReadyDocument || bgDerivedReady) return;
    let idleId: number | null = null;
    const raf = window.requestAnimationFrame(() => {
      idleId = window.requestIdleCallback(
        () => {
          idleId = null;
          startTransition(() => setBgDerivedReady(true));
        },
        { timeout: 550 },
      );
    });
    return () => {
      window.cancelAnimationFrame(raf);
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [hasReadyDocument, bgDerivedReady]);
  useEffect(() => {
    if (!hasReadyDocument) return;
    return scheduleIdleWorkspaceWarmup(15_000);
  }, [hasReadyDocument]);
  useEffect(() => {
    if (perfHudEverOpened) return;
    return subscribePerfMonitor(() => {
      if (isPerfMonitorOpen()) setPerfHudEverOpened(true);
    });
  }, [perfHudEverOpened]);

  const [opportunitySeed, setOpportunitySeed] = useState<OpportunitySeed | null>(null);
  const [focusedOpportunityId, setFocusedOpportunityId] = useState<string | null>(null);
  const [jdSelection, setJdSelection] = useState<JdSelectionState | null>(null);
  const previewFollowChannel = useMemo(() => createPreviewFollowChannel(), []);
  const previewFollowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewFollowIdleRef = useRef<number | null>(null);
  const lastFocusTargetRef = useRef<{ anchor: string; at: number }>({ anchor: "", at: 0 });
  useEffect(
    () => () => {
      if (previewFollowTimerRef.current !== null) {
        clearTimeout(previewFollowTimerRef.current);
      }
      if (previewFollowIdleRef.current !== null && typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(previewFollowIdleRef.current);
      }
    },
    [],
  );
  const handlePreviewTargetChange = useCallback(
    (target: PreviewFollowTarget) => {
      if (target.source === "focus") {
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        if (lastFocusTargetRef.current.anchor === target.anchor && now - lastFocusTargetRef.current.at < 240) {
          return;
        }
        lastFocusTargetRef.current = { anchor: target.anchor, at: now };
        if (previewFollowTimerRef.current !== null) {
          clearTimeout(previewFollowTimerRef.current);
          previewFollowTimerRef.current = null;
        }
        if (previewFollowIdleRef.current !== null && typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
          window.cancelIdleCallback(previewFollowIdleRef.current);
          previewFollowIdleRef.current = null;
        }
        const scheduleFollow = (delayMs: number) => {
          previewFollowTimerRef.current = setTimeout(() => {
            previewFollowTimerRef.current = null;
            if (msSinceLastUserActivity() < 180) {
              scheduleFollow(200);
              return;
            }
            if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
              previewFollowIdleRef.current = window.requestIdleCallback(
                () => {
                  previewFollowIdleRef.current = null;
                  previewFollowChannel.set(target);
                },
                { timeout: 180 },
              );
            } else {
              previewFollowChannel.set(target);
            }
          }, delayMs);
        };
        scheduleFollow(180);
        return;
      }
      previewFollowChannel.set(target);
    },
    [previewFollowChannel],
  );

  const [writingFocus, setWritingFocus] = useState<{ key: string; experienceId?: string; locale: "zh" | "en"; requestId: number } | null>(null);
  const [issueNavigation, setIssueNavigation] = useState<IssueNavigationRequest | null>(null);
  const issueRequestIdRef = useRef(0);
  const [translationReveal, setTranslationReveal] = useState<{ requestId: number; anchors: string[]; count: number } | null>(null);
  const [editorTranslationSync, setEditorTranslationSync] = useState<{ requestId: number; mode: "bilingual" | "en"; anchors: string[] } | null>(null);
  const dismissTranslationReveal = useCallback(() => setTranslationReveal(null), []);

  const [isAiConfigOpen, setIsAiConfigOpen] = useState(false);
  const [isNetworkSettingsOpen, setIsNetworkSettingsOpen] = useState(false);
  const [isJdMatchOpen, setIsJdMatchOpen] = useState(false);
  const [isAgentDrawerOpen, setIsAgentDrawerOpen] = useState(false);
  const [agentDrawerJob, setAgentDrawerJob] = useState<DrawerJobContext | null>(null);
  const [replacementSelection, setReplacementSelection] = useState<{ viewId: string; job: DrawerJobContext }>();
  const [agentCompanionReference, setAgentCompanionReference] = useState<ResumeTextReference | null>(null);
  const [agentCompanionPrompt, setAgentCompanionPrompt] = useState<string | null>(null);
  const [importedIntake, setImportedIntake] = useState<{ token: number; documentId: string; fileName?: string } | null>(null);
  const importIntakeTokenRef = useRef(0);
  const [resumeSelectionReference, setResumeSelectionReference] = useState<ResumeTextReference | null>(null);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isTranslationOpen, setIsTranslationOpen] = useState(false);
  const [inventoryInvite, setInventoryInvite] = useState<string>();
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const [inventoryReview, setInventoryReview] = useState<InventoryView | null>(null);
  const inventoryWriting = useRef<InventoryWritingControl>(null);
  const [jobRecommendation, setJobRecommendation] = useState<{ documentId: string; factBase: FactBase; requestId: number } | null>(null);
  const recommendationRequestRef = useRef(0);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isAtsDiagnosticsOpen, setIsAtsDiagnosticsOpen] = useState(false);
  const [isSkillAtlasOpen, setIsSkillAtlasOpen] = useState(false);
  const [editorFocusAnchor, setEditorFocusAnchor] = useState<{ anchor: string; requestId: number } | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(DEFAULT_LLM_CONFIG);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const docRef = useRef(doc);
  if (liveDocStore.getDoc() !== null) {
    docRef.current = liveDocStore.getDoc();
  } else {
    docRef.current = doc;
  }
  const [careerFpState, setCareerFpState] = useState<{ doc: NonNullable<typeof doc>; resumeId: string; value: string }>();
  const lastFpResumeIdRef = useRef<string | undefined>(undefined);

  const activeResume = useMemo(
    () => doc?.resumeViews.find(view => view.id === doc.activeResumeId) ?? doc?.resumeViews[0] ?? null,
    [doc?.resumeViews, doc?.activeResumeId],
  );
  const careerSourceFingerprint =
    doc && activeResume && careerFpState && careerFpState.doc === doc && careerFpState.resumeId === activeResume.id
      ? careerFpState.value
      : undefined;

  const docController = useResumeDocumentController({
    doc,
    docRef,
    activeResume,
    statusExternalConflict: Boolean(status.externalConflict),
    update,
    replace,
    restoreField,
    protectEdit,
    docUndo,
    confirm,
    t,
    setPage,
    setWorkspaceTab,
    previewFollowChannel,
    issueRequestIdRef,
    setIssueNavigation,
    setEditorFocusAnchor,
    setTranslationReveal,
    setEditorTranslationSync,
    setIsMenuOpen,
    setInventoryReview,
    setInventoryOpen,
    setInventoryInvite,
    onImportedRecommendation: (documentId, factBase) => {
      setJobRecommendation({ documentId, factBase, requestId: ++recommendationRequestRef.current });
      setImportedIntake({
        token: ++importIntakeTokenRef.current,
        documentId,
        fileName: factBase.importSource?.fileName,
      });
    },
  });

  const {
    isRestoring,
    actionError,
    setActionError,
    undoFeedback,
    restoreOperationRef,
    edit,
    undoCurrent,
    redoCurrent,
    updateFactBase,
    updateResume,
    updateStyles,
    setResumeLocale,
    setTemplate,
    adoptEnglishTranslation,
    handleApplyResumeProposal,
    handleApplyWritingProposal,
    handleImportResumeSuccess,
    handleExportBackup,
    handleExportJsonResume,
    handleExportInteractivePortfolio,
    handleFileSelected,
    resetDemo,
    deleteResumeView,
    restoreVersion,
    restoreVersionField,
    createJobResume,
  } = docController;

  const careerBridge = useCareerTaskBridge({
    doc,
    docRef,
    statusExternalConflict: Boolean(status.externalConflict),
    saveReviewedVersion,
    readOfficialForReview,
    listHistoryVersions: () => history.list(),
    confirm,
    t,
  });

  const {
    editionReadback,
    handleStudioLayout,
    handleStudioWording,
    handleStudioEvidence,
    currentResumeMaterial,
    currentOpportunityDecisionContext,
    currentOpportunityDecisionEvidence,
    saveReplacementEdition,
    checkReplacementReadback,
    handleSaveCareerTask,
    handleCommitCareerFact,
    reconcileCareerWorkspace,
    createEvidenceWorkspace,
  } = careerBridge;

  useEffect(() => {
    const readSavedLlmConfig = () => {
      try {
        const saved = localStorage.getItem(LLM_CONFIG_KEY);
        if (saved) {
          const parsed = LlmConfigSchema.safeParse(JSON.parse(saved));
          if (parsed.success) setLlmConfig(upgradeGeminiDefault(parsed.data));
        }
      } catch {
        /* Separate model configuration must not prevent opening the resume. */
      }
    };
    if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
      const idleId = window.requestIdleCallback(readSavedLlmConfig, { timeout: 450 });
      return () => window.cancelIdleCallback(idleId);
    }
    readSavedLlmConfig();
    return undefined;
  }, []);

  const effectiveFactBase = useMemo(
    () =>
      doc && activeResume
        ? activeResume.isolatedFactBase
          ? resolveResumeFactBase(doc.factBase, activeResume)
          : doc.factBase
        : doc?.factBase,
    [doc, activeResume],
  );

  // Coalesce rapid typing bursts (~450ms quiet window) so preview projection, ATS/editorial regex scans,
  // writing copilot sources, and shell telemetry execute once after typing pauses instead of per keystroke.
  const shouldFlushBgDocImmediately = useCallback(
    (prev: typeof doc, next: typeof doc) =>
      !prev ||
      !next ||
      prev.documentId !== next.documentId ||
      prev.activeResumeId !== next.activeResumeId ||
      prev.resumeViews.length !== next.resumeViews.length,
    [],
  );
  const bgDoc = useIdleCoalescedValue(doc, {
    quietMs: 520,
    idleTimeoutMs: 200,
    flushKey: `${page}:${workspaceTab}`,
    shouldFlushImmediately: shouldFlushBgDocImmediately,
  });
  const bgActiveResume = useMemo(
    () => (bgDoc === doc ? activeResume : (bgDoc?.resumeViews.find(view => view.id === bgDoc.activeResumeId) ?? bgDoc?.resumeViews[0] ?? null)),
    [bgDoc, doc, activeResume],
  );
  const bgEffectiveFactBase = useMemo(
    () => (bgDoc === doc ? effectiveFactBase : (bgDoc && bgActiveResume ? resolveResumeFactBase(bgDoc.factBase, bgActiveResume) : bgDoc?.factBase)),
    [bgDoc, doc, effectiveFactBase, bgActiveResume],
  );
  const projected = useMemo(() => (bgDoc && bgActiveResume ? projectResume(bgDoc.factBase, bgActiveResume) : null), [bgDoc, bgActiveResume]);

  const openResumeDiscovery = useCallback((direction?: string) => {
    const cur = docRef.current;
    const view = cur?.resumeViews.find(item => item.id === cur.activeResumeId) ?? cur?.resumeViews[0];
    if (!cur || !view) return;
    const facts = resolveResumeFactBase(cur.factBase, view);
    const resume = projectResume(cur.factBase, view);
    setResumeDiscovery({
      documentId: cur.documentId,
      viewId: view.id,
      name: view.name === "Default" ? t("我的简历", "My resume") : view.name,
      facts,
      resume,
      direction,
    });
  }, [t]);

  useEffect(() => {
    const mac = isMacPlatform();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && (event.target.closest(".confirmation-dialog") || event.target.closest('[data-recording="true"]'))) return;
      const modalOpen =
        isJdMatchOpen ||
        isAgentDrawerOpen ||
        isImportModalOpen ||
        isAiConfigOpen ||
        isNetworkSettingsOpen ||
        isHistoryOpen ||
        isAtsDiagnosticsOpen ||
        isSkillAtlasOpen ||
        inventoryOpen ||
        isTranslationOpen;

      if (matchesShortcut(event, shortcuts.commandPalette, mac)) {
        event.preventDefault();
        setIsCommandPaletteOpen(open => !open);
        return;
      }
      if (isCommandPaletteOpen) return;

      if (matchesShortcut(event, shortcuts.openSettings, mac)) {
        event.preventDefault();
        openSystemSettings("shortcuts");
        return;
      }
      if (matchesShortcut(event, shortcuts.switchResume, mac)) { event.preventDefault(); setPage("resume"); return; }
      if (matchesShortcut(event, shortcuts.switchOpportunities, mac)) { event.preventDefault(); setPage("opportunities"); return; }
      if (matchesShortcut(event, shortcuts.switchAtlas, mac)) { event.preventDefault(); setPage("atlas"); return; }
      if (matchesShortcut(event, shortcuts.switchAgent, mac)) { event.preventDefault(); setPage("agent"); return; }

      if (page !== "resume" || modalOpen) return;

      if (matchesShortcut(event, shortcuts.redo, mac) || (!mac && shortcuts.redo === "mod+shift+z" && matchesShortcut(event, "ctrl+y", false))) {
        if (isEditableOrOverlayShortcutTarget(event.target)) return;
        if (redoCurrent()) event.preventDefault();
        return;
      }
      if (matchesShortcut(event, shortcuts.undo, mac)) {
        if (isEditableOrOverlayShortcutTarget(event.target)) return;
        if (undoCurrent()) event.preventDefault();
        return;
      }
      if (matchesShortcut(event, shortcuts.history, mac)) { event.preventDefault(); setIsHistoryOpen(true); return; }
      if (matchesShortcut(event, shortcuts.save, mac)) { event.preventDefault(); void flush(); return; }
      if (matchesShortcut(event, shortcuts.focusMode, mac)) { event.preventDefault(); setFocused(v => !v); return; }
      if (matchesShortcut(event, shortcuts.toggleDesign, mac)) { event.preventDefault(); setWorkspaceTab(tab => (tab === "content" ? "design" : "content")); return; }
      if (matchesShortcut(event, shortcuts.findJobs, mac)) { event.preventDefault(); openResumeDiscovery(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcuts, flush, page, isCommandPaletteOpen, isJdMatchOpen, isAgentDrawerOpen, isImportModalOpen, isAiConfigOpen, isNetworkSettingsOpen, isHistoryOpen, isAtsDiagnosticsOpen, isSkillAtlasOpen, inventoryOpen, isTranslationOpen, undoCurrent, redoCurrent, setPage, setWorkspaceTab]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    setTranslationReveal(null);
    setEditorTranslationSync(null);
  }, [doc?.documentId, activeResume?.id]);

  useEffect(() => {
    setResumeDiscovery(current =>
      current && (page !== "resume" || current.viewId !== activeResume?.id || current.documentId !== doc?.documentId) ? undefined : current,
    );
  }, [page, activeResume?.id, doc?.documentId]);

  const editorJob =
    activeResume && replacementSelection?.viewId === activeResume.id
      ? replacementSelection.job
      : activeResume && !activeResume.careerTaskReceipt && (!activeResume.targetJdId || activeResume.targetJdId === agentDrawerJob?.id)
        ? agentDrawerJob ?? undefined
        : undefined;

  const targetJdText = useMemo(() => {
    if (!bgActiveResume || bgActiveResume.resumePreset !== "ats-en") return undefined;
    const direct = editorJob?.description?.trim();
    if (direct) return direct;
    if (!bgActiveResume.targetJdId) return undefined;
    return peekOpportunityLibrary().library.jobs.find(job => job.id === bgActiveResume.targetJdId)?.description?.trim() || undefined;
  }, [bgActiveResume, editorJob]);

  const inventoryMaterial = useMemo(() => {
    if (!bgDerivedReady || !bgDoc?.documentId || !bgActiveResume || !bgEffectiveFactBase) return null;
    try { return inventorySource(bgDoc.documentId, bgActiveResume.id, bgEffectiveFactBase); } catch { return null; }
  }, [bgDerivedReady, bgDoc?.documentId, bgActiveResume?.id, bgEffectiveFactBase]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentInventory = inventoryReview?.session.source.fingerprint === inventoryMaterial?.fingerprint ? inventoryReview : null;

  const inventoryMaterialRef = useRef(inventoryMaterial);
  inventoryMaterialRef.current = inventoryMaterial;

  const assertInventorySource = useCallback(() => {
    const cur = docRef.current;
    const view = cur?.resumeViews.find(r => r.id === cur.activeResumeId);
    const material = inventoryMaterialRef.current;
    if (
      !cur?.documentId ||
      !view ||
      !material ||
      status.externalConflict ||
      inventorySource(cur.documentId, view.id, resolveResumeFactBase(cur.factBase, view)).fingerprint !== material.fingerprint
    ) {
      throw Error("底稿已变化，请重新核对最新版本。");
    }
  }, [status.externalConflict]);

  const openInventory = useCallback(() => {
    commitPendingUpdate();
    const cur = docRef.current;
    if (cur && !cur.documentId) {
      setActionError("这份早期文档没有可绑定的标识，尚未开始盘点。可从更多简历操作下载 JSON 备份，再使用「从备份恢复」保留内容和视图并生成新标识。");
      return;
    }
    const view = cur?.resumeViews.find(r => r.id === cur.activeResumeId) ?? cur?.resumeViews[0];
    const latestMaterial =
      cur?.documentId && view
        ? (() => {
            try {
              return inventorySource(cur.documentId, view.id, resolveResumeFactBase(cur.factBase, view));
            } catch {
              return null;
            }
          })()
        : inventoryMaterialRef.current;
    if (!latestMaterial || status.externalConflict) {
      setActionError("底稿标识、材料大小或内容无法安全核对；请保存有效版本并处理窗口冲突后再盘点。");
      return;
    }
    setInventoryOpen(true);
    setInventoryInvite(undefined);
  }, [commitPendingUpdate, setActionError, status.externalConflict]);

  const inventoryRecordKey = inventoryMaterial ? inventoryKey(inventoryMaterial) : undefined;
  useEffect(() => {
    if (!isAtsDiagnosticsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); setIsAtsDiagnosticsOpen(false); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isAtsDiagnosticsOpen]);

  const lastFetchedInventoryRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!bgDerivedReady || !inventoryRecordKey || page !== "resume" || isStaticPublicPreview()) return;
    const fetchToken = `${inventoryRecordKey}:${inventoryOpen ? "open" : "closed"}`;
    if (lastFetchedInventoryRef.current === fetchToken) return;
    lastFetchedInventoryRef.current = fetchToken;
    let alive = true;
    void inventoryClient.get(inventoryRecordKey).then(
      v => { if (alive) setInventoryReview(v?.session.phase === "confirmed" ? v : null); },
      () => { if (alive) setInventoryReview(null); },
    );
    return () => { alive = false; };
  }, [bgDerivedReady, inventoryRecordKey, page, inventoryOpen]);

  const issues = useMemo(
    () => (bgDerivedReady && bgEffectiveFactBase ? scanFactBase(bgEffectiveFactBase) : EMPTY_ISSUES),
    [bgDerivedReady, bgEffectiveFactBase],
  );
  useEffect(() => {
    if (!bgDerivedReady || !bgDoc || !bgActiveResume) {
      if (!bgDoc || !bgActiveResume) lastFpResumeIdRef.current = undefined;
      return;
    }
    let current = true;
    const targetDoc = bgDoc;
    const targetResumeId = bgActiveResume.id;
    const isInitialOrViewSwitch = lastFpResumeIdRef.current !== targetResumeId;
    lastFpResumeIdRef.current = targetResumeId;

    const computeFp = () => {
      void careerTaskSourceFingerprint(targetDoc, targetResumeId)
        .then(value => {
          if (current) setCareerFpState({ doc: targetDoc, resumeId: targetResumeId, value });
        })
        .catch(() => {});
    };

    if (isInitialOrViewSwitch) {
      computeFp();
      return () => { current = false; };
    }
    const timer = setTimeout(computeFp, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [bgDerivedReady, bgDoc, bgActiveResume]);

  const editorialFindings = useMemo(
    () => (bgDerivedReady && projected ? reviewResumeEdition(projected) : undefined),
    [bgDerivedReady, projected],
  );
  const matchReadiness = useMemo(
    () => (bgDerivedReady && projected ? getJdMatchReadiness(projected) : null),
    [bgDerivedReady, projected],
  );
  const writingDerived = useMemo(
    () => (bgDerivedReady && bgDoc && bgActiveResume && projected ? computeResumeWritingDerived(bgDoc, bgActiveResume, projected) : null),
    [bgDerivedReady, bgDoc, bgActiveResume, projected],
  );
  const resumeEditContext = writingDerived?.resumeEditContext;
  const inventoryFields = writingDerived?.inventoryFields ?? [];
  const copilotSources = useMemo(() => {
    const writingContext = writingDerived?.writingContext ?? [];
    const seen = new Set<string>();
    return writingContext.filter(source => {
      const field = source.targetRef.kind === "claim_text"
        ? `claim_text:${source.targetRef.experienceId}:${source.targetRef.claimId}`
        : source.targetRef.kind;
      const identity = JSON.stringify([field, source.text]);
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    });
  }, [writingDerived]);
  useEffect(() => {
    if (page === "resume" && workspaceTab === "design") showResumeEditor();
  }, [page, workspaceTab]);
  const hasIncompleteDraft = useMemo(
    () => status.kind === "draft" && !!bgDoc && !isCompleteBetterMeDocument(bgDoc),
    [status.kind, bgDoc],
  );
  const agentSources = writingDerived?.agentSources ?? [];
  const linkedResumeNames = useMemo(() => (bgDoc ? resumeNamesByOpportunity(bgDoc) : (Object.create(null) as Record<string, string[]>)), [bgDoc]);
  const resumeViewIdsKey = bgDoc ? bgDoc.resumeViews.map(view => view.id).join("\0") : "";
  const trainingWorkspaces = useMemo(
    () => (bgDoc ? [bgDoc.documentId ?? "default", ...bgDoc.resumeViews.map(view => view.id)] : []),
    [bgDoc?.documentId, resumeViewIdsKey], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const evidenceWorkspace = useMemo(
    () => (bgEffectiveFactBase ? createEvidenceWorkspace(bgEffectiveFactBase, trainingWorkspaces) : null),
    [createEvidenceWorkspace, bgEffectiveFactBase, trainingWorkspaces],
  );
  const desktopLiveCounts = useDesktopLiveCounts(Boolean(ready && bgDoc));
  const desktopTelemetry = useMemo(
    () =>
      bgDoc && bgEffectiveFactBase
        ? computeDesktopResumeTelemetry({
            factBase: bgEffectiveFactBase,
            activeResume: bgActiveResume,
            resumeCount: bgDoc.resumeViews.length,
            issues,
            locale,
            principal: currentPrincipal(),
            counts: desktopLiveCounts,
            configuredProvider: llmConfig.provider,
            configuredModel: llmConfig.model,
            activeResumeTab: workspaceTab,
          })
        : undefined,
    [bgDoc, bgEffectiveFactBase, bgActiveResume, issues, locale, desktopLiveCounts, llmConfig.provider, llmConfig.model, workspaceTab],
  );

  const editResumeForMatching = useCallback(() => {
    setIsJdMatchOpen(false);
    navigatePage("resume");
    switchWorkspaceTab("content");
  }, [navigatePage, switchWorkspaceTab]);

  const navigateToIssue = useCallback((issue: ClaimIssue) => {
    const current = docRef.current;
    const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
    const request = current && view && createIssueNavigation(resolveResumeFactBase(current.factBase, view), issue, ++issueRequestIdRef.current);
    if (!request) {
      setActionError(t("这条要点已删除或不在当前文档中，请重新查看内容检查。", "This item is no longer in this document. Reopen the content checks."));
      return;
    }
    navigatePage("resume");
    switchWorkspaceTab("content");
    setIssueNavigation(request);
    showResumeEditor();
  }, [navigatePage, switchWorkspaceTab, setActionError, t]);

  const handleSaveLlmConfig = useCallback((config: LlmConfig) => {
    const validated = LlmConfigSchema.parse(config);
    try {
      localStorage.setItem(LLM_CONFIG_KEY, JSON.stringify(validated));
    } catch {
      throw new Error(
        t(
          "配置未保存，表单仍在。请检查本机存储空间以及浏览器是否允许此站点保存数据，再点「保存配置」。",
          "The settings were not saved. Your form is still here. Check available storage and this site's storage permissions, then choose Save configuration again.",
        ),
      );
    }
    setLlmConfig(validated);
  }, [t]);

  const openAgentWorkspace = useCallback((job?: DrawerJobContext) => {
    preloadWorkspacePage("agent");
    if (job) {
      setAgentDrawerJob(job);
      setAgentMode("advisor");
      setAgentNavigation(previous => ({ view: "job", id: (previous?.id ?? 0) + 1 }));
    }
    setPage("agent");
  }, [setAgentMode, setPage]);

  const openGrowthRequirement = useCallback((job: DrawerJobContext, quote: string, itemId: string) => {
    setIsJdMatchOpen(false);
    setJdSelection(null);
    openAgentWorkspace(job);
    setAgentNavigation(previous => ({
      view: "learning",
      id: (previous?.id ?? 0) + 1,
      trainingRequirement: { quote, itemId, snapshotVersion: careerJobSnapshotVersion(job) },
    }));
  }, [openAgentWorkspace]);

  const openBackgroundWatch = useCallback((selection?: ResumeDiscoverySelection) => {
    const cur = docRef.current;
    const view = cur?.resumeViews.find(item => item.id === cur.activeResumeId) ?? cur?.resumeViews[0];
    if (!cur || !view) return;
    const facts = resolveResumeFactBase(cur.factBase, view);
    const resume = projectResume(cur.factBase, view);
    const defaults = selection
      ? resumeDiscoveryCriteria(selection.resume, selection.facts, selection.direction)
      : resumeDiscoveryCriteria(resume, facts);
    setResumeDiscovery(undefined);
    setBackgroundWatch({
      scopeKey: JSON.stringify([selection?.documentId ?? cur.documentId ?? "legacy", selection?.viewId ?? view.id]),
      name: selection?.name ?? (view.name === "Default" ? t("我的简历", "My resume") : view.name),
      defaults,
    });
  }, [t]);

  const refreshJobRecommendations = useCallback(() => {
    const current = docRef.current;
    const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
    if (current && view) {
      setJobRecommendation({ documentId: current.documentId!, factBase: resolveResumeFactBase(current.factBase, view), requestId: ++recommendationRequestRef.current });
    }
  }, []);

  const captureResumeTextSelection = useCallback((event: SyntheticEvent) => {
    if (event.type === "keyup" && !(event as unknown as KeyboardEvent).shiftKey) return;
    const target = event.target;
    if (
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLButtonElement ||
      target instanceof HTMLSelectElement
    ) {
      return;
    }
    if (!(target instanceof Element) || !target.closest(".resume-workspace-body")) return;
    if (target.closest("textarea, input, button, select")) return;
    const text = window.getSelection()?.toString().trim();
    if (!text) { setResumeSelectionReference(null); return; }
    const anchor = target.closest<HTMLElement>("[data-editor-anchor]")?.dataset.editorAnchor ?? target.closest<HTMLElement>("[data-preview-anchor]")?.dataset.previewAnchor;
    const label = anchor
      ? ANCHOR_LABELS[anchor] ?? (anchor.startsWith("claim:") ? "经历要点" : anchor.startsWith("experience:") ? "工作经历" : undefined)
      : undefined;
    setResumeSelectionReference({
      type: "resume_text",
      sourceLabel: `简历 · ${label ?? (target.closest(".resume-preview-canvas") ? "预览内容" : "简历内容")}`,
      text,
    });
  }, []);

  const handleApplyCustomResume = useCallback((payload: {
    acceptedProposals: MatchProposal[];
    customResumeName: string;
    targetJobTitle: string;
    targetCompany: string;
  }) => {
    setActionError(
      t(
        `“${payload.customResumeName}”尚未保存。请在岗位定制任务中重新取证并逐句审阅。`,
        `“${payload.customResumeName}” is not saved. Use the evidence-backed tailoring task and review each change.`,
      ),
    );
    navigatePage("agent");
  }, [navigatePage, setActionError, t]);

  const handleShellContent = useCallback(() => switchWorkspaceTab("content"), [switchWorkspaceTab]);
  const handleShellNavigate = useCallback((next: typeof page) => {
    commitPendingUpdate();
    preloadWorkspacePage(next);
    if (next === "resume") setWorkspaceTab("content");
    setPage(next);
  }, [commitPendingUpdate, setPage, setWorkspaceTab]);
  const handleShellDesign = useCallback(() => {
    commitPendingUpdate();
    preloadDesktopTarget("resume-design");
    setPage("resume");
    setWorkspaceTab("design");
    showResumeEditor();
  }, [commitPendingUpdate, setPage, setWorkspaceTab]);
  const handleOpenBackgroundWatch = useCallback(() => openBackgroundWatch(), [openBackgroundWatch]);
  const handleSeedConsumed = useCallback(() => setOpportunitySeed(null), []);
  const handleFocusOpportunityConsumed = useCallback(() => setFocusedOpportunityId(null), []);
  const handleOpenJdModal = useCallback(() => {
    commitPendingUpdate();
    setIsJdMatchOpen(true);
  }, [commitPendingUpdate]);
  const handleOpenOpportunitySources = useCallback(() => navigatePage("opportunities"), [navigatePage]);
  const handleOpenJobSearchBlank = useCallback(() => openJobSearch(), [openJobSearch]);
  const handleOpenMicroApp = useCallback((app: Parameters<typeof emitShellEvent>[1]) => {
    emitShellEvent("betterme:open-micro-app", app as never);
  }, []);
  const handleAnalyzeOpportunityRecord = useCallback(
    (job: Parameters<typeof opportunityDecisionCareerJob>[0] & { location: { city?: string; region?: string }; salaryText?: string }) => {
      openAgentWorkspace({
        ...opportunityDecisionCareerJob(job),
        location: [job.location.city, job.location.region].filter(Boolean).join(" · ") || undefined,
        salary: job.salaryText || undefined,
      });
    },
    [openAgentWorkspace],
  );
  const handleOpenOpportunityFromHome = useCallback(
    (job: { id: string }) => {
      setFocusedOpportunityId(job.id);
      navigatePage("opportunities");
    },
    [navigatePage],
  );
  const handleOpenHomeResumeDiscovery = useCallback(() => {
    navigatePage("resume");
    openResumeDiscovery();
  }, [navigatePage, openResumeDiscovery]);
  const handleOpenHomeInventory = useCallback(() => {
    navigatePage("resume");
    openInventory();
  }, [navigatePage]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleSaveAtlasOpportunity = useCallback(
    (seed: OpportunitySeed) => {
      setOpportunitySeed(seed);
      navigatePage("opportunities");
    },
    [navigatePage],
  );
  const handleAnalyzeAtlasItem = useCallback(
    (item: { jobTitle: string; company: string; text: string; url?: string; platform?: string }) => {
      openAgentWorkspace({
        title: item.jobTitle,
        company: item.company,
        description: item.text,
        sourceUrl: item.url,
        sourcePlatform: item.platform,
      });
    },
    [openAgentWorkspace],
  );
  const handleOpenProjectUnderstanding = useCallback(() => {
    preloadWorkspacePage("agent");
    setPage("agent");
    setAgentMode("advisor");
    setAgentNavigation(previous => ({ view: "handoff", id: (previous?.id ?? 0) + 1 }));
  }, [setPage, setAgentMode]);
  const handleActivateAgentAdvisor = useCallback(() => {
    setPage("agent");
    setAgentMode("advisor");
    setIsAgentDrawerOpen(false);
  }, [setPage, setAgentMode]);
  const handleOpenConnectionsSettings = useCallback(() => openSystemSettings("connections"), []);
  const handleNavigateBackToResumeContent = useCallback(() => {
    navigatePage("resume");
    switchWorkspaceTab("content");
  }, [navigatePage, switchWorkspaceTab]);
  const handleSaveAgentOpportunity = useCallback(
    (job: DrawerJobContext) => {
      setOpportunitySeed({
        token: crypto.randomUUID(),
        title: job.title,
        company: job.company,
        description: job.description,
        sourceJobId: job.id,
        sourceUrl: job.sourceUrl,
        sourcePlatform: job.sourcePlatform,
      });
      navigatePage("opportunities");
    },
    [navigatePage],
  );
  const handleAnalyzeAutopilotJob = useCallback(
    (job: {
      id: string;
      title: string;
      company: string;
      location: { city?: string; region?: string };
      salaryText?: string;
      description: string;
      sourceUrl?: string;
      sourcePlatform?: string;
    }) => {
      openAgentWorkspace({
        id: job.id,
        title: job.title,
        company: job.company,
        location: [job.location.city, job.location.region].filter(Boolean).join(" · ") || undefined,
        salary: job.salaryText || undefined,
        description: job.description,
        sourceUrl: job.sourceUrl || undefined,
        sourcePlatform: job.sourcePlatform,
      });
    },
    [openAgentWorkspace],
  );
  const handleOpenHistory = useCallback(() => {
    commitPendingUpdate();
    setIsHistoryOpen(true);
  }, [commitPendingUpdate]);
  const handleOpenAiConfig = useCallback(() => setIsAiConfigOpen(true), []);
  const handleOpenNetwork = useCallback(() => setIsNetworkSettingsOpen(true), []);
  const handleCloseNetworkSettings = useCallback(() => setIsNetworkSettingsOpen(false), []);
  const handleOpenSkillAtlas = useCallback(() => {
    commitPendingUpdate();
    setIsSkillAtlasOpen(true);
  }, [commitPendingUpdate]);
  const handleOpenTranslation = useCallback(() => {
    commitPendingUpdate();
    setIsTranslationOpen(true);
  }, [commitPendingUpdate]);
  const handleOpenAtsDiagnostics = useCallback(() => {
    commitPendingUpdate();
    setIsAtsDiagnosticsOpen(true);
  }, [commitPendingUpdate]);
  const handleOpenImportModal = useCallback(() => setIsImportModalOpen(true), []);
  const handleTriggerRestoreFile = useCallback(() => fileInputRef.current?.click(), []);
  const handleDismissIssue = useCallback(() => setIssueNavigation(null), []);
  const handleSelectForResume = useCallback((job: DrawerJobContext) => {
    const viewId = docRef.current?.activeResumeId;
    if (viewId) setReplacementSelection({ viewId, job });
    setJobRecommendation(null);
    switchWorkspaceTab("content");
    showResumeEditor();
  }, [switchWorkspaceTab]);
  const handleEditResumeFromRecs = useCallback(() => {
    switchWorkspaceTab("content");
    requestAnimationFrame(() => {
      const panel = document.getElementById("resume-editor-panel");
      panel?.scrollIntoView({ block: "start", behavior: "instant" });
      panel?.focus({ preventScroll: true });
    });
  }, [switchWorkspaceTab]);
  const handleDismissInventoryInviteToEditor = useCallback(() => {
    setInventoryInvite(undefined);
    switchWorkspaceTab("content");
    showResumeEditor();
  }, [switchWorkspaceTab]);
  const handleStartImportedIntake = useCallback(() => {
    const cur = docRef.current;
    const view = cur?.resumeViews.find(item => item.id === cur.activeResumeId) ?? cur?.resumeViews[0];
    if (!cur || !view) return;
    const facts = resolveResumeFactBase(cur.factBase, view);
    setImportedIntake({
      token: ++importIntakeTokenRef.current,
      documentId: cur.documentId ?? view.id,
      fileName: facts.importSource?.fileName,
    });
  }, []);
  const handleCopilotFocus = useCallback((source: WritingSource) => {
    const target = source.targetRef;
    navigatePage("resume");
    switchWorkspaceTab("content");
    setWritingFocus({
      key: writingTargetKey(target),
      locale: target.locale,
      experienceId: target.kind === "claim_text" ? target.experienceId : undefined,
      requestId: ++issueRequestIdRef.current,
    });
    previewFollowChannel.set({ anchor: target.kind === "claim_text" ? `claim:${target.claimId}` : "profile:headline", source: "focus" });
  }, [navigatePage, switchWorkspaceTab, previewFollowChannel]);
  const handleFocusTranslatedEditor = useCallback(() => {
    switchWorkspaceTab("content");
    setEditorTranslationSync({ requestId: ++issueRequestIdRef.current, mode: "bilingual", anchors: translationReveal?.anchors ?? [] });
  }, [switchWorkspaceTab, translationReveal?.anchors]);
  const handleSelectPreviewAnchor = useCallback((anchor: string) => {
    switchWorkspaceTab("content");
    setEditorFocusAnchor({ anchor, requestId: ++issueRequestIdRef.current });
  }, [switchWorkspaceTab]);
  const handleSelectResumeView = useCallback((nextId: string) => {
    const current = docRef.current;
    if (current) edit({ ...current, activeResumeId: nextId });
  }, [edit]);
  const handleImportedIntakeConsumed = useCallback(() => setImportedIntake(null), []);
  const handleApplyRefactorDocument = useCallback((nextDoc: NonNullable<typeof doc>, label: string) => {
    if (status.externalConflict) return false;
    edit(nextDoc);
    void protectEdit(label);
    return true;
  }, [status.externalConflict, edit, protectEdit]);
  const handleJumpToAnchor = useCallback((anchor: string) => {
    navigatePage("resume");
    switchWorkspaceTab("content");
    setEditorFocusAnchor({ anchor, requestId: ++issueRequestIdRef.current });
  }, [navigatePage, switchWorkspaceTab]);
  const handleNavigateGrowth = useCallback(() => {
    preloadWorkspacePage("growth");
    setMockInterviewTrainingSeed(undefined);
    setPage("growth");
  }, [setPage]);

  const jobWatchControls = useMemo(
    () => (
      <Suspense fallback={null}>
        <BackgroundJobWatchCenter
          target={backgroundWatch}
          onAnalyzeJob={openAgentWorkspace}
          onCloseTarget={() => setBackgroundWatch(undefined)}
          onOpenMap={() => {
            setBackgroundWatch(undefined);
            navigatePage("atlas");
          }}
        />
      </Suspense>
    ),
    [backgroundWatch, openAgentWorkspace, navigatePage],
  );

  const avatarInitial = useMemo(
    () => (bgDoc ? resolveUserAvatarInitial(bgDoc.factBase, currentPrincipal(), "我") : "我"),
    [bgDoc],
  );
  const firstRunEligible =
    page === "resume" &&
    workspaceTab === "content" &&
    !isAiConfigOpen &&
    !isNetworkSettingsOpen &&
    !isJdMatchOpen &&
    !isAgentDrawerOpen &&
    !isImportModalOpen &&
    !isHistoryOpen &&
    !isRestoring;

  const handlePrepareFirstRun = useCallback(() => {
    navigatePage("resume");
    switchWorkspaceTab("content");
    setIsMenuOpen(false);
  }, [navigatePage, switchWorkspaceTab]);

  const accountControls = useMemo(
    () => (
      <AccountControlsSlot
        avatarInitial={avatarInitial}
        eligible={firstRunEligible}
        onPrepare={handlePrepareFirstRun}
      />
    ),
    [avatarInitial, firstRunEligible, handlePrepareFirstRun],
  );

  const mac = isMacPlatform();
  const commandItems = useMemo(
    () =>
      buildWorkspaceCommandItems({
        open: isCommandPaletteOpen,
        t,
        shortcuts,
        mac,
        workspaceTab,
        focused,
        canUndo: isCommandPaletteOpen ? docUndo.peekCanUndo() : false,
        canRedo: isCommandPaletteOpen ? docUndo.peekCanRedo() : false,
        setPage: navigatePage,
        setWorkspaceTab: switchWorkspaceTab,
        setFocused,
        openResumeDiscovery,
        flush,
        undoCurrent,
        redoCurrent,
        openHistory: handleOpenHistory,
        openInventory,
        openImportModal: handleOpenImportModal,
        openSkillAtlas: handleOpenSkillAtlas,
        exportInteractivePortfolio: handleExportInteractivePortfolio,
        exportJsonResume: handleExportJsonResume,
        openAtsDiagnostics: handleOpenAtsDiagnostics,
        setTemplate,
      }),
    [
      isCommandPaletteOpen,
      t,
      shortcuts,
      mac,
      workspaceTab,
      focused,
      setFocused,
      docUndo,
      navigatePage,
      switchWorkspaceTab,
      openResumeDiscovery,
      flush,
      undoCurrent,
      redoCurrent,
      handleOpenHistory,
      openInventory,
      handleOpenImportModal,
      handleOpenSkillAtlas,
      handleExportInteractivePortfolio,
      handleExportJsonResume,
      handleOpenAtsDiagnostics,
      setTemplate,
    ],
  );

  const careerTaskConfig = useMemo(
    () => ({
      workspaceKey: bgDoc?.documentId ?? "default",
      sourceResumeId: bgActiveResume?.id ?? "default",
      sourceResumeName: bgActiveResume?.name ?? "Default",
      sourceFingerprint: careerSourceFingerprint,
      onSave: handleSaveCareerTask,
      onCommitFact: handleCommitCareerFact,
      onReconcile: reconcileCareerWorkspace,
    }),
    [
      bgDoc?.documentId,
      bgActiveResume?.id,
      bgActiveResume?.name,
      careerSourceFingerprint,
      handleSaveCareerTask,
      handleCommitCareerFact,
      reconcileCareerWorkspace,
    ],
  );

  if (ready && loadError && !doc) {
    const { rawOfficialRecovery, rawDraftRecovery, rawPreviousDraftRecovery } = status;
    const hasRecoveryBytes = [rawOfficialRecovery, rawDraftRecovery, rawPreviousDraftRecovery].some(raw => raw !== undefined);
    return (
      <div className="recovery-screen">
        <WorkspacePreferences />
        <div className="recovery-card">
          <ShieldCheck size={28} />
          <h1>{t("先保护好你的简历", "Protect your resume first")}</h1>
          <p role="alert">{loadError}</p>
          <p>
            {hasRecoveryBytes
              ? t("可以下载此工作区的原始记录，或从有效备份恢复。", "Download the original records from this workspace or restore a valid backup.")
              : t("此工作区暂未读到可下载的原始数据。可以从有效备份恢复。", "No original data is available to download from this workspace. You can restore a valid backup.")}
          </p>
          <input type="file" ref={fileInputRef} accept=".json" onChange={handleFileSelected} className="hidden" />
          <div className="flex flex-wrap gap-3">
            {rawOfficialRecovery !== undefined && (
              <button className="studio-button" onClick={() => downloadJson(rawOfficialRecovery, "better-me-backup-recovery.json")}>
                {t("下载原始数据", "Download original data")}
              </button>
            )}
            {rawDraftRecovery !== undefined && (
              <button className="studio-button" onClick={() => downloadJson(rawDraftRecovery, "better-me-draft-recovery.json")}>
                {t("下载原始草稿", "Download original draft")}
              </button>
            )}
            {rawPreviousDraftRecovery !== undefined && (
              <button className="studio-button" onClick={() => downloadJson(rawPreviousDraftRecovery, "better-me-draft-before-switch.json")}>
                {t("下载切换前草稿", "Download pre-switch draft")}
              </button>
            )}
            <button className="studio-button primary" onClick={() => fileInputRef.current?.click()}>{t("恢复 JSON 备份", "Restore a JSON backup")}</button>
            <button className="studio-button" onClick={() => void resetDemo()}>{t("恢复演示", "Reset demo")}</button>
          </div>
          {actionError && <p role="alert">{actionError}</p>}
        </div>
      </div>
    );
  }

  if (!ready || !doc || !activeResume || !projected || !effectiveFactBase || !bgDoc || !bgActiveResume || !bgEffectiveFactBase || !evidenceWorkspace) {
    return <StudioBootShell hint={t("正在打开你的简历工作室…", "Opening your resume studio…")} />;
  }

  const visibleFacts = effectiveFactBase;
  const previewFacts = bgEffectiveFactBase;
  const previewResume = bgActiveResume;
  const personalStatements = bgDoc.factBase.personalStatements;
  const autoSaveDescription = !autoSaveSettings.enabled
    ? t("自动保存已关闭", "Autosave is off")
    : autoSaveSettings.trigger === "enter"
      ? t("按回车保存", "Press Enter to save")
      : autoSaveSettings.trigger === "blur"
        ? t("离开编辑项时保存", "Save when leaving a field")
        : t(`停止输入 ${autoSaveSettings.delayMs / 1000} 秒后保存`, `Save after ${autoSaveSettings.delayMs / 1000} seconds of inactivity`);
  const saveShortcutLabel = formatShortcut(shortcuts.save);
  const cmdShortcutLabel = formatShortcut(shortcuts.commandPalette);

  const copilotActive =
    deferredPage === "resume" &&
    !inventoryOpen &&
    !(inventoryInvite && inventoryInvite === doc.documentId) &&
    workspaceTab === "content" &&
    !isHistoryOpen &&
    !isJdMatchOpen &&
    !isImportModalOpen &&
    !isAiConfigOpen &&
    !isNetworkSettingsOpen &&
    !isAgentDrawerOpen;

  const hasOpenOverlay = Boolean(
    inventoryOpen ||
      isAiConfigOpen ||
      resumeDiscovery ||
      isJdMatchOpen ||
      isImportModalOpen ||
      isTranslationOpen ||
      isHistoryOpen ||
      isAgentDrawerOpen ||
      navigationRecovery.error ||
      agentCompanionReference ||
      agentCompanionPrompt ||
      importedIntake ||
      jobSearch ||
      isCommandPaletteOpen ||
      isAtsDiagnosticsOpen ||
      isSkillAtlasOpen,
  );

  const shouldMountHome = homeInitialized || deferredPage === "home";
  const shouldMountResume = resumeInitialized || deferredPage === "resume";
  const shouldMountOpportunities = opportunitiesInitialized || deferredPage === "opportunities";
  const shouldMountAtlas = atlasInitialized || deferredPage === "atlas";
  const shouldMountResources = resourcesInitialized || deferredPage === "resources";
  const shouldMountGrowth = growthInitialized || deferredPage === "growth";
  const shouldMountAutopilot = autopilotInitialized || deferredPage === "autopilot";
  const shouldMountAgentAdvisor =
    agentAdvisorInitialized || (deferredPage === "agent" && deferredAgentMode === "advisor");
  const shouldMountAgentGrowth =
    agentGrowthInitialized || (deferredPage === "agent" && deferredAgentMode === "growth");
  const shouldMountStudio =
    studioInitialized || (deferredPage === "agent" && deferredAgentMode === "studio");
  const isCurrentWorkspacePendingMount =
    (page === "home" && !shouldMountHome) ||
    (page === "resume" && !shouldMountResume) ||
    (page === "opportunities" && !shouldMountOpportunities) ||
    (page === "atlas" && !shouldMountAtlas) ||
    (page === "resources" && !shouldMountResources) ||
    (page === "growth" && !shouldMountGrowth) ||
    (page === "autopilot" && !shouldMountAutopilot);

  return (
    <LocalAgentRuntimeProvider deferInitialProbe>
      <BetterMeAgentProvider workspaceKey={doc.documentId ?? activeResume.id} deferInitialRouting>
        <AgentSidebarProvider><DesktopShell desktopTelemetry={desktopTelemetry} factBase={previewFacts} jobWatchControls={jobWatchControls} page={page} resumeTab={workspaceTab} focused={focused} onContent={handleShellContent} accountControls={accountControls} onNavigate={handleShellNavigate} onDesign={handleShellDesign} onHistory={handleOpenHistory} onAiConfig={handleOpenAiConfig} onNetwork={handleOpenNetwork}><div className="studio-app compact-chrome">
              <AgentSourceBridge sources={agentSources} />
              <DeferredCareerTaskSurface
                workspaceKey={bgDoc.documentId ?? "default"}
                sourceResumeId={previewResume.id}
                sourceResumeName={previewResume.name}
                sourceFingerprint={careerSourceFingerprint}
                resumeFields={resumeEditContext}
                llmConfig={llmConfig}
                onSave={handleSaveCareerTask}
                onCommitFact={handleCommitCareerFact}
                onReconcile={reconcileCareerWorkspace}
              />
              <input type="file" ref={fileInputRef} onChange={handleFileSelected} accept=".json" className="hidden" />
              <div className="studio-workspace">
                {page !== "home" && page !== "resume" && page !== "agent" && page !== "atlas" && page !== "autopilot" && page !== "opportunities" && page !== "growth" && page !== "resources" && (
                  <header className="studio-header no-print">
                    <Suspense fallback={null}>
                      <AgentTopBarStatus
                        config={llmConfig}
                        active={false}
                        onNavigateToAgent={() => navigatePage("agent")}
                        onOpenAiConfig={() => openSystemSettings("connections")}
                      />
                    </Suspense>
                  </header>
                )}
                {isCurrentWorkspacePendingMount && (
                  <div className="secondary-workspace no-print" aria-busy="true" />
                )}
                {shouldMountHome && (
                  <KeepAliveSlot
                    active={page === "home"}
                    childActive={deferredPage === "home"}
                    className="secondary-workspace no-print"
                  >
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载今日中枢…", "Loading continuity home…")}</div>}>
                      <ContinuityHomeWorkspace
                        active={deferredPage === "home"}
                        factBase={previewFacts}
                        activeResume={previewResume}
                        resumeCount={bgDoc.resumeViews.length}
                        issues={issues}
                        onNavigate={handleShellNavigate}
                        onOpenResumeDiscovery={handleOpenHomeResumeDiscovery}
                        onOpenJobSearch={handleOpenJobSearchBlank}
                        onOpenInventory={handleOpenHomeInventory}
                        onOpenGrowthWorkshop={handleNavigateGrowth}
                        onAnalyzeOpportunity={handleAnalyzeOpportunityRecord}
                        onOpenOpportunity={handleOpenOpportunityFromHome}
                      />
                    </Suspense>
                  </KeepAliveSlot>
                )}
                {shouldMountResume && (
                  <ResumeStudioPane
                    visible={page === "resume"}
                    active={deferredPage === "resume"}
                    workspaceTab={workspaceTab}
                    t={t}
                    doc={doc}
                    liveDocStore={liveDocStore}
                    docRef={docRef}
                    activeResume={activeResume}
                    visibleFacts={visibleFacts}
                    previewFacts={previewFacts}
                    previewResume={previewResume}
                    projected={projected}
                    issues={issues}
                    issueNavigation={issueNavigation}
                    matchReadinessReason={matchReadiness?.reason}
                    autoSaveSettings={autoSaveSettings}
                    setAutoSaveSettings={setAutoSaveSettings}
                    autoSavePreferenceError={autoSavePreferenceError}
                    status={status}
                    hasIncompleteDraft={hasIncompleteDraft}
                    isRestoring={isRestoring}
                    actionError={actionError}
                    loadError={loadError}
                    focused={focused}
                    setFocused={setFocused}
                    llmConfig={llmConfig}
                    isMenuOpen={isMenuOpen}
                    setIsMenuOpen={setIsMenuOpen}
                    resumeSelectionReference={resumeSelectionReference}
                    setResumeSelectionReference={setResumeSelectionReference}
                    setAgentCompanionReference={setAgentCompanionReference}
                    captureResumeTextSelection={captureResumeTextSelection}
                    inventoryInvite={inventoryInvite}
                    setInventoryInvite={setInventoryInvite}
                    onStartImportedIntake={handleStartImportedIntake}
                    jobRecommendation={jobRecommendation}
                    setJobRecommendation={setJobRecommendation}
                    editorJob={editorJob}
                    careerSourceFingerprint={careerSourceFingerprint}
                    editionReadback={editionReadback}
                    checkReplacementReadback={checkReplacementReadback}
                    saveReplacementEdition={saveReplacementEdition}
                    editorTranslationSync={editorTranslationSync}
                    writingFocus={writingFocus}
                    editorFocusAnchor={editorFocusAnchor}
                    copilotSources={copilotSources}
                    inventoryOpen={inventoryOpen}
                    currentInventorySession={currentInventory?.session}
                    inventoryWriting={inventoryWriting}
                    editorialFindings={editorialFindings}
                    agentDrawerJob={agentDrawerJob}
                    copilotActive={copilotActive}
                    targetJdText={targetJdText}
                    translationReveal={translationReveal}
                    dismissTranslationReveal={dismissTranslationReveal}
                    previewFollowChannel={previewFollowChannel}
                    handlePreviewTargetChange={handlePreviewTargetChange}
                    onDismissIssue={handleDismissIssue}
                    edit={edit}
                    updateFactBase={updateFactBase}
                    updateResume={updateResume}
                    updateStyles={updateStyles}
                    setResumeLocale={setResumeLocale}
                    setTemplate={setTemplate}
                    flush={flush}
                    navigateToIssue={navigateToIssue}
                    openResumeDiscovery={openResumeDiscovery}
                    openJobSearch={openJobSearch}
                    openBackgroundWatch={handleOpenBackgroundWatch}
                    openSkillAtlas={handleOpenSkillAtlas}
                    openInventory={openInventory}
                    openTranslation={handleOpenTranslation}
                    openAtsDiagnostics={handleOpenAtsDiagnostics}
                    openHistory={handleOpenHistory}
                    openImportModal={handleOpenImportModal}
                    refreshJobRecommendations={refreshJobRecommendations}
                    handleExportBackup={handleExportBackup}
                    handleExportJsonResume={handleExportJsonResume}
                    handleExportInteractivePortfolio={handleExportInteractivePortfolio}
                    onTriggerRestoreFile={handleTriggerRestoreFile}
                    deleteResumeView={deleteResumeView}
                    resetDemo={resetDemo}
                    setPage={navigatePage}
                    onOpenAtlas={() => setPage("atlas")}
                    openAgentWorkspace={openAgentWorkspace}
                    onSelectForResume={handleSelectForResume}
                    onEditResumeFromRecs={handleEditResumeFromRecs}
                    onDismissInventoryInviteToEditor={handleDismissInventoryInviteToEditor}
                    handleApplyWritingProposal={handleApplyWritingProposal}
                    onCopilotFocus={handleCopilotFocus}
                    onFocusTranslatedEditor={handleFocusTranslatedEditor}
                    onSelectPreviewAnchor={handleSelectPreviewAnchor}
                    onDownloadRawJson={downloadJson}
                  />
                )}
                {shouldMountOpportunities && (
                  <KeepAliveSlot
                    active={page === "opportunities"}
                    childActive={deferredPage === "opportunities"}
                    className="secondary-workspace no-print"
                  >
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载机会工作区…", "Loading opportunity workspace…")}</div>}>
                      <OpportunityWorkspace
                        seed={opportunitySeed}
                        onSeedConsumed={handleSeedConsumed}
                        focusOpportunityId={focusedOpportunityId}
                        onFocusOpportunityConsumed={handleFocusOpportunityConsumed}
                        linkedResumeNames={linkedResumeNames}
                        getCurrentResumeMaterial={currentResumeMaterial}
                        getDecisionEvidence={currentOpportunityDecisionEvidence}
                        getDecisionContext={currentOpportunityDecisionContext}
                        onOpenJd={handleOpenJdModal}
                        onOpenNetworkSettings={handleOpenNetwork}
                        onCreateResume={createJobResume}
                        onAnalyze={handleAnalyzeOpportunityRecord}
                      />
                    </Suspense>
                  </KeepAliveSlot>
                )}
                {shouldMountAtlas && (
                  <KeepAliveSlot
                    active={page === "atlas"}
                    childActive={deferredPage === "atlas"}
                    className="secondary-workspace no-print"
                  >
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载岗位地图…", "Loading opportunity atlas…")}</div>}>
                      <AtlasWorkspace
                        onOpenJobSearch={handleOpenJobSearchBlank}
                        resume={projected}
                        factBase={previewFacts}
                        resumeIdentity={JSON.stringify([bgDoc.documentId, previewResume.id])}
                        agentConfig={llmConfig}
                        onAskAgentAboutHarvest={setAgentCompanionPrompt}
                        onOpenOpportunitySources={handleOpenOpportunitySources}
                        active={deferredPage === "atlas"}
                        onSaveOpportunity={handleSaveAtlasOpportunity}
                        onAnalyze={handleAnalyzeAtlasItem}
                      />
                    </Suspense>
                  </KeepAliveSlot>
                )}
                {shouldMountResources && (
                  <KeepAliveSlot
                    active={page === "resources"}
                    childActive={deferredPage === "resources"}
                    className="secondary-workspace no-print"
                  >
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载知识中心…", "Loading knowledge hub…")}</div>}>
                      <KnowledgeHubWorkspace
                        onOpenProjectUnderstanding={handleOpenProjectUnderstanding}
                        onOpenGrowthMaterials={handleNavigateGrowth}
                      />
                    </Suspense>
                  </KeepAliveSlot>
                )}
                {shouldMountGrowth && (
                  <KeepAliveSlot
                    active={page === "growth"}
                    childActive={deferredPage === "growth"}
                    className="secondary-workspace no-print"
                  >
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在打开成长工坊…", "Opening growth studio…")}</div>}>
                      <GrowthJourneyWorkspace cloudConfig={llmConfig} mockInterviewSeed={mockInterviewTrainingSeed} />
                    </Suspense>
                  </KeepAliveSlot>
                )}
                <div className="secondary-workspace no-print" hidden={page !== "agent"}>
                  {agentMode !== "advisor" && (
                    <Suspense fallback={null}>
                      <AgentTaskNavigation
                        active={agentMode}
                        onOpenArea={openAgentArea}
                        onSelect={view => {
                          setAgentNavigation(previous => ({ view, id: (previous?.id ?? 0) + 1 }));
                          setAgentMode("advisor");
                        }}
                        onBack={handleNavigateBackToResumeContent}
                      />
                    </Suspense>
                  )}
                  {shouldMountAgentAdvisor && (
                    <KeepAliveSlot
                      active={page === "agent" && agentMode === "advisor"}
                      childActive={deferredPage === "agent" && deferredAgentMode === "advisor"}
                      className="cs-advisor-slot"
                    >
                      <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载 AI 职业顾问…", "Loading AI career advisor…")}</div>}>
                        <AgentWorkspace
                          onOpenJobSearch={openJobSearch}
                          evidenceWorkspace={evidenceWorkspace}
                          navigationRequest={agentNavigation}
                          onOpenArea={openAgentArea}
                          workspaceKey={previewResume.id ?? "default"}
                          active={deferredPage === "agent" && deferredAgentMode === "advisor"}
                          onActivate={handleActivateAgentAdvisor}
                          job={agentDrawerJob}
                          resume={projected}
                          personalStatements={personalStatements}
                          resumeEditContext={resumeEditContext}
                          careerTaskConfig={careerTaskConfig}
                          onApplyResumeProposal={handleApplyResumeProposal}
                          onPracticeFromInterviewAnswer={openPracticeFromInterviewAnswer}
                          llmConfig={llmConfig}
                          onOpenConfig={handleOpenConnectionsSettings}
                          onNavigateToResume={handleNavigateBackToResumeContent}
                          onApplyToResume={handleApplyCustomResume}
                          onSaveOpportunity={handleSaveAgentOpportunity}
                        />
                      </Suspense>
                    </KeepAliveSlot>
                  )}
                  <KeepAliveSlot
                    active={page === "agent" && agentMode === "growth"}
                    childActive={deferredPage === "agent" && deferredAgentMode === "growth"}
                    className="cs-growth-slot"
                  >
                    {shouldMountAgentGrowth && (
                      <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在读取成长记录…", "Loading learning records…")}</div>}>
                        <GrowthJourneyWorkspace cloudConfig={llmConfig} mockInterviewSeed={mockInterviewTrainingSeed} />
                      </Suspense>
                    )}
                  </KeepAliveSlot>
                  {shouldMountStudio && (
                    <KeepAliveSlot
                      active={page === "agent" && agentMode === "studio"}
                      childActive={deferredPage === "agent" && deferredAgentMode === "studio"}
                      className="cs-studio-slot"
                    >
                      <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载证据工作台…", "Loading the evidence workspace…")}</div>}>
                        <CareerStudioWorkspace
                          active={deferredPage === "agent" && deferredAgentMode === "studio"}
                          workspaceKey={bgDoc.documentId ?? "default"}
                          resumeId={previewResume.id}
                          sourceFingerprint={careerSourceFingerprint ?? ""}
                          resume={projected}
                          resumeEditContext={resumeEditContext}
                          onApplyWording={handleStudioWording}
                          onAdoptLayout={handleStudioLayout}
                          onAdoptEvidence={handleStudioEvidence}
                        />
                      </Suspense>
                    </KeepAliveSlot>
                  )}
                </div>
                {shouldMountAutopilot && (
                  <KeepAliveSlot
                    active={page === "autopilot"}
                    childActive={deferredPage === "autopilot"}
                    className="secondary-workspace no-print"
                  >
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载 Autopilot 工坊…", "Loading Autopilot Studio…")}</div>}>
                      <AutopilotStudioWorkspace
                        active={deferredPage === "autopilot"}
                        llmConfig={llmConfig}
                        factBase={previewFacts}
                        resume={projected}
                        onOpenMicroApp={handleOpenMicroApp}
                        onOpenOpportunitySources={handleOpenOpportunitySources}
                        onOpenOpportunity={handleOpenOpportunitySources}
                        onAnalyzeOpportunity={handleAnalyzeAutopilotJob}
                      />
                    </Suspense>
                  </KeepAliveSlot>
                )}
                <footer className="studio-footer no-print">
                  <span>
                    <ShieldCheck size={12} />
                    {t("本地优先存储", "Local-first storage")}
                    {undoFeedback && <span className="bm-undo-feedback"> · {undoFeedback}</span>}
                  </span>
                  <span>
                    {page === "resume"
                      ? t(`${autoSaveDescription} · ${saveShortcutLabel} 保存 · ${cmdShortcutLabel} 命令面板`, `${autoSaveDescription} · ${saveShortcutLabel} save · ${cmdShortcutLabel} commands`)
                      : page === "home"
                        ? t(`今日与目标中枢 · 零自动模型消耗 · ${cmdShortcutLabel} 命令面板`, `Continuity Home · Zero auto LLM · ${cmdShortcutLabel} commands`)
                        : page === "growth"
                          ? t(`靶向练习与隔时复测工坊 · ${cmdShortcutLabel} 命令面板`, `Growth & Retest Studio · ${cmdShortcutLabel} commands`)
                          : page === "opportunities"
                            ? t(`变更需点击保存 · ${cmdShortcutLabel} 命令面板`, `Save to apply changes · ${cmdShortcutLabel} commands`)
                            : page === "atlas"
                              ? t(`实时索引与地图同步 · ${cmdShortcutLabel} 命令面板`, `Map & index synced · ${cmdShortcutLabel} commands`)
                              : page === "agent"
                                ? t(`AI 职业顾问工作台 · ${cmdShortcutLabel} 命令面板`, `AI Career Workspace · ${cmdShortcutLabel} commands`)
                                : page === "autopilot"
                                  ? t(`投递自动化工作台 · ${cmdShortcutLabel} 命令面板`, `Autopilot Studio · ${cmdShortcutLabel} commands`)
                                  : t(`知识与取证中心 · ${cmdShortcutLabel} 命令面板`, `Knowledge & Evidence Hub · ${cmdShortcutLabel} commands`)}
                  </span>
                </footer>
              </div>
            </div>
          </DesktopShell>
          <div className="no-print">
            <NetworkSettingsModal isOpen={isNetworkSettingsOpen} onClose={handleCloseNetworkSettings} />
            <DeferredWorkspaceOverlays
              hasOpenOverlay={hasOpenOverlay}
              overlayProps={{
                t,
                page,
                setPage: navigatePage,
                setWorkspaceTab: switchWorkspaceTab,
                doc: bgDoc,
                docRef,
                activeResume: previewResume,
                visibleFacts: previewFacts,
                projected,
                personalStatements,
                llmConfig,
                onSaveLlmConfig: handleSaveLlmConfig,
                evidenceWorkspace,
                openGrowthRequirement,
                isNetworkSettingsOpen: false,
                setIsNetworkSettingsOpen,
                inventoryOpen,
                setInventoryOpen,
                inventoryMaterial,
                inventoryFields,
                assertInventorySource,
                inventoryWriting,
                setInventoryReview,
                isAiConfigOpen,
                setIsAiConfigOpen,
                resumeDiscovery,
                setResumeDiscovery,
                openBackgroundWatch,
                jobRecommendationDocumentId: jobRecommendation?.documentId,
                refreshJobRecommendations,
                isJdMatchOpen,
                setIsJdMatchOpen,
                jdSelection,
                setJdSelection,
                setOpportunitySeed,
                editResumeForMatching,
                isImportModalOpen,
                setIsImportModalOpen,
                onImportResumeSuccess: handleImportResumeSuccess,
                isTranslationOpen,
                setIsTranslationOpen,
                restoreOperationRef,
                adoptEnglishTranslation,
                isHistoryOpen,
                setIsHistoryOpen,
                history,
                persistenceStatus: status,
                checkpoint,
                restoreVersion,
                restoreVersionField,
                isAgentDrawerOpen,
                setIsAgentDrawerOpen,
                agentDrawerJob,
                setAgentDrawerJob,
                onSelectResumeView: handleSelectResumeView,
                handleApplyCustomResume,
                navigationRecovery,
                openJobSearch,
                agentCompanionReference,
                setAgentCompanionReference,
                agentCompanionPrompt,
                setAgentCompanionPrompt,
                importedIntake,
                onImportedIntakeConsumed: handleImportedIntakeConsumed,
                jobSearch,
                setJobSearch,
                setBackgroundWatch,
                isCommandPaletteOpen,
                setIsCommandPaletteOpen,
                commandItems,
                isAtsDiagnosticsOpen,
                setIsAtsDiagnosticsOpen,
                isSkillAtlasOpen,
                setIsSkillAtlasOpen,
                updateResume,
                updateFactBase,
                handleApplyResumeProposal,
                onApplyRefactorDocument: handleApplyRefactorDocument,
                handleExportInteractivePortfolio,
                onJumpToAnchor: handleJumpToAnchor,
                onNavigateGrowth: handleNavigateGrowth,
              }}
            />
            {perfHudEverOpened && (
              <Suspense fallback={null}>
                <PerfMonitorOverlay />
              </Suspense>
            )}
          </div>
        </AgentSidebarProvider>
      </BetterMeAgentProvider>
    </LocalAgentRuntimeProvider>
  );
}
