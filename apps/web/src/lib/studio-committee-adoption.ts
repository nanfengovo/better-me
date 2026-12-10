import { StudioCommitteeTaskSchema, StudioCommitteeWordingCheckSchema, type ResumeProposalTarget } from "@better-me/agent-contracts";
import type { StudioContext } from "@better-me/agent-contracts/career-studio";
import { z } from "zod";
import { AgentTaskClientError, createTaskTransport } from "../services/agent-task-transport";

export type CommitteeWordingApproval = {
  context: Pick<StudioContext, "id" | "ownerId" | "workspaceKey" | "resumeId" | "sourceFingerprint">;
  operationId: string;
  snapshotFingerprint: string;
  claimId: string;
  claimHash: string;
  targetRef: ResumeProposalTarget;
  originalText: string;
  proposedText: string;
};

/** Re-read the owner-bound result and its frozen sources immediately before a business write. */
export async function checkCommitteeWordingSources(
  approval: CommitteeWordingApproval,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<void> {
  const { context, operationId, snapshotFingerprint, claimId, claimHash, originalText, proposedText } = approval;
  const stale = () => new AgentTaskClientError("复核资料、报告或已批准措辞发生变化。请重新核对后再采用。", "committee_wording_changed", operationId);
  if (!/^ct_[a-f0-9]{32}$/.test(operationId)) throw stale();
  const transport = createTaskTransport(StudioCommitteeTaskSchema, { fetch: fetcher });
  const input = StudioCommitteeWordingCheckSchema.parse({
    contextId: context.id, workspaceKey: context.workspaceKey, resumeId: context.resumeId,
    sourceFingerprint: context.sourceFingerprint, snapshotFingerprint, claimId, claimHash, originalText, proposedText, consent: true,
  });
  const result = await transport.request(`/${operationId}/committee/review-check`, input, signal);
  if (result.ownerId !== context.ownerId || !z.object({ checked: z.literal(true) }).strict().safeParse(result.raw).success) throw stale();
}
