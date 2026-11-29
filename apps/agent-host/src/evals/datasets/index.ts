import type { EvalCatalogCase, EvalSuiteId } from "@better-me/agent-contracts";
import type { EvalBenchmarkCase } from "../types.js";
import { ADVERSARIAL_CASES } from "./adversarial.js";
import { CAREER_COACH_CASES } from "./career-coach.js";
import { EXPERIENCE_REFINE_CASES } from "./experience-refine.js";
import { JD_MATCH_CASES } from "./jd-match.js";
import { KERNEL_E2E_CASES } from "./kernel-e2e.js";
import { MOCK_INTERVIEW_CASES } from "./mock-interview.js";
import { PROJECT_UNDERSTANDING_CASES } from "./project-understanding.js";

export const ALL_EVAL_CASES: readonly EvalBenchmarkCase[] = [
  ...EXPERIENCE_REFINE_CASES,
  ...JD_MATCH_CASES,
  ...PROJECT_UNDERSTANDING_CASES,
  ...CAREER_COACH_CASES,
  ...MOCK_INTERVIEW_CASES,
  ...ADVERSARIAL_CASES,
  ...KERNEL_E2E_CASES,
];

export function filterEvalCases(filter: {
  suites?: readonly EvalSuiteId[];
  tags?: readonly string[];
  caseIds?: readonly string[];
}): EvalBenchmarkCase[] {
  return ALL_EVAL_CASES.filter(item => {
    if (filter.suites?.length && !filter.suites.includes(item.suite)) return false;
    if (filter.caseIds?.length && !filter.caseIds.includes(item.id)) return false;
    if (filter.tags?.length && !filter.tags.some(tag => item.tags.includes(tag))) return false;
    return true;
  });
}

export function listEvalCatalogCases(): EvalCatalogCase[] {
  return ALL_EVAL_CASES.map(item => ({
    id: item.id,
    suite: item.suite,
    title: item.title,
    description: item.description,
    tags: [...item.tags],
    smoke: item.smoke,
    metaFailCount: item.goldenFailOutputs.length,
  }));
}
