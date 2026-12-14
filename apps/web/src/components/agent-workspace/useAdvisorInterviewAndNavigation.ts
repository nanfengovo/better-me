import type { z } from "zod";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  alignJdWithResume,
  decomposeJdText,
  type InterviewDefenseStrategy,
  type PersonalStatement,
  type ProjectedResume,
} from "@better-me/core";
import {
  careerJobSnapshotVersion,
  careerTrainingRequirements,
  MOCK_INTERVIEW_DEFAULT_MODE,
  mockInterviewModeIdentity,
  type MockInterviewMode,
} from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { isJdLinkOnly } from "../../lib/jd-import";
import type { DrawerJobContext } from "../JdMatchDrawer";
import type { TrainingRequirementSelection } from "../CareerTrainingPanel";
import type { AgentTaskView } from "../AgentTaskNavigation";
import type { CoachMode } from "../../lib/career-coach/types";
import { useRecoveryField, useWorkspaceRecovery } from "../../lib/use-workspace-recovery";
import type { AdvisorRecoverySchema } from "../../lib/advisor-recovery";

type AdvisorRecovery = z.infer<typeof AdvisorRecoverySchema>;
import { jdMatchResumeMaterial } from "../../services/jd-match-task-client";
import { prepareSavedJob } from "../../lib/job-journey";
import { emitShellEvent } from "../../lib/shell-bus";
import {
  createInterviewSelection,
  isInterviewSelectionCurrent,
  InterviewLaunchSchema,
  InterviewWorkspaceStateSchema,
  interviewLaunchEvent,
} from "../../lib/mock-interview-launch";
import type { useAgentSidebar } from "../AgentSidebar";

export interface UseAdvisorInterviewAndNavigationArgs {
  workspaceKey: string;
  agentWorkspaceKey?: string;
  onActivate?: () => void;
  navigationRequest?: { view: AgentTaskView; id: number; trainingRequirement?: TrainingRequirementSelection };
  recovery: ReturnType<typeof useWorkspaceRecovery<AdvisorRecovery>>;
  sidebar: ReturnType<typeof useAgentSidebar>;
  isSetupMode: boolean;
  currentJob: DrawerJobContext | null;
  inputTitle: string;
  inputCompany: string;
  inputSalary: string;
  inputLocation: string;
  inputDescription: string;
  sourceUrl?: string;
  sourcePlatform?: string;
  resume: ProjectedResume | null;
  personalStatements?: readonly PersonalStatement[];
  matchKey: string | undefined;
  liveContext: RefObject<{ jobKey: string; matchKey: string | undefined; mounted: boolean }>;
  onInterviewError: (msg: string) => void;
  t: UiTranslator;
}

export function useAdvisorInterviewAndNavigation({
  workspaceKey,
  agentWorkspaceKey,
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
  onInterviewError,
  t,
}: UseAdvisorInterviewAndNavigationArgs) {
  const interviewWorkspaceKey = agentWorkspaceKey ?? workspaceKey;
  const interviewRecovery = useWorkspaceRecovery(`interview-index:${interviewWorkspaceKey}`, InterviewWorkspaceStateSchema, () => ({ open: false }));
  const { set: saveInterview, field: saveInterviewField, error: interviewStorageError } = interviewRecovery;
  const { set: saveAdvisor } = recovery;

  const [showCareerCoach, setShowCareerCoach] = useRecoveryField(recovery, "showCareerCoach");
  const [showCareerTask, setShowCareerTask] = useState(false);
  const [taskObjective, setTaskObjective] = useState<string>();
  const [interviewMode, setInterviewMode] = useState<MockInterviewMode>(MOCK_INTERVIEW_DEFAULT_MODE);
  const [taskView, setTaskView] = useRecoveryField(recovery, "taskView");
  const [coachRequest, setCoachRequest] = useState<{ mode: CoachMode; id: number; trainingRequirement?: TrainingRequirementSelection }>();

  function selectTask(view: AgentTaskView, trainingRequirement?: TrainingRequirementSelection) {
    if (interviewRecovery.value.open) interviewRecovery.field("open", false);
    setShowCareerTask(false);
    const mode: CoachMode | undefined =
      view === "resume" ? "resume" : view === "career" ? "analysis" : view === "learning" ? "plan" : view === "practice" ? "interview" : undefined;
    const nextShowCoach = Boolean(mode);
    saveAdvisor((prev) => (prev.taskView === view && prev.showCareerCoach === nextShowCoach ? prev : { ...prev, taskView: view, showCareerCoach: nextShowCoach }));
    if (mode) setCoachRequest((previous) => ({ mode, id: (previous?.id ?? 0) + 1, trainingRequirement }));
  }

  const selectTaskRef = useRef(selectTask);
  selectTaskRef.current = selectTask;
  useEffect(() => {
    if (navigationRequest) selectTaskRef.current(navigationRequest.view, navigationRequest.trainingRequirement);
  }, [navigationRequest]);

  const [careerCoachInitialized, setCareerCoachInitialized] = useState(showCareerCoach);
  const [handoffInitialized, setHandoffInitialized] = useState(taskView === "handoff");
  useEffect(() => { if (showCareerCoach) setCareerCoachInitialized(true); }, [showCareerCoach]);
  useEffect(() => { if (taskView === "handoff") setHandoffInitialized(true); }, [taskView]);
  useEffect(() => {
    const open = () => {
      setTaskView("career");
      setShowCareerCoach(true);
    };
    window.addEventListener("betterme:open-growth", open);
    return () => window.removeEventListener("betterme:open-growth", open);
  }, [setTaskView, setShowCareerCoach]);

  const careerCoachJob = useMemo<DrawerJobContext | null>(() => {
    if (!isSetupMode) return currentJob;
    const description = inputDescription.trim();
    if (!description || isJdLinkOnly(description)) return null;
    return {
      title: inputTitle.trim() || t("目标职位", "Target Position"),
      company: inputCompany.trim() || t("目标企业", "Target Company"),
      description,
      salary: inputSalary.trim() || undefined,
      location: inputLocation.trim() || undefined,
      sourceUrl,
      sourcePlatform,
    };
  }, [currentJob, isSetupMode, inputDescription, inputTitle, inputCompany, inputSalary, inputLocation, sourceUrl, sourcePlatform, t]);

  function openCareerTask(objective?: string) {
    if (sidebar) {
      if (careerCoachJob?.opportunityId) {
        const jobId = careerCoachJob.opportunityId;
        if (careerCoachJob.description.length > 64_000 || !careerCoachJob.description.trim()) {
          emitShellEvent("betterme:open-opportunity", { jobId });
          return;
        }
        try {
          const target = prepareSavedJob(workspaceKey, { ...careerCoachJob, opportunityId: jobId });
          sidebar.requestTask({ job: target, objective });
        } catch (error) {
          onInterviewError(error instanceof Error ? error.message : t("请核对已收藏的岗位。", "Review the saved job."));
        }
      } else {
        sidebar.requestTask({ job: careerCoachJob, objective });
      }
      return;
    }
    if (objective) setTaskObjective(objective);
    setShowCareerTask(true);
    setShowCareerCoach(false);
  }

  const linkableRequirements = useMemo(() => {
    const byQuote = new Map<string, string | undefined>();
    if (careerCoachJob?.description && careerCoachJob.description.length <= 30_000) {
      for (const item of careerTrainingRequirements(careerCoachJob)) {
        byQuote.set(item.originalQuote, byQuote.has(item.originalQuote) ? undefined : item.id);
      }
    }
    return byQuote;
  }, [careerCoachJob]);

  function linkRequirement(quote: string, itemId?: string) {
    if (!careerCoachJob || !linkableRequirements.has(quote)) return;
    interviewRecovery.field("open", false);
    setShowCareerTask(false);
    setTaskView("learning");
    setShowCareerCoach(true);
    setCoachRequest((previous) => ({
      mode: "plan",
      id: (previous?.id ?? 0) + 1,
      trainingRequirement: {
        quote,
        itemId: itemId ?? linkableRequirements.get(quote),
        snapshotVersion: careerJobSnapshotVersion(careerCoachJob),
      },
    }));
  }

  const defenseOptions = useMemo(
    () =>
      currentJob?.description && resume
        ? alignJdWithResume(decomposeJdText(currentJob.description, { title: currentJob.title, company: currentJob.company, location: currentJob.location }), resume).interviewDefenses
        : [],
    [currentJob, resume],
  );

  const startDefense = async (defense: InterviewDefenseStrategy) => {
    if (!currentJob?.description || !resume) return;
    try {
      const selection = await createInterviewSelection({
        matching: { rawJd: currentJob.description, ...jdMatchResumeMaterial(resume, personalStatements) },
        focus: { question: defense.question, gapItem: defense.targetTopic, corePoints: [defense.coreDefenseStrategy, ...defense.suggestedAnswerFramework] },
        ...mockInterviewModeIdentity(interviewMode),
      });
      if (liveContext.current.mounted && liveContext.current.matchKey === matchKey) {
        interviewRecovery.set({ selection, open: true });
      }
    } catch (error) {
      onInterviewError(error instanceof Error ? error.message : "无法打开对练，未发送资料。");
    }
  };

  useEffect(() => {
    const openInterview = (event: Event) => {
      const request = InterviewLaunchSchema.safeParse((event as CustomEvent).detail);
      if (!request.success || request.data.workspaceKey !== interviewWorkspaceKey || interviewStorageError) return;
      if (!isInterviewSelectionCurrent(request.data.selection, resume, personalStatements)) return;
      saveInterview({ selection: request.data.selection, open: true });
      event.preventDefault();
      onActivate?.();
    };
    window.addEventListener(interviewLaunchEvent, openInterview);
    return () => window.removeEventListener(interviewLaunchEvent, openInterview);
  }, [interviewWorkspaceKey, interviewStorageError, saveInterview, resume, personalStatements, onActivate]);

  return {
    interviewWorkspaceKey,
    interviewRecovery,
    saveInterviewField,
    showCareerCoach,
    showCareerTask,
    taskObjective,
    interviewMode,
    setInterviewMode,
    taskView,
    setTaskView,
    coachRequest,
    selectTask,
    careerCoachInitialized,
    handoffInitialized,
    careerCoachJob,
    openCareerTask,
    linkableRequirements,
    linkRequirement,
    defenseOptions,
    startDefense,
  };
}
