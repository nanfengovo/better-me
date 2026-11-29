import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { extname, resolve, sep } from "node:path";
import { handleLocalLocationRoute } from "./network-geolocate";
import { isLocalBridgeTransfer } from "./local-bridge";
import { createNetworkMiddleware, createNetworkRuntime, setDefaultNetworkRuntime } from "./network-proxy";
import { createOpportunitySourceMiddleware } from "./opportunity-sources";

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
const PUBLIC_IDENTITY_BOOTSTRAP_ROUTES = new Set([
  "GET /api/v1/agent/identity/session",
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
async function validateGatewaySession(
  agentEndpoint: string,
  agentToken: string,
  cookieHeader: string | undefined,
): Promise<VerifiedGatewaySession | null> {
  if (!cookieHeader || !cookieHeader.includes("betterme_session=")) return null;
  try {
    const res = await fetch(`${agentEndpoint.replace(/\/$/, "")}/api/v1/agent/identity/session`, {
      method: "GET",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${agentToken}`,
        Cookie: cookieHeader,
      },
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const isAdminHeader = res.headers.get("x-betterme-admin");
    const payload = (await res.json()) as { principal?: { id?: unknown; username?: unknown; displayName?: unknown } | null };
    const p = payload?.principal;
    if (!p || typeof p.id !== "string" || !p.id || typeof p.username !== "string" || typeof p.displayName !== "string") {
      return null;
    }
    // If upstream doesn't explicitly set X-BetterMe-Admin header (e.g. minimal mock), treat as non-admin unless header is "1".
    return {
      principal: { id: p.id, username: p.username, displayName: p.displayName },
      isAdmin: isAdminHeader === "1",
    };
  } catch {
    return null;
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
async function proxy(
  req: IncomingMessage,
  res: ServerResponse,
  endpoint: string,
  expectedOrigin: string,
  token: string,
  expectedAuth: Buffer,
  ollama?: string,
  bypassBearerCheck = false,
  ownerOverride?: string,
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
  const upstream = httpRequest(target, { method: req.method, headers: {
    authorization: "Bearer " + token,
    ...(req.headers.origin ? { origin: req.headers.origin } : {}),
    ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
    ...(req.headers["user-agent"] ? { "user-agent": req.headers["user-agent"] } : {}),
    ...(ownerHeader ? { "x-betterme-owner": ownerHeader } : {}),
    ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}),
    ...(req.headers["idempotency-key"] ? { "idempotency-key": req.headers["idempotency-key"] } : {}),
    ...(req.headers["x-request-id"] ? { "x-request-id": req.headers["x-request-id"] } : {}),
    ...(body && body.length ? { "content-length": String(body.length) } : {}),
  } }, response => {
    res.writeHead(response.statusCode ?? 502, { ...response.headers, "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.pipe(res);
  });
  upstream.setTimeout(180_000, () => upstream.destroy(new Error("upstream timeout")));
  res.once("close", () => { if (!res.writableEnded) upstream.destroy(); });
  upstream.on("error", () => { if (!res.headersSent) sendRuntimeJson(res, 503, { error: "service_recovering", message: "配套服务正在恢复，请稍后重试；已保存的数据不会清空。" }); else res.destroy(); });
  if (body && body.length) upstream.end(body);
  else upstream.end();
}
const mime: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".geojson": "application/geo+json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".wasm": "application/wasm", ".woff2": "font/woff2", ".txt": "text/plain", ".md": "text/plain" };
const HASHED_ASSET_RE = /\/assets\/.+-[\w-]{8,}\./;

export function createRuntimeGateway(options: GatewayOptions) {
  const isDesktop = options.mode === "desktop";
  const agentOrigin = new URL(options.agentEndpoint).origin;
  const jobOrigin = new URL(options.jobEndpoint).origin;
  const expectedAgentAuth = Buffer.from("Bearer " + options.agentToken);
  const expectedJobAuth = Buffer.from("Bearer " + options.jobToken);
  let resolvedRootPromise: Promise<string> | undefined;
  const getResolvedRoot = () => (resolvedRootPromise ??= realpath(options.root).catch(error => { resolvedRootPromise = undefined; throw error; }));
  const immutableAssetCache = new Map<string, { file: string; contentType: string }>();
  let cachedIndexHtml: { file: string; mtimeMs: number; size: number; html: string } | undefined;
  const opportunitySource = createOpportunitySourceMiddleware(undefined, options.origins);
  const networkRuntime = createNetworkRuntime({ settingsFile: options.networkSettingsFile ?? resolve(process.cwd(), "data/network-settings.json") });
  setDefaultNetworkRuntime(networkRuntime);
  const networkMiddleware = createNetworkMiddleware(networkRuntime, { allowedOrigins: options.origins });
  const server = createServer((req, res) => { void (async () => {
    const url = new URL(req.url ?? "/", "http://" + req.headers.host);
    const configured = matchConfiguredOrigin(req.headers.host, options.origins);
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
    // This route still requires one-use OIDC state + browser cookie + signed tokens at Agent Host.
    if (!oidcCallback && !trustedRuntimeRequest(req, options.origins, { requireLoopbackSocket: isDesktop && !hasNonLoopbackOrigin })) {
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
        res.end("window.__BETTER_ME_RUNTIME__=" + JSON.stringify({ mode: options.mode ?? "docker", origin: configured, sessionAuth: true }) + ";");
        return;
      }
      res.end("window.__BETTER_ME_RUNTIME__=" + JSON.stringify({ mode: options.mode ?? "desktop", origin: configured, agentToken: options.agentToken, jobToken: options.jobToken }) + ";");
      return;
    }
    if (url.pathname === "/__better-me/dev/local-job-index") {
      if (req.method !== "GET") return sendRuntimeJson(res, 405, { error: "method_not_allowed" });
      if (sessionGatedMode) {
        const session = await validateGatewaySession(options.agentEndpoint, options.agentToken, req.headers.cookie);
        if (!session) return sendRuntimeJson(res, 401, { error: "identity_required" });
        // P0-2: Never expose raw jobToken in docker/OIDC/public mode; gateway injects it server-side per validated session.
        return sendRuntimeJson(res, 200, { endpoint: configured, sessionAuth: true });
      }
      return sendRuntimeJson(res, 200, { endpoint: configured, token: options.jobToken });
    }
    if (url.pathname === "/api/opportunities/source") {
      if (sessionGatedMode) {
        const session = await validateGatewaySession(options.agentEndpoint, options.agentToken, req.headers.cookie);
        if (!session) return sendRuntimeJson(res, 401, { error: "identity_required" });
      }
      await opportunitySource(req, res, () => sendRuntimeJson(res, 404, { error: "not_found" }));
      return;
    }
    if (url.pathname.startsWith("/api/network/")) {
      if (sessionGatedMode) {
        const session = await validateGatewaySession(options.agentEndpoint, options.agentToken, req.headers.cookie);
        if (!session) return sendRuntimeJson(res, 401, { error: "identity_required" });
        // Global egress/API-key mutations require owner/admin privilege in docker/OIDC/public mode.
        if (req.method === "PUT" && (url.pathname === "/api/network/settings" || url.pathname === "/api/network/amap-key") && !session.isAdmin) {
          return sendRuntimeJson(res, 403, { error: "admin_required" });
        }
      }
      let handled = true;
      await networkMiddleware(req, res, () => { handled = false; });
      if (handled) return;
      const locationResponse = await handleLocalLocationRoute(url.pathname, url.searchParams, req.method);
      if (locationResponse) {
        return sendRuntimeJson(res, locationResponse.status, locationResponse.body);
      }
    }
    if (!isDesktop && url.pathname === "/api/jd/extract") {
      if (sessionGatedMode) {
        const session = await validateGatewaySession(options.agentEndpoint, options.agentToken, req.headers.cookie);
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
      if (sessionGatedMode) {
        if (oidcCallback || (agent && isPublicIdentityBootstrap(req.method, url.pathname))) {
          return proxy(req, res, options.agentEndpoint, agentOrigin, options.agentToken, expectedAgentAuth, options.ollamaEndpoint, true);
        }
        const session = await validateGatewaySession(options.agentEndpoint, options.agentToken, req.headers.cookie);
        if (session) {
          // Validated session cookie: inject internal Bearer token server-side so raw tokens never touch the browser.
          // For job-service routes (!agent), unconditionally overwrite X-BetterMe-Owner with the validated session principal ID
          // to prevent owner spoofing and prevent omitting the header from colliding in "local".
          return proxy(
            req,
            res,
            agent ? options.agentEndpoint : options.jobEndpoint,
            agent ? agentOrigin : jobOrigin,
            agent ? options.agentToken : options.jobToken,
            agent ? expectedAgentAuth : expectedJobAuth,
            agent ? options.ollamaEndpoint : undefined,
            true,
            agent ? undefined : session.principal.id,
          );
        }
        // Only allow explicit internal Bearer auth for non-OIDC loopback health/service calls; reject all unauthenticated requests.
        if (!options.oidcEnabled && !hasNonLoopbackOrigin && tokenMatches(req, agent ? expectedAgentAuth : expectedJobAuth)) {
          return proxy(req, res, agent ? options.agentEndpoint : options.jobEndpoint, agent ? agentOrigin : jobOrigin, agent ? options.agentToken : options.jobToken, agent ? expectedAgentAuth : expectedJobAuth, agent ? options.ollamaEndpoint : undefined, false);
        }
        return sendRuntimeJson(res, 401, { error: "identity_required" });
      }
      return proxy(req, res, agent ? options.agentEndpoint : options.jobEndpoint, agent ? agentOrigin : jobOrigin, agent ? options.agentToken : options.jobToken, agent ? expectedAgentAuth : expectedJobAuth, agent ? options.ollamaEndpoint : undefined, oidcCallback);
    }
    if (url.pathname.startsWith("/api/") || url.pathname === "/api") return sendRuntimeJson(res, 501, { error: "host_browser_required", message: "此操作需要宿主机可交互的招聘浏览器。请使用本机 pnpm dev，或粘贴岗位原文；容器不会接管你的个人浏览器。" });
    if (!["GET", "HEAD"].includes(req.method ?? "")) return sendRuntimeJson(res, 405, { error: "method_not_allowed" });
    const pathname = decodeURIComponent(url.pathname);
    if (pathname.split("/").some(part => part.startsWith("."))) return sendRuntimeJson(res, 404, { error: "not_found" });
    const isImmutableAsset = HASHED_ASSET_RE.test(pathname);
    const cachedAsset = isImmutableAsset ? immutableAssetCache.get(pathname) : undefined;
    if (cachedAsset) {
      res.setHeader("Content-Type", cachedAsset.contentType);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      if (req.method === "HEAD") { res.end(); return; }
      createReadStream(cachedAsset.file).on("error", () => { immutableAssetCache.delete(pathname); res.destroy(); }).pipe(res);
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
    const contentType = mime[extname(file)] ?? "application/octet-stream";
    if (isImmutableAsset) {
      if (immutableAssetCache.size >= 1024) immutableAssetCache.clear();
      immutableAssetCache.set(pathname, { file, contentType });
    }
    res.setHeader("Content-Type", contentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", isImmutableAsset ? "public, max-age=31536000, immutable" : "no-store");
    if (req.method === "HEAD") { res.end(); return; }
    if (file === resolve(root, "index.html")) {
      const htmlStat = info ?? await stat(file);
      if (cachedIndexHtml && cachedIndexHtml.file === file && cachedIndexHtml.mtimeMs === htmlStat.mtimeMs && cachedIndexHtml.size === htmlStat.size) {
        res.end(cachedIndexHtml.html); return;
      }
      const rawHtml = await readFile(file, "utf8");
      const renderedHtml = rawHtml.replace("<head>", '<head><script src="/__better-me/runtime.js"></script>');
      cachedIndexHtml = { file, mtimeMs: htmlStat.mtimeMs, size: htmlStat.size, html: renderedHtml };
      res.end(renderedHtml); return;
    }
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  })().catch(() => { if (!res.headersSent) sendRuntimeJson(res, 500, { error: "request_failed" }); else res.destroy(); }); });
  let draining: Promise<void> | undefined;
  const drain = () => draining ??= (async () => {
    try { await options.onClose?.(); }
    finally { await networkRuntime.close(); }
  })();
  const close = server.close.bind(server);
  server.close = callback => close(error => {
    void drain().then(() => callback?.(error), () => callback?.(error ?? Error("gateway_shutdown_failed")));
  });
  return server;
}
