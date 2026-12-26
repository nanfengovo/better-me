import {combineModelReports,modelReportField,recordDirectProviderModelReport,type DirectProviderModelReport} from "./provider-observation.js";
import { z } from "zod";
import { readBoundedJson } from "../privacy/http-cloud.js";
import { PrivacyError } from "../privacy/types.js";
import { CareerTaskError } from "./evidence.js";
import { providerTokenCounts } from "./usage-meter.js";

// Eight MiB of decoded transfer traffic allows several thousand token-sized
// provider envelopes without treating metadata as user output. A single
// event or accepted completion still cannot occupy more than the old budget.
const WIRE_LIMIT = 8 * 1024 * 1024;
const FRAME_LIMIT = 1_000_000;
export const REPLY_TEXT_LIMIT = 1_000_000;

export function boundedReplyText() {
  let text="", bytes=0, trailingHigh=false;
  return {
    get value() { return text; },
    append(delta:string) {
      // Two JSON delta strings may contain opposite halves of a surrogate pair.
      if(!delta) return;
      const joined=trailingHigh && delta.charCodeAt(0)>=0xdc00 && delta.charCodeAt(0)<=0xdfff;
      bytes+=Buffer.byteLength(delta,"utf8")-(joined?2:0);
      if(bytes>REPLY_TEXT_LIMIT) throw new CareerTaskError("model_stream_output_budget",413);
      const last=delta.charCodeAt(delta.length-1);
      trailingHigh=last>=0xd800 && last<=0xdbff;
      text+=delta;
    },
  };
}
const PREVIEW_LIMIT = 32_000;

/** Incremental provider framing. No hidden retry; a JSON response to a
 * streaming request is handled by the caller as the same completion. */
export async function readTaskStream(
  response: Response, signal: AbortSignal, protocol: "sse" | "ndjson",
  handle: (value: unknown) => void,
) {
  const reader = response.body?.getReader();
  if (!reader) throw new CareerTaskError("empty_model_stream", 502);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM:true });
  let data:string[] = [], wireBytes=0, eventBytes=0, firstLine=true;
  let pending=new Uint8Array(0), used=0;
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
  function guardLine(size:number) {
    if(size>FRAME_LIMIT) throw new CareerTaskError("model_stream_frame_budget",413);
  }
  function append(part:Uint8Array) {
    const end=used+part.byteLength;
    guardLine((protocol==="sse"?eventBytes:0)+end);
    if(end>pending.byteLength) {
      const next=new Uint8Array(Math.min(FRAME_LIMIT,Math.max(end,pending.byteLength*2,1024)));
      next.set(pending.subarray(0,used));pending=next;
    }
    pending.set(part,used);used=end;
  }
  function line(part:Uint8Array,hasNewline:boolean) {
    let bytes=part;
    if(used) { append(part);bytes=pending.subarray(0,used);used=0; }
    guardLine((protocol==="sse"?eventBytes:0)+bytes.byteLength);
    let raw:string;
    try {raw=decoder.decode(bytes);} catch {throw new CareerTaskError("invalid_model_stream",502);}
    if(firstLine){raw=raw.replace(/^\uFEFF/u,"");firstLine=false;}
    const value=raw.replace(/\r$/u,"");
    if(protocol==="ndjson") return dispatch(value.trim());
    if(!value) { dispatch(data.join("\n"));data=[];eventBytes=0; }
    else {
      eventBytes+=bytes.byteLength+(hasNewline?1:0);guardLine(eventBytes);
      if(value.startsWith("data:")) data.push(value.slice(5).replace(/^ /u,""));
    }
  }
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (!ended) {
      signal.throwIfAborted();
      const next = await reader.read();
      signal.throwIfAborted();
      if(next.done) {
        if(used) line(new Uint8Array(0),false);
        if(data.length) dispatch(data.join("\n"));
        signal.throwIfAborted();break;
      }
      const chunk=next.value;
      wireBytes+=chunk.byteLength;
      if(wireBytes>WIRE_LIMIT) throw new CareerTaskError("model_stream_budget",413);
      // Scan each transport byte once; a split line grows geometrically up to
      // FRAME_LIMIT. A single read may contain many independent small events.
      let start=0;
      while(start<chunk.byteLength && !ended) {
        const lf=chunk.indexOf(10,start);
        if(lf===-1){append(chunk.subarray(start));break;}
        line(chunk.subarray(start,lf),true);
        signal.throwIfAborted();
        start=lf+1;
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
const packet = z.object({ model:z.unknown().optional(), choices: z.array(choice).optional(), usage, error: z.unknown().optional() });

export async function readOpenAiTaskStream(response: Response, signal: AbortSignal, onDelta: (value: string) => void) {
  signal.throwIfAborted();
  // SDK normally rejects non-2xx itself. Preserve an actual status if a
  // compatible transport returns it to this decoder; never read its body.
  if(!response.ok){
    await response.body?.cancel().catch(()=>{});
    signal.throwIfAborted();
    throw new CareerTaskError(response.status>=400&&response.status<=599?`model_provider_${response.status}`:"invalid_model_stream",response.status>=400&&response.status<=599?response.status:502);
  }
  if(!response.body)throw new CareerTaskError("empty_model_stream",502);
  const text=boundedReplyText();
  let finishReason: string | undefined;
  let observed: z.infer<typeof usage>;
  let modelReport:DirectProviderModelReport={reportedModel:null,modelEvidence:"not_reported"};
  const consume = (value: unknown, streaming: boolean) => {
    const parsed = packet.safeParse(value);
    if (!parsed.success || parsed.data.error != null || (!streaming && !parsed.data.choices?.length)) {
      throw new CareerTaskError("invalid_model_stream", 502);
    }
    modelReport=combineModelReports(modelReport,modelReportField(parsed.data.model));
    const primary = parsed.data.choices?.find((item, index) => (item.index ?? index) === 0);
    const addition = streaming ? primary?.delta?.content : primary?.message?.content;
    if (addition) {
      text.append(addition);
      if (streaming) onDelta(addition);
    }
    if (primary?.finish_reason) finishReason = primary.finish_reason;
    if (parsed.data.usage) observed = parsed.data.usage;
  };
  if (response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
    await readTaskStream(response, signal, "sse", value => consume(value, true));
  } else {
    try {
      consume(await readBoundedJson(response, REPLY_TEXT_LIMIT, signal), false);
    } catch(error) {
      signal.throwIfAborted();
      if(error instanceof PrivacyError){
        if(error.code==="privacy_http_output_limit")throw new CareerTaskError("model_stream_output_budget",413);
        if(error.code==="privacy_http_invalid_json")throw new CareerTaskError("invalid_model_stream",502);
        if(error.code==="privacy_http_failed")throw new CareerTaskError("empty_model_stream",502);
      }
      throw error;
    }
  }
  if (!finishReason && !text.value) throw new CareerTaskError("empty_model_stream", 502);
  const result={ text:text.value, finishReason: finishReason ?? "incomplete", ...providerTokenCounts(observed && {
    input_tokens: observed.prompt_tokens, output_tokens: observed.completion_tokens,
    input_token_details: { cache_read: observed.prompt_tokens_details?.cached_tokens },
  }) };
  recordDirectProviderModelReport(result,modelReport);
  return result;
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
