import { EvalTargetSpecSchema, type EvalTargetSpec } from "@better-me/agent-contracts";
import { estimateModelCost } from "@better-me/core";
import { z } from "zod";
import { createEvalExecutor } from "./adapters.js";
import {
  arms, buildInvestigationPrompt, gradeInvestigation, parseInvestigationReply, replayReply, variants,
  type Arm, type DocumentId, type Variant,
} from "./investigation-fixtures.js";
import type { EvalExecutionAttempt, EvalRunDependencies } from "./types.js";

export const InvestigationRequestSchema = z.object({
  targets: z.array(EvalTargetSpecSchema).min(1).max(6),
  maxCalls: z.number().int().min(1).max(60),
  timeoutMs: z.number().int().min(1).max(900_000).default(300_000),
  consentToSend: z.boolean().default(false),
  consentToCost: z.boolean().default(false),
}).strict();
type Request = z.infer<typeof InvestigationRequestSchema>;

export function investigationPreflight(request: Request) {
  const live = request.targets.some(t => t.kind !== "replay");
  if (live && !request.consentToSend) return "eval_consent_required";
  if (live && !request.consentToCost) return "eval_cost_consent_required";
  // The existing native adapter selects the configured CLI model, never a caller-specified one.
  if (request.targets.some(t => t.kind === "native" && t.model)) return "native_model_override_unavailable";
  if (request.targets.some(t => t.label || ("model" in t && t.model && !/^[a-z0-9][a-z0-9._:/@+-]*$/i.test(t.model)))) {
    return "custom_material_forbidden";
  }
  const requiredCalls = request.targets.length * variants.length * (arms.length + 1);
  if (requiredCalls > request.maxCalls) return "insufficient_call_budget";
  return undefined;
}

function meter(attempt: EvalExecutionAttempt, target: EvalTargetSpec, deps: EvalRunDependencies) {
  const usage = attempt.usage;
  const estimate = usage && target.kind === "api" && target.provider !== "ollama"
    ? estimateModelCost({ kind: "model", label: target.model, metered: true, ...usage }, deps.pricingCatalog)
    : null;
  return {
    tokens: usage ?? null,
    billingMode: attempt.billingMode ?? "unmetered",
    estimatedApiUsd: estimate?.costUsd ?? null,
    billedUsd: target.kind === "replay" ? 0 : null,
  };
}

type Row = {
  arm: Arm;
  variant: Variant;
  read: DocumentId[];
  attempts: number;
  measurements: ReturnType<typeof meter>[];
  latencyMs: number | null;
  interventions: number | null;
  answer?: Parameters<typeof gradeInvestigation>[2];
  grade?: ReturnType<typeof gradeInvestigation>;
  error?: "stopped" | "invalid_reply" | "adapter_failure" | "incomplete" | "call_limit";
};

// Select one runner for this task only. A correct refusal on the abstract alone does not establish
// evidence handling. The read arm measures discovery separately from interpreting supplied evidence.
function qualify(rows: Row[], replay: boolean) {
  const reasons: string[] = [];
  if (replay) reasons.push("replay_only");
  if (rows.some(row => !row.grade)) reasons.push("incomplete_measurements");
  if (rows.some(row => row.grade?.unsupported)) reasons.push("unsupported_claim");
  for (const arm of arms) {
    const passed = rows.filter(row => row.arm === arm && row.grade?.quality === 100).length;
    if (passed < (arm === "read" ? 1 : variants.length)) reasons.push(arm + "_below_threshold");
  }
  const quality = rows.every(row => row.grade)
    ? rows.reduce((sum, row) => sum + row.grade!.quality, 0) / rows.length
    : null;
  const latencyMs = rows.every(row => row.latencyMs !== null)
    ? rows.reduce((sum, row) => sum + row.latencyMs!, 0)
    : null;
  return { reasons, quality, latencyMs };
}

export async function runInvestigationMatrix(input: unknown, deps: EvalRunDependencies = {}, cancel?: AbortSignal) {
  const request = InvestigationRequestSchema.parse(input);
  const rejected = investigationPreflight(request);
  if (rejected) throw new Error(rejected);
  const timeout = AbortSignal.timeout(request.timeoutMs);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  let calls = 0;

  async function runRow(target: EvalTargetSpec, variant: Variant, arm: Arm): Promise<Row> {
    const executor = createEvalExecutor(target, deps);
    const row: Row = {
      arm, variant, read: [], attempts: 0, measurements: [], latencyMs: null, interventions: null,
    };
    const start = performance.now();
    try {
      for (let turn = 0; turn < 2; turn++) {
        signal.throwIfAborted();
        if (calls >= request.maxCalls) return { ...row, error: "call_limit" };
        const allowRead = arm === "read" && turn === 0;
        const prompt = buildInvestigationPrompt(variant, arm, turn === 0 ? undefined : row.read);
        calls++;
        row.attempts++;
        const attempt = await executor.execute(prompt, {
          signal,
          allowRepair: false,
          validateSchema: raw => ({ ok: !!parseInvestigationReply(raw, allowRead) }),
          ...(executor.isReplay ? { replayOutput: replayReply(variant, arm, allowRead) } : {}),
        });
        row.measurements.push(meter(attempt, target, deps));
        signal.throwIfAborted();
        if (attempt.finishReason === "length" || attempt.finishReason === "incomplete") {
          row.error = "incomplete";
          break;
        }
        const result = parseInvestigationReply(attempt.rawText, allowRead);
        if (!result) {
          row.error = "invalid_reply";
          break;
        }
        if ("read" in result) {
          row.read = [...new Set(result.read)];
          continue;
        }
        row.answer = result;
        row.grade = gradeInvestigation(variant, arm, result, row.read);
        break;
      }
    } catch {
      // Provider errors can include raw prompts or credentials. Keep only the classification.
      row.error = signal.aborted ? "stopped" : "adapter_failure";
    }
    if (!executor.isReplay && row.attempts > 0) row.latencyMs = Math.round(performance.now() - start);
    return row;
  }

  const targets = request.targets.map((target, index) => ({
    id: index + 1,
    channel: target.kind === "native" ? "isolated_cli" : target.kind,
    model: target.kind === "api" || target.kind === "chatgpt" ? target.model : null,
    runtime: target.kind === "native" ? target.runtimeId : null,
    provider: target.kind === "api" ? target.provider ?? "openai-compatible" : null,
    rows: [] as Row[],
  }));
  // Interleave the same condition for all targets. Never fall back to a different channel.
  for (const variant of variants) {
    for (const arm of arms) {
      for (const [index, target] of request.targets.entries()) {
        targets[index]!.rows.push(await runRow(target, variant, arm));
      }
    }
  }
  const results = targets.map(target => ({ ...target, ...qualify(target.rows, target.channel === "replay") }));
  const ranked = results.filter(target => !target.reasons.length)
    .sort((a, b) => b.quality! - a.quality! || a.latencyMs! - b.latencyMs! || a.id - b.id);
  return {
    benchmark: "synthetic-library-v1",
    budget: { calls, maxCalls: request.maxCalls, timeoutMs: request.timeoutMs, stopped: signal.aborted },
    notMeasured: ["native_full_delegation", "betterme_free_chat", "real_personal_memory", "human_interventions", "actual_fees"],
    decision: {
      scope: "synthetic_only",
      selectedTargetId: signal.aborted ? null : ranked[0]?.id ?? null,
      reason: signal.aborted ? "stopped" : ranked.length ? "quality_then_latency" : "no_qualified_target",
    },
    results,
  };
}
