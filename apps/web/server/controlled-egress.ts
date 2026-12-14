import type { LookupAddress, LookupOptions } from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";
import { Agent as UndiciAgent, fetch as undiciFetch } from "undici";
import { isPublicAddress } from "@better-me/source-adapters";

export type EgressDnsAddress = { address: string; family: 4 | 6 };
export type EgressDnsResolver = (hostname: string) => Promise<readonly EgressDnsAddress[]>;

export type ControlledEgressErrorCode =
  | "unsafe_url"
  | "disallowed_domain"
  | "ssrf_blocked_host"
  | "ssrf_blocked_private_ip"
  | "dns_resolution_failed"
  | "too_many_redirects"
  | "invalid_redirect"
  | "response_too_large"
  | "request_aborted";

export class ControlledEgressError extends Error {
  constructor(
    readonly code: ControlledEgressErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ControlledEgressError";
  }
}

export type GuardedFetchOptions = {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Restricts the initial URL and EVERY redirect hop to these registrable domains (exact or subdomain). */
  allowedDomains?: readonly string[];
  /** Allow http:// in addition to https:// (default: false — HTTPS only). */
  allowHttp?: boolean;
  /** Maximum redirect hops to follow manually with per-hop SSRF re-validation (default: 3). */
  maxRedirects?: number;
  /** Hard streaming byte limit enforced BEFORE decoding body to string (default: 2 MiB). */
  maxBytes?: number;
  /** Custom underlying fetch implementation (e.g., proxy-aware getNetworkFetch() or test double). */
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Custom DNS resolver for tests; defaults to node:dns/promises lookup(). */
  resolveDns?: EgressDnsResolver;
  /** Allow TUN Fake-IP (198.18.0.0/15) only when explicitly opted in. */
  allowFakeIp?: boolean;
};

export type GuardedTextResponse = {
  ok: boolean;
  status: number;
  /** Final post-redirect URL (never stale initial request URL). */
  url: string;
  headers: Headers;
  text: string;
};

const RESERVED_HOST_RE = /(?:^|\.)(?:localhost|local|internal|lan|invalid|test|corp|home\.arpa)$/i;
const METADATA_HOSTS = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);
const SENSITIVE_REDIRECT_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
  "x-api-key",
  "x-auth-token",
]);

export function matchesAllowedDomain(hostname: string, allowedDomains: readonly string[]): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  return allowedDomains.some((raw) => {
    const domain = raw.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
    return Boolean(domain) && (host === domain || host.endsWith(`.${domain}`));
  });
}

export function validateControlledEgressUrl(
  rawUrl: string,
  options: { allowHttp?: boolean; allowedDomains?: readonly string[] } = {},
): URL {
  if (typeof rawUrl !== "string" || !rawUrl.trim() || rawUrl.length > 4096) {
    throw new ControlledEgressError("unsafe_url", "目标 URL 无效或过长。");
  }
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new ControlledEgressError("unsafe_url", "目标 URL 解析失败。");
  }
  const allowedProtocols = options.allowHttp ? ["https:", "http:"] : ["https:"];
  if (!allowedProtocols.includes(url.protocol)) {
    throw new ControlledEgressError("unsafe_url", `不允许的协议：${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new ControlledEgressError("unsafe_url", "禁止在目标 URL 中包含认证信息。");
  }
  const defaultPort = url.protocol === "https:" ? "443" : "80";
  if (url.port && url.port !== defaultPort) {
    throw new ControlledEgressError("unsafe_url", "禁止访问非标准端口。");
  }
  const bareHost = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bareHost || isIP(bareHost) !== 0 || !bareHost.includes(".")) {
    throw new ControlledEgressError("ssrf_blocked_host", `目标主机 ${bareHost || rawUrl} 属于字面 IP 或非公网域名，已被拦截。`);
  }
  if (RESERVED_HOST_RE.test(bareHost) || METADATA_HOSTS.has(bareHost)) {
    throw new ControlledEgressError("ssrf_blocked_host", `目标主机 ${bareHost} 属于内网或保留地址，已被拦截。`);
  }
  if (options.allowedDomains && options.allowedDomains.length > 0 && !matchesAllowedDomain(bareHost, options.allowedDomains)) {
    throw new ControlledEgressError("disallowed_domain", `目标域名 ${bareHost} 不在允许的平台域名范围内。`);
  }
  return url;
}

const defaultResolveDns: EgressDnsResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }));
};

export async function assertPublicDns(
  hostname: string,
  resolveDns: EgressDnsResolver = defaultResolveDns,
  options: { allowFakeIp?: boolean } = {},
): Promise<readonly EgressDnsAddress[]> {
  const bare = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  let addresses: readonly EgressDnsAddress[];
  try {
    addresses = await resolveDns(bare);
  } catch {
    throw new ControlledEgressError("dns_resolution_failed", `无法解析主机 ${bare}。`);
  }
  if (!addresses.length) {
    throw new ControlledEgressError("dns_resolution_failed", `主机 ${bare} 无可用 DNS 解析记录。`);
  }
  for (const addr of addresses) {
    if (!isPublicAddress(addr.address, { allowFakeIp: options.allowFakeIp })) {
      throw new ControlledEgressError("ssrf_blocked_private_ip", `主机 ${bare} 解析到内网、回环或云元数据 IP，已被拦截。`);
    }
  }
  return addresses;
}

/**
 * Streams a Response body with a strict byte ceiling BEFORE decoding into a string,
 * preventing memory exhaustion from oversized or malicious responses.
 */
export async function readResponseTextBounded(
  response: Response,
  maxBytes = 2 * 1024 * 1024,
  signal?: AbortSignal,
): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared && /^\d+$/.test(declared.trim()) && Number(declared.trim()) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ControlledEgressError("response_too_large", "响应体声明大小超过安全上限。");
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new ControlledEgressError("response_too_large", "响应体大小超过安全上限。");
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal?.aborted) {
        throw new ControlledEgressError("request_aborted", "请求已取消。");
      }
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        throw new ControlledEgressError("response_too_large", "响应体流式体积超过安全上限。");
      }
      chunks.push(part.value);
    }
    const merged = Buffer.concat(chunks, total);
    return merged.toString("utf8");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function stripCrossOriginHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) {
      out[key] = value;
    }
  }
  return out;
}

function createPinnedDirectAgent(addresses: readonly EgressDnsAddress[]): UndiciAgent {
  const pinnedLookup: LookupFunction = (
    hostname: string,
    lookupOptions: LookupOptions,
    callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    const familyFilter = lookupOptions.family === 4 || lookupOptions.family === "IPv4"
      ? 4
      : lookupOptions.family === 6 || lookupOptions.family === "IPv6"
        ? 6
        : undefined;
    const filtered = familyFilter ? addresses.filter((entry) => entry.family === familyFilter) : addresses;
    if (!filtered.length) {
      const err = Object.assign(new Error(`No pinned DNS record for ${hostname}`), { code: "ENOTFOUND" });
      callback(err, lookupOptions.all ? [] : "");
      return;
    }
    if (lookupOptions.all) {
      callback(null, filtered.map((entry) => ({ address: entry.address, family: entry.family })));
    } else {
      const first = filtered[0]!;
      callback(null, first.address, first.family);
    }
  };
  return new UndiciAgent({
    connections: 4,
    connect: {
      timeout: 10_000,
      lookup: pinnedLookup,
    },
  });
}

/**
 * Shared SSRF-safe guarded GET transport for `apps/web/server/*`:
 * - Validates protocol, port, hostname, and optional domain allowlist.
 * - Resolves DNS and blocks loopback, RFC1918, link-local, metadata, and reserved IP ranges.
 * - Enforces `redirect: "manual"` with full URL + domain + DNS re-validation on every hop.
 * - Pins direct-mode Undici fetches to the validated DNS records to prevent DNS rebinding TOCTOU.
 * - Enforces a streaming byte limit BEFORE converting response body to string.
 * - Returns the final post-redirect URL so downstream authwall/login detection is never bypassed.
 */
export async function guardedFetchText(
  initialUrl: string,
  options: GuardedFetchOptions = {},
): Promise<GuardedTextResponse> {
  const maxRedirects = options.maxRedirects ?? 3;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const resolveDns = options.resolveDns ?? defaultResolveDns;

  let currentUrl = validateControlledEgressUrl(initialUrl, {
    allowHttp: options.allowHttp,
    allowedDomains: options.allowedDomains,
  });
  let currentHeaders = { ...(options.headers ?? {}) };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (options.signal?.aborted) {
      throw new ControlledEgressError("request_aborted", "请求已取消。");
    }
    const validatedAddresses = await assertPublicDns(currentUrl.hostname, resolveDns, { allowFakeIp: options.allowFakeIp });
    if (options.signal?.aborted) {
      throw new ControlledEgressError("request_aborted", "请求已取消。");
    }

    let pinnedAgent: UndiciAgent | undefined;
    try {
      let response: Response;
      if (options.fetcher) {
        response = await options.fetcher(currentUrl.href, {
          method: "GET",
          headers: currentHeaders,
          redirect: "manual",
          signal: options.signal,
        });
      } else {
        pinnedAgent = createPinnedDirectAgent(validatedAddresses);
        const undiciResponse = await undiciFetch(currentUrl.href, {
          method: "GET",
          headers: currentHeaders,
          redirect: "manual",
          ...(options.signal ? { signal: options.signal } : {}),
          dispatcher: pinnedAgent,
        });
        response = undiciResponse as unknown as Response;
      }

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel().catch(() => {});
        if (!location) {
          throw new ControlledEgressError("invalid_redirect", "重定向缺少 Location 头。");
        }
        if (hop >= maxRedirects) {
          throw new ControlledEgressError("too_many_redirects", "重定向次数超过安全上限。");
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          throw new ControlledEgressError("invalid_redirect", "重定向目标地址无效。");
        }
        const validatedNext = validateControlledEgressUrl(nextUrl.href, {
          allowHttp: options.allowHttp,
          allowedDomains: options.allowedDomains,
        });
        if (validatedNext.origin !== currentUrl.origin) {
          currentHeaders = stripCrossOriginHeaders(currentHeaders);
        }
        currentUrl = validatedNext;
        continue;
      }

      const finalUrl = response.url && /^https?:\/\//i.test(response.url) ? response.url : currentUrl.href;
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return {
          ok: false,
          status: response.status,
          url: finalUrl,
          headers: response.headers,
          text: "",
        };
      }

      const text = await readResponseTextBounded(response, maxBytes, options.signal);
      return {
        ok: true,
        status: response.status,
        url: finalUrl,
        headers: response.headers,
        text,
      };
    } finally {
      if (pinnedAgent) {
        await pinnedAgent.close().catch(() => {});
      }
    }
  }

  throw new ControlledEgressError("too_many_redirects", "重定向次数超过安全上限。");
}
