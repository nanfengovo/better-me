import { z } from "zod";
import { LOCAL_CHAT_WINDOW } from "@better-me/agent-contracts";
import { isLoopbackHost, readBoundedJson } from "../privacy/http-cloud.js";
import { CareerTaskError } from "./evidence.js";
import { boundedReplyText, readTaskStream, REPLY_TEXT_LIMIT } from "./task-reply-stream.js";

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

/** Reduce untrusted provider detail to a stable category. Never attach its text,
 * request, model content, raw headers or an arbitrary field name to the error. */
function ollamaBadRequest(body: unknown): CareerTaskError {
  const parsed=z.object({error:z.string()}).safeParse(body);
  if (!parsed.success) return new CareerTaskError("model_provider_400",400);
  const message=parsed.data.error;
  if (/input (?:is )?too long|exceeds?.{0,80}(?:context|token limit)|context (?:window|length|limit)/i.test(message)) return new CareerTaskError("local_chat_context_limit",422);
  if (/invalid (?:response )?format|(?:json schema|grammar|structured output|response format|output format)[\s\S]{0,160}(?:fail|invalid|unsupported|not supported|not allowed)|(?:invalid|unsupported|failed to (?:compile|parse|convert))[^\n]{0,50}(?:schema|grammar|structured output)/i.test(message)) return new CareerTaskError("local_chat_format_rejected",400);
  if (/(?:not support(?:ed)?|unsupported|invalid)[^\n]{0,50}think(?:ing)?|think(?:ing)?[^\n]{0,50}(?:not supported|unsupported|not allowed)/i.test(message)) return new CareerTaskError("local_chat_thinking_unsupported",400);
  if (/(?:invalid|unsupported|unknown) (?:parameter|option).{0,16}(?:num_ctx|num_predict|temperature|shift|truncate)\b/i.test(message)) return new CareerTaskError("local_chat_option_rejected",400);
  return new CareerTaskError("model_provider_400",400);
}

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
  onReplyDelta?: (delta: string) => void;
}) {
  const response = await fetch(new URL("/api/chat", params.origin), {
    method: "POST", redirect: "error", signal: params.signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: params.model, stream: Boolean(params.onReplyDelta), think: params.think, truncate: false, shift: false,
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
      throw ollamaBadRequest(body);
    }
    await response.body?.cancel();
    throw new CareerTaskError(`model_provider_${response.status}`, response.status);
  }
  if (params.onReplyDelta && response.headers.get("content-type")?.toLowerCase().includes("ndjson")) {
    const frame = z.object({ done: z.boolean(), message: z.object({ content: z.string() }).optional(), error: z.unknown().optional() });
    const text=boundedReplyText();
    let terminal: z.infer<typeof completion> | undefined;
    await readTaskStream(response, params.signal, "ndjson", raw => {
      const parsed = frame.safeParse(raw);
      if (terminal || !parsed.success || parsed.data.error != null) throw new CareerTaskError("invalid_local_chat_completion", 422);
      const content = parsed.data.message?.content;
      if (content) { text.append(content); params.onReplyDelta?.(content); }
      if (parsed.data.done) {
        const end = completion.safeParse({ ...(raw as object), message: { content: text.value } });
        if (!end.success) throw new CareerTaskError("invalid_local_chat_completion", 422);
        terminal = end.data;
      }
    });
    if (!terminal && !text.value) throw new CareerTaskError("empty_model_stream", 502);
    return terminal ?? { done: true as const, done_reason: "length" as const, message: { content: text.value } };
  }
  const raw = await readBoundedJson(response, REPLY_TEXT_LIMIT, params.signal).catch(error => {
    params.signal.throwIfAborted();
    if (params.decision) throw new CareerTaskError("invalid_local_decision_completion", 422);
    throw error;
  });
  const result = completion.safeParse(raw);
  if (!result.success) throw new CareerTaskError(params.decision ? "invalid_local_decision_completion" : "invalid_local_chat_completion", 422);
  return result.data;
}
