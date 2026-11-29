import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import tls from "node:tls";
import { promisify } from "node:util";
import type { ModelPriceRate } from "@better-me/core";
import {
  parseAnthropicPricing, parseDeepSeekPricing, parseGeminiPricing, parseModelsDevRegistry, parseOpenAiPricing, parseOpenRouterPricing,
} from "./parsers.js";
import { PRICING_SOURCE_URLS, type PricingProvider } from "./sources.js";

export { parseAnthropicPricing, parseDeepSeekPricing, parseGeminiPricing, parseModelsDevRegistry, parseOpenAiPricing, parseOpenRouterPricing };

const allowedHosts = new Set([
  "developers.openai.com", "openai.com", "api-docs.deepseek.com", "ai.google.dev", "aistudio.google.com",
  "platform.claude.com", "docs.anthropic.com", "models.dev", "openrouter.ai",
]);
const maxBytes = 2 * 1024 * 1024;
const maxRegistryBytes = 12 * 1024 * 1024;
const accept = "text/markdown, text/plain, text/html, application/json";
const exec = promisify(execFile);

type ErrorCode = "timeout" | "network_error" | "http_error" | "parse_failed" | "proxy_error" | "response_too_large" | "unsafe_url";
export class PricingFetchError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
  }
}

let macProxy: { expires: number; result: Promise<string | undefined> } | undefined;
function detectMacProxy() {
  if (process.platform !== "darwin") return;
  if (!macProxy || macProxy.expires <= Date.now()) {
    const result = exec("/usr/sbin/scutil", ["--proxy"], { timeout: 1_000, maxBuffer: 32_768 })
      .then(({ stdout }) => {
        for (const prefix of ["HTTPS", "HTTP"]) {
          const setting = (key: string) => new RegExp(`^\\s*${prefix}${key}\\s*:\\s*(\\S+)`, "m").exec(stdout)?.[1];
          const host = setting("Proxy");
          const port = setting("Port");
          if (setting("Enable") === "1" && host && port) return `http://${host}:${port}`;
        }
      }).catch(() => undefined);
    macProxy = { expires: Date.now() + 60_000, result };
  }
  return macProxy.result;
}

async function resolveProxy(settingsPath?: string): Promise<URL | undefined> {
  const files = [settingsPath,
    path.join(os.homedir(), "Library", "Application Support", "BetterMe", "network-settings.json"),
    path.resolve("data/network-settings.json"),
  ];
  let manual: string | undefined;
  for (const file of files) {
    if (!file) continue;
    try {
      const settings = JSON.parse(await readFile(file, "utf8"));
      if (settings?.mode === "direct") return;
      if (settings?.mode === "manual") {
        if (typeof settings.proxyUrl !== "string" || !settings.proxyUrl.trim()) {
          throw new PricingFetchError("proxy_error", "The manual pricing proxy is missing.");
        }
        manual = settings.proxyUrl;
        break;
      }
      if (settings?.mode === "auto") break;
    } catch (error) {
      if (error instanceof PricingFetchError) throw error;
    }
  }
  const env = process.env;
  const value = manual || env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy
    || env.ALL_PROXY || env.all_proxy || await detectMacProxy();
  if (!value) return;
  try {
    const proxy = new URL(value);
    if (!["http:", "https:"].includes(proxy.protocol) || proxy.pathname !== "/" || proxy.search || proxy.hash) throw new Error();
    return proxy;
  } catch {
    throw new PricingFetchError("proxy_error", "The pricing proxy must be an HTTP or HTTPS proxy URL.");
  }
}

function targetUrl(value: string, base?: URL) {
  const url = new URL(value, base);
  if (url.protocol !== "https:" || url.port || url.username || url.password || !allowedHosts.has(url.hostname)) {
    throw new PricingFetchError("unsafe_url", "The pricing source redirected outside the HTTPS allowlist.");
  }
  url.hash = "";
  return url;
}

function connectProxy(proxy: URL, url: URL, signal: AbortSignal): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const destination = `${url.hostname}:443`;
    const headers: http.OutgoingHttpHeaders = { Host: destination };
    if (proxy.username || proxy.password) {
      const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
      headers["Proxy-Authorization"] = `Basic ${Buffer.from(credentials).toString("base64")}`;
    }
    const endpoint = new URL(proxy);
    endpoint.username = "";
    endpoint.password = "";
    const request = (proxy.protocol === "https:" ? https : http).request(endpoint, {
      method: "CONNECT", path: destination, headers, signal, agent: false,
    });
    const fail = () => reject(new PricingFetchError("proxy_error", "Could not connect to the pricing source through the configured proxy."));
    request.once("error", fail);
    request.once("connect", (response, socket, head) => {
      if (response.statusCode !== 200 || head.length) {
        socket.destroy();
        fail();
        return;
      }
      const secure = tls.connect({ socket, servername: url.hostname, rejectUnauthorized: true });
      const abort = () => secure.destroy();
      signal.addEventListener("abort", abort, { once: true });
      secure.once("close", () => signal.removeEventListener("abort", abort));
      secure.once("error", fail);
      secure.once("secureConnect", () => resolve(secure));
      if (signal.aborted) abort();
    });
    request.end();
  });
}

async function fetchHttps(url: URL, headers: Headers, signal: AbortSignal, limit: number, proxy?: URL): Promise<Response> {
  headers.set("Accept-Encoding", "gzip, deflate, br");
  headers.set("User-Agent", "BetterMe-AgentHost/1.0");
  const socket = proxy && await connectProxy(proxy, url, signal);
  const agent = new https.Agent({ keepAlive: false });
  if (socket) agent.createConnection = () => socket;
  try {
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = https.get(url, { headers: Object.fromEntries(headers), signal, agent, rejectUnauthorized: true }, resolve);
      request.once("error", reject);
    });
    const responseHeaders = new Headers();
    for (const [key, value] of Object.entries(response.headers)) {
      if (value !== undefined) responseHeaders.set(key, Array.isArray(value) ? value.join(", ") : value);
    }
    const status = response.statusCode ?? 502;
    if (status !== 200) {
      response.destroy();
      return new Response(null, { status, headers: responseHeaders });
    }
    const encoding = responseHeaders.get("content-encoding")?.trim().toLowerCase();
    const decompress = encoding === "gzip" ? createGunzip()
      : encoding === "deflate" ? createInflate()
      : encoding === "br" ? createBrotliDecompress() : undefined;
    if (!decompress && encoding && encoding !== "identity") {
      response.destroy();
      throw new PricingFetchError("network_error", "Unsupported pricing response encoding.");
    }
    if (!decompress && Number(responseHeaders.get("content-length")) > limit) {
      response.destroy();
      throw tooLarge(limit);
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    const collect = async (stream: AsyncIterable<Buffer>) => {
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > limit) throw tooLarge(limit);
        chunks.push(chunk);
      }
    };
    if (decompress) {
      await pipeline(response, decompress, collect, { signal });
      responseHeaders.delete("content-encoding");
      responseHeaders.delete("content-length");
    } else {
      await pipeline(response, collect, { signal });
    }
    return new Response(new Uint8Array(Buffer.concat(chunks, bytes)), { status, headers: responseHeaders });
  } finally {
    agent.destroy();
    socket?.destroy();
  }
}

const tooLarge = (limit: number) => new PricingFetchError("response_too_large", `Pricing response exceeds the ${limit / 1024 / 1024} MB limit.`);

async function readBody(response: Response, limit: number) {
  if (Number(response.headers.get("content-length")) > limit) {
    void response.body?.cancel().catch(() => undefined);
    throw tooLarge(limit);
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let body = "", bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) throw tooLarge(limit);
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

type Validators = { sourceUrl: string; etag?: string; lastModified?: string; lastSuccessAt?: string };
type FetchOptions = { fetchFn?: typeof fetch; previous?: Validators; signal?: AbortSignal; networkSettingsPath?: string };
type PricingFetchResult = Validators & ({ kind: "not-modified" } | { kind: "prices"; rates: ModelPriceRate[] });

const parsers: Record<PricingProvider, (body: string) => ModelPriceRate[]> = {
  openai: parseOpenAiPricing,
  deepseek: parseDeepSeekPricing,
  gemini: parseGeminiPricing,
  anthropic: parseAnthropicPricing,
  openrouter: body => parseOpenRouterPricing(JSON.parse(body)),
  registry: body => parseModelsDevRegistry(JSON.parse(body)),
};

async function fetchSource(provider: PricingProvider, source: string, options: FetchOptions,
  signal: AbortSignal, proxy?: URL): Promise<PricingFetchResult> {
  const limit = provider === "registry" ? maxRegistryBytes : provider === "openrouter" ? 6 * 1024 * 1024 : maxBytes;
  let url = targetUrl(source);
  for (let redirects = 0; redirects <= 4; redirects++) {
    signal.throwIfAborted();
    const headers = new Headers({ Accept: accept });
    const previous = options.previous;
    if (previous?.sourceUrl === url.href && previous.lastSuccessAt) {
      if (previous.etag) headers.set("If-None-Match", previous.etag);
      if (previous.lastModified) headers.set("If-Modified-Since", previous.lastModified);
    }
    const response = options.fetchFn
      ? await options.fetchFn(url.href, { method: "GET", headers, signal, redirect: "manual", credentials: "omit" })
      : await fetchHttps(url, headers, signal, limit, proxy);
    const result = {
      sourceUrl: url.href,
      etag: response.headers.get("etag") ?? undefined,
      lastModified: response.headers.get("last-modified") ?? undefined,
    };
    if (response.status === 304 && (headers.has("If-None-Match") || headers.has("If-Modified-Since"))) {
      return { kind: "not-modified", ...result };
    }
    if (response.status !== 200) void response.body?.cancel().catch(() => undefined);
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.has("location")) {
      url = targetUrl(response.headers.get("location")!, url);
      continue;
    }
    if (response.status !== 200) throw new PricingFetchError("http_error", `Pricing source returned HTTP ${response.status}.`);
    const body = await readBody(response, limit);
    try {
      return { kind: "prices", ...result, rates: parsers[provider](body) };
    } catch {
      throw new PricingFetchError("parse_failed", "Pricing source did not contain enough valid standard-tier rates.");
    }
  }
  throw new PricingFetchError("http_error", "Pricing source exceeded the redirect limit.");
}

export async function fetchProviderPricing(provider: PricingProvider, options: FetchOptions = {}): Promise<PricingFetchResult> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 15_000);
  const signal = options.signal ? AbortSignal.any([timeout.signal, options.signal]) : timeout.signal;
  let abort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new PricingFetchError(timeout.signal.aborted ? "timeout" : "network_error",
      timeout.signal.aborted ? "Pricing request exceeded 15 seconds." : "Pricing request was canceled."));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  const run = async () => {
    const proxy = options.fetchFn ? undefined : await resolveProxy(options.networkSettingsPath);
    let failure: unknown;
    for (const source of PRICING_SOURCE_URLS[provider]) {
      try {
        return await fetchSource(provider, source, options, signal, proxy);
      } catch (error) {
        // Fallback representations help with missing or changed pages, not TLS or network failures.
        if (!(error instanceof PricingFetchError) || !["parse_failed", "http_error"].includes(error.code)) throw error;
        failure ??= error;
      }
    }
    throw failure;
  };
  try {
    return await Promise.race([run(), aborted]);
  } catch (error) {
    if (error instanceof PricingFetchError) throw error;
    if (timeout.signal.aborted) throw new PricingFetchError("timeout", "Pricing request exceeded 15 seconds.");
    throw new PricingFetchError("network_error", "Could not reach the pricing source.");
  } finally {
    clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
  }
}
