import type { z } from "zod";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LlmConfig, PersonalStatement, ProjectedResume } from "@better-me/core";
import type { UiTranslator } from "../../lib/ui-preferences";
import { triggerAgentGuide } from "../../lib/agent-guide";
import { displayedClaimText, useReviewedMatchHandoff, type ReviewedMatchPacket } from "../../lib/reviewed-match";
import { startJdMatch, type MatchProposal } from "../../services/agent-client";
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
  matchState: AdvisorMatch;
  saveAdvisor: (update: (previous: AdvisorRecovery) => AdvisorRecovery) => void;
  taskRuntime: ReturnType<typeof useAgentTaskRuntime>;
  chatRouting: ReturnType<typeof useAgentRouting>;
  sourceResumeId?: string;
  onApplyToResume: (payload: ReviewedMatchPacket) => void;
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
  matchState,
  saveAdvisor,
  taskRuntime,
  chatRouting,
  sourceResumeId,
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
  const loading = Boolean(matchKey && loadingMatches[matchKey]);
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

  const runMatching = async (targetJob: DrawerJobContext) => {
    const scope = advisorMatchKey(targetJob, resume, documentKey, personalStatements);
    if (!active || !scope || pendingMatches.current.has(scope)) return;
    if (scope === matchKey && (editingProposalId || isApplying)) {
      setErrorNotice(t("请先完成这次微调或核对。", "Finish the current edit or review first."));
      return;
    }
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
    if (status === "accepted" && decisions[proposalId]?.status === "edited") return;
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
    if (editingProposalId && editingProposalId !== proposal.id) {
      setErrorNotice(t("请先保存或取消正在微调的句子。", "Save or cancel the current edit first."));
      return;
    }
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

  const { apply: handleApply, reviewing: isApplying } = useReviewedMatchHandoff({
    active: active && !!matchKey && !loading, job: currentJob ?? job, resume, personalStatements,
    documentId: documentKey, sourceResumeId, threadId, proposals, decisions, editingProposalId,
    onApplyToResume, onError: setErrorNotice,
  });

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

  const getClaimText = (claimId?: string) => displayedClaimText(resume, claimId);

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
