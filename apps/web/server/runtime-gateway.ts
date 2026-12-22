import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { Agent as HttpAgent, createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { dirname, extname, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { brotliCompress as zlibBrotliCompress, constants as zlibConstants, createBrotliCompress, createGzip, gzip as zlibGzip } from "node:zlib";
import { handleLocalLocationRoute } from "./network-geolocate";
import { isLocalBridgeTransfer } from "./local-bridge";
import { createNetworkMiddleware, createNetworkRuntime, setDefaultNetworkRuntime } from "./network-proxy";
import { createMapTileCacheMiddleware } from "./map-tile-cache";
import { createOpportunitySourceMiddleware } from "./opportunity-sources";

const brotliCompressAsync = promisify(zlibBrotliCompress);
const gzipAsync = promisify(zlibGzip);

export type GatewayMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => Promise<void> | void;

export type GatewayOptions = {
  mode?: "docker" | "desktop";
  /** Explicit OIDC flag (forces session-authenticated token injection even on loopback origins). */
  oidcEnabled?: boolean;
  root: string; origins: string[]; agentEndpoint: string; jobEndpoint: string;
  agentToken: string; jobToken: string;
  networkSettingsFile?: string;
  mapCacheDir?: string;
  /** Installed and verified by the deployment before opening public sessions. */
  hostedSourceIds?: readonly string[];
  jdMiddleware?: GatewayMiddleware;
  onClose?: () => Promise<void> | void;
  health: () => Promise<boolean>;
  /** Container-side URL of a host Ollama. Never inferred from arbitrary URLs. */
  ollamaEndpoint?: string;
};
export function sendRuntimeJson(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(value));
}
function sendRuntimeRecovering(res: ServerResponse) {
  return sendRuntimeJson(res, 503, { error: "service_recovering", message: "配套服务暂不可用，请稍后重新连接。如提交结果未知，请先核对状态，不要重复提交。" });
}
export function isLoopbackRemoteAddress(address: string | undefined): boolean {
  if (!address) return false;
  return address === "127.0.0.1"
    || address === "::1"
    || address === "::ffff:127.0.0.1"
    || /^127\.\d+\.\d+\.\d+$/.test(address)
    || /^::ffff:127\.\d+\.\d+\.\d+$/.test(address);
}
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host.endsWith(".localhost");
  } catch {
    return false;
  }
}
const parsedOriginHosts = new Map<string, string>();
function hostForOrigin(origin: string): string {
  let host = parsedOriginHosts.get(origin);
  if (host === undefined) {
    host = new URL(origin).host;
    if (parsedOriginHosts.size >= 256) parsedOriginHosts.clear();
    parsedOriginHosts.set(origin, host);
  }
  return host;
}
function matchConfiguredOrigin(hostHeader: string | undefined, origins: readonly string[]): string | undefined {
  if (!hostHeader) return undefined;
  for (let i = 0; i < origins.length; i++) {
    const origin = origins[i]!;
    if (hostForOrigin(origin) === hostHeader) return origin;
  }
  return undefined;
}
function hostedConnectionOrigin(req: IncomingMessage, configured: string | undefined, origins: readonly string[]): string | undefined {
  if (!configured || !isLoopbackOrigin(configured) || !isLoopbackRemoteAddress(req.socket.remoteAddress)) return configured;
  // Some local reverse proxies rewrite Host even for HTTPS. Advertise only an unambiguous, explicitly
  // configured public origin. The transport/CSRF checks below still use the request's exact configured Host.
  const publicOrigins = [...new Set(origins.filter(origin => !isLoopbackOrigin(origin)))];
  const canonical = publicOrigins[0];
  return publicOrigins.length === 1 && canonical?.startsWith("https://") ? canonical : configured;
}
export function trustedRuntimeRequest(
  req: IncomingMessage,
  origins: string[],
  options: { requireLoopbackSocket?: boolean } = {},
): boolean {
  const configured = matchConfiguredOrigin(req.headers.host, origins);
  if (!configured) return false;
  if (options.requireLoopbackSocket || isLoopbackOrigin(configured)) {
    if (!isLoopbackRemoteAddress(req.socket?.remoteAddress)) return false;
  }
  return Boolean((!req.headers.origin || req.headers.origin === configured)
    && req.headers["sec-fetch-site"] !== "cross-site"
    && (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method ?? "") || req.headers.origin === configured));
}
function tokenMatches(req: IncomingMessage, expected: Buffer) {
  const raw = req.headers.authorization;
  if (!raw || Buffer.byteLength(raw) !== expected.length) return false;
  const actual = Buffer.from(raw);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
const IDENTITY_SESSION_PATH = "/api/v1/agent/identity/session";
const PUBLIC_IDENTITY_BOOTSTRAP_ROUTES = new Set([
  `GET ${IDENTITY_SESSION_PATH}`,
  "GET /api/v1/agent/identity/providers",
  "POST /api/v1/agent/identity/register",
  "POST /api/v1/agent/identity/sign-in",
  "POST /api/v1/agent/identity/oidc/start",
]);
function isPublicIdentityBootstrap(method: string | undefined, pathname: string): boolean {
  return PUBLIC_IDENTITY_BOOTSTRAP_ROUTES.has(`${method ?? ""} ${pathname}`);
}
type VerifiedGatewaySession = {
  principal: { id: string; username: string; displayName: string };
  isAdmin: boolean;
};
class GatewaySessionUnavailable extends Error {}
function hasSessionCookie(cookieHeader: string | undefined): cookieHeader is string {
  return typeof cookieHeader === "string" && /(?:^|;\s*)betterme_session=/.test(cookieHeader);
}
async function validateGatewaySession(
  agentEndpoint: string,
  agentToken: string,
  cookieHeader: string | undefined,
): Promise<VerifiedGatewaySession | null> {
  try {
    const res = await fetch(agentEndpoint.replace(/\/$/, "") + IDENTITY_SESSION_PATH, {
      method: "GET",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${agentToken}`,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      signal: AbortSignal.timeout(4_000),
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      throw new GatewaySessionUnavailable();
    }
    const isAdminHeader = res.headers.get("x-betterme-admin");
    const payload = (await res.json()) as { principal?: { id?: unknown; username?: unknown; displayName?: unknown } | null };
    const p = payload?.principal;
    // Agent Host represents an expired or missing session explicitly as HTTP 200 with principal: null.
    if (p === null) return null;
    if (!p || typeof p.id !== "string" || !p.id || typeof p.username !== "string" || typeof p.displayName !== "string") {
      throw new GatewaySessionUnavailable();
    }
    // If upstream doesn't explicitly set X-BetterMe-Admin header (e.g. minimal mock), treat as non-admin unless header is "1".
    return {
      principal: { id: p.id, username: p.username, displayName: p.displayName },
      isAdmin: isAdminHeader === "1",
    };
  } catch {
    throw new GatewaySessionUnavailable();
  }
}
/** Rewrite only the explicit local Ollama endpoint; never send credentials to a guessed gateway. */
export function containerModelBody(body: Buffer, endpoint?: string): Buffer {
  if (!endpoint) return body;
  try {
    const data = JSON.parse(body.toString("utf8"));
    const settings = data.modelSettings;
    if (!settings || typeof settings.baseUrl !== "string") return body;
    const url = new URL(settings.baseUrl);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.port !== "11434" || url.protocol !== "http:") return body;
    const host = new URL(endpoint);
    settings.baseUrl = host.origin + url.pathname;
    return Buffer.from(JSON.stringify(data));
  } catch { return body; }
}

const LOCAL_JOB_INDEX_PATH = "/__better-me/dev/local-job-index";
const HOST_SESSION_PATH = /;\s*Path=\/api\/v1\/agent(?=;|$)/i;

async function proxy(
  req: IncomingMessage,
  res: ServerResponse,
  endpoint: string,
  expectedOrigin: string,
  token: string,
  expectedAuth: Buffer,
  cookiePolicy: "omit" | ((cookie: string) => string[]),
  ollama?: string,
  bypassBearerCheck = false,
  ownerOverride?: string,
  agent?: HttpAgent,
) {
  if (!bypassBearerCheck && !tokenMatches(req, expectedAuth)) return sendRuntimeJson(res, 401, { error: "unauthorized" });
  const target = new URL(req.url!, endpoint);
  // endpoint is a fixed internal loopback service, never taken from the request.
  if (target.origin !== expectedOrigin) return sendRuntimeJson(res, 400, { error: "invalid_path" });
  let body: Buffer | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks: Buffer[] = []; let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 64 * 1024 * 1024) return sendRuntimeJson(res, 413, { error: "request_too_large" });
      chunks.push(Buffer.from(chunk));
    }
    body = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
    if (ollama && body.length) body = containerModelBody(body, ollama);
  }
  const ownerHeader = ownerOverride !== undefined ? ownerOverride : req.headers["x-betterme-owner"];
  const upstream = httpRequest(target, { agent, method: req.method, headers: {
    authorization: "Bearer " + token,
    ...(req.headers.origin ? { origin: req.headers.origin } : {}),
    ...(cookiePolicy !== "omit" && req.headers.cookie ? { cookie: req.headers.cookie } : {}),
    ...(target.pathname === "/api/v1/atlas/query" && req.headers.accept ? { accept: req.headers.accept } : {}),
    ...(req.headers["accept-encoding"] ? { "accept-encoding": req.headers["accept-encoding"] } : {}),
    ...(req.headers["user-agent"] ? { "user-agent": req.headers["user-agent"] } : {}),
    ...(ownerHeader ? { "x-betterme-owner": ownerHeader } : {}),
    ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}),
    ...(req.headers["idempotency-key"] ? { "idempotency-key": req.headers["idempotency-key"] } : {}),
    ...(req.headers["x-request-id"] ? { "x-request-id": req.headers["x-request-id"] } : {}),
    ...(req.headers["if-none-match"] ? { "if-none-match": req.headers["if-none-match"] } : {}),
    ...(req.headers["if-modified-since"] ? { "if-modified-since": req.headers["if-modified-since"] } : {}),
    ...(body && body.length ? { "content-length": String(body.length) } : {}),
  } }, response => {
    const upstreamServerTiming = response.headers["server-timing"];
    const outHeaders: Record<string, string | string[] | number | undefined> = {
      ...response.headers,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(upstreamServerTiming !== undefined ? { "server-timing": upstreamServerTiming } : {}),
    };
    if (cookiePolicy === "omit") {
      delete outHeaders["set-cookie"];
    } else if (target.pathname.startsWith("/api/v1/agent/identity/") && response.headers["set-cookie"]) {
      outHeaders["set-cookie"] = response.headers["set-cookie"].flatMap(cookiePolicy);
    }
    if (upstreamServerTiming !== undefined) {
      const existingExpose = response.headers["access-control-expose-headers"];
      const exposeText = Array.isArray(existingExpose) ? existingExpose.join(", ") : existingExpose;
      if (!exposeText) {
        outHeaders["access-control-expose-headers"] = "Server-Timing";
      } else if (!exposeText.toLowerCase().split(",").some((h) => h.trim() === "server-timing")) {
        outHeaders["access-control-expose-headers"] = `${exposeText}, Server-Timing`;
      }
    }
    res.writeHead(response.statusCode ?? 502, outHeaders);
    response.pipe(res);
  });
  upstream.setTimeout(180_000, () => upstream.destroy(new Error("upstream timeout")));
  res.once("close", () => { if (!res.writableEnded) upstream.destroy(); });
  upstream.on("error", () => { if (!res.headersSent) sendRuntimeRecovering(res); else res.destroy(); });
  if (body && body.length) upstream.end(body);
  else upstream.end();
}
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".geojson": "application/geo+json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".xml": "application/xml; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".glb": "model/gltf-binary",
  ".gz": "application/gzip",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};
const COMPRESSIBLE_STATIC_EXTS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".geojson",
  ".webmanifest",
  ".svg",
  ".xml",
  ".wasm",
  ".txt",
  ".md",
]);
const HASHED_ASSET_RE = /\/assets\/.+-[\w-]{6,}\./;
// These are document selectors, never authorization for their APIs or other query actions.
const PUBLIC_WORKSPACE_DOCUMENT = /^\/\?workspace=(?:home|resume|opportunities|resources|atlas|agent|growth|autopilot)$/;
const GATEWAY_SESSION_CACHE_TTL_MS = 2_000;
const MIN_STATIC_COMPRESS_BYTES = 1024;
const MAX_CACHEABLE_RAW_ASSET_BYTES = 4 * 1024 * 1024;
const MAX_IMMUTABLE_LRU_BYTES = 32 * 1024 * 1024;

type ImmutableChunkEntry = {
  file: string;
  ext: string;
  contentType: string;
  size: number;
  etag: string;
  cachedBytes: number;
  raw?: Buffer;
  br?: Buffer;
  gzip?: Buffer;
  rawPromise?: Promise<Buffer>;
  brPromise?: Promise<Buffer>;
  gzipPromise?: Promise<Buffer>;
};

export function negotiateStaticEncoding(req: IncomingMessage): "br" | "gzip" | null {
  const raw = req.headers["accept-encoding"];
  if (!raw) return null;
  const header = (Array.isArray(raw) ? raw.join(",") : raw).toLowerCase();
  if (/\bbr\b(?:\s*;\s*q\s*=\s*(?!0(?:\.0+)?\b))?/.test(header) && !/\bbr\s*;\s*q\s*=\s*0(?:\.0+)?\b/.test(header)) {
    return "br";
  }
  if (/\bgzip\b(?:\s*;\s*q\s*=\s*(?!0(?:\.0+)?\b))?/.test(header) && !/\bgzip\s*;\s*q\s*=\s*0(?:\.0+)?\b/.test(header)) {
    return "gzip";
  }
  return null;
}

function normalizeWeakEtag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") || trimmed.startsWith("w/") ? trimmed.slice(2).trim() : trimmed;
}

export function staticEtagMatches(req: IncomingMessage, etag: string): boolean {
  const header = req.headers["if-none-match"];
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(",") : header;
  const target = normalizeWeakEtag(etag);
  return raw.split(",").some((candidate) => {
    const trimmed = candidate.trim();
    if (!trimmed) return false;
    if (trimmed === "*") return true;
    return normalizeWeakEtag(trimmed) === target;
  });
}

async function compressBufferBrotli(raw: Buffer): Promise<Buffer> {
  return brotliCompressAsync(raw, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
    },
  });
}

async function compressBufferGzip(raw: Buffer): Promise<Buffer> {
  return gzipAsync(raw, { level: 5 });
}

function parseSingleByteRange(rangeHeader: string, size: number): { start: number; end: number } | null {
  if (size <= 0) return null;
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return null;
  const startStr = match[1]!;
  const endStr = match[2]!;
  if (startStr === "" && endStr === "") return null;
  if (startStr === "") {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return null;
  if (endStr === "") {
    return { start, end: size - 1 };
  }
  const rawEnd = Number(endStr);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) return null;
  return { start, end: Math.min(rawEnd, size - 1) };
}

function streamStaticAssetFallback(req: IncomingMessage, res: ServerResponse, file: string, ext: string, size: number, onError?: () => void) {
  const compressible = size >= MIN_STATIC_COMPRESS_BYTES && COMPRESSIBLE_STATIC_EXTS.has(ext);
  const encoding = compressible ? negotiateStaticEncoding(req) : null;
  if (COMPRESSIBLE_STATIC_EXTS.has(ext)) {
    res.setHeader("Vary", "Accept-Encoding");
  }
  if (!encoding) {
    res.setHeader("Accept-Ranges", "bytes");
    const rawRange = req.headers.range;
    const rangeHeader = Array.isArray(rawRange) ? rawRange.join(",") : rawRange;
    if (typeof rangeHeader === "string" && rangeHeader.trim().length > 0) {
      const parsed = parseSingleByteRange(rangeHeader, size);
      if (!parsed) {
        res.statusCode = 416;
        res.setHeader("Content-Range", `bytes */${size}`);
        res.setHeader("Content-Length", "0");
        res.end();
        return;
      }
      const { start, end } = parsed;
      const chunkLength = end - start + 1;
      res.statusCode = 206;
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
      res.setHeader("Content-Length", String(chunkLength));
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const rangedSource = createReadStream(file, { start, end });
      rangedSource.on("error", () => { onError?.(); res.destroy(); });
      rangedSource.pipe(res);
      return;
    }
  }
  if (req.method === "HEAD") {
    if (!encoding) res.setHeader("Content-Length", String(size));
    res.end();
    return;
  }
  const source = createReadStream(file);
  source.on("error", () => { onError?.(); res.destroy(); });
  if (encoding === "br") {
    res.setHeader("Content-Encoding", "br");
    const compressor = createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
    compressor.on("error", () => res.destroy());
    source.pipe(compressor).pipe(res);
    return;
  }
  if (encoding === "gzip") {
    res.setHeader("Content-Encoding", "gzip");
    const compressor = createGzip({ level: 4 });
    compressor.on("error", () => res.destroy());
    source.pipe(compressor).pipe(res);
    return;
  }
  res.setHeader("Content-Length", String(size));
  source.pipe(res);
}

export function createRuntimeGateway(options: GatewayOptions) {
  const isDesktop = options.mode === "desktop";
  const hostedSources = new Set(options.hostedSourceIds);
  const agentOrigin = new URL(options.agentEndpoint).origin;
  const jobOrigin = new URL(options.jobEndpoint).origin;
  const expectedAgentAuth = Buffer.from("Bearer " + options.agentToken);
  const expectedJobAuth = Buffer.from("Bearer " + options.jobToken);
  const upstreamAgent = new HttpAgent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 15_000 });
  let resolvedRootPromise: Promise<string> | undefined;
  const getResolvedRoot = () => (resolvedRootPromise ??= realpath(options.root).catch(error => { resolvedRootPromise = undefined; throw error; }));
  const immutableAssetCache = new Map<string, ImmutableChunkEntry>();
  let immutableCachedBytes = 0;

  const evictImmutableEntry = (key: string) => {
    const existing = immutableAssetCache.get(key);
    if (!existing) return;
    immutableCachedBytes = Math.max(0, immutableCachedBytes - existing.cachedBytes);
    immutableAssetCache.delete(key);
  };

  const enforceImmutableLruBudget = (protectedKey?: string) => {
    while (
      (immutableCachedBytes > MAX_IMMUTABLE_LRU_BYTES || immutableAssetCache.size > 1024) &&
      immutableAssetCache.size > 0
    ) {
      const oldestKey = immutableAssetCache.keys().next().value;
      if (oldestKey === undefined) break;
      if (oldestKey === protectedKey && immutableAssetCache.size === 1) break;
      if (oldestKey === protectedKey) {
        const entry = immutableAssetCache.get(oldestKey)!;
        immutableAssetCache.delete(oldestKey);
        immutableAssetCache.set(oldestKey, entry);
        continue;
      }
      evictImmutableEntry(oldestKey);
    }
  };

  const touchImmutableEntry = (key: string, entry: ImmutableChunkEntry) => {
    immutableAssetCache.delete(key);
    immutableAssetCache.set(key, entry);
  };

  const getImmutablePayload = async (
    key: string,
    entry: ImmutableChunkEntry,
    encoding: "br" | "gzip" | null,
  ): Promise<Buffer> => {
    touchImmutableEntry(key, entry);
    const readRaw = () => {
      if (entry.raw) return Promise.resolve(entry.raw);
      return (entry.rawPromise ??= readFile(entry.file).finally(() => {
        entry.rawPromise = undefined;
      }));
    };
    if (encoding === "br") {
      if (entry.br) return entry.br;
      return (entry.brPromise ??= (async () => {
        const raw = await readRaw();
        const compressed = await compressBufferBrotli(raw);
        entry.br = compressed;
        entry.cachedBytes += compressed.byteLength;
        enforceImmutableLruBudget(key);
        return compressed;
      })().finally(() => {
        entry.brPromise = undefined;
      }));
    }
    if (encoding === "gzip") {
      if (entry.gzip) return entry.gzip;
      return (entry.gzipPromise ??= (async () => {
        const raw = await readRaw();
        const compressed = await compressBufferGzip(raw);
        entry.gzip = compressed;
        entry.cachedBytes += compressed.byteLength;
        enforceImmutableLruBudget(key);
        return compressed;
      })().finally(() => {
        entry.gzipPromise = undefined;
      }));
    }
    if (entry.raw) return entry.raw;
    const raw = await readRaw();
    if (!COMPRESSIBLE_STATIC_EXTS.has(entry.ext) || entry.size < MIN_STATIC_COMPRESS_BYTES) {
      entry.raw = raw;
      entry.cachedBytes += raw.byteLength;
      enforceImmutableLruBudget(key);
    }
    return raw;
  };

  const serveImmutableEntry = async (
    cacheKey: string,
    entry: ImmutableChunkEntry,
    req: IncomingMessage,
    res: ServerResponse,
    cacheControl = "public, max-age=31536000, immutable",
  ) => {
    touchImmutableEntry(cacheKey, entry);
    const compressible = COMPRESSIBLE_STATIC_EXTS.has(entry.ext);
    res.setHeader("Content-Type", entry.contentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", cacheControl);
    res.setHeader("ETag", entry.etag);
    if (compressible) res.setHeader("Vary", "Accept-Encoding");
    if (staticEtagMatches(req, entry.etag)) {
      res.statusCode = 304;
      res.end();
      return;
    }
    if (entry.size > MAX_CACHEABLE_RAW_ASSET_BYTES) {
      streamStaticAssetFallback(req, res, entry.file, entry.ext, entry.size, () => evictImmutableEntry(cacheKey));
      return;
    }
    const encoding = compressible && entry.size >= MIN_STATIC_COMPRESS_BYTES ? negotiateStaticEncoding(req) : null;
    try {
      const payload = await getImmutablePayload(cacheKey, entry, encoding);
      if (encoding) res.setHeader("Content-Encoding", encoding);
      res.setHeader("Content-Length", String(payload.byteLength));
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      res.end(payload);
    } catch {
      evictImmutableEntry(cacheKey);
      if (!res.headersSent) sendRuntimeJson(res, 404, { error: "not_found" });
      else res.destroy();
    }
  };

  const sessionCache = new Map<string, { expiresAt: number; value: VerifiedGatewaySession | null }>();
  const sessionInflight = new Map<string, Promise<VerifiedGatewaySession | null>>();
  // Session gateways authenticate both API and bootstrap requests. Desktop
  // bearer mode needs only the Host path. Expire the other mode's cookies
  // on each issue or deletion so Host never receives duplicate sessions.
  function sessionCookies(cookie: string, sessionGatedMode: boolean): string[] {
    if (!cookie.startsWith("betterme_session=") || !HOST_SESSION_PATH.test(cookie)) return [cookie];
    const secure = /;\s*Secure(?:;|$)/i.test(cookie) ? "; Secure" : "";
    const expire = (path: string) => `betterme_session=; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
    if (!sessionGatedMode) return [cookie, expire("/api"), expire(LOCAL_JOB_INDEX_PATH)];
    // Sign-out authenticates the outgoing session before Host revokes it.
    // Discard that result and any outstanding lookups before replying.
    sessionCache.clear();
    sessionInflight.clear();
    return [
      cookie.replace(HOST_SESSION_PATH, "; Path=/api"),
      cookie.replace(HOST_SESSION_PATH, `; Path=${LOCAL_JOB_INDEX_PATH}`),
      expire("/api/v1/agent"),
    ];
  }
  const checkGatewaySession = (cookieHeader: string | undefined): Promise<VerifiedGatewaySession | null> => {
    if (!hasSessionCookie(cookieHeader)) return Promise.resolve(null);
    const key = createHash("sha256").update(cookieHeader).digest("hex");
    // Hosted gateways must verify fresh: a prior good response must not outlive an outage or a revoked session.
    // Keep the desktop session gateway behavior, and collapse concurrent hosted requests into one lookup.
    const cached = isDesktop ? sessionCache.get(key) : undefined;
    if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);
    const existing = sessionInflight.get(key);
    if (existing) return existing;
    const pending: Promise<VerifiedGatewaySession | null> = validateGatewaySession(options.agentEndpoint, options.agentToken, cookieHeader)
      .catch((error: unknown) => {
        if (isDesktop && error instanceof GatewaySessionUnavailable) return null;
        throw error;
      })
      .then((value) => {
        if (sessionInflight.get(key) !== pending) return checkGatewaySession(cookieHeader);
        if (isDesktop) {
          if (sessionCache.size >= 256) sessionCache.clear();
          sessionCache.set(key, { expiresAt: Date.now() + GATEWAY_SESSION_CACHE_TTL_MS, value });
        }
        return value;
      })
      .finally(() => { if (sessionInflight.get(key) === pending) sessionInflight.delete(key); });
    sessionInflight.set(key, pending);
    return pending;
  };
  let cachedIndexHtml: {
    file: string;
    mtimeMs: number;
    size: number;
    etag: string;
    utf8: Buffer;
    br?: Buffer;
    gzip?: Buffer;
  } | undefined;
  const opportunitySource = createOpportunitySourceMiddleware(undefined, options.origins);
  const networkRuntime = createNetworkRuntime({ settingsFile: options.networkSettingsFile ?? resolve(process.cwd(), "data/network-settings.json") });
  setDefaultNetworkRuntime(networkRuntime);
  const networkMiddleware = createNetworkMiddleware(networkRuntime, { allowedOrigins: options.origins });
  const mapTileCacheMiddleware = createMapTileCacheMiddleware({
    directory: options.mapCacheDir ?? resolve(dirname(options.networkSettingsFile ?? resolve(process.cwd(), "data/network-settings.json")), "map-tile-cache"),
    getFetch: () => networkRuntime.getFetch(),
    skipTrustCheck: true,
  });
  const server = createServer((req, res) => { void (async () => {
    const url = new URL(req.url ?? "/", "http://" + req.headers.host);
    const configured = matchConfiguredOrigin(req.headers.host, options.origins);
    const browserOrigin = isDesktop ? configured : hostedConnectionOrigin(req, configured, options.origins);
    // P0-2: Session-gated mode applies to docker mode, explicit OIDC mode, or any non-loopback public origin.
    const hasNonLoopbackOrigin = options.origins.some(o => !isLoopbackOrigin(o)) || Boolean(configured && !isLoopbackOrigin(configured));
    const sessionGatedMode = !isDesktop || options.oidcEnabled === true || hasNonLoopbackOrigin;
    const oidcCallback = Boolean(configured && req.method === "GET" && url.pathname === "/api/v1/agent/identity/oidc/callback"
      && (!req.headers.origin || req.headers.origin === configured));
    if (isDesktop && !sessionGatedMode && configured && options.jdMiddleware && isLocalBridgeTransfer(req)) {
      // The bridge verifies loopback, sender origin and a one-use grant itself.
      let handled = true;
      await options.jdMiddleware(req, res, () => { handled = false; });
      if (!handled) return sendRuntimeJson(res, 404, { error: "not_found" });
      return;
    }
    const externalDocumentNavigation = req.method === "GET" && req.headers["sec-fetch-site"] === "cross-site" &&
      req.headers["sec-fetch-mode"] === "navigate" && req.headers["sec-fetch-dest"] === "document";
    // A link may open the public HTTPS shell. This does not admit cross-site subresources, API calls or writes.
    const publicDocument = !isDesktop && browserOrigin?.startsWith("https://") && !isLoopbackOrigin(browserOrigin) &&
      externalDocumentNavigation && (req.url === "/" || PUBLIC_WORKSPACE_DOCUMENT.test(req.url ?? "")) && req.headers.origin === undefined;
    // Chromium keeps Sec-Fetch-Site: cross-site across the broker's entire redirect chain.
    // Permit only the two static, top-level return documents. Scripts and APIs keep their original checks.
    const oidcLanding = options.oidcEnabled && configured && externalDocumentNavigation &&
      (req.url === "/" || req.url === "/?identity=linked") && !req.headers.origin &&
      (!isLoopbackOrigin(configured) || isLoopbackRemoteAddress(req.socket.remoteAddress));
    // The callback itself requires one-use OIDC state + browser cookie + signed tokens at Agent Host.
    if (!oidcCallback && !oidcLanding && !publicDocument &&
      !trustedRuntimeRequest(req, options.origins, { requireLoopbackSocket: isDesktop && !hasNonLoopbackOrigin })) {
      return sendRuntimeJson(res, 403, { error: "local_origin_required" });
    }
    if (url.pathname === "/healthz") {
      const healthy = await options.health();
      return sendRuntimeJson(res, healthy ? 200 : 503, { mode: "full", status: healthy ? "ok" : "recovering" });
    }
    if (url.pathname === "/__better-me/runtime.js") {
      if (req.method !== "GET") return sendRuntimeJson(res, 405, { error: "method_not_allowed" });
      res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" });
      if (sessionGatedMode) {
        // P0-2: Never embed internal agentToken/jobToken in unauthenticated runtime.js in docker/OIDC/public mode.
        res.end("window.__BETTER_ME_RUNTIME__=" + JSON.stringify({ mode: options.mode ?? "docker", origin: browserOrigin, sessionAuth: true,
          ...(!isDesktop && options.hostedSourceIds ? { hostedSourceIds: [...hostedSources] } : {}),
        }) + ";");
        return;
      }
      res.end("window.__BETTER_ME_RUNTIME__=" + JSON.stringify({ mode: options.mode ?? "desktop", origin: configured, agentToken: options.agentToken, jobToken: options.jobToken }) + ";");
      return;
    }
    if (url.pathname === LOCAL_JOB_INDEX_PATH) {
      if (req.method !== "GET") return sendRuntimeJson(res, 405, { error: "method_not_allowed" });
      if (sessionGatedMode) {
        const session = await checkGatewaySession(req.headers.cookie);
        if (!session) return sendRuntimeJson(res, 401, { error: "identity_required" });
        // P0-2: Never expose raw jobToken in docker/OIDC/public mode; gateway injects it server-side per validated session.
        return sendRuntimeJson(res, 200, { endpoint: browserOrigin, sessionAuth: true });
      }
      return sendRuntimeJson(res, 200, { endpoint: configured, token: options.jobToken });
    }
    if (url.pathname === "/api/opportunities/source") {
      if (sessionGatedMode) {
        const session = await checkGatewaySession(req.headers.cookie);
        if (!session) return sendRuntimeJson(res, 401, { error: "identity_required" });
      }
      await opportunitySource(req, res, () => sendRuntimeJson(res, 404, { error: "not_found" }));
      return;
    }
    if (url.pathname === "/api/map-cache") {
      if (sessionGatedMode) {
        const session = await checkGatewaySession(req.headers.cookie);
        if (!session) return sendRuntimeJson(res, 401, { error: "identity_required" });
      }
      await mapTileCacheMiddleware(req, res, () => sendRuntimeJson(res, 404, { error: "not_found" }));
      return;
    }
    if (url.pathname.startsWith("/api/network/")) {
      if (sessionGatedMode) {
        const session = await checkGatewaySession(req.headers.cookie);
        if (!session) return sendRuntimeJson(res, 401, { error: "identity_required" });
        // Global egress/API-key mutations and proxy probing/detection require admin privilege in docker/OIDC/public mode.
        const isAdminOnlyNetworkRoute =
          (req.method === "PUT" && (url.pathname === "/api/network/settings" || url.pathname === "/api/network/amap-key"))
          || (req.method === "POST" && (url.pathname === "/api/network/test" || url.pathname === "/api/network/preview"))
          || (req.method === "GET" && url.pathname === "/api/network/detect");
        if (isAdminOnlyNetworkRoute && !session.isAdmin) {
          return sendRuntimeJson(res, 403, { error: "admin_required" });
        }
        req.headers["x-betterme-owner"] = session.principal.id;
      }
      let handled = true;
      await networkMiddleware(req, res, () => { handled = false; });
      if (handled) return;
      const locationResponse = await handleLocalLocationRoute(url.pathname, url.searchParams, req.method, {
        ownerId: typeof req.headers["x-betterme-owner"] === "string" ? req.headers["x-betterme-owner"] : undefined,
      });
      if (locationResponse) {
        return sendRuntimeJson(res, locationResponse.status, locationResponse.body);
      }
    }
    if (!isDesktop && url.pathname === "/api/jd/extract") {
      if (sessionGatedMode) {
        const session = await checkGatewaySession(req.headers.cookie);
        if (!session) return sendRuntimeJson(res, 401, { error: "identity_required" });
      }
      const { jdExtractRequest } = await import("./jd-extractor");
      await jdExtractRequest(req, res);
      return;
    }
    if (isDesktop) {
      if (options.jdMiddleware && url.pathname.startsWith("/api/jd/")) {
        let handled = true;
        await options.jdMiddleware(req, res, () => { handled = false; });
        if (handled) return;
      }
    }
    if (url.pathname.startsWith("/api/v1/")) {
      const agent = url.pathname.startsWith("/api/v1/agent/");
      const cookiePolicy = agent ? (cookie: string) => sessionCookies(cookie, sessionGatedMode) : "omit";
      if (agent && url.pathname.startsWith("/api/v1/agent/identity/") && req.method !== "GET" && req.method !== "HEAD") {
        sessionCache.clear();
      }
      if (sessionGatedMode) {
        if (!isDesktop && req.method === "GET" && url.pathname === IDENTITY_SESSION_PATH) {
          // Poll the same strict verifier as protected APIs, without a second upstream request.
          const session = hasSessionCookie(req.headers.cookie)
            ? await checkGatewaySession(req.headers.cookie)
            : await validateGatewaySession(options.agentEndpoint, options.agentToken, req.headers.cookie);
          if (session?.isAdmin) res.setHeader("X-BetterMe-Admin", "1");
          return sendRuntimeJson(res, 200, { principal: session?.principal ?? null });
        }
        if (oidcCallback || (agent && isPublicIdentityBootstrap(req.method, url.pathname))) {
          const existingSession = req.headers.cookie ? await checkGatewaySession(req.headers.cookie) : null;
          // The page owner is a race guard. Compare it before injecting the authenticated cookie owner.
          if (url.pathname === "/api/v1/agent/identity/oidc/start" && existingSession &&
              req.headers["x-betterme-owner"] !== existingSession.principal.id) {
            return sendRuntimeJson(res, 409, { error: "identity_changed" });
          }
          return proxy(
            req,
            res,
            options.agentEndpoint,
            agentOrigin,
            options.agentToken,
            expectedAgentAuth,
            cookiePolicy,
            options.ollamaEndpoint,
            true,
            existingSession ? existingSession.principal.id : "",
            upstreamAgent,
          );
        }
        const session = await checkGatewaySession(req.headers.cookie);
        if (session) {
          // Another tab may have changed the cookie since this Atlas page
          // captured its user. Never send that page the new owner's data.
          const mutatingTask = agent && req.method === "POST" && /^\/api\/v1\/agent\/(?:tasks|career-tasks)(?:\/|$)/u.test(url.pathname);
          const expectedOwner = mutatingTask ? req.headers["x-betterme-owner"] : req.headers["x-betterme-expected-owner"];
          if ((!agent || mutatingTask) && expectedOwner !== undefined && expectedOwner !== session.principal.id) {
            return sendRuntimeJson(res, 409, { error: "identity_changed" });
          }
          if (!isDesktop && req.method === "POST" && !agent) {
            // Source definitions and raw dataset imports change the shared index, not the user's own drafts.
            // An old volume may still contain sources that this deployment no longer authorizes.
            if (url.pathname === "/api/v1/sources" || url.pathname === "/api/v1/dataset/import") {
              return sendRuntimeJson(res, 403, { error: "deployment_managed_sources" });
            }
            const board = /^\/api\/v1\/sources\/([^/]+)\/(?:preview|sync)$/u.exec(url.pathname);
            if (board && !hostedSources.has(board[1]!)) return sendRuntimeJson(res, 403, { error: "source_not_enabled" });
          }
          // Validated session cookie: inject internal Bearer token server-side so raw tokens never touch the browser,
          // and unconditionally bind X-BetterMe-Owner to session.principal.id across BOTH agent-host and job-service
          // to eliminate multi-tenant header spoofing.
          return proxy(
            req,
            res,
            agent ? options.agentEndpoint : options.jobEndpoint,
            agent ? agentOrigin : jobOrigin,
            agent ? options.agentToken : options.jobToken,
            agent ? expectedAgentAuth : expectedJobAuth,
            cookiePolicy,
            agent ? options.ollamaEndpoint : undefined,
            true,
            session.principal.id,
            upstreamAgent,
          );
        }
        // Only allow explicit internal Bearer auth for non-OIDC loopback health/service calls; reject all unauthenticated requests.
        if (!options.oidcEnabled && !hasNonLoopbackOrigin && tokenMatches(req, agent ? expectedAgentAuth : expectedJobAuth)) {
          return proxy(req, res, agent ? options.agentEndpoint : options.jobEndpoint, agent ? agentOrigin : jobOrigin, agent ? options.agentToken : options.jobToken, agent ? expectedAgentAuth : expectedJobAuth, cookiePolicy, agent ? options.ollamaEndpoint : undefined, false, undefined, upstreamAgent);
        }
        return sendRuntimeJson(res, 401, { error: "identity_required" });
      }
      const allowLocalPerfRead = agent && req.method === "GET" && url.pathname === "/api/v1/agent/perf" && !req.headers.authorization;
      return proxy(req, res, agent ? options.agentEndpoint : options.jobEndpoint, agent ? agentOrigin : jobOrigin, agent ? options.agentToken : options.jobToken, agent ? expectedAgentAuth : expectedJobAuth, cookiePolicy, agent ? options.ollamaEndpoint : undefined, oidcCallback || allowLocalPerfRead, undefined, upstreamAgent);
    }
    if (url.pathname.startsWith("/api/") || url.pathname === "/api") return sendRuntimeJson(res, 501, { error: "host_browser_required", message: "此操作需要宿主机可交互的招聘浏览器。请使用本机 pnpm dev，或粘贴岗位原文；容器不会接管你的个人浏览器。" });
    if (!["GET", "HEAD"].includes(req.method ?? "")) return sendRuntimeJson(res, 405, { error: "method_not_allowed" });
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendRuntimeJson(res, 400, { error: "invalid_path" });
    }
    if (pathname.split("/").some(part => part.startsWith("."))) return sendRuntimeJson(res, 404, { error: "not_found" });
    const isImmutableAsset = HASHED_ASSET_RE.test(pathname);
    const cachedAsset = isImmutableAsset ? immutableAssetCache.get(pathname) : undefined;
    if (cachedAsset) {
      await serveImmutableEntry(pathname, cachedAsset, req, res);
      return;
    }
    const root = await getResolvedRoot();
    let file = resolve(root, "." + pathname);
    if (!file.startsWith(root + sep) && file !== root) return sendRuntimeJson(res, 404, { error: "not_found" });
    let info: Awaited<ReturnType<typeof stat>> | undefined;
    try {
      info = await stat(file);
      if (info.isDirectory()) { file = resolve(file, "index.html"); info = await stat(file); }
    } catch {
      if (extname(pathname) || pathname.startsWith("/legal/") || pathname.startsWith("/assets/") || pathname.startsWith("/__better-me/")) return sendRuntimeJson(res, 404, { error: "not_found" });
      file = resolve(root, "index.html");
      info = undefined;
    }
    file = await realpath(file);
    if (!file.startsWith(root + sep)) return sendRuntimeJson(res, 404, { error: "not_found" });
    const ext = extname(file).toLowerCase();
    const contentType = mime[ext] ?? "application/octet-stream";
    const fileInfo = info ?? await stat(file);
    const etag = `W/"${fileInfo.size.toString(16)}-${Math.floor(fileInfo.mtimeMs).toString(16)}"`;
    if (isImmutableAsset) {
      const entry: ImmutableChunkEntry = {
        file,
        ext,
        contentType,
        size: fileInfo.size,
        etag,
        cachedBytes: 0,
      };
      immutableAssetCache.set(pathname, entry);
      enforceImmutableLruBudget(pathname);
      await serveImmutableEntry(pathname, entry, req, res);
      return;
    }
    res.setHeader("Content-Type", contentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    const mutableCacheControl = isDesktop ? "no-cache" : "no-store";
    if (file === resolve(root, "index.html")) {
      res.setHeader("Cache-Control", mutableCacheControl);
      res.setHeader("Vary", "Accept-Encoding");
      if (!cachedIndexHtml || cachedIndexHtml.file !== file || cachedIndexHtml.mtimeMs !== fileInfo.mtimeMs || cachedIndexHtml.size !== fileInfo.size) {
        const rawHtml = await readFile(file, "utf8");
        // Hosted clients can discover and fetch the initial module graph while the small runtime script travels.
        // Parser-inserted deferred scripts still run before the following module entry.
        const runtimeScript = isDesktop ? '<script src="/__better-me/runtime.js"></script>' : '<script defer src="/__better-me/runtime.js"></script>';
        const renderedHtml = rawHtml.replace("<head>", "<head>" + runtimeScript);
        const utf8 = Buffer.from(renderedHtml, "utf8");
        const htmlHash = createHash("sha256").update(utf8).digest("hex").slice(0, 24);
        cachedIndexHtml = {
          file,
          mtimeMs: fileInfo.mtimeMs,
          size: fileInfo.size,
          etag: `"${htmlHash}"`,
          utf8,
        };
      }
      res.setHeader("ETag", cachedIndexHtml.etag);
      if (staticEtagMatches(req, cachedIndexHtml.etag)) {
        res.statusCode = 304;
        res.end();
        return;
      }
      const htmlEncoding = cachedIndexHtml.utf8.byteLength >= MIN_STATIC_COMPRESS_BYTES ? negotiateStaticEncoding(req) : null;
      let htmlPayload = cachedIndexHtml.utf8;
      if (htmlEncoding === "br") {
        cachedIndexHtml.br ??= await compressBufferBrotli(cachedIndexHtml.utf8);
        htmlPayload = cachedIndexHtml.br;
        res.setHeader("Content-Encoding", "br");
      } else if (htmlEncoding === "gzip") {
        cachedIndexHtml.gzip ??= await compressBufferGzip(cachedIndexHtml.utf8);
        htmlPayload = cachedIndexHtml.gzip;
        res.setHeader("Content-Encoding", "gzip");
      }
      res.setHeader("Content-Length", String(htmlPayload.byteLength));
      if (req.method === "HEAD") { res.end(); return; }
      res.end(htmlPayload);
      return;
    }
    const compressible = COMPRESSIBLE_STATIC_EXTS.has(ext);
    if (
      (pathname.startsWith("/cesium/") || pathname.startsWith("/legal/geography/")) &&
      compressible &&
      fileInfo.size >= MIN_STATIC_COMPRESS_BYTES &&
      fileInfo.size <= MAX_CACHEABLE_RAW_ASSET_BYTES &&
      !req.headers.range
    ) {
      const cacheKey = `${pathname}:${etag}`;
      let entry = immutableAssetCache.get(cacheKey);
      if (!entry) {
        entry = {
          file,
          ext,
          contentType,
          size: fileInfo.size,
          etag,
          cachedBytes: 0,
        };
        immutableAssetCache.set(cacheKey, entry);
        enforceImmutableLruBudget(cacheKey);
      }
      await serveImmutableEntry(cacheKey, entry, req, res, mutableCacheControl);
      return;
    }
    res.setHeader("Cache-Control", mutableCacheControl);
    res.setHeader("ETag", etag);
    if (compressible) res.setHeader("Vary", "Accept-Encoding");
    if (staticEtagMatches(req, etag)) { res.statusCode = 304; res.end(); return; }
    if (compressible && fileInfo.size >= MIN_STATIC_COMPRESS_BYTES && fileInfo.size <= MAX_CACHEABLE_RAW_ASSET_BYTES && !req.headers.range) {
      const encoding = negotiateStaticEncoding(req);
      if (encoding) {
        const raw = await readFile(file);
        const compressed = encoding === "br" ? await compressBufferBrotli(raw) : await compressBufferGzip(raw);
        res.setHeader("Content-Encoding", encoding);
        res.setHeader("Content-Length", String(compressed.byteLength));
        if (req.method === "HEAD") { res.end(); return; }
        res.end(compressed);
        return;
      }
    }
    streamStaticAssetFallback(req, res, file, ext, fileInfo.size);
  })().catch((error: unknown) => {
    if (res.headersSent) res.destroy();
    else if (error instanceof GatewaySessionUnavailable) sendRuntimeRecovering(res);
    else sendRuntimeJson(res, 500, { error: "request_failed" });
  }); });
  if (isDesktop && options.origins.length === 0) {
    server.on("listening", () => {
      if (options.origins.length > 0) return;
      const addr = server.address() as AddressInfo | string | null;
      if (addr && typeof addr === "object" && addr.port > 0) {
        options.origins.push(`http://127.0.0.1:${addr.port}`);
      }
    });
  }
  let draining: Promise<void> | undefined;
  const drain = () => draining ??= (async () => {
    try { await options.onClose?.(); }
    finally {
      upstreamAgent.destroy();
      await networkRuntime.close();
    }
  })();
  const close = server.close.bind(server);
  server.close = callback => close(error => {
    void drain().then(() => callback?.(error), () => callback?.(error ?? Error("gateway_shutdown_failed")));
  });
  return server;
}
