import { questionBasis, type InterviewQuestion } from "./interview-notes";

export function currentPracticeAttempts(question: InterviewQuestion) {
  if (!question.plan) return [];
  const basis = questionBasis(question, question.plan.criterion);
  return question.plan.attempts.filter(attempt => attempt.basis === basis);
}

/** One next action per question. Only the store can mark a plan resolved. */
export function nextInterviewAction(question: InterviewQuestion) {
  const plan = question.plan;
  if (!plan || plan.resolvedAt) return;
  const last = currentPracticeAttempts(question).at(-1);
  if (!last || !last.met || (last.kind === "retest" && !last.independent)) return "practice";
  return "retest";
}
