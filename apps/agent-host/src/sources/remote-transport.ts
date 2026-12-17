import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type TcpNetConnectOpts } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isPublicAddress } from "@better-me/source-adapters";
import { normalizeOriginPort, RemoteSourceError } from "./errors.js";
import { isForbiddenIntranetHostOrIp, type TrustedIntranetRegistry } from "./intranet-registry.js";

export type RemoteDnsAddress = { address: string; family: 4 | 6 };
export type RemoteDnsResolver = (hostname: string) => Promise<readonly RemoteDnsAddress[]>;

export type RemoteHttpRequest = {
  url: string;
  method?: "GET" | "POST" | "HEAD";
  headers?: Record<string, string>;
  body?: string;
  trustedInstanceId?: string;
  maxResponseBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  followRedirects?: boolean;
  signal?: AbortSignal;
};

export type RemoteHttpResponse = {
  url: string;
  status: number;
  headers: Record<string, string>;
  bytes: Buffer;
  text(): string;
  json<T = unknown>(): T;
};

export type RawRemoteSender = (req: {
  url: URL;
  method: "GET" | "POST" | "HEAD";
  address: RemoteDnsAddress;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxResponseBytes: number;
  signal: AbortSignal;
}) => Promise<{ status: number; headers: Record<string, string>; bytes: Buffer }>;

const SENSITIVE_AUTH_HEADERS = new Set([
  "authorization",
  "private-token",
  "x-auth-token",
  "cookie",
  "proxy-authorization",
]);

function isReservedPublicHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(lower)) return true;
  if (!lower.includes(".") || lower.endsWith(".")) return true;
  if (/(?:^|\.)(?:localhost|local|internal|lan|invalid|test|corp|home\.arpa)$/i.test(lower)) return true;
  return false;
}

function normalizeHeaders(raw: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

function stripAuthHeaders(headers: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!SENSITIVE_AUTH_HEADERS.has(k.toLowerCase())) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

function defaultPinnedSender(): RawRemoteSender {
  return ({ url, method, address, headers, body, timeoutMs, maxResponseBytes, signal }) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new RemoteSourceError("request_aborted", "请求已取消。", 499));
        return;
      }
      const isHttps = url.protocol === "https:";
      const reqFn = isHttps ? httpsRequest : httpRequest;
      let settled = false;
      const done = (err?: unknown, value?: { status: number; headers: Record<string, string>; bytes: Buffer }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (err) reject(err);
        else resolve(value!);
      };

      // Socket options are forwarded by HTTP(S) Agent to net.connect.
      const socketPolicy: Pick<TcpNetConnectOpts, "family" | "autoSelectFamily"> = { family: address.family, autoSelectFamily: false };
      const req = reqFn({
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          "user-agent": "BetterMe-AgentHost/1.0",
          "accept-encoding": "gzip, deflate, br",
          ...headers,
        },
        ...(isHttps ? { servername: url.hostname } : {}),
        // The DNS policy already selected a single validated address. Do not
        // let Node's family auto-selection request an alternate address list.
        ...socketPolicy,
        lookup: (_host, _options, callback) => callback(null, address.address, address.family),
      }, res => {
        const resHeaders = normalizeHeaders(res.headers);
        const encoding = resHeaders["content-encoding"]?.toLowerCase();
        let stream: NodeJS.ReadableStream = res;
        if (encoding === "gzip") stream = res.pipe(createGunzip());
        else if (encoding === "deflate") stream = res.pipe(createInflate());
        else if (encoding === "br") stream = res.pipe(createBrotliDecompress());

        const chunks: Buffer[] = [];
        let total = 0;
        stream.on("data", (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > maxResponseBytes) {
            if (stream !== res && "destroy" in stream && typeof (stream as { destroy?: () => void }).destroy === "function") {
              (stream as { destroy: () => void }).destroy();
            }
            res.destroy();
            done(new RemoteSourceError("response_too_large", "远端响应超出安全体积上限。", 413));
            return;
          }
          chunks.push(buf);
        });
        stream.on("end", () => {
          done(undefined, {
            status: res.statusCode ?? 0,
            headers: resHeaders,
            bytes: Buffer.concat(chunks),
          });
        });
        stream.on("error", err => {
          done(new RemoteSourceError("remote_transport_error", `远端读取失败：${err.message}`, 502));
        });
      });

      const onAbort = () => {
        req.destroy();
        done(new RemoteSourceError("request_aborted", "请求已取消。", 499));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        req.destroy();
        done(new RemoteSourceError("remote_timeout", "连接远端超时。", 504));
      }, timeoutMs);
      req.on("error", err => {
        done(new RemoteSourceError("remote_transport_error", `无法连接远端服务：${err.message}`, 502));
      });
      if (body !== undefined) req.write(body);
      req.end();
    });
}

/**
 * OWASP SSRF-compliant DNS-pinned HTTP/HTTPS transport for remote IP sources.
 * - Blocks private, loopback, link-local, metadata, and reserved hosts by default.
 * - Intranet reachability is granted ONLY when `trustedInstanceId` is explicitly
 *   passed AND the exact (protocol, hostname, port) matches TrustedIntranetRegistry.
 * - Zero privilege inheritance across redirects; cross-origin redirects strip auth headers.
 */
export class ControlledRemoteTransport {
  private readonly resolveDns: RemoteDnsResolver;
  private readonly send: RawRemoteSender;
  private readonly defaultMaxBytes: number;
  private readonly defaultTimeoutMs: number;
  private readonly allowFakeIp: boolean;

  constructor(private readonly opts: {
    intranetRegistry?: TrustedIntranetRegistry;
    resolveDns?: RemoteDnsResolver;
    send?: RawRemoteSender;
    maxResponseBytes?: number;
    timeoutMs?: number;
    allowFakeIp?: boolean;
    /** Test-only opt-in for local Smart-HTTP loopback fixtures; NEVER enabled in production. */
    allowLoopbackIntranetForTests?: boolean;
  } = {}) {
    this.resolveDns = opts.resolveDns ?? (async hostname => {
      const records = await lookup(hostname, { all: true, verbatim: true });
      return records.map(r => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
    });
    this.send = opts.send ?? defaultPinnedSender();
    this.defaultMaxBytes = opts.maxResponseBytes ?? 4 * 1024 * 1024;
    this.defaultTimeoutMs = opts.timeoutMs ?? 15_000;
    this.allowFakeIp = opts.allowFakeIp ?? false;
  }

  /**
   * Validates URL and resolves DNS, verifying either:
   * - Exact registered intranet instance (when `trustedInstanceId` is provided), OR
   * - Strict public HTTPS endpoint resolving exclusively to global-unicast public IPs.
   */
  async validateAndResolve(rawUrl: string, trustedInstanceId?: string): Promise<{
    url: URL;
    origin: string;
    isIntranet: boolean;
    address: RemoteDnsAddress;
  }> {
    const normalized = normalizeOriginPort(rawUrl);
    const url = new URL(rawUrl.trim());
    if (url.hash) url.hash = "";

    const matchedIntranet = trustedInstanceId
      ? await this.opts.intranetRegistry?.matchUrl(rawUrl, trustedInstanceId)
      : undefined;

    if (matchedIntranet) {
      const intranetCheckOpts = { allowLoopback: this.opts.allowLoopbackIntranetForTests === true };
      if (isForbiddenIntranetHostOrIp(normalized.hostname, intranetCheckOpts)) {
        throw new RemoteSourceError("ssrf_blocked_host", `目标主机 ${normalized.hostname} 属于回环或云元数据地址，禁止访问。`, 403);
      }
      let addresses: readonly RemoteDnsAddress[];
      const literalIp = isIP(normalized.hostname.replace(/^\[|\]$/g, ""));
      if (literalIp === 4 || literalIp === 6) {
        addresses = [{ address: normalized.hostname.replace(/^\[|\]$/g, ""), family: literalIp }];
      } else {
        try {
          addresses = await this.resolveDns(normalized.hostname);
        } catch {
          throw new RemoteSourceError("dns_resolution_failed", `无法解析受信内网主机 ${normalized.hostname}。`, 502);
        }
      }
      if (!addresses.length) {
        throw new RemoteSourceError("dns_resolution_failed", `无法解析受信内网主机 ${normalized.hostname}。`, 502);
      }
      for (const addr of addresses) {
        if (isForbiddenIntranetHostOrIp(addr.address, intranetCheckOpts)) {
          throw new RemoteSourceError("ssrf_blocked_private_ip", `受信内网主机 ${normalized.hostname} 解析到禁止的回环、链路本地或元数据地址，已被安全边界拦截。`, 403);
        }
      }
      return { url, origin: normalized.origin, isIntranet: true, address: addresses[0]! };
    }

    // Public path: ZERO intranet privilege inheritance.
    if (url.protocol !== "https:") {
      throw new RemoteSourceError("https_required", "公开外部来源仅支持 HTTPS 连接；如需访问内网 HTTP 实例，请先在设置中显式登记内网实例。", 403);
    }
    if (isReservedPublicHostname(normalized.hostname)) {
      throw new RemoteSourceError("ssrf_blocked_host", `目标主机 ${normalized.hostname} 属于内网或保留地址，未登记受信实例前禁止访问。`, 403);
    }
    let addresses: readonly RemoteDnsAddress[];
    try {
      addresses = await this.resolveDns(normalized.hostname);
    } catch {
      throw new RemoteSourceError("dns_resolution_failed", `无法解析主机 ${normalized.hostname}。`, 502);
    }
    if (!addresses.length) {
      throw new RemoteSourceError("dns_resolution_failed", `无法解析主机 ${normalized.hostname}。`, 502);
    }
    for (const addr of addresses) {
      if (!isPublicAddress(addr.address, { allowFakeIp: this.allowFakeIp })) {
        throw new RemoteSourceError("ssrf_blocked_private_ip", `主机 ${normalized.hostname} 解析到私有或保留 IP 地址，已被安全边界拦截。`, 403);
      }
    }
    return { url, origin: normalized.origin, isIntranet: false, address: addresses[0]! };
  }

  /** Validate URL without issuing an HTTP request (used before invoking git subprocess). */
  async assertUrlAllowed(rawUrl: string, trustedInstanceId?: string): Promise<{ origin: string; isIntranet: boolean }> {
    const res = await this.validateAndResolve(rawUrl, trustedInstanceId);
    return { origin: res.origin, isIntranet: res.isIntranet };
  }

  async request(input: RemoteHttpRequest): Promise<RemoteHttpResponse> {
    if (input.method === "POST") return this.requestOnce(input);
    const deadline = performance.now() + (input.timeoutMs ?? this.defaultTimeoutMs);
    for (let attempt = 0; ; attempt++) {
      let waitMs = Math.floor(150 * 2 ** attempt * (0.75 + Math.random() * 0.25));
      let transientResponse: RemoteHttpResponse | undefined;
      let transientError: RemoteSourceError | undefined;
      try {
        const response = await this.requestOnce({ ...input, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())) });
        if (![429, 502, 503, 504].includes(response.status)) return response;
        transientResponse = response;
        const retryAfter = response.headers["retry-after"]?.trim();
        if (retryAfter) {
          const parsed = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
          if (Number.isFinite(parsed)) waitMs = Math.max(waitMs, parsed);
        }
      } catch (error) {
        if (!(error instanceof RemoteSourceError) || !["remote_timeout", "remote_transport_error"].includes(error.code)) throw error;
        transientError = error;
      }
      input.signal?.throwIfAborted();
      if (attempt >= 2 || performance.now() + waitMs >= deadline) {
        if (transientError) throw transientError;
        return transientResponse!;
      }
      await delay(waitMs, undefined, { signal: input.signal });
    }
  }

  private async requestOnce(input: RemoteHttpRequest): Promise<RemoteHttpResponse> {
    const method = input.method ?? "GET";
    const maxResponseBytes = input.maxResponseBytes ?? this.defaultMaxBytes;
    const timeoutMs = input.timeoutMs ?? this.defaultTimeoutMs;
    const maxRedirects = input.maxRedirects ?? 3;
    const signal = input.signal ?? new AbortController().signal;

    let currentUrl = input.url;
    let currentMethod: "GET" | "POST" | "HEAD" = method;
    let currentBody: string | undefined = method === "POST" ? input.body : undefined;
    let currentHeaders = { ...(input.headers ?? {}) };
    let currentTrustedId = input.trustedInstanceId;
    let initialOrigin: string | undefined;

    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount++) {
      signal.throwIfAborted();
      const target = await this.validateAndResolve(currentUrl, currentTrustedId);
      initialOrigin ??= target.origin;

      // Cross-origin defense: never send credentials or inherit intranet trust on a different origin.
      if (target.origin !== initialOrigin) {
        currentHeaders = stripAuthHeaders(currentHeaders);
        currentTrustedId = undefined;
      }

      const raw = await this.send({
        url: target.url,
        method: currentMethod,
        address: target.address,
        headers: currentHeaders,
        body: currentMethod === "POST" ? currentBody : undefined,
        timeoutMs,
        maxResponseBytes,
        signal,
      });

      if (input.followRedirects !== false && [301, 302, 303, 307, 308].includes(raw.status) && raw.headers["location"]) {
        if (redirectCount >= maxRedirects) {
          throw new RemoteSourceError("too_many_redirects", "远端重定向次数过多。", 502);
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(raw.headers["location"]!, target.url);
        } catch {
          throw new RemoteSourceError("invalid_redirect", "远端返回了无效的重定向地址。", 502);
        }
        const nextNorm = normalizeOriginPort(nextUrl.href);
        const crossOrigin = nextNorm.origin !== target.origin;
        if (crossOrigin) {
          // Strip ALL auth headers and revoke intranet inheritance on cross-origin redirect!
          currentHeaders = stripAuthHeaders(currentHeaders);
          currentTrustedId = undefined;
        }
        // RFC 9110: downgrade POST to GET and drop body/content headers on 301/302/303;
        // never forward a POST body across origins on 307/308.
        if (currentMethod === "POST" && [301, 302, 303].includes(raw.status)) {
          currentMethod = "GET";
          currentBody = undefined;
          const downgradedHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(currentHeaders)) {
            if (!["content-type", "content-length", "content-encoding"].includes(k.toLowerCase())) {
              downgradedHeaders[k] = v;
            }
          }
          currentHeaders = downgradedHeaders;
        } else if (currentMethod === "POST" && crossOrigin) {
          throw new RemoteSourceError("cross_origin_post_redirect_blocked", "禁止在跨源重定向时重发 POST 请求体。", 403);
        }
        currentUrl = nextUrl.href;
        continue;
      }

      return {
        url: target.url.href,
        status: raw.status,
        headers: raw.headers,
        bytes: raw.bytes,
        text: () => raw.bytes.toString("utf8"),
        json: <T = unknown>() => JSON.parse(raw.bytes.toString("utf8")) as T,
      };
    }
    throw new RemoteSourceError("too_many_redirects", "远端重定向次数过多。", 502);
  }
}
