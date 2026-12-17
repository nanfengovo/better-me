import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MemorySaver } from "@langchain/langgraph";
import { SocialLoginCatalogSchema } from "@better-me/agent-contracts";
import { createAgentServer } from "../src/server.js";
import { ensureBuiltinOrConfiguredOidc, startBuiltinIdentityProvider } from "../src/identity/builtin-idp.js";

test("absent OIDC configuration stays local and does not create simulated providers or identity state", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-no-oidc-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const authMode of [undefined, "auto", "local", "unified"]) {
    const result = await ensureBuiltinOrConfiguredOidc({
      storageDir: path.join(directory, "builtin-idp"),
      primaryOrigin: "http://localhost:5173",
      authMode,
    });
    await result.builtinHandle?.close();
    assert.equal(Boolean(result.oidc), false);
    assert.equal(Boolean(result.builtinHandle), false);
  }
  assert.deepEqual(await readdir(directory), []);
});

test("explicit isolated OIDC fixture can exercise four synthetic social sign-ins without external Casdoor", async (t) => {
  const frontend = "http://localhost:5173";
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-builtin-idp-"));
  const { oidc, builtinHandle } = await ensureBuiltinOrConfiguredOidc({
    storageDir: path.join(directory, "builtin-idp"),
    primaryOrigin: frontend,
    enableBuiltinFixture: true,
  });
  assert.ok(oidc);
  assert.ok(builtinHandle);

  const server = createAgentServer({
    port: 0,
    host: "127.0.0.1",
    allowedOrigins: [frontend],
    authToken: "fixture",
    identityDirectory: path.join(directory, "identities"),
    checkpointer: new MemorySaver() as never,
    runtimeDefinitions: [],
    oidc,
  });

  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await builtinHandle.close();
    await rm(directory, { recursive: true, force: true });
  });

  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;

  const call = (route: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${origin}/api/v1/agent/identity/${route}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer fixture",
        Origin: frontend,
        "Content-Type": "application/json",
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "manual",
    });

  const catalogRes = await call("providers");
  assert.equal(catalogRes.status, 200);
  const catalog = SocialLoginCatalogSchema.parse(await catalogRes.json());
  assert.equal(catalog.service, "ready");
  assert.equal(catalog.unifiedLoginAvailable, true);
  assert.deepEqual(
    catalog.channels.map((ch) => [ch.id, ch.state]),
    [
      ["wechat", "available"],
      ["qq", "available"],
      ["github", "available"],
      ["google", "available"],
    ]
  );

  for (const provider of ["wechat", "qq", "github", "google"] as const) {
    const startRes = await call("oidc/start", { intent: "login", provider });
    assert.equal(startRes.status, 200);
    const { url } = (await startRes.json()) as { url: string };
    const browserCookie = startRes.headers.getSetCookie()[0]!.split(";")[0]!;
    const authPageRes = await fetch(url, { redirect: "manual" });
    assert.equal(authPageRes.status, 200);
    const idpSetCookie = authPageRes.headers
      .getSetCookie()
      .find((c) => c.startsWith("betterme_builtin_idp_browser="));
    assert.ok(idpSetCookie, "authorize must issue browser-bound cookie");
    assert.match(idpSetCookie, /Max-Age=\d+/i, "browser cookie must persist across restarts");
    const idpCookie = idpSetCookie.split(";")[0]!;
    const html = await authPageRes.text();
    assert.doesNotMatch(html, /微信安全登录|已开通/);
    const flowMatch = html.match(/name="flow"\s+value="([^"]+)"/);
    const csrfMatch = html.match(/name="csrf"\s+value="([^"]+)"/);
    assert.ok(flowMatch?.[1], `expected flow input in authorize page for ${provider}`);
    assert.ok(csrfMatch?.[1], `expected csrf input in authorize page for ${provider}`);

    // P0-1: state-changing GET /authorize/complete must be rejected with 405.
    const getRes: Response = await fetch(new URL(`/authorize/complete?flow=${encodeURIComponent(flowMatch[1])}`, builtinHandle.issuer), {
      method: "GET",
      headers: { Cookie: idpCookie },
      redirect: "manual",
    });
    assert.equal(getRes.status, 405);

    const completeRes: Response = await fetch(new URL("/authorize/complete", builtinHandle.issuer), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: idpCookie },
      body: new URLSearchParams({
        flow: flowMatch[1],
        csrf: csrfMatch[1],
        provider,
        handle: `${provider}_user_01`,
        displayName: `${provider.toUpperCase()} User`,
      }),
      redirect: "manual",
    });
    assert.equal(completeRes.status, 303);
    const redirectLocation = new URL(completeRes.headers.get("location")!);
    const callbackRes = await fetch(`${origin}${redirectLocation.pathname}${redirectLocation.search}`, {
      headers: { Cookie: browserCookie },
      redirect: "manual",
    });
    assert.equal(callbackRes.status, 303);
    const sessionCookie = callbackRes.headers
      .getSetCookie()
      .find((item) => item.startsWith("betterme_session="))!
      .split(";")[0]!;
    const sessionRes = await call("session", undefined, { Cookie: sessionCookie });
    const sessionJson = (await sessionRes.json()) as { principal: { id: string; displayName: string } | null };
    assert.ok(sessionJson.principal?.id);
  }
});

test("builtin IdP isolates saved profile cards per browser cookie, blocks cross-browser hijack, and caps body size", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-idp-iso-"));
  const handle = await startBuiltinIdentityProvider({
    storageDir: dir,
    callbackUrl: "http://127.0.0.1:5179/callback",
    port: 0,
  });
  t.after(async () => {
    await handle.close();
    await rm(dir, { recursive: true, force: true });
  });

  const startAuthorize = async (cookie?: string) => {
    const authUrl = new URL("/authorize", handle.issuer);
    authUrl.searchParams.set("client_id", handle.options.clientId);
    authUrl.searchParams.set("redirect_uri", handle.options.callbackUrl);
    authUrl.searchParams.set("state", "st-" + Math.random().toString(36).slice(2));
    authUrl.searchParams.set("nonce", "nc-" + Math.random().toString(36).slice(2));
    authUrl.searchParams.set("code_challenge", "abc123challenge");
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("provider_hint", "betterme-github");
    const res = await fetch(authUrl, { headers: cookie ? { Cookie: cookie } : {} });
    assert.equal(res.status, 200);
    const html = await res.text();
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith("betterme_builtin_idp_browser="))?.split(";")[0];
    const flow = html.match(/name="flow"\s+value="([^"]+)"/)?.[1];
    const csrf = html.match(/name="csrf"\s+value="([^"]+)"/)?.[1];
    assert.ok(flow);
    assert.ok(csrf);
    return { html, flow, csrf, cookie: setCookie ?? cookie! };
  };

  // Browser A completes login -> receives browser-bound cookie and saves profile
  const browserA1 = await startAuthorize();
  assert.ok(browserA1.cookie);
  const completeA = await fetch(new URL("/authorize/complete", handle.issuer), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: browserA1.cookie },
    body: new URLSearchParams({
      flow: browserA1.flow,
      csrf: browserA1.csrf,
      provider: "github",
      handle: "alice_gh",
      displayName: "Alice GH",
    }),
    redirect: "manual",
  });
  assert.equal(completeA.status, 303);

  // Browser A sees its own card on next authorize; Browser B does not see Alice's card
  const browserA2 = await startAuthorize(browserA1.cookie);
  assert.match(browserA2.html, /Alice GH/);
  const browserB = await startAuthorize();
  assert.doesNotMatch(browserB.html, /Alice GH/);

  // Browser B attempting to complete using Alice's handle/subject is blocked with 403
  const hijackRes = await fetch(new URL("/authorize/complete", handle.issuer), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: browserB.cookie },
    body: new URLSearchParams({
      flow: browserB.flow,
      csrf: browserB.csrf,
      provider: "github",
      handle: "alice_gh",
      displayName: "EvilHijack",
    }),
    redirect: "manual",
  });
  assert.equal(hijackRes.status, 403);

  // Oversized POST to /authorize/complete and /token returns 413
  const bigBody = "x=".repeat(40_000);
  const bigComplete = await fetch(new URL("/authorize/complete", handle.issuer), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: bigBody,
  });
  assert.equal(bigComplete.status, 413);
  const bigToken = await fetch(new URL("/token", handle.issuer), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: bigBody,
  });
  assert.equal(bigToken.status, 413);
});
