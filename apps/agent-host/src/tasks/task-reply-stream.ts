import { z } from "zod";
import { readBoundedJson } from "../privacy/http-cloud.js";
import { CareerTaskError } from "./evidence.js";
import { providerTokenCounts } from "./usage-meter.js";

const BODY_LIMIT = 1_000_000;
const PREVIEW_LIMIT = 32_000;

/** Incremental provider framing. No hidden retry; a JSON response to a
 * streaming request is handled by the caller as the same completion. */
export async function readTaskStream(
  response: Response, signal: AbortSignal, protocol: "sse" | "ndjson",
  handle: (value: unknown) => void,
) {
  const reader = response.body?.getReader();
  if (!reader) throw new CareerTaskError("empty_model_stream", 502);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "", data: string[] = [], size = 0;
  let ended = false;
  function dispatch(payload: string) {
    if (!payload || ended) return;
    if (payload === "[DONE]" && protocol === "sse") { ended = true; return; }
    try { handle(JSON.parse(payload)); }
    catch (error) {
      if (error instanceof CareerTaskError || signal.aborted) throw error;
      throw new CareerTaskError("invalid_model_stream", 502);
    }
  }
  function line(raw: string) {
    const value = raw.replace(/\r$/u, "");
    if (protocol === "ndjson") return dispatch(value.trim());
    if (!value) {
      dispatch(data.join("\n"));
      data = [];
    } else if (value.startsWith("data:")) data.push(value.slice(5).replace(/^ /u, ""));
  }
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (!ended) {
      signal.throwIfAborted();
      const next = await reader.read();
      signal.throwIfAborted();
      if (!next.done) size += next.value.byteLength;
      if (size > BODY_LIMIT) throw new CareerTaskError("model_stream_budget", 413);
      buffer += next.done ? decoder.decode() : decoder.decode(next.value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const value = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        line(value);
      }
      if (next.done) {
        if (buffer) line(buffer);
        if (data.length) dispatch(data.join("\n"));
        break;
      }
    }
  } finally {
    signal.removeEventListener("abort", abort);
    abort();
    reader.releaseLock();
  }
}

const usage = z.object({
  prompt_tokens: z.unknown().optional(), completion_tokens: z.unknown().optional(),
  prompt_tokens_details: z.object({ cached_tokens: z.unknown().optional() }).nullish(),
}).nullish();
const choice = z.object({
  index: z.number().optional(),
  finish_reason: z.string().min(1).nullish(),
  message: z.object({ content: z.string().nullish() }).optional(),
  delta: z.object({ content: z.string().nullish() }).optional(),
});
const packet = z.object({ choices: z.array(choice).optional(), usage, error: z.unknown().optional() });

export async function readOpenAiTaskStream(response: Response, signal: AbortSignal, onDelta: (value: string) => void) {
  let text = "", finishReason: string | undefined;
  let observed: z.infer<typeof usage>;
  const consume = (value: unknown, streaming: boolean) => {
    const parsed = packet.safeParse(value);
    if (!parsed.success || parsed.data.error != null || (!streaming && !parsed.data.choices?.length)) {
      throw new CareerTaskError("invalid_model_stream", 502);
    }
    const primary = parsed.data.choices?.find((item, index) => (item.index ?? index) === 0);
    const addition = streaming ? primary?.delta?.content : primary?.message?.content;
    if (addition) {
      text += addition;
      if (streaming) onDelta(addition);
    }
    if (primary?.finish_reason) finishReason = primary.finish_reason;
    if (parsed.data.usage) observed = parsed.data.usage;
  };
  if (response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
    await readTaskStream(response, signal, "sse", value => consume(value, true));
  } else {
    consume(await readBoundedJson(response, BODY_LIMIT, signal), false);
  }
  if (!finishReason && !text) throw new CareerTaskError("empty_model_stream", 502);
  return { text, finishReason: finishReason ?? "incomplete", ...providerTokenCounts(observed && {
    input_tokens: observed.prompt_tokens, output_tokens: observed.completion_tokens,
    input_token_details: { cache_read: observed.prompt_tokens_details?.cached_tokens },
  }) };
}

/** Only the explicit top-level reply string may become provisional UI prose.
 * The canonical wire and structured validation remain completely separate. */
export function replyDraftObserver(publish: (delta: string) => void) {
  let prefix = "", fragment = "", inside = false, closed = false, total = 0;
  const replyStart = /^\s*\{\s*"kind"\s*:\s*"reply"\s*,\s*"content"\s*:\s*"/u;
  return (delta: string) => {
    if (closed || total >= PREVIEW_LIMIT) return;
    if (!inside) {
      prefix += delta;
      const start = replyStart.exec(prefix);
      if (!start) { if (prefix.length > 512) closed = true; return; }
      inside = true;
      fragment = prefix.slice(start[0].length);
      prefix = "";
    } else fragment += delta;
    let result = "", i = 0;
    while (i < fragment.length && total + result.length < PREVIEW_LIMIT) {
      const ch = fragment[i]!;
      if (ch === '"' || ch === "<") { closed = true; break; }
      if (ch !== "\\") { result += ch; i++; continue; }
      const next = fragment[i + 1];
      if (!next) break;
      const width = next === "u" ? 6 : 2;
      if (fragment.length < i + width) break;
      try {
        const unescaped = JSON.parse('"' + fragment.slice(i, i + width) + '"') as string;
        if (unescaped === "<") { closed = true; break; }
        result += unescaped;
      } catch { closed = true; break; }
      i += width;
    }
    // Keep a split UTF-16 surrogate with the next escape/code unit.
    if (!closed && /[\uD800-\uDBFF]$/u.test(result)) {
      const last = result.at(-1)!;
      const encoded = JSON.stringify(last).slice(1, -1);
      fragment = encoded + fragment.slice(i);
      result = result.slice(0, -1);
    } else fragment = closed ? "" : fragment.slice(i);
    total += result.length;
    if (result) publish(result);
  };
}
