import { localProjectTurn } from "./local-project-turn.js";
import { randomUUID } from "node:crypto";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import type { ProjectUnderstandingTask, UnderstandingGrant } from "@better-me/agent-contracts";
import type { EvidenceBroker, EvidenceResult } from "../understanding/evidence-broker.js";
import { digest, safeCode } from "../tasks/evidence.js";
import { providerJournalFields } from "../tasks/provider-observation.js";
import { traceModelInput, traceModelReturn } from "./agent-execution-trace.js";
import { decisionTimeEstimate, projectClosingPlan, projectReadAllowance, type ClosingReservation } from "./budget-controller.js";
import { date, event, fail, hold, type Store } from "./kernel-helpers.js";
import { careerTaskProtocol, modelFinishReason, modelOutputIncomplete, modelOutputText, type CareerTaskReasoner } from "./model-protocol.js";
import { DEFAULT_PROJECT_CONTEXT_BUDGET, sharedProjectInputPrefixBytes, compileProjectContext, type ProjectContextBudget } from "./project-context-compiler.js";
import { projectPassageMatches, reusableProjectObservation } from "./project-investigation.js";
import { checkQuoteProvenance, verifyProjectQuoteReview, type ProjectQuoteReview } from "./project-quote-review.js";
import {
  activeProjectEvidence,
  collectProjectEvidence,
  mountProjectContext,
  preserveConfirmedUnderstanding,
  projectDecision,
  projectExecution,
  projectHandle,
  projectInventoryQuoteCoverage,
  projectInventorySourceContract,
  projectPrivate,
  projectPrompt,
  projectProtocol,
  projectQuoteTurn,
  projectReadContract,
  projectReplyContract,
  requestedProjectRootList,
  protocolState,
  syncProjectCheckpoint,
  understandingHash,
  type ProjectStore,
} from "./project-understanding.js";

export function projectFiles(s: ProjectStore) {
  return [
    ...new Map(
      activeProjectEvidence(s)
        .filter(item => item.grantId !== "conversation")
        .map(item => [JSON.stringify([item.grantId, item.path, item.hash]), item]),
    ).values(),
  ];
}

export function recordProjectVerification(
  s: ProjectStore,
  item: { grantId: string; path: string; hash: string },
  call: number,
  check: "model_source_version" | "selected_quote" | "human_confirmation",
  verified: boolean,
) {
  s.recent.push({
    kind: "project_verification_result",
    call,
    check,
    grantId: item.grantId,
    path: item.path,
    hash: item.hash,
    result: verified ? { verified: true } : { error: { code: "source_changed_new_comparison_required" } },
  });
  event(s.task, "tool_result", `Project ${check} verification: ${verified ? "verified" : "source_changed_new_comparison_required"}.`);
}

export interface EffectiveProjectBudget {
  modelCalls: number;
  toolCalls: number;
  activeMs: number;
  rootLedger: NonNullable<ProjectUnderstandingTask["rootLedger"]>;
  account?: { remainingCalls: number | null; remainingToolCalls: number | null };
}

export interface ProjectExecutionHost {
  token: number;
  signal: AbortSignal;
  broker: EvidenceBroker;
  localWindow?:()=>Promise<number|undefined>;
  projectContextBudget?: ProjectContextBudget;
  checkedProject: (fn: (s: Store<ProjectUnderstandingTask>) => void | Promise<void>) => Promise<Store<ProjectUnderstandingTask>>;
  effectiveAvailable: (s: Store<ProjectUnderstandingTask>) => Promise<EffectiveProjectBudget>;
  holdAccountResources: (s: Store<ProjectUnderstandingTask>, slots: ClosingReservation) => Promise<void>;
  reserve: (s: Store<ProjectUnderstandingTask>, kind: "model" | "tool") => Promise<void>;
  checkEgress?: (grants: readonly UnderstandingGrant[], signal?: AbortSignal) => Promise<void>;
  preserveOverflow: (
    s: Store<ProjectUnderstandingTask>,
    output: string,
    runGeneration: number,
    providerFields: ReturnType<typeof providerJournalFields>,
  ) => Promise<void>;
  reasoner: CareerTaskReasoner;
}

async function recheckProjectFiles(host: ProjectExecutionHost): Promise<void> {
  const current = await host.checkedProject(() => {});
  for (const item of projectFiles(current)) {
    const grant = current.grants.find(g => g.id === item.grantId && !g.revokedAt);
    if (!grant) fail("source_changed_new_comparison_required");
    const reserved = await host.checkedProject(async s => {
      await host.reserve(s, "tool");
      event(s.task, "tool_call", "Revalidate project source before model send.");
    });
    let result: EvidenceResult | undefined;
    try {
      result = await host.broker.execute(
        grant!,
        { operation: "read", path: item.path, startLine: item.startLine, endLine: item.startLine },
        host.signal,
      );
    } catch {
      host.signal.throwIfAborted();
    }
    const verified = Boolean(result?.evidence.some(value => value.hash === item.hash));
    await host.checkedProject(s => recordProjectVerification(s, item, reserved.task.usage.toolCalls, "model_source_version", verified));
    if (!verified) fail("source_changed_new_comparison_required");
  }
}

async function verifyProjectQuoteFiles(host: ProjectExecutionHost, rows: ProjectQuoteReview["evidence"]): Promise<void> {
  for (const row of rows) {
    const state = await host.checkedProject(async s => {
      await host.reserve(s, "tool");
      event(s.task, "tool_call", "Verify selected quote at its original file coordinates.");
    });
    const grant = state.grants.find(item => item.id === row.grantId && !item.revokedAt);
    if (!grant || row.startOffset === undefined || row.endOffset === undefined) fail("source_changed_new_comparison_required");
    let reread: EvidenceResult | undefined;
    try {
      reread = await host.broker.execute(
        grant!,
        { operation: "read", path: row.path, offset: row.startOffset, length: row.endOffset! - row.startOffset! },
        host.signal,
      );
    } catch {
      host.signal.throwIfAborted();
    }
    const verified = Boolean(
      reread?.evidence.some(
        item =>
          item.hash === row.hash &&
          item.startOffset === row.startOffset &&
          item.endOffset === row.endOffset &&
          item.startLine === row.startLine &&
          item.endLine === row.endLine &&
          item.excerpt === row.excerpt,
      ),
    );
    await host.checkedProject(s => recordProjectVerification(s, row, state.task.usage.toolCalls, "selected_quote", verified));
    if (!verified) fail("source_changed_new_comparison_required");
  }
}

export async function executeProjectTask(host: ProjectExecutionHost): Promise<void> {
  let previousModelInput: Buffer | undefined;
  for (;;) {
    const initial = await host.checkedProject(s => {
      const execution = projectExecution(s);
      if (execution.batch || execution.forceSynthesis || execution.modelPending) return;
      const request = requestedProjectRootList(s);
      if (request) {
        execution.batch = { requests: [request], cursor: 0, unchangedReads: 0 };
        s.recent.push({ kind: "project_requested_root_list", turn: s.task.project.turnCount });
        event(s.task, "decision", "按用户指示先列出当前已获准的目录。");
        syncProjectCheckpoint(s);
        return;
      }
      if (s.recent.slice(projectPrivate(s).investigationStart).some(row =>
        (row as { kind?: string; phase?: string } | null)?.kind === "project_evidence_coverage" &&
        (row as { phase?: string }).phase === "refill_planned")) return;
      const coverage = projectInventoryQuoteCoverage(s);
      if (!coverage?.reads.length) return;
      const missing = coverage.targets.filter(target => !target.readEvidenceIds.length && !target.searchEvidenceIds.length);
      const terms = [...new Set(missing.map(target => target.term))];
      if (!terms.length) return;
      execution.batch = { purpose: "quote_coverage", cursor: 0, unchangedReads: 0,
        requests: terms.map(query => ({ grantId: coverage.grantId, operation: "search", path: "", query })) };
      s.recent.push({ kind: "project_evidence_coverage", phase: "refill_planned", turn: s.task.project.turnCount, ...coverage, terms });
      event(s.task, "decision", `已读正文未匹配 ${missing.length} 个原句目标的检索词，在当前授权目录内尝试一轮补查。`);
      syncProjectCheckpoint(s);
    });
    if (!projectExecution(initial).batch || projectExecution(initial).forceSynthesis) {
      const planned = await host.checkedProject(async s => {
        const execution = projectExecution(s);
        const checkpoint = s.task.project.checkpoint!;
        const available = await host.effectiveAvailable(s);
        const estimate = decisionTimeEstimate(s.recent, "project");
        const plan = projectClosingPlan(available, projectFiles(s).length, execution.forceSynthesis, estimate);
        checkpoint.closingReserve = plan.reserve;
        checkpoint.confirmationTools = plan.confirmationTools;
        syncProjectCheckpoint(s);
        if (!plan.canSummarize) {
          checkpoint.stopReason = "insufficient_budget";
          const code = !plan.timeFits
            ? "active_time_budget_estimate"
            : available.modelCalls < 1
              ? available.account?.remainingCalls === 0
                ? "account_model_budget_exhausted"
                : "model_call_budget"
              : (available.account?.remainingToolCalls ?? Infinity) < plan.requiredTools
                ? "account_tool_budget_exhausted"
                : "tool_call_budget";
          hold(s, "budget_exhausted", code);
          event(
            s.task,
            "budget",
            `已保存 ${checkpoint.evidenceIds.length} 段本轮证据；总结前还需要 ${plan.requiredTools} 次来源复核及 1 次模型调用。${
              !plan.timeFits ? `预计模型需 ${estimate ?? 0}ms，剩余活动时间 ${available.activeMs}ms。` : ""
            }`,
          );
          event(s.task, "stopped", s.task.error!);
          return;
        }
        await host.holdAccountResources(s, plan.reserve);
        if (plan.synthesize && !execution.forceSynthesis) {
          checkpoint.stopReason = "closing_reserve";
          event(s.task, "budget", "主动结束探索，预留来源复核与总结资源；不会再发起新的探索读取。");
        }
        execution.forceSynthesis = plan.synthesize;
        checkpoint.status = plan.synthesize ? "synthesizing" : "reading";
      });
      if (planned.task.status !== "running") return;
      await recheckProjectFiles(host);
      const window = await host.localWindow?.();
      let prepared: { local: ReturnType<typeof localProjectTurn>; prompt: string; modelInput: Buffer; quotation: ReturnType<typeof projectQuoteTurn>;
        sourceRead: ReturnType<typeof projectInventorySourceContract>; contract: Record<string, unknown> | undefined } | undefined;
      const state = await host.checkedProject(async s => {
        if (Buffer.byteLength(JSON.stringify(s)) > 8 * 1024 * 1024) fail("task_storage_budget");
        if (host.checkEgress) await host.checkEgress(s.grants, host.signal);
        const previousExposure = s.exposedEvidenceIds;
        const projection = mountProjectContext(s);
        const execution = projectExecution(s);
        const checkpoint = s.task.project.checkpoint!;
        const quotation = projectQuoteTurn(s, execution.forceSynthesis);
        const sourceRead = quotation?.kind === "read" ? quotation.contract : !quotation && !execution.forceSynthesis
          ? projectInventorySourceContract(s) : undefined;
        const contract = quotation?.contract ?? sourceRead ?? (execution.forceSynthesis ? projectReplyContract(s) : projectReadContract(s));
        const { toolCalls, rootLedger } = await host.effectiveAvailable(s);
        const local = window && !quotation && !sourceRead
          ? localProjectTurn(s, projection, execution.forceSynthesis ? 0 : toolCalls, window) : undefined;
        const protocol = careerTaskProtocol("project_understanding", undefined, local?.schema ?? contract);
        const overhead = [protocol.instructions, JSON.stringify(protocol.jsonSchema ?? toJsonSchema(protocol.schema))].join("\n\n");
        s.task.rootLedger = rootLedger;
        const policy = host.projectContextBudget ?? DEFAULT_PROJECT_CONTEXT_BUDGET;
        // The full protocol can be necessary for paging, remote grants or
        // quotation. Keep its immutable history and stop before charging if
        // even the maximum native local context cannot contain the evidence.
        const compiled = compileProjectContext(
          s,
          (rows, metadata) => projectPrompt(s, toolCalls, execution.forceSynthesis, { rows, metadata }, projection),
          overhead,
          window && !local ? {...policy,maxTextBytes: Math.min(policy.maxTextBytes, 29_000)} : policy,
          quotation?.prompt ?? local?.prompt,
        );
        if (compiled.prompt === undefined) {
          // The derived passages may remain in the evidence journal, but no
          // record becomes citable merely because an oversized prompt was prepared.
          s.exposedEvidenceIds = previousExposure;
          execution.modelPending = false;
          syncProjectCheckpoint(s);
          const unmountedPageIds = projection.retrieval.requestedPageEvidenceIds;
          s.recent.push({ kind: "project_context_receipt", turn: s.task.project.turnCount, planned: false,
            unmountedPageIds, ...compiled.receipt });
          hold(s, "budget_exhausted", "project_context_budget_exhausted");
          event(
            s.task,
            "budget",
            `必需上下文 ${compiled.receipt.textBytes} 字节 / 预估 ${compiled.receipt.estimatedInputTokens} tokens 超出本机规划上限；未发送模型，已保留用户原文和证据。${unmountedPageIds.length ? `未挂载请求页：${unmountedPageIds.join("、")}。` : ""}`,
          );
          event(s.task, "stopped", "project_context_budget_exhausted");
          return;
        }
        await host.reserve(s, "model");
        const available = await host.effectiveAvailable(s);
        const modelInput = Buffer.from(overhead + "\n\n" + compiled.prompt);
        prepared = { local, prompt: compiled.prompt, modelInput, quotation, sourceRead, contract };
        s.recent.push({
          kind: "project_context_receipt",
          turn: s.task.project.turnCount,
          modelCall: s.task.usage.modelCalls,
          planned: true,
          hostInputPrefixBytes: sharedProjectInputPrefixBytes(previousModelInput, modelInput),
          ...compiled.receipt,
        });
        execution.modelPending = true;
        checkpoint.closingReserve = {
          modelCalls: execution.forceSynthesis ? 0 : Math.min(1, available.modelCalls),
          toolCalls: Math.min(available.toolCalls, (execution.forceSynthesis ? 1 : 2) * projectFiles(s).length),
        };
        syncProjectCheckpoint(s);
        event(
          s.task,
          "model",
          `调用 ${s.task.runtimeBinding.label} · 第 ${s.task.usage.modelCalls} 次模型请求 · 已准备 ${
            projectProtocol(s).contextMessages(protocolState(s)).length
          } 条有效消息、${projection.evidence.length} 段证据与 ${projection.evidenceManifest.length} 个索引 · 预估输入 ${
            compiled.receipt.estimatedInputTokens
          } tokens（非供应商实报）`,
        );
        traceModelInput(s, compiled.prompt, {
          beforeBytes: compiled.receipt.expandedTextBytes, afterBytes: compiled.receipt.textBytes, reason: "context_projection",
          budget: { estimatedInputTokens: compiled.receipt.estimatedInputTokens, inputLimit: compiled.receipt.maxEstimatedInputTokens, fits: compiled.receipt.fits },
        });
      });
      if (state.task.status !== "running") return;
      const synthesisOnly = projectExecution(state).forceSynthesis;
      const { local, quotation, sourceRead, contract, prompt: compiledPrompt, modelInput: attemptedModelInput } = prepared!;
      if (quotation?.kind === "review") {
        await host.checkedProject(s => {
          if (quotation.coverage) {
            s.recent.push({ kind: "project_evidence_coverage", phase: "quote_catalog", turn: s.task.project.turnCount,
              modelCall: s.task.usage.modelCalls, ...quotation.coverage });
          }
          s.recent.push({
            kind: "project_quote_catalog",
            turn: s.task.project.turnCount,
            modelCall: s.task.usage.modelCalls,
            rows: quotation.rows.map(({ id: selectionId, evidence: ev }) => ({
              selectionId,
              evidenceId: ev.id,
              grantId: ev.grantId,
              path: ev.path,
              hash: ev.hash,
              startLine: ev.startLine,
              endLine: ev.endLine,
              startOffset: ev.startOffset,
              endOffset: ev.endOffset,
            })),
          });
        });
      }
      previousModelInput = attemptedModelInput;
      const modelStarted = performance.now();
      const response = await host.reasoner(compiledPrompt, host.signal, "project_understanding", undefined, undefined, local?.schema ?? contract);
      const output = modelOutputText(response);
      const finishReason = modelFinishReason(response);
      const observedWallMs = Math.max(1, Math.ceil(performance.now() - modelStarted));
      const providerFields = providerJournalFields(response, state.task.usage.modelCalls);
      await host.checkedProject(async s => {
        const observation = providerFields.providerObservation;
        event(
          s.task,
          "receipt",
          `模型已返回 · ${
            observation?.inputTokens !== undefined && observation.outputTokens !== undefined
              ? `输入 ${observation.inputTokens} / 输出 ${observation.outputTokens} tokens${observation.cachedInputTokens === undefined ? "" : ` · 供应方缓存命中 ${observation.cachedInputTokens}`}`
              : "未上报 token"
          } · 校验下一步决策`,
        );
        traceModelReturn(s, observedWallMs, response);
        if (output.length > 126000) {
          await host.preserveOverflow(s, output, host.token, providerFields);
          return;
        }
        s.recent.push({ kind: "project_understanding_output", turn: s.task.project.turnCount, output, finishReason, observedWallMs, ...providerFields });
        if (modelOutputIncomplete(response)) s.task.partialOutput = { text: output, finishReason };
      });
      if (output.length > 126000) fail("decision_output_budget", 413);
      if (modelOutputIncomplete(response)) fail("model_output_incomplete", 422);
      let decision: ReturnType<typeof projectDecision>;
      let verified: ProjectQuoteReview | undefined;
      try {
        if (quotation?.kind === "review") {
          verified = verifyProjectQuoteReview(quotation.rows, JSON.parse(output), quotation.missingFiles, quotation.requestedInference);
          decision = verified.reply;
        } else {
          decision = projectDecision(state, local ? local.decode(output) : output);
          if (
            sourceRead &&
            (decision.kind !== "read" ||
              decision.requests.some(
                request =>
                  request.operation !== "read" ||
                  !sourceRead.files.includes(request.path) ||
                  !sourceRead.grantIds.includes(request.grantId),
              ))
          ) {
            fail("project_quote_read_expected_files", 422);
          }
        }
        if (synthesisOnly && decision.kind !== "reply") fail("project_synthesis_required", 422);
        if (contract?.mode === "project_scoped_read" && decision.kind === "read") {
          const scope = contract as ReturnType<typeof projectReadContract>;
          for (const request of decision.requests) {
            if (request.operation === "read_evidence") {
              if (!scope.allowEvidencePage) fail("project_read_manifest_required", 422);
              if (request.grantId !== "evidence") fail("grant_unavailable", 403);
            } else if (!scope.grantIds.includes(request.grantId)) {
              fail("grant_unavailable", 403);
            }
          }
        }
      } catch (error) {
        const code = error instanceof SyntaxError ? "invalid_json" : safeCode(error);
        const rejected = await host.checkedProject(s => {
          const execution = projectExecution(s);
          execution.modelPending = false;
          execution.repairs++;
          syncProjectCheckpoint(s);
          s.recent.push({
            kind: "project_understanding_rejected",
            turn: s.task.project.turnCount,
            code,
            validation: error instanceof Error ? error.message : "Invalid project decision",
          });
          event(s.task, "decision", `Rejected project output: ${code}; complete output retained.`);
        });
        if (projectExecution(rejected).repairs > 2) fail("decision_repair_exhausted", 422);
        continue;
      }
      if (decision.kind === "reply") {
        const reply = decision;
        if (verified) {
          const count = verified.evidence.length;
          const approved = await host.checkedProject(async s => {
            const available = await host.effectiveAvailable(s);
            const checkpoint = s.task.project.checkpoint!;
            if (available.toolCalls < count) {
              checkpoint.stopReason = "insufficient_budget";
              const code = (available.account?.remainingToolCalls ?? Infinity) < count ? "account_tool_budget_exhausted" : "tool_call_budget";
              hold(s, "budget_exhausted", code);
              event(s.task, "budget", `原句候选已返回，但还需 ${count} 次原位核验；未采用未核验的内容。`);
              event(s.task, "stopped", code);
              return;
            }
            checkpoint.closingReserve = { modelCalls: 0, toolCalls: Math.min(available.toolCalls, count + projectFiles(s).length) };
            await host.holdAccountResources(s, checkpoint.closingReserve);
          });
          if (approved.task.status !== "running") return;
          await verifyProjectQuoteFiles(host, verified.evidence);
        }
        await host.checkedProject(async s => {
          if (verified) {
            const exposed = new Set(s.exposedEvidenceIds);
            checkQuoteProvenance(verified.evidence, activeProjectEvidence(s));
            for (const item of verified.evidence) {
              collectProjectEvidence(s, item);
              exposed.add(item.id);
            }
            s.exposedEvidenceIds = [...exposed];
            reply.understanding = preserveConfirmedUnderstanding(s, reply.understanding);
            s.recent.push({
              kind: "project_quote_result",
              turn: s.task.project.turnCount,
              modelCall: s.task.usage.modelCalls,
              evidenceIds: verified.evidence.map(item => item.id),
            });
            if (quotation?.kind === "review" && quotation.coverage) {
              const { targets, ...coverage } = quotation.coverage;
              s.recent.push({ kind: "project_evidence_coverage", phase: "verified_quotes", turn: s.task.project.turnCount,
                modelCall: s.task.usage.modelCalls, ...coverage,
                targets: targets.map(target => ({ ...target, citedEvidenceIds: verified.evidence.filter(item =>
                  item.grantId === coverage.grantId && projectPassageMatches(item, target.term)).map(item => item.id) })),
                citedEvidenceIds: verified.evidence.map(item => item.id) });
            }
          }
          projectProtocol(s).validateReply(protocolState(s), reply);
          const session = s.task.project;
          session.understanding = reply.understanding;
          session.summaryHash = understandingHash(reply.understanding);
          session.question = reply.question;
          session.messages.push({ id: `msg_${randomUUID()}`, role: "agent", text: reply.message, at: date(), question: reply.question });
          const execution = projectExecution(s);
          execution.modelPending = false;
          delete execution.batch;
          if (session.checkpoint) {
            const files = projectFiles(s).length;
            const remaining = await host.effectiveAvailable(s);
            session.checkpoint.status = "complete";
            session.checkpoint.closingReserve = { modelCalls: 0, toolCalls: reply.readyForConfirmation ? Math.min(remaining.toolCalls, files) : 0 };
            session.checkpoint.confirmationTools = files;
          }
          syncProjectCheckpoint(s);
          hold(s, reply.readyForConfirmation ? "awaiting_review" : "awaiting_answer");
          event(
            s.task,
            "question",
            reply.readyForConfirmation
              ? "Complete project understanding is ready for explicit human confirmation, not personal adoption."
              : reply.question!.text,
          );
        });
        return;
      }
      await host.checkedProject(s => {
        const execution = projectExecution(s);
        execution.modelPending = false;
        execution.requestedPageStart = s.recent.length;
        execution.batch = { requests: decision.requests, cursor: 0, unchangedReads: 0 };
        if (decision.focus) {
          s.recent.push({
            kind: "project_investigation_focus",
            turn: s.task.project.turnCount,
            modelCall: s.task.usage.modelCalls,
            focus: decision.focus,
          });
          event(s.task, "decision", `Agent 调查重点（计划，非事实）：${decision.focus.question} · 希望核对：${decision.focus.expectedEvidence}`);
        }
        syncProjectCheckpoint(s);
      });
    }
    const pending = await host.checkedProject(() => {});
    const batch = projectExecution(pending).batch;
    if (!batch) continue;
    for (let index = batch.cursor; index < batch.requests.length; index++) {
      const request = batch.requests[index]!;
      let maxEvidenceFiles: number | undefined;
      let reused = false;
      const snapshot = await host.checkedProject(async s => {
        const execution = projectExecution(s);
        const checkpoint = s.task.project.checkpoint!;
        const files = projectFiles(s).length;
        if (!execution.batch || execution.batch.cursor !== index) fail("project_checkpoint_changed");
        const observation = reusableProjectObservation(s, request, activeProjectEvidence(s));
        if (observation) {
          execution.batch!.cursor++;
          execution.batch!.unchangedReads++;
          delete execution.batch!.inFlight;
          reused = true;
          s.recent.push({
            kind: "project_observation_reuse",
            turn: s.task.project.turnCount,
            operation: request.operation,
            request,
            evidenceIds: observation.evidenceIds,
            originalCall: observation.call,
          });
          event(s.task, "decision", `复用本轮已提交的 ${request.operation} 观察（原工具 #${observation.call}，无新调用）；仍执行来源版本核验。`);
          syncProjectCheckpoint(s);
          return;
        }
        const available = await host.effectiveAvailable(s);
        const allowance = projectReadAllowance(available, files, request.operation, request.grantId === "conversation",
          execution.batch?.purpose === "quote_coverage" ? 3 : undefined);
        if (!allowance.allowed) {
          execution.forceSynthesis = true;
          checkpoint.status = "synthesizing";
          checkpoint.stopReason = "closing_reserve";
          checkpoint.deferredSteps = execution.batch.requests.length - index;
          checkpoint.closingReserve = { modelCalls: Math.min(1, available.modelCalls), toolCalls: Math.min(available.toolCalls, 2 * files) };
          await host.holdAccountResources(s, checkpoint.closingReserve);
          syncProjectCheckpoint(s);
          event(s.task, "budget", `停止剩余 ${execution.batch.requests.length - index} 项探索操作，保留 ${files} 个文件版本的总结与确认核验额度。`);
          return;
        }
        maxEvidenceFiles = allowance.maxEvidenceFiles;
        await host.holdAccountResources(s, { modelCalls: allowance.reserve.modelCalls, toolCalls: allowance.reserve.toolCalls + 1 });
        await host.reserve(s, "tool");
        execution.batch.inFlight = index;
        checkpoint.closingReserve = allowance.reserve;
        syncProjectCheckpoint(s);
        event(s.task, "tool_call", `project ${request.operation}: ${request.grantId === "conversation" ? "conversation / " : ""}${request.path.slice(0, 240) || "."}`);
      });
      if (reused) continue;
      if (projectExecution(snapshot).forceSynthesis) break;
      let result: EvidenceResult | { error: { code: string } };
      try {
        if (request.operation === "read_evidence") {
          if (request.grantId !== "evidence" || request.offset === undefined || request.length === undefined) fail("evidence_page_required", 422);
          const item = projectHandle(snapshot, request.path);
          if (!item) fail("evidence_handle_unavailable", 422);
          const offset = request.offset!;
          const pageLength = request.length!;
          if (item!.startOffset === undefined || item!.endOffset === undefined || offset < item!.startOffset || offset >= item!.endOffset) {
            fail("evidence_page_out_of_range", 422);
          }
          const length = Math.min(pageLength, item!.endOffset! - offset);
          if (item!.grantId === "conversation") {
            result = projectProtocol(snapshot).history(protocolState(snapshot), { operation: "read", path: item!.path, offset, length });
          } else {
            const grant = snapshot.grants.find(g => g.id === item!.grantId && !g.revokedAt);
            if (!grant) fail("grant_unavailable", 403);
            result = await host.broker.execute(grant!, { operation: "read", path: item!.path, offset, length }, host.signal);
          }
          if (!result.evidence.every(value => value.hash === item!.hash)) fail("source_changed_new_comparison_required");
        } else if (request.grantId === "conversation") {
          result = projectProtocol(snapshot).history(protocolState(snapshot), { ...request, operation: request.operation });
        } else {
          const grant = snapshot.grants.find(g => g.id === request.grantId && !g.revokedAt);
          if (!grant) fail("grant_unavailable", 403);
          result = await host.broker.execute(grant!, { ...request, operation: request.operation, maxEvidenceFiles }, host.signal);
        }
      } catch (error) {
        host.signal.throwIfAborted();
        result = { error: { code: safeCode(error) } };
      }
      const observed = result;
      const unchanged =
        request.operation === "read" &&
        "evidence" in observed &&
        observed.evidence.length > 0 &&
        observed.evidence.every(item =>
          snapshot.task.project.evidence.some(
            previous =>
              previous.id === item.id &&
              previous.hash === item.hash &&
              (projectPrivate(snapshot).investigationStart === undefined || snapshot.task.project.checkpoint?.evidenceIds.includes(item.id)),
          ),
        );
      await host.checkedProject(async s => {
        const ids: string[] = [];
        if ("evidence" in observed) {
          for (const item of observed.evidence) {
            collectProjectEvidence(s, item);
            ids.push(item.id);
          }
        }
        if ("entries" in observed && observed.entries && request.grantId !== "conversation") {
          const meta = projectPrivate(s);
          meta.directories = [
            ...(meta.directories ?? []).filter(item => item.grantId !== request.grantId || item.path !== request.path),
            {
              grantId: request.grantId,
              path: request.path,
              version: digest(observed.entries),
              at: Date.now(),
              entries: observed.entries,
              truncated: observed.truncated,
            },
          ];
        }
        const session = s.task.project;
        if (session.checkpoint) {
          session.checkpoint.used = s.task.usage.toolCalls - projectPrivate(s).turnToolStart;
          session.checkpoint.evidenceIds = [...new Set([...session.checkpoint.evidenceIds, ...ids])];
        }
        const receiptResult =
          "error" in observed
            ? observed
            : {
                entries: observed.entries,
                truncated: observed.truncated,
                skipped: observed.skipped,
                ...(observed.searchCaveat ? { searchCaveat: observed.searchCaveat } : {}),
              };
        const meta = projectPrivate(s);
        const turnStart = Math.max(meta.recentContextFloor, meta.investigationStart ?? meta.recentContextFloor);
        const same = s.recent.slice(turnStart).some(value => {
          const row = value as { request?: unknown; evidenceIds?: unknown; result?: unknown };
          return (
            row.request !== undefined &&
            digest(row.request) === digest(request) &&
            digest(row.evidenceIds ?? []) === digest(ids) &&
            digest(row.result ?? null) === digest(receiptResult)
          );
        });
        s.recent.push({ call: snapshot.task.usage.toolCalls, operation: request.operation, request, evidenceIds: ids, result: receiptResult });
        const references =
          "evidence" in observed ? observed.evidence.slice(0, 4).map(item => `${item.path.slice(0, 180)}:${item.startLine}–${item.endLine}`).join("; ") : "";
        const listCount = !("error" in observed) && request.operation === "list" && Array.isArray(observed.entries)
          ? observed.entries.length
          : undefined;
        event(
          s.task,
          "tool_result",
          listCount !== undefined && ids.length === 0
            ? `project list: ${listCount} entries; returned${references ? ` · ${references}` : ""}`
            : `project ${request.operation}: ${ids.length} evidence records; ${"error" in observed ? observed.error.code : "returned"}${
                references ? ` · ${references}` : ""
              }`,
        );
        const execution = projectExecution(s);
        const completed = execution.batch;
        if (!completed || completed.cursor !== index || completed.inFlight !== index) fail("project_checkpoint_changed");
        completed!.cursor++;
        delete completed!.inFlight;
        if (unchanged || same) completed!.unchangedReads++;
        if (session.checkpoint) {
          const available = await host.effectiveAvailable(s);
          const files = projectFiles(s).length;
          session.checkpoint.closingReserve = { modelCalls: Math.min(1, available.modelCalls), toolCalls: Math.min(available.toolCalls, 2 * files) };
          await host.holdAccountResources(s, session.checkpoint.closingReserve);
          session.checkpoint.confirmationTools = files;
        }
        syncProjectCheckpoint(s);
      });
      if ("error" in observed && observed.error.code === "source_changed_new_comparison_required") fail(observed.error.code);
    }
    await host.checkedProject(s => {
      const execution = projectExecution(s);
      const saved = execution.batch;
      if (saved && saved.cursor === saved.requests.length) {
        if (saved.unchangedReads === saved.requests.length) {
          execution.forceSynthesis = true;
          event(s.task, "decision", "本批操作未产生新观察，停止重复探索，整理现有证据。");
        }
        delete execution.batch;
      }
      syncProjectCheckpoint(s);
    });
  }
}
