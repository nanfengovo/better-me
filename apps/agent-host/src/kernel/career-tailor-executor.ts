import type { CareerTask, CareerTaskDecision, CareerToolArtifact, UnderstandingGrant } from "@better-me/agent-contracts";
import type { EvidenceBroker, EvidenceResult } from "../understanding/evidence-broker.js";
import type { SemanticVerifier } from "../verification/semantic-verifier.js";
import { CareerTaskError, digest, evidence, requireEvidence, safeCode, validateDraft } from "../tasks/evidence.js";
import { providerJournalFields } from "../tasks/provider-observation.js";
import {
  careerDecisionReservation,
  careerSourceVersions,
  careerToolAllowance,
  decisionTimeEstimate,
  type ClosingReservation,
} from "./budget-controller.js";
import { resolveScopedCapabilityVersions, type ScopedCapabilityDiscovery, type ScopedCapabilityVersion } from "./capability-discovery.js";
import { bindCareerAnchoredDraft, CareerOrdinaryDecisionInputSchema, careerToolError, localDecisionScope, reusableCareerObservation } from "./career-decision.js";
import { guardCareerToolRequest, recordCareerToolProgress } from "./career-progress-guard.js";
import { taskContext } from "./context.js";
import { checkedRead, finishModel, finishTool, measureContext, startCall } from "./career-execution-trace.js";
import { reviewCareerEvidence } from "./evidence-composition.js";
import { assembleDecisionPrompt, collectEvidence, event, fail, hold, type Change, type Store } from "./kernel-helpers.js";
import {
  localDecisionBudget,
  modelFinishReason,
  modelOutputIncomplete,
  modelOutputText,
  RejectedTaskModelOutput,
  type CareerTaskModelOutput,
  type CareerTaskReasoner,
} from "./model-protocol.js";
import { writingDraft, writingModelContract, writingPlan, writingPrompt } from "./resume-text.js";
import { focusedPlan, runFocusedRewrites, type RewriteStep } from "./focused-source-rewrite.js";
import { finalizeSourceRewrite } from "./resume-source-rewrite.js";
import { progressiveWritingReview } from "./progressive-writing-review.js";
import {
  failOnSemanticContradiction,
  runSemanticReview,
  semanticClaimHash,
  semanticContradictions,
  semanticRejection,
  semanticReviewPlan,
} from "./semantic-review.js";
import {
  buildTaskTool,
  invokeTaskTool,
  TASK_TOOL_BUILD_LIMIT,
  TASK_TOOL_EXECUTION_LIMIT,
  TOOL_QUALIFICATION_CASES,
  TOOL_RECIPE,
  type InternalVerification,
  type RecordVerification,
  type Reserve,
} from "./tool-builder.js";
import { executeTaskTool, taskTools } from "./tools.js";

export interface EffectiveCareerBudget {
  modelCalls: number;
  toolCalls: number;
  activeMs: number;
  rootLedger?: CareerTask["rootLedger"];
  account?: { remainingCalls: number | null; remainingToolCalls: number | null };
}

export interface ToolRecordView {
  artifact: CareerToolArtifact;
  status: "installed" | "revoked";
  sourceTaskId: string;
  approvedAt: string;
}

export interface CareerTailorExecutionHost {
  token: number;
  signal: AbortSignal;
  broker: EvidenceBroker;
  semanticVerifier?: SemanticVerifier;
  loadTask: () => Promise<Store>;
  checked: (fn: Change) => Promise<Store>;
  archivePrivate: (
    fn: (stored: Store, isCurrentOwner: boolean) => void | Promise<void>,
    rejected: boolean,
    mode: "always_private" | "private_when_late",
  ) => Promise<void>;
  effectiveAvailable: (s: Store) => Promise<EffectiveCareerBudget>;
  holdDecisionResources: (s: Store, slots: ClosingReservation) => Promise<void>;
  reserve: (s: Store, kind: "model" | "tool") => Promise<void>;
  checkEgress?: (grants: readonly UnderstandingGrant[], signal?: AbortSignal) => Promise<void>;
  capabilityDiscovery: (s: Store, pendingModelDispatch?: boolean, pendingToolReservation?: boolean) => Promise<ScopedCapabilityDiscovery>;
  toolRecord: (versionId: string) => Promise<ToolRecordView | undefined>;
  authorizedToolArtifact: (s: Store, versionId: string) => Promise<CareerToolArtifact>;
  reasoner: CareerTaskReasoner;
  readLocalChatWindow?: (signal: AbortSignal) => Promise<number | undefined>;
}

async function careerModelResponse(
  host: CareerTailorExecutionHost,
  call: number,
  phase: "decision" | "tool_source",
  invoke: () => Promise<CareerTaskModelOutput>,
): Promise<CareerTaskModelOutput> {
  const started = performance.now();
  let response: CareerTaskModelOutput;
  let rejected: RejectedTaskModelOutput | undefined;
  try {
    response = await invoke();
  } catch (error) {
    if (!(error instanceof RejectedTaskModelOutput)) throw error;
    response = error.output;
    rejected = error;
  }
  const out = modelOutputText(response);
  const observedWallMs = Math.max(1, Math.ceil(performance.now() - started));
  await host.archivePrivate(
    (stored, current) => {
      if (current) finishModel(stored, call, response, observedWallMs);
      stored.recent.push({
        kind: "career_model_receipt",
        modelCall: call,
        phase,
        runGeneration: host.token,
        late: !current,
        outputHash: digest(out),
        outputBytes: Buffer.byteLength(out),
        finishReason: modelFinishReason(response),
        disposition: "returned",
        observedWallMs,
        ...providerJournalFields(response, call),
      });
    },
    Boolean(rejected),
    "private_when_late",
  );
  if (rejected) throw rejected;
  return response;
}

function markCareerDecision(s: Store, call: number, disposition: string) {
  const row = s.recent.find(value => {
    const r = value as Record<string, unknown> | null;
    return r?.kind === "career_model_receipt" && r.modelCall === call && r.runGeneration === s.runGeneration && r.late === false && r.phase === "decision";
  }) as Record<string, unknown> | undefined;
  if (!row || row.disposition !== "returned") fail("invalid_model_receipt", 503);
  row!.disposition = disposition;
}

async function reserveCareerVerification(
  host: CareerTailorExecutionHost,
  detail: string,
  verification: InternalVerification,
): Promise<number> {
  const state = await host.checked(async s => {
    await host.reserve(s, "tool");
    s.recent.push({ kind: "career_internal_tool_result", call: s.task.usage.toolCalls, status: "reserved", runGeneration: host.token, ...verification });
    startCall(s, detail, { phase: "verify", attempt: verification.check === "qualification" ? verification.attempt : 1 });
  });
  return state.task.usage.toolCalls;
}

async function recordCareerVerification(
  host: CareerTailorExecutionHost,
  call: number,
  result: Parameters<RecordVerification>[1],
): Promise<void> {
  await host.checked(s => {
    const row = s.recent.find(value => {
      const r = value as Record<string, unknown> | null;
      return r?.kind === "career_internal_tool_result" && r.call === call && r.runGeneration === host.token && r.status === "reserved";
    }) as Record<string, unknown> | undefined;
    if (!row) fail("invalid_verification_receipt", 503);
    Object.assign(row!, { status: "observed", result });
    finishTool(s, call, result.verified, result.verified ? "Verification passed." : "Verification failed.");
  });
}

async function semanticDraftReview(host: CareerTailorExecutionHost, draft: NonNullable<CareerTask["draft"]>) {
  const state = await host.checked(() => {});
  const plan = semanticReviewPlan(state.task, draft);
  return runSemanticReview(draft, plan, host.semanticVerifier, {
    signal: host.signal,
    available: async () => {
      let capacity = { toolCalls: 0, activeMs: 0 };
      await host.checked(async s => {
        const available = await host.effectiveAvailable(s);
        capacity = { toolCalls: available.toolCalls, activeMs: available.activeMs };
      });
      return capacity;
    },
    reserve: item =>
      reserveCareerVerification(host, `Local semantic entailment check · ${item.patchId} sentence ${item.sentenceIndex + 1}`, {
        check: "semantic_entailment",
        patchId: item.patchId,
        sentenceIndex: item.sentenceIndex,
        premiseHash: item.premiseHash,
        claimHash: semanticClaimHash(item.claim),
      }),
    record: (call, result) => recordCareerVerification(host, call, result),
  });
}

function semanticDraftEvent(review: NonNullable<NonNullable<CareerTask["draft"]>["semanticReview"]>) {
  if (review.status === "unavailable") return `Local semantic check did not run (${review.reason}); deterministic guards only.`;
  const unchecked = review.findings.filter(item => item.verdict === "unchecked").length;
  return `Local semantic check: ${review.flaggedPatchIds.length} item(s) need per-item acknowledgement${
    unchecked ? `; ${unchecked} sentence(s) unchecked` : ""
  }. Not a certification.`;
}

async function recheckFiles(host: CareerTailorExecutionHost): Promise<void> {
  let timeLimited = false;
  const s = await host.checked(async current => {
    const available = await host.effectiveAvailable(current);
    const required = careerSourceVersions(current.task.evidence);
    const estimate = decisionTimeEstimate(current.recent);
    if (available.modelCalls < 1) fail(available.account?.remainingCalls === 0 ? "account_model_budget_exhausted" : "model_call_budget");
    if (available.toolCalls < required) fail((available.account?.remainingToolCalls ?? Infinity) < required ? "account_tool_budget_exhausted" : "tool_call_budget");
    if (estimate !== undefined && available.activeMs < estimate) {
      timeLimited = true;
      event(current.task, "budget", `Estimated next decision ${estimate}ms exceeds remaining active time ${available.activeMs}ms; preserved evidence without another model dispatch.`);
      return;
    }
    await host.holdDecisionResources(current, careerDecisionReservation(available, required, estimate));
  });
  const checked = new Set<string>();
  if (timeLimited) fail("career_closing_budget");
  for (const e of s.task.evidence.filter(x => x.sourceId.startsWith("dir:"))) {
    const key = digest([e.sourceId, e.path, e.hash]);
    if (checked.has(key)) continue;
    checked.add(key);
    const grant = s.grants.find(g => `dir:${g.id}` === e.sourceId && !g.revokedAt);
    if (!grant || !e.path) fail("source_changed_new_comparison_required");
    const call = await reserveCareerVerification(host, "Revalidate previously cited file", {
      check: "source_version",
      sourceHash: e.hash,
      referenceHash: key,
    });
    let result: EvidenceResult;
    try {
      result = await host.broker.execute(grant!, { operation: "read", path: e.path, startLine: e.startLine, endLine: e.startLine }, host.signal);
    } catch (error) {
      host.signal.throwIfAborted();
      await recordCareerVerification(host, call, { verified: false, error: safeCode(error) });
      throw error;
    }
    const verified = result.evidence.some(x => x.hash === e.hash);
    await recordCareerVerification(
      host,
      call,
      verified ? { verified: true } : { verified: false, error: "source_changed_new_comparison_required" },
    );
    if (!verified) fail("source_changed_new_comparison_required");
  }
}

async function executeGeneratedTool(
  host: CareerTailorExecutionHost,
  s: Store,
  request: Extract<CareerTaskDecision, { kind: "tool" }>,
) {
  if (!taskTools(s.task).some(t => t.tool === request.tool)) fail("tool_not_granted", 403);
  let sourceModelCall = 0;
  const reserve: Reserve = async (kind, detail, verification, build) => {
    if (kind === "tool") {
      if (!verification) fail("invalid_verification_receipt", 503);
      return reserveCareerVerification(host, detail, verification!);
    }
    const current = await host.checked(async state => {
      const remaining = await host.effectiveAvailable(state);
      if (!careerToolAllowance(remaining, careerSourceVersions(state.task.evidence), { modelCalls: 1, toolCalls: TOOL_QUALIFICATION_CASES }, 0, decisionTimeEstimate(state.recent))) {
        fail("career_closing_budget", 422);
      }
      await host.holdDecisionResources(state, {
        modelCalls: 2,
        toolCalls: TOOL_QUALIFICATION_CASES + careerSourceVersions(state.task.evidence),
      });
      await host.reserve(state, "model");
      if (!build) fail("invalid_model_receipt", 503);
      startCall(state, detail, { phase: "tool_source", attempt: build.attempt, context: measureContext(state, build.prompt, "tool_source") });
    });
    return (sourceModelCall = current.task.usage.modelCalls);
  };
  const record: RecordVerification = (call, result) => recordCareerVerification(host, call, result);
  if (request.tool === "build_tool") {
    if (request.id !== TOOL_RECIPE) fail("tool_recipe_not_supported", 422);
    let reusable: ScopedCapabilityVersion | undefined;
    await host.checked(async current => {
      const catalog = await host.capabilityDiscovery(current);
      reusable = catalog.versions[0];
      if (reusable) {
        event(current.task, "decision", `Existing qualified version ${reusable.versionId} matches ${TOOL_RECIPE}; no generation or qualification dispatched.`);
        return;
      }
      if (catalog.assessment === "unavailable") fail("tool_version_unavailable", 409);
      const used = (current.task.toolUsage ??= { builds: 0, executions: 0 });
      if (used.builds >= TASK_TOOL_BUILD_LIMIT) fail("tool_build_limit", 422);
      used.builds++;
    });
    if (reusable) return { evidence: [], detail: { ...reusable, status: "qualified", reuseExisting: true, actualInputVerified: false } };
    const artifact = await buildTaskTool(
      request.id ?? "",
      (text, signal, phase) => careerModelResponse(host, sourceModelCall, "tool_source", () => host.reasoner(text, signal, phase)),
      reserve,
      host.signal,
      record,
    );
    await host.checked(async current => {
      if ((await host.toolRecord(artifact.versionId))?.status === "revoked") fail("tool_version_revoked", 403);
      const artifacts = (current.task.tools ??= []);
      if (!artifacts.some(t => t.versionId === artifact.versionId)) artifacts.push(artifact);
      event(current.task, "decision", `Qualified task-local ${artifact.versionId}; ${artifact.testsPassed}/${artifact.testsTotal} frozen cases. Not installed.`);
    });
    const { source: _, ...view } = artifact;
    return { evidence: [], detail: view };
  }
  const versionId = request.id ?? "";
  const material = s.task.materials.find(m => m.id === request.materialId);
  if (!material) fail("material_not_granted", 403);
  const artifact = await host.authorizedToolArtifact(s, versionId);
  await host.checked(current => {
    const used = (current.task.toolUsage ??= { builds: 0, executions: 0 });
    if (used.executions >= TASK_TOOL_EXECUTION_LIMIT) fail("tool_execution_limit", 422);
    used.executions++;
  });
  const records = await invokeTaskTool(artifact!, material!.text, reserve, host.signal, record);
  const offset = request.offset ?? 0;
  const length = Math.min(40, request.length ?? 40);
  const page = records.slice(offset, offset + length);
  if ((await host.toolRecord(artifact!.versionId))?.status === "revoked") fail("tool_version_revoked", 403);
  return {
    evidence: page.map(row => evidence(material!.kind, `material:${material!.id}`, material!.label, material!.text, row.line, row.line)),
    detail: {
      versionId: artifact!.versionId,
      sourceHash: artifact!.sourceHash,
      records: page,
      total: records.length,
      nextOffset: offset + length < records.length ? offset + length : null,
      derived: true,
      actualInputVerified: true,
    },
  };
}

export async function executeCareerTailorTask(host: CareerTailorExecutionHost, initialRecheck: boolean): Promise<void> {
  let recheck = initialRecheck;
  const initial = await host.loadTask();
  if (initial.task.workflow) {
    let plan: ReturnType<typeof focusedPlan>;
    const snapshot = await host.checked(async state => {
      if (state.task.writingConfirmation && state.task.writingPolicy === "source_rewrite") {
        plan = focusedPlan(state.task, (await host.effectiveAvailable(state)).modelCalls, state.focusedRestart);
        if (state.focusedRestart && !plan) fail("checkpoint_source_unavailable");
      }
    });
    const phase = snapshot.task.writingConfirmation ? "resume_text_draft" : "resume_text_plan";
    const memoryVersion = digest(snapshot.task.memoryMount ?? null);
    const checkMemory = (task: CareerTask) => {
      if (plan && digest(task.memoryMount ?? null) !== memoryVersion) fail("task_memory_invalidated");
    };
    let incomplete = false;
    let finishReason: string | undefined;

    async function request(step?: RewriteStep): Promise<unknown> {
      if (incomplete) return;
      let compiled: { prompt: string; sequence: number } | undefined;
      const s = await host.checked(async state => {
        checkMemory(state.task);
        if (step?.attempt === 2) {
          const available = await host.effectiveAvailable(state);
          if (available.modelCalls <= step.remainingRequired) return;
        }
        if (host.checkEgress) await host.checkEgress(state.grants, host.signal);
        await host.reserve(state, "model");
        const text = step?.prompt ?? writingPrompt(state.task);
        const dispatchPhase = step?.contract.mode ?? phase;
        const entry = startCall(state, step ? `Text ${step.contract.mode}, attempt ${step.attempt}.` : `Text ${phase}.`, {
          phase: dispatchPhase, attempt: step?.attempt ?? 1, context: measureContext(state, text, dispatchPhase, step?.fieldId),
        });
        if (step) (state.rewriteCursors ??= {})[entry.sequence] = {
          fieldId: step.fieldId, sentenceIndex: step.sentenceIndex, attempt: step.attempt, issue: step.issue,
        };
        compiled = { prompt: text, sequence: entry.sequence };
      });
      if (!compiled) return;
      const { prompt: requestPrompt, sequence: modelSequence } = compiled;
      const started = performance.now();
      let response: CareerTaskModelOutput;
      let rejected: RejectedTaskModelOutput | undefined;
      try {
        response = await host.reasoner(requestPrompt, host.signal, phase, undefined, undefined, step?.contract ?? writingModelContract(s.task));
      } catch (error) {
        if (!(error instanceof RejectedTaskModelOutput)) throw error;
        response = error.output;
        rejected = error;
      }
      const out = modelOutputText(response);
      const oversized = out.length > 126000;
      const providerFields = providerJournalFields(response, s.task.usage.modelCalls);
      const elapsedMs = Math.max(1, Math.ceil(performance.now() - started));
      await host.archivePrivate(
        (stored, current) => {
          if (current) finishModel(stored, s.task.usage.modelCalls, response, elapsedMs);
          stored.recent.push({
            modelSequence,
            writingPhase: phase,
            ...(step ? { writingStep: step.contract.mode, attempt: step.attempt } : {}),
            ...(oversized
              ? {
                  outputOverflow: true,
                  outputHash: digest(out),
                  outputBytes: Buffer.byteLength(out),
                }
              : { output: out }),
            finishReason: modelFinishReason(response),
            runGeneration: host.token,
            late: !current,
            ...providerFields,
          });
        },
        Boolean(rejected),
        "private_when_late",
      );
      if (rejected) throw rejected;
      await host.checked(() => {});
      if (oversized) fail("decision_too_large", 422);
      incomplete = modelOutputIncomplete(response);
      if (incomplete) {
        finishReason = modelFinishReason(response);
        return;
      }
      try {
        return JSON.parse(out.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/, ""));
      } catch {
        fail("invalid_json", 422);
      }
    }

    const progressive = progressiveWritingReview(snapshot.task, draft => semanticDraftReview(host, draft));
    let raw = plan ? await runFocusedRewrites(snapshot.task, plan, request, async patch => {
      const partial = await progressive.add(patch);
      await host.checked(state => {
        checkMemory(state.task);
        // A running draft is a read-only preview. Creating a draft event or
        // checkpoint here would make a partial version eligible for replay.
        state.task.draft = partial;
      });
    }) : await request();
    if (incomplete && !plan) {
      raw = snapshot.task.writingConfirmation ? { kind: "grounded_edits", selectedIds: [] } : { kind: "field_plan", selections: [], questions: [] };
    }
    let writing: NonNullable<CareerTask["draft"]> | undefined;
    await host.checked(state => {
      checkMemory(state.task);
      if (state.task.writingConfirmation) writing = writingDraft(state.task, raw);
    });
    const writingReview = writing ? await progressive.finish(writing) : undefined;
    await host.checked(state => {
      checkMemory(state.task);
      if (incomplete) {
        state.recent.push({ kind: "writing_fallback", phase, reason: finishReason, runGeneration: host.token });
        event(
          state.task,
          "decision",
          state.task.writingConfirmation
            ? "Incomplete output omitted. Retained independently validated proposals for review."
            : "Incomplete model output retained. Full field inventory requires manual selection.",
        );
      }
      if (state.task.writingConfirmation) {
        if (!writing || !writingReview) fail("writing_draft_changed");
        state.task.draft = state.task.writingPolicy === "source_rewrite"
          ? finalizeSourceRewrite(state.task, writing!, writingReview!)
          : { ...writing!, semanticReview: writingReview! };
        hold(state, "awaiting_review");
        event(state.task, "draft", "Confirmed text draft ready; original resume, jobs and long-term facts unchanged.");
        event(state.task, "tool_result", semanticDraftEvent(writingReview!));
      } else {
        state.task.writingPlan = writingPlan(state.task, raw);
        state.task.question = "请核对选材与实际补充；未知可以明确写未知。";
        state.task.questionEvidenceIds = [];
        hold(state, "awaiting_answer");
        event(state.task, "question", "Selection and omissions ready. Explicit answer confirmation is required before drafting.");
      }
    });
    return;
  }

  if (initial.pendingRead) {
    const read = checkedRead(initial.pendingRead);
    if (!read || initial.grants.length) fail("checkpoint_source_unavailable");
    await recheckFiles(host);
    if (!await runRequestedTool(host, initial, read)) return;
    recheck = false;
  }
  if (recheck) await recheckFiles(host);
  const localWindow = !initial.task.materials.length && !initial.task.directories.length && !initial.grants.length &&
    !initial.task.toolPolicy?.allowBuild && !initial.task.toolPolicy?.installedVersionIds.length
    ? await host.readLocalChatWindow?.(host.signal) : undefined;
  let repairs = 0;
  for (;;) {
    if (!recheck) await recheckFiles(host);
    recheck = false;
    let decisionPrompt = "";
    let decisionBudget: ReturnType<typeof localDecisionBudget> | undefined;
    let scope: ReturnType<typeof localDecisionScope> | undefined;
    const s = await host.checked(async state => {
      if (host.checkEgress) await host.checkEgress(state.grants, host.signal);
      const projection = taskContext(state.task, state.recent);
      const mounted = projection.evidence;
      for (const item of mounted) collectEvidence(state.task, item);
      state.exposedEvidenceIds = [...new Set([...(state.exposedEvidenceIds ?? []), ...mounted.map(item => item.id)])];
      await host.reserve(state, "model");
      const discovery = await host.capabilityDiscovery(state, true);
      state.task.rootLedger = (await host.effectiveAvailable(state)).rootLedger;
      const assembly = assembleDecisionPrompt(state, discovery, projection);
      decisionPrompt = assembly.text;
      const dispatch = startCall(state, `Model decision ${state.task.usage.modelCalls}/${state.task.budget.maxModelCalls}; shared root ledger`, {
        phase: "decision", context: measureContext(state, decisionPrompt, "decision", undefined, assembly.savedRuleBytes),
      });
      if (localWindow && dispatch.trace?.context) {
        scope = localDecisionScope(state, assembly);
        decisionBudget = localDecisionBudget(decisionPrompt, localWindow, scope);
        dispatch.trace.context.budget = decisionBudget;
      }
    });
    const modelCall = s.task.usage.modelCalls;
    const response = await careerModelResponse(host, modelCall, "decision", () => host.reasoner(decisionPrompt, host.signal, "decision",
      undefined, undefined, decisionBudget && {
        mode: "local_decision_budget", nativeWindow: decisionBudget.windowTokens, replyTokens: decisionBudget.replyTokens, scope,
      }));
    const out = modelOutputText(response);
    if (modelOutputIncomplete(response)) {
      const oversizedIncomplete = out.length > 126000;
      await host.checked(state => {
        markCareerDecision(state, modelCall, "incomplete");
        state.recent.push(
          oversizedIncomplete
            ? { incompleteModelOutputOverflow: true, outputHash: digest(out), outputBytes: Buffer.byteLength(out), finishReason: modelFinishReason(response) }
            : { incompleteModelOutput: out, finishReason: modelFinishReason(response) },
        );
      });
      fail("model_output_incomplete", 422);
    }
    let decision;
    try {
      if (out.length > 126000) fail("decision_too_large", 422);
      const clean = out.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/, "");
      const raw = JSON.parse(clean);
      const parsed = CareerOrdinaryDecisionInputSchema.safeParse(raw);
      if (!parsed.success) fail("invalid_decision", 422);
      decision = parsed.data!;
      if (decision.kind === "tool" && decision.tool !== "review_evidence" && (decision.requirementId !== undefined || decision.evidenceIds !== undefined)) {
        fail("invalid_decision", 422);
      }
      if (decision.kind === "ask_user") {
        const q = decision;
        if (!s.task.evidence.some(e => e.kind === "job") || !s.task.evidence.some(e => e.kind === "resume")) fail("read_job_and_resume_first", 422);
        if (s.task.evidence.filter(e => e.sourceId.startsWith("answer:")).length && s.task.events.some(e => e.kind === "question" && e.detail === q.question)) {
          fail("question_already_answered", 422);
        }
        await host.checked(state => {
          requireEvidence(state.task, q.evidenceIds, state.exposedEvidenceIds);
          markCareerDecision(state, modelCall, "ask_user");
          state.task.question = q.question;
          state.task.questionEvidenceIds = q.evidenceIds;
          hold(state, "awaiting_answer");
          event(state.task, "question", q.question);
        });
        return;
      }
      if (decision.kind === "draft" || decision.kind === "draft_from_anchor") {
        const proposal = decision;
        let draft!: NonNullable<CareerTask["draft"]>;
        await host.checked(state => {
          draft = validateDraft(state.task, proposal.kind === "draft" ? proposal : bindCareerAnchoredDraft(state, proposal), state.exposedEvidenceIds);
        });
        const semanticReview = await semanticDraftReview(host, draft);
        if (semanticContradictions(semanticReview).length) {
          await host.checked(state => {
            state.recent.push(semanticRejection(semanticReview, host.token));
          });
          failOnSemanticContradiction(semanticReview);
        }
        await host.checked(state => {
          state.task.draft = { ...draft, semanticReview };
          markCareerDecision(state, modelCall, "draft");
          hold(state, "awaiting_review");
          event(state.task, "draft", "Draft is ready for line-by-line human review; nothing saved to a resume.");
          event(state.task, "tool_result", semanticDraftEvent(semanticReview));
        });
        return;
      }
    } catch (e) {
      if (e instanceof CareerTaskError && e.status !== 422) throw e;
      const code = e instanceof SyntaxError ? "invalid_json" : safeCode(e);
      await host.checked(state => {
        markCareerDecision(state, modelCall, "rejected");
        state.recent.push({ decisionRejected: code, runGeneration: state.runGeneration, modelCall });
        event(state.task, "decision", `Rejected decision: ${code}.`);
      });
      if (++repairs > 2) fail("decision_repair_exhausted", 422);
      continue;
    }
    if (!await runRequestedTool(host, s, decision!, modelCall)) return;
  }
}

/** A read selected by the user and a fresh model tool choice share the same
 * tool checks, budget reservation, immutable result receipt and progress guard. */
async function runRequestedTool(host: CareerTailorExecutionHost, s: Store,
  request: Extract<CareerTaskDecision, { kind: "tool" }>, modelCall?: number): Promise<boolean> {
  let refreshed: ScopedCapabilityDiscovery | undefined;
  let reused: ReturnType<typeof reusableCareerObservation>;
  let deferred = false;
  let maxEvidenceFiles: number | undefined;
  const reserved = await host.checked(async current => {
    if (modelCall === undefined) {
      if (!current.pendingRead || digest(current.pendingRead) !== digest(request)) fail("checkpoint_source_unavailable");
      if (host.checkEgress) await host.checkEgress(current.grants, host.signal);
      delete current.pendingRead;
    }
    if (!guardCareerToolRequest(current, request)) {
      if (modelCall !== undefined) markCareerDecision(current, modelCall, "rejected");
      return;
    }
    reused = reusableCareerObservation(current, request);
    const remaining = await host.effectiveAvailable(current);
    const sourceVersions = careerSourceVersions(current.task.evidence);
    const estimate = decisionTimeEstimate(current.recent);
    const grounded = current.task.evidence.some(e => e.kind === "job") && current.task.evidence.some(e => e.kind === "resume");
    const catalog = request.tool === "build_tool" && request.id === TOOL_RECIPE ? await host.capabilityDiscovery(current) : undefined;
    const cost = {
      modelCalls: catalog && !catalog.versions.length ? 1 : 0,
      toolCalls: reused ? 0 : catalog && !catalog.versions.length ? 1 + TOOL_QUALIFICATION_CASES : request.tool === "use_tool" ? 2 : 1,
    };
    if (request.tool === "search_directory") maxEvidenceFiles = Math.min(20, Math.max(0, remaining.toolCalls - cost.toolCalls - sourceVersions));
    const newVersions = request.tool === "read_file" ? 1 : request.tool === "search_directory" ? maxEvidenceFiles! : 0;
    const closingProtected =
      grounded || Boolean(catalog) || request.tool === "use_tool" || request.tool === "read_file" || request.tool === "search_directory";
    if (closingProtected && (!careerToolAllowance(remaining, sourceVersions, cost, newVersions, estimate) || (request.tool === "search_directory" && maxEvidenceFiles === 0))) {
      deferred = true;
      if (modelCall !== undefined) markCareerDecision(current, modelCall, "rejected");
      current.recent.push({
        decisionRejected: "career_closing_budget",
        runGeneration: current.runGeneration,
        modelCall,
        deferredRequest: request,
        remaining,
        requiredSourceVersions: sourceVersions,
        estimatedDecisionMs: estimate,
      });
      event(current.task, "budget", "Deferred investigation to protect the next verified decision; existing evidence and cumulative usage retained.");
      if (remaining.modelCalls < 1 || remaining.toolCalls < sourceVersions) {
        hold(current, "budget_exhausted", "career_closing_budget");
        event(current.task, "stopped", "No affordable verified decision remains; resume explicitly after adjusting the budget.");
      }
      return;
    }
    await host.holdDecisionResources(current, {
      modelCalls: Math.min(remaining.modelCalls, cost.modelCalls + 1),
      toolCalls: Math.min(remaining.toolCalls, cost.toolCalls + sourceVersions + newVersions),
    });
    if (reused) {
      if (modelCall !== undefined) markCareerDecision(current, modelCall, "reused");
      current.recent.push({ kind: "career_observation_reuse", runGeneration: current.runGeneration, request, ...reused });
      event(current.task, "decision", `Reused exact pinned observation from tool call ${reused.originalCall}; no new tool dispatch.`);
      if (!grounded && remaining.toolCalls === 0) {
        const code = remaining.account?.remainingToolCalls === 0 ? "account_tool_budget_exhausted" : "tool_call_budget";
        deferred = true;
        hold(current, "budget_exhausted", code);
        event(current.task, "stopped", "Required JD/resume evidence is still missing and no new tool call is available; retained the existing observation for explicit resumption.");
      } else {
        recordCareerToolProgress(current, request, "unchanged");
      }
      return;
    }
    if (request.tool === "discover_tools") refreshed = await host.capabilityDiscovery(current, false, true);
    await host.reserve(current, "tool");
    if (modelCall !== undefined) markCareerDecision(current, modelCall, "tool_dispatched");
    current.recent.push({ request, call: current.task.usage.toolCalls, status: "reserved", runGeneration: current.runGeneration });
    const requestHash = digest(request);
    const failures = current.recent.filter(row => {
      const previous = row as { request?: unknown; result?: { error?: unknown }; runGeneration?: number };
      return previous?.runGeneration === current.runGeneration && previous.result?.error &&
        previous.request && digest(previous.request) === requestHash;
    });
    startCall(current, request.tool, { phase: "tool", attempt: failures.length + 1 });
  });
  if (reserved.task.status !== "running") return false;
  if (deferred || reused) return true;
  const observationIndex = reserved.recent.length - 1;
  let result: Awaited<ReturnType<typeof executeTaskTool>>;
  try {
    result =
      request.tool === "review_evidence"
        ? { evidence: [], detail: { error: "review_not_executed" } }
        : refreshed
          ? {
              evidence: [],
              detail: {
                availableTools: taskTools(reserved.task, refreshed),
                capabilityDiscovery: refreshed,
                ...(request.id && request.id !== TOOL_RECIPE ? { requestedRecipe: "unsupported_recipe" } : {}),
              },
            }
          : request.tool === "build_tool" || request.tool === "use_tool"
            ? await executeGeneratedTool(host, s, request)
            : await executeTaskTool(s.task, s.grants, host.broker, request, host.signal, s.statements, maxEvidenceFiles);
  } catch (e) {
    host.signal.throwIfAborted();
    if (["source_changed_new_comparison_required", "tool_version_revoked", "interaction_lease_invalid"].includes(safeCode(e))) throw e;
    result = { evidence: [], detail: careerToolError(safeCode(e)) };
  }
  const observed = await host.checked(async state => {
    if (request.tool === "review_evidence") {
      try {
        const { versions } = await resolveScopedCapabilityVersions(state.task, versionId => host.toolRecord(versionId));
        result = reviewCareerEvidence(state.task, state.recent, state.exposedEvidenceIds ?? [], state.statements ?? {}, versions, request);
      } catch (error) {
        result = { evidence: [], detail: careerToolError(safeCode(error)) };
      }
    }
    if (
      (request.tool === "build_tool" || request.tool === "use_tool") &&
      typeof result.detail === "object" &&
      result.detail &&
      "versionId" in result.detail &&
      typeof result.detail.versionId === "string"
    ) {
      const current = await host.authorizedToolArtifact(state, result.detail.versionId);
      if (!("sourceHash" in result.detail) || current.sourceHash !== result.detail.sourceHash) fail("tool_artifact_changed", 409);
    }
    const before = state.task.evidence.length;
    const failed = result.detail && typeof result.detail === "object" && "error" in result.detail;
    const requestHash = digest(request);
    const resultHash = digest(result.detail ?? null);
    const sameResult = state.recent.some(value => {
      const observation = value as { runGeneration?: number; status?: string; request?: unknown; result?: unknown };
      return observation?.runGeneration === state.runGeneration && observation.status === "observed" &&
        observation.request !== undefined && digest(observation.request) === requestHash && digest(observation.result ?? null) === resultHash;
    });
    for (const item of result.evidence) collectEvidence(state.task, item);
    state.recent[observationIndex] = {
      request,
      call: reserved.task.usage.toolCalls,
      status: "observed",
      tool: request.tool,
      runGeneration: state.runGeneration,
      evidenceIds: result.evidence.map(item => item.id),
      result: result.detail,
    };
    const advanced = !failed && (state.task.evidence.length > before ||
      !sameResult && ["build_tool", "use_tool", "review_evidence", "decompose_job", "list_evidence", "discover_tools"].includes(request.tool));
    recordCareerToolProgress(state, request, failed ? "contract_error" : advanced ? "advanced" : "unchanged");
    finishTool(
      state,
      reserved.task.usage.toolCalls,
      !failed,
      `${request.tool}: ${result.evidence.length} evidence item(s); ${
        typeof result.detail === "object" && result.detail && "error" in result.detail ? String(result.detail.error) : "returned"
      }`,
      result.evidence.map(item => item.id),
    );
  });
  return observed.task.status === "running";
}
