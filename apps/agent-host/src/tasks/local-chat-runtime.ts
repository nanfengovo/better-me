import { z } from "zod";
import { LOCAL_CHAT_WINDOW } from "@better-me/agent-contracts";
import { isLoopbackHost, readBoundedJson } from "../privacy/http-cloud.js";
import { CareerTaskError } from "./evidence.js";

export function localOllamaNativeOrigin(endpoint: string): string | undefined {
  const url = new URL(endpoint);
  return url.protocol === "http:" && isLoopbackHost(url.hostname) && /^\/v1\/?$/.test(url.pathname)
    ? url.origin : undefined;
}

const runningModel = z.object({ name: z.string(), runner: z.string().optional(), model: z.string().optional(), context_length: z.number().int().min(512).optional() });
const runningModels = z.object({ models: z.array(runningModel).max(100) });

export async function readOllamaChatWindow(origin: string, model: string, signal: AbortSignal) {
  const runner = await readOllamaRunner(origin, model, signal);
  return runner ? Math.min(16384, runner.window) : undefined;
}

export type LocalRunner = {
  window: number;
  state: "loaded" | "idle" | "unavailable";
  backend?: "llamacpp" | "mlx" | "other";
};

export async function readOllamaRunner(origin: string, model: string, signal: AbortSignal): Promise<LocalRunner | undefined> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(650)]);
  try {
    const response = await fetch(new URL("/api/ps", origin), { redirect: "error", signal: requestSignal });
    if (response.status === 404 || response.status === 405) {
      await response.body?.cancel();
      return undefined;
    }
    const parsed = runningModels.safeParse(await readBoundedJson(response, 131072, requestSignal));
    if (!parsed.success) return { state: "unavailable", window: LOCAL_CHAT_WINDOW };
    const matching = parsed.data.models.find(entry =>
      [entry.name, entry.model].some(tag => tag === model || (!model.includes(":") && tag === `${model}:latest`)));
    if (!matching?.context_length) return { state: "idle", window: LOCAL_CHAT_WINDOW };
    const runner = matching.runner?.toLowerCase();
    const backend = runner === "llamacpp" || runner === "mlx" ? runner : runner ? "other" : undefined;
    return { state: "loaded", window: matching.context_length, backend };
  } catch {
    signal.throwIfAborted();
    // A slow or busy runner can still enforce the conservative window on /api/chat.
    return { state: "unavailable", window: LOCAL_CHAT_WINDOW };
  }
}

const completion = z.object({
  done: z.literal(true),
  done_reason: z.enum(["stop", "length"]),
  message: z.object({ content: z.string() }),
  load_duration: z.number().nonnegative().optional(),
  prompt_eval_duration: z.number().nonnegative().optional(),
  eval_duration: z.number().nonnegative().optional(),
  prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional(),
  prompt_eval_cached_count: z.number().int().nonnegative().optional(),
});

export async function sendOllamaBudgetedChat(params: {
  origin: string;
  model: string;
  temperature: number;
  window: number;
  reply: number;
  think: boolean;
  messages: { role: string; content: string }[];
  schema: object;
  signal: AbortSignal;
  decision?: boolean;
}) {
  const response = await fetch(new URL("/api/chat", params.origin), {
    method: "POST", redirect: "error", signal: params.signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: params.model, stream: false, think: params.think, truncate: false, shift: false,
      format: params.schema, messages: params.messages,
      options: { temperature: params.temperature, num_ctx: params.window, num_predict: params.reply },
    }),
  });
  if (!response.ok) {
    if (response.status === 400) {
      // Parse only this bounded error envelope. The normal JSON reader rejects
      // non-2xx responses before reading any bytes.
      const envelope = new Response(response.body, { headers: response.headers });
      const body = await readBoundedJson(envelope, 16_384, params.signal).catch(() => undefined);
      params.signal.throwIfAborted();
      const message = z.object({ error: z.string() }).safeParse(body);
      if (message.success && /input (?:is )?too long|exceeds?.{0,80}(?:context|token limit)|context (?:window|length|limit)/i.test(message.data.error)) {
        throw new CareerTaskError("local_chat_context_limit", 422);
      }
      throw new CareerTaskError("model_provider_400", 400);
    }
    await response.body?.cancel();
    throw new CareerTaskError(`model_provider_${response.status}`, response.status);
  }
  const raw = await readBoundedJson(response, 1_000_000, params.signal).catch(error => {
    params.signal.throwIfAborted();
    if (params.decision) throw new CareerTaskError("invalid_local_decision_completion", 422);
    throw error;
  });
  const result = completion.safeParse(raw);
  if (!result.success) throw new CareerTaskError(params.decision ? "invalid_local_decision_completion" : "invalid_local_chat_completion", 422);
  return result.data;
}
