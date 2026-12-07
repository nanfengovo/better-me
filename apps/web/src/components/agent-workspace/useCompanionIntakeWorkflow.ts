import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { FactBase, ProjectedResume, ResumeView } from "@better-me/core";
import type { HarvestedProjectEvidence } from "@better-me/agent-contracts";
import { applyFactAuditDecisionToFactBase } from "../../lib/resume-agent-context";
import {
  buildProactiveResumeIntake,
  type FactAuditQuickDecision,
  type ProactiveFactAuditItem,
  type ProactiveResumeIntake,
} from "../../lib/proactive-resume-intake";
import type { ChatMessage } from "../../services/agent-client";
import type { AgentWorkflowStageId } from "./AgentWorkflowStepper";
import type { ResumeRefactorPlanViewData } from "./ResumeRefactorCanvas";
import type { StrategyBriefingData } from "./StrategyBriefingCanvas";
import type { ImportedIntakeSignal } from "../AgentCompanion";

type TranslateFn = (zh: string, en: string) => string;

export interface UseCompanionIntakeWorkflowArgs {
  resume?: ProjectedResume | null;
  factBase?: FactBase | null;
  resumeView?: ResumeView | null;
  onUpdateFactBase?: (factBase: FactBase) => void;
  onNavigateToResume?: () => void;
  onJumpToAnchor?: (anchor: string) => void;
  importedIntake?: ImportedIntakeSignal | null;
  onImportedIntakeConsumed?: () => void;
  chatMessages: ChatMessage[];
  shareResumeContext: boolean;
  setChatDraft: Dispatch<SetStateAction<string>>;
  setChatNotice: (notice: string) => void;
  setOpen: (next: boolean) => void;
  setToolsExpanded: (next: boolean) => void;
  chatThreadRef: RefObject<HTMLDivElement | null>;
  chatComposerRef: RefObject<HTMLTextAreaElement | null>;
  onSendRefactorPrompt: (prompt: string) => void;
  t: TranslateFn;
}

export function useCompanionIntakeWorkflow({
  resume,
  factBase,
  resumeView,
  onUpdateFactBase,
  onNavigateToResume,
  onJumpToAnchor,
  importedIntake,
  onImportedIntakeConsumed,
  chatMessages,
  shareResumeContext,
  setChatDraft,
  setChatNotice,
  setOpen,
  setToolsExpanded,
  chatThreadRef,
  chatComposerRef,
  onSendRefactorPrompt,
  t,
}: UseCompanionIntakeWorkflowArgs) {
  const [proactiveIntake, setProactiveIntake] = useState<ProactiveResumeIntake | null>(null);
  const [proactiveSubmittedSummary, setProactiveSubmittedSummary] = useState<string | undefined>(undefined);
  const [auditDecisions, setAuditDecisions] = useState<Record<string, FactAuditQuickDecision>>({});
  const [mountedProjects, setMountedProjects] = useState<HarvestedProjectEvidence[]>([]);
  const [activeBriefing, setActiveBriefing] = useState<StrategyBriefingData | null>(null);
  const [activeRefactorPlan, setActiveRefactorPlan] = useState<ResumeRefactorPlanViewData | null>(null);

  const onImportedIntakeConsumedRef = useRef(onImportedIntakeConsumed);
  useEffect(() => {
    onImportedIntakeConsumedRef.current = onImportedIntakeConsumed;
  }, [onImportedIntakeConsumed]);

  const launchLocalResumeIntake = useCallback(
    (fileName?: string) => {
      if (!factBase || !resumeView || !resume) return;
      setProactiveIntake(buildProactiveResumeIntake(factBase, resumeView, resume, t, { fileName: fileName ?? factBase.importSource?.fileName }));
      setProactiveSubmittedSummary(undefined);
      setToolsExpanded(false);
      setOpen(true);
    },
    [factBase, resumeView, resume, t, setOpen, setToolsExpanded],
  );

  useEffect(() => {
    if (!importedIntake || !factBase || !resumeView || !resume) return;
    launchLocalResumeIntake(importedIntake.fileName);
    onImportedIntakeConsumedRef.current?.();
  }, [importedIntake, factBase, resumeView, resume, launchLocalResumeIntake]);

  const handleFactAuditDecision = useCallback(
    (item: ProactiveFactAuditItem, decision: FactAuditQuickDecision) => {
      setAuditDecisions((prev) => ({ ...prev, [item.id]: decision }));
      if (factBase && onUpdateFactBase) onUpdateFactBase(applyFactAuditDecisionToFactBase(factBase, item, decision));
    },
    [factBase, onUpdateFactBase],
  );

  const latestRefactorPlanCard = useMemo(() => {
    for (let i = chatMessages.length - 1; i >= 0; i--) {
      const card = chatMessages[i]?.actions?.find((a) => a.type === "resume_refactor_plan" && a.title && a.modules?.length);
      if (card && card.type === "resume_refactor_plan") {
        return {
          title: card.title!,
          subtitle: card.subtitle,
          targetPageBudget: card.targetPageBudget ?? 2,
          headlineProposal: card.headlineProposal,
          modules: card.modules!,
        } satisfies ResumeRefactorPlanViewData;
      }
    }
    return null;
  }, [chatMessages]);

  const interviewNotesCount = useMemo(
    () => (factBase ? factBase.experiences.reduce((sum, exp) => sum + exp.claims.filter((c) => c.kind === "interview" || c.kind === "pitfall").length, 0) : 0),
    [factBase],
  );
  const pendingFactAudits = useMemo(
    () => (proactiveIntake ? proactiveIntake.factAuditItems.filter((item) => !auditDecisions[item.id]).length : 0),
    [proactiveIntake, auditDecisions],
  );

  const handleSelectWorkflowStage = useCallback(
    (stage: AgentWorkflowStageId) => {
      if (stage === "intake" || stage === "audit") {
        if (!proactiveIntake) launchLocalResumeIntake();
        if (chatThreadRef.current) chatThreadRef.current.scrollTop = 0;
        return;
      }
      if (stage === "refactor") {
        if (latestRefactorPlanCard) {
          setActiveRefactorPlan(latestRefactorPlanCard);
          return;
        }
        const refactorPrompt = t(
          "请基于我当前的简历字段、已确认的事实与归属度约束，直接输出一份完整的 resume_refactor_plan 整份双语重构方案（控制 ≤ 2 页预算，删除未核实估算百分比，并为敏感改写附带 companionInterviewNote 中英诚实面试口径）。",
          "Based on my shared resume fields and verified fact/ownership constraints, generate a complete resume_refactor_plan card (<= 2 pages, no unverified guesses, with companionInterviewNote defense scripts).",
        );
        if (!shareResumeContext) {
          setChatDraft(refactorPrompt);
          setChatNotice(
            t(
              "已填入双语重构提示词。当前为「简历未共享」，请先点击顶部开启简历授权后再发送。",
              "Prepared the bilingual refactor prompt in the composer. Enable Resume sharing above before sending.",
            ),
          );
          chatComposerRef.current?.focus();
          return;
        }
        onSendRefactorPrompt(refactorPrompt);
        return;
      }
      if (stage === "verify") {
        const firstDefenseExp = factBase?.experiences.find((e) => e.claims.some((c) => c.kind === "interview"));
        if (firstDefenseExp && onJumpToAnchor) onJumpToAnchor(`experience:${firstDefenseExp.id}`);
        else if (onNavigateToResume) onNavigateToResume();
      }
    },
    [
      chatComposerRef,
      chatThreadRef,
      factBase,
      latestRefactorPlanCard,
      launchLocalResumeIntake,
      onJumpToAnchor,
      onNavigateToResume,
      onSendRefactorPrompt,
      proactiveIntake,
      setChatDraft,
      setChatNotice,
      shareResumeContext,
      t,
    ],
  );

  const resetWorkflowOverlays = useCallback(() => {
    setProactiveIntake(null);
    setProactiveSubmittedSummary(undefined);
    setActiveRefactorPlan(null);
    setActiveBriefing(null);
  }, []);

  return {
    proactiveIntake,
    setProactiveIntake,
    proactiveSubmittedSummary,
    setProactiveSubmittedSummary,
    auditDecisions,
    mountedProjects,
    setMountedProjects,
    activeBriefing,
    setActiveBriefing,
    activeRefactorPlan,
    setActiveRefactorPlan,
    latestRefactorPlanCard,
    interviewNotesCount,
    pendingFactAudits,
    handleFactAuditDecision,
    handleSelectWorkflowStage,
    resetWorkflowOverlays,
  };
}
