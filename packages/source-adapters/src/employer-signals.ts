import { SaxesParser } from "saxes";
import { includesSearchText, normalizeSearchText, normalizeSourceUrl, ToolError, type SourceDefinition } from "@better-me/opportunities";
import { plainText, publicUrl } from "./adapters/common.js";
import { CareerWebSearchResultSchema } from "./career-discovery-contracts.js";
import type { CareerWebSearchProvider } from "./career-discovery.js";
import type { SourceDiscoveryExecution } from "./discovery.js";
import { SourceTransportError } from "./transport.js";
import { EmployerSignalSchema, EmployerSignalSearchInputSchema, redactEmployerSearchKeys, type EmployerSignal, type EmployerSignalSearchResult } from "./employer-signal-contracts.js";

type Providers = { careerWebSearchProvider?: CareerWebSearchProvider; employerSignals?: "bing-rss" };
const paths = ["/news/search", "/search"] as const;
const policy: SourceDefinition = {
  sourceId: "interactive-employer-signals", name: "Bing 网页与资讯", adapterId: "employer-signals", adapterVersion: "1",
  capabilities: ["discover-sources"], entityType: "company-directory", runtime: ["local-service"], status: "active", enabled: true,
  remoteFilters: [], endpointPolicy: { allowedHosts: ["www.bing.com"], allowedPathPrefixes: [...paths], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
  attribution: { label: "Bing", homepageUrl: "https://www.bing.com/", usage: "link-only", requiresAttribution: true },
  refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 8, maxPages: 2, requestsPerMinute: 12 },
};

export function employerSignalProvider({ careerWebSearchProvider, employerSignals }: Providers): string | null {
  if (careerWebSearchProvider) return careerWebSearchProvider.metadata?.label ?? "Host-installed career search";
  return employerSignals === "bing-rss" ? policy.name : null;
}

function excerpt(text: string, limit: number) {
  return redactEmployerSearchKeys(plainText(text).normalize("NFKC")).replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/[^\s@]{1,128}@[^\s@]+|(?:\+?\d[ .()-]*){10,}|(?:电话|邮箱|微信|手机|tel|email|wechat)\s*[:：]\s*\S+/gi, "…")
    .replace(/(?:https?:\/\/|(?:auth|password|secret|token|session(?:id)?|api[_-]?key|credential|sig)=|\bbearer\s+)[^\s]+/gi, "…")
    .trim().slice(0, limit);
}

function signal(raw: string, title: string, description: string, date?: string): EmployerSignal | undefined {
  const url = publicUrl(raw);
  if (!url || /[\\\s\p{Cc}\p{Cf}]/u.test(raw)) return;
  const time = date && /\s(?:GMT|UTC|[+-]\d{4})$/i.test(date) ? Date.parse(date) : NaN;
  const parsed = EmployerSignalSchema.safeParse({
    url: normalizeSourceUrl(url), title: excerpt(title, 300), snippet: excerpt(description, 700),
    ...(Number.isFinite(time) ? { publishedAt: new Date(time).toISOString() } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

function destination(link: string): string {
  try {
    const url = new URL(link);
    if (url.hostname === "www.bing.com" && url.pathname === "/news/apiclick.aspx"
      && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.port) {
      const targets = url.searchParams.getAll("url");
      return targets.length === 1 ? targets[0]! : "";
    }
    return link;
  } catch { return ""; }
}

function changed(): never { throw new ToolError("source-changed"); }

/** Ignore unrelated XML subtrees and never resolve entities or visit the links. */
function parseFeed(xml: string): EmployerSignal[] {
  const parser = new SaxesParser(), stack: string[] = [], results: EmployerSignal[] = [];
  let fields: Map<string, string> | undefined, channel = false, items = 0, tags = 0;
  parser.on("error", changed);
  parser.on("doctype", changed);
  parser.on("processinginstruction", changed);
  parser.on("opentag", ({ name }) => {
    if (++tags > 5000 || stack.length > 16) throw new ToolError("budget-exceeded");
    if (!stack.length && name !== "rss") changed();
    if (stack.length === 1 && name === "channel") {
      if (channel) changed();
      channel = true;
    }
    if (stack.length === 2 && stack[1] === "channel" && name === "item") {
      if (++items > 100) throw new ToolError("budget-exceeded");
      fields = new Map();
    }
    if (fields && stack.length === 3 && ["title", "description", "link", "pubDate"].includes(name)) {
      if (fields.has(name)) changed();
      fields.set(name, "");
    }
    stack.push(name);
  });
  function accumulate(value: string) {
    const field = stack[3];
    if (fields && stack.length === 4 && field && fields.has(field)) {
      const joined = fields.get(field)! + value;
      if (joined.length > 8192) throw new ToolError("budget-exceeded");
      fields.set(field, joined);
    }
  }
  parser.on("text", accumulate);
  parser.on("cdata", accumulate);
  parser.on("closetag", () => {
    if (fields && stack.length === 3) {
      const row = signal(destination(fields.get("link")?.trim() ?? ""), fields.get("title") ?? "",
        fields.get("description") ?? "", fields.get("pubDate")?.trim());
      if (row) results.push(row);
      fields = undefined;
    }
    stack.pop();
  });
  parser.write(xml).close();
  if (!channel || items && !results.length) changed();
  return results;
}

async function readFeed(path: typeof paths[number], query: string, { context, transport }: SourceDiscoveryExecution) {
  const url = new URL(path, policy.attribution.homepageUrl);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "rss");
  const response = await transport.request({ url: url.href, source: policy,
    context: { ...context, budget: { ...context.budget, timeoutMs: Math.min(context.budget.timeoutMs, 7000) } },
    headers: { accept: "application/rss+xml, text/xml, application/xml" } });
  context.throwIfCancelled();
  if (response.status === 429) throw new ToolError("rate-limited");
  if ([401, 403].includes(response.status)) throw new ToolError("needs-auth");
  if (Buffer.byteLength(response.text) > 512 * 1024) throw new ToolError("budget-exceeded");
  if (!/^\s*<\?xml|^\s*<rss\b/i.test(response.text)
    && /captcha|verify you are (?:a )?human|unusual traffic|challenge-form|人机验证|安全验证/i.test(response.text))
    throw new ToolError("needs-human-verification");
  if (response.status !== 200 || response.url !== url.href
    || !/^(?:application\/(?:rss\+xml|xml)|text\/xml)(?:;|$)/i.test(response.headers["content-type"] ?? "")) changed();
  return parseFeed(response.text);
}

// Some engines answer unrelated queries with the same default feed. Reject zero lexical overlap.
function relevant(query: string, row: EmployerSignal): boolean {
  const words = normalizeSearchText(query).split(" ").filter(word => word.length > 1);
  const text = normalizeSearchText(row.title + " " + row.snippet);
  return !words.length || words.some(word => includesSearchText(text, word)
    || (/\p{Script=Han}/u.test(word) && Array.from(word).some((_, i) => i > 0 && text.includes(word.slice(i - 1, i + 1)))));
}

/** Public leads only. The caller cannot choose a provider, authorize a URL, or register a job. */
export async function searchEmployerSignals(raw: unknown, execution: SourceDiscoveryExecution & Providers): Promise<EmployerSignalSearchResult> {
  const input = EmployerSignalSearchInputSchema.safeParse(raw);
  if (!input.success) throw new ToolError("invalid-input");
  const { query } = input.data, provider = employerSignalProvider(execution);
  if (!provider) throw new ToolError("unsupported-capability");
  const { context, careerWebSearchProvider } = execution;
  context.throwIfCancelled();
  const observedAt = context.observedAt;
  if (careerWebSearchProvider) {
    const response = await careerWebSearchProvider.search({ query, companyName: "", limit: 8, source: execution.source, context, transport: execution.transport });
    context.throwIfCancelled();
    const parsed = CareerWebSearchResultSchema.safeParse(response);
    if (!parsed.success) changed();
    const unique = new Map<string, EmployerSignal>();
    for (const hit of parsed.data.results) {
      const row = signal(hit.url, hit.title ?? hit.snippet ?? "", hit.snippet ?? "");
      if (row && !unique.has(row.url)) unique.set(row.url, row);
    }
    if (parsed.data.results.length && !unique.size) changed();
    return { observedAt, provider, results: [...unique.values()].slice(0, 8), partial: parsed.data.partial };
  }

  // Both feeds use the same origin. Never send a second request after a refusal or challenge.
  const batches: EmployerSignal[][] = [];
  let failure: unknown;
  for (const path of paths) {
    context.throwIfCancelled();
    try {
      const items = await readFeed(path, query, execution);
      batches.push(items.filter(row => relevant(query, row)));
    } catch (error) {
      context.throwIfCancelled();
      if (error instanceof ToolError && error.code !== "source-changed") throw error;
      if (error instanceof SourceTransportError && (["rate-limited", "cancelled", "unsafe-endpoint", "response-too-large"].includes(error.code)
        || [401, 403].includes(error.status ?? 0))) throw error;
      failure = error;
    }
  }
  context.throwIfCancelled();
  const found = new Map<string, EmployerSignal>();
  for (let index = 0; index < Math.max(...batches.map(rows => rows.length)); index++) {
    for (const rows of batches) {
      const row = rows[index];
      if (row && !found.has(row.url)) found.set(row.url, row);
      if (found.size === 8) return { observedAt, provider, results: [...found.values()], partial: true };
    }
  }
  if (failure && !found.size) throw failure;
  return { observedAt, provider, results: [...found.values()], ...(failure ? { partial: true } : {}) };
}
