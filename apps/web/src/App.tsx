import { lazy, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWorkspaceNavigation } from "./lib/workspace-navigation";
import { resolveResumeFactBase, type FactBase } from "@better-me/core";
import type { InventoryView } from "@better-me/agent-contracts";
import "./components/career-inventory.css";
import "./components/CareerStudioWorkspace.css";
import "./components/agent-guide.css";
import "./components/workspace-refinements.css";
import "./components/resume-paper.css";
import "./components/preview-toolbar.css";
import "./components/template-gallery.css";
import "./components/resume-themes.css";
import "./components/resume-signature-templates.css";
import "./components/desktop/desktop.css";
import { useConfirm } from "./components/ConfirmationDialog";
import { useDocumentPersistence } from "./lib/useDocumentPersistence";
import { useUiPreferences } from "./lib/ui-preferences";
import { createPreviewFollowChannel } from "./lib/preview-follow";
import type { IssueNavigationRequest } from "./lib/issue-navigation";
import { formatShortcut, isEditableOrOverlayShortcutTarget, isMacPlatform, matchesShortcut, useShortcuts } from "./lib/shortcuts";
import { useDocumentUndo } from "./lib/useDocumentUndo";
import { LocalAgentRuntimeProvider } from "./lib/local-agent-runtime";
import type { ResumeTextReference } from "./services/agent-client";
import { openSystemSettings } from "./lib/settings-navigation";
import { showResumeEditor } from "./lib/agent-navigation";
import { AgentSourceBridge, BetterMeAgentProvider } from "./lib/betterme-agent/react";
import { PetAgentSignalProvider } from "./lib/pet-agent-signal";
import { AgentSidebarProvider } from "./components/AgentSidebar";
import { MemoryNetworkHost } from "./components/memory-network/MemoryNetworkHost";
import { DesktopShell } from "./components/desktop/DesktopShell";
import { useResumeDocumentController } from "./lib/use-resume-document-controller";
import type { JdSelectionState } from "./components/GlobalWorkspaceOverlays";
import { KeepAliveSlot, useAfterPaintValue } from "./app-shell/KeepAliveSlot";
import { StudioBootShell } from "./app-shell/StudioBootShell";
import { AppWorkspaceStage } from "./app-shell/AppWorkspaceStage";
import { DeferredBackgroundJobWatch } from "./app-shell/DeferredBackgroundJobWatch";
import {
  AccountControlsSlot,
  AppRecoveryScreen,
  DeferredCareerTaskSurface,
  DeferredWorkspaceOverlays,
  NetworkSettingsModal,
} from "./app-shell/AppStatusFooter";
import { useAppCareerOrchestration } from "./app-shell/useAppCareerOrchestration";
import { useAppNavigationAndShortcuts } from "./app-shell/useAppNavigationAndShortcuts";
import { preloadWorkspacePage, scheduleIdleWorkspaceWarmup } from "./app-shell/workspace-preload";
import { isPerfMonitorOpen, setPerfWorkspace, subscribePerfMonitor } from "./lib/perf-monitor";
import {
  hydrateSessionContinuity,
  patchSessionContinuity,
  readSessionContinuity,
  subscribeSessionContinuityHydrated,
} from "./lib/session-continuity";

const PerfMonitorOverlay = lazy(() => import("./app-shell/PerfMonitorOverlay").then(module => ({ default: module.PerfMonitorOverlay })));
const identityClone = <T,>(value: T): T => value;

export function App() {
  const { t, locale } = useUiPreferences();
  const confirm = useConfirm();
  const persistence = useDocumentPersistence();
  const {
    doc, liveDocStore, commitPendingUpdate, ready, loadError, status,
    update, replace, restoreField, checkpoint, protectEdit,
    saveReviewedVersion, readOfficialForReview, flush, history,
  } = persistence;
  const { shortcuts } = useShortcuts();
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const docUndo = useDocumentUndo<NonNullable<typeof doc>>(50, identityClone, isCommandPaletteOpen);
  const { page, setPage, workspaceTab, setWorkspaceTab, agentMode, setAgentMode, recovery: navigationRecovery } = useWorkspaceNavigation();
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [mainWindowHidden, setMainWindowHidden] = useState(() => readSessionContinuity()?.desktopShell?.mainHidden ?? false);
  const deferredPage = useAfterPaintValue(page);
  const deferredAgentMode = useAfterPaintValue(agentMode);

  const [focused, setFocusedState] = useState(() => readSessionContinuity()?.desktopShell?.focused ?? false);
  const shellUserInteractedRef = useRef(false);
  const setFocused = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setTimeout(() => {
      startTransition(() => {
        setFocusedState(prev => {
          const resolved = typeof next === "function" ? next(prev) : next;
          if (resolved === prev) return prev;
          shellUserInteractedRef.current = true;
          return resolved;
        });
      });
    }, 0);
  }, []);
  const setMainWindowHiddenTracked = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setMainWindowHidden((prev) => {
      const resolved = typeof next === "function" ? next(prev) : next;
      if (resolved === prev) return prev;
      shellUserInteractedRef.current = true;
      return resolved;
    });
  }, []);
  useEffect(() => {
    void hydrateSessionContinuity();
    return subscribeSessionContinuityHydrated((snapshot) => {
      if (shellUserInteractedRef.current || !snapshot.desktopShell) return;
      if (typeof snapshot.desktopShell.mainHidden === "boolean") {
        setMainWindowHidden(snapshot.desktopShell.mainHidden);
      }
      if (typeof snapshot.desktopShell.focused === "boolean") {
        setFocusedState(snapshot.desktopShell.focused);
      }
    });
  }, []);
  useEffect(() => {
    if (!shellUserInteractedRef.current) return;
    patchSessionContinuity("desktopShell", { mainHidden: mainWindowHidden, focused });
  }, [mainWindowHidden, focused]);

  const [homeInitialized, setHomeInitialized] = useState(page === "home");
  const [resumeInitialized, setResumeInitialized] = useState(page === "resume");
  const [atlasInitialized, setAtlasInitializedState] = useState(page === "atlas");
  const setAtlasInitialized = useCallback((value: boolean) => { startTransition(() => setAtlasInitializedState(value)); }, []);
  const [opportunitiesInitialized, setOpportunitiesInitialized] = useState(page === "opportunities");
  const [resourcesInitialized, setResourcesInitialized] = useState(page === "resources");
  const [growthInitialized, setGrowthInitialized] = useState(page === "growth" || (page === "agent" && agentMode === "growth"));
  const [autopilotInitialized, setAutopilotInitialized] = useState(page === "autopilot");
  const [agentAdvisorInitialized, setAgentAdvisorInitialized] = useState(page === "agent" && agentMode === "advisor");
  const [studioInitialized, setStudioInitialized] = useState(page === "agent" && agentMode === "studio");
  const [perfHudEverOpened, setPerfHudEverOpened] = useState(() => isPerfMonitorOpen());

  useEffect(() => {
    setPerfWorkspace(page);
    // Fetch the editor in parallel with document recovery on a direct résumé entry.
    if (page === "resume") preloadWorkspacePage(page);
    if (page === "atlas") setAtlasInitialized(true);
  }, [page, agentMode, setAtlasInitialized]);
  useEffect(() => {
    if (deferredPage === "home") setHomeInitialized(true);
    if (deferredPage === "resume") setResumeInitialized(true);
    if (deferredPage === "atlas") setAtlasInitializedState(true);
    if (deferredPage === "opportunities") setOpportunitiesInitialized(true);
    if (deferredPage === "resources") setResourcesInitialized(true);
    if (deferredPage === "growth" || (deferredPage === "agent" && deferredAgentMode === "growth")) setGrowthInitialized(true);
    if (deferredPage === "autopilot") setAutopilotInitialized(true);
    if (deferredPage === "agent" && deferredAgentMode === "advisor") setAgentAdvisorInitialized(true);
    if (deferredPage === "agent" && deferredAgentMode === "studio") setStudioInitialized(true);
  }, [deferredPage, deferredAgentMode]);

  const hasReadyDocument = Boolean(ready && doc);
  useEffect(() => {
    if (!hasReadyDocument) return;
    return scheduleIdleWorkspaceWarmup(15_000);
  }, [hasReadyDocument]);
  useEffect(() => {
    if (perfHudEverOpened) return;
    return subscribePerfMonitor(() => { if (isPerfMonitorOpen()) setPerfHudEverOpened(true); });
  }, [perfHudEverOpened]);

  const [isAiConfigOpen, setIsAiConfigOpen] = useState(false);
  const [isNetworkSettingsOpen, setIsNetworkSettingsOpen] = useState(false);
  const [isJdMatchOpen, setIsJdMatchOpen] = useState(false);
  const [isAgentDrawerOpen, setIsAgentDrawerOpen] = useState(false);
  const [jdSelection, setJdSelection] = useState<JdSelectionState | null>(null);
  const [agentCompanionReference, setAgentCompanionReference] = useState<ResumeTextReference | null>(null);
  const [agentCompanionPrompt, setAgentCompanionPrompt] = useState<string | null>(null);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isTranslationOpen, setIsTranslationOpen] = useState(false);
  const [inventoryInvite, setInventoryInvite] = useState<string>();
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const [inventoryReview, setInventoryReview] = useState<InventoryView | null>(null);
  const [importedIntake, setImportedIntake] = useState<{ token: number; documentId: string; fileName?: string } | null>(null);
  const importIntakeTokenRef = useRef(0);
  const [jobRecommendation, setJobRecommendation] = useState<{ documentId: string; factBase: FactBase; requestId: number } | null>(null);
  const recommendationRequestRef = useRef(0);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isAtsDiagnosticsOpen, setIsAtsDiagnosticsOpen] = useState(false);
  const [isSkillAtlasOpen, setIsSkillAtlasOpen] = useState(false);
  const [issueNavigation, setIssueNavigation] = useState<IssueNavigationRequest | null>(null);
  const issueRequestIdRef = useRef(0);
  const [translationReveal, setTranslationReveal] = useState<{ requestId: number; anchors: string[]; count: number } | null>(null);
  const [editorTranslationSync, setEditorTranslationSync] = useState<{ requestId: number; mode: "bilingual" | "en"; anchors: string[] } | null>(null);
  const [editorFocusAnchor, setEditorFocusAnchor] = useState<{ anchor: string; requestId: number } | null>(null);
  const previewFollowChannel = useMemo(() => createPreviewFollowChannel(), []);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const docRef = useRef(doc);
  docRef.current = liveDocStore.getDoc() ?? doc;

  const activeResume = useMemo(
    () => doc?.resumeViews.find(view => view.id === doc.activeResumeId) ?? doc?.resumeViews[0] ?? null,
    [doc?.resumeViews, doc?.activeResumeId],
  );
  useLayoutEffect(() => { setTranslationReveal(null); setEditorTranslationSync(null); }, [doc?.documentId, activeResume?.id]);
  useEffect(() => {
    if (!isAtsDiagnosticsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); setIsAtsDiagnosticsOpen(false); } };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isAtsDiagnosticsOpen]);

  const docController = useResumeDocumentController({
    doc, docRef, activeResume, statusExternalConflict: Boolean(status.externalConflict),
    update, replace, restoreField, protectEdit, docUndo, confirm, t,
    setPage, setWorkspaceTab, previewFollowChannel, issueRequestIdRef,
    setIssueNavigation, setEditorFocusAnchor, setTranslationReveal, setEditorTranslationSync,
    setIsMenuOpen, setInventoryReview, setInventoryOpen, setInventoryInvite,
    onImportedRecommendation: (documentId, factBase) => {
      setJobRecommendation({ documentId, factBase, requestId: ++recommendationRequestRef.current });
      setImportedIntake({ token: ++importIntakeTokenRef.current, documentId, fileName: factBase.importSource?.fileName });
    },
  });
  const {
    isRestoring, actionError, setActionError, restoreOperationRef,
    edit, undoCurrent, redoCurrent, updateFactBase, updateResume,
    setTemplate, adoptEnglishTranslation, handleApplyResumeProposal,
    handleImportResumeSuccess, handleExportJsonResume, handleExportInteractivePortfolio,
    handleFileSelected, resetDemo, restoreVersion, restoreVersionField,
  } = docController;

  const career = useAppCareerOrchestration({
    doc, docRef, ready, persistenceStatusKind: status.kind, statusExternalConflict: Boolean(status.externalConflict),
    page, setPage, workspaceTab, setWorkspaceTab, locale, t, confirm, commitPendingUpdate, setActionError,
    saveReviewedVersion, readOfficialForReview, listHistoryVersions: () => history.list(), taskHistory: history,
    inventoryOpen, setInventoryOpen, inventoryReview, setInventoryReview, setInventoryInvite,
    setJobRecommendation, recommendationRequestRef,
  });

  const nav = useAppNavigationAndShortcuts({
    selectJobBase: docController.selectJobResumeBase,
    docRef, t, setPage, workspaceTab, setWorkspaceTab, setAgentMode, commitPendingUpdate, setActionError,
    shortcuts, isCommandPaletteOpen, focused, setFocused,
    canUndo: isCommandPaletteOpen ? docUndo.peekCanUndo() : false,
    canRedo: isCommandPaletteOpen ? docUndo.peekCanRedo() : false,
    flush, undoCurrent, redoCurrent, openInventory: career.openInventory,
    openResumeDiscovery: career.openResumeDiscovery, openBackgroundWatch: career.openBackgroundWatch,
    setTemplate, handleExportInteractivePortfolio, handleExportJsonResume,
    setAgentDrawerJob: career.setAgentDrawerJob, setIsJdMatchOpen, setJdSelection, setIsAgentDrawerOpen,
    setIsHistoryOpen, setIsAiConfigOpen, setIsNetworkSettingsOpen, setIsSkillAtlasOpen,
    setIsTranslationOpen, setIsAtsDiagnosticsOpen, setIsImportModalOpen, setIsMenuOpen,
    previewFollowChannel, issueRequestIdRef, setIssueNavigation, setEditorFocusAnchor,
    translationReveal, setTranslationReveal, setEditorTranslationSync, fileInputRef,
  });

  useEffect(() => {
    const mac = isMacPlatform();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && (event.target.closest(".confirmation-dialog") || event.target.closest('[data-recording="true"]'))) return;
      const modalOpen = isJdMatchOpen || isAgentDrawerOpen || isImportModalOpen || isAiConfigOpen || isNetworkSettingsOpen || isHistoryOpen || isAtsDiagnosticsOpen || isSkillAtlasOpen || inventoryOpen || isTranslationOpen;
      if (matchesShortcut(event, shortcuts.commandPalette, mac)) { event.preventDefault(); setIsCommandPaletteOpen(open => !open); return; }
      if (isCommandPaletteOpen) return;
      if (matchesShortcut(event, shortcuts.openSettings, mac)) { event.preventDefault(); openSystemSettings("shortcuts"); return; }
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
      if (matchesShortcut(event, shortcuts.findJobs, mac)) { event.preventDefault(); career.openResumeDiscovery(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcuts, flush, page, isCommandPaletteOpen, isJdMatchOpen, isAgentDrawerOpen, isImportModalOpen, isAiConfigOpen, isNetworkSettingsOpen, isHistoryOpen, isAtsDiagnosticsOpen, isSkillAtlasOpen, inventoryOpen, isTranslationOpen, undoCurrent, redoCurrent, setPage, setWorkspaceTab]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectResumeView = useCallback((nextId: string) => { const current = docRef.current; if (current) edit({ ...current, activeResumeId: nextId }); }, [edit]);
  const handleImportedIntakeConsumed = useCallback(() => setImportedIntake(null), []);
  const handleStartImportedIntake = useCallback(() => {
    const cur = docRef.current;
    const view = cur?.resumeViews.find(item => item.id === cur.activeResumeId) ?? cur?.resumeViews[0];
    if (!cur || !view) return;
    setImportedIntake({ token: ++importIntakeTokenRef.current, documentId: cur.documentId ?? view.id, fileName: resolveResumeFactBase(cur.factBase, view).importSource?.fileName });
  }, []);
  const handleApplyRefactorDocument = useCallback((nextDoc: NonNullable<typeof doc>, label: string, source: NonNullable<typeof doc>) => {
    // The background preview may lag the editor during a pending keystroke.
    if (status.externalConflict || liveDocStore.getDoc() !== source) return false;
    edit(nextDoc); void protectEdit(label);
    return true;
  }, [status.externalConflict, edit, protectEdit, liveDocStore]);

  const { openAgentWorkspace, navigatePage } = nav;
  const { setBackgroundWatch } = career;
  const jobWatchControls = useMemo(
    () => (
      <Suspense fallback={null}>
        <DeferredBackgroundJobWatch
          target={career.backgroundWatch}
          onAnalyzeJob={openAgentWorkspace}
          onCloseTarget={() => setBackgroundWatch(undefined)}
          onOpenMap={() => { setBackgroundWatch(undefined); navigatePage("atlas"); }}
        />
      </Suspense>
    ),
    [career.backgroundWatch, openAgentWorkspace, setBackgroundWatch, navigatePage],
  );

  const firstRunEligible = page === "resume" && workspaceTab === "content" && !isAiConfigOpen && !isNetworkSettingsOpen && !isJdMatchOpen && !isAgentDrawerOpen && !isImportModalOpen && !isHistoryOpen && !isRestoring;
  const accountControls = useMemo(
    () => <AccountControlsSlot avatarInitial={career.avatarInitial} eligible={firstRunEligible} onPrepare={nav.handlePrepareFirstRun} />,
    [career.avatarInitial, firstRunEligible, nav.handlePrepareFirstRun],
  );

  if (ready && loadError && !doc) {
    return (
      <AppRecoveryScreen
        t={t}
        loadError={loadError}
        actionError={actionError}
        rawOfficialRecovery={status.rawOfficialRecovery}
        rawDraftRecovery={status.rawDraftRecovery}
        rawPreviousDraftRecovery={status.rawPreviousDraftRecovery}
        fileInputRef={fileInputRef}
        onFileSelected={handleFileSelected}
        onResetDemo={resetDemo}
      />
    );
  }

  if (!ready || !doc || !activeResume || !career.projected || !career.effectiveFactBase || !career.bgDoc || !career.bgActiveResume || !career.bgEffectiveFactBase || !career.evidenceWorkspace) {
    return <StudioBootShell hint={t("正在打开你的简历工作室…", "Opening your resume studio…")} />;
  }

  const canonicalWorkspaceKey = doc.documentId ?? "default";
  const copilotActive = deferredPage === "resume" && !inventoryOpen && !(inventoryInvite && inventoryInvite === doc.documentId) && workspaceTab === "content" && !isHistoryOpen && !isJdMatchOpen && !isImportModalOpen && !isAiConfigOpen && !isNetworkSettingsOpen && !isAgentDrawerOpen;
  const hasOpenOverlay = Boolean(inventoryOpen || isAiConfigOpen || career.resumeDiscovery || isJdMatchOpen || isImportModalOpen || isTranslationOpen || isHistoryOpen || isAgentDrawerOpen || navigationRecovery.error || agentCompanionReference || agentCompanionPrompt || importedIntake || nav.jobSearch || isCommandPaletteOpen || isAtsDiagnosticsOpen || isSkillAtlasOpen);

  const shouldMountHome = homeInitialized || deferredPage === "home";
  const shouldMountResume = resumeInitialized || deferredPage === "resume";
  const shouldMountOpportunities = opportunitiesInitialized || deferredPage === "opportunities";
  const shouldMountAtlas = atlasInitialized || deferredPage === "atlas";
  const shouldMountResources = resourcesInitialized || deferredPage === "resources";
  const shouldMountGrowth = growthInitialized || deferredPage === "growth" || (deferredPage === "agent" && deferredAgentMode === "growth");
  const shouldMountAutopilot = autopilotInitialized || deferredPage === "autopilot";
  const shouldMountAgentAdvisor = agentAdvisorInitialized || (deferredPage === "agent" && deferredAgentMode === "advisor");
  const shouldMountStudio = studioInitialized || (deferredPage === "agent" && deferredAgentMode === "studio");
  const mountFlags = {
    shouldMountHome, shouldMountResume, shouldMountOpportunities, shouldMountAtlas, shouldMountResources,
    shouldMountGrowth, shouldMountAutopilot, shouldMountAgentAdvisor, shouldMountStudio,
    isCurrentWorkspacePendingMount: (page === "home" && !shouldMountHome) || (page === "resume" && !shouldMountResume) || (page === "opportunities" && !shouldMountOpportunities) || (page === "atlas" && !shouldMountAtlas) || (page === "resources" && !shouldMountResources) || (page === "growth" && !shouldMountGrowth) || (page === "autopilot" && !shouldMountAutopilot),
  };

  return (
    <LocalAgentRuntimeProvider deferInitialProbe>
      <BetterMeAgentProvider workspaceKey={canonicalWorkspaceKey} deferInitialRouting>
        <PetAgentSignalProvider config={career.llmConfig} workspaceKey={canonicalWorkspaceKey}>
        <AgentSidebarProvider
          desktopPage={page}
          hideLauncher={page === "agent" && !mainWindowHidden}
          mainWindowHidden={mainWindowHidden}
          llmConfig={career.llmConfig}
          onOpenAiConfig={nav.handleOpenAiConfig}
          viewportOverlay={perfHudEverOpened && <Suspense fallback={null}><PerfMonitorOverlay /></Suspense>}
        ><DesktopShell phoneResumeStack={career.phoneResumeStack} desktopTelemetry={career.desktopTelemetry} factBase={career.bgEffectiveFactBase} jobWatchControls={jobWatchControls} page={page} mainHidden={mainWindowHidden} setMainHidden={setMainWindowHiddenTracked} resumeTab={workspaceTab} focused={focused} onContent={nav.handleShellContent} accountControls={accountControls} onNavigate={nav.handleShellNavigate} onDesign={nav.handleShellDesign} onHistory={nav.handleOpenHistory} onAiConfig={nav.handleOpenAiConfig} onNetwork={nav.handleOpenNetwork}><div className="studio-app compact-chrome">
              <AgentSourceBridge sources={career.agentSources} />
              <DeferredCareerTaskSurface
                sourceOpportunityId={career.bgActiveResume.targetJdId}
                onSelectJobBase={docController.selectJobResumeBase}
                onSwitchJobLanguage={docController.switchJobLanguage}
                sourceProjection={career.projected ?? undefined}
                projectDelivery={career.projectDelivery}
                onEditJobResume={docController.editJobById}
                onEditionAction={career.handleEditionAction}
                onOpenAiConfig={nav.handleOpenAiConfig}
                workspaceKey={canonicalWorkspaceKey}
                sourceResumeId={career.bgActiveResume.id}
                sourceResumeName={career.bgActiveResume.name}
                sourceFingerprint={career.careerSourceFingerprint}
                resumeFields={career.resumeEditContext}
                llmConfig={career.llmConfig}
                onSave={career.careerBridge.handleSaveCareerTask}
                onCommitFact={career.careerBridge.handleCommitCareerFact}
                onReconcile={career.careerBridge.reconcileCareerWorkspace}
                onCaptureSourceVersion={career.careerBridge.captureCareerSource}
                onReadSourceVersion={career.careerBridge.readCareerSourceVersion}
                onShareSource={career.careerBridge.shareCareerSource}
                onProtectSourceVersion={career.careerBridge.protectCareerSourceVersion}
              />
              <input type="file" ref={fileInputRef} onChange={handleFileSelected} accept=".json" className="hidden" />
              <AppWorkspaceStage
                workspaceRef={workspaceRef}
                Slot={KeepAliveSlot}
                t={t}
                page={page}
                deferredPage={deferredPage}
                workspaceTab={workspaceTab}
                agentMode={agentMode}
                deferredAgentMode={deferredAgentMode}
                mountFlags={mountFlags}
                doc={doc}
                liveDocStore={liveDocStore}
                docRef={docRef}
                activeResume={activeResume}
                bgDoc={career.bgDoc}
                previewFacts={career.bgEffectiveFactBase}
                previewResume={career.bgActiveResume}
                projected={career.projected}
                persistence={persistence}
                focused={focused}
                setFocused={setFocused}
                isMenuOpen={isMenuOpen}
                setIsMenuOpen={setIsMenuOpen}
                setAgentCompanionReference={setAgentCompanionReference}
                setAgentCompanionPrompt={setAgentCompanionPrompt}
                inventoryInvite={inventoryInvite}
                setInventoryInvite={setInventoryInvite}
                inventoryOpen={inventoryOpen}
                onStartImportedIntake={handleStartImportedIntake}
                onDismissInventoryInviteToEditor={() => { setInventoryInvite(undefined); setWorkspaceTab("content"); showResumeEditor(); }}
                jobRecommendation={jobRecommendation}
                setJobRecommendation={setJobRecommendation}
                issueNavigation={issueNavigation}
                editorTranslationSync={editorTranslationSync}
                editorFocusAnchor={editorFocusAnchor}
                translationReveal={translationReveal}
                previewFollowChannel={previewFollowChannel}
                copilotActive={copilotActive}
                onOpenAtlas={() => setPage("atlas")}
                docController={docController}
                career={career}
                nav={nav}
                saveShortcutLabel={formatShortcut(shortcuts.save)}
                cmdShortcutLabel={formatShortcut(shortcuts.commandPalette)}
              />
            </div>
          </DesktopShell>
          <div className="no-print">
            <NetworkSettingsModal llmConfig={career.llmConfig} isOpen={isNetworkSettingsOpen} onClose={nav.handleCloseNetworkSettings} />
            <DeferredWorkspaceOverlays
              hasOpenOverlay={hasOpenOverlay}
              overlayProps={{
                t, page, setPage: nav.navigatePage, setWorkspaceTab: nav.switchWorkspaceTab,
                doc: career.bgDoc, docRef, activeResume: career.bgActiveResume, visibleFacts: career.bgEffectiveFactBase,
                projected: career.projected, personalStatements: career.bgDoc.factBase.personalStatements,
                llmConfig: career.llmConfig, onSaveLlmConfig: career.handleSaveLlmConfig,
                evidenceWorkspace: career.evidenceWorkspace, openGrowthRequirement: nav.openGrowthRequirement,
                isNetworkSettingsOpen: false, setIsNetworkSettingsOpen,
                inventoryOpen, setInventoryOpen, inventoryMaterial: career.inventoryMaterial, inventoryFields: career.inventoryFields,
                assertInventorySource: career.assertInventorySource, inventoryWriting: career.inventoryWriting, setInventoryReview,
                isAiConfigOpen, setIsAiConfigOpen, resumeDiscovery: career.resumeDiscovery, setResumeDiscovery: career.setResumeDiscovery,
                openBackgroundWatch: career.openBackgroundWatch, jobRecommendationDocumentId: jobRecommendation?.documentId,
                refreshJobRecommendations: career.refreshJobRecommendations, isJdMatchOpen, setIsJdMatchOpen,
                jdSelection, setJdSelection, setOpportunitySeed: nav.setOpportunitySeed, editResumeForMatching: nav.editResumeForMatching,
                isImportModalOpen, setIsImportModalOpen, onImportResumeSuccess: handleImportResumeSuccess,
                isTranslationOpen, setIsTranslationOpen, restoreOperationRef, adoptEnglishTranslation,
                isHistoryOpen, setIsHistoryOpen, history, persistenceStatus: status, checkpoint, restoreVersion, restoreVersionField,
                isAgentDrawerOpen, setIsAgentDrawerOpen, agentDrawerJob: career.agentDrawerJob, setAgentDrawerJob: career.setAgentDrawerJob,
                onSelectResumeView: handleSelectResumeView, handleApplyCustomResume: career.handleApplyCustomResume,
                navigationRecovery, openJobSearch: nav.openJobSearch,
                agentCompanionReference, setAgentCompanionReference, agentCompanionPrompt, setAgentCompanionPrompt,
                importedIntake, onImportedIntakeConsumed: handleImportedIntakeConsumed,
                jobSearch: nav.jobSearch, setJobSearch: nav.setJobSearch, setBackgroundWatch: career.setBackgroundWatch,
                isCommandPaletteOpen, setIsCommandPaletteOpen, commandItems: nav.commandItems,
                isAtsDiagnosticsOpen, setIsAtsDiagnosticsOpen, isSkillAtlasOpen, setIsSkillAtlasOpen,
                updateResume, updateFactBase, handleApplyResumeProposal,
                onApplyRefactorDocument: handleApplyRefactorDocument, handleExportInteractivePortfolio,
                onJumpToAnchor: nav.handleJumpToAnchor, onNavigateGrowth: nav.handleNavigateGrowth,
              }}
            />
          </div>
        </AgentSidebarProvider>
        <MemoryNetworkHost workspaceKey={canonicalWorkspaceKey} workspaceRef={workspaceRef} />
        </PetAgentSignalProvider>
      </BetterMeAgentProvider>
    </LocalAgentRuntimeProvider>
  );
}
