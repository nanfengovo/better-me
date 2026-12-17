import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction, type SyntheticEvent } from "react";
import { resolveResumeFactBase, type ClaimIssue } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";
import { careerJobSnapshotVersion, type TrainingMockInterviewSource } from "@better-me/agent-contracts";
import { showResumeEditor } from "../lib/agent-navigation";
import { openSystemSettings } from "../lib/settings-navigation";
import type { PreviewFollowChannel, PreviewFollowTarget } from "../lib/preview-follow";
import { createIssueNavigation, type IssueNavigationRequest } from "../lib/issue-navigation";
import { emitShellEvent, useShellEvent } from "../lib/shell-bus";
import { findMatchingOpportunity, opportunityDecisionCareerJob, peekOpportunityLibrary, saveOpportunityLibrary, setOpportunityStarred } from "../lib/opportunities";
import type { AtlasJobAction } from "../components/atlas/client";
import type { OpportunityActionTarget } from "../lib/continuity-inbox";
import { writingTargetKey, type WritingSource } from "../lib/resume-copilot";
import { buildWorkspaceCommandItems } from "../lib/command-palette-items";
import { isMacPlatform, type ShortcutMap } from "../lib/shortcuts";
import { msSinceLastUserActivity, preloadDesktopTarget, preloadWorkspacePage } from "./workspace-preload";
import type { AgentTaskView } from "../components/AgentTaskNavigation";
import type { TrainingRequirementSelection } from "../components/CareerTrainingPanel";
import type { DrawerJobContext } from "../components/JdMatchDrawer";
import type { OpportunitySeed } from "../components/OpportunityWorkspace";
import type { JobSearchLaunch } from "../components/JobSearchConversation";
import type { ResumeDiscoverySelection } from "../components/ResumeJobDiscoveryDialog";
import type { JdSelectionState } from "../components/GlobalWorkspaceOverlays";
import type { ResumeTextReference } from "../services/agent-client";
import type { AgentWorkspaceMode, WorkspacePage, WorkspaceTab } from "../lib/workspace-navigation";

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

export interface UseAppNavigationAndShortcutsParams {
  docRef: MutableRefObject<BetterMeDocument | null>;
  t: (zh: string, en: string) => string;
  setPage: (next: WorkspacePage) => void;
  workspaceTab: WorkspaceTab;
  setWorkspaceTab: (next: WorkspaceTab | ((prev: WorkspaceTab) => WorkspaceTab)) => void;
  setAgentMode: (next: AgentWorkspaceMode) => void;
  commitPendingUpdate: () => void;
  selectJobBase: (jobId: string) => void;
  setActionError: Dispatch<SetStateAction<string>>;
  shortcuts: ShortcutMap;
  isCommandPaletteOpen: boolean;
  focused: boolean;
  setFocused: (next: boolean | ((prev: boolean) => boolean)) => void;
  canUndo: boolean;
  canRedo: boolean;
  flush: () => Promise<unknown>;
  undoCurrent: () => boolean;
  redoCurrent: () => boolean;
  openInventory: () => void;
  openResumeDiscovery: (direction?: string) => void;
  openBackgroundWatch: (selection?: ResumeDiscoverySelection) => void;
  setTemplate: (templateId: string) => void;
  handleExportInteractivePortfolio: () => void;
  handleExportJsonResume: () => void;
  setAgentDrawerJob: (job: DrawerJobContext | null) => void;
  setIsJdMatchOpen: (open: boolean) => void;
  setJdSelection: (selection: JdSelectionState | null) => void;
  setIsAgentDrawerOpen: (open: boolean) => void;
  setIsHistoryOpen: (open: boolean) => void;
  setIsAiConfigOpen: (open: boolean) => void;
  setIsNetworkSettingsOpen: (open: boolean) => void;
  setIsSkillAtlasOpen: (open: boolean) => void;
  setIsTranslationOpen: (open: boolean) => void;
  setIsAtsDiagnosticsOpen: (open: boolean) => void;
  setIsImportModalOpen: (open: boolean) => void;
  setIsMenuOpen: (open: boolean) => void;
  previewFollowChannel: PreviewFollowChannel;
  issueRequestIdRef: MutableRefObject<number>;
  setIssueNavigation: Dispatch<SetStateAction<IssueNavigationRequest | null>>;
  setEditorFocusAnchor: Dispatch<SetStateAction<{ anchor: string; requestId: number } | null>>;
  translationReveal: { requestId: number; anchors: string[]; count: number } | null;
  setTranslationReveal: Dispatch<SetStateAction<{ requestId: number; anchors: string[]; count: number } | null>>;
  setEditorTranslationSync: Dispatch<SetStateAction<{ requestId: number; mode: "bilingual" | "en"; anchors: string[] } | null>>;
  fileInputRef: RefObject<HTMLInputElement | null>;
}

export function useAppNavigationAndShortcuts(params: UseAppNavigationAndShortcutsParams) {
  const {
    docRef,
    t,
    setPage,
    workspaceTab,
    setWorkspaceTab,
    setAgentMode,
    commitPendingUpdate,
    selectJobBase,
    setActionError,
    shortcuts,
    isCommandPaletteOpen,
    focused,
    setFocused,
    canUndo,
    canRedo,
    flush,
    undoCurrent,
    redoCurrent,
    openInventory,
    openResumeDiscovery,
    openBackgroundWatch,
    setTemplate,
    handleExportInteractivePortfolio,
    handleExportJsonResume,
    setAgentDrawerJob,
    setIsJdMatchOpen,
    setJdSelection,
    setIsAgentDrawerOpen,
    setIsHistoryOpen,
    setIsAiConfigOpen,
    setIsNetworkSettingsOpen,
    setIsSkillAtlasOpen,
    setIsTranslationOpen,
    setIsAtsDiagnosticsOpen,
    setIsImportModalOpen,
    setIsMenuOpen,
    previewFollowChannel,
    issueRequestIdRef,
    setIssueNavigation,
    setEditorFocusAnchor,
    translationReveal,
    setTranslationReveal,
    setEditorTranslationSync,
    fileInputRef,
  } = params;

  const [agentNavigation, setAgentNavigation] = useState<{ view: AgentTaskView; id: number; trainingRequirement?: TrainingRequirementSelection; origin?: "atlas" }>();
  const [mockInterviewTrainingSeed, setMockInterviewTrainingSeed] = useState<TrainingMockInterviewSource>();
  const [jobSearch, setJobSearch] = useState<JobSearchLaunch>();
  const [atlasFocus, setAtlasFocus] = useState<{ opportunityId: string; requestId: string }>();
  const [opportunitySeed, setOpportunitySeed] = useState<OpportunitySeed | null>(null);
  const [opportunityFocus, setOpportunityFocus] = useState<{ jobId: string; target?: OpportunityActionTarget }>();
  const [writingFocus, setWritingFocus] = useState<{ key: string; experienceId?: string; locale: "zh" | "en"; requestId: number } | null>(null);
  const [resumeSelectionReference, setResumeSelectionReference] = useState<ResumeTextReference | null>(null);

  const previewFollowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewFollowIdleRef = useRef<number | null>(null);
  const lastFocusTargetRef = useRef<{ anchor: string; at: number }>({ anchor: "", at: 0 });
  useEffect(
    () => () => {
      if (previewFollowTimerRef.current !== null) clearTimeout(previewFollowTimerRef.current);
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
        if (lastFocusTargetRef.current.anchor === target.anchor && now - lastFocusTargetRef.current.at < 240) return;
        lastFocusTargetRef.current = { anchor: target.anchor, at: now };
        if (previewFollowTimerRef.current !== null) { clearTimeout(previewFollowTimerRef.current); previewFollowTimerRef.current = null; }
        if (previewFollowIdleRef.current !== null && typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
          window.cancelIdleCallback(previewFollowIdleRef.current);
          previewFollowIdleRef.current = null;
        }
        const scheduleFollow = (delayMs: number) => {
          previewFollowTimerRef.current = setTimeout(() => {
            previewFollowTimerRef.current = null;
            if (msSinceLastUserActivity() < 180) { scheduleFollow(200); return; }
            if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
              previewFollowIdleRef.current = window.requestIdleCallback(() => {
                previewFollowIdleRef.current = null;
                previewFollowChannel.set(target);
              }, { timeout: 180 });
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

  const navigatePage = useCallback((next: WorkspacePage) => {
    commitPendingUpdate();
    preloadWorkspacePage(next);
    setPage(next);
  }, [commitPendingUpdate, setPage]);

  const switchWorkspaceTab = useCallback(
    (next: WorkspaceTab | ((prev: WorkspaceTab) => WorkspaceTab)) => {
      commitPendingUpdate();
      setWorkspaceTab(prev => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (resolved === "design") preloadDesktopTarget("resume-design");
        return resolved;
      });
    },
    [commitPendingUpdate, setWorkspaceTab],
  );

  const openAgentArea = useCallback((area: "growth" | "studio") => {
    preloadDesktopTarget(area === "studio" ? "agent-studio" : "growth");
    setAgentMode(area);
  }, [setAgentMode]);

  const openPracticeFromInterviewAnswer = useCallback((source: TrainingMockInterviewSource) => {
    preloadWorkspacePage("growth");
    setMockInterviewTrainingSeed(source);
    setPage("growth");
  }, [setPage]);

  const openJobSearch = useCallback((initialMessage?: string) => setJobSearch({ initialMessage }), []);
  const openAtlasJobSearch = useCallback((initialDraft?: string) => {
    setJobSearch(typeof initialDraft === "string" && initialDraft.trim() ? { initialDraft } : {});
  }, []);
  const openAgentWorkspace = useCallback((job?: DrawerJobContext, origin?: "atlas") => {
    preloadWorkspacePage("agent");
    if (job) {
      setAgentDrawerJob(job);
      setAgentMode("advisor");
      setAgentNavigation(previous => ({ view: "job", id: (previous?.id ?? 0) + 1, ...(origin && { origin }) }));
    }
    setPage("agent");
  }, [setAgentDrawerJob, setAgentMode, setPage]);
  const dismissAtlasAgentNavigation = useCallback((id: number) => {
    setAgentNavigation(current => current?.origin === "atlas" && current.id === id ? undefined : current);
  }, []);

  const openGrowthRequirement = useCallback((job: DrawerJobContext, quote: string, itemId: string) => {
    setIsJdMatchOpen(false);
    setJdSelection(null);
    openAgentWorkspace(job);
    setAgentNavigation(previous => ({
      view: "learning",
      id: (previous?.id ?? 0) + 1,
      trainingRequirement: { quote, itemId, snapshotVersion: careerJobSnapshotVersion(job) },
    }));
  }, [openAgentWorkspace, setIsJdMatchOpen, setJdSelection]);

  const editResumeForMatching = useCallback(() => {
    setIsJdMatchOpen(false);
    navigatePage("resume");
    switchWorkspaceTab("content");
  }, [navigatePage, setIsJdMatchOpen, switchWorkspaceTab]);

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
  }, [docRef, issueRequestIdRef, navigatePage, setActionError, setIssueNavigation, switchWorkspaceTab, t]);

  const captureResumeTextSelection = useCallback((event: SyntheticEvent) => {
    if (event.type === "keyup" && !(event as unknown as KeyboardEvent).shiftKey) return;
    const target = event.target;
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || target instanceof HTMLButtonElement || target instanceof HTMLSelectElement) return;
    if (!(target instanceof Element) || !target.closest(".resume-workspace-body")) return;
    if (target.closest("textarea, input, button, select, [data-chat-reply]")) return;
    const text = window.getSelection()?.toString().trim();
    if (!text) { setResumeSelectionReference(null); return; }
    const anchor = target.closest<HTMLElement>("[data-editor-anchor]")?.dataset.editorAnchor ?? target.closest<HTMLElement>("[data-preview-anchor]")?.dataset.previewAnchor;
    const label = anchor ? ANCHOR_LABELS[anchor] ?? (anchor.startsWith("claim:") ? "经历要点" : anchor.startsWith("experience:") ? "工作经历" : undefined) : undefined;
    setResumeSelectionReference({
      type: "resume_text",
      sourceLabel: `简历 · ${label ?? (target.closest(".resume-preview-canvas") ? "预览内容" : "简历内容")}`,
      text,
    });
  }, []);

  const dismissTranslationReveal = useCallback(() => setTranslationReveal(null), [setTranslationReveal]);
  const handleShellContent = useCallback(() => switchWorkspaceTab("content"), [switchWorkspaceTab]);
  const handleShellNavigate = useCallback((next: WorkspacePage) => {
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
  const handleFocusOpportunityConsumed = useCallback(() => setOpportunityFocus(undefined), []);
  const handleOpenJdModal = useCallback(() => { commitPendingUpdate(); setIsJdMatchOpen(true); }, [commitPendingUpdate, setIsJdMatchOpen]);
  const handleOpenOpportunitySources = useCallback(() => navigatePage("opportunities"), [navigatePage]);
  const handleOpenOpportunityOnAtlas = useCallback((opportunityId: string) => {
    setAtlasFocus({ opportunityId, requestId: crypto.randomUUID() });
    navigatePage("atlas");
  }, [navigatePage]);
  const handleAtlasFocusConsumed = useCallback((requestId: string) => {
    setAtlasFocus(current => current?.requestId === requestId ? undefined : current);
  }, []);
  const handleViewAtlasOpportunity = useCallback((jobId: string) => {
    emitShellEvent("betterme:open-opportunity", { jobId });
  }, []);
  const handleOpenJobSearchBlank = useCallback(() => openJobSearch(), [openJobSearch]);
  const handleOpenMicroApp = useCallback((app: Parameters<typeof emitShellEvent>[1]) => { emitShellEvent("betterme:open-micro-app", app as never); }, []);
  const handleAnalyzeOpportunityRecord = useCallback(
    (job: Parameters<typeof opportunityDecisionCareerJob>[0] & { location: { city?: string; region?: string }; salaryText?: string }, origin?: "atlas") => {
      selectJobBase(job.id);
      openAgentWorkspace({
        ...opportunityDecisionCareerJob(job),
        opportunityId: job.id,
        location: [...new Set([job.location.city, job.location.region].filter(Boolean))].join(" · ") || undefined,
        salary: job.salaryText || undefined,
      }, origin);
    },
    [openAgentWorkspace, selectJobBase],
  );
  const handleOpenOpportunityFromHome = useCallback((job: { id: string }, target?: OpportunityActionTarget) => {
    setOpportunityFocus({ jobId: job.id, target });
    navigatePage("opportunities");
  }, [navigatePage]);
  useShellEvent("betterme:open-opportunity", ({ jobId }) => {
    setJobSearch(undefined);
    setIsJdMatchOpen(false);
    handleOpenOpportunityFromHome({ id: jobId });
  });
  const handleOpenHomeResumeDiscovery = useCallback(() => { navigatePage("resume"); openResumeDiscovery(); }, [navigatePage, openResumeDiscovery]);
  const handleOpenHomeInventory = useCallback(() => { navigatePage("resume"); openInventory(); }, [navigatePage, openInventory]);
  const handleSaveAtlasOpportunity = useCallback((seed: OpportunitySeed & { opportunityId?: string }) => {
    if (!seed.opportunityId) {
      setOpportunitySeed(seed);
      navigatePage("opportunities");
      return;
    }
    try {
      const { library, error } = peekOpportunityLibrary();
      if (error) throw Error(error);
      const restored = setOpportunityStarred(library, seed.opportunityId, true);
      if (restored !== library) {
        saveOpportunityLibrary(restored);
        emitShellEvent("betterme:opportunities-updated");
      }
      handleOpenOpportunityFromHome({ id: seed.opportunityId });
    } catch (failure) {
      setActionError(failure instanceof Error ? failure.message : t("请重新读取机会库。", "Reload your opportunities."));
    }
  }, [navigatePage, handleOpenOpportunityFromHome, setActionError, t]);
  const handleAnalyzeAtlasItem = useCallback(
    (item: AtlasJobAction) => {
      const { library, error } = peekOpportunityLibrary();
      const existing = item.opportunityId ? library.jobs.find(row => row.id === item.opportunityId)
        : item.atlasLinkChecked === true ? undefined
        : findMatchingOpportunity(library.jobs, { sourceJobId: item.sourceJobId, sourcePlatform: item.platform, sourceUrl: item.url });
      if (item.opportunityId && (!existing || error)) {
        setActionError(error ?? t("原岗位已移除，请重新读取机会库。", "The saved job was removed. Reload your opportunities."));
        return;
      }
      if (existing && existing.description === item.text && existing.title === item.jobTitle && existing.company === item.company) {
        handleAnalyzeOpportunityRecord(existing, "atlas");
        return;
      }
      if (item.opportunityId) {
        setActionError(t("已保存的岗位内容已变更，请重新读取机会库后再分析。", "The saved posting changed. Reload your opportunities before analyzing it."));
        return;
      }
      openAgentWorkspace({ id: item.sourceJobId, ...(item.sourceSnapshotId ? { sourceSnapshotId: item.sourceSnapshotId } : {}),
        title: item.jobTitle, company: item.company, description: item.text, sourceUrl: item.url, sourcePlatform: item.platform }, "atlas");
    },
    [openAgentWorkspace, handleAnalyzeOpportunityRecord, setActionError, t],
  );
  const handleOpenProjectUnderstanding = useCallback(() => {
    preloadWorkspacePage("agent");
    setPage("agent");
    setAgentMode("advisor");
    setAgentNavigation(previous => ({ view: "handoff", id: (previous?.id ?? 0) + 1 }));
  }, [setPage, setAgentMode]);
  const handleActivateAgentAdvisor = useCallback(() => { setPage("agent"); setAgentMode("advisor"); setIsAgentDrawerOpen(false); }, [setPage, setAgentMode, setIsAgentDrawerOpen]);
  const handleOpenConnectionsSettings = useCallback(() => openSystemSettings("connections"), []);
  const handleNavigateBackToResumeContent = useCallback(() => { navigatePage("resume"); switchWorkspaceTab("content"); }, [navigatePage, switchWorkspaceTab]);
  const handleSaveAgentOpportunity = useCallback(
    (job: DrawerJobContext) => {
      if (job.opportunityId) {
        handleOpenOpportunityFromHome({ id: job.opportunityId });
        return;
      }
      setOpportunitySeed({ token: crypto.randomUUID(), title: job.title, company: job.company, description: job.description, sourceJobId: job.id, sourceUrl: job.sourceUrl, sourcePlatform: job.sourcePlatform });
      navigatePage("opportunities");
    },
    [navigatePage, handleOpenOpportunityFromHome],
  );
  const handleAnalyzeAutopilotJob = useCallback(
    (job: { id: string; title: string; company: string; location: { city?: string; region?: string }; salaryText?: string; description: string; sourceUrl?: string; sourcePlatform?: string }) => {
      openAgentWorkspace({
        id: job.id,
        title: job.title,
        company: job.company,
        location: [...new Set([job.location.city, job.location.region].filter(Boolean))].join(" · ") || undefined,
        salary: job.salaryText || undefined,
        description: job.description,
        sourceUrl: job.sourceUrl || undefined,
        sourcePlatform: job.sourcePlatform,
      });
    },
    [openAgentWorkspace],
  );
  const handleOpenHistory = useCallback(() => { commitPendingUpdate(); setIsHistoryOpen(true); }, [commitPendingUpdate, setIsHistoryOpen]);
  const handleOpenAiConfig = useCallback(() => setIsAiConfigOpen(true), [setIsAiConfigOpen]);
  const handleOpenNetwork = useCallback(() => setIsNetworkSettingsOpen(true), [setIsNetworkSettingsOpen]);
  const handleCloseNetworkSettings = useCallback(() => setIsNetworkSettingsOpen(false), [setIsNetworkSettingsOpen]);
  const handleOpenSkillAtlas = useCallback(() => { commitPendingUpdate(); setIsSkillAtlasOpen(true); }, [commitPendingUpdate, setIsSkillAtlasOpen]);
  const handleOpenTranslation = useCallback(() => { commitPendingUpdate(); setIsTranslationOpen(true); }, [commitPendingUpdate, setIsTranslationOpen]);
  const handleOpenAtsDiagnostics = useCallback(() => { commitPendingUpdate(); setIsAtsDiagnosticsOpen(true); }, [commitPendingUpdate, setIsAtsDiagnosticsOpen]);
  const handleOpenImportModal = useCallback(() => setIsImportModalOpen(true), [setIsImportModalOpen]);
  const handleTriggerRestoreFile = useCallback(() => fileInputRef.current?.click(), [fileInputRef]);
  const handleDismissIssue = useCallback(() => setIssueNavigation(null), [setIssueNavigation]);
  const handleEditResumeFromRecs = useCallback(() => {
    switchWorkspaceTab("content");
    requestAnimationFrame(() => {
      const panel = document.getElementById("resume-editor-panel");
      panel?.scrollIntoView({ block: "start", behavior: "instant" });
      panel?.focus({ preventScroll: true });
    });
  }, [switchWorkspaceTab]);
  const handleCopilotFocus = useCallback((source: WritingSource) => {
    const target = source.targetRef;
    navigatePage("resume");
    switchWorkspaceTab("content");
    setWritingFocus({ key: writingTargetKey(target), locale: target.locale, experienceId: target.kind === "claim_text" ? target.experienceId : undefined, requestId: ++issueRequestIdRef.current });
    previewFollowChannel.set({ anchor: target.kind === "claim_text" ? `claim:${target.claimId}` : "profile:headline", source: "focus" });
  }, [issueRequestIdRef, navigatePage, previewFollowChannel, switchWorkspaceTab]);
  const handleFocusTranslatedEditor = useCallback(() => {
    switchWorkspaceTab("content");
    setEditorTranslationSync({ requestId: ++issueRequestIdRef.current, mode: "bilingual", anchors: translationReveal?.anchors ?? [] });
  }, [issueRequestIdRef, setEditorTranslationSync, switchWorkspaceTab, translationReveal?.anchors]);
  const handleSelectPreviewAnchor = useCallback((anchor: string) => {
    switchWorkspaceTab("content");
    setEditorFocusAnchor({ anchor, requestId: ++issueRequestIdRef.current });
  }, [issueRequestIdRef, setEditorFocusAnchor, switchWorkspaceTab]);
  const handleJumpToAnchor = useCallback((anchor: string) => {
    navigatePage("resume");
    switchWorkspaceTab("content");
    setEditorFocusAnchor({ anchor, requestId: ++issueRequestIdRef.current });
  }, [issueRequestIdRef, navigatePage, setEditorFocusAnchor, switchWorkspaceTab]);
  const handleNavigateGrowth = useCallback(() => {
    preloadWorkspacePage("growth");
    setMockInterviewTrainingSeed(undefined);
    setPage("growth");
  }, [setPage]);
  const handlePrepareFirstRun = useCallback(() => {
    navigatePage("resume");
    switchWorkspaceTab("content");
    setIsMenuOpen(false);
  }, [navigatePage, setIsMenuOpen, switchWorkspaceTab]);
  const handleSelectAgentTaskView = useCallback((view: AgentTaskView) => {
    setAgentNavigation(previous => ({ view, id: (previous?.id ?? 0) + 1 }));
    setAgentMode("advisor");
  }, [setAgentMode]);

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
        canUndo,
        canRedo,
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
      isCommandPaletteOpen, t, shortcuts, mac, workspaceTab, focused, setFocused, canUndo, canRedo,
      navigatePage, switchWorkspaceTab, openResumeDiscovery, flush, undoCurrent, redoCurrent,
      handleOpenHistory, openInventory, handleOpenImportModal, handleOpenSkillAtlas,
      handleExportInteractivePortfolio, handleExportJsonResume, handleOpenAtsDiagnostics, setTemplate,
    ],
  );

  return {
    agentNavigation,
    dismissAtlasAgentNavigation,
    mockInterviewTrainingSeed,
    jobSearch,
    setJobSearch,
    atlasFocus,
    openAtlasJobSearch,
    handleOpenOpportunityOnAtlas,
    handleAtlasFocusConsumed,
    handleViewAtlasOpportunity,
    opportunitySeed,
    setOpportunitySeed,
    focusedOpportunityId: opportunityFocus?.jobId,
    focusAction: opportunityFocus?.target,
    writingFocus,
    resumeSelectionReference,
    setResumeSelectionReference,
    handlePreviewTargetChange,
    navigatePage,
    switchWorkspaceTab,
    openAgentArea,
    openPracticeFromInterviewAnswer,
    openJobSearch,
    openAgentWorkspace,
    openGrowthRequirement,
    editResumeForMatching,
    navigateToIssue,
    captureResumeTextSelection,
    dismissTranslationReveal,
    handleShellContent,
    handleShellNavigate,
    handleShellDesign,
    handleOpenBackgroundWatch,
    handleSeedConsumed,
    handleFocusOpportunityConsumed,
    handleOpenJdModal,
    handleOpenOpportunitySources,
    handleOpenJobSearchBlank,
    handleOpenMicroApp,
    handleAnalyzeOpportunityRecord,
    handleOpenOpportunityFromHome,
    handleOpenHomeResumeDiscovery,
    handleOpenHomeInventory,
    handleSaveAtlasOpportunity,
    handleAnalyzeAtlasItem,
    handleOpenProjectUnderstanding,
    handleActivateAgentAdvisor,
    handleOpenConnectionsSettings,
    handleNavigateBackToResumeContent,
    handleSaveAgentOpportunity,
    handleAnalyzeAutopilotJob,
    handleOpenHistory,
    handleOpenAiConfig,
    handleOpenNetwork,
    handleCloseNetworkSettings,
    handleOpenSkillAtlas,
    handleOpenTranslation,
    handleOpenAtsDiagnostics,
    handleOpenImportModal,
    handleTriggerRestoreFile,
    handleDismissIssue,
    handleEditResumeFromRecs,
    handleCopilotFocus,
    handleFocusTranslatedEditor,
    handleSelectPreviewAnchor,
    handleJumpToAnchor,
    handleNavigateGrowth,
    handlePrepareFirstRun,
    handleSelectAgentTaskView,
    commandItems,
  };
}
