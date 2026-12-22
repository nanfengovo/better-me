import type { LlmConfig } from "@better-me/core";
import { z } from "zod";
import { agentOrigin, captureIdentityLease, ownedFetch } from "../../lib/identity";
import { readRuntimeConnection } from "../../lib/runtime-connection";
import { validateTranslatedDocument, validateTranslatedSegment } from "./jd-translation-validator";

type JobText = { title: string; description: string };
type TranslationInput = JobText & {
  config?: LlmConfig;
  signal: AbortSignal;
  onProgress?: (done: number, total: number) => void;
};
type NativeTranslator = {
  translate: (text: string, options: { signal: AbortSignal }) => Promise<string>;
  destroy: () => void;
};
type NativeApi = {
  availability: (pair: { sourceLanguage: string; targetLanguage: string }) => Promise<string>;
  create: (options: { sourceLanguage: string; targetLanguage: string; signal: AbortSignal }) => Promise<NativeTranslator>;
};
const segmentLimit = 900;
const batchLimit = 10;
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const unavailable = "本机翻译不可用。请启动 Ollama 并安装支持中文的对话模型，或在已安装中英翻译包的浏览器中重试。";
const incomplete = "译文未通过质量校验（包含异常标记或关键信息变化），已保留原文。请重试或切换本机模型。";
const replySchema = z.object({
  model: z.string().min(1).max(120),
  digest: z.string().regex(/^(?:sha256:)?[a-f0-9]{64}$/),
  segments: z.array(z.string().trim().min(1).max(3600)).min(1).max(batchLimit),
}).strict();
const contact = /https?:\/\/[^\s<>"，。；）]*[^\s<>"，。；）.,;:!?)]|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi;
const nonLatin = /[\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Cyrillic}\p{sc=Arabic}\p{sc=Thai}\p{sc=Devanagari}]/u;

// Standalone tool/skill lists should survive both literal local models and
// engines which translate product names as common nouns (for example Python).
const technology = /^(?:python|docker|kubernetes|java(?:script)?|typescript|rust|golang|ruby|swift|kotlin|scala|node\.?js|react(?:\.js)?|vue(?:\.js)?|angular|spring|linux|windows|macos|android|ios|git(?:hub|lab)?|mysql|postgres(?:ql)?|redis|mongodb|nginx|azure|figma|excel|c\+\+|c#|\.net)$/iu;
function onlyTechnologies(text: string) {
  const tokens = text.replace(/^\s*[-*•]\s*/u, "").split(/[\s,，、/|]+/u).filter(Boolean);
  return tokens.length > 0 && tokens.every(word => technology.test(word) || /^[A-Z]{1,4}$/u.test(word) || /^[A-Z][A-Za-z]+[A-Z][\w.]+$/u.test(word) || /^v?\d+(?:\.\d+)*$/u.test(word));
}

function needsTranslation(text: string): boolean {
  const words = text.replace(contact, "");
  if (nonLatin.test(words)) return true;
  if (/\p{sc=Han}/u.test(words) || onlyTechnologies(words)) return false;
  const latin = words.match(/[a-z]+/gi);
  if (latin?.every(word => word.length <= 4 && word === word.toUpperCase())) return false;
  return /\p{sc=Latin}{3,}|\p{sc=Latin}{2}\s+\p{sc=Latin}{2}/u.test(words);
}

// Preserve Chinese text and all separators in the original buffer. The model
// only receives foreign spans and cannot rewrite the source job or its layout.
type Span = { raw: string; translate: boolean };
function split(text: string): Span[] {
  const parts: Span[] = [];
  const add = (raw: string, translate = needsTranslation(raw)) => parts.push({ raw, translate });
  for (const line of text.split(/(\r\n|\r|\n)/u)) {
    const mixed = /\p{sc=Han}/u.test(line) && !nonLatin.test(line);
    const blocks = mixed ? line.split(/([\p{sc=Han}：，。！？；、（）【】「」]+)/u) : [line];
    for (const block of blocks) {
      // A single Latin token inside a Chinese line is commonly a skill or product name.
      if (mixed && block.trim().split(/\s+/u).length < 2) {
        add(block, false);
        continue;
      }
      let rest = block;
      while (rest.length > segmentLimit) {
        const part = rest.slice(0, segmentLimit);
        const pos = Math.max(part.lastIndexOf(". "), part.lastIndexOf(" "), part.lastIndexOf("。"));
        const end = pos > segmentLimit / 3 ? pos + 1 : /[\uD800-\uDBFF]$/.test(part) ? part.length - 1 : part.length;
        add(rest.slice(0, end));
        rest = rest.slice(end);
      }
      add(rest);
    }
  }
  return parts;
}

export function needsAtlasJdTranslation(title: string, description: string): boolean {
  return split(title).some(part => part.translate) || split(description).some(part => part.translate);
}

// Some browser implementations keep working after cancellation. Stop waiting
// as soon as the reader closes and release late-created native resources.
function cancellable<T>(work: Promise<T>, signal: AbortSignal, release?: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(value => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) release?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

async function readyTranslator(texts: string[], signal: AbortSignal) {
  const api = (globalThis as typeof globalThis & { Translator?: NativeApi }).Translator;
  if (!api || texts.some(text => nonLatin.test(text))) return;
  const pair = { sourceLanguage: "en", targetLanguage: "zh" };
  try {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    if (await cancellable(api.availability(pair), deadline) !== "available") return;
    signal.throwIfAborted();
    return await cancellable(api.create({ ...pair, signal }), deadline, value => value.destroy());
  } catch { signal.throwIfAborted(); return; }
}

function localPreference(config?: LlmConfig) {
  if (config?.provider !== "ollama") return;
  try {
    const url = new URL(config.baseUrl);
    if (loopback.has(url.hostname) && url.protocol === "http:" && url.port === "11434" &&
        /^[\w.-]+(?:\/[\w.-]+)*(?::[\w.-]+)?$/.test(config.model) && !/cloud|embed|rerank/i.test(config.model)) return config.model;
  } catch { return; }
}

async function translateBatch(segments: string[], signal: AbortSignal, model?: string, digest?: string) {
  const origin = new URL(agentOrigin());
  if (!loopback.has(origin.hostname) || !["http:", "https:"].includes(origin.protocol)) {
    throw new Error("请在本机 BetterMe 中打开岗位，或使用已安装中英翻译包的浏览器。");
  }
  const runtime = readRuntimeConnection();
  const response = await ownedFetch(new URL("/api/v1/agent/atlas/translate", origin).href, {
    method: "POST", redirect: "error", signal,
    headers: { "Content-Type": "application/json", ...(!runtime?.sessionAuth && { Authorization: `Bearer ${runtime?.agentToken ?? "better-me-agent-token"}` }) },
    body: JSON.stringify({ segments, model, digest }),
  }).catch(() => { signal.throwIfAborted(); throw new Error(unavailable); });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 404) throw new Error("当前服务尚不支持翻译。请更新或重启本机 BetterMe 服务后重试。");
    if (response.status === 429) throw new Error("本机模型用量已达上限，请检查账号预算后重试。");
    if (response.status === 422) throw new Error(incomplete);
    if (response.status === 504) throw new Error("本机翻译超时，请稍后重试或切换较小的本机模型。");
    if ([401, 403, 409].includes(response.status)) throw new Error("登录状态发生变化，请重新登录原账号后重试。");
    throw new Error(unavailable);
  }
  const result = replySchema.safeParse(await response.json().catch(() => undefined));
  if (!result.success || result.data.segments.length !== segments.length ||
      (digest && (digest !== result.data.digest || model !== result.data.model))) throw new Error(incomplete);
  return result.data;
}

function validate(source: string, translated: string): string {
  const result = validateTranslatedSegment(source, translated);
  if (!result.ok) throw new Error(incomplete);
  return result.text;
}

// Local engines sometimes preserve the English “role, discipline” order.
// Limit reordering to graded titles and a single unambiguous discipline.
function localizedTitle(source: string, text: string): string {
  if (!/^[a-z ]+ (?:\d{1,2}|[ivx]+),\s*[a-z ]+$/i.test(source.trim())) return text;
  return text.replace(/^(\s*)((?:操作员|工程师|技术员|专员|分析师|经理)\s*(?:\d{1,2}|[IVX]+))\s*[,，]\s*(制造|生产|质量|工艺|软件|硬件|设备|测试|研发)(\s*)$/u, "$1$3$2$4");
}

/** Explicit, stateless translation of the current public title and JD only. */
export async function translateAtlasJd(input: TranslationInput): Promise<JobText> {
  const lease = captureIdentityLease();
  const signal = AbortSignal.any([input.signal, lease.signal]);
  signal.throwIfAborted();
  const title = split(input.title);
  const description = split(input.description);
  const work = [...title, ...description].filter(span => span.translate).map(span => ({ span, text: span.raw.trim() }));
  if (!work.length) return { title: input.title, description: input.description };
  let model = localPreference(input.config);
  let digest: string | undefined;
  input.onProgress?.(0, work.length);
  const native = await readyTranslator(work.map(part => part.text), signal);
  try {
    for (let index = 0; index < work.length;) {
      signal.throwIfAborted();
      const batch = [work[index]!];
      let length = batch[0]!.text.length;
      while (!native && batch.length < batchLimit && index + batch.length < work.length) {
        const next = work[index + batch.length]!;
        if (length + next.text.length > segmentLimit) break;
        length += next.text.length;
        batch.push(next);
      }
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(100_000)]);
      let answers: string[];
      if (native) {
        answers = [await cancellable(native.translate(batch[0]!.text, { signal: deadline }), deadline).catch(() => {
          signal.throwIfAborted();
          throw new Error("浏览器翻译失败，请检查中英翻译包后重试。");
        })];
      } else {
        const result = await translateBatch(batch.map(part => part.text), deadline, model, digest);
        ({ model, digest } = result);
        answers = result.segments;
      }
      deadline.throwIfAborted();
      const verifiedAnswers: string[] = new Array(batch.length);
      const retryIndices: number[] = [];
      batch.forEach(({ text }, j) => {
        const checked = validateTranslatedSegment(text, answers[j] ?? "");
        if (checked.ok) verifiedAnswers[j] = checked.text;
        else retryIndices.push(j);
      });
      if (retryIndices.length > 0) {
        // When a multi-segment batch suffers trailing token/meta drift on 1-2 lines, retry only those lines singly.
        if (!native && batch.length > 1 && retryIndices.length <= 2) {
          for (const j of retryIndices) {
            deadline.throwIfAborted();
            const single = await translateBatch([batch[j]!.text], deadline, model, digest);
            ({ model, digest } = single);
            verifiedAnswers[j] = validate(batch[j]!.text, single.segments[0] ?? "");
          }
        } else {
          throw new Error(incomplete);
        }
      }
      batch.forEach(({ span, text }, j) => {
        span.raw = span.raw.replace(text, () => verifiedAnswers[j]!);
      });
      index += batch.length;
      input.onProgress?.(index, work.length);
    }
    signal.throwIfAborted();
    const assembled = {
      title: localizedTitle(input.title, title.map(s => s.raw).join("")),
      description: description.map(s => s.raw).join(""),
    };
    if (!validateTranslatedDocument(assembled, { title: input.title, description: input.description }).ok) {
      throw new Error(incomplete);
    }
    return assembled;
  } finally { native?.destroy(); }
}
