/** @jsxRuntime automatic */
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useUiPreferences } from "../lib/ui-preferences";
import { useAgentRouting } from "../lib/agent-routing";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { useAgentTaskRuntime } from "../lib/agent-task-runtime";
import type { LlmConfig, PersonalStatement, ProjectedResume } from "@better-me/core";
import type { ResumeEditContext, ResumeProposalTarget } from "@better-me/agent-contracts";
import { MockInterviewModePicker } from "./MockInterviewModePicker";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { isStaticPublicPreview } from "../lib/runtime-mode";
import { isJdLinkOnly } from "../lib/jd-import";
import type { ReviewedMatchPacket } from "../lib/reviewed-match";
import { sendAgentChat, type ResumeTextReference } from "../services/agent-client";
import { getModelImageCapability } from "../lib/model-image-capability";
import type { DrawerJobContext } from "./JdMatchDrawer";
import { useAgentSpeech, useSessionAutoSpeech } from "./AgentSpeechControl";
import type { ChatGptClient } from "../services/chatgpt-client";
import type { AntigravityAcpClient } from "../services/acp-client";
import type { NativeAccountsClient } from "../services/native-accounts-client";
import type { TrainingRequirementSelection } from "./CareerTrainingPanel";
import { AgentTaskNavigation, type AgentTaskView } from "./AgentTaskNavigation";
import { AgentExternalHandoff } from "./AgentExternalHandoff";
import type { CareerTaskPanelProps } from "./CareerTaskPanel";
import { useAgentSidebar } from "./AgentSidebar";
import { privateKey } from "../lib/private-storage";
import { useRecoveryField, useWorkspaceRecovery } from "../lib/use-workspace-recovery";
import {
  AdvisorRecoverySchema,
  advisorJobDraft,
  advisorJobKey,
  advisorMatchKey,
  archiveAndStartNewThread,
  emptyAdvisorMatch,
  initialAdvisorRecovery,
  removeArchivedThread,
  selectArchivedThread,
  switchAdvisorConversation,
  switchAdvisorJob,
} from "../lib/advisor-recovery";
import { WorkspaceRecoveryNotice } from "./WorkspaceRecoveryNotice";
import { AdvisorJobSetupPane } from "./agent-workspace/AdvisorJobSetupPane";
import { AdvisorChatPane } from "./agent-workspace/AdvisorChatPane";
import { ChatQuoteSelection } from "./agent-workspace/ChatQuoteSelection";
import { ChatAnnotations } from "./agent-workspace/ChatAnnotations";
import { AdvisorRightPane } from "./agent-workspace/AdvisorRightPane";
import { useAdvisorSplitPane } from "./agent-workspace/useAdvisorSplitPane";
import { useAdvisorJobIntake } from "./agent-workspace/useAdvisorJobIntake";
import { useAdvisorMatching } from "./agent-workspace/useAdvisorMatching";
import { useAdvisorChatSession } from "./agent-workspace/useAdvisorChatSession";
import { useAdvisorInterviewAndNavigation } from "./agent-workspace/useAdvisorInterviewAndNavigation";
import { RequirementEvidencePanel } from "./RequirementEvidencePanel";
import type { EvidenceWorkspace } from "../lib/requirement-evidence";
import { KeepAliveSlot } from "../app-shell/KeepAliveSlot";
import { GitCheckpointWorktree } from "./agent-workspace/GitCheckpointWorktree";

const CareerCoachWorkspace = lazy(() => import("./CareerCoachWorkspace").then(module => ({ default: module.CareerCoachWorkspace })));
const MockInterviewPanel = lazy(() => import("./MockInterviewPanel").then(module => ({ default: module.MockInterviewPanel })));
const CareerTaskPanel = lazy(() => import("./CareerTaskPanel"));

export interface AgentWorkspaceProps {
  onOpenJobSearch?: (message?: string) => void;
  evidenceWorkspace?: EvidenceWorkspace;
  sendChat?: typeof sendAgentChat;
  workspaceKey?: string;
  active?: boolean;
  onActivate?: () => void;
  navigationRequest?: { view: AgentTaskView; id: number; trainingRequirement?: TrainingRequirementSelection };
  onOpenArea?: (area: "growth" | "studio") => void;
  job: DrawerJobContext | null;
  resume: ProjectedResume | null;
  personalStatements?: readonly PersonalStatement[];
  llmConfig: LlmConfig;
  onOpenConfig: () => void;
  onNavigateToResume: () => void;
  onBackToAtlas?: () => void;
  onApplyToResume: (payload: ReviewedMatchPacket) => void;
  onSaveOpportunity?: (job: DrawerJobContext) => void;
  initialReference?: ResumeTextReference | null;
  onReferenceConsumed?: () => void;
  resumeEditContext?: ResumeEditContext;
  onApplyResumeProposal?: (proposal: { targetRef: ResumeProposalTarget; originalText: string; proposedText: string }) => Promise<{ ok: boolean; message?: string }>;
  onPracticeFromInterviewAnswer?: (source: import("@better-me/agent-contracts").TrainingMockInterviewSource) => void;
  careerTaskConfig?: Omit<CareerTaskPanelProps, "job" | "resumeFields" | "llmConfig" | "initialObjective">;
  chatGptClient?: ChatGptClient;
  acpClient?: AntigravityAcpClient;
  nativeAccountsClient?: NativeAccountsClient;
}

export function AgentWorkspace(props: AgentWorkspaceProps) {
  return <AgentWorkspaceSession key={privateKey(props.workspaceKey ?? "active-resume")} {...props} />;
}

function AgentWorkspaceSession({
  workspaceKey = "active-resume",
  evidenceWorkspace,
  sendChat = sendAgentChat,
  active = true,
  onActivate,
  navigationRequest,
  onOpenArea,
  onOpenJobSearch,
  job,
  resume,
  personalStatements,
  llmConfig,
  onOpenConfig,
  onNavigateToResume,
  onBackToAtlas,
  onApplyToResume,
  onSaveOpportunity,
  initialReference,
  onReferenceConsumed,
  resumeEditContext,
  onApplyResumeProposal,
  onPracticeFromInterviewAnswer,
  careerTaskConfig,
  chatGptClient,
  acpClient,
  nativeAccountsClient,
}: AgentWorkspaceProps) {
  const { t, theme } = useUiPreferences();
  const browserReadingAvailable = readRuntimeConnection()?.mode !== "docker" && !isStaticPublicPreview();
  const { agent } = useBetterMeAgent();
  const taskRuntime = useAgentTaskRuntime(llmConfig);
  const chatRouting = useAgentRouting();
  const sidebar = useAgentSidebar();
  const isDark = theme === "dark";

  const recovery = useWorkspaceRecovery(`advisor:${workspaceKey}`, AdvisorRecoverySchema, () => initialAdvisorRecovery(job));
  const { set: saveAdvisor } = recovery;
  const { currentJob, browserJob, beforeBrowserImport, sourceUrl, sourcePlatform } = recovery.value;
  const currentJobView: DrawerJobContext = currentJob ?? { title: t("简历讨论", "Resume discussion"), company: "", description: "" };

  const [isEditingJob, setIsEditingJob] = useRecoveryField(recovery, "isEditingJob");
  const [globalAdvisorMode, setGlobalAdvisorMode] = useRecoveryField(recovery, "globalAdvisorMode");
  const [leftViewMode, setLeftViewMode] = useState<"jd" | "chat">("chat");
  const isGlobalAdvisorActive =
    !currentJob?.description &&
    !isEditingJob &&
    (globalAdvisorMode || (leftViewMode === "chat" && (recovery.value.pendingReferences.length > 0 || recovery.value.messages.length > 0)));
  const isSetupMode = (!currentJob?.description && !isGlobalAdvisorActive) || isEditingJob;

  const [inputTitle, setInputTitle] = useRecoveryField(recovery, "inputTitle");
  const [inputCompany, setInputCompany] = useRecoveryField(recovery, "inputCompany");
  const [inputSalary, setInputSalary] = useRecoveryField(recovery, "inputSalary");
  const [inputLocation, setInputLocation] = useRecoveryField(recovery, "inputLocation");
  const [inputDescription, setInputDescription] = useRecoveryField(recovery, "inputDescription");
  const [linkInputValue, setLinkInputValue] = useRecoveryField(recovery, "linkInputValue");
  const [messages, setMessages] = useRecoveryField(recovery, "messages");
  const [inputMessage, setInputMessage] = useRecoveryField(recovery, "inputMessage");
  const [pendingAttachments, setPendingAttachments] = useRecoveryField(recovery, "pendingAttachments");
  const [pendingReferences, setPendingReferences] = useRecoveryField(recovery, "pendingReferences");

  const [pageMotion, setPageMotion] = useState<"forward" | "back" | "none">("none");
  const [rightPaneOpen, setRightPaneOpen] = useState(true);
  const [setupSummaryOpen, setSetupSummaryOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<"material" | "result">("material");
  const [isJobSpecFolded, setIsJobSpecFolded] = useState(false);

  const chatImageInputRef = useRef<HTMLInputElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const chatThreadRef = useRef<HTMLDivElement>(null);
  const chatComposerRef = useRef<HTMLTextAreaElement>(null);
  const composerDeckRef = useRef<HTMLDivElement>(null);
  const leaveJobConversationRef = useRef<() => void>(() => {});
  const setMatchErrorProxyRef = useRef<(msg: string) => void>(() => {});

  function showLeftPage(next: "jd" | "chat") {
    if (next === leftViewMode) return;
    setPageMotion(next === "chat" ? "forward" : "back");
    setLeftViewMode(next);
  }

  const split = useAdvisorSplitPane(isSetupMode);
  const documentKey = careerTaskConfig?.workspaceKey;
  const jobKey = useMemo(() => advisorJobKey(currentJob), [currentJob]);
  const matchKey = useMemo(() => advisorMatchKey(currentJob, resume, documentKey, personalStatements), [currentJob, resume, documentKey, personalStatements]);
  const liveContext = useRef({ jobKey, matchKey, mounted: true });
  useLayoutEffect(() => {
    liveContext.current = { jobKey, matchKey, mounted: true };
    return () => { liveContext.current.mounted = false; };
  }, [jobKey, matchKey, active]);
  const matchState = (matchKey ? recovery.value.matches[matchKey] : undefined) ?? emptyAdvisorMatch;

  const nav = useAdvisorInterviewAndNavigation({
    workspaceKey,
    agentWorkspaceKey: agent?.workspaceKey,
    onActivate,
    navigationRequest,
    recovery,
    sidebar,
    isSetupMode,
    currentJob,
    inputTitle,
    inputCompany,
    inputSalary,
    inputLocation,
    inputDescription,
    sourceUrl,
    sourcePlatform,
    resume,
    personalStatements,
    matchKey,
    liveContext,
    onInterviewError: (msg) => setMatchErrorProxyRef.current(msg),
    t,
  });

  const speech = useAgentSpeech(`advisor:${privateKey(workspaceKey)}`, active && !nav.showCareerCoach && nav.taskView !== "handoff" && !nav.showCareerTask);
  const jobPaneActive = active && !nav.showCareerCoach && !nav.showCareerTask && nav.taskView === "job" && !nav.interviewRecovery.value.open;

  const intake = useAdvisorJobIntake({
    workspaceKey,
    agentWorkspaceKey: agent?.workspaceKey,
    browserReadingAvailable,
    jobPaneActive,
    recoveryValue: recovery.value,
    saveAdvisor,
    linkInputValue,
    setLinkInputValue,
    taskRuntime,
    showLeftPage,
    setMobilePane,
    leaveJobConversation: () => leaveJobConversationRef.current(),
    t,
  });
  const { isExtractingLink, handleExtractLink, cancelIntake } = intake;

  const matching = useAdvisorMatching({
    active,
    workspaceKey,
    agentWorkspaceKey: agent?.workspaceKey,
    documentKey,
    job,
    currentJob,
    resume,
    personalStatements,
    llmConfig,
    matchKey,
    matchState,
    saveAdvisor,
    taskRuntime,
    chatRouting,
    sourceResumeId: careerTaskConfig?.sourceResumeId,
    onApplyToResume,
    t,
  });
  setMatchErrorProxyRef.current = matching.setErrorNotice;

  const scopedThreads = useMemo(
    () => (recovery.value.threads ?? []).filter((th) => th.scopeTag === jobKey),
    [recovery.value.threads, jobKey],
  );
  const startNewThreadProxyRef = useRef<() => void>(() => {});

  const imageCapability = getModelImageCapability(llmConfig);
  const chat = useAdvisorChatSession({
    workspaceKey,
    agentWorkspaceKey: agent?.workspaceKey,
    activeThreadId: recovery.value.activeThreadId,
    onStartNewThread: () => startNewThreadProxyRef.current(),
    jobKey,
    currentJob,
    llmConfig,
    sendChat,
    taskRuntime,
    chatRouting,
    imageCapability,
    resumeEditContext,
    onApplyResumeProposal,
    hasCareerTaskConfig: Boolean(careerTaskConfig),
    openCareerTask: nav.openCareerTask,
    onOpenJobSearch,
    leftViewMode,
    showLeftPage,
    setRightPaneOpen,
    liveContext,
    messages,
    setMessages,
    inputMessage,
    setInputMessage,
    pendingAttachments,
    setPendingAttachments,
    pendingReferences,
    setPendingReferences,
    setPendingChatId: (id) => recovery.field("pendingChatId", id),
    chatComposerRef,
    composerDeckRef,
    chatEndRef,
    chatGptClient,
    acpClient,
    nativeAccountsClient,
    t,
  });
  const { handleSendMessage, leaveJobConversation, setChatNotice } = chat;
  leaveJobConversationRef.current = leaveJobConversation;
  const handleStartNewThread = (resumeSharing?: boolean) => {
    if (chat.chatLoading) return;
    const scopeTag = liveContext.current.jobKey;
    leaveJobConversation();
    saveAdvisor((state) => ({
      ...state,
      ...archiveAndStartNewThread({
        currentThreadId: state.activeThreadId,
        scopeTag,
        messages: state.messages,
        inputMessage: state.inputMessage,
        pendingReferences: state.pendingReferences,
        pendingAttachments: state.pendingAttachments,
        threads: state.threads ?? [],
        preserveDraft: true,
        continueLastUserText: resumeSharing === true,
        fallbackTitle: t("顾问对话", "Advisor chat"),
      }),
      pendingChatId: undefined,
    }));
    if (resumeSharing !== undefined) chat.setShareResumeForEditing(resumeSharing);
    setChatNotice(
      resumeSharing === true ? t(
        "已为本次简历授权开启新对话。请核对输入框里的请求后发送。",
        "Resume access is ready in a fresh chat. Review the request in the composer and send it.",
      ) : resumeSharing === false ? t(
        "已撤销简历授权并开启干净新对话（含简历记录的原会话已保留在上方「会话」列表）。",
        "Resume access revoked in a fresh chat (the earlier resume-shared thread is archived in Threads).",
      ) : t(
        "已开启新对话（原会话已保留在上方「会话」列表，当前草稿保留，模型上下文干净且拥有独立会话护栏）。",
        "Started a new chat (previous thread archived in Threads; clean context & fresh session guard, draft kept).",
      ),
    );
    queueMicrotask(() => chatComposerRef.current?.focus());
  };
  startNewThreadProxyRef.current = () => handleStartNewThread();
  const handleToggleResumeSharing = () => {
    if (chat.chatLoading) return;
    const next = !chat.shareResumeForEditing;
    if (next) {
      chat.setShareResumeForEditing(true);
      if (messages.length) {
        setChatNotice(
          t(
            "已在本对话授权读取脱敏简历字段，可直接继续提问，无需重开对话。",
            "Redacted resume fields are now shared in this conversation. Continue right here.",
          ),
        );
      }
      return;
    }
    if (messages.length) handleStartNewThread(false);
    else chat.setShareResumeForEditing(false);
  };

  const handleSelectThread = (threadId: string) => {
    if (chat.chatLoading) return;
    const scopeTag = liveContext.current.jobKey;
    leaveJobConversation();
    saveAdvisor((state) => {
      const next = selectArchivedThread({
        targetThreadId: threadId,
        currentThreadId: state.activeThreadId,
        scopeTag,
        messages: state.messages,
        inputMessage: state.inputMessage,
        pendingReferences: state.pendingReferences,
        pendingAttachments: state.pendingAttachments,
        threads: state.threads ?? [],
        fallbackTitle: t("顾问对话", "Advisor chat"),
      });
      return next ? { ...state, ...next, pendingChatId: undefined } : state;
    });
    setChatNotice("");
    queueMicrotask(() => chatComposerRef.current?.focus());
  };

  const handleDeleteThread = (threadId: string) => {
    const scopeTag = liveContext.current.jobKey;
    saveAdvisor((state) => ({
      ...state,
      threads: removeArchivedThread(state.threads ?? [], threadId, scopeTag),
    }));
  };

  const autoSpeech = useSessionAutoSpeech(messages, speech, active && !nav.showCareerCoach && nav.taskView !== "handoff" && !nav.showCareerTask, `${workspaceKey}:${jobKey}`);
  const onReferenceConsumedRef = useRef(onReferenceConsumed);
  useEffect(() => { onReferenceConsumedRef.current = onReferenceConsumed; }, [onReferenceConsumed]);
  useEffect(() => {
    if (!initialReference) return;
    setPendingReferences((previous) => [...previous.filter((entry) => entry.text !== initialReference.text), initialReference]);
    onReferenceConsumedRef.current?.();
  }, [initialReference, setPendingReferences]);

  const initialJobSeed = useRef(recovery.value.jobSeed);
  const previousJobProp = useRef<DrawerJobContext | null | undefined>(undefined);
  const nextJobKey = useMemo(() => advisorJobKey(job), [job]);
  useLayoutEffect(() => {
    const previous = previousJobProp.current;
    previousJobProp.current = job;
    if (!job || previous === job) return;
    // The last incoming seed can outlive a manually changed target in recovery.
    // A deliberate job handoff wins, while a passive reopen keeps the manual target.
    const explicitSwitch = navigationRequest?.view === "job" && nextJobKey !== liveContext.current.jobKey;
    if (previous === undefined && !explicitSwitch && advisorJobKey(initialJobSeed.current) === nextJobKey) return;
    cancelIntake();
    if (nextJobKey !== liveContext.current.jobKey) {
      leaveJobConversation();
      nav.saveInterviewField("open", false);
      setLeftViewMode("chat");
    }
    saveAdvisor((state) => switchAdvisorJob(state, job));
    matching.setActiveDiffProposalId(null);
    matching.setShowGapsSummary(false);
    matching.setProposalFilter("all");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job, nextJobKey, saveAdvisor, nav.saveInterviewField]);

  const handleSubmitJobSetup = () => {
    if (!inputDescription.trim() || matching.loading) return;
    if (isJdLinkOnly(inputDescription)) {
      intake.setIsLinkInputOpen(true);
      setLinkInputValue(inputDescription);
      void handleExtractLink(inputDescription);
      return;
    }
    const newJob: DrawerJobContext = {
      title: inputTitle.trim() || t("目标职位", "Target Position"),
      company: inputCompany.trim() || t("目标企业", "Target Company"),
      salary: inputSalary.trim() || undefined,
      location: inputLocation.trim() || undefined,
      description: inputDescription.trim(),
      sourceUrl,
      sourcePlatform,
    };
    cancelIntake();
    if (advisorJobKey(newJob) !== jobKey) leaveJobConversation();
    saveAdvisor((previous) => ({
      ...switchAdvisorConversation(previous, newJob),
      ...advisorJobDraft(newJob),
      currentJob: newJob,
      globalAdvisorMode: false,
      beforeBrowserImport: previous.beforeBrowserImport,
    }));
    void matching.runMatching(newJob);
  };

  const handleCancelJobEdit = () => {
    cancelIntake();
    saveAdvisor((previous) => ({
      ...previous,
      ...advisorJobDraft(previous.currentJob),
      globalAdvisorMode: !previous.currentJob?.description && (previous.messages.length > 0 || previous.pendingReferences.length > 0),
      beforeBrowserImport: previous.beforeBrowserImport,
    }));
    intake.setIsLinkInputOpen(false);
  };

  const evidencePanel = evidenceWorkspace && nav.careerCoachJob && nav.linkableRequirements.size > 0
    ? <RequirementEvidencePanel job={nav.careerCoachJob} workspace={evidenceWorkspace} onTrain={nav.linkRequirement} />
    : null;

  const showStrategyCanvasInRightPane =
    Boolean(chat.activeStrategyBriefing) &&
    !chat.strategyCanvasDismissed &&
    (isGlobalAdvisorActive || Boolean(chat.selectedBriefing) || !currentJob?.description);
  const showRightPane = showStrategyCanvasInRightPane ? true : isGlobalAdvisorActive ? false : isSetupMode ? setupSummaryOpen : rightPaneOpen;
  const hasUnassignedDraft = Boolean(currentJob && recovery.value.jobDrafts[advisorJobKey(null)]);
  const activeEffort =
    taskRuntime.runtime.kind === "antigravity" || taskRuntime.runtime.kind === "native"
      ? taskRuntime.runtime.effort
      : taskRuntime.runtime.kind === "model"
        ? taskRuntime.runtime.modelSettings.reasoningEffort
        : undefined;

  const careerCoachPanel = (nav.showCareerCoach || nav.careerCoachInitialized) && (
    <KeepAliveSlot active={nav.showCareerCoach && !nav.showCareerTask} className="career-coach-shell" style={{ display: nav.showCareerCoach && !nav.showCareerTask ? undefined : "none" }}>
      <Suspense fallback={<div className="studio-loading" role="status">{t("正在加载职业教练…", "Loading career coach…")}</div>}>
        <CareerCoachWorkspace
          embedded
          onOpenResume={onNavigateToResume}
          key={workspaceKey}
          modeRequest={nav.coachRequest}
          onModeChange={(mode) => { if (nav.showCareerCoach) nav.setTaskView(mode === "resume" ? "resume" : mode === "analysis" ? "career" : mode === "plan" || mode === "review" ? "learning" : "practice"); }}
          workspaceKey={workspaceKey}
          job={nav.careerCoachJob}
          resumeEditContext={resumeEditContext}
          llmConfig={llmConfig}
          onOpenConfig={onOpenConfig}
          onApplyResumeProposal={onApplyResumeProposal}
        />
      </Suspense>
    </KeepAliveSlot>
  );

  if (active === false) {
    return <div className="advisor-workspace" hidden aria-hidden="true"><div hidden style={{ display: "none" }}>{careerCoachPanel}</div></div>;
  }

  const navJobTitle = (() => {
    if (!currentJob) return undefined;
    const parts = [currentJob.company?.trim(), currentJob.title?.trim()].filter((v): v is string => Boolean(v && v.length > 1));
    if (!parts.length && !currentJob.description?.trim()) return undefined;
    return parts.length ? [...new Set(parts)].join(" · ") : (currentJob.title?.trim() || currentJob.company?.trim() || undefined);
  })();

  const jdTextarea = (
    <textarea
      value={inputDescription}
      onChange={(e) => { cancelIntake(); setInputDescription(e.target.value); }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          handleSubmitJobSetup();
        }
      }}
      aria-label={t("岗位链接或 JD 原文", "Job link or description")}
      rows={4}
      placeholder={t("请在此粘贴招聘 JD 的职责描述、任职要求与福利待遇…（按 ⌘+Enter 快速开始分析）", "Paste job description, requirements and responsibilities here… (⌘+Enter to submit)")}
      className="advisor-jd-textarea"
    />
  );

  const linkTextarea = (
    <textarea
      rows={2}
      value={linkInputValue}
      onChange={(e) => { cancelIntake(); setLinkInputValue(e.target.value); }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === "Enter" && !e.shiftKey && !isExtractingLink) {
          e.preventDefault();
          void handleExtractLink();
        }
      }}
      placeholder={t("粘贴 BOSS直聘 / 猎聘 / 51JOB / LinkedIn 岗位链接，或微信/APP分享的完整文字...", "Paste job link or share message...")}
      className="advisor-link-textarea"
    />
  );

  const composerTextarea = (
    <textarea
      ref={chatComposerRef}
      rows={2}
      value={inputMessage}
      onChange={(e) => setInputMessage(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === "Enter" && !e.shiftKey && !chat.chatLoading) {
          e.preventDefault();
          void handleSendMessage();
        }
      }}
      placeholder={chat.chatLoading?t("可继续输入下一轮草稿…（Enter 换行）","Draft the next message… (Enter for a new line)"):t("向 AI 顾问提问（例如：这条经历里，读者能看出哪一步是我做的吗？）…", "Ask the copilot (e.g. can a reader tell what I personally delivered here?)…")}
      className={`agent-chat-textarea w-full px-2 py-1 text-xs sm:text-[13px] font-sans outline-none resize-none ${isDark ? "text-[var(--ui-text,#edeef4)] placeholder:text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-900 placeholder:text-slate-400"}`}
    />
  );

  const returnToAtlas = nav.taskView === "job" && !nav.showCareerCoach && job && nextJobKey === jobKey
    ? onBackToAtlas : undefined;
  return (
    <div className="advisor-workspace">
      {nav.interviewRecovery.value.open && nav.interviewRecovery.value.selection && (
        <Suspense fallback={<div className="studio-loading" role="status">{t("正在加载模拟面试…", "Loading interview practice…")}</div>}>
          <MockInterviewPanel key={privateKey(nav.interviewRecovery.value.selection.id)} workspaceKey={nav.interviewWorkspaceKey} selection={nav.interviewRecovery.value.selection} resume={resume} personalStatements={personalStatements} llmConfig={llmConfig} blockingError={nav.interviewRecovery.error} onClose={() => nav.interviewRecovery.field("open", false)} onOpenConfig={onOpenConfig} onPracticeFromAnswer={onPracticeFromInterviewAnswer} />
        </Suspense>
      )}
      <div hidden={nav.interviewRecovery.value.open} style={{ display: nav.interviewRecovery.value.open ? "none" : "contents" }}>
        {nav.interviewRecovery.error && <WorkspaceRecoveryNotice {...nav.interviewRecovery} />}
        {recovery.error && <WorkspaceRecoveryNotice {...recovery} />}
        <AgentTaskNavigation onOpenArea={onOpenArea} onTailor={careerTaskConfig ? () => nav.openCareerTask() : undefined} tailoring={sidebar ? sidebar.open && sidebar.conversation === "task" : nav.showCareerTask}
          onBack={returnToAtlas ?? onNavigateToResume} backLabel={returnToAtlas ? t("返回岗位地图", "Back to job map") : undefined}
          onEdit={currentJob?.description && !isEditingJob ? () => { setIsEditingJob(true); showLeftPage("jd"); } : undefined} needsConfig={!llmConfig.apiKey?.trim() && llmConfig.provider !== "ollama"} onConfig={onOpenConfig} active={nav.showCareerCoach ? (nav.taskView === "job" ? "career" : nav.taskView) : nav.taskView} onSelect={nav.selectTask} modeLabel={isGlobalAdvisorActive ? t("全局求职顾问 · 无需绑定单个 JD", "Global Advisor · No JD bound") : undefined} jobTitle={navJobTitle} />

        <GitCheckpointWorktree />
        {nav.taskView === "job" && !nav.showCareerTask && (browserJob || beforeBrowserImport || hasUnassignedDraft) && (
          <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs" aria-live="polite">
            {browserJob && <><span>{t("浏览器推送", "From browser")} · {browserJob.company} · {browserJob.title}</span><button type="button" className="studio-button" onClick={intake.importBrowserJob}>{t("导入岗位", "Import job")}</button></>}
            {beforeBrowserImport && <button type="button" className="studio-button" onClick={intake.restoreBrowserDraft}>{t("恢复导入前草稿", "Restore pre-import draft")}</button>}
            {hasUnassignedDraft && <button type="button" className="studio-button" onClick={intake.restoreUnassignedDraft}>{t("恢复未关联草稿", "Return to unassigned draft")}</button>}
          </div>
        )}
        {nav.interviewRecovery.value.selection && <button type="button" className="studio-button" onClick={() => nav.interviewRecovery.field("open", true)}>{t("回到对练会话", "Return to interview practice")}</button>}
        {nav.defenseOptions.length > 0 && !nav.showCareerCoach && (
          <details className="mock-interview-topics">
            <summary>{t("面试攻防 · 选择题目开始对练", "Interview practice · Choose a question")}</summary>
            <MockInterviewModePicker value={nav.interviewMode} onChange={nav.setInterviewMode} />
            {nav.defenseOptions.map((defense) => (
              <article key={defense.id}>
                <strong>{defense.targetTopic}</strong>
                <p>{defense.question}</p>
                <button type="button" disabled={Boolean(nav.interviewRecovery.error)} onClick={() => void nav.startDefense(defense)}>{t("与 AI 顾问对练这道题", "Practice this question with the AI advisor")}</button>
              </article>
            ))}
          </details>
        )}
        <div hidden={nav.showCareerTask} style={{ display: nav.showCareerTask ? "none" : "contents" }}>{careerCoachPanel}</div>
        {careerTaskConfig && nav.showCareerTask && (
          <Suspense fallback={<div className="studio-loading" role="status">{t("正在加载职业任务…", "Loading career task…")}</div>}>
            <CareerTaskPanel {...careerTaskConfig} job={nav.careerCoachJob ?? undefined} resumeFields={resumeEditContext} llmConfig={llmConfig} initialObjective={nav.taskObjective} />
          </Suspense>
        )}
        {(nav.handoffInitialized || nav.taskView === "handoff") && (
          <KeepAliveSlot active={nav.taskView === "handoff" && !nav.showCareerTask} style={{ display: nav.taskView === "handoff" && !nav.showCareerTask ? "flex" : "none", flex: 1, minHeight: 0 }}>
            <AgentExternalHandoff workspaceKey={workspaceKey} job={currentJob} />
          </KeepAliveSlot>
        )}

        <section style={{ display: nav.showCareerTask || nav.showCareerCoach || nav.taskView === "handoff" ? "none" : undefined }} className={`advisor-job-panel w-full h-full flex flex-col min-h-0 overflow-hidden font-sans transition-colors duration-200 ${isDark ? "bg-[var(--ui-canvas,#1a1a1f)] text-[var(--ui-text,#edeef4)]" : "bg-slate-100/90 text-slate-900"}`}>
          {showRightPane && (
            <nav className="advisor-pane-switch" aria-label={t("内容视图", "Content view")}>
              <button type="button" aria-pressed={mobilePane === "material"} onClick={() => setMobilePane("material")}>{t("材料与对话", "Materials & chat")}</button>
              <button type="button" aria-pressed={mobilePane === "result"} onClick={() => setMobilePane("result")}>{isSetupMode ? t("来源与摘要", "Source & summary") : t("分析结果", "Analysis results")}</button>
            </nav>
          )}
          <div ref={split.splitContainerRef} data-pane={mobilePane} data-dual={showRightPane} data-setup-single={isSetupMode && !showRightPane ? "true" : undefined} style={{ "--advisor-left": `${split.displaySplitPercent}%` } as React.CSSProperties} className={`advisor-panes flex-1 w-full min-h-0 p-4 md:p-5 flex flex-col lg:flex-row gap-0 overflow-hidden relative ${split.isDraggingSplitter ? "select-none cursor-col-resize" : ""}`}>
            <div style={{ width: typeof window !== "undefined" && window.innerWidth >= 1024 && showRightPane ? `calc(${split.splitPercent}% - 8px)` : "100%" }} className={`flex-1 lg:flex-none flex flex-col min-h-0 min-w-[340px] rounded-3xl border shadow-md overflow-hidden ${split.isDraggingSplitter ? "" : "transition-[width] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"} ${isDark ? "bg-[var(--ui-surface,#27282f)] border-[var(--ui-border,#484b58)] shadow-xl" : "bg-white border-slate-200/90 shadow-sm"}`}>
              {isSetupMode ? (
                <AdvisorJobSetupPane
                  isDark={isDark} t={t} isEditingJob={isEditingJob} currentJob={currentJob} resume={resume} personalStatements={personalStatements}
                  hasMessagesOrRefs={messages.length > 0 || pendingReferences.length > 0}
                  inputTitle={inputTitle} inputCompany={inputCompany} inputSalary={inputSalary} inputLocation={inputLocation} inputDescription={inputDescription}
                  sourcePlatform={sourcePlatform} sourceUrl={sourceUrl} linkInputValue={linkInputValue} isLinkInputOpen={intake.isLinkInputOpen}
                  isExtractingLink={isExtractingLink} extractingStepMessage={intake.extractingStepMessage} intakeTask={intake.intakeTask}
                  intakeResumeConsent={intake.intakeResumeConsent} taskRuntimeLabel={taskRuntime.label} linkError={intake.linkError}
                  linkSuccessNotice={intake.linkSuccessNotice} browserReadingAvailable={browserReadingAvailable} setupSummaryOpen={setupSummaryOpen}
                  loading={matching.loading} evidencePanel={evidencePanel} jdTextarea={jdTextarea} linkTextarea={linkTextarea}
                  onEnterGlobalAdvisor={() => { cancelIntake(); setIsEditingJob(false); setGlobalAdvisorMode(true); setLeftViewMode("chat"); queueMicrotask(() => chatComposerRef.current?.focus()); }}
                  onCancelJobEdit={handleCancelJobEdit} onSelectTask={nav.selectTask}
                  onLoadQuickSample={() => {
                    setInputTitle(t("高级全栈 / AI 应用工程师", "Senior Full-Stack / AI Engineer"));
                    setInputCompany(t("示例研发团队", "Sample Engineering Team"));
                    setInputDescription(t("岗位职责：\n1. 负责核心 Web 工作台架构设计与前端工程化交付，优化高密度交互体验；\n2. 设计并落地 AI Agent 协同工作流，保障上下文事实保真与低延迟响应；\n3. 与产品及设计团队协作，建立高质感组件体系与自动化验证链路。\n\n任职要求：\n1. 3 年以上 TypeScript / React 全栈或大型前端工程实践；\n2. 熟悉状态管理、性能优化与可访问性标准，注重代码可维护性；\n3. 有 AI 产品落地、数据可视化或桌面端/Electron 经验者优先。", "Responsibilities:\n1. Architect core web workbench and design system with responsive high-craft interactions.\n2. Build grounded AI Agent workflows with strict factual verification.\n3. Partner with product and design on automated testing and performance.\n\nQualifications:\n1. 3+ years of TypeScript / React engineering experience.\n2. Strong foundation in state management, performance, and accessibility.\n3. Experience with AI applications, data visualization, or Electron preferred."));
                  }}
                  onChangeTitle={(v) => { cancelIntake(); setInputTitle(v); }} onChangeCompany={(v) => { cancelIntake(); setInputCompany(v); }}
                  onChangeSalary={(v) => { cancelIntake(); setInputSalary(v); }} onChangeLocation={(v) => { cancelIntake(); setInputLocation(v); }}
                  onAutoExtractFromDescription={() => { setLinkInputValue(inputDescription); intake.setIsLinkInputOpen(true); void handleExtractLink(inputDescription); }}
                  onToggleSetupSummary={() => { setSetupSummaryOpen(!setupSummaryOpen); setMobilePane(setupSummaryOpen ? "material" : "result"); }}
                  onPasteClipboard={() => void intake.handlePasteClipboard()} onExtractLink={(ov, fm, am) => void handleExtractLink(ov, fm, am)}
                  onToggleIntakeResumeConsent={intake.setIntakeResumeConsent} onResumeMetadata={() => void intake.resumeMetadata()}
                  onPauseMetadataTask={intake.pauseMetadataTask} onPasteClipboardAndExtract={() => void intake.handlePasteClipboardAndExtract()}
                  onSubmitJobSetup={handleSubmitJobSetup}
                />
              ) : (
                <AdvisorChatPane
                  isDark={isDark} t={t} isGlobalAdvisorActive={isGlobalAdvisorActive} leftViewMode={leftViewMode} pageMotion={pageMotion}
                  evidencePanel={evidencePanel} currentJob={currentJob} currentJobView={currentJobView} resume={resume}
                  structuredJd={matching.structuredJd} proposals={matching.proposals} displayResponsibilities={matching.displayResponsibilities}
                  displayQualifications={matching.displayQualifications} isJobSpecFolded={isJobSpecFolded} onToggleFold={() => setIsJobSpecFolded(!isJobSpecFolded)}
                  copiedId={chat.copiedId} onCopy={chat.handleCopy} autoSpeechEnabled={autoSpeech.enabled} onToggleAutoSpeech={autoSpeech.toggle}
                  resumeEditContext={resumeEditContext} shareResumeForEditing={chat.shareResumeForEditing} onToggleShareResume={handleToggleResumeSharing}
                  onOpenJobSetupFromGlobal={() => { setGlobalAdvisorMode(false); if (recovery.value.messages.length > 0 || recovery.value.pendingReferences.length > 0) setIsEditingJob(true); }}
                  onOpenJobEdit={() => { setIsEditingJob(true); showLeftPage("jd"); }} onSaveOpportunity={onSaveOpportunity} onShowLeftPage={showLeftPage}
                  messagesCount={messages.length} visibleMessages={chat.visibleMessages} hiddenMessageCount={chat.hiddenMessageCount}
                  precedingMessage={messages[chat.hiddenMessageCount - 1]}
                  onShowMoreMessages={chat.showMoreMessages} lastAssistantMessageId={chat.lastAssistantMessageId} chatLoading={chat.chatLoading}
                  postRunSummaries={chat.postRunSummaries} speech={speech} resumeProposalStates={chat.resumeProposalStates}
                  submittedClarifications={chat.submittedClarifications} resumeShareRequestStates={chat.resumeShareRequestStates} chatRowCallbacksRef={chat.chatRowCallbacksRef} liveExecutionState={chat.liveExecutionState}
                  taskRuntimeLabel={taskRuntime.label} activeEffort={activeEffort} chatNotice={chat.chatNotice} pendingChatId={recovery.value.pendingChatId}
                  chatEndRef={chatEndRef} chatThreadRef={chatThreadRef} onOpenJobSearch={onOpenJobSearch}
                  quoteSelection={<ChatQuoteSelection key={recovery.value.activeThreadId ?? "legacy-quote"} threadRef={chatThreadRef}
                    composerRef={chatComposerRef} references={pendingReferences} setReferences={setPendingReferences} t={t} />}
                  annotationSummary={pendingReferences.some(reference => reference.type === "assistant_text") && (
                    <ChatAnnotations key={recovery.value.activeThreadId} references={pendingReferences} setReferences={setPendingReferences} t={t} />
                  )}
                  onInsertGuidePrompt={(text) => { setInputMessage((cur) => (cur.trim() ? `${cur.trim()}\n\n${text}` : text)); chatComposerRef.current?.focus(); }}
                  onSendMessage={handleSendMessage} composerDeckRef={composerDeckRef} chatImageInputRef={chatImageInputRef}
                  onChatImageSelection={(ev) => { void chat.handleChatImageSelection(ev); }} composerTextarea={composerTextarea} investigation={chat.investigation}
                  inputMessage={inputMessage} pendingReferences={pendingReferences} pendingAttachments={pendingAttachments}
                  onRemoveReference={(idx) => setPendingReferences((prev) => prev.filter((_, i) => i !== idx))}
                  onRemoveAttachment={(idx) => setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))}
                  attachmentError={chat.attachmentError} imageCapability={imageCapability} readingChatImages={chat.readingChatImages}
                  llmConfig={llmConfig} chatGptClient={chatGptClient} acpClient={acpClient} nativeAccountsClient={nativeAccountsClient}
                  onOpenConfig={onOpenConfig} onStopChat={chat.handleStopChat}
                  activeThreadId={recovery.value.activeThreadId}
                  threads={scopedThreads}
                  onStartNewThread={() => handleStartNewThread()}
                  onSelectThread={handleSelectThread}
                  onDeleteThread={handleDeleteThread}
                />
              )}
            </div>

            <AdvisorRightPane
              key={JSON.stringify([jobKey, recovery.value.activeThreadId])}
              isDark={isDark} t={t} isSetupMode={isSetupMode} isEditingJob={isEditingJob} isGlobalAdvisorActive={isGlobalAdvisorActive}
              showRightPane={showRightPane} showStrategyCanvasInRightPane={showStrategyCanvasInRightPane}
              activeStrategyBriefing={chat.activeStrategyBriefing} copiedId={chat.copiedId} onCopy={chat.handleCopy}
              onCloseBriefing={() => { chat.setSelectedBriefing(null); chat.setStrategyCanvasDismissed(true); }}
              onReopenRightPane={() => { if (chat.activeStrategyBriefing) chat.setStrategyCanvasDismissed(false); setRightPaneOpen(true); }}
              onHideRightPane={() => setRightPaneOpen(false)} onOpenJobSearch={onOpenJobSearch} onNavigateToResume={onNavigateToResume}
              onSendFollowUp={handleSendMessage} chatLoading={chat.chatLoading} split={split}
              currentJob={currentJob} currentJobView={currentJobView} inputTitle={inputTitle} inputCompany={inputCompany}
              inputSalary={inputSalary} inputLocation={inputLocation} inputDescription={inputDescription} sampleJobs={intake.sampleJobs}
              onCancelJobEdit={handleCancelJobEdit} onLoadSampleJob={intake.loadSampleJob} matching={matching} matchKey={matchKey}
              personalStatements={personalStatements} onEditJob={() => setIsEditingJob(true)}
              onAskGap={(jdItem) => { if (leftViewMode === "jd") showLeftPage("chat"); void handleSendMessage(`针对这个岗位的缺口项“${jdItem}”，帮我制定一套高情商的面试应答与能力迁移策略`); }}
              linkableRequirements={nav.linkableRequirements} onLinkRequirement={nav.linkRequirement}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
