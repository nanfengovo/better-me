import { normalizeOpenWeightId, type ModelPriceRate } from "@better-me/core";
import { z } from "zod";

export const usdPrice = z.number().min(0).max(500);
type Provider = ModelPriceRate["provider"];
type Table = { heading: string; rows: string[][] };

function clean(value: string) {
  return value.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, "")
    .replace(/<br\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&(?:nbsp|le|gt|lt|amp|dollar);|&#(?:36|160);/g, entity =>
      ({ "&nbsp;": " ", "&le;": "≤", "&gt;": ">", "&lt;": "<", "&amp;": "&", "&dollar;": "$", "&#36;": "$", "&#160;": " " })[entity] ?? entity)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*`]/g, "").trim();
}

function* tables(body: string): Generator<Table> {
  const pattern = /<table\b[^>]*>([\s\S]*?)<\/table>|(?:^[ \t]*\|[^\r\n]+\r?\n?)+/gim;
  let end = 0;
  let heading = "";
  for (const table of body.matchAll(pattern)) {
    const between = body.slice(end, table.index);
    end = table.index + table[0].length;
    const headers = [...between.matchAll(/^#{2,6}\s+(.+)$|<h[2-6]\b[^>]*>([\s\S]*?)<\/h[2-6]>/gim)];
    const header = headers.at(-1);
    if (header) heading = clean(header[1] ?? header[2] ?? "");
    if (!table[1]) {
      const rows = table[0].trim().split(/\r?\n/).map(line =>
        line.trim().replace(/^\||\|$/g, "").split("|").map(clean));
      const separators = rows.flatMap((row, index) =>
        row.every(cell => /^:?-{2,}:?$/.test(cell)) ? [index] : []);
      if (separators.length === 0) yield { heading, rows };
      for (const [index, separator] of separators.entries()) {
        const header = rows[separator - 1];
        if (header) yield { heading, rows: [header, ...rows.slice(separator + 1, (separators[index + 1] ?? rows.length + 1) - 1)] };
      }
      continue;
    }
    const rows: string[][] = [];
    const spans = new Map<number, { remaining: number; value: string }>();
    for (const row of table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells: string[] = [];
      for (const [column, span] of spans) {
        cells[column] = span.value;
        if (--span.remaining === 0) spans.delete(column);
      }
      let column = 0;
      for (const cell of (row[1] ?? "").matchAll(/<t[hd]\b([^>]*)>([\s\S]*?)<\/t[hd]>/gi)) {
        const width = Math.min(30, Number(/\bcolspan=["']?(\d+)/i.exec(cell[1] ?? "")?.[1] ?? 1));
        const height = Number(/\browspan=["']?(\d+)/i.exec(cell[1] ?? "")?.[1] ?? 1);
        const value = clean(cell[2] ?? "");
        for (let offset = 0; offset < width; offset++) {
          while (cells[column] !== undefined) column++;
          cells[column] = value;
          if (height > 1) spans.set(column, { remaining: height - 1, value });
          column++;
        }
      }
      rows.push(cells);
    }
    yield { heading, rows };
  }
}

function money(value: string | undefined): number | undefined {
  if (!value) return;
  const text = value.replace(/,/g, "").trim();
  if (/\b(?:per hour|storage price)\b/i.test(text) && !/\n/.test(text)) return;
  if (/^free(?: of charge)?$/i.test(text)) return 0;
  const match = /(?:^|\s)\$\s*(-?\d+(?:\.\d+)?)(?![\d.])/.exec(text)
    ?? /^(-?\d+(?:\.\d+)?)\s*(?:USD)?$/i.exec(text);
  if (match) return usdPrice.parse(Number(match[1]));
}

function rate(provider: Provider, id: string, input: number | undefined, output: number | undefined, cached?: number): ModelPriceRate | undefined {
  if (input === undefined || output === undefined) return;
  return { provider, id, inputPerMillionUsd: input, outputPerMillionUsd: output,
    ...(cached !== undefined && { cachedInputPerMillionUsd: cached }) };
}

function checked(rates: readonly (ModelPriceRate | undefined)[], minimum: number) {
  const unique = new Map<string, ModelPriceRate>();
  for (const item of rates) {
    if (!item) continue;
    const key = `${item.provider}/${item.id}`;
    if (!unique.has(key)) unique.set(key, item);
  }
  if (unique.size < minimum) throw new Error("pricing_parse_sanity_gate");
  return [...unique.values()];
}

const nonstandard = /\b(batch|flex|priority|ultrafast|fast mode|fine.tuning|long context)\b/i;
const geminiId = /\bgemini-\d[\w.-]*/i;
const deepSeekId = /^deepseek-(?:flash|v4-pro|chat|reasoner)(?=\s|[（(^]|$)/i;

function rowRates(table: Table, provider: Provider, modelId: (label: string) => string | undefined) {
  const [rawHeader, ...rows] = table.rows;
  if (!rawHeader || nonstandard.test(table.heading)) return [];
  const header = rawHeader.map(cell => cell?.toLowerCase() ?? "");
  const model = header.findIndex(cell => /^models?(?:\s|$)|^model id$/.test(cell));
  const standard = (cell: string) => !nonstandard.test(cell) && !/cache|storage|audio|image|per second/.test(cell);
  const input = header.findIndex(cell =>
    (/\binput\b/.test(cell) && standard(cell)) || (provider === "deepseek" && /cache miss/.test(cell)));
  const output = header.findIndex(cell => /\boutput\b/.test(cell) && standard(cell));
  const cache = header.findIndex(cell => /cached input|cache hits?\b|cache read|context cach/.test(cell)
    && !nonstandard.test(cell) && !/storage/.test(cell));
  if (model < 0 || input < 0 || output < 0) return [];
  return rows.flatMap(row => {
    const id = modelId(row[model] ?? "");
    return id ? [rate(provider, id, money(row[input]), money(row[output]), money(row[cache]))] : [];
  });
}

export function parseOpenAiPricing(body: string) {
  return checked([...tables(body)].flatMap(table => rowRates(table, "openai", label =>
    /^(gpt-[\w.-]+|o[13](?:-[\w.-]+)?|o4-mini(?:-[\w.-]+)?)(?=\s|$)/i.exec(label)?.[1]?.toLowerCase())), 4);
}

export function parseAnthropicPricing(body: string) {
  return checked([...tables(body)].flatMap(table => rowRates(table, "anthropic", label => {
    const exact = /\bclaude-[\w.-]+\b/i.exec(label)?.[0];
    if (exact) return exact.toLowerCase().replace(/(\d)\.(?=\d)/g, "$1-");
    const named = /\bClaude\s+(Opus|Sonnet|Haiku|Fable|Mythos)\s+(\d+(?:\.\d+)*)/i.exec(label);
    if (named) return `claude-${named[1]?.toLowerCase()}-${named[2]?.replaceAll(".", "-")}`;
    const legacy = /\bClaude\s+(3(?:\.\d+)?)\s+(Opus|Sonnet|Haiku)/i.exec(label);
    return legacy && legacy[1] ? `claude-${legacy[1].replaceAll(".", "-")}-${legacy[2]?.toLowerCase()}` : undefined;
  })), 3);
}

export function parseDeepSeekPricing(body: string) {
  const rates: (ModelPriceRate | undefined)[] = [];
  for (const table of tables(body)) {
    const { rows } = table;
    const modelHeader = rows.find(row => /^model$/i.test(row[0] ?? "") && row.some(cell => deepSeekId.test(cell)));
    if (!modelHeader) {
      rates.push(...rowRates(table, "deepseek", label => deepSeekId.exec(label)?.[0]?.toLowerCase()));
      continue;
    }
    const ids = modelHeader.flatMap(cell => deepSeekId.exec(cell)?.[0]?.toLowerCase() ?? []);
    const values: Record<string, (number | undefined)[]> = {};
    let category: string | undefined;
    for (const row of rows) {
      const labels = row.slice(0, -ids.length).join(" ");
      if (/cache\s*hit/i.test(labels)) category = "cached";
      else if (/cache\s*miss/i.test(labels)) category = "input";
      else if (/output tokens|输出/i.test(labels)) category = "output";
      else if (!/^\s*(?:off[- ]peak|peak)\s*$/i.test(labels)) category = undefined;
      if (!category || /off[- ]peak/i.test(labels)) continue;
      const cells = row.slice(-ids.length);
      if (cells.every(cell => /\$/.test(cell))) values[category] = cells.map(money);
    }
    ids.forEach((id, index) => rates.push(rate("deepseek", id, values.input?.[index], values.output?.[index], values.cached?.[index])));
  }
  return checked(rates, 2);
}

function geminiTableRate(id: string, rows: string[][]) {
  const headerIndex = rows.findIndex(row => row.some(cell => /paid tier/i.test(cell)));
  if (headerIndex < 0) return;
  const paid = rows[headerIndex]?.findIndex(cell => /paid tier/i.test(cell)) ?? -1;
  const unit = rows[headerIndex]?.[paid] ?? "";
  if (/per\s+(?!1(?:m|[,.]?000[,.]?000|\s*million)\b)/i.test(unit)) return;
  const values = rows.slice(headerIndex + 1);
  const price = (pattern: RegExp) => {
    const row = values.find(cells => pattern.test(cells[0] ?? ""));
    return money(row?.[paid]);
  };
  return rate("gemini", id, price(/^input price/i), price(/^output price/i), price(/^context cach/i));
}

export function parseGeminiPricing(body: string) {
  const rates: (ModelPriceRate | undefined)[] = [];
  const htmlHeadingId = (heading: string) => {
    const id = geminiId.exec(heading)?.[0];
    if (id) return id.toLowerCase();
    return /\bGemini\s+(\d+(?:\.\d+)?)\s+(Flash(?:-Lite)?|Pro)(?:\s+(Preview))?\b/i
      .exec(heading)?.slice(0, 4).filter(Boolean).slice(1).reduce((name, part) => `${name}-${part.toLowerCase()}`, "gemini");
  };
  for (const table of tables(body)) {
    rates.push(...rowRates(table, "gemini", label => geminiId.exec(label)?.[0]?.toLowerCase()));
    const id = htmlHeadingId(table.heading);
    if (id && !nonstandard.test(table.heading)) rates.push(geminiTableRate(id, table.rows));
  }
  // AI Studio's Markdown uses Markdoc tabs and list-based table cells.
  for (const section of body.split(/(?=^#{2,6}\s+)/m)) {
    const heading = section.split("\n", 1)[0] ?? "";
    const standard = /\{%\s*tab\s+title="Standard"\s*%\}([\s\S]*?)\{%\s*\/tab\s*%\}/i.exec(section)?.[1];
    if (!standard) continue;
    const id = geminiId.exec(section.split(/{%\s*tabs|{%\s*tab\b/)[0] ?? "")?.[0]?.toLowerCase() ?? htmlHeadingId(heading);
    if (!id) continue;
    for (const table of standard.matchAll(/\{%\s*table\s*%\}([\s\S]*?)\{%\s*\/table\s*%\}/gi)) {
      const rows = (table[1] ?? "").split(/^\s*---\s*$/m).map(row =>
        row.trim().split(/^\s*\*\s+/m).map(clean).filter(Boolean));
      rates.push(geminiTableRate(id, rows));
    }
  }
  return checked(rates, 3);
}

const modelSlug = z.string().regex(/^[\w][\w.:-]{0,159}$/);
const qualifiedModelSlug = z.string().regex(/^(?:[\w.-]+\/)?[\w][\w.:-]{0,159}$/);
const paidOpenWeight = /^(?:gemma|qwen|llama|mistral|phi|deepseek-r1)(?=[-.:\d]|$)/;
const registryModel = z.object({
  id: z.string().regex(/^(?:accounts\/fireworks\/models\/|[\w.-]+\/)?[\w][\w.:-]{0,159}$/i),
  cost: z.object({ input: usdPrice, output: usdPrice, cache_read: usdPrice.optional() }),
});
const registryProvider = z.object({ models: z.record(z.string(), z.unknown()) });
const nativeProviders = { openai: "openai", deepseek: "deepseek", google: "gemini", anthropic: "anthropic" } as const;

function registryModels(section: unknown) {
  const parsed = registryProvider.safeParse(section);
  if (!parsed.success) return [];
  return Object.values(parsed.data.models).flatMap(model => {
    const result = registryModel.safeParse(model);
    return result.success ? [result.data] : [];
  });
}

export function parseModelsDevRegistry(json: unknown) {
  const root = z.record(z.string(), z.unknown()).parse(json);
  const nativeRates = Object.entries(nativeProviders).flatMap(([key, provider]) =>
    registryModels(root[key]).flatMap(({ id, cost }) => {
      id = id.toLowerCase();
      if (!modelSlug.safeParse(id).success || (key === "google" && paidOpenWeight.test(id))) return [];
      return [rate(provider, id, cost.input, cost.output, cost.cache_read)];
    }));
  const hosting = ["google", "amazon-bedrock", "deepinfra", "together", "togetherai", "fireworks-ai", "openrouter"];
  const openRates = hosting.flatMap(key => registryModels(root[key]).flatMap(({ id, cost }) => {
    if (/:free$/i.test(id) || (cost.input === 0 && cost.output === 0)) return [];
    const model = key === "amazon-bedrock"
      ? id.replace(/^(?:(?:us|eu|apac|global)\.)?(?:google|meta|qwen|mistral|microsoft|deepseek)\./i, "")
        .replace(/-v\d+(?::\d+)?$/i, "")
      : id.replace(/^accounts\/fireworks\/models\//i, "");
    const normalized = normalizeOpenWeightId(model);
    if (!paidOpenWeight.test(normalized)) return [];
    return [rate("open-weights", normalized, cost.input, cost.output, cost.cache_read)];
  }));
  return checked([...nativeRates, ...openRates], 10);
}

const perTokenPrice = z.string().trim().min(1)
  .transform(value => Number((Number(value) * 1_000_000).toPrecision(15))).pipe(usdPrice);
const openRouterRoot = z.object({ data: z.array(z.unknown()) });
const openRouterModel = z.object({
  id: qualifiedModelSlug,
  name: z.string().optional(),
  pricing: z.object({
    prompt: perTokenPrice,
    completion: perTokenPrice,
    input_cache_read: perTokenPrice.optional(),
  }),
});

export function parseOpenRouterPricing(json: unknown): ModelPriceRate[] {
  const { data } = openRouterRoot.parse(json);
  return checked(data.flatMap(entry => {
    const result = openRouterModel.safeParse(entry);
    if (!result.success) return [];
    const { id, name, pricing } = result.data;
    if (/:free$/i.test(id) || (pricing.prompt === 0 && pricing.completion === 0)) return [];
    const [namespace, slug] = id.toLowerCase().split("/");
    if (!namespace || !slug) return [];
    const openWeight = /^(?:qwen|meta-llama|mistralai)$/.test(namespace)
      || (namespace === "google" && /^gemma-/.test(slug))
      || (namespace === "microsoft" && /^phi-/.test(slug))
      || (namespace === "deepseek" && /^deepseek-r1/.test(slug));
    if (!openWeight && (!Object.hasOwn(nativeProviders, namespace)
      || (namespace === "google" && !slug.startsWith("gemini-")))) return [];
    const provider = openWeight ? "open-weights" : nativeProviders[namespace as keyof typeof nativeProviders];
    const item = rate(provider, openWeight ? normalizeOpenWeightId(id) : slug,
      pricing.prompt, pricing.completion, pricing.input_cache_read);
    return item ? [{ ...item, ...(name && { displayName: name }) }] : [];
  }), 10);
}
