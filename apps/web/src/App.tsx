import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type SyntheticEvent } from "react";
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
import { FactEditor } from "./components/FactEditor";
import { ResumePreview } from "./components/ResumePreview";
import { ArrowRight, Loader2, MessageSquare, ShieldCheck, Sparkles, X } from "lucide-react";
import type { BackgroundWatchTarget } from "./components/BackgroundJobWatch";
import { resumeDiscoveryCriteria } from "./lib/resume-discovery-criteria";
import type { ResumeDiscoverySelection } from "./components/ResumeJobDiscoveryDialog";
import { inventorySource } from "./lib/inventory-source";
import { inventoryClient } from "./services/inventory-client";
import { careerJobSnapshotVersion, inventoryKey, type InventoryView, type TrainingMockInterviewSource } from "@better-me/agent-contracts";
import "./components/career-inventory.css";
import { ResizableWorkspace } from "./components/ResizableWorkspace";
import { showResumeEditor } from "./lib/agent-navigation";
import { DEFAULT_LLM_CONFIG, upgradeGeminiDefault } from "./lib/llm-config";
import type { DrawerJobContext } from "./components/JdMatchDrawer";
import type { TrainingRequirementSelection } from "./components/CareerTrainingPanel";
import { AgentTaskNavigation, type AgentTaskView } from "./components/AgentTaskNavigation";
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
import { opportunityDecisionCareerJob, readOpportunityLibrary } from "./lib/opportunities";
import { useDocumentPersistence } from "./lib/useDocumentPersistence";
import { isStaticPublicPreview } from "./lib/runtime-mode";
import { useUiPreferences } from "./lib/ui-preferences";
import { WorkspacePreferences } from "./components/WorkspacePreferences";
import { WorkspaceMenu } from "./components/WorkspaceMenu";
import { createPreviewFollowChannel, type PreviewFollowTarget } from "./lib/preview-follow";
import { createIssueNavigation, type IssueNavigationRequest } from "./lib/issue-navigation";
import { formatShortcut, isEditableOrOverlayShortcutTarget, isMacPlatform, matchesShortcut, useShortcuts } from "./lib/shortcuts";
import { useDocumentUndo } from "./lib/useDocumentUndo";
import { AgentTopBarStatus } from "./components/AgentTopBarStatus";
import { LocalAgentRuntimeProvider } from "./lib/local-agent-runtime";
import { ResumeWritingCopilot, type InventoryWritingControl } from "./components/ResumeWritingCopilot";
import { FirstRunGuide } from "./components/FirstRunGuide";
import { writingTargetKey } from "./lib/resume-copilot";
import { reviewResumeEdition } from "./lib/resume-editorial-review";
import { AgentSourceBridge, BetterMeAgentProvider } from "./lib/betterme-agent/react";
import { AgentSidebarProvider } from "./components/AgentSidebar";
import { DesktopShell } from "./components/desktop/DesktopShell";
import { computeDesktopResumeTelemetry, useDesktopLiveCounts } from "./lib/desktop-live-telemetry";
import "./components/desktop/desktop.css";
import { RecoverableModule } from "./components/atlas/RecoverableModule";
import { emitShellEvent } from "./lib/shell-bus";
import { downloadJson, useResumeDocumentController } from "./lib/use-resume-document-controller";
import { useCareerTaskBridge } from "./lib/use-career-task-bridge";
import { buildWorkspaceCommandItems } from "./lib/command-palette-items";
import { GlobalWorkspaceOverlays, type JdSelectionState } from "./components/GlobalWorkspaceOverlays";
import { ResumeStudioHeader } from "./components/resume/ResumeStudioHeader";

const ResumeReplacementEditor = lazy(() => import("./components/ResumeReplacementEditor").then(module => ({ default: module.ResumeReplacementEditor })));
const BackgroundJobWatchCenter = lazy(() => import("./components/BackgroundJobWatch").then(module => ({ default: module.BackgroundJobWatchCenter })));
const UnifiedCareerTaskSurface = lazy(() => import("./components/UnifiedCareerTaskSurface").then(module => ({ default: module.UnifiedCareerTaskSurface })));
const ResumeThemeStyles = lazy(() => import("./components/resume/ResumeThemeStyles"));
const ContinuityHomeWorkspace = lazy(() => import("./components/ContinuityHomeWorkspace").then(module => ({ default: module.ContinuityHomeWorkspace })));
const ResumeDesignPanel = lazy(() => import("./components/ResumeDesignPanel").then(module => ({ default: module.ResumeDesignPanel })));
const ImportSourceReview = lazy(() => import("./components/ImportSourceReview").then(module => ({ default: module.ImportSourceReview })));
const loadAtlasWorkspace = () => import("./components/AtlasWorkspace");
function AtlasWorkspace(props: ComponentProps<typeof import("./components/AtlasWorkspace").default>) {
  return <RecoverableModule load={loadAtlasWorkspace} componentProps={props} label="岗位地图" onExit={props.onOpenOpportunitySources} />;
}
const ResumeJobRecommendations = lazy(() => import("./components/ResumeJobRecommendations"));
const CareerStudioWorkspace = lazy(() => import("./components/CareerStudioWorkspace").then(module => ({ default: module.CareerStudioWorkspace })));
const GrowthJourneyWorkspace = lazy(() => import("./components/GrowthWorkspace").then(module => ({ default: module.GrowthWorkspace })));
const AgentWorkspace = lazy(() => import("./components/AgentWorkspace").then(module => ({ default: module.AgentWorkspace })));
const OpportunityWorkspace = lazy(() => import("./components/OpportunityWorkspace").then(module => ({ default: module.OpportunityWorkspace })));
const KnowledgeHubWorkspace = lazy(() => import("./components/KnowledgeHubWorkspace").then(module => ({ default: module.KnowledgeHubWorkspace })));
const AutopilotStudioWorkspace = lazy(() => import("./components/AutopilotStudioWorkspace").then(module => ({ default: module.AutopilotStudioWorkspace })));

const LLM_CONFIG_KEY = "better-me:llm-config";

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
  const docUndo = useDocumentUndo<NonNullable<typeof doc>>(50);
  const { page, setPage, workspaceTab, setWorkspaceTab, agentMode, setAgentMode, recovery: navigationRecovery } = useWorkspaceNavigation();

  const [studioInitialized, setStudioInitialized] = useState(agentMode === "studio");
  const [agentNavigation, setAgentNavigation] = useState<{ view: AgentTaskView; id: number; trainingRequirement?: TrainingRequirementSelection }>();
  const [mockInterviewTrainingSeed, setMockInterviewTrainingSeed] = useState<TrainingMockInterviewSource>();
  function openAgentArea(area: "growth" | "studio") {
    if (area === "studio") setStudioInitialized(true);
    setAgentMode(area);
  }
  function openPracticeFromInterviewAnswer(source: TrainingMockInterviewSource) {
    setMockInterviewTrainingSeed(source);
    setPage("growth");
  }

  const [focused, setFocused] = useState(false);
  const [resumeDiscovery, setResumeDiscovery] = useState<ResumeDiscoverySelection>();
  const [jobSearch, setJobSearch] = useState<{ initialMessage?: string }>();
  const openJobSearch = useCallback((initialMessage?: string) => setJobSearch({ initialMessage }), []);
  const [backgroundWatch, setBackgroundWatch] = useState<BackgroundWatchTarget>();

  const [homeInitialized, setHomeInitialized] = useState(page === "home");
  const [atlasInitialized, setAtlasInitialized] = useState(page === "atlas");
  const [opportunitiesInitialized, setOpportunitiesInitialized] = useState(page === "opportunities");
  const [growthInitialized, setGrowthInitialized] = useState(page === "growth");
  const [resourcesInitialized, setResourcesInitialized] = useState(page === "resources");
  const [agentAdvisorInitialized, setAgentAdvisorInitialized] = useState(page === "agent" && agentMode === "advisor");
  const [autopilotInitialized, setAutopilotInitialized] = useState(page === "autopilot");
  useEffect(() => {
    if (page === "home") setHomeInitialized(true);
    if (page === "atlas") setAtlasInitialized(true);
    if (page === "opportunities") setOpportunitiesInitialized(true);
    if (page === "growth") setGrowthInitialized(true);
    if (page === "resources") setResourcesInitialized(true);
    if (page === "agent" && agentMode === "advisor") setAgentAdvisorInitialized(true);
    if (page === "autopilot") setAutopilotInitialized(true);
  }, [page, agentMode]);

  const [opportunitySeed, setOpportunitySeed] = useState<OpportunitySeed | null>(null);
  const [focusedOpportunityId, setFocusedOpportunityId] = useState<string | null>(null);
  const [jdSelection, setJdSelection] = useState<JdSelectionState | null>(null);
  const previewFollowChannel = useMemo(() => createPreviewFollowChannel(), []);
  const handlePreviewTargetChange = useCallback((target: PreviewFollowTarget) => previewFollowChannel.set(target), [previewFollowChannel]);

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
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isAtsDiagnosticsOpen, setIsAtsDiagnosticsOpen] = useState(false);
  const [isSkillAtlasOpen, setIsSkillAtlasOpen] = useState(false);
  const [editorFocusAnchor, setEditorFocusAnchor] = useState<{ anchor: string; requestId: number } | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(DEFAULT_LLM_CONFIG);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const [careerFpState, setCareerFpState] = useState<{ doc: NonNullable<typeof doc>; resumeId: string; value: string }>();
  const lastFpResumeIdRef = useRef<string | undefined>(undefined);

  const activeResume = useMemo(() => doc?.resumeViews.find(view => view.id === doc.activeResumeId) ?? doc?.resumeViews[0] ?? null, [doc]);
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
    try {
      const saved = localStorage.getItem(LLM_CONFIG_KEY);
      if (saved) {
        const parsed = LlmConfigSchema.safeParse(JSON.parse(saved));
        if (parsed.success) setLlmConfig(upgradeGeminiDefault(parsed.data));
      }
    } catch {
      /* Separate model configuration must not prevent opening the resume. */
    }
  }, []);

  const effectiveFactBase = useMemo(() => (doc && activeResume ? resolveResumeFactBase(doc.factBase, activeResume) : doc?.factBase), [doc, activeResume]);
  const projected = useMemo(() => (doc && activeResume ? projectResume(doc.factBase, activeResume) : null), [doc, activeResume]);

  function openResumeDiscovery(direction?: string) {
    if (!doc || !activeResume || !projected || !effectiveFactBase) return;
    setResumeDiscovery({
      documentId: doc.documentId,
      viewId: activeResume.id,
      name: activeResume.name === "Default" ? t("我的简历", "My resume") : activeResume.name,
      facts: effectiveFactBase,
      resume: projected,
      direction,
    });
  }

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
    if (!activeResume || activeResume.resumePreset !== "ats-en") return undefined;
    const direct = editorJob?.description?.trim();
    if (direct) return direct;
    if (!activeResume.targetJdId) return undefined;
    return readOpportunityLibrary().library.jobs.find(job => job.id === activeResume.targetJdId)?.description?.trim() || undefined;
  }, [activeResume, editorJob]);

  const inventoryMaterial = useMemo(() => {
    if (!doc?.documentId || !activeResume || !effectiveFactBase) return null;
    try { return inventorySource(doc.documentId, activeResume.id, effectiveFactBase); } catch { return null; }
  }, [doc?.documentId, activeResume?.id, effectiveFactBase]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentInventory = inventoryReview?.session.source.fingerprint === inventoryMaterial?.fingerprint ? inventoryReview : null;

  function assertInventorySource() {
    const cur = docRef.current;
    const view = cur?.resumeViews.find(r => r.id === cur.activeResumeId);
    if (
      !cur?.documentId ||
      !view ||
      !inventoryMaterial ||
      status.externalConflict ||
      inventorySource(cur.documentId, view.id, resolveResumeFactBase(cur.factBase, view)).fingerprint !== inventoryMaterial.fingerprint
    ) {
      throw Error("底稿已变化，请重新核对最新版本。");
    }
  }

  function openInventory() {
    if (doc && !doc.documentId) {
      setActionError("这份早期文档没有可绑定的标识，尚未开始盘点。可从更多简历操作下载 JSON 备份，再使用「从备份恢复」保留内容和视图并生成新标识。");
      return;
    }
    if (!inventoryMaterial || status.externalConflict) {
      setActionError("底稿标识、材料大小或内容无法安全核对；请保存有效版本并处理窗口冲突后再盘点。");
      return;
    }
    setInventoryOpen(true);
    setInventoryInvite(undefined);
  }

  const inventoryRecordKey = inventoryMaterial ? inventoryKey(inventoryMaterial) : undefined;
  useEffect(() => {
    if (!isAtsDiagnosticsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); setIsAtsDiagnosticsOpen(false); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isAtsDiagnosticsOpen]);

  useEffect(() => {
    if (!inventoryRecordKey || page !== "resume" || isStaticPublicPreview()) return;
    let alive = true;
    void inventoryClient.get(inventoryRecordKey).then(
      v => { if (alive) setInventoryReview(v?.session.phase === "confirmed" ? v : null); },
      () => { if (alive) setInventoryReview(null); },
    );
    return () => { alive = false; };
  }, [inventoryRecordKey, page, inventoryOpen]);

  const issues = useMemo(() => (effectiveFactBase ? scanFactBase(effectiveFactBase) : []), [effectiveFactBase]);
  useEffect(() => {
    if (!doc || !activeResume) {
      lastFpResumeIdRef.current = undefined;
      return;
    }
    let current = true;
    const targetDoc = doc;
    const targetResumeId = activeResume.id;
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
    const timer = setTimeout(computeFp, 80);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [doc, activeResume]);

  const editorialFindings = useMemo(() => (projected ? reviewResumeEdition(projected) : undefined), [projected]);
  const matchReadiness = useMemo(() => (projected ? getJdMatchReadiness(projected) : null), [projected]);
  const writingDerived = useMemo(
    () => (doc && activeResume && projected ? computeResumeWritingDerived(doc, activeResume, projected) : null),
    [doc, activeResume, projected],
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
    () => status.kind === "draft" && !!doc && !isCompleteBetterMeDocument(doc),
    [status.kind, doc],
  );
  const agentSources = writingDerived?.agentSources ?? [];
  const linkedResumeNames = useMemo(() => (doc ? resumeNamesByOpportunity(doc) : (Object.create(null) as Record<string, string[]>)), [doc]);
  const resumeViewIdsKey = doc ? doc.resumeViews.map(view => view.id).join("\0") : "";
  const trainingWorkspaces = useMemo(
    () => (doc ? [doc.documentId ?? "default", ...doc.resumeViews.map(view => view.id)] : []),
    [doc?.documentId, resumeViewIdsKey], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const evidenceWorkspace = useMemo(
    () => (effectiveFactBase ? createEvidenceWorkspace(effectiveFactBase, trainingWorkspaces) : null),
    [createEvidenceWorkspace, effectiveFactBase, trainingWorkspaces],
  );
  const desktopLiveCounts = useDesktopLiveCounts(Boolean(ready && doc));
  const desktopTelemetry = useMemo(
    () =>
      doc && effectiveFactBase
        ? computeDesktopResumeTelemetry({
            factBase: effectiveFactBase,
            activeResume,
            resumeCount: doc.resumeViews.length,
            issues,
            locale,
            principal: currentPrincipal(),
            counts: desktopLiveCounts,
            configuredProvider: llmConfig.provider,
            configuredModel: llmConfig.model,
            activeResumeTab: workspaceTab,
          })
        : undefined,
    [doc, effectiveFactBase, activeResume, issues, locale, desktopLiveCounts, llmConfig.provider, llmConfig.model, workspaceTab],
  );

  function editResumeForMatching() {
    setIsJdMatchOpen(false);
    setPage("resume");
    setWorkspaceTab("content");
  }

  function navigateToIssue(issue: ClaimIssue) {
    const current = docRef.current;
    const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
    const request = current && view && createIssueNavigation(resolveResumeFactBase(current.factBase, view), issue, ++issueRequestIdRef.current);
    if (!request) {
      setActionError(t("这条要点已删除或不在当前文档中，请重新查看内容检查。", "This item is no longer in this document. Reopen the content checks."));
      return;
    }
    setPage("resume");
    setWorkspaceTab("content");
    setIssueNavigation(request);
    showResumeEditor();
  }

  function handleSaveLlmConfig(config: LlmConfig) {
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
  }

  function openAgentWorkspace(job?: DrawerJobContext) {
    if (job) {
      setAgentDrawerJob(job);
      setAgentMode("advisor");
      setAgentNavigation(previous => ({ view: "job", id: (previous?.id ?? 0) + 1 }));
    }
    setPage("agent");
  }

  function openGrowthRequirement(job: DrawerJobContext, quote: string, itemId: string) {
    setIsJdMatchOpen(false);
    setJdSelection(null);
    openAgentWorkspace(job);
    setAgentNavigation(previous => ({
      view: "learning",
      id: (previous?.id ?? 0) + 1,
      trainingRequirement: { quote, itemId, snapshotVersion: careerJobSnapshotVersion(job) },
    }));
  }

  function openBackgroundWatch(selection?: ResumeDiscoverySelection) {
    if (!doc || !activeResume || !projected || !effectiveFactBase) return;
    const defaults = selection
      ? resumeDiscoveryCriteria(selection.resume, selection.facts, selection.direction)
      : resumeDiscoveryCriteria(projected, effectiveFactBase);
    setResumeDiscovery(undefined);
    setBackgroundWatch({
      scopeKey: JSON.stringify([selection?.documentId ?? doc.documentId ?? "legacy", selection?.viewId ?? activeResume.id]),
      name: selection?.name ?? (activeResume.name === "Default" ? t("我的简历", "My resume") : activeResume.name),
      defaults,
    });
  }

  function refreshJobRecommendations() {
    const current = docRef.current;
    const view = current?.resumeViews.find(item => item.id === current.activeResumeId);
    if (current && view) {
      setJobRecommendation({ documentId: current.documentId!, factBase: resolveResumeFactBase(current.factBase, view), requestId: ++recommendationRequestRef.current });
    }
  }

  function captureResumeTextSelection(event: SyntheticEvent) {
    const target = event.target;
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
  }

  function handleApplyCustomResume(payload: {
    acceptedProposals: MatchProposal[];
    customResumeName: string;
    targetJobTitle: string;
    targetCompany: string;
  }) {
    setActionError(
      t(
        `“${payload.customResumeName}”尚未保存。请在岗位定制任务中重新取证并逐句审阅。`,
        `“${payload.customResumeName}” is not saved. Use the evidence-backed tailoring task and review each change.`,
      ),
    );
    setPage("agent");
  }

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

  if (!ready || !doc || !activeResume || !projected || !effectiveFactBase || !evidenceWorkspace) {
    return (
      <div className="studio-loading">
        <Loader2 size={24} className="animate-spin" />
        <span>{t("正在打开你的简历工作室…", "Opening your resume studio…")}</span>
      </div>
    );
  }

  const visibleFacts = effectiveFactBase;
  const personalStatements = doc.factBase.personalStatements;
  const autoSaveDescription = !autoSaveSettings.enabled
    ? t("自动保存已关闭", "Autosave is off")
    : autoSaveSettings.trigger === "enter"
      ? t("按回车保存", "Press Enter to save")
      : autoSaveSettings.trigger === "blur"
        ? t("离开编辑项时保存", "Save when leaving a field")
        : t(`停止输入 ${autoSaveSettings.delayMs / 1000} 秒后保存`, `Save after ${autoSaveSettings.delayMs / 1000} seconds of inactivity`);
  const saveShortcutLabel = formatShortcut(shortcuts.save);
  const cmdShortcutLabel = formatShortcut(shortcuts.commandPalette);
  const mac = isMacPlatform();

  const commandItems = buildWorkspaceCommandItems({
    open: isCommandPaletteOpen,
    t,
    shortcuts,
    mac,
    workspaceTab,
    focused,
    canUndo: docUndo.canUndo,
    canRedo: docUndo.canRedo,
    setPage,
    setWorkspaceTab,
    setFocused,
    openResumeDiscovery,
    flush,
    undoCurrent,
    redoCurrent,
    openHistory: () => setIsHistoryOpen(true),
    openInventory,
    openImportModal: () => setIsImportModalOpen(true),
    openSkillAtlas: () => setIsSkillAtlasOpen(true),
    exportInteractivePortfolio: handleExportInteractivePortfolio,
    exportJsonResume: handleExportJsonResume,
    openAtsDiagnostics: () => setIsAtsDiagnosticsOpen(true),
    setTemplate,
  });

  return (
    <LocalAgentRuntimeProvider>
      <BetterMeAgentProvider workspaceKey={doc.documentId ?? activeResume.id}>
        <AgentSidebarProvider>
          <DesktopShell
            desktopTelemetry={desktopTelemetry}
            jobWatchControls={
              <Suspense fallback={null}>
                <BackgroundJobWatchCenter
                  target={backgroundWatch}
                  onAnalyzeJob={openAgentWorkspace}
                  onCloseTarget={() => setBackgroundWatch(undefined)}
                  onOpenMap={() => {
                    setBackgroundWatch(undefined);
                    setPage("atlas");
                  }}
                />
              </Suspense>
            }
            page={page}
            resumeTab={workspaceTab}
            focused={focused}
            onContent={() => setWorkspaceTab("content")}
            accountControls={
              <FirstRunGuide
                eligible={
                  page === "resume" &&
                  workspaceTab === "content" &&
                  !isAiConfigOpen &&
                  !isNetworkSettingsOpen &&
                  !isJdMatchOpen &&
                  !isAgentDrawerOpen &&
                  !isImportModalOpen &&
                  !isHistoryOpen &&
                  !isRestoring
                }
                onPrepare={() => {
                  setPage("resume");
                  setWorkspaceTab("content");
                  setIsMenuOpen(false);
                }}
                renderTrigger={start => (
                  <WorkspaceMenu
                    initial={resolveUserAvatarInitial(doc.factBase, currentPrincipal(), "我")}
                    onGuide={start}
                    onAiConfig={() => openSystemSettings("connections")}
                  />
                )}
              />
            }
            onNavigate={next => {
              if (next === "resume") setWorkspaceTab("content");
              setPage(next);
            }}
            onDesign={() => {
              setPage("resume");
              setWorkspaceTab("design");
              showResumeEditor();
            }}
            onHistory={() => setIsHistoryOpen(true)}
            onAiConfig={() => setIsAiConfigOpen(true)}
            onNetwork={() => setIsNetworkSettingsOpen(true)}
          >
            <div className="studio-app compact-chrome">
              {page === "resume" && (
                <Suspense fallback={null}>
                  <ResumeThemeStyles />
                </Suspense>
              )}
              <AgentSourceBridge sources={agentSources} />
              <Suspense fallback={null}>
                <UnifiedCareerTaskSurface
                  workspaceKey={doc.documentId ?? "default"}
                  sourceResumeId={activeResume.id}
                  sourceResumeName={activeResume.name}
                  sourceFingerprint={careerSourceFingerprint}
                  resumeFields={resumeEditContext}
                  llmConfig={llmConfig}
                  onSave={handleSaveCareerTask}
                  onCommitFact={handleCommitCareerFact}
                  onReconcile={reconcileCareerWorkspace}
                />
              </Suspense>
              <input type="file" ref={fileInputRef} onChange={handleFileSelected} accept=".json" className="hidden" />
              <div className="studio-workspace">
                {page !== "home" && page !== "resume" && page !== "agent" && page !== "atlas" && page !== "autopilot" && page !== "opportunities" && page !== "growth" && page !== "resources" && (
                  <header className="studio-header no-print">
                    <AgentTopBarStatus
                      config={llmConfig}
                      active={false}
                      onNavigateToAgent={() => setPage("agent")}
                      onOpenAiConfig={() => openSystemSettings("connections")}
                    />
                  </header>
                )}
                {homeInitialized && (
                  <div className="secondary-workspace no-print" hidden={page !== "home"}>
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载今日中枢…", "Loading continuity home…")}</div>}>
                      <ContinuityHomeWorkspace
                        active={page === "home"}
                        factBase={visibleFacts}
                        activeResume={activeResume}
                        resumeCount={doc.resumeViews.length}
                        issues={issues}
                        onNavigate={next => {
                          if (next === "resume") setWorkspaceTab("content");
                          setPage(next);
                        }}
                        onOpenResumeDiscovery={() => {
                          setPage("resume");
                          openResumeDiscovery();
                        }}
                        onOpenJobSearch={() => openJobSearch()}
                        onOpenInventory={() => {
                          setPage("resume");
                          openInventory();
                        }}
                        onOpenGrowthWorkshop={() => {
                          setMockInterviewTrainingSeed(undefined);
                          setPage("growth");
                        }}
                        onAnalyzeOpportunity={job =>
                          openAgentWorkspace({
                            ...opportunityDecisionCareerJob(job),
                            location: [job.location.city, job.location.region].filter(Boolean).join(" · ") || undefined,
                            salary: job.salaryText || undefined,
                          })
                        }
                        onOpenOpportunity={job => {
                          setFocusedOpportunityId(job.id);
                          setPage("opportunities");
                        }}
                      />
                    </Suspense>
                  </div>
                )}
                <div className="resume-workspace-body" hidden={page !== "resume"} onMouseUpCapture={captureResumeTextSelection} onKeyUpCapture={captureResumeTextSelection}>
                  {resumeSelectionReference && (
                    <div className="no-print flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-[11px] text-emerald-950">
                      <MessageSquare size={14} className="shrink-0 text-emerald-700" />
                      <span className="min-w-0 flex-1 truncate" title={resumeSelectionReference.text}>
                        {t("已选中简历预览文字：", "Selected resume text: ")}
                        {resumeSelectionReference.text}
                      </span>
                      <button
                        type="button"
                        className="rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white hover:bg-emerald-800"
                        onClick={() => {
                          setAgentCompanionReference(resumeSelectionReference);
                          setResumeSelectionReference(null);
                        }}
                      >
                        {t("向 Agent 提问", "Ask Agent")}
                      </button>
                      <button
                        type="button"
                        aria-label={t("关闭引用工具", "Dismiss quote action")}
                        onClick={() => setResumeSelectionReference(null)}
                        className="rounded p-1 text-emerald-700 hover:bg-emerald-100"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  )}
                  <ResumeStudioHeader
                    t={t}
                    doc={doc}
                    activeResume={activeResume}
                    visibleFacts={visibleFacts}
                    issues={issues}
                    issueNavigation={issueNavigation}
                    matchReadinessReason={matchReadiness?.reason}
                    autoSaveSettings={autoSaveSettings}
                    setAutoSaveSettings={setAutoSaveSettings}
                    autoSavePreferenceError={autoSavePreferenceError}
                    status={status}
                    focused={focused}
                    setFocused={setFocused}
                    llmConfig={llmConfig}
                    isMenuOpen={isMenuOpen}
                    setIsMenuOpen={setIsMenuOpen}
                    onSelectResumeView={nextId => {
                      const current = docRef.current;
                      if (current) edit({ ...current, activeResumeId: nextId });
                    }}
                    onUpdateResume={updateResume}
                    onEditDocument={edit}
                    onFlush={() => void flush()}
                    onNavigateToIssue={navigateToIssue}
                    onConfirmMetric={(experienceId, claimId) => {
                      updateFactBase({
                        ...visibleFacts,
                        experiences: visibleFacts.experiences.map(exp =>
                          exp.id === experienceId
                            ? {
                                ...exp,
                                claims: exp.claims.map(c => (c.id === claimId && c.metric ? { ...c, metric: { ...c.metric, confirmed: true } } : c)),
                              }
                            : exp,
                        ),
                      });
                    }}
                    onConfirmAllMetrics={() => {
                      updateFactBase({
                        ...visibleFacts,
                        experiences: visibleFacts.experiences.map(exp => ({
                          ...exp,
                          claims: exp.claims.map(c => (c.metric ? { ...c, metric: { ...c.metric, confirmed: true } } : c)),
                        })),
                      });
                    }}
                    onSetResumeLocale={setResumeLocale}
                    onOpenResumeDiscovery={() => openResumeDiscovery()}
                    onOpenJobSearch={() => openJobSearch()}
                    onOpenBackgroundWatch={() => openBackgroundWatch()}
                    onOpenSkillAtlas={() => setIsSkillAtlasOpen(true)}
                    onOpenInventory={openInventory}
                    onOpenTranslation={() => setIsTranslationOpen(true)}
                    onOpenAtsDiagnostics={() => setIsAtsDiagnosticsOpen(true)}
                    onOpenHistory={() => setIsHistoryOpen(true)}
                    onOpenImportModal={() => setIsImportModalOpen(true)}
                    onRefreshJobRecommendations={refreshJobRecommendations}
                    onExportBackup={handleExportBackup}
                    onExportJsonResume={handleExportJsonResume}
                    onExportInteractivePortfolio={() => void handleExportInteractivePortfolio()}
                    onTriggerRestoreFile={() => fileInputRef.current?.click()}
                    onDeleteResumeView={id => void deleteResumeView(id)}
                    onResetDemo={() => void resetDemo()}
                    onSetPage={setPage}
                  />
                  <div className="studio-notices no-print">
                    {(status.kind === "error" ||
                      (status.kind === "draft" && hasIncompleteDraft) ||
                      status.historyError ||
                      isRestoring ||
                      actionError ||
                      status.rawDraftRecovery ||
                      status.rawOfficialRecovery ||
                      status.rawPreviousDraftRecovery ||
                      loadError) && (
                      <div className={`persistence-notice ${status.kind === "error" ? "error" : ""}`} role="status" aria-live="polite">
                        <span>
                          {isRestoring ? t("正在读取备份，继续编辑会取消本次恢复。", "Reading backup. Continuing to edit will cancel this restoration.") : actionError || loadError || status.message}
                          {status.historyError && ` ${status.historyError}`}
                        </span>
                        <div>
                          {status.kind === "error" && <button onClick={() => void flush()}>{t("重试保存", "Retry save")}</button>}
                          {status.rawDraftRecovery && <button onClick={() => downloadJson(status.rawDraftRecovery!, "better-me-draft-recovery.json")}>{t("下载原始草稿", "Download original draft")}</button>}
                          <button onClick={handleExportBackup}>{t("下载备份", "Download backup")}</button>
                          {status.rawOfficialRecovery && <button onClick={() => downloadJson(status.rawOfficialRecovery!, "better-me-backup-recovery.json")}>{t("下载原始文档", "Download original document")}</button>}
                          {status.rawPreviousDraftRecovery && <button onClick={() => downloadJson(status.rawPreviousDraftRecovery!, "better-me-draft-before-switch.json")}>{t("下载切换前草稿", "Download pre-switch draft")}</button>}
                        </div>
                      </div>
                    )}
                    {inventoryInvite && inventoryInvite === doc.documentId && (
                      <section className="iv-invite" aria-label={t("导入后的下一步", "Next step after import")}>
                        <div className="iv-invite-copy">
                          <span className="iv-invite-badge" aria-hidden="true">
                            <Sparkles size={12} />
                            <span>{t("导入完成", "Draft imported")}</span>
                          </span>
                          <strong>{t("旧稿导入好了。这之后，有哪些变化？", "Your resume draft is imported. What has changed since then?")}</strong>
                          <p className="iv-invite-desc">
                            {t("花 2 分钟快速盘点近期新项目、职责升级或关键成果，先选准素材再动笔更省力。", "Take 2 minutes to review recent projects, milestones, or impact before editing.")}
                          </p>
                        </div>
                        <div className="iv-invite-actions">
                          <button type="button" className="iv-primary" onClick={openInventory}>
                            <span>{t("一起盘点最近的变化", "Review recent changes")}</span>
                            <ArrowRight size={15} className="iv-primary-arrow" aria-hidden="true" />
                          </button>
                          <button type="button" className="iv-secondary" onClick={() => { setInventoryInvite(undefined); setWorkspaceTab("content"); showResumeEditor(); }}>
                            {t("直接进入编辑", "Go to editor")}
                          </button>
                        </div>
                      </section>
                    )}
                    {visibleFacts.importSource && (
                      <Suspense fallback={null}>
                        <ImportSourceReview source={visibleFacts.importSource} factBase={visibleFacts} onUpdateFactBase={updateFactBase} />
                      </Suspense>
                    )}
                    {jobRecommendation && jobRecommendation.documentId === doc.documentId && (
                      <Suspense fallback={<div className="persistence-notice" role="status">{t("正在打开岗位推荐…", "Opening job recommendations…")}</div>}>
                        <ResumeJobRecommendations
                          evidenceLinks={doc.requirementEvidence}
                          key={jobRecommendation.documentId}
                          factBase={jobRecommendation.factBase}
                          currentFactBase={visibleFacts}
                          requestId={jobRecommendation.requestId}
                          onRefresh={refreshJobRecommendations}
                          onClose={() => setJobRecommendation(null)}
                          onOpenAtlas={() => setPage("atlas")}
                          onDiscoverOfficialJobs={openResumeDiscovery}
                          onAnalyze={openAgentWorkspace}
                          onSelectForResume={job => {
                            setReplacementSelection({ viewId: activeResume.id, job });
                            setJobRecommendation(null);
                            setWorkspaceTab("content");
                            showResumeEditor();
                          }}
                          onEditResume={() => {
                            setWorkspaceTab("content");
                            requestAnimationFrame(() => {
                              const panel = document.getElementById("resume-editor-panel");
                              panel?.scrollIntoView({ block: "start", behavior: "instant" });
                              panel?.focus({ preventScroll: true });
                            });
                          }}
                        />
                      </Suspense>
                    )}
                  </div>
                  <ResizableWorkspace>
                    <div id="resume-editor-panel" tabIndex={-1} data-onboarding="editor" className="studio-editor-pane no-print">
                      <div id="content-panel" role="tabpanel" className="studio-panel-slot" hidden={workspaceTab !== "content"}>
                        {page === "resume" && workspaceTab === "content" && (
                          <Suspense fallback={null}>
                            <ResumeReplacementEditor
                              key={JSON.stringify([doc.documentId, activeResume.id, editorJob && careerJobSnapshotVersion(editorJob)])}
                              facts={visibleFacts}
                              view={activeResume}
                              projected={projected}
                              fingerprint={careerSourceFingerprint}
                              initialJob={editorJob}
                              onCheckReadback={() => void checkReplacementReadback()}
                              readback={
                                editionReadback &&
                                !editionReadback.identitySignal.aborted &&
                                editionReadback.workspaceKey === (doc.documentId ?? "default") &&
                                (activeResume.id === editionReadback.editionId || activeResume.id === editionReadback.receipt.sourceResumeId)
                                  ? editionReadback
                                  : undefined
                              }
                              workspaceKey={doc.documentId ?? "default"}
                              config={llmConfig}
                              onSave={saveReplacementEdition}
                            />
                          </Suspense>
                        )}
                        <FactEditor
                          translationSync={editorTranslationSync}
                          writingFocus={writingFocus}
                          focusAnchor={editorFocusAnchor}
                          factBase={visibleFacts}
                          onChange={updateFactBase}
                          onAskAgentReference={reference => setAgentCompanionReference(reference)}
                          textStyles={activeResume.textStyles}
                          onTextStylesChange={updateStyles}
                          onPreviewTargetChange={handlePreviewTargetChange}
                          issueNavigation={issueNavigation}
                          onDismissIssue={() => setIssueNavigation(null)}
                        />
                      </div>
                      <div id="design-panel" role="tabpanel" className="studio-panel-slot" hidden={workspaceTab !== "design"}>
                        <Suspense fallback={null}>
                          <ResumeDesignPanel view={activeResume} factBase={visibleFacts} onChange={updateResume} />
                        </Suspense>
                      </div>
                    </div>
                    <div id="resume-preview-panel" className="studio-preview-pane">
                      <ResumeWritingCopilot
                        key={`${doc.documentId ?? "legacy"}:${activeResume.id}:${activeResume.targetJdId ?? ""}`}
                        sessionKey={`${doc.documentId ?? "legacy"}:${activeResume.id}:${activeResume.targetJdId ?? ""}`}
                        isolatedResumeId={activeResume.isolatedFactBase ? activeResume.id : undefined}
                        sources={copilotSources}
                        inventorySession={currentInventory?.session}
                        inventoryControl={inventoryWriting}
                        editorialFindings={editorialFindings}
                        config={llmConfig}
                        careerTask={{ sourceResumeId: activeResume.id, sourceFingerprint: careerSourceFingerprint, job: agentDrawerJob }}
                        active={
                          page === "resume" &&
                          !inventoryOpen &&
                          !(inventoryInvite && inventoryInvite === doc.documentId) &&
                          workspaceTab === "content" &&
                          !isHistoryOpen &&
                          !isJdMatchOpen &&
                          !isImportModalOpen &&
                          !isAiConfigOpen &&
                          !isNetworkSettingsOpen &&
                          !isAgentDrawerOpen
                        }
                        onApply={handleApplyWritingProposal}
                        onFocus={source => {
                          const target = source.targetRef;
                          setPage("resume");
                          setWorkspaceTab("content");
                          setWritingFocus({
                            key: writingTargetKey(target),
                            locale: target.locale,
                            experienceId: target.kind === "claim_text" ? target.experienceId : undefined,
                            requestId: ++issueRequestIdRef.current,
                          });
                          previewFollowChannel.set({ anchor: target.kind === "claim_text" ? `claim:${target.claimId}` : "profile:headline", source: "focus" });
                        }}
                      >
                        <ResumePreview
                          resume={projected}
                          view={activeResume}
                          factBase={visibleFacts}
                          targetJdText={targetJdText}
                          onViewChange={updateResume}
                          onOpenTranslation={() => setIsTranslationOpen(true)}
                          translationReveal={translationReveal}
                          onDismissTranslationReveal={dismissTranslationReveal}
                          onFocusTranslatedEditor={() => {
                            setWorkspaceTab("content");
                            setEditorTranslationSync({ requestId: ++issueRequestIdRef.current, mode: "bilingual", anchors: translationReveal?.anchors ?? [] });
                          }}
                          onTemplateChange={setTemplate}
                          followChannel={workspaceTab === "content" ? previewFollowChannel : null}
                          onSelectAnchor={anchor => {
                            setWorkspaceTab("content");
                            setEditorFocusAnchor({ anchor, requestId: ++issueRequestIdRef.current });
                          }}
                          onOpenAtsDiagnostics={() => setIsAtsDiagnosticsOpen(true)}
                        />
                      </ResumeWritingCopilot>
                    </div>
                  </ResizableWorkspace>
                </div>
                {opportunitiesInitialized && (
                  <div className="secondary-workspace no-print" hidden={page !== "opportunities"}>
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载机会工作区…", "Loading opportunity workspace…")}</div>}>
                      <OpportunityWorkspace
                        seed={opportunitySeed}
                        onSeedConsumed={() => setOpportunitySeed(null)}
                        focusOpportunityId={focusedOpportunityId}
                        onFocusOpportunityConsumed={() => setFocusedOpportunityId(null)}
                        linkedResumeNames={linkedResumeNames}
                        getCurrentResumeMaterial={currentResumeMaterial}
                        getDecisionEvidence={currentOpportunityDecisionEvidence}
                        getDecisionContext={currentOpportunityDecisionContext}
                        onOpenJd={() => setIsJdMatchOpen(true)}
                        onOpenNetworkSettings={() => setIsNetworkSettingsOpen(true)}
                        onCreateResume={createJobResume}
                        onAnalyze={job => {
                          openAgentWorkspace({
                            ...opportunityDecisionCareerJob(job),
                            location: [job.location.city, job.location.region].filter(Boolean).join(" · ") || undefined,
                            salary: job.salaryText || undefined,
                          });
                        }}
                      />
                    </Suspense>
                  </div>
                )}
                {atlasInitialized && (
                  <div className="secondary-workspace no-print" hidden={page !== "atlas"}>
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载岗位地图…", "Loading opportunity atlas…")}</div>}>
                      <AtlasWorkspace
                        onOpenJobSearch={() => openJobSearch()}
                        resume={projected}
                        factBase={visibleFacts}
                        resumeIdentity={JSON.stringify([doc.documentId, activeResume.id])}
                        agentConfig={llmConfig}
                        onAskAgentAboutHarvest={setAgentCompanionPrompt}
                        onOpenOpportunitySources={() => setPage("opportunities")}
                        active={page === "atlas"}
                        onSaveOpportunity={seed => {
                          setOpportunitySeed(seed);
                          setPage("opportunities");
                        }}
                        onAnalyze={item => {
                          openAgentWorkspace({ title: item.jobTitle, company: item.company, description: item.text, sourceUrl: item.url, sourcePlatform: item.platform });
                        }}
                      />
                    </Suspense>
                  </div>
                )}
                {resourcesInitialized && (
                  <div className="secondary-workspace no-print" hidden={page !== "resources"}>
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载知识中心…", "Loading knowledge hub…")}</div>}>
                      <KnowledgeHubWorkspace
                        onOpenProjectUnderstanding={() => {
                          setPage("agent");
                          setAgentMode("advisor");
                          setAgentNavigation(previous => ({ view: "handoff", id: (previous?.id ?? 0) + 1 }));
                        }}
                        onOpenGrowthMaterials={() => {
                          setMockInterviewTrainingSeed(undefined);
                          setPage("growth");
                        }}
                      />
                    </Suspense>
                  </div>
                )}
                {growthInitialized && (
                  <div className="secondary-workspace no-print" hidden={page !== "growth"}>
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在打开成长工坊…", "Opening growth studio…")}</div>}>
                      <GrowthJourneyWorkspace cloudConfig={llmConfig} mockInterviewSeed={mockInterviewTrainingSeed} />
                    </Suspense>
                  </div>
                )}
                <div className="secondary-workspace no-print" hidden={page !== "agent"}>
                  {agentMode !== "advisor" && (
                    <AgentTaskNavigation
                      active={agentMode}
                      onOpenArea={openAgentArea}
                      onSelect={view => {
                        setAgentNavigation(previous => ({ view, id: (previous?.id ?? 0) + 1 }));
                        setAgentMode("advisor");
                      }}
                      onBack={() => {
                        setPage("resume");
                        setWorkspaceTab("content");
                      }}
                    />
                  )}
                  {agentAdvisorInitialized && (
                    <div className="cs-advisor-slot" hidden={agentMode !== "advisor"}>
                      <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载 AI 职业顾问…", "Loading AI career advisor…")}</div>}>
                        <AgentWorkspace
                          onOpenJobSearch={openJobSearch}
                          evidenceWorkspace={evidenceWorkspace}
                          navigationRequest={agentNavigation}
                          onOpenArea={openAgentArea}
                          workspaceKey={activeResume?.id ?? "default"}
                          active={page === "agent" && agentMode === "advisor"}
                          onActivate={() => {
                            setPage("agent");
                            setAgentMode("advisor");
                            setIsAgentDrawerOpen(false);
                          }}
                          job={agentDrawerJob}
                          resume={projected}
                          personalStatements={personalStatements}
                          resumeEditContext={resumeEditContext}
                          careerTaskConfig={{
                            workspaceKey: doc.documentId ?? "default",
                            sourceResumeId: activeResume.id,
                            sourceResumeName: activeResume.name,
                            sourceFingerprint: careerSourceFingerprint,
                            onSave: handleSaveCareerTask,
                            onCommitFact: handleCommitCareerFact,
                            onReconcile: reconcileCareerWorkspace,
                          }}
                          onApplyResumeProposal={handleApplyResumeProposal}
                          onPracticeFromInterviewAnswer={openPracticeFromInterviewAnswer}
                          llmConfig={llmConfig}
                          onOpenConfig={() => openSystemSettings("connections")}
                          onNavigateToResume={() => {
                            setPage("resume");
                            setWorkspaceTab("content");
                          }}
                          onApplyToResume={handleApplyCustomResume}
                          onSaveOpportunity={job => {
                            setOpportunitySeed({
                              token: crypto.randomUUID(),
                              title: job.title,
                              company: job.company,
                              description: job.description,
                              sourceJobId: job.id,
                              sourceUrl: job.sourceUrl,
                              sourcePlatform: job.sourcePlatform,
                            });
                            setPage("opportunities");
                          }}
                        />
                      </Suspense>
                    </div>
                  )}
                  <div className="cs-growth-slot" hidden={agentMode !== "growth"}>
                    {page === "agent" && agentMode === "growth" && (
                      <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在读取成长记录…", "Loading learning records…")}</div>}>
                        <GrowthJourneyWorkspace cloudConfig={llmConfig} mockInterviewSeed={mockInterviewTrainingSeed} />
                      </Suspense>
                    )}
                  </div>
                  {studioInitialized && (
                    <div className="cs-studio-slot" hidden={agentMode !== "studio"}>
                      <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载证据工作台…", "Loading the evidence workspace…")}</div>}>
                        <CareerStudioWorkspace
                          active={page === "agent" && agentMode === "studio"}
                          workspaceKey={doc.documentId ?? "default"}
                          resumeId={activeResume.id}
                          sourceFingerprint={careerSourceFingerprint ?? ""}
                          resume={projected}
                          resumeEditContext={resumeEditContext}
                          onApplyWording={handleStudioWording}
                          onAdoptLayout={handleStudioLayout}
                          onAdoptEvidence={handleStudioEvidence}
                        />
                      </Suspense>
                    </div>
                  )}
                </div>
                {autopilotInitialized && (
                  <div className="secondary-workspace no-print" hidden={page !== "autopilot"}>
                    <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载 Autopilot 工坊…", "Loading Autopilot Studio…")}</div>}>
                      <AutopilotStudioWorkspace
                        active={page === "autopilot"}
                        factBase={visibleFacts}
                        resume={projected}
                        onOpenMicroApp={app => emitShellEvent("betterme:open-micro-app", app)}
                        onOpenOpportunitySources={() => setPage("opportunities")}
                        onOpenOpportunity={() => setPage("opportunities")}
                        onAnalyzeOpportunity={job =>
                          openAgentWorkspace({
                            id: job.id,
                            title: job.title,
                            company: job.company,
                            location: [job.location.city, job.location.region].filter(Boolean).join(" · ") || undefined,
                            salary: job.salaryText || undefined,
                            description: job.description,
                            sourceUrl: job.sourceUrl || undefined,
                            sourcePlatform: job.sourcePlatform,
                          })
                        }
                      />
                    </Suspense>
                  </div>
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
          <GlobalWorkspaceOverlays
            t={t}
            page={page}
            setPage={setPage}
            setWorkspaceTab={setWorkspaceTab}
            doc={doc}
            docRef={docRef}
            activeResume={activeResume}
            visibleFacts={visibleFacts}
            projected={projected}
            personalStatements={personalStatements}
            llmConfig={llmConfig}
            onSaveLlmConfig={handleSaveLlmConfig}
            evidenceWorkspace={evidenceWorkspace}
            openGrowthRequirement={openGrowthRequirement}
            isNetworkSettingsOpen={isNetworkSettingsOpen}
            setIsNetworkSettingsOpen={setIsNetworkSettingsOpen}
            inventoryOpen={inventoryOpen}
            setInventoryOpen={setInventoryOpen}
            inventoryMaterial={inventoryMaterial}
            inventoryFields={inventoryFields}
            assertInventorySource={assertInventorySource}
            inventoryWriting={inventoryWriting}
            setInventoryReview={setInventoryReview}
            isAiConfigOpen={isAiConfigOpen}
            setIsAiConfigOpen={setIsAiConfigOpen}
            resumeDiscovery={resumeDiscovery}
            setResumeDiscovery={setResumeDiscovery}
            openBackgroundWatch={openBackgroundWatch}
            jobRecommendationDocumentId={jobRecommendation?.documentId}
            refreshJobRecommendations={refreshJobRecommendations}
            isJdMatchOpen={isJdMatchOpen}
            setIsJdMatchOpen={setIsJdMatchOpen}
            jdSelection={jdSelection}
            setJdSelection={setJdSelection}
            setOpportunitySeed={setOpportunitySeed}
            editResumeForMatching={editResumeForMatching}
            isImportModalOpen={isImportModalOpen}
            setIsImportModalOpen={setIsImportModalOpen}
            onImportResumeSuccess={handleImportResumeSuccess}
            isTranslationOpen={isTranslationOpen}
            setIsTranslationOpen={setIsTranslationOpen}
            restoreOperationRef={restoreOperationRef}
            adoptEnglishTranslation={adoptEnglishTranslation}
            isHistoryOpen={isHistoryOpen}
            setIsHistoryOpen={setIsHistoryOpen}
            history={history}
            persistenceStatus={status}
            checkpoint={checkpoint}
            restoreVersion={restoreVersion}
            restoreVersionField={restoreVersionField}
            isAgentDrawerOpen={isAgentDrawerOpen}
            setIsAgentDrawerOpen={setIsAgentDrawerOpen}
            agentDrawerJob={agentDrawerJob}
            handleApplyCustomResume={handleApplyCustomResume}
            navigationRecovery={navigationRecovery}
            openJobSearch={openJobSearch}
            agentCompanionReference={agentCompanionReference}
            setAgentCompanionReference={setAgentCompanionReference}
            agentCompanionPrompt={agentCompanionPrompt}
            setAgentCompanionPrompt={setAgentCompanionPrompt}
            jobSearch={jobSearch}
            setJobSearch={setJobSearch}
            setBackgroundWatch={setBackgroundWatch}
            isCommandPaletteOpen={isCommandPaletteOpen}
            setIsCommandPaletteOpen={setIsCommandPaletteOpen}
            commandItems={commandItems}
            isAtsDiagnosticsOpen={isAtsDiagnosticsOpen}
            setIsAtsDiagnosticsOpen={setIsAtsDiagnosticsOpen}
            isSkillAtlasOpen={isSkillAtlasOpen}
            setIsSkillAtlasOpen={setIsSkillAtlasOpen}
            updateResume={updateResume}
            handleExportInteractivePortfolio={handleExportInteractivePortfolio}
            onJumpToAnchor={anchor => {
              setPage("resume");
              setWorkspaceTab("content");
              setEditorFocusAnchor({ anchor, requestId: ++issueRequestIdRef.current });
            }}
            onNavigateGrowth={() => {
              setMockInterviewTrainingSeed(undefined);
              setPage("growth");
            }}
          />
        </AgentSidebarProvider>
      </BetterMeAgentProvider>
    </LocalAgentRuntimeProvider>
  );
}
