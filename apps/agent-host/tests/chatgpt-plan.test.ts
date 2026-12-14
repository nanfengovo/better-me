import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { ChatGptPlanService } from "../src/chatgpt/service.js";
import { ChatGptError } from "../src/chatgpt/errors.js";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import { chatGptProviderFixture } from "./fixtures/chatgpt-provider.js";

async function fixture(
  t: { after: (fn: () => Promise<void>) => void },
  timeoutMs?: number,
  extra?: { openSystemBrowser?: (url: string) => Promise<boolean> },
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chatgpt-test-"));
  const provider = await chatGptProviderFixture();
  const encryption = createTestCredentialEncryption();
  const service = new ChatGptPlanService({
    directory,
    fetch: provider.fetch,
    authorizationTimeoutMs: timeoutMs,
    credentialEncryption: encryption,
    openSystemBrowser: extra?.openSystemBrowser,
  });
  t.after(async () => { await service.dispose(); await rm(directory, { recursive: true, force: true }); });
  return { directory, provider, service, encryption };
}
const request = (profileId: string) => ({ profileId, model: "fixture-gpt", instructions: "Synthetic instructions", input: [{ role: "user" as const, content: "Synthetic question" }] });

test("OAuth validates PKCE, signed identity, encrypted v3 storage and scoped tokens without exposing credentials", async t => {
  const { directory, provider, service, encryption } = await fixture(t);
  assert.deepEqual((await service.state()).profiles, []); assert.equal(provider.calls.length, 0);
  const login = await provider.login(service); assert.equal(login.response.status, 200); assert.equal(login.state.attempt?.phase, "completed");
  const profile = login.state.profiles[0]!; assert.equal(profile.state, "connected");
  assert.equal(login.url.searchParams.get("client_id"), "dynamic_agent_client"); assert.equal(login.url.searchParams.get("agent_name_hint"), "BetterMe");
  assert.match(login.url.searchParams.get("ext_agent_host_id") ?? "", /^urn:uuid:/);
  assert.equal(login.url.searchParams.get("code_challenge_method"), "S256"); assert.ok(login.url.searchParams.get("code_challenge"));
  assert.ok(login.url.searchParams.get("scope")?.includes("chatgpt.tokens.use.direct"));
  const tokenCall = provider.calls.find(call => call.url.endsWith("/oauth/token"))!;
  const form = new URLSearchParams(String(tokenCall.init?.body)); assert.equal(form.get("client_id"), "oaiapp_fixture"); assert.ok(form.get("code_verifier")); assert.equal(form.get("redirect_uri"), login.url.searchParams.get("redirect_uri"));
  assert.doesNotMatch(JSON.stringify(login.state), /FICTIONAL_ACCESS|FICTIONAL_REFRESH|id_token|access_token|refresh_token/);
  const authPath = path.join(directory, "chatgpt-auth.json");
  if (process.platform !== "win32") { assert.equal((await stat(authPath)).mode & 0o777, 0o600); assert.equal((await stat(directory)).mode & 0o777, 0o700); }
  const rawOnDisk = await readFile(authPath, "utf8");
  assert.doesNotMatch(rawOnDisk, /FICTIONAL_ACCESS|FICTIONAL_REFRESH|person@example\.invalid/);
  const envelope = JSON.parse(rawOnDisk) as { version: number; provider: string; ciphertext: string };
  assert.equal(envelope.version, 3); assert.equal(envelope.provider, encryption.id);
  assert.equal((await service.models(profile.id))[0]?.slug, "fixture-gpt");
  const result = await service.respond(request(profile.id), new AbortController().signal); assert.equal(result.text, "Synthetic answer only");
  const wire = JSON.parse(String(provider.calls.find(call => call.url.endsWith("/responses"))!.init?.body));
  assert.equal(wire.store, false); assert.equal(wire.stream, true); assert.equal(wire.temperature, undefined); assert.equal(wire.max_output_tokens, undefined); assert.ok(Array.isArray(wire.input));
  assert.ok((await service.state()).profiles[0]?.lastCompletedAt);
  await service.signOut(profile.id);
  const returning = await provider.login(service, profile.id); assert.equal(returning.url.searchParams.get("client_id"), "oaiapp_fixture"); assert.equal(returning.url.searchParams.has("agent_name_hint"), false);
  assert.equal(returning.url.searchParams.get("ext_agent_host_id"), login.url.searchParams.get("ext_agent_host_id"));
  assert.equal(returning.url.searchParams.has("id_token_hint"), false);
  const storedEnvelope = JSON.parse(await readFile(authPath, "utf8")) as { ciphertext: string };
  const decrypted = JSON.parse(await encryption.decrypt(Buffer.from(storedEnvelope.ciphertext, "base64"))) as { profiles: unknown[] };
  assert.equal(decrypted.profiles.length, 1);
});

for (const invalid of ["state", "nonce", "signature", "audience", "subject", "client"] as const) test(`OAuth rejects ${invalid} mismatch without replacing an existing account`, async t => {
  const { provider, service } = await fixture(t); const initial = await provider.login(service); const id = initial.state.profiles[0]!.id;
  const launch = await service.startSignIn(id); const { callback, url } = await provider.prepare(launch.authorizationUrl);
  assert.equal(new URL(launch.authorizationUrl).hostname, "127.0.0.1");
  assert.equal(new URL(launch.authorizationUrl).search, "");
  assert.equal(url.origin, "https://auth.openai.com");
  assert.ok(url.searchParams.has("id_token_hint"));
  assert.equal((await fetch(launch.authorizationUrl, { redirect: "manual" })).status, 404);
  if (invalid === "state") callback.searchParams.set("state", "different");
  if (invalid === "nonce") provider.settings.nonce = "different";
  if (invalid === "signature") provider.settings.badSignature = true;
  if (invalid === "audience") provider.settings.audience = "oaiapp_wrong";
  if (invalid === "subject") provider.settings.subject = "another-person";
  if (invalid === "client") callback.searchParams.set("client_id", "oaiapp_wrong");
  const response = await fetch(callback); await response.text();
  if (invalid === "state") {
    assert.equal(response.status, 400);
    service.cancelSignIn(launch.attemptId);
  }
  const next = await provider.settle(service);
  assert.equal(next.profiles[0]?.id, id); assert.equal(next.profiles[0]?.state, "connected");
  if (invalid !== "state") assert.equal(next.attempt?.phase, "error");
  assert.equal(provider.authCount, invalid === "state" || invalid === "client" ? 1 : 2);
});

test("declined consent and explicit cancellation do not exchange a token or send inference", async t => {
  const { provider, service } = await fixture(t);
  const launch = await service.startSignIn(); const { callback } = await provider.prepare(launch.authorizationUrl); callback.searchParams.delete("code"); callback.searchParams.set("error", "access_denied");
  await (await fetch(callback)).text(); assert.equal((await provider.settle(service)).attempt?.phase, "cancelled"); assert.equal(provider.authCount, 0);
  const next = await service.startSignIn(); service.cancelSignIn(next.attemptId); assert.equal((await provider.settle(service)).attempt?.phase, "cancelled");
  assert.equal(provider.calls.filter(call => call.url.endsWith("/responses")).length, 0);
});

test("authorization wait expires without token exchange and can be explicitly restarted", { timeout: 5000 }, async t => {
  const { provider, service, encryption } = await fixture(t, 25);
  const launch = await service.startSignIn();
  for (let i = 0; i < 100 && (await service.state()).attempt?.phase !== "expired"; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await service.state()).attempt?.phase, "expired"); assert.equal(provider.authCount, 0);
  const restarted = await service.startSignIn();
  assert.notEqual(restarted.attemptId, launch.attemptId);

  // Cancellation publishes the terminal phase before the SDK finishes its
  // final storage read. Hold that read so shutdown must wait for the lock.
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.mock.method(encryption, "isAvailable", async () => {
    reading.resolve();
    await release.promise;
    return true;
  });
  let disposing: Promise<unknown> | undefined;
  try {
    service.cancelSignIn(restarted.attemptId);
    await reading.promise;
    let disposed = false;
    disposing = Promise.resolve(service.dispose()).then(() => { disposed = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(disposed, false, "storage must remain available until sign-in cancellation settles");
  } finally {
    release.resolve();
    await disposing;
  }
  assert.equal(provider.authCount, 0);
});

test("stopping an account response rejects late output without trying another model", async t => {
  const { provider, service } = await fixture(t); const login = await provider.login(service);
  provider.settings.responseDelayMs = 200;
  const controller = new AbortController(); const pending = service.respond(request(login.state.profiles[0]!.id), controller.signal);
  for (let i = 0; i < 100 && !provider.calls.some(call => call.url.endsWith("/responses")); i++) await new Promise(resolve => setTimeout(resolve, 2));
  controller.abort(); await assert.rejects(pending, /已停止/);
  assert.equal(provider.calls.filter(call => call.url.endsWith("/responses")).length, 1); assert.equal((await service.state()).profiles[0]?.lastCompletedAt, undefined);
});

test("missing plan scope keeps identity signed in but refuses model requests", async t => {
  const { provider, service } = await fixture(t); provider.settings.scopes = "openid profile email";
  const login = await provider.login(service); const profile = login.state.profiles[0]!; assert.equal(profile.state, "plan-disabled");
  await assert.rejects(service.respond(request(profile.id), new AbortController().signal), /尚未允许/);
  assert.equal(provider.calls.filter(call => call.url.includes("api.openai.com")).length, 0);
});

test("concurrent expiry refresh is serialized and tokens rotate together", async t => {
  const { directory, provider, service, encryption } = await fixture(t); provider.settings.expiresIn = 1;
  const login = await provider.login(service); provider.settings.expiresIn = 3600;
  const id = login.state.profiles[0]!.id;
  await Promise.all([service.models(id), service.models(id), service.models(id)]); assert.equal(provider.refreshCount, 1);
  const envelope = JSON.parse(await readFile(path.join(directory, "chatgpt-auth.json"), "utf8")) as { version: number; ciphertext: string };
  assert.equal(envelope.version, 3);
  const stored = JSON.parse(await encryption.decrypt(Buffer.from(envelope.ciphertext, "base64"))) as { profiles: Array<{ credentials: { accessToken: string; refreshToken: string } }> };
  assert.equal(stored.profiles[0]!.credentials.accessToken, "FICTIONAL_ACCESS_1"); assert.equal(stored.profiles[0]!.credentials.refreshToken, "FICTIONAL_REFRESH_1");
});

test("two local Hosts share one credential rotation and the saved grant survives reopening", { timeout: 8000 }, async t => {
  const { directory, provider, service, encryption } = await fixture(t);
  provider.settings.expiresIn = 1;
  const id = (await provider.login(service)).state.profiles[0]!.id;
  const fingerprint = await service.authorizationFingerprint(id);
  provider.settings.expiresIn = 3600;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const first = new ChatGptPlanService({ directory, fetch: async (url, init) => {
    if (String(url).endsWith("/oauth/token")) { entered.resolve(); await release.promise; }
    return provider.fetch(url, init);
  }, credentialEncryption: encryption });
  t.after(() => first.dispose());
  const second = new ChatGptPlanService({ directory, fetch: async (url, init) => {
    const token = new URLSearchParams(String(init?.body)).get("refresh_token");
    if (String(url).endsWith("/oauth/token") && token === "FICTIONAL_REFRESH_0") {
      return Response.json({ error: "refresh_token_reused" }, { status: 400 });
    }
    return provider.fetch(url, init);
  }, credentialEncryption: encryption });
  t.after(() => second.dispose());
  const firstCatalog = first.models(id);
  await Promise.race([entered.promise, firstCatalog]);
  const secondCatalog = second.models(id);
  const blockedRefresh = setTimeout(() => release.resolve(), 350);
  const outcomes = await Promise.allSettled([firstCatalog, secondCatalog]);
  clearTimeout(blockedRefresh);
  const catalogs = outcomes.map(outcome => {
    if (outcome.status === "rejected") throw outcome.reason;
    return outcome.value;
  });
  assert.deepEqual(catalogs.map(catalog => catalog[0]?.slug), ["fixture-gpt", "fixture-gpt"]);
  assert.equal(provider.refreshCount, 1);
  assert.equal(await second.authorizationFingerprint(id), fingerprint);

  const reopened = new ChatGptPlanService({ directory, fetch: provider.fetch, credentialEncryption: encryption });
  t.after(() => reopened.dispose());
  assert.equal((await reopened.state()).profiles[0]?.state, "connected");
  assert.equal((await reopened.models(id))[0]?.slug, "fixture-gpt");
  assert.equal(await reopened.authorizationFingerprint(id), fingerprint);
  assert.equal(provider.authCount, 1);
  assert.equal(provider.refreshCount, 1);
});

test("terminal refresh revocation requires reauth while transient failures preserve credentials", async t => {
  const { provider, service } = await fixture(t); provider.settings.expiresIn = 1;
  const login = await provider.login(service); const id = login.state.profiles[0]!.id;
  provider.settings.tokenError = "temporarily_unavailable"; await assert.rejects(service.models(id)); assert.equal((await service.state()).profiles[0]?.state, "connected");
  provider.settings.tokenError = "invalid_grant"; await assert.rejects(service.models(id)); assert.equal((await service.state()).profiles[0]?.state, "reauth-required");
});

test("a successful catalog check clears the previous auth issue without a new sign-in", async t => {
  const { provider, service } = await fixture(t);
  const id = (await provider.login(service)).state.profiles[0]!.id;
  provider.settings.responseStatus = 401;
  provider.settings.errorCode = "invalid_token";
  await assert.rejects(service.respond(request(id), new AbortController().signal));
  assert.equal((await service.state()).profiles[0]?.issue?.kind, "auth");
  assert.equal((await service.models(id))[0]?.slug, "fixture-gpt");
  assert.equal((await service.state()).profiles[0]?.issue, undefined);
  assert.equal(provider.authCount, 1);
});

for (const mode of ["http-limit", "stream-limit", "incomplete", "interrupted", "removed-model", "ineligible"] as const) test(`truthful ${mode} outcome never invokes a fallback`, async t => {
  const { provider, service } = await fixture(t); const login = await provider.login(service); const id = login.state.profiles[0]!.id;
  if (mode === "http-limit") { provider.settings.responseStatus = 429; provider.settings.errorCode = "subscription_sharing_usage_limit_exceeded"; }
  if (mode === "stream-limit") provider.settings.errorCode = "subscription_sharing_usage_limit_exceeded";
  if (mode === "ineligible") { provider.settings.responseStatus = 403; provider.settings.errorCode = "subscription_sharing_user_not_eligible"; }
  if (mode === "incomplete") provider.settings.incomplete = true;
  if (mode === "interrupted") provider.settings.noTerminal = true;
  if (mode === "removed-model") provider.settings.modelRemoved = true;
  await assert.rejects(service.respond(request(id), new AbortController().signal));
  const state = await service.state(); assert.equal(state.profiles[0]?.lastCompletedAt, undefined); assert.equal(state.automaticBillingFallback, false);
  assert.doesNotMatch(JSON.stringify(state), /NEVER_EXPOSE|FICTIONAL_ACCESS|FICTIONAL_REFRESH/);
  const count = provider.calls.filter(call => call.url.endsWith("/responses")).length;
  if (mode.includes("limit") || mode === "ineligible") { await assert.rejects(service.respond(request(id), new AbortController().signal)); assert.equal(provider.calls.filter(call => call.url.endsWith("/responses")).length, count); }
  assert.ok(provider.calls.every(call => !call.url.includes("chat/completions") && !call.url.includes("backend-api")));
});

test("sign out revokes refresh session, preserves registration, and reports remote revocation failure", async t => {
  const { provider, service } = await fixture(t); const login = await provider.login(service); const id = login.state.profiles[0]!.id;
  provider.settings.revokeFails = true; const result = await service.signOut(id); assert.equal(result.remoteRevoked, false);
  assert.equal((await service.state()).profiles[0]?.state, "signed-out");
  await assert.rejects(service.respond(request(id), new AbortController().signal), /登录授权/);
});

test("deleting an unfinished registration during exchange prevents a late callback from restoring it", async t => {
  const { directory, service, provider, encryption } = await fixture(t);
  const exchange = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const signInHost = new ChatGptPlanService({ directory, credentialEncryption: encryption, fetch: async (url, options) => {
    if (String(url).endsWith("/oauth/token")) { exchange.resolve(); await release.promise; }
    return provider.fetch(url, options);
  } });
  try {
    const signedIn = await provider.login(service);
    const active = signedIn.state.activeProfileId!;
    const adding = provider.login(signInHost);
    await exchange.promise;
    const pending = (await service.state()).profiles.find(item => item.pending)!;
    assert.ok(pending);
    assert.equal((await service.removeProfile(pending.id)).revocation, "no-local-session");
    release.resolve();
    const late = await adding;
    assert.equal(late.state.attempt?.issue?.code, "connection_changed");
    assert.deepEqual(late.state.profiles.map(item => item.id), [active]);
    assert.equal(late.state.activeProfileId, active);
    await service.signOut(active);
    assert.equal((await service.removeProfile(active)).revocation, "no-local-session");
    assert.deepEqual((await service.state()).profiles, []);
  } finally { release.resolve(); signInHost.dispose(); }
});

test("catalog admission errors retain their request ID and a subsequent successful lookup permits inference", async t => {
  const { provider, service } = await fixture(t);
  const id = (await provider.login(service)).state.activeProfileId!;
  provider.settings.catalogStatus = 403;
  await assert.rejects(service.models(id), error => error instanceof ChatGptError
    && error.issue.code === "catalog_denied" && error.issue.status === 403 && error.issue.requestId === "req_fixture");
  provider.settings.catalogStatus = 200;
  assert.equal((await service.models(id))[0]?.slug, "fixture-gpt");
  assert.equal((await service.respond(request(id), new AbortController().signal)).text, "Synthetic answer only");
});

test("a workspace denial returned to the callback preserves its actual code and request ID", async t => {
  const { provider, service } = await fixture(t);
  const launch = await service.startSignIn({ newProfile: true });
  const { callback } = await provider.prepare(launch.authorizationUrl);
  callback.searchParams.delete("code");
  callback.searchParams.set("error", "3p_login_workspace_scope_denied");
  callback.searchParams.set("request_id", "req_fixture_denied");
  await (await fetch(callback)).text();
  const state = await provider.settle(service);
  assert.equal(state.attempt?.issue?.code, "3p_login_workspace_scope_denied");
  assert.equal(state.attempt?.issue?.requestId, "req_fixture_denied");
  assert.equal(state.profiles.length, 0);
  assert.equal(provider.authCount, 0);
});

test("startSignIn({ openInSystemBrowser: true }) validates the minted URL, fails closed by default in test env, and invokes injected launcher", async t => {
  const defaultFx = await fixture(t);
  const noLauncher = await defaultFx.service.startSignIn({ newProfile: true, openInSystemBrowser: true });
  assert.equal(noLauncher.openedInSystemBrowser, false);
  defaultFx.service.cancelSignIn(noLauncher.attemptId);

  const opened: string[] = [];
  const injectedFx = await fixture(t, undefined, {
    openSystemBrowser: async url => {
      opened.push(url);
      return true;
    },
  });
  const first = await injectedFx.service.startSignIn({ newProfile: true, openInSystemBrowser: true });
  assert.equal(first.openedInSystemBrowser, true);
  assert.deepEqual(opened, [first.authorizationUrl]);
  assert.equal(new URL(first.authorizationUrl).hostname, "auth.openai.com");
  injectedFx.service.cancelSignIn(first.attemptId);

  const login = await injectedFx.provider.login(injectedFx.service);
  const existingId = login.state.profiles[0]!.id;
  const second = await injectedFx.service.startSignIn({ profileId: existingId, openInSystemBrowser: true });
  assert.notEqual(second.attemptId, first.attemptId);
  assert.notEqual(second.authorizationUrl, first.authorizationUrl);
  assert.equal(new URL(second.authorizationUrl).hostname, "127.0.0.1");
  assert.match(new URL(second.authorizationUrl).pathname, /^\/auth\/continue\/[A-Za-z0-9_-]{43}$/);
  assert.equal(second.openedInSystemBrowser, true);
  assert.deepEqual(opened, [first.authorizationUrl, second.authorizationUrl]);
  injectedFx.service.cancelSignIn(second.attemptId);
});
