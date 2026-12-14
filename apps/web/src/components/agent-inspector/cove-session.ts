import { z } from "zod";
import { agentOrigin, captureIdentityLease, ownedFetch } from "../../lib/identity";
import { readRuntimeConnection } from "../../lib/runtime-connection";

const model = z.object({
  name: z.string().min(1).max(120).refine(name => !/cloud|embed|rerank|ollama\.com/i.test(name)),
  digest: z.string().regex(/^(?:sha256:)?[a-f0-9]{64}$/),
}).strict();
export type CoveModel = z.infer<typeof model>;
export type CoveTurn = {
  actor: number;
  from?: number;
  phase: "proposal" | "review" | "synthesis";
  state: "started" | "completed" | "failed";
  text?: string;
};

async function request(path: "models" | "turn", signal: AbortSignal, body?: unknown): Promise<unknown> {
  signal.throwIfAborted();
  const origin = new URL(agentOrigin());
  const runtime = readRuntimeConnection();
  if (!["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) || runtime?.mode === "docker") {
    throw new Error("cove_local_only");
  }
  const lease = captureIdentityLease();
  lease.assert();
  if (!lease.ownerId) throw new Error("identity_required");
  const response = await ownedFetch(new URL("/api/v1/agent/cove/" + path, origin).href, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (runtime?.agentToken ?? "better-me-agent-token"),
    },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(body ? 95_000 : 6000)]),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    throw new Error(response.status === 429 ? "account_model_budget_exhausted" : "cove_local_unavailable");
  }
  const data: unknown = await response.json();
  lease.assert();
  signal.throwIfAborted();
  return data;
}

export async function listCoveModels(signal: AbortSignal): Promise<CoveModel[]> {
  const data = await request("models", signal);
  return z.object({ models: z.array(model).max(2000) }).parse(data).models;
}

export async function runCoveSession(options: {
  topic: string; models: readonly CoveModel[]; language: "zh" | "en";
  signal: AbortSignal; onEvent: (turn: CoveTurn) => void;
}): Promise<void> {
  const lease = captureIdentityLease();
  const signal = AbortSignal.any([options.signal, lease.signal]);
  signal.throwIfAborted();
  if (!lease.ownerId) throw new Error("identity_required");
  const topic = z.string().trim().min(1).max(600).parse(options.topic);
  const models = z.array(model).min(2).max(6).parse(options.models);
  const { language, onEvent } = options;
  const seats = models.length;
  // The only context transferred is the explicit topic and accepted replies
  // from this run. The chair receives the same transcript for the final turn.
  const messages: string[] = [];
  for (let index = 0; index <= seats; index++) {
    signal.throwIfAborted();
    const actor = index % seats;
    const step: Omit<CoveTurn, "state"> = {
      actor, ...(index ? { from: index - 1 } : {}),
      phase: index === 0 ? "proposal" : index === seats ? "synthesis" : "review",
    };
    onEvent({ ...step, state: "started" });
    try {
      const data = await request("turn", signal, { model: models[actor], topic, language, seats, messages });
      signal.throwIfAborted();
      messages.push(z.object({ text: z.string().trim().min(1).max(1200) }).parse(data).text);
    } catch (error) {
      if (!signal.aborted) onEvent({ ...step, state: "failed" });
      throw error;
    }
    onEvent({ ...step, state: "completed", text: messages[index] });
  }
}
