import type {
  AgentExecutionSummary,
  LocalInferenceTiming,
  AgentMessageReasoningEffort,
} from "@better-me/agent-contracts";
import type { CareerTaskModelOutput } from "../kernel/model-protocol.js";
import type { ProviderTokenUsage } from "./usage-meter.js";

/** Host-generated receipt for a completed isolated dispatch, not a reusable
 * provider session or permission. The provider's identifier never leaves the decoder. */
export type NativeDispatchReceipt = Readonly<{
  dispatchId: string;
  mode: "one-shot-isolated";
  providerSessionObserved: boolean;
}>;
export type ProviderObservation = Readonly<{
  wallMs: number;
  localTiming?: LocalInferenceTiming;
  durationMs?: number;
  thoughtTokens?: number;
  effort?: AgentMessageReasoningEffort;
  executionSummary?: AgentExecutionSummary;
  nativeDispatch?: NativeDispatchReceipt;
} & Partial<ProviderTokenUsage>>;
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

/** Keep exact decision/output observations, but never feed Host-only timing,
 * metering or dispatch identifiers back as model evidence. */
export function observationsForModel(rows:unknown[]){
  return rows.map(row=>{
    if(!row||typeof row!=="object"||Array.isArray(row)||!("providerObservation" in row||"providerCallOrdinal" in row||"observedWallMs" in row))return row;
    const {providerObservation:_observation,providerCallOrdinal:_ordinal,observedWallMs:_wallMs,...data}=row as Record<string,unknown>;
    return data;
  });
}
