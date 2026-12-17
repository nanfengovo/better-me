import http from "node:http";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { exportJWK, generateKeyPair, importJWK, SignJWT, type JWK } from "jose";
import { SOCIAL_PROVIDERS } from "@better-me/agent-contracts";
import { OIDC_CALLBACK_PATH, type OidcOptions } from "./oidc.js";
import { privateDirectory, readPrivateJson, writePrivateJson } from "./private-json.js";

export interface BuiltinIdentityProfile {
  id: string;
  subject: string;
  provider: string;
  handle: string;
  displayName: string;
  browserTokenHash?: string;
  updatedAt: string;
}

interface PersistedBuiltinIdpState {
  version: 1;
  clientId: string;
  clientSecret: string;
  port?: number;
  publicJwk: JWK;
  privateJwk: JWK;
  profiles: BuiltinIdentityProfile[];
}

interface PendingAuthFlow {
  id: string;
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  providerHint: string;
  csrfToken: string;
  browserTokenHash: string;
  createdAt: number;
}

interface IssuedAuthCode {
  flow: PendingAuthFlow;
  subject: string;
  displayName: string;
  createdAt: number;
}

export class ConfiguredOidcUnavailableError extends Error {
  readonly code = "configured_oidc_unavailable";
  constructor(readonly issuer: string, message: string) {
    super(message);
    this.name = "ConfiguredOidcUnavailableError";
  }
}

const PRIMARY_PROVIDERS = SOCIAL_PROVIDERS.filter((provider) => provider.primary);

const CHANNEL_META: Record<string, { id: string; label: string; badge: string; accent: string; placeholderHandle: string; placeholderName: string; desc: string }> = {
  "betterme-wechat": {
    id: "wechat",
    label: "本机身份（微信标签）",
    badge: "BetterMe 本机模拟身份 · 非外部 OAuth",
    accent: "#1f5f4a",
    placeholderHandle: "local_wechat_profile",
    placeholderName: "本机成员",
    desc: "本机零配置身份会话（不会连接外部微信 OAuth）。服务端将为当前浏览器生成随机本地主体标识。",
  },
  "betterme-qq": {
    id: "qq",
    label: "本机身份（QQ 标签）",
    badge: "BetterMe 本机模拟身份 · 非外部 OAuth",
    accent: "#1f5f4a",
    placeholderHandle: "local_qq_profile",
    placeholderName: "本机成员",
    desc: "本机零配置身份会话（不会连接外部 QQ OAuth）。服务端将为当前浏览器生成随机本地主体标识。",
  },
  "betterme-github": {
    id: "github",
    label: "本机身份（GitHub 标签）",
    badge: "BetterMe 本机模拟身份 · 非外部 OAuth",
    accent: "#1f5f4a",
    placeholderHandle: "local_github_profile",
    placeholderName: "本机成员",
    desc: "本机零配置身份会话（不会连接外部 GitHub OAuth）。服务端将为当前浏览器生成随机本地主体标识。",
  },
  "betterme-google": {
    id: "google",
    label: "本机身份（Google 标签）",
    badge: "BetterMe 本机模拟身份 · 非外部 OAuth",
    accent: "#1f5f4a",
    placeholderHandle: "local_google_profile",
    placeholderName: "本机成员",
    desc: "本机零配置身份会话（不会连接外部 Google OAuth）。服务端将为当前浏览器生成随机本地主体标识。",
  },
  unified: {
    id: "unified",
    label: "BetterMe 本机统一身份",
    badge: "BetterMe 本机身份服务 · 仅限本机单用户",
    accent: "#1f5f4a",
    placeholderHandle: "betterme_member",
    placeholderName: "BetterMe 成员",
    desc: "本机零配置 OIDC 会话服务（RS256 + PKCE），仅用于当前设备本机开发/单用户使用；不替代外部 OIDC 身份提供商。",
  },
};

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const BROWSER_COOKIE_NAME = "betterme_builtin_idp_browser";
const BROWSER_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
const MAX_EPHEMERAL_ENTRIES = 256;
const EPHEMERAL_TTL_MS = 5 * 60_000;

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function parseBrowserTokenCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${BROWSER_COOKIE_NAME}=`)) continue;
    const value = trimmed.slice(BROWSER_COOKIE_NAME.length + 1).trim();
    if (/^[a-f0-9]{64}$/.test(value)) return value;
  }
  return undefined;
}

function hashBrowserToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function readBoundedBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let oversized = false;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > maxBytes) {
      oversized = true;
      continue;
    }
    chunks.push(buffer);
  }
  if (oversized) {
    throw Object.assign(new Error("request_body_too_large"), { status: 413 });
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function loadOrCreateIdpState(storageDir: string, preset?: { clientId?: string; clientSecret?: string }): Promise<{
  state: PersistedBuiltinIdpState;
  save: () => Promise<void>;
}> {
  await privateDirectory(storageDir);
  const filePath = path.join(storageDir, "builtin-idp-v1.json");
  let writeQueue: Promise<unknown> = Promise.resolve();
  const makeSave = (target: PersistedBuiltinIdpState) => () => {
    const run = writeQueue.then(() => writePrivateJson(filePath, target));
    writeQueue = run.catch(() => undefined);
    return run;
  };
  try {
    const raw = (await readPrivateJson(filePath)) as PersistedBuiltinIdpState | undefined;
    if (raw && raw.version === 1 && raw.publicJwk && raw.privateJwk) {
      if (preset?.clientId) raw.clientId = preset.clientId;
      if (preset?.clientSecret) raw.clientSecret = preset.clientSecret;
      if (Array.isArray(raw.profiles)) {
        for (const profile of raw.profiles) {
          if (!profile.id) profile.id = randomUUID();
        }
      } else {
        raw.profiles = [];
      }
      return { state: raw, save: makeSave(raw) };
    }
  } catch {
    // Generate fresh state below
  }

  const keys = await generateKeyPair("RS256", { extractable: true });
  const publicJwk: JWK = { ...(await exportJWK(keys.publicKey)), kid: "betterme-builtin-v1", alg: "RS256", use: "sig" };
  const privateJwk: JWK = { ...(await exportJWK(keys.privateKey)), kid: "betterme-builtin-v1", alg: "RS256", use: "sig" };
  const state: PersistedBuiltinIdpState = {
    version: 1,
    clientId: preset?.clientId ?? "betterme-builtin-client",
    clientSecret: preset?.clientSecret ?? randomBytes(24).toString("base64url"),
    publicJwk,
    privateJwk,
    profiles: [],
  };
  const save = makeSave(state);
  await save();
  return { state, save };
}

function renderAuthorizePage(params: {
  flow: PendingAuthFlow;
  profiles: BuiltinIdentityProfile[];
  callbackOrigin: string;
}): string {
  const meta = CHANNEL_META[params.flow.providerHint] ?? CHANNEL_META["unified"]!;
  const channelProfiles = params.profiles.filter((item) => item.provider === meta.id || meta.id === "unified");
  const defaultHandle = channelProfiles[0]?.handle ?? meta.placeholderHandle;
  const defaultName = channelProfiles[0]?.displayName ?? meta.placeholderName;

  const existingCards = channelProfiles.length > 0
    ? `<div class="saved-section">
        <div class="section-label">当前浏览器已保存的本地账号（点击继续）</div>
        <div class="saved-list">
          ${channelProfiles
            .map(
              (profile) => `
            <form method="POST" action="/authorize/complete" class="saved-card-form">
              <input type="hidden" name="flow" value="${escapeHtml(params.flow.id)}" />
              <input type="hidden" name="csrf" value="${escapeHtml(params.flow.csrfToken)}" />
              <input type="hidden" name="profileId" value="${escapeHtml(profile.id)}" />
              <input type="hidden" name="displayName" value="${escapeHtml(profile.displayName)}" />
              <input type="hidden" name="handle" value="${escapeHtml(profile.handle)}" />
              <input type="hidden" name="provider" value="${escapeHtml(profile.provider)}" />
              <button type="submit" class="saved-card">
                <span class="avatar">${escapeHtml(profile.displayName.slice(0, 1).toUpperCase())}</span>
                <span class="saved-info">
                  <strong>${escapeHtml(profile.displayName)}</strong>
                  <small>${escapeHtml(profile.handle)} · ${escapeHtml(profile.provider.toUpperCase())}</small>
                </span>
                <span class="saved-arrow">继续 →</span>
              </button>
            </form>`
            )
            .join("")}
        </div>
      </div>`
    : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(meta.label)} · BetterMe 统一身份认证</title>
  <style>
    :root {
      color-scheme: light;
      --accent: ${meta.accent};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: 20px;
      font-family: "Plus Jakarta Sans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      background: radial-gradient(circle at 20% 15%, rgba(31, 95, 74, 0.10), transparent 45%),
                  radial-gradient(circle at 80% 85%, rgba(18, 183, 245, 0.08), transparent 45%),
                  #f4f5f0;
      color: #161816;
    }
    .card {
      width: min(460px, 100%);
      background: #ffffff;
      border: 1px solid rgba(22, 24, 22, 0.1);
      border-radius: 22px;
      padding: 28px;
      box-shadow: 0 24px 60px rgba(15, 23, 20, 0.08);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 12px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: rgba(31, 95, 74, 0.08);
      color: var(--accent);
    }
    .badge-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--accent);
    }
    h1 {
      margin: 14px 0 6px;
      font-size: 22px;
      letter-spacing: -0.02em;
    }
    p.desc {
      margin: 0 0 18px;
      color: #5a605d;
      font-size: 13px;
      line-height: 1.55;
    }
    .section-label {
      font-size: 12px;
      font-weight: 600;
      color: #525855;
      margin-bottom: 8px;
    }
    .saved-section {
      margin-bottom: 18px;
      padding-bottom: 16px;
      border-bottom: 1px solid #e7e9e4;
    }
    .saved-list {
      display: grid;
      gap: 8px;
    }
    .saved-card-form { margin: 0; }
    .saved-card {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 14px;
      border-radius: 12px;
      border: 1px solid #dfe3dc;
      background: #f9faf7;
      cursor: pointer;
      text-align: left;
      font: inherit;
      transition: border-color 0.15s ease, transform 0.12s ease;
    }
    .saved-card:hover {
      border-color: var(--accent);
      transform: translateY(-1px);
    }
    .avatar {
      width: 34px;
      height: 34px;
      border-radius: 10px;
      background: var(--accent);
      color: #fff;
      display: grid;
      place-items: center;
      font-weight: 700;
      font-size: 14px;
      flex-shrink: 0;
    }
    .saved-info {
      display: grid;
      flex: 1;
      min-width: 0;
    }
    .saved-info strong {
      font-size: 13.5px;
      color: #161816;
    }
    .saved-info small {
      font-size: 11.5px;
      color: #6c726f;
    }
    .saved-arrow {
      font-size: 12px;
      font-weight: 600;
      color: var(--accent);
    }
    label {
      display: grid;
      gap: 6px;
      margin-bottom: 12px;
      font-size: 12.5px;
      font-weight: 600;
      color: #2f3431;
    }
    input[type="text"] {
      width: 100%;
      min-height: 40px;
      padding: 8px 12px;
      border: 1px solid #d5d9d2;
      border-radius: 10px;
      font: inherit;
      font-size: 13.5px;
      background: #fcfcfa;
    }
    input[type="text"]:focus {
      outline: 2px solid rgba(31, 95, 74, 0.22);
      border-color: var(--accent);
    }
    .actions {
      display: grid;
      gap: 8px;
      margin-top: 16px;
    }
    .btn-primary {
      min-height: 42px;
      border: 0;
      border-radius: 11px;
      background: var(--accent);
      color: #fff;
      font: inherit;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-cancel {
      display: inline-flex;
      justify-content: center;
      align-items: center;
      min-height: 36px;
      border-radius: 9px;
      color: #5f6662;
      text-decoration: none;
      font-size: 12.5px;
      font-weight: 500;
    }
    .btn-cancel:hover { background: #f1f3ee; }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge"><span class="badge-dot"></span>${escapeHtml(meta.badge)}</div>
    <h1>使用 ${escapeHtml(meta.label)} 登录 BetterMe</h1>
    <p class="desc">${escapeHtml(meta.desc)}</p>
    ${existingCards}
    <form method="POST" action="/authorize/complete">
      <input type="hidden" name="flow" value="${escapeHtml(params.flow.id)}" />
      <input type="hidden" name="csrf" value="${escapeHtml(params.flow.csrfToken)}" />
      <input type="hidden" name="provider" value="${escapeHtml(meta.id)}" />
      <label>
        <span>${escapeHtml(meta.label)} 本地标识</span>
        <input type="text" name="handle" required maxlength="80" value="${escapeHtml(defaultHandle)}" />
      </label>
      <label>
        <span>展示昵称</span>
        <input type="text" name="displayName" required maxlength="64" value="${escapeHtml(defaultName)}" />
      </label>
      <div class="actions">
        <button type="submit" class="btn-primary">确认本机登录 BetterMe →</button>
      </div>
    </form>
    <form method="POST" action="/authorize/complete" class="actions" style="margin-top:8px;">
      <input type="hidden" name="flow" value="${escapeHtml(params.flow.id)}" />
      <input type="hidden" name="csrf" value="${escapeHtml(params.flow.csrfToken)}" />
      <input type="hidden" name="cancel" value="1" />
      <button type="submit" class="btn-cancel" style="width:100%;border:0;background:transparent;cursor:pointer;font:inherit;">取消并返回 (${escapeHtml(params.callbackOrigin)})</button>
    </form>
  </main>
</body>
</html>`;
}

export interface BuiltinIdentityProviderHandle {
  issuer: string;
  options: OidcOptions;
  close: () => Promise<void>;
}

/**
 * Starts the built-in local-only zero-install OIDC broker in-process.
 * Supports RS256 signed JWTs, PKCE S256, state/nonce verification, server-generated random
 * subjects bound to a persistent browser cookie, and POST-only CSRF-protected completion.
 * Does NOT authenticate against external WeChat/QQ/GitHub/Google OAuth servers.
 */
export async function startBuiltinIdentityProvider(config: {
  storageDir: string;
  callbackUrl: string;
  host?: string;
  port?: number;
  clientId?: string;
  clientSecret?: string;
}): Promise<BuiltinIdentityProviderHandle> {
  const host = config.host ?? "127.0.0.1";
  const { state, save } = await loadOrCreateIdpState(config.storageDir, {
    clientId: config.clientId,
    clientSecret: config.clientSecret,
  });
  const preferredPort = config.port !== undefined ? config.port : (state.port ?? 18000);
  const privateKey = await importJWK(state.privateJwk, "RS256");
  const flows = new Map<string, PendingAuthFlow>();
  const codes = new Map<string, IssuedAuthCode>();
  let issuer = "";

  const pruneExpiredMaps = (now: number) => {
    for (const [id, flow] of flows) {
      if (now - flow.createdAt > EPHEMERAL_TTL_MS) flows.delete(id);
    }
    while (flows.size >= MAX_EPHEMERAL_ENTRIES) {
      const oldest = flows.keys().next().value;
      if (!oldest) break;
      flows.delete(oldest);
    }
    for (const [code, entry] of codes) {
      if (now - entry.createdAt > EPHEMERAL_TTL_MS) codes.delete(code);
    }
    while (codes.size >= MAX_EPHEMERAL_ENTRIES) {
      const oldest = codes.keys().next().value;
      if (!oldest) break;
      codes.delete(oldest);
    }
  };

  const issueCodeForFlow = async (
    flow: PendingAuthFlow,
    input: { profileId?: string; provider?: string; handle?: string; displayName?: string; browserTokenHash: string }
  ): Promise<{ query?: string; forbidden?: boolean }> => {
    const callerHash = input.browserTokenHash;
    let existingIdx = -1;
    let existing: BuiltinIdentityProfile | undefined;

    if (input.profileId) {
      existingIdx = state.profiles.findIndex((item) => item.id === input.profileId);
      existing = existingIdx >= 0 ? state.profiles[existingIdx] : undefined;
      if (!existing || !existing.browserTokenHash || existing.browserTokenHash !== callerHash) {
        return { forbidden: true };
      }
    }

    const provider = (existing?.provider || input.provider || CHANNEL_META[flow.providerHint]?.id || "unified").trim().toLowerCase();
    const handle = (existing?.handle || input.handle || CHANNEL_META[flow.providerHint]?.placeholderHandle || "betterme_user").trim();
    const displayName = (input.displayName || existing?.displayName || handle || "BetterMe User").trim();

    if (!existing) {
      existingIdx = state.profiles.findIndex(
        (item) => item.provider === provider && item.handle.toLowerCase() === handle.toLowerCase()
      );
      existing = existingIdx >= 0 ? state.profiles[existingIdx] : undefined;
      if (existing) {
        if (!existing.browserTokenHash || existing.browserTokenHash !== callerHash) {
          return { forbidden: true };
        }
      }
    }

    // Never accept client-supplied subject. Always reuse existing server-generated subject or mint a fresh random one.
    const subject = existing?.subject ?? `local:${randomBytes(18).toString("base64url")}`;
    const record: BuiltinIdentityProfile = {
      id: existing?.id ?? randomUUID(),
      subject,
      provider,
      handle,
      displayName,
      browserTokenHash: callerHash,
      updatedAt: new Date().toISOString(),
    };
    if (existingIdx >= 0) {
      state.profiles[existingIdx] = record;
    } else {
      state.profiles.unshift(record);
    }
    await save();

    const now = Date.now();
    pruneExpiredMaps(now);
    const code = randomUUID();
    codes.set(code, { flow, subject, displayName, createdAt: now });
    return { query: new URLSearchParams({ code, state: flow.state }).toString() };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer || `http://${host}:${preferredPort}`);
    res.setHeader("Cache-Control", "no-store");

    if (url.pathname === "/api/get-app-login" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (url.searchParams.get("clientId") !== state.clientId) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ status: "error", msg: "client_mismatch" }));
      }
      return res.end(
        JSON.stringify({
          status: "ok",
          data: {
            clientId: state.clientId,
            disableSignin: false,
            signinMethods: [{ name: "Password" }],
            providers: PRIMARY_PROVIDERS.map((provider) => ({
              name: `betterme-${provider.id}`,
              canSignIn: true,
              canSignUp: true,
              bindingRule: [],
              provider: {
                name: `betterme-${provider.id}`,
                category: "OAuth",
                type: provider.type,
                subType: provider.type === "WeChat" ? "Web" : "",
                clientId: `builtin-${provider.id}-client`,
                clientSecret: "***",
              },
            })),
          },
        })
      );
    }

    if (url.pathname === "/.well-known/openid-configuration" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_post"],
          code_challenge_methods_supported: ["S256"],
        })
      );
    }

    if (url.pathname === "/jwks" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify({ keys: [state.publicJwk] }));
    }

    if (url.pathname === "/authorize" && req.method === "GET") {
      const clientId = url.searchParams.get("client_id") ?? "";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const stateParam = url.searchParams.get("state") ?? "";
      const nonce = url.searchParams.get("nonce") ?? "";
      const codeChallenge = url.searchParams.get("code_challenge") ?? "";
      const codeChallengeMethod = url.searchParams.get("code_challenge_method") ?? "";
      const providerHint = url.searchParams.get("provider_hint") ?? "unified";

      if (
        clientId !== state.clientId ||
        redirectUri !== config.callbackUrl ||
        !stateParam ||
        !nonce ||
        !codeChallenge ||
        codeChallengeMethod !== "S256"
      ) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        return res.end(JSON.stringify({ error: "invalid_authorize_request" }));
      }

      let browserToken = parseBrowserTokenCookie(req.headers.cookie);
      if (!browserToken) {
        browserToken = randomBytes(32).toString("hex");
        res.setHeader(
          "Set-Cookie",
          `${BROWSER_COOKIE_NAME}=${browserToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${BROWSER_COOKIE_MAX_AGE_SECONDS}`
        );
      }
      const callerHash = hashBrowserToken(browserToken);

      const now = Date.now();
      pruneExpiredMaps(now);
      const flow: PendingAuthFlow = {
        id: randomUUID(),
        clientId,
        redirectUri,
        state: stateParam,
        nonce,
        codeChallenge,
        codeChallengeMethod,
        providerHint,
        csrfToken: randomBytes(32).toString("base64url"),
        browserTokenHash: callerHash,
        createdAt: now,
      };
      flows.set(flow.id, flow);

      const visibleProfiles = state.profiles.filter((item) => item.browserTokenHash === callerHash);

      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(
        renderAuthorizePage({
          flow,
          profiles: visibleProfiles,
          callbackOrigin: new URL(config.callbackUrl).origin,
        })
      );
    }

    if (url.pathname === "/authorize/complete") {
      if (req.method !== "POST") {
        res.statusCode = 405;
        res.setHeader("Allow", "POST");
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        return res.end(JSON.stringify({ error: "method_not_allowed" }));
      }
      let params: URLSearchParams;
      try {
        params = new URLSearchParams(await readBoundedBody(req, 64 * 1024));
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          res.statusCode = 413;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          return res.end(JSON.stringify({ error: "request_body_too_large" }));
        }
        throw err;
      }
      const flowId = params.get("flow") ?? "";
      const csrf = params.get("csrf") ?? "";
      const flow = flows.get(flowId);
      if (!flow || Date.now() - flow.createdAt > EPHEMERAL_TTL_MS) {
        flows.delete(flowId);
        res.statusCode = 400;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.end('<h1>授权会话已过期</h1><a href="/">返回重新发起</a>');
      }
      if (!csrf || !safeStringEqual(csrf, flow.csrfToken)) {
        res.statusCode = 403;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        return res.end(JSON.stringify({ error: "invalid_csrf_token" }));
      }
      const browserToken = parseBrowserTokenCookie(req.headers.cookie);
      const callerHash = browserToken ? hashBrowserToken(browserToken) : undefined;
      if (!callerHash || !safeStringEqual(callerHash, flow.browserTokenHash)) {
        res.statusCode = 403;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        return res.end(JSON.stringify({ error: "builtin_idp_browser_mismatch" }));
      }
      flows.delete(flowId);
      if (params.get("cancel") === "1") {
        const query = new URLSearchParams({ error: "access_denied", state: flow.state }).toString();
        res.writeHead(303, { Location: `${flow.redirectUri}?${query}` });
        return res.end();
      }
      // Explicitly ignore any client-supplied `subject` parameter.
      const issued = await issueCodeForFlow(flow, {
        profileId: params.get("profileId") ?? undefined,
        provider: params.get("provider") ?? undefined,
        handle: params.get("handle") ?? undefined,
        displayName: params.get("displayName") ?? undefined,
        browserTokenHash: callerHash,
      });
      if (issued.forbidden || !issued.query) {
        res.statusCode = 403;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        return res.end(JSON.stringify({ error: "builtin_idp_profile_forbidden" }));
      }
      res.writeHead(303, { Location: `${flow.redirectUri}?${issued.query}` });
      return res.end();
    }

    if (url.pathname === "/account" && req.method === "GET") {
      const origin = new URL(config.callbackUrl).origin;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>BetterMe 本机身份管理</title>
  <style>
    body { margin: 0; min-height: 100dvh; display: grid; place-items: center; font-family: system-ui, sans-serif; background: #f4f5f0; color: #161816; padding: 20px; }
    .card { width: min(460px, 100%); background: #fff; border: 1px solid rgba(22,24,22,0.1); border-radius: 20px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.06); }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 16px; color: #5a605d; font-size: 13.5px; line-height: 1.5; }
    .notice { padding: 12px 14px; border-radius: 10px; background: #f6f8f4; border: 1px solid #e1e5dd; font-size: 12.5px; color: #36403c; margin-bottom: 18px; line-height: 1.5; }
    a.btn { display: flex; justify-content: center; align-items: center; min-height: 40px; border-radius: 10px; background: #1f5f4a; color: #fff; text-decoration: none; font-weight: 600; font-size: 13.5px; }
  </style>
</head>
<body>
  <main class="card">
    <h1>BetterMe 本机身份服务</h1>
    <p>当前运行的是本机零配置身份会话服务，仅适用于单机开发或本地个人工作空间。</p>
    <div class="notice">本服务不连接外部第三方 OAuth 认证提供商。如需真实外部单点登录（OIDC），请显式配置外部 OIDC 提供商。</div>
    <a class="btn" href="${escapeHtml(origin)}">返回 BetterMe 工作空间 →</a>
  </main>
</body>
</html>`);
    }

    if (url.pathname === "/token" && req.method === "POST") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      let rawBody: string;
      try {
        rawBody = await readBoundedBody(req, 64 * 1024);
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          res.statusCode = 413;
          return res.end(JSON.stringify({ error: "request_body_too_large" }));
        }
        throw err;
      }
      const body = new URLSearchParams(rawBody);
      const code = body.get("code") ?? "";
      const entry = codes.get(code);
      codes.delete(code);
      const verifier = body.get("code_verifier") ?? "";
      const computedChallenge = createHash("sha256").update(verifier).digest("base64url");

      if (
        !entry ||
        Date.now() - entry.createdAt > 5 * 60_000 ||
        body.get("client_id") !== state.clientId ||
        body.get("client_secret") !== state.clientSecret ||
        body.get("redirect_uri") !== entry.flow.redirectUri ||
        computedChallenge !== entry.flow.codeChallenge
      ) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }

      const token = await new SignJWT({
        name: entry.displayName,
        nonce: entry.flow.nonce,
      })
        .setProtectedHeader({ alg: "RS256", kid: "betterme-builtin-v1" })
        .setIssuer(issuer)
        .setSubject(entry.subject)
        .setAudience(state.clientId)
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(privateKey);

      return res.end(
        JSON.stringify({
          token_type: "Bearer",
          access_token: randomBytes(18).toString("base64url"),
          id_token: token,
        })
      );
    }

    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "not_found" }));
  });

  const listenOn = async (portToTry: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        const addr = server.address();
        if (!addr || typeof addr === "string") reject(new Error("builtin_idp_invalid_address"));
        else resolve(addr.port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(portToTry, host);
    });

  let boundPort: number;
  try {
    boundPort = await listenOn(preferredPort);
  } catch {
    boundPort = await listenOn(0);
  }
  if (config.port === undefined && state.port !== boundPort) {
    state.port = boundPort;
    await save();
  }
  issuer = `http://${host}:${boundPort}`;

  const options: OidcOptions = {
    issuer,
    clientId: state.clientId,
    clientSecret: state.clientSecret,
    callbackUrl: config.callbackUrl,
    allowLoopbackHttp: true,
  };

  return {
    issuer,
    options,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function isExternalOidcReachable(oidc: OidcOptions): Promise<boolean> {
  try {
    const discoveryRes = await fetch(new URL("/.well-known/openid-configuration", oidc.issuer), {
      signal: AbortSignal.timeout(1200),
      redirect: "error",
    });
    if (!discoveryRes.ok) {
      await discoveryRes.body?.cancel().catch(() => {});
      return false;
    }
    const doc = (await discoveryRes.json()) as { issuer?: unknown };
    return typeof doc?.issuer === "string" && doc.issuer.length > 0;
  } catch {
    return false;
  }
}

/**
 * Resolves OIDC configuration safely:
 * - When an external OIDC IdP is explicitly configured, NEVER auto-failover to the builtin
 *   passwordless IdP (fails closed with ConfiguredOidcUnavailableError if unreachable).
 * - Missing configuration means local accounts only. The synthetic broker is opt-in
 *   for isolated test harnesses and cannot be switched on by a deployment setting.
 */
export async function ensureBuiltinOrConfiguredOidc(params: {
  storageDir: string;
  primaryOrigin: string;
  configuredOidc?: OidcOptions;
  authMode?: string;
  hasExplicitIssue?: boolean;
  enableBuiltinFixture?: true;
}): Promise<{ oidc?: OidcOptions; builtinHandle?: BuiltinIdentityProviderHandle }> {
  if (params.authMode === "local" || params.hasExplicitIssue) {
    return { oidc: params.configuredOidc };
  }

  if (params.configuredOidc) {
    if (await isExternalOidcReachable(params.configuredOidc)) {
      return { oidc: params.configuredOidc };
    }
    throw new ConfiguredOidcUnavailableError(
      params.configuredOidc.issuer,
      `Configured external OIDC provider at ${params.configuredOidc.issuer} is unreachable; refusing to auto-failover to the builtin passwordless IdP.`
    );
  }

  if (params.enableBuiltinFixture !== true) return {};
  const callbackUrl = `${params.primaryOrigin.replace(/\/$/, "")}${OIDC_CALLBACK_PATH}`;
  const handle = await startBuiltinIdentityProvider({
    storageDir: params.storageDir,
    callbackUrl,
    host: "127.0.0.1",
    port: 0,
  });
  return { oidc: handle.options, builtinHandle: handle };
}
