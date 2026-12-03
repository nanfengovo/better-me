/** @jsxRuntime automatic */
import { CheckCircle2, ClipboardCheck, FileDiff, FolderGit2, ShieldCheck, Sparkles } from "lucide-react";
import type { TranslateFn } from "./AgentReplyActionsCard";

export type AgentWorkflowStageId = "intake" | "audit" | "refactor" | "verify";

export interface AgentWorkflowStepperProps {
  t: TranslateFn;
  isDark: boolean;
  hasIntake: boolean;
  intakeSubmitted: boolean;
  pendingFactAudits: number;
  mountedProjectsCount: number;
  hasRefactorPlan: boolean;
  interviewNotesCount: number;
  estimatedPages?: number;
  onSelectStage: (stage: AgentWorkflowStageId) => void;
}

export function AgentWorkflowStepper({
  t,
  isDark,
  hasIntake,
  intakeSubmitted,
  pendingFactAudits,
  mountedProjectsCount,
  hasRefactorPlan,
  interviewNotesCount,
  estimatedPages,
  onSelectStage,
}: AgentWorkflowStepperProps) {
  const activeStage: AgentWorkflowStageId = !hasIntake && !intakeSubmitted
    ? "intake"
    : pendingFactAudits > 0 && !intakeSubmitted
      ? "audit"
      : !hasRefactorPlan
        ? "refactor"
        : "verify";

  const stages: Array<{
    id: AgentWorkflowStageId;
    stepNum: string;
    label: string;
    sub: string;
    done: boolean;
    icon: typeof Sparkles;
  }> = [
    {
      id: "intake",
      stepNum: "1",
      label: t("初诊定调", "Intake"),
      sub: intakeSubmitted
        ? t("已提交约束", "Submitted")
        : hasIntake
          ? t("0 额度就绪", "Offline ready")
          : t("点击启动", "Run scan"),
      done: intakeSubmitted,
      icon: Sparkles,
    },
    {
      id: "audit",
      stepNum: "2",
      label: t("证据核查", "Fact audit"),
      sub: mountedProjectsCount > 0
        ? t(`${mountedProjectsCount} 项代码证据`, `${mountedProjectsCount} repo(s)`)
        : pendingFactAudits > 0
          ? t(`${pendingFactAudits} 项待核`, `${pendingFactAudits} to verify`)
          : t("指标已清", "Clean"),
      done: pendingFactAudits === 0 && (intakeSubmitted || mountedProjectsCount > 0),
      icon: mountedProjectsCount > 0 ? FolderGit2 : ClipboardCheck,
    },
    {
      id: "refactor",
      stepNum: "3",
      label: t("双语成稿", "Refactor"),
      sub: hasRefactorPlan
        ? t("可打开审阅台", "Diff ready")
        : t("生成双语稿", "Generate"),
      done: hasRefactorPlan,
      icon: FileDiff,
    },
    {
      id: "verify",
      stepNum: "4",
      label: t("预检与口径", "Defense"),
      sub: interviewNotesCount > 0
        ? t(`${interviewNotesCount} 条私有口径`, `${interviewNotesCount} scripts`)
        : estimatedPages
          ? t(`预估 ${estimatedPages} 页`, `~${estimatedPages}p`)
          : t("导出预检", "Precheck"),
      done: interviewNotesCount > 0 && (estimatedPages ?? 2) <= 2,
      icon: ShieldCheck,
    },
  ];

  return (
    <nav
      className={`agent-workflow-stepper ${isDark ? "is-dark" : ""}`}
      aria-label={t("证据驱动简历重构四阶段进度轨", "4-stage evidence-grounded resume workflow")}
      data-testid="agent-workflow-stepper"
    >
      {stages.map((stage) => {
        const isActive = stage.id === activeStage;
        const Icon = stage.done ? CheckCircle2 : stage.icon;
        return (
          <button
            key={stage.id}
            type="button"
            data-stage={stage.id}
            data-active={isActive ? "true" : undefined}
            data-done={stage.done ? "true" : undefined}
            onClick={() => onSelectStage(stage.id)}
            className="agent-workflow-step-btn"
            title={`${stage.stepNum}. ${stage.label} (${stage.sub})`}
          >
            <span className="agent-workflow-step-top">
              <Icon size={11} className="agent-workflow-step-icon" aria-hidden="true" />
              <span className="agent-workflow-step-label">{stage.stepNum}.{stage.label}</span>
            </span>
            <small className="agent-workflow-step-sub">{stage.sub}</small>
          </button>
        );
      })}
    </nav>
  );
}
