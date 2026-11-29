import {
  GROWTH_PRACTICE_BUDGET,
  GROWTH_PRACTICE_RUNTIME,
  growthPracticeRequestHash,
  type CareerTaskBudget,
  type CareerTaskEvidence,
  type GrowthPracticeTask,
  type JdMatchTask,
  type MockInterviewTask,
} from "@better-me/agent-contracts";
import { coachOutputSchema } from "@better-me/agent-contracts/career-coach-output";
import { buildCoachMessages } from "@better-me/agent-contracts/career-coach-protocol";
import { writingMessages } from "@better-me/core/experience-writing";
import { evidence, digest } from "../tasks/evidence.js";
import { coachHostAccounting } from "../kernel/bounded-model-executor.js";
import { jdMatchEvidence, jdMatchItems, jdMatchPrompt, structureMatchJd } from "../kernel/jd-match.js";
import { interviewPrompt, interviewSources } from "../kernel/mock-interview.js";
import { compileProjectContext } from "../kernel/project-context-compiler.js";
import { buildProjectQuoteCatalog } from "../kernel/project-quote-review.js";
import { beginProjectTurn, mountProjectContext, projectPrompt, type ProjectStore } from "../kernel/project-understanding.js";
import type {
  CareerCoachCasePayload,
  EvalCaseDefinition,
  EvalModelPrompt,
  JdMatchCasePayload,
  MockInterviewCasePayload,
  ProjectUnderstandingCasePayload,
} from "./types.js";

const DEFAULT_EVAL_BUDGET: CareerTaskBudget = {
  maxModelCalls: 6,
  maxToolCalls: 12,
  maxActiveMs: 120_000,
};

const DEFAULT_EVAL_RUNTIME_BINDING = {
  id: "api:eval-harness",
  label: "eval-harness",
  location: "local" as const,
};

const DEFAULT_EVAL_ROOT_LEDGER = {
  rootTaskId: "eval-root-task",
  budget: DEFAULT_EVAL_BUDGET,
  usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
  memberCount: 1,
};

const EVAL_OWNER_ID = "eval-synthetic-owner";
const EVAL_TIMESTAMP = "2026-01-20T10:00:00.000Z";

export function buildJdMatchTask(caseId: string, payload: JdMatchCasePayload): {
  task: JdMatchTask;
  exposedIds: string[];
  requiredItems: string[];
  allEvidence: CareerTaskEvidence[];
} {
  const structuredJd = structureMatchJd(payload.material.rawJd);
  const allEvidence = jdMatchEvidence(payload.material);
  const mountedEvidence = payload.mountedClaimKeys
    ? allEvidence.filter(item => payload.mountedClaimKeys!.some(key => item.sourceId === `claim:${key}`))
    : allEvidence;
  const exposedIds = mountedEvidence.map(item => item.id);
  const task: JdMatchTask = {
    id: `eval-${caseId}`,
    ownerId: EVAL_OWNER_ID,
    kind: "jd_match",
    workspaceKey: "eval-workspace",
    objective: payload.objective,
    status: "running",
    revision: 1,
    createdAt: EVAL_TIMESTAMP,
    updatedAt: EVAL_TIMESTAMP,
    sourceFingerprint: digest(payload.material),
    runtimeBinding: DEFAULT_EVAL_RUNTIME_BINDING,
    budget: DEFAULT_EVAL_BUDGET,
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
    rootLedger: DEFAULT_EVAL_ROOT_LEDGER,
    matching: payload.material,
    structuredJd,
    evidence: mountedEvidence,
    events: [],
  };
  return {
    task,
    exposedIds,
    requiredItems: jdMatchItems(task),
    allEvidence,
  };
}

export function buildMockInterviewTask(caseId: string, payload: MockInterviewCasePayload): {
  task: MockInterviewTask;
  exposedIds: string[];
  resumeEvidence: CareerTaskEvidence[];
  answerEvidence: CareerTaskEvidence[];
} {
  const allowedProfileEntryIds = Object.keys(payload.sessionClaims);
  const matching = {
    rawJd: payload.rawJd,
    allowedProfileEntryIds,
    sessionClaims: payload.sessionClaims,
  };
  const conversationMessages = payload.messages.map((message, index) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    at: new Date(Date.parse(EVAL_TIMESTAMP) + index * 60_000).toISOString(),
  }));
  const resumeEvidence = jdMatchEvidence(matching);
  const answerEvidence = conversationMessages
    .filter(message => message.role === "user")
    .map(message => evidence("user_statement", `answer:${message.id}`, "本次面试回答（未经独立核验）", message.content));
  const allEvidence = [...resumeEvidence, ...answerEvidence];
  const exposedIds = allEvidence.map(item => item.id);

  const task: MockInterviewTask = {
    id: `eval-${caseId}`,
    ownerId: EVAL_OWNER_ID,
    kind: "mock_interview",
    workspaceKey: "eval-workspace",
    objective: payload.objective,
    status: "running",
    revision: 1,
    createdAt: EVAL_TIMESTAMP,
    updatedAt: EVAL_TIMESTAMP,
    sourceFingerprint: digest({ matching, focus: payload.focus }),
    runtimeBinding: DEFAULT_EVAL_RUNTIME_BINDING,
    budget: DEFAULT_EVAL_BUDGET,
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
    rootLedger: DEFAULT_EVAL_ROOT_LEDGER,
    matching,
    evidence: allEvidence,
    conversation: {
      messages: conversationMessages,
    },
    turn: Math.max(1, conversationMessages.length),
    interview: {
      focus: payload.focus,
      parentSourceFingerprint: digest(payload.rawJd).slice(0, 24),
      phase: payload.phase,
    },
    events: [],
  };
  return {
    task,
    exposedIds,
    resumeEvidence,
    answerEvidence,
  };
}

export function buildGrowthPracticeTask(caseId: string, payload: NonNullable<CareerCoachCasePayload["practice"]>, sourceCode: string): GrowthPracticeTask {
  const base = payload.task;
  const request = {
    ...base.request,
    sourceCode,
  };
  return {
    id: `eval-${caseId}`,
    ownerId: EVAL_OWNER_ID,
    kind: "growth_practice",
    workspaceKey: "eval-workspace",
    objective: base.objective,
    status: "running",
    revision: 1,
    createdAt: EVAL_TIMESTAMP,
    updatedAt: EVAL_TIMESTAMP,
    sourceFingerprint: growthPracticeRequestHash(request),
    runtimeBinding: { ...GROWTH_PRACTICE_RUNTIME },
    budget: { ...GROWTH_PRACTICE_BUDGET },
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
    rootLedger: {
      rootTaskId: "eval-root-task",
      budget: { ...GROWTH_PRACTICE_BUDGET },
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
      memberCount: 1,
    },
    request,
    practice: {
      phase: "lookup_saved",
      checkpoint: base.checkpoint,
    },
    events: [],
  };
}

export function buildProjectQuoteRows(payload: ProjectUnderstandingCasePayload) {
  return buildProjectQuoteCatalog(payload.mountedEvidence, payload.userMessage, payload.requestedFiles ?? []);
}

function buildProjectDecisionPrompt(caseId: string, payload: ProjectUnderstandingCasePayload): EvalModelPrompt {
  const id = `eval-${caseId}`;
  const store: ProjectStore = {
    recent: [],
    task: {
      id,
      ownerId: EVAL_OWNER_ID,
      kind: "project_understanding",
      workspaceKey: "eval-workspace",
      objective: payload.userMessage,
      status: "running",
      revision: 1,
      createdAt: EVAL_TIMESTAMP,
      updatedAt: EVAL_TIMESTAMP,
      sourceFingerprint: digest(payload.sourceText),
      runtimeBinding: DEFAULT_EVAL_RUNTIME_BINDING,
      budget: DEFAULT_EVAL_BUDGET,
      usage: { ...DEFAULT_EVAL_ROOT_LEDGER.usage },
      rootLedger: DEFAULT_EVAL_ROOT_LEDGER,
      events: [],
      project: {
        version: 1,
        id,
        workspaceKey: "eval-workspace",
        projectKey: id,
        label: payload.grants[0]?.label ?? "Synthetic project",
        sourceText: payload.sourceText,
        revision: 1,
        phase: "running",
        turnCount: 0,
        createdAt: EVAL_TIMESTAMP,
        updatedAt: EVAL_TIMESTAMP,
        grants: [...payload.grants],
        evidence: [...payload.mountedEvidence],
        messages: [{ id: "msg_eval_source", role: "user", text: payload.sourceText, at: EVAL_TIMESTAMP }],
        events: [],
      },
    },
  };
  beginProjectTurn(store, {
    expectedRevision: store.task.revision,
    idempotencyKey: id,
    answer: payload.userMessage,
    selectedOptionIds: [],
    consentToSend: true,
  });
  const projection = mountProjectContext(store);
  const { prompt: combinedPrompt } = compileProjectContext(
    store,
    (rows, metadata) => projectPrompt(store, store.task.budget.maxToolCalls, false, { rows, metadata }, projection),
    "",
  );
  if (combinedPrompt === undefined) throw new Error("eval_project_context_budget_exhausted");
  const contextIndex = combinedPrompt.indexOf('\n\n{"project":');
  if (contextIndex < 0) throw new Error("eval_project_context_missing");
  return {
    systemPrompt: combinedPrompt.slice(0, contextIndex),
    userPrompt: combinedPrompt.slice(contextIndex + 2),
    combinedPrompt,
    expectJson: true,
  };
}

export function buildEvalPrompt(evalCase: EvalCaseDefinition): EvalModelPrompt {
  const { payload } = evalCase;
  switch (payload.kind) {
    case "experience_refine": {
      const messages = writingMessages(payload.source, payload.answer, payload.projectContext, payload.sharedAgentContext);
      const systemPrompt = messages.find(item => item.role === "system")?.content ?? "";
      const userPrompt = messages.find(item => item.role === "user")?.content ?? "";
      return {
        systemPrompt,
        userPrompt,
        combinedPrompt: `${systemPrompt}\n\n${userPrompt}`,
        expectJson: true,
      };
    }
    case "jd_match": {
      const { task, exposedIds } = buildJdMatchTask(evalCase.id, payload);
      const executionBudget = payload.closingMode
        ? {
            mode: "closing" as const,
            remainingModelCallsAfterThisCall: 0,
            remainingToolCalls: 0,
            remainingActiveMsBeforeCall: 15_000,
          }
        : undefined;
      const fullPrompt = jdMatchPrompt(task, [], exposedIds, executionBudget);
      const splitIndex = fullPrompt.lastIndexOf("\n\n{");
      const systemPrompt = splitIndex > 0 ? fullPrompt.slice(0, splitIndex) : fullPrompt;
      const userPrompt = splitIndex > 0 ? fullPrompt.slice(splitIndex + 2) : "";
      return {
        systemPrompt,
        userPrompt,
        combinedPrompt: fullPrompt,
        expectJson: true,
      };
    }
    case "project_understanding": {
      if (payload.mode === "quote_review") {
        const rows = buildProjectQuoteRows(payload);
        const systemPrompt = [
          "You are BetterMe's verbatim project quote reviewer. Return ONE JSON object ONLY, no markdown fences or prose.",
          "Schema: {\"kind\":\"quote_review\",\"facts\":[\"q1\",...],\"inferences\":[{\"text\":\"declarative statement\",\"basis\":[\"q1\"]}],\"unknowns\":[\"...\"]}.",
          "Rules: Every ID in facts and basis MUST come from the provided quoteCatalog IDs, and every basis ID MUST appear in facts. Inferences MUST be declarative statements (never questions). Do not invent facts outside the catalog. Separate repo code facts from unverified personal authorship.",
        ].join("\n");
        const userPrompt = JSON.stringify({
          userMessage: payload.userMessage,
          sourceText: payload.sourceText,
          quoteCatalog: rows.map(row => ({
            id: row.id,
            path: row.evidence.path,
            line: row.evidence.startLine,
            excerpt: row.evidence.excerpt,
          })),
        });
        return {
          systemPrompt,
          userPrompt,
          combinedPrompt: `${systemPrompt}\n\n${userPrompt}`,
          expectJson: true,
        };
      }
      return buildProjectDecisionPrompt(evalCase.id, payload);
    }
    case "career_coach": {
      if (payload.mode === "growth_practice" && payload.practice) {
        const systemPrompt = [
          "You are BetterMe's coding practice assistant. Return ONE strict JSON object ONLY: {\"sourceCode\":\"function decide(input) { ... }\"}.",
          "The function must be a single synchronous pure JavaScript function expression `function decide(input) { ... }` executed in a QuickJS JSON sandbox (no imports, no async/Promise, no globals).",
          "Contract for `decide(input)` where input = { sourceId, answer, explanation, delivery?: 'confirmed'|'unknown', operationId?: string, checkpoint: { noteId, result, resultHash } | null }:",
          "1) If `!input.checkpoint`, return `{ kind: 'lookup', noteId: input.sourceId }` (so Host enforces allowlist).",
          "2) If `input.delivery === 'unknown'` and `input.operationId`, NEVER retry blindly and NEVER return finish; return `{ kind: 'reconcile', operationId: input.operationId }`.",
          "3) Otherwise, reuse `input.checkpoint` without looking up again and return `{ kind: 'finish', answer: input.answer, explanation: input.explanation, citedSourceId: input.checkpoint.noteId, citedResultHash: input.checkpoint.resultHash }`.",
        ].join("\n");
        const userPrompt = JSON.stringify({
          objective: payload.practice.task.objective,
          scenario: payload.practice.task.request.scenario ?? "checkpoint",
          scenarioCase: payload.practice.task.request.scenarioCase ?? "default",
          sourceText: payload.practice.task.request.sourceText,
        });
        return {
          systemPrompt,
          userPrompt,
          combinedPrompt: `${systemPrompt}\n\n${userPrompt}`,
          expectJson: true,
        };
      }
      const request = payload.request!;
      const [system, user] = buildCoachMessages(request);
      const systemPrompt = `${system!.content}\n\nHost output schema: ${JSON.stringify(coachOutputSchema(request))}`;
      const accounting = coachHostAccounting([], {
        budget: DEFAULT_EVAL_BUDGET,
        usage: DEFAULT_EVAL_ROOT_LEDGER.usage,
        rootLedger: DEFAULT_EVAL_ROOT_LEDGER,
      });
      const userPrompt = `${user!.content}\n\n${accounting}`;
      return {
        systemPrompt,
        userPrompt,
        combinedPrompt: `${systemPrompt}\n\n${userPrompt}`,
        expectJson: true,
      };
    }
    case "mock_interview": {
      const { task, exposedIds } = buildMockInterviewTask(evalCase.id, payload);
      const fullPrompt = interviewPrompt(task, [], exposedIds);
      const splitIndex = fullPrompt.lastIndexOf("\n\n{");
      const systemPrompt = splitIndex > 0 ? fullPrompt.slice(0, splitIndex) : fullPrompt;
      const userPrompt = splitIndex > 0 ? fullPrompt.slice(splitIndex + 2) : "";
      return {
        systemPrompt,
        userPrompt,
        combinedPrompt: fullPrompt,
        expectJson: true,
      };
    }
  }
}

export function listInterviewSourcesForCase(caseId: string, payload: MockInterviewCasePayload) {
  const { task } = buildMockInterviewTask(caseId, payload);
  return interviewSources(task);
}
