import type { z } from "zod";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { LlmConfig, PersonalStatement, ProjectedResume } from "@better-me/core";
import type { UiTranslator } from "../../lib/ui-preferences";
import { triggerAgentGuide } from "../../lib/agent-guide";
import { startJdMatch, resumeJdMatch, type MatchProposal } from "../../services/agent-client";
import { jdMatchResumeMaterial } from "../../services/jd-match-task-client";
import type { DrawerJobContext } from "../JdMatchDrawer";
import { advisorMatchKey, emptyAdvisorMatch, type AdvisorMatch, type AdvisorRecoverySchema } from "../../lib/advisor-recovery";

type AdvisorRecovery = z.infer<typeof AdvisorRecoverySchema>;
import type { useAgentTaskRuntime } from "../../lib/agent-task-runtime";
import type { useAgentRouting } from "../../lib/agent-routing";

export interface UseAdvisorMatchingArgs {
  active: boolean;
  workspaceKey: string;
  agentWorkspaceKey?: string;
  documentKey?: string;
  job: DrawerJobContext | null;
  currentJob: DrawerJobContext | null;
  resume: ProjectedResume | null;
  personalStatements?: readonly PersonalStatement[];
  llmConfig: LlmConfig;
  matchKey: string | undefined;
  liveContext: RefObject<{ jobKey: string; matchKey: string | undefined; mounted: boolean }>;
  matchState: AdvisorMatch;
  saveAdvisor: (update: (previous: AdvisorRecovery) => AdvisorRecovery) => void;
  taskRuntime: ReturnType<typeof useAgentTaskRuntime>;
  chatRouting: ReturnType<typeof useAgentRouting>;
  hasCareerTaskConfig: boolean;
  openCareerTask: (objective?: string) => void;
  onApplyToResume: (payload: {
    acceptedProposals: MatchProposal[];
    customResumeName: string;
    targetJobTitle: string;
    targetCompany: string;
  }) => void;
  t: UiTranslator;
}

export function useAdvisorMatching({
  active,
  workspaceKey,
  agentWorkspaceKey,
  documentKey,
  job,
  currentJob,
  resume,
  personalStatements,
  llmConfig,
  matchKey,
  liveContext,
  matchState,
  saveAdvisor,
  taskRuntime,
  chatRouting,
  hasCareerTaskConfig,
  openCareerTask,
  onApplyToResume,
  t,
}: UseAdvisorMatchingArgs) {
  const { threadId, structuredJd, proposals, decisions, editingProposalId, editedText } = matchState;
  const pendingMatches = useRef(new Map<string, AbortController>());
  const [loadingMatches, setLoadingMatches] = useState<Record<string, boolean>>({});
  const [matchErrors, setMatchErrors] = useState<Record<string, string>>({});
  const [proposalFilter, setProposalFilter] = useState<"all" | "accepted" | "pending" | "rejected">("all");
  const [activeDiffProposalId, setActiveDiffProposalId] = useState<string | null>(null);
  const [showGapsSummary, setShowGapsSummary] = useState(false);
  const [applyingMatchKey, setApplyingMatchKey] = useState<string>();
  const [applyStep, setApplyStep] = useState<1 | 2 | 3>(1);
  const pendingReviews = useRef(new Set<string>());
  const applyTimers = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  const loading = Boolean(matchKey && loadingMatches[matchKey]);
  const isApplying = Boolean(applyingMatchKey && applyingMatchKey === matchKey);
  const errorNotice = (matchKey ? matchErrors[matchKey] : undefined) || null;

  const setErrorNotice = (error: string) => {
    if (matchKey) setMatchErrors((previous) => ({ ...previous, [matchKey]: error }));
  };

  function updateMatch(key: string | undefined, update: (previous: AdvisorMatch) => AdvisorMatch) {
    if (!key) return;
    saveAdvisor((previous) => ({
      ...previous,
      matches: { ...previous.matches, [key]: update(previous.matches[key] ?? emptyAdvisorMatch) },
    }));
  }

  useEffect(() => {
    const requests = pendingMatches.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, []);

  useEffect(() => {
    const timers = applyTimers.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
      timers.length = 0;
    };
  }, []);

  const runMatching = async (targetJob: DrawerJobContext) => {
    const scope = advisorMatchKey(targetJob, resume, documentKey, personalStatements);
    if (!active || !scope || pendingMatches.current.has(scope)) return;
    const controller = new AbortController();
    pendingMatches.current.set(scope, controller);
    setLoadingMatches((previous) => ({ ...previous, [scope]: true }));
    setMatchErrors((previous) => ({ ...previous, [scope]: "" }));
    try {
      if (chatRouting?.blocked) throw new Error("底座状态尚未确认；未使用旧 API 配置补发。");
      taskRuntime.assertSelected();
      const rootScopeKey = agentWorkspaceKey ?? workspaceKey;
      const result = await startJdMatch({
        threadId: "explicit-jd-analysis",
        workspaceKey: `${rootScopeKey}:advisor:${scope}`,
        rootScopeKey,
        rawJd: targetJob.description,
        ...jdMatchResumeMaterial(resume, personalStatements),
        llmConfig,
        consent: true,
        runtime: taskRuntime.runtime,
        preferredRuntimeId: taskRuntime.preferredRuntimeId,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      taskRuntime.assertSelected();
      updateMatch(scope, (previous) => ({
        ...emptyAdvisorMatch,
        threadId: result.threadId,
        proposals: result.proposals,
        structuredJd: result.structuredJd ?? null,
        ...(previous.threadId === result.threadId
          ? { decisions: previous.decisions, editedText: previous.editedText, editingProposalId: previous.editingProposalId }
          : {}),
      }));
    } catch (error) {
      if (!controller.signal.aborted) {
        const notice = error instanceof Error ? error.message : t("岗位分析未完成，原任务记录与用量保留。", "Analysis not completed; task history and usage retained.");
        setMatchErrors((previous) => ({ ...previous, [scope]: notice }));
      }
    } finally {
      if (pendingMatches.current.get(scope) === controller) {
        pendingMatches.current.delete(scope);
        setLoadingMatches((previous) => ({ ...previous, [scope]: false }));
      }
    }
  };

  const handleDecision = (proposalId: string, status: "accepted" | "rejected") => {
    updateMatch(matchKey, (previous) => ({
      ...previous,
      decisions: { ...previous.decisions, [proposalId]: { status } },
    }));
    if (status === "accepted") {
      const prop = proposals.find((p) => p.id === proposalId);
      if (prop) {
        triggerAgentGuide({
          claimId: prop.profileEntryId,
          text: prop.suggestion,
          label: t("✨ 已采纳此条建议", "✨ Accepted suggestion"),
          actionType: "applied",
        });
      }
    }
  };

  const startEdit = (proposal: MatchProposal) => {
    const current = decisions[proposal.id];
    updateMatch(matchKey, (previous) => ({
      ...previous,
      editingProposalId: proposal.id,
      editedText: current && current.status === "edited" ? current.editedSuggestion : proposal.suggestion,
    }));
  };

  const saveEdit = (proposalId: string) => {
    if (!editedText.trim()) return;
    updateMatch(matchKey, (previous) => ({
      ...previous,
      decisions: { ...previous.decisions, [proposalId]: { status: "edited", editedSuggestion: editedText.trim() } },
      editingProposalId: null,
    }));
    const prop = proposals.find((p) => p.id === proposalId);
    triggerAgentGuide({
      claimId: prop?.profileEntryId,
      text: editedText.trim(),
      label: t("✏️ 已保存自定义修改", "✏️ Saved custom edit"),
      actionType: "applied",
    });
  };

  const cancelEdit = () => {
    updateMatch(matchKey, (previous) => ({ ...previous, editingProposalId: null }));
  };

  const handleApply = async () => {
    if (!active || !matchKey || isApplying || loading || pendingReviews.current.has(matchKey)) return;
    const reviewedContext = liveContext.current;
    if (hasCareerTaskConfig) {
      openCareerTask(t("针对当前岗位准备定制简历，先查证再提交逐句差异与待确认项。", "Prepare a tailored resume for this job with evidence, per-sentence changes and unknowns."));
      return;
    }
    const acceptedList: MatchProposal[] = proposals
      .filter((p) => {
        const d = decisions[p.id];
        return d?.status === "accepted" || d?.status === "edited";
      })
      .map((p) => {
        const d = decisions[p.id];
        return d?.status === "edited" ? { ...p, suggestion: d.editedSuggestion } : p;
      });
    if (acceptedList.length === 0) return;

    const company = currentJob?.company || job?.company || t("目标公司", "Target Company");
    const title = currentJob?.title || job?.title || t("岗位", "Job");
    const customResumeName = `${company} · ${title} 定制版`;

    if (/^ct_[a-f0-9]{32}$/.test(threadId)) {
      pendingReviews.current.add(matchKey);
      setApplyingMatchKey(matchKey);
      try {
        await resumeJdMatch({
          threadId,
          decisions,
          currentProposals: proposals,
          llmConfig,
          matching: { rawJd: currentJob?.description ?? "", ...jdMatchResumeMaterial(resume, personalStatements) },
        });
      } catch (error) {
        if (liveContext.current.mounted) {
          setErrorNotice(error instanceof Error ? error.message : "任务选择未确认，未应用。");
          setApplyingMatchKey((current) => (current === matchKey ? undefined : current));
        }
        return;
      } finally {
        pendingReviews.current.delete(matchKey);
      }
    }
    if (!liveContext.current.mounted) return;
    if (liveContext.current !== reviewedContext) {
      setApplyingMatchKey((current) => (current === matchKey ? undefined : current));
      return;
    }
    onApplyToResume({ acceptedProposals: acceptedList, customResumeName, targetJobTitle: title, targetCompany: company });
    setApplyingMatchKey(matchKey);
    setApplyStep(1);
    for (const timer of applyTimers.current) clearTimeout(timer);
    applyTimers.current.push(
      setTimeout(() => { if (liveContext.current.matchKey === matchKey) setApplyStep(2); }, 400),
      setTimeout(() => { if (liveContext.current.matchKey === matchKey) setApplyStep(3); }, 800),
      setTimeout(() => {
        applyTimers.current.length = 0;
        setApplyingMatchKey((current) => (current === matchKey ? undefined : current));
        if (liveContext.current.matchKey !== matchKey) return;
        const firstEntryId = acceptedList.find((p) => p.profileEntryId)?.profileEntryId;
        if (firstEntryId) {
          triggerAgentGuide({
            claimId: firstEntryId,
            label: t("🎯 已基于岗位 JD 完成定制更新", "🎯 Customized based on target JD"),
            actionType: "applied",
          });
        }
      }, 1200),
    );
  };

  const stats = useMemo(() => {
    const list = Array.isArray(proposals) ? proposals : [];
    const verified = list.filter((p) => p.evidenceType === "verified").length;
    const claimed = list.filter((p) => p.evidenceType === "claimed").length;
    const gaps = list.filter((p) => p.evidenceType === "gap").length;
    const total = list.length;
    const score = total > 0 ? Math.round(((verified * 1.0 + claimed * 0.7) / total) * 100) : 0;
    const acceptedCount = list.filter((p) => { const d = decisions[p.id]; return d?.status === "accepted" || d?.status === "edited"; }).length;
    const pendingCount = list.filter((p) => { const s = decisions[p.id]?.status; return s !== "accepted" && s !== "edited" && s !== "rejected"; }).length;
    const rejectedCount = list.filter((p) => decisions[p.id]?.status === "rejected").length;
    return { verified, claimed, gaps, total, score, acceptedCount, pendingCount, rejectedCount };
  }, [proposals, decisions]);

  const gapProposals = useMemo(() => (Array.isArray(proposals) ? proposals : []).filter((p) => p.evidenceType === "gap"), [proposals]);

  const filteredProposals = useMemo(() => {
    if (proposalFilter === "all") return proposals;
    if (proposalFilter === "accepted") return proposals.filter((p) => decisions[p.id]?.status === "accepted" || decisions[p.id]?.status === "edited");
    if (proposalFilter === "pending") return proposals.filter((p) => { const s = decisions[p.id]?.status; return s !== "accepted" && s !== "edited" && s !== "rejected"; });
    if (proposalFilter === "rejected") return proposals.filter((p) => decisions[p.id]?.status === "rejected");
    return proposals;
  }, [proposals, decisions, proposalFilter]);

  const getClaimText = (claimId?: string) => {
    if (!claimId || !resume) return null;
    for (const exp of resume.experiences) {
      const found = exp.claims.find((c) => c.id === claimId);
      if (found) return found.text;
    }
    return null;
  };

  const displayResponsibilities = useMemo(() => {
    if (structuredJd?.responsibilities && structuredJd.responsibilities.length > 0) return structuredJd.responsibilities;
    if (!currentJob?.description) return [];
    const lines = currentJob.description.split("\n").map((l) => l.trim()).filter(Boolean);
    const inResp = lines.filter((l) => /职责|工作内容|主导|负责|推进/i.test(l) && !/^https?:\/\//i.test(l));
    return inResp.length > 0 ? inResp.slice(0, 5) : lines.slice(0, 4);
  }, [structuredJd, currentJob?.description]);

  const displayQualifications = useMemo(() => {
    if (structuredJd?.qualifications && structuredJd.qualifications.length > 0) return structuredJd.qualifications;
    if (!currentJob?.description) return [];
    const lines = currentJob.description.split("\n").map((l) => l.trim()).filter(Boolean);
    const inQual = lines.filter((l) => /要求|任职资格|技能|学历|经验|具备/i.test(l) && !/^https?:\/\//i.test(l));
    return inQual.length > 0 ? inQual.slice(0, 5) : lines.slice(3, 8);
  }, [structuredJd, currentJob?.description]);

  return {
    structuredJd,
    proposals,
    decisions,
    editingProposalId,
    editedText,
    loading,
    isApplying,
    applyStep,
    errorNotice,
    setErrorNotice,
    updateMatch,
    proposalFilter,
    setProposalFilter,
    activeDiffProposalId,
    setActiveDiffProposalId,
    showGapsSummary,
    setShowGapsSummary,
    runMatching,
    handleDecision,
    startEdit,
    saveEdit,
    cancelEdit,
    handleApply,
    stats,
    gapProposals,
    filteredProposals,
    getClaimText,
    displayResponsibilities,
    displayQualifications,
  };
}
