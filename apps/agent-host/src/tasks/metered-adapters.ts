import type { MeasureToolGeneration, ToolBuilder } from "../capabilities/ollama.js";
import type { TrainingAuthor } from "../growth/training-model.js";
import type { LearningTranslationEngine } from "../growth/learning-translations.js";
import type { LocalOllamaClient } from "../privacy/local-ollama.js";
import { PrivacyError, type CloudPrivacyAdapter } from "../privacy/types.js";
import { AccountModelBudgetError } from "./account-dispatch.js";
import type { CodingGenerator } from "../sandbox/coding-engine.js";
import type { ModelUsageMeter } from "./usage-meter.js";

function measure<T>(
  meter: ModelUsageMeter,
  label: string,
  signal: AbortSignal | undefined,
  fn: () => Promise<T>,
  extractUsage?: (result: T) => { inputTokens: number; outputTokens: number } | undefined,
): Promise<T> {
  return meter.dispatch(label, "model", signal, fn, extractUsage);
}

async function privacyMeasure<T>(promise: Promise<T>): Promise<T> {
  try { return await promise; }
  catch (error) { if (error instanceof AccountModelBudgetError) throw new PrivacyError(error.code); throw error; }
}

export function measureToolGeneration(meter: ModelUsageMeter): MeasureToolGeneration {
  return (generate, signal) => measure(
    meter,
    "capability:ollama",
    signal,
    generate,
    (result) => typeof result.generatedTokens === "number"
      ? { inputTokens: 0, outputTokens: result.generatedTokens }
      : undefined,
  );
}

export function meteredToolBuilder(meter: ModelUsageMeter, inner: ToolBuilder): ToolBuilder {
  const measureGeneration = measureToolGeneration(meter);
  return (feedback, signal) => measureGeneration(() => inner(feedback, signal), signal);
}

export function meteredCodingGenerator(meter: ModelUsageMeter, inner: CodingGenerator): CodingGenerator {
  return (input, signal) => measure(meter, `coding:${input.model || "local"}`, signal, () => inner(input, signal));
}

export function meteredTrainingAuthor(meter: ModelUsageMeter, inner: TrainingAuthor): TrainingAuthor {
  const reviewWriting = inner.reviewWriting;
  const recommendTransfer = inner.recommendTransfer;
  return {
    ...(recommendTransfer ? {
      recommendTransfer: (...args: Parameters<typeof recommendTransfer>) =>
        measure(meter, `training-transfer-recommendation:${args[0]}`, args[3], () => recommendTransfer(...args)),
    } : {}),
    ...(reviewWriting ? {
      reviewWriting: (...args: Parameters<typeof reviewWriting>) =>
        measure(meter, `training-writing-review:${args[0]}`, args[3], () => reviewWriting(...args)),
    } : {}),
    pin: (model, signal) => inner.pin(model, signal),
    diagnose: (...args) =>
      measure(meter, `training-diagnose:${args[0]}`, args[4], () => inner.diagnose(...args)),
    design: (...args) =>
      measure(meter, `training-design:${args[0].model ?? "local"}`, args[3], () => inner.design(...args)),
    program: (plan, pin, kind, signal, previous) =>
      measure(meter, `training-program:${plan.model ?? "local"}`, signal, () => inner.program(plan, pin, kind, signal, previous)),
  };
}

export function meteredTranslationEngine(
  meter: ModelUsageMeter,
  inner: LearningTranslationEngine | undefined,
): LearningTranslationEngine | undefined {
  if (!inner) return undefined;
  return {
    ...(inner.abortSettles ? { abortSettles: inner.abortSettles } : {}),
    backend: (location) => inner.backend(location),
    run: (input) => inner.run({
      ...input,
      modelCall: (prompt, complete) =>
        input.modelCall(prompt, (signal) =>
          measure(meter, `pdf2zh:${input.request.targetLanguage}`, signal, () => complete(signal)),
        ),
    }),
  };
}

export function meteredLocalOllamaClient(
  meter: ModelUsageMeter,
  inner: LocalOllamaClient,
  modelLabel: string,
  embeddingModelLabel = modelLabel,
): LocalOllamaClient {
  return {
    binding: () => inner.binding(),
    complete: (input) => privacyMeasure(measure(meter, `local:${modelLabel}`, input.signal, () => inner.complete(input))),
    ...(inner.embed
      ? { embed: (input: { texts: readonly string[]; signal: AbortSignal; budget: Parameters<LocalOllamaClient["complete"]>[0]["budget"] }) =>
          privacyMeasure(measure(meter, `local-embed:${embeddingModelLabel}`, input.signal, () => inner.embed!(input))) }
      : {}),
  };
}

/** Keep the existing disclosure approval and pinned recipient. Only the
 * actual cloud dispatch joins the owner admission ledger; binding checks are free. */
export function meteredCloudPrivacyAdapter(meter: ModelUsageMeter, inner: CloudPrivacyAdapter | undefined): CloudPrivacyAdapter | undefined {
  if (!inner) return undefined;
  return {
    binding: () => inner.binding(),
    dispatch: (input, signal) => privacyMeasure(measure(meter, `privacy-cloud:${input.model}`, signal, () => inner.dispatch(input, signal))),
  };
}
