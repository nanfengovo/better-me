import type http from "node:http";
import { OIDC_CALLBACK_PATH, type OidcService } from "./oidc.js";
import type { IdentityService, Principal } from "./service.js";
import { unconfiguredSocialLogin } from "./social-login.js";

export async function handlePublicOidcCallback(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  url: URL,
  oidc: OidcService | undefined,
  identities: IdentityService,
  invalidateCapabilitySession: (cookie: string | undefined) => Promise<void>,
): Promise<boolean> {
  if (req.method !== "GET" || pathname !== OIDC_CALLBACK_PATH || !oidc) return false;
  try {
    const result = await oidc.complete(url.search, req.headers.cookie);
    if ("token" in result) {
      await invalidateCapabilitySession(req.headers.cookie);
      res.setHeader("Set-Cookie", identities.cookie(result.token, new URL(oidc.options.callbackUrl).protocol === "https:"));
    }
    res.writeHead(303, { Location: result.redirect, "Referrer-Policy": "no-referrer" });
    res.end();
  } catch {
    res.writeHead(400, { "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer" });
    res.end('<h1>统一登录未完成</h1><p>登录已过期、被取消或未通过验证。没有切换账号，也没有移动资料。</p><a href="/">返回 BetterMe，重新发起登录或关联</a>');
  }
  return true;
}

export async function handlePublicIdentityRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  url: URL,
  origin: string,
  allowedOrigins: readonly string[],
  identities: IdentityService,
  oidc: OidcService | undefined,
  principal: Principal | null,
  invalidateCapabilitySession: (cookie: string | undefined) => Promise<void>,
  readBody: (req: http.IncomingMessage) => Promise<unknown>,
  sendJson: (res: http.ServerResponse, status: number, body: unknown) => void,
): Promise<boolean> {
  if (req.method === "POST" && ["/api/v1/agent/identity/register", "/api/v1/agent/identity/sign-in"].includes(pathname)) {
    oidc?.cancel(req.headers.cookie);
    const result = await identities.signIn(await readBody(req), pathname.endsWith("/register"), req.socket.remoteAddress ?? "local");
    await invalidateCapabilitySession(req.headers.cookie);
    sendJson(
      (() => {
        res.setHeader("Set-Cookie", identities.cookie(result.token, Boolean(origin && new URL(origin).protocol === "https:")));
        return res;
      })(),
      200,
      { principal: result.principal, expiresAt: result.expiresAt },
    );
    return true;
  }
  if (req.method === "GET" && pathname === "/api/v1/agent/identity/providers") {
    sendJson(
      res,
      200,
      oidc ? await oidc.social.list(req.headers["user-agent"], url.searchParams.get("refresh") === "1") : unconfiguredSocialLogin(),
    );
    return true;
  }
  if (req.method === "GET" && pathname === "/api/v1/agent/identity/session") {
    if (principal && await identities.isPricingAdmin(principal.id, process.env["BETTERME_ADMIN_OWNERS"])) {
      res.setHeader("X-BetterMe-Admin", "1");
    }
    sendJson(res, 200, { principal: principal ?? null });
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/identity/oidc/start") {
    if (!oidc) {
      sendJson(res, 503, { error: "oidc_not_configured" });
      return true;
    }
    const callbackOrigin = new URL(oidc.options.callbackUrl).origin;
    const isAllowedOrigin =
      origin === callbackOrigin ||
      (origin && allowedOrigins.includes(origin)) ||
      (origin && ["http://127.0.0.1:5173", "http://localhost:5173"].includes(origin));
    if (!isAllowedOrigin) {
      sendJson(res, 403, { error: "origin_rejected" });
      return true;
    }
    const result = await oidc.start(
      await readBody(req),
      req.headers.cookie,
      req.headers["x-betterme-owner"] as string | undefined,
      req.socket.remoteAddress ?? "local",
      req.headers["user-agent"],
    );
    res.setHeader("Set-Cookie", result.cookie);
    sendJson(res, 200, { url: result.url });
    return true;
  }
  return false;
}

export async function handleAuthenticatedIdentityRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  principal: Principal,
  identities: IdentityService,
  oidc: OidcService | undefined,
  ownerStreams: Map<string, Set<http.ServerResponse>>,
  invalidateCapabilitySession: (cookie: string | undefined) => Promise<void>,
  sendJson: (res: http.ServerResponse, status: number, body: unknown) => void,
): Promise<boolean> {
  if (req.method === "GET" && pathname === "/api/v1/agent/identity/account") {
    sendJson(res, 200, await identities.loginMethods(req.headers.cookie, principal.id, oidc?.options.issuer));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/identity/sign-out") {
    oidc?.cancel(req.headers.cookie);
    await invalidateCapabilitySession(req.headers.cookie);
    await identities.signOut(req.headers.cookie);
    res.setHeader("Set-Cookie", identities.clearCookie());
    for (const stream of ownerStreams.get(principal.id) ?? []) stream.end();
    sendJson(res, 200, { signedOut: true });
    return true;
  }
  return false;
}
