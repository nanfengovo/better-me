import { inventoryDigest } from "@better-me/agent-contracts";
import {
  InterviewAnswerRequestSchema, InterviewAnswerReviewSchema, type StudioLocalRuntime,
} from "@better-me/agent-contracts/career-studio";
import { captureIdentityLease } from "./identity";
import { answerReviewBasis, currentAnswerReview, type InterviewNote } from "./interview-notes";
import { createCareerStudioClient, localCareerStudio } from "../services/career-studio-client";

export { localCareerStudio as localInterviewStudio } from "../services/career-studio-client";

export async function analyzeInterviewAnswer(input: {
  note: InterviewNote; questionId: string; runtime: StudioLocalRuntime; locale: "zh" | "en";
  claim?: string; sourceFingerprint?: string; signal: AbortSignal;
}, client: Pick<ReturnType<typeof createCareerStudioClient>, "request"> = localCareerStudio()) {
  const { note, questionId, runtime, locale, signal, sourceFingerprint } = input;
  const lease = captureIdentityLease();
  const row = note.questions.find(item => item.id === questionId);
  if (note.status !== "committed" || !row?.answer.trim() || !lease.ownerId || /cloud/i.test(runtime.model)) {
    throw Error("invalid_interview_input");
  }
  const claim = row.claimId ? input.claim : undefined;
  if (row.claimId && (!claim || inventoryDigest(claim) !== row.claimHash || !sourceFingerprint)) {
    throw Error("stale_interview_source");
  }
  const request = InterviewAnswerRequestSchema.safeParse({
    basis: answerReviewBasis(note, row, sourceFingerprint),
    consent: true, runtime, question: row.question, answer: row.answer, claim, locale,
  });
  if (!request.success) throw Error("studio_sensitive_or_large_input");
  lease.assert();
  signal.throwIfAborted();
  const response = await client.request("/feedback/review-answer", request.data, signal);
  lease.assert();
  signal.throwIfAborted();
  const parsed = InterviewAnswerReviewSchema.safeParse(response);
  if (!parsed.success) throw Error("invalid_interview_answer_review");
  const review = parsed.data;
  if (review.runtime.model !== runtime.model || review.runtime.modelDigest !== runtime.modelDigest ||
    !currentAnswerReview(note, { ...row, review: { ...review, sourceFingerprint } }, sourceFingerprint)) {
    throw Error("invalid_interview_answer_review");
  }
  return review;
}
