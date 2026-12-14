import type { TokenCounter } from "@better-me/agent-contracts";
import { z } from "zod";
import { isLoopbackHost, readBoundedJson } from "../privacy/http-cloud.js";

const modelList = z.object({
  models: z.array(z.object({
    name: z.string(),
    model: z.string().optional(),
    digest: z.string().optional(),
    remote_host: z.unknown().optional(),
    remote_model: z.unknown().optional(),
    details: z.object({ family: z.string().optional(), format: z.string().optional() }).optional(),
  })).max(2_000),
});

// Avoid allocating per-element validation errors for untrusted, potentially
// very large arrays returned by a local API-compatible server.
function vocabularyEntries(limit: number) {
  return z.custom<string[]>(value => Array.isArray(value) && value.length > 0 &&
    value.length <= limit && value.every(item => typeof item === "string" && item.length <= 512));
}

const gemmaVocabulary = z.object({
  remote_host: z.never().optional(),
  remote_model: z.never().optional(),
  parameters: z.string().optional(),
  model_info: z.object({
    "gemma4.context_length": z.number().int().positive().optional(),
    "tokenizer.ggml.model": z.literal("gemma4"),
    "tokenizer.ggml.add_space_prefix": z.literal(false),
    "tokenizer.ggml.tokens": vocabularyEntries(400_000),
    "tokenizer.ggml.merges": vocabularyEntries(1_000_000),
  }),
});

// Keep only the vocabulary for the most recently used local model. Never cache
// input text or share prompts with the metadata endpoint.
const capacities = new WeakMap<TokenCounter, number>();
export const vocabularyWindow = (count?: TokenCounter) => count && capacities.get(count);
let cached: { origin: string; digest: string; counter: TokenCounter } | undefined;

/** Resolve once per task. The result counts plain text, excluding chat framing,
 * special tokens and response space, which are budgeted by the caller. */
export async function resolveLocalTokenCounter(
  origin: string, model: string, signal: AbortSignal,
): Promise<TokenCounter | undefined> {
  signal.throwIfAborted();
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" || !isLoopbackHost(url.hostname) || url.username || url.password) return;
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(2_500)]);
    const options = { signal: requestSignal, redirect: "error" } as const;
    const tags = await fetch(new URL("/api/tags", url), options);
    const { models } = modelList.parse(await readBoundedJson(tags, 1_000_000, requestSignal));
    const entry = models.find(tag => tag.name === model || tag.model === model ||
      (!model.includes(":") && tag.name === model + ":latest"));
    if (!entry?.digest || !/^(?:sha256:)?[0-9a-f]{64}$/i.test(entry.digest) ||
        entry.remote_model !== undefined || entry.remote_host !== undefined ||
        entry.details?.format !== "gguf" || entry.details.family !== "gemma4") return;
    if (cached?.origin === url.origin && cached.digest === entry.digest) return cached.counter;

    const response = await fetch(new URL("/api/show", url), {
      ...options, method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: entry.name, verbose: true }),
    });
    const data = await readBoundedJson(response, 20 * 1024 * 1024, requestSignal);
    const { model_info: info, parameters } = gemmaVocabulary.parse(data);
    const counter = gemmaCounter(info["tokenizer.ggml.tokens"], info["tokenizer.ggml.merges"]);
    signal.throwIfAborted();
    if (counter && info["gemma4.context_length"]) {
      const explicit = Number(parameters?.match(/^num_ctx\s+(\d+)\s*$/m)?.[1]);
      const maximum = info["gemma4.context_length"];
      capacities.set(counter, explicit >= 512 ? Math.min(maximum, explicit) : maximum);
    }
    if (counter) cached = { origin: url.origin, digest: entry.digest, counter };
    return counter;
  } catch {
    // Older Ollama versions and third-party compatible endpoints may omit GGUF
    // metadata. Preserve the existing conservative estimate in that case.
    signal.throwIfAborted();
    return undefined;
  }
}

function gemmaCounter(tokens: string[], merges: string[]): TokenCounter | undefined {
  const alphabet = new Set(tokens.filter(token => token.length === 1 ||
    (token.length === 2 && token.codePointAt(0)! > 0xffff)));
  if (!alphabet.has("▁")) return;
  const ranks = new Map<string, number>();
  for (const [rank, pair] of merges.entries()) {
    const separator = pair.indexOf(" ");
    if (separator <= 0 || separator === pair.length - 1 ||
        separator !== pair.lastIndexOf(" ")) return;
    ranks.set(pair, rank);
  }
  return text => countGemmaTokens(text, alphabet, ranks);
}

// Gemma 4 GGUF uses ordered BPE merges over Unicode symbols with escaped spaces.
// A merge changes only its two neighbors. Prioritize by rank then by the
// leftmost position and discard stale candidates when they reach the front.
function countGemmaTokens(text: string, alphabet: Set<string>, ranks: Map<string, number>): number {
  const symbols = Array.from(text.replaceAll(" ", "▁"));
  const size = symbols.length;
  const next = new Int32Array(size);
  const previous = new Int32Array(size);
  const queue: number[] = [];
  let count = size;

  function priority(left: number): number | undefined {
    const right = next[left]!;
    if (right < 0 || right >= size) return;
    const rank = ranks.get(symbols[left] + " " + symbols[right]);
    if (rank !== undefined) return rank * size + left;
  }
  function schedule(left: number) {
    if (left < 0) return;
    const key = priority(left);
    if (key === undefined) return;
    let index = queue.length;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (queue[parent]! <= key) break;
      queue[index] = queue[parent]!;
      index = parent;
    }
    queue[index] = key;
  }

  for (let i = 0; i < size; i++) {
    next[i] = i + 1;
    previous[i] = i - 1;
    const symbol = symbols[i]!;
    if (!alphabet.has(symbol)) count += Buffer.byteLength(symbol) - 1;
    schedule(i);
  }
  while (queue.length) {
    const key = popMinimum(queue);
    const left = key % size;
    if (priority(left) !== key) continue;
    const right = next[left]!;
    const after = next[right]!;
    symbols[left] += symbols[right]!;
    next[left] = after;
    next[right] = -1;
    if (after < size) previous[after] = left;
    count--;
    schedule(previous[left]!);
    schedule(left);
  }
  return count;
}

function popMinimum(queue: number[]): number {
  const result = queue[0]!;
  const last = queue.pop()!;
  if (queue.length) {
    let index = 0;
    while (index * 2 + 1 < queue.length) {
      let child = index * 2 + 1;
      if (child + 1 < queue.length && queue[child + 1]! < queue[child]!) child++;
      if (last <= queue[child]!) break;
      queue[index] = queue[child]!;
      index = child;
    }
    queue[index] = last;
  }
  return result;
}
