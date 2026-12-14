import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { inventoryDigest } from "@better-me/agent-contracts";
import type { PersonalStatement, ProjectedResume } from "@better-me/core";
import type { DrawerJobContext } from "../components/JdMatchDrawer";
import type { MatchProposal, ProposalDecision } from "../services/agent-client";
import { defaultJdMatchTaskClient, jdMatchResumeMaterial } from "../services/jd-match-task-client";
import { captureIdentityLease } from "./identity";

export interface ReviewedMatchDecision {
  proposalId: string;
  status: ProposalDecision["status"];
  profileEntryId?: string;
  originalText: string;
  suggestion: string;
  chosenText: string;
  evidenceIds: string[];
  evidenceType: MatchProposal["evidenceType"];
  jdItem: string;
  reason?: string;
}

export interface ReviewedMatchPacket {
  acceptedProposals: MatchProposal[];
  customResumeName: string;
  targetJobTitle: string;
  targetCompany: string;
  job: DrawerJobContext;
  documentId?: string;
  sourceResumeId?: string;
  resumeFingerprint: string;
  locale: "zh" | "en";
  threadId: string;
  reviews: ReviewedMatchDecision[];
}

export function reviewedResumeFingerprint(resume: ProjectedResume | null) {
  return inventoryDigest(resume);
}

export function displayedClaimText(resume: ProjectedResume | null, claimId?: string): string | null {
  if (!claimId || !resume) return null;
  for (const experience of resume.experiences) {
    const claim = experience.claims.find(item => item.id === claimId);
    if (claim) return claim.text;
  }
  return null;
}

type ReviewSource = {
  job: DrawerJobContext | null;
  resume: ProjectedResume | null;
  personalStatements?: readonly PersonalStatement[];
  documentId?: string;
  sourceResumeId?: string;
  threadId: string;
  proposals: MatchProposal[];
  decisions: Record<string, ProposalDecision>;
};

export function buildReviewedMatchPacket(source: ReviewSource): ReviewedMatchPacket {
  const { job, resume, threadId, proposals, decisions, documentId, sourceResumeId } = source;
  if (!job?.description.trim() || !resume) throw new Error("请先选择岗位与简历，再核对已采纳的建议。");
  const acceptedProposals: MatchProposal[] = [];
  const reviews: ReviewedMatchDecision[] = [];
  const { allowedProfileEntryIds, sessionClaims } = jdMatchResumeMaterial(resume);
  const visibleClaims = new Set(allowedProfileEntryIds);
  const ids = new Set<string>();
  for (const proposal of proposals) {
    if (ids.has(proposal.id)) throw new Error("建议编号重复，请重新核对分析结果。");
    ids.add(proposal.id);
    const decision = Object.hasOwn(decisions, proposal.id) ? decisions[proposal.id] : undefined;
    if (!decision) continue;
    const { profileEntryId, suggestion, evidenceType, jdItem } = proposal;
    const originalText = profileEntryId && visibleClaims.has(profileEntryId) ? sessionClaims[profileEntryId] : undefined;
    const chosenText = decision.status === "rejected" ? "" : decision.status === "edited" ? decision.editedSuggestion : suggestion;
    if (decision.status !== "rejected") {
      if (!chosenText.trim() || (profileEntryId && originalText === undefined)) throw new Error("建议对应的简历原文已变化，请重新核对。");
      acceptedProposals.push({ ...proposal, suggestion: chosenText });
    }
    reviews.push({
      proposalId: proposal.id, status: decision.status, profileEntryId, originalText: originalText ?? "",
      suggestion, chosenText, evidenceIds: [...(proposal.evidenceIds ?? [])], evidenceType, jdItem,
      ...(decision.status === "rejected" && decision.reason ? { reason: decision.reason } : {}),
    });
  }
  if (!acceptedProposals.length || Object.keys(decisions).some(id => !ids.has(id))) {
    throw new Error("当前选择与建议不一致，请重新核对。");
  }
  const targetCompany = job.company || "目标公司";
  const targetJobTitle = job.title || "岗位";
  return {
    acceptedProposals, customResumeName: `${targetCompany} · ${targetJobTitle} 定制版`, targetCompany, targetJobTitle,
    job: { ...job }, documentId, sourceResumeId, resumeFingerprint: reviewedResumeFingerprint(resume),
    locale: resume.locale, threadId, reviews,
  };
}

type ReviewOptions = ReviewSource & {
  active: boolean;
  editingProposalId: string | null;
  onApplyToResume: (packet: ReviewedMatchPacket) => void;
  onError: (message: string) => void;
};

/** A host receipt approves this exact selection. A local preview goes to the same guarded review UI. */
export function useReviewedMatchHandoff(options: ReviewOptions) {
  const { job, resume, personalStatements, documentId, sourceResumeId, threadId, proposals, decisions,
    active, editingProposalId, onApplyToResume, onError } = options;
  const resumeFingerprint = useMemo(() => reviewedResumeFingerprint(resume), [resume]);
  const signature = useMemo(() => inventoryDigest([active, editingProposalId, documentId, sourceResumeId, job,
    resumeFingerprint, personalStatements, proposals, decisions, threadId]),
  [active, editingProposalId, documentId, sourceResumeId, job, resumeFingerprint, personalStatements, proposals, decisions, threadId]);
  const pending = useRef<symbol | null>(null);
  const [reviewing, setReviewing] = useState(false);
  useLayoutEffect(() => {
    setReviewing(false);
    return () => { pending.current = null; };
  }, [signature]);

  async function apply() {
    if (!active || pending.current || !job) return;
    if (editingProposalId) { onError("请先保存或取消正在微调的句子。"); return; }
    const identity = captureIdentityLease();
    const request = Symbol();
    pending.current = request;
    try {
      const packet = buildReviewedMatchPacket(options);
      if (threadId.startsWith("ct_")) {
        if (!/^ct_[a-f0-9]{32}$/.test(threadId)) throw new Error("岗位分析任务编号无效，请重新核对。");
        setReviewing(true);
        const receipt = await defaultJdMatchTaskClient.review(threadId, decisions, proposals, {
          rawJd: job.description, ...jdMatchResumeMaterial(resume, personalStatements),
        });
        if (pending.current !== request) return;
        const confirmed = receipt.review;
        if (receipt.id !== threadId || receipt.status !== "completed" || !receipt.result || !confirmed
          || packet.reviews.some(row => {
            const decision = confirmed[row.proposalId];
            return !decision || decision.status !== row.status || (decision.status === "edited" && decision.editedSuggestion !== row.chosenText);
          })) throw new Error("岗位分析回执与本次选择不一致，请重新核对。");
        const verified = buildReviewedMatchPacket({ ...options, proposals: receipt.result.proposals });
        if (inventoryDigest(verified.reviews) !== inventoryDigest(packet.reviews)) throw new Error("岗位分析证据已变化，请重新核对。");
      }
      identity.assert();
      if (pending.current === request) onApplyToResume(packet);
    } catch (error) {
      if (pending.current === request) onError(error instanceof Error ? error.message : "任务选择未确认，请重试。");
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setReviewing(false);
      }
    }
  }
  return { apply, reviewing };
}
