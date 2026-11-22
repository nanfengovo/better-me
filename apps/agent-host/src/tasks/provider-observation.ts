import type { CareerTaskModelOutput } from "../kernel/model-protocol.js";
import type { ProviderTokenUsage } from "./usage-meter.js";

/** Host-generated receipt for a completed isolated dispatch, not a reusable
 * provider session or permission. The provider's identifier never leaves the decoder. */
export type NativeDispatchReceipt = Readonly<{
  dispatchId: string;
  mode: "one-shot-isolated";
  providerSessionObserved: boolean;
}>;
export type ProviderObservation = Readonly<{ wallMs: number; nativeDispatch?: NativeDispatchReceipt } & Partial<ProviderTokenUsage>>;
const observations = new WeakMap<object, ProviderObservation>();

/** The configured adapter records its own response object, before parsing model text. */
export function recordProviderObservation(output: object, observation: ProviderObservation) {
  observations.set(output, observation);
}

export function providerObservation(output: CareerTaskModelOutput) {
  return typeof output === "object" ? observations.get(output) : undefined;
}

export function providerJournalFields(output: CareerTaskModelOutput, providerCallOrdinal: number) {
  const observation = providerObservation(output);
  return observation ? { providerObservation: observation, providerCallOrdinal } : {};
}
