import { lazy, memo, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type MutableRefObject, type RefObject, type SyntheticEvent } from "react";
import { resolveResumeFactBase, type ClaimIssue, type FactBase, type LlmConfig, type Locale, type ProjectedResume, type ResumeView, type TextStyleRange } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";
import type { InventorySession } from "@better-me/agent-contracts";
import { ArrowRight, MessageSquare, Sparkles, X } from "lucide-react";
import { FactEditor } from "../components/FactEditor";
import { ResumePreview } from "../components/ResumePreview";
import { ResizableWorkspace } from "../components/ResizableWorkspace";
import { ResumeStudioHeader } from "../components/resume/ResumeStudioHeader";
import { useAgentSidebar } from "../components/AgentSidebar";
import "../components/resume-writing-copilot.css";
import type { InventoryWritingControl } from "../components/ResumeWritingCopilot";
import { OPEN_PROJECT_EVENT } from "../lib/agent-navigation";
import { privateStorage } from "../lib/identity";
import { ResumeReplacementEditor, type EditionReadbackNotice } from "../components/ResumeReplacementEditor";
import type { DrawerJobContext } from "../components/JdMatchDrawer";
import type { ResumeTextReference } from "../services/agent-client";
import type { EditorialFinding } from "../lib/resume-editorial-review";
import type { WritingSource } from "../lib/resume-copilot";
import type { PreviewFollowChannel, PreviewFollowTarget } from "../lib/preview-follow";
import type { IssueNavigationRequest } from "../lib/issue-navigation";
import type { ResumeProposalWrite } from "../lib/resume-agent-context";
import type { WorkspacePage, WorkspaceTab } from "../lib/workspace-navigation";
import type { LiveDocumentStore, useDocumentPersistence } from "../lib/useDocumentPersistence";
import type { CareerTaskResumeCommand } from "@better-me/core";
import { careerJobSnapshotVersion } from "@better-me/agent-contracts";
import { KeepAliveSlot } from "./KeepAliveSlot";
import { loadResumeDesignPanel, msSinceLastUserActivity } from "./workspace-preload";

const MemoResumeReplacementEditor = memo(ResumeReplacementEditor);
const ResumeDesignPanel = lazy(loadResumeDesignPanel);
const ResumeThemeStyles = lazy(() => import("../components/resume/ResumeThemeStyles"));
const MemoFactEditor = memo(FactEditor);
const MemoResumePreview = memo(ResumePreview);
const MemoResumeStudioHeader = memo(ResumeStudioHeader, (prev, next) => {
  if (
    prev.doc.documentId !== next.doc.documentId ||
    prev.doc.activeResumeId !== next.doc.activeResumeId ||
    prev.doc.resumeViews !== next.doc.resumeViews
  ) {
    return false;
  }
  const keys = Object.keys(next) as Array<keyof ComponentProps<typeof ResumeStudioHeader>>;
  for (const key of keys) {
    if (key === "doc") continue;
    if (!Object.is(prev[key], next[key])) return false;
  }
  return true;
});
const MemoResumeDesignPanel = memo(function MemoResumeDesignPanel(
  props: ComponentProps<typeof ResumeDesignPanel>,
) {
  return <ResumeDesignPanel {...props} />;
});
const ImportSourceReview = lazy(() =>
  import("../components/ImportSourceReview").then(module => ({ default: module.ImportSourceReview })),
);
const ResumeJobRecommendations = lazy(() => import("../components/ResumeJobRecommendations"));
const LazyResumeWritingCopilot = lazy(() =>
  import("../components/ResumeWritingCopilot").then(module => ({ default: module.ResumeWritingCopilot })),
);

function hasSavedOpenWritingNotes(sessionKey: string): boolean {
  try {
    const raw = privateStorage.getItem(`betterme.writing.v1:${sessionKey}`);
    if (!raw) return false;
    return raw.includes('"state":"open"');
  } catch {
    return false;
  }
}

const noopSubscribe = () => () => {};

function useLiveEditorDocument(
  liveDocStore: LiveDocumentStore | undefined,
  fallbackDoc: BetterMeDocument,
  fallbackActiveResume: ResumeView,
  fallbackVisibleFacts: FactBase,
): { liveDoc: BetterMeDocument; liveActiveResume: ResumeView; liveVisibleFacts: FactBase } {
  const subscribedDoc = useSyncExternalStore(
    liveDocStore ? liveDocStore.subscribe : noopSubscribe,
    liveDocStore ? liveDocStore.getDoc : () => fallbackDoc,
    () => fallbackDoc,
  );
  const liveDoc = subscribedDoc ?? fallbackDoc;
  return useMemo(() => {
    if (liveDoc === fallbackDoc) {
      return {
        liveDoc: fallbackDoc,
        liveActiveResume: fallbackActiveResume,
        liveVisibleFacts: fallbackVisibleFacts,
      };
    }
    const liveActiveResume =
      liveDoc.resumeViews.find(view => view.id === liveDoc.activeResumeId) ??
      liveDoc.resumeViews[0] ??
      fallbackActiveResume;
    const liveVisibleFacts = liveActiveResume.isolatedFactBase
      ? resolveResumeFactBase(liveDoc.factBase, liveActiveResume)
      : liveDoc.factBase;
    return { liveDoc, liveActiveResume, liveVisibleFacts };
  }, [liveDoc, fallbackDoc, fallbackActiveResume, fallbackVisibleFacts]);
}

const LiveFactEditorSlot = memo(function LiveFactEditorSlot({
  liveDocStore,
  fallbackDoc,
  fallbackActiveResume,
  fallbackVisibleFacts,
  editorTranslationSync,
  writingFocus,
  editorFocusAnchor,
  updateFactBase,
  setAgentCompanionReference,
  updateStyles,
  handlePreviewTargetChange,
  issueNavigation,
  onDismissIssue,
  onEditorViewModeChange,
}: {
  liveDocStore: LiveDocumentStore | undefined;
  fallbackDoc: BetterMeDocument;
  fallbackActiveResume: ResumeView;
  fallbackVisibleFacts: FactBase;
  editorTranslationSync: ResumeStudioPaneProps["editorTranslationSync"];
  writingFocus: ResumeStudioPaneProps["writingFocus"];
  editorFocusAnchor: ResumeStudioPaneProps["editorFocusAnchor"];
  updateFactBase: ResumeStudioPaneProps["updateFactBase"];
  setAgentCompanionReference: ResumeStudioPaneProps["setAgentCompanionReference"];
  updateStyles: ResumeStudioPaneProps["updateStyles"];
  handlePreviewTargetChange: ResumeStudioPaneProps["handlePreviewTargetChange"];
  issueNavigation: ResumeStudioPaneProps["issueNavigation"];
  onDismissIssue: ResumeStudioPaneProps["onDismissIssue"];
  onEditorViewModeChange: (mode: "zh" | "en" | "bilingual") => void;
}) {
  const { liveActiveResume, liveVisibleFacts } = useLiveEditorDocument(
    liveDocStore,
    fallbackDoc,
    fallbackActiveResume,
    fallbackVisibleFacts,
  );
  return (
    <MemoFactEditor
      translationSync={editorTranslationSync}
      writingFocus={writingFocus}
      focusAnchor={editorFocusAnchor}
      factBase={liveVisibleFacts}
      onChange={updateFactBase}
      onAskAgentReference={setAgentCompanionReference}
      textStyles={liveActiveResume.textStyles}
      onTextStylesChange={updateStyles}
      onPreviewTargetChange={handlePreviewTargetChange}
      issueNavigation={issueNavigation}
      onDismissIssue={onDismissIssue}
      resumeLocale={liveActiveResume.locale}
      onViewModeChange={onEditorViewModeChange}
    />
  );
});

const LiveDesignPanelSlot = memo(function LiveDesignPanelSlot({
  liveDocStore,
  fallbackDoc,
  fallbackActiveResume,
  fallbackVisibleFacts,
  updateResume,
}: {
  liveDocStore: LiveDocumentStore | undefined;
  fallbackDoc: BetterMeDocument;
  fallbackActiveResume: ResumeView;
  fallbackVisibleFacts: FactBase;
  updateResume: ResumeStudioPaneProps["updateResume"];
}) {
  const { liveActiveResume, liveVisibleFacts } = useLiveEditorDocument(
    liveDocStore,
    fallbackDoc,
    fallbackActiveResume,
    fallbackVisibleFacts,
  );
  return <MemoResumeDesignPanel view={liveActiveResume} factBase={liveVisibleFacts} onChange={updateResume} />;
});

const LiveImportAndRecsNotices = memo(function LiveImportAndRecsNotices({
  liveDocStore,
  fallbackDoc,
  fallbackActiveResume,
  fallbackVisibleFacts,
  t,
  updateFactBase,
  jobRecommendation,
  setJobRecommendation,
  refreshJobRecommendations,
  onOpenAtlas,
  openResumeDiscovery,
  openAgentWorkspace,
  onSelectForResume,
  onEditResumeFromRecs,
}: {
  liveDocStore: LiveDocumentStore | undefined;
  fallbackDoc: BetterMeDocument;
  fallbackActiveResume: ResumeView;
  fallbackVisibleFacts: FactBase;
  t: ResumeStudioPaneProps["t"];
  updateFactBase: ResumeStudioPaneProps["updateFactBase"];
  jobRecommendation: ResumeStudioPaneProps["jobRecommendation"];
  setJobRecommendation: ResumeStudioPaneProps["setJobRecommendation"];
  refreshJobRecommendations: ResumeStudioPaneProps["refreshJobRecommendations"];
  onOpenAtlas: () => void;
  openResumeDiscovery: ResumeStudioPaneProps["openResumeDiscovery"];
  openAgentWorkspace: ResumeStudioPaneProps["openAgentWorkspace"];
  onSelectForResume: ResumeStudioPaneProps["onSelectForResume"];
  onEditResumeFromRecs: ResumeStudioPaneProps["onEditResumeFromRecs"];
}) {
  const { liveDoc, liveVisibleFacts } = useLiveEditorDocument(
    liveDocStore,
    fallbackDoc,
    fallbackActiveResume,
    fallbackVisibleFacts,
  );
  const showRecs = Boolean(jobRecommendation && jobRecommendation.documentId === liveDoc.documentId);
  if (!liveVisibleFacts.importSource && !showRecs) return null;
  return (
    <>
      {liveVisibleFacts.importSource && (
        <Suspense fallback={null}>
          <ImportSourceReview
            source={liveVisibleFacts.importSource}
            factBase={liveVisibleFacts}
            onUpdateFactBase={updateFactBase}
          />
        </Suspense>
      )}
      {showRecs && jobRecommendation && (
        <Suspense fallback={<div className="persistence-notice" role="status">{t("正在打开岗位推荐…", "Opening job recommendations…")}</div>}>
          <ResumeJobRecommendations
            evidenceLinks={liveDoc.requirementEvidence}
            key={jobRecommendation.documentId}
            factBase={jobRecommendation.factBase}
            currentFactBase={liveVisibleFacts}
            requestId={jobRecommendation.requestId}
            onRefresh={refreshJobRecommendations}
            onClose={() => setJobRecommendation(null)}
            onOpenAtlas={onOpenAtlas}
            onDiscoverOfficialJobs={openResumeDiscovery}
            onAnalyze={openAgentWorkspace}
            onSelectForResume={onSelectForResume}
            onEditResume={onEditResumeFromRecs}
          />
        </Suspense>
      )}
    </>
  );
});

export interface ResumeStudioPaneProps {
  visible?: boolean;
  active: boolean;
  workspaceTab: WorkspaceTab;
  t: (zh: string, en: string) => string;
  doc: BetterMeDocument;
  liveDocStore?: LiveDocumentStore;
  docRef: MutableRefObject<BetterMeDocument | null>;
  activeResume: ResumeView;
  visibleFacts: FactBase;
  previewFacts: FactBase;
  previewResume: ResumeView;
  projected: ProjectedResume;
  issues: ClaimIssue[];
  issueNavigation: IssueNavigationRequest | null;
  matchReadinessReason: ComponentProps<typeof ResumeStudioHeader>["matchReadinessReason"];
  autoSaveSettings: ReturnType<typeof useDocumentPersistence>["autoSaveSettings"];
  setAutoSaveSettings: ReturnType<typeof useDocumentPersistence>["setAutoSaveSettings"];
  autoSavePreferenceError: string;
  status: ReturnType<typeof useDocumentPersistence>["status"];
  hasIncompleteDraft: boolean;
  isRestoring: boolean;
  actionError: string;
  loadError: string | null;
  focused: boolean;
  setFocused: (next: boolean | ((prev: boolean) => boolean)) => void;
  llmConfig: LlmConfig;
  isMenuOpen: boolean;
  setIsMenuOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  resumeSelectionReference: ResumeTextReference | null;
  setResumeSelectionReference: (ref: ResumeTextReference | null) => void;
  setAgentCompanionReference: (ref: ResumeTextReference | null) => void;
  captureResumeTextSelection: (event: SyntheticEvent) => void;
  inventoryInvite: string | undefined;
  setInventoryInvite: (invite: string | undefined) => void;
  onStartImportedIntake: () => void;
  jobRecommendation: { documentId: string; factBase: FactBase; requestId: number } | null;
  setJobRecommendation: (next: { documentId: string; factBase: FactBase; requestId: number } | null) => void;
  editorJob: DrawerJobContext | undefined;
  careerSourceFingerprint: string | undefined;
  editionReadback:
    | (EditionReadbackNotice & {
        receipt: { sourceResumeId: string };
        workspaceKey: string;
        identitySignal: AbortSignal;
      })
    | undefined;
  checkReplacementReadback: () => Promise<void>;
  saveReplacementEdition: (command: CareerTaskResumeCommand, assertSelection: () => void) => Promise<void>;
  editorTranslationSync: { requestId: number; mode: "bilingual" | "en"; anchors: string[] } | null;
  writingFocus: { key: string; experienceId?: string; locale: "zh" | "en"; requestId: number } | null;
  editorFocusAnchor: { anchor: string; requestId: number } | null;
  copilotSources: WritingSource[];
  inventoryOpen?: boolean;
  currentInventorySession: InventorySession | undefined;
  inventoryWriting: RefObject<InventoryWritingControl | null>;
  editorialFindings: EditorialFinding[] | undefined;
  agentDrawerJob: DrawerJobContext | null;
  copilotActive: boolean;
  targetJdText: string | undefined;
  translationReveal: { requestId: number; anchors: string[]; count: number } | null;
  dismissTranslationReveal: () => void;
  previewFollowChannel: PreviewFollowChannel;
  handlePreviewTargetChange: (target: PreviewFollowTarget) => void;
  onDismissIssue: () => void;
  edit: (next: BetterMeDocument) => void;
  updateFactBase: (factBase: FactBase) => void;
  updateResume: (view: ResumeView) => void;
  updateStyles: (key: string, ranges: TextStyleRange[]) => void;
  setResumeLocale: (locale: Locale) => void;
  setTemplate: (templateId: string) => void;
  flush: () => Promise<unknown>;
  navigateToIssue: (issue: ClaimIssue) => void;
  openResumeDiscovery: (direction?: string) => void;
  openJobSearch: (initialMessage?: string) => void;
  openBackgroundWatch: () => void;
  openSkillAtlas: () => void;
  openInventory: () => void;
  openTranslation: () => void;
  openAtsDiagnostics: () => void;
  openHistory: () => void;
  openImportModal: () => void;
  refreshJobRecommendations: () => void;
  handleExportBackup: () => void;
  handleExportJsonResume: () => void;
  handleExportInteractivePortfolio: () => Promise<void>;
  onTriggerRestoreFile: () => void;
  deleteResumeView: (id: string) => Promise<void>;
  resetDemo: () => Promise<void>;
  setPage: (page: WorkspacePage) => void;
  onOpenAtlas: () => void;
  openAgentWorkspace: (job?: DrawerJobContext) => void;
  onSelectForResume: (job: DrawerJobContext) => void;
  onEditResumeFromRecs: () => void;
  onDismissInventoryInviteToEditor: () => void;
  handleApplyWritingProposal: (proposal: ResumeProposalWrite) => Promise<{ ok: boolean; message: string }>;
  onCopilotFocus: (source: WritingSource) => void;
  onFocusTranslatedEditor: () => void;
  onSelectPreviewAnchor: (anchor: string) => void;
  onDownloadRawJson: (raw: string, filename: string) => void;
}

function ResumeStudioPaneImpl(props: ResumeStudioPaneProps) {
  const {
    active,
    workspaceTab,
    t,
    doc,
    liveDocStore,
    docRef,
    activeResume,
    visibleFacts,
    previewFacts,
    previewResume,
    projected,
    issues,
    issueNavigation,
    matchReadinessReason,
    autoSaveSettings,
    setAutoSaveSettings,
    autoSavePreferenceError,
    status,
    hasIncompleteDraft,
    isRestoring,
    actionError,
    loadError,
    focused,
    setFocused,
    llmConfig,
    isMenuOpen,
    setIsMenuOpen,
    resumeSelectionReference,
    setResumeSelectionReference,
    setAgentCompanionReference,
    inventoryInvite,
    onStartImportedIntake,
    jobRecommendation,
    setJobRecommendation,
    editorJob,
    careerSourceFingerprint,
    editionReadback,
    checkReplacementReadback,
    saveReplacementEdition,
    editorTranslationSync,
    writingFocus,
    editorFocusAnchor,
    copilotSources,
    inventoryOpen,
    currentInventorySession,
    inventoryWriting,
    editorialFindings,
    agentDrawerJob,
    copilotActive,
    targetJdText,
    translationReveal,
    dismissTranslationReveal,
    previewFollowChannel,
    handlePreviewTargetChange,
    onDismissIssue,
    edit,
    updateFactBase,
    updateResume,
    updateStyles,
    setResumeLocale,
    setTemplate,
    flush,
    navigateToIssue,
    openResumeDiscovery,
    openJobSearch,
    openBackgroundWatch,
    openSkillAtlas,
    openInventory,
    openTranslation,
    openAtsDiagnostics,
    openHistory,
    openImportModal,
    refreshJobRecommendations,
    handleExportBackup,
    handleExportJsonResume,
    handleExportInteractivePortfolio,
    onTriggerRestoreFile,
    deleteResumeView,
    resetDemo,
    setPage,
    onOpenAtlas,
    openAgentWorkspace,
    onSelectForResume,
    onEditResumeFromRecs,
    onDismissInventoryInviteToEditor,
    handleApplyWritingProposal,
    onCopilotFocus,
    onFocusTranslatedEditor,
    onSelectPreviewAnchor,
    onDownloadRawJson,
  } = props;

  const sidebar = useAgentSidebar();
  const isBrowserWithIdle = typeof window !== "undefined" && typeof window.requestIdleCallback === "function";
  const [editorMounted, setEditorMounted] = useState(() => !isBrowserWithIdle);
  const [previewMounted, setPreviewMounted] = useState(() => !isBrowserWithIdle);
  const [editorLocaleMode, setEditorLocaleMode] = useState<"zh" | "en" | "bilingual">(() => previewResume.locale);

  useEffect(() => {
    if (editorMounted || !active) return;
    let raf2 = 0;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const raf1 = window.requestAnimationFrame(() => {
      timerId = setTimeout(() => {
        timerId = null;
        raf2 = window.requestAnimationFrame(() => {
          startTransition(() => setEditorMounted(true));
        });
      }, 0);
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [active, editorMounted]);

  useEffect(() => {
    if (previewMounted || !editorMounted || !active) return;
    let raf2 = 0;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const raf1 = window.requestAnimationFrame(() => {
      timerId = setTimeout(() => {
        timerId = null;
        raf2 = window.requestAnimationFrame(() => {
          startTransition(() => setPreviewMounted(true));
        });
      }, 0);
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [active, editorMounted, previewMounted]);

  const isPaneVisible = props.visible ?? active;
  const isDesignTabActive = isPaneVisible && workspaceTab === "design";
  const [designInitialized, setDesignInitialized] = useState(workspaceTab === "design");
  if (isDesignTabActive && !designInitialized) {
    setDesignInitialized(true);
  }
  useEffect(() => {
    if (isDesignTabActive || !designInitialized) return;
    const timer = window.setTimeout(() => {
      startTransition(() => setDesignInitialized(false));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [isDesignTabActive, designInitialized]);
  const shouldMountDesignPanel = designInitialized || isDesignTabActive;
  const copilotSessionKey = `${doc.documentId ?? "legacy"}:${previewResume.id}:${previewResume.targetJdId ?? ""}`;
  const forceCopilotNow = Boolean(sidebar?.open || currentInventorySession || inventoryOpen);
  const [copilotIdleReady, setCopilotIdleReady] = useState(() => hasSavedOpenWritingNotes(copilotSessionKey));
  const [dismissedPersistenceNoticeKey, setDismissedPersistenceNoticeKey] = useState<string | null>(null);
  const shouldMountCopilot = forceCopilotNow || copilotIdleReady;
  const previewPanel = useRef<HTMLDivElement>(null);

  // Tools needs the writing controls immediately. Keep the preview mounted on subsequent tab changes.
  useEffect(() => {
    if (sidebar?.toolsSettingsActive) setCopilotIdleReady(true);
  }, [sidebar?.toolsSettingsActive]);

  useEffect(() => {
    if (shouldMountCopilot || !active) return;
    let idleId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const activate = () => {
      // Mounting the assistant changes the preview's parent. Defer while a
      // toolbar interaction is in progress so its menu and focus survive.
      if (msSinceLastUserActivity() < 2_500 || previewPanel.current?.querySelector(
        '.preview-toolbar :is(:focus, [aria-expanded="true"], [aria-busy="true"])',
      )) {
        scheduleCheck(3_000);
        return;
      }
      startTransition(() => setCopilotIdleReady(true));
    };
    const scheduleCheck = (delayMs: number) => {
      timerId = setTimeout(() => {
        timerId = null;
        if (msSinceLastUserActivity() < 2_500) {
          scheduleCheck(3_000);
          return;
        }
        if (typeof window.requestIdleCallback === "function") {
          idleId = window.requestIdleCallback(activate, { timeout: 1_500 });
        } else {
          activate();
        }
      }, delayMs);
    };
    const onOpenProject = () => startTransition(() => setCopilotIdleReady(true));
    window.addEventListener(OPEN_PROJECT_EVENT, onOpenProject);
    scheduleCheck(12_000);
    return () => {
      window.removeEventListener(OPEN_PROJECT_EVENT, onOpenProject);
      if (timerId !== null) clearTimeout(timerId);
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [active, shouldMountCopilot]);

  const careerTaskBinding = useMemo(
    () => ({ sourceResumeId: previewResume.id, sourceFingerprint: careerSourceFingerprint, job: agentDrawerJob }),
    [previewResume.id, careerSourceFingerprint, agentDrawerJob],
  );

  const visibleFactsRef = useRef(visibleFacts);
  useEffect(() => {
    visibleFactsRef.current = visibleFacts;
  }, [visibleFacts]);
  const onOpenAtlasRef = useRef(onOpenAtlas);
  useEffect(() => {
    onOpenAtlasRef.current = onOpenAtlas;
  }, [onOpenAtlas]);

  const handleHeaderSelectResumeView = useCallback(
    (nextId: string) => {
      const current = docRef.current;
      if (current && nextId !== current.activeResumeId && current.resumeViews.some(view => view.id === nextId)) {
        edit({ ...current, activeResumeId: nextId });
      }
    },
    [docRef, edit],
  );
  const handleHeaderFlush = useCallback(() => {
    void flush();
  }, [flush]);
  const getLatestVisibleFacts = useCallback((): FactBase => {
    const current = docRef.current;
    if (!current) return visibleFactsRef.current;
    const view = current.resumeViews.find(item => item.id === current.activeResumeId) ?? current.resumeViews[0];
    return view?.isolatedFactBase ? resolveResumeFactBase(current.factBase, view) : current.factBase;
  }, [docRef]);

  const handleHeaderConfirmMetric = useCallback(
    (experienceId: string, claimId: string) => {
      const facts = getLatestVisibleFacts();
      updateFactBase({
        ...facts,
        experiences: facts.experiences.map(exp =>
          exp.id === experienceId
            ? {
                ...exp,
                claims: exp.claims.map(c => (c.id === claimId && c.metric ? { ...c, metric: { ...c.metric, confirmed: true } } : c)),
              }
            : exp,
        ),
      });
    },
    [getLatestVisibleFacts, updateFactBase],
  );
  const handleHeaderConfirmAllMetrics = useCallback(() => {
    const facts = getLatestVisibleFacts();
    updateFactBase({
      ...facts,
      experiences: facts.experiences.map(exp => ({
        ...exp,
        claims: exp.claims.map(c => (c.metric ? { ...c, metric: { ...c.metric, confirmed: true } } : c)),
      })),
    });
  }, [getLatestVisibleFacts, updateFactBase]);
  const handleHeaderOpenDiscovery = useCallback(() => openResumeDiscovery(), [openResumeDiscovery]);
  const handleHeaderOpenJobSearch = useCallback(() => openJobSearch(), [openJobSearch]);
  const handleHeaderExportPortfolio = useCallback(() => {
    void handleExportInteractivePortfolio();
  }, [handleExportInteractivePortfolio]);
  const handleHeaderDeleteResumeView = useCallback(
    (id: string) => {
      void deleteResumeView(id);
    },
    [deleteResumeView],
  );
  const handleHeaderResetDemo = useCallback(() => {
    void resetDemo();
  }, [resetDemo]);
  const handleStableOpenAtlas = useCallback(() => onOpenAtlasRef.current(), []);
  const handleCheckReplacementReadback = useCallback(() => {
    void checkReplacementReadback();
  }, [checkReplacementReadback]);

  const previewFollowForTab = workspaceTab === "content" ? previewFollowChannel : null;
  const previewElement = useMemo(
    () =>
      previewMounted ? (
        <MemoResumePreview
          resume={projected}
          view={previewResume}
          factBase={previewFacts}
          targetJdText={targetJdText}
          onViewChange={updateResume}
          onOpenTranslation={openTranslation}
          translationReveal={translationReveal}
          onDismissTranslationReveal={dismissTranslationReveal}
          onFocusTranslatedEditor={onFocusTranslatedEditor}
          onTemplateChange={setTemplate}
          followChannel={previewFollowForTab}
          onSelectAnchor={onSelectPreviewAnchor}
          onOpenAtsDiagnostics={openAtsDiagnostics}
        />
      ) : (
        <div aria-hidden="true" style={{ width: "100%", minHeight: "100%" }} />
      ),
    [
      previewMounted,
      projected,
      previewResume,
      previewFacts,
      targetJdText,
      updateResume,
      openTranslation,
      translationReveal,
      dismissTranslationReveal,
      onFocusTranslatedEditor,
      setTemplate,
      previewFollowForTab,
      onSelectPreviewAnchor,
      openAtsDiagnostics,
    ],
  );

  return (
    <>
      {previewMounted && (
        <Suspense fallback={null}>
          <ResumeThemeStyles templateId={previewResume.templateId} />
        </Suspense>
      )}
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
      <MemoResumeStudioHeader
        t={t}
        doc={doc}
        activeResume={previewResume}
        visibleFacts={previewFacts}
        issues={issues}
        issueNavigation={issueNavigation}
        matchReadinessReason={matchReadinessReason}
        autoSaveSettings={autoSaveSettings}
        setAutoSaveSettings={setAutoSaveSettings}
        autoSavePreferenceError={autoSavePreferenceError}
        status={status}
        focused={focused}
        setFocused={setFocused}
        llmConfig={llmConfig}
        isMenuOpen={isMenuOpen}
        setIsMenuOpen={setIsMenuOpen}
        onSelectResumeView={handleHeaderSelectResumeView}
        onUpdateResume={updateResume}
        onEditDocument={edit}
        onFlush={handleHeaderFlush}
        onNavigateToIssue={navigateToIssue}
        onConfirmMetric={handleHeaderConfirmMetric}
        onConfirmAllMetrics={handleHeaderConfirmAllMetrics}
        onSetResumeLocale={setResumeLocale}
        onOpenResumeDiscovery={handleHeaderOpenDiscovery}
        onOpenJobSearch={handleHeaderOpenJobSearch}
        onOpenBackgroundWatch={openBackgroundWatch}
        onOpenSkillAtlas={openSkillAtlas}
        onOpenInventory={openInventory}
        onOpenTranslation={openTranslation}
        onOpenAtsDiagnostics={openAtsDiagnostics}
        onOpenHistory={openHistory}
        onOpenImportModal={openImportModal}
        onRefreshJobRecommendations={refreshJobRecommendations}
        onExportBackup={handleExportBackup}
        onExportJsonResume={handleExportJsonResume}
        onExportInteractivePortfolio={handleHeaderExportPortfolio}
        onTriggerRestoreFile={onTriggerRestoreFile}
        onDeleteResumeView={handleHeaderDeleteResumeView}
        onResetDemo={handleHeaderResetDemo}
        onSetPage={setPage}
      />
      <div className="studio-notices no-print">
        {(() => {
          const showPersistenceNotice = Boolean(
            status.kind === "error" ||
              (status.kind === "draft" && hasIncompleteDraft) ||
              status.historyError ||
              isRestoring ||
              actionError ||
              status.rawDraftRecovery ||
              status.rawOfficialRecovery ||
              status.rawPreviousDraftRecovery ||
              loadError,
          );
          if (!showPersistenceNotice) return null;
          const persistenceNoticeText = isRestoring
            ? t("正在读取备份，继续编辑会取消本次恢复。", "Reading backup. Continuing to edit will cancel this restoration.")
            : actionError || loadError || status.message;
          const persistenceNoticeKey = `${status.kind}|${persistenceNoticeText}|${status.historyError ?? ""}|${Boolean(status.rawDraftRecovery)}|${Boolean(status.rawOfficialRecovery)}|${Boolean(status.rawPreviousDraftRecovery)}|${isRestoring}`;
          if (dismissedPersistenceNoticeKey === persistenceNoticeKey) return null;
          return (
            <div className={`persistence-notice ${status.kind === "error" ? "error" : ""}`} role="status" aria-live="polite">
              <span>
                {persistenceNoticeText}
                {status.historyError && ` ${status.historyError}`}
              </span>
              <div>
                {status.kind === "error" && <button type="button" onClick={() => void flush()}>{t("重试保存", "Retry save")}</button>}
                {status.rawDraftRecovery && (
                  <button type="button" onClick={() => onDownloadRawJson(status.rawDraftRecovery!, "better-me-draft-recovery.json")}>
                    {t("下载原始草稿", "Download original draft")}
                  </button>
                )}
                <button type="button" onClick={handleExportBackup}>{t("下载备份", "Download backup")}</button>
                {status.rawOfficialRecovery && (
                  <button type="button" onClick={() => onDownloadRawJson(status.rawOfficialRecovery!, "better-me-backup-recovery.json")}>
                    {t("下载原始文档", "Download original document")}
                  </button>
                )}
                {status.rawPreviousDraftRecovery && (
                  <button type="button" onClick={() => onDownloadRawJson(status.rawPreviousDraftRecovery!, "better-me-draft-before-switch.json")}>
                    {t("下载切换前草稿", "Download pre-switch draft")}
                  </button>
                )}
                <button
                  type="button"
                  className="persistence-notice-dismiss"
                  onClick={() => setDismissedPersistenceNoticeKey(persistenceNoticeKey)}
                  aria-label={t("关闭提示", "Dismiss notice")}
                  title={t("关闭提示", "Dismiss notice")}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })()}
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
              <button type="button" className="iv-primary" onClick={onStartImportedIntake}>
                <span>{t("让 Agent 主动诊脉并规划", "Let Agent diagnose & plan")}</span>
                <ArrowRight size={15} className="iv-primary-arrow" aria-hidden="true" />
              </button>
              <button type="button" className="iv-secondary" onClick={openInventory}>
                {t("盘点近期变化", "Review recent changes")}
              </button>
              <button type="button" className="iv-secondary" onClick={onDismissInventoryInviteToEditor}>
                {t("直接进入编辑", "Go to editor")}
              </button>
            </div>
          </section>
        )}
        <LiveImportAndRecsNotices
          liveDocStore={liveDocStore}
          fallbackDoc={doc}
          fallbackActiveResume={activeResume}
          fallbackVisibleFacts={visibleFacts}
          t={t}
          updateFactBase={updateFactBase}
          jobRecommendation={jobRecommendation}
          setJobRecommendation={setJobRecommendation}
          refreshJobRecommendations={refreshJobRecommendations}
          onOpenAtlas={handleStableOpenAtlas}
          openResumeDiscovery={openResumeDiscovery}
          openAgentWorkspace={openAgentWorkspace}
          onSelectForResume={onSelectForResume}
          onEditResumeFromRecs={onEditResumeFromRecs}
        />
      </div>
      <ResizableWorkspace>
        <div id="resume-editor-panel" tabIndex={-1} data-onboarding="editor" className="studio-editor-pane no-print">
          <KeepAliveSlot
            id="content-panel"
            role="tabpanel"
            className="studio-panel-slot"
            active={workspaceTab === "content"}
          >
            {editorMounted && workspaceTab === "content" && (
              <MemoResumeReplacementEditor
                key={JSON.stringify([doc.documentId, previewResume.id, editorJob && careerJobSnapshotVersion(editorJob)])}
                facts={previewFacts}
                view={previewResume}
                projected={projected}
                fingerprint={careerSourceFingerprint}
                initialJob={editorJob}
                onCheckReadback={handleCheckReplacementReadback}
                readback={
                  editionReadback &&
                  !editionReadback.identitySignal.aborted &&
                  editionReadback.workspaceKey === (doc.documentId ?? "default") &&
                  (previewResume.id === editionReadback.editionId || previewResume.id === editionReadback.receipt.sourceResumeId)
                    ? editionReadback
                    : undefined
                }
                workspaceKey={doc.documentId ?? "default"}
                config={llmConfig}
                onSave={saveReplacementEdition}
              />
            )}
            {editorMounted ? (
              <LiveFactEditorSlot
                liveDocStore={liveDocStore}
                fallbackDoc={doc}
                fallbackActiveResume={activeResume}
                fallbackVisibleFacts={visibleFacts}
                editorTranslationSync={editorTranslationSync}
                writingFocus={writingFocus}
                editorFocusAnchor={editorFocusAnchor}
                updateFactBase={updateFactBase}
                setAgentCompanionReference={setAgentCompanionReference}
                updateStyles={updateStyles}
                handlePreviewTargetChange={handlePreviewTargetChange}
                issueNavigation={issueNavigation}
                onDismissIssue={onDismissIssue}
                onEditorViewModeChange={setEditorLocaleMode}
              />
            ) : (
              <div aria-hidden="true" style={{ width: "100%", minHeight: "100%" }} />
            )}
          </KeepAliveSlot>
          <KeepAliveSlot
            id="design-panel"
            role="tabpanel"
            className="studio-panel-slot"
            active={workspaceTab === "design"}
            childActive={shouldMountDesignPanel}
          >
            {shouldMountDesignPanel && (
              <Suspense
                fallback={
                  <div className="resume-design-panel flex items-center justify-center p-8 text-xs text-[var(--ui-text-secondary)]">
                    {t("正在加载版式与设计…", "Loading layout & design…")}
                  </div>
                }
              >
                <LiveDesignPanelSlot
                  liveDocStore={liveDocStore}
                  fallbackDoc={doc}
                  fallbackActiveResume={activeResume}
                  fallbackVisibleFacts={visibleFacts}
                  updateResume={updateResume}
                />
              </Suspense>
            )}
          </KeepAliveSlot>
        </div>
        <div
          id="resume-preview-panel"
          ref={previewPanel}
          className="studio-preview-pane"
          onMouseUpCapture={event => {
            if (shouldMountCopilot || !(event.target instanceof Element)) return;
            if (!event.target.closest(".resume-preview-paper") || event.target.closest(".no-print")) return;
            startTransition(() => setCopilotIdleReady(true));
          }}
        >
          {shouldMountCopilot ? (
            <Suspense
              fallback={
                <div className="writing-shell is-docked">
                  <div className="writing-document">{previewElement}</div>
                </div>
              }
            >
              <LazyResumeWritingCopilot
                key={copilotSessionKey}
                sessionKey={copilotSessionKey}
                isolatedResumeId={previewResume.isolatedFactBase ? previewResume.id : undefined}
                sources={copilotSources}
                resumeLocale={previewResume.locale}
                editorLocaleMode={editorLocaleMode}
                inventorySession={currentInventorySession}
                inventoryControl={inventoryWriting}
                editorialFindings={editorialFindings}
                config={llmConfig}
                careerTask={careerTaskBinding}
                active={copilotActive}
                onApply={handleApplyWritingProposal}
                onFocus={onCopilotFocus}
              >
                {previewElement}
              </LazyResumeWritingCopilot>
            </Suspense>
          ) : (
            <div className="writing-shell is-docked">
              <div className="writing-document">{previewElement}</div>
            </div>
          )}
        </div>
      </ResizableWorkspace>
    </>
  );
}

const FrozenResumeInner = memo(ResumeStudioPaneImpl, (prev, next) => {
  const prevVis = prev.visible ?? prev.active;
  const nextVis = next.visible ?? next.active;
  if (!nextVis && !prevVis && !prev.active && !next.active) return true;
  if (!nextVis && prev.active && next.active) return true;
  if (nextVis && !prevVis && !prev.active && !next.active && prev.workspaceTab === next.workspaceTab) return true;
  const keys = Object.keys(next) as Array<keyof ResumeStudioPaneProps>;
  for (const key of keys) {
    if (key === "onOpenAtlas" || key === "visible") continue;
    if (!Object.is(prev[key], next[key])) return false;
  }
  return true;
});

/**
 * Outer wrapper flips `hidden={!isVisible}` on Frame 1 (< 1ms) while `FrozenResumeInner`
 * skips reconciling the editor + A4 preview subtree off the critical click frame.
 */
export const ResumeStudioPane = memo(
  function ResumeStudioPane(props: ResumeStudioPaneProps) {
    const isVisible = props.visible ?? props.active;
    return (
      <div
        className="resume-workspace-body"
        hidden={!isVisible}
        onMouseUpCapture={props.captureResumeTextSelection}
        onKeyUpCapture={props.captureResumeTextSelection}
      >
        <FrozenResumeInner {...props} />
      </div>
    );
  },
  (prev, next) => {
    const prevVis = prev.visible ?? prev.active;
    const nextVis = next.visible ?? next.active;
    if (!prevVis && !nextVis && !prev.active && !next.active) return true;
    const keys = Object.keys(next) as Array<keyof ResumeStudioPaneProps>;
    for (const key of keys) {
      if (key === "onOpenAtlas") continue;
      if (!Object.is(prev[key], next[key])) return false;
    }
    return true;
  },
);
