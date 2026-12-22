import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { careerRuntimeBinding, type UnderstandingGrant } from "@better-me/agent-contracts";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import {
  ConfiguredOidcUnavailableError,
  ensureBuiltinOrConfiguredOidc,
  startBuiltinIdentityProvider,
} from "../src/identity/builtin-idp.js";
import { IdentityService } from "../src/identity/service.js";
import { createAgentServer } from "../src/server.js";
import { CompositeEvidenceBroker } from "../src/sources/composite-broker.js";
import { SourceCredentialVault } from "../src/sources/credential-vault.js";
import { EphemeralCloneManager } from "../src/sources/ephemeral-clone.js";
import { SnapshotStore } from "../src/sources/snapshot-store.js";
import { AccountSourceLibraryStore } from "../src/sources/library-store.js";
import {
  assertRuntimeAllowedForGrants,
  bindGrantsForTaskEgress,
  createTaskCloudEgressConsent,
  ONE_TIME_CLOUD_CONSENT_TTL_MS,
} from "../src/sources/egress-policy.js";
import { isForbiddenIntranetHostOrIp, TrustedIntranetRegistry } from "../src/sources/intranet-registry.js";
import { ControlledRemoteTransport } from "../src/sources/remote-transport.js";
import { createJsonHttpCloudAdapter, isLoopbackHost } from "../src/privacy/http-cloud.js";
import { createReviewedStdioTransport, reviewedStdioHash } from "../src/career-mcp/stdio.js";
import { buildSanitizedVorkEnv } from "../src/vork/service.js";
import { registerTestIdentity } from "./fixtures/identity.js";

test("P0-1: configured external OIDC fails closed instead of silently starting builtin IdP, and builtin IdP enforces CSRF, POST-only, persistent cookie, and server-minted random subjects", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-p01-"));

  // 1. Configured unreachable external OIDC MUST fail closed (never auto-failover to builtin IdP).
  await assert.rejects(
    ensureBuiltinOrConfiguredOidc({
      storageDir: path.join(dir, "builtin"),
      primaryOrigin: "http://127.0.0.1:5173",
      configuredOidc: {
        issuer: "http://127.0.0.1:19",
        clientId: "prod-client-id",
        clientSecret: "prod-client-secret",
        callbackUrl: "http://127.0.0.1:5173/api/v1/agent/identity/oidc/callback",
        allowLoopbackHttp: true,
      },
    }),
    (err: unknown) => err instanceof ConfiguredOidcUnavailableError,
  );

  // 2. Builtin IdP security invariants.
  const handle = await startBuiltinIdentityProvider({
    storageDir: path.join(dir, "idp"),
    callbackUrl: "http://127.0.0.1:5173/api/v1/agent/identity/oidc/callback",
    port: 0,
  });
  t.after(async () => { await handle.close(); await rm(dir, { recursive: true, force: true }); });

  const startAuth = async (cookie?: string) => {
    const authUrl = new URL("/authorize", handle.issuer);
    authUrl.searchParams.set("client_id", handle.options.clientId);
    authUrl.searchParams.set("redirect_uri", handle.options.callbackUrl);
    authUrl.searchParams.set("state", "st-" + Math.random().toString(36).slice(2));
    authUrl.searchParams.set("nonce", "nc-" + Math.random().toString(36).slice(2));
    authUrl.searchParams.set("code_challenge", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("provider_hint", "betterme-wechat");
    const res = await fetch(authUrl, { headers: cookie ? { Cookie: cookie } : {} });
    assert.equal(res.status, 200);
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith("betterme_builtin_idp_browser="));
    const html = await res.text();
    const flow = html.match(/name="flow"\s+value="([^"]+)"/)?.[1];
    const csrf = html.match(/name="csrf"\s+value="([^"]+)"/)?.[1];
    assert.ok(flow && csrf);
    return { html, flow, csrf, setCookie, cookie: setCookie ? setCookie.split(";")[0]! : cookie! };
  };

  const auth = await startAuth();
  assert.ok(auth.setCookie && /Max-Age=\d+/i.test(auth.setCookie), "browser token cookie must have Max-Age");
  assert.doesNotMatch(auth.html, /微信安全登录|QQ 安全登录|GitHub 安全登录|Google 安全登录|已开通/);

  // Account page must also avoid deceptive OAuth badges.
  const accountHtml = await (await fetch(new URL("/account", handle.issuer))).text();
  assert.doesNotMatch(accountHtml, /微信安全登录|已开通/);

  // GET /authorize/complete -> 405
  const getComplete = await fetch(
    new URL(`/authorize/complete?flow=${encodeURIComponent(auth.flow)}&csrf=${encodeURIComponent(auth.csrf)}`, handle.issuer),
    { method: "GET", headers: { Cookie: auth.cookie }, redirect: "manual" },
  );
  assert.equal(getComplete.status, 405);

  // Missing or wrong CSRF -> 403
  const badCsrf = await fetch(new URL("/authorize/complete", handle.issuer), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: auth.cookie },
    body: new URLSearchParams({ flow: auth.flow, csrf: "wrong-csrf", provider: "wechat", handle: "alice", displayName: "Alice" }),
    redirect: "manual",
  });
  assert.equal(badCsrf.status, 403);

  // Missing browser cookie -> 403
  const noCookie = await fetch(new URL("/authorize/complete", handle.issuer), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ flow: auth.flow, csrf: auth.csrf, provider: "wechat", handle: "alice", displayName: "Alice" }),
    redirect: "manual",
  });
  assert.equal(noCookie.status, 403);

  // Client-supplied `subject` MUST be ignored; server mints random `local:...` subject.
  const complete = await fetch(new URL("/authorize/complete", handle.issuer), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: auth.cookie },
    body: new URLSearchParams({
      flow: auth.flow,
      csrf: auth.csrf,
      provider: "wechat",
      subject: "forged-admin-subject",
      handle: "alice_local",
      displayName: "Alice Local",
    }),
    redirect: "manual",
  });
  assert.equal(complete.status, 303);
  const loc = new URL(complete.headers.get("location")!);
  const code = loc.searchParams.get("code");
  assert.ok(code);

  // Exchange code at /token using matching PKCE verifier.
  const tokenRes = await fetch(new URL("/token", handle.issuer), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: handle.options.callbackUrl,
      client_id: handle.options.clientId,
      client_secret: handle.options.clientSecret,
      code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    }),
  });
  assert.equal(tokenRes.status, 200);
  const tokenJson = (await tokenRes.json()) as { id_token: string };
  const payload = JSON.parse(Buffer.from(tokenJson.id_token.split(".")[1]!, "base64url").toString("utf8")) as { sub: string };
  assert.notEqual(payload.sub, "forged-admin-subject");
  assert.match(payload.sub, /^local:[A-Za-z0-9_-]{20,}$/);
});

test("IdentityService enforces pricing admin guard (owner-only global override) and evicts expired sessions cleanly", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-admin-pricing-"));

  // 1. Direct IdentityService isPricingAdmin + expired session eviction.
  let now = Date.parse("2026-11-27T00:00:00.000Z");
  const svc = new IdentityService(path.join(dir, "id-unit"), () => now);
  const adminReg = await svc.signIn({ username: "owner_one", password: "password-123456" }, true, "client-1");
  const memberReg = await svc.signIn({ username: "member_two", password: "password-123456" }, true, "client-2");
  assert.equal(await svc.isPricingAdmin(adminReg.principal.id, ""), true, "first registered owner is default admin");
  assert.equal(await svc.isPricingAdmin(memberReg.principal.id, ""), false, "second user is not admin by default");
  assert.equal(await svc.isPricingAdmin(memberReg.principal.id, memberReg.principal.id), true, "explicit BETTERME_ADMIN_OWNERS grants admin");

  // Expire initial session (> 30d TTL) and verify sign-in prunes expired sessions cleanly.
  now += 31 * 24 * 60 * 60_000;
  const fresh = await svc.signIn({ username: "owner_one", password: "password-123456" }, false, "client-1");
  assert.equal(await svc.authenticate(`betterme_session=${adminReg.token}`), undefined, "expired session is evicted");
  assert.equal((await svc.authenticate(`betterme_session=${fresh.token}`))?.id, adminReg.principal.id);

  // 2. HTTP pricing override rejects non-admin with 403 and emits X-BetterMe-Admin header on /identity/session.
  const server = createAgentServer({
    port: 0,
    host: "127.0.0.1",
    allowedOrigins: ["http://localhost:5173"],
    authToken: "pricing-guard-token",
    identityDirectory: path.join(dir, "id-http"),
    pricingSyncEnabled: false,
    checkpointer: new MemorySaver() as never,
    runtimeDefinitions: [],
  });
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const owner = await registerTestIdentity(baseUrl, "pricing-guard-token", "first_owner");
  const second = await registerTestIdentity(baseUrl, "pricing-guard-token", "second_member");

  const ownerSessionRes = await fetch(`${baseUrl}/api/v1/agent/identity/session`, {
    headers: { Authorization: "Bearer pricing-guard-token", ...owner.headers },
  });
  assert.equal(ownerSessionRes.headers.get("x-betterme-admin"), "1");
  const memberSessionRes = await fetch(`${baseUrl}/api/v1/agent/identity/session`, {
    headers: { Authorization: "Bearer pricing-guard-token", ...second.headers },
  });
  assert.equal(memberSessionRes.headers.get("x-betterme-admin"), null);

  const payload = JSON.stringify({
    provider: "openai",
    modelId: "gpt-4o-mini",
    inputPerMillionUsd: 0.15,
    outputPerMillionUsd: 0.6,
  });
  const denied = await fetch(`${baseUrl}/api/v1/agent/pricing/override`, {
    method: "PUT",
    headers: { Authorization: "Bearer pricing-guard-token", "Content-Type": "application/json", ...second.headers },
    body: payload,
  });
  assert.equal(denied.status, 403);
  assert.equal(((await denied.json()) as { error?: string }).error, "pricing_admin_required");

  const allowed = await fetch(`${baseUrl}/api/v1/agent/pricing/override`, {
    method: "PUT",
    headers: { Authorization: "Bearer pricing-guard-token", "Content-Type": "application/json", ...owner.headers },
    body: payload,
  });
  assert.equal(allowed.status, 200);
});

test("S8: CompositeEvidenceBroker, CloudNotesAdapter, and GitPlatformAdapter enforce grant scope, Notion ancestry, Yuque single-doc isolation, and Git subpath containment", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-s8-"));

  const rootPageId = "11111111111111111111111111111111";
  const childPageId = "22222222222222222222222222222222";
  const unrelatedPageId = "33333333333333333333333333333333";

  const intranetRegistry = new TrustedIntranetRegistry({ ownerId: "owner-s8", directory: path.join(dir, "sources") });
  const credentialVault = new SourceCredentialVault({
    ownerId: "owner-s8",
    directory: path.join(dir, "sources"),
    encryption: createTestCredentialEncryption(),
  });
  const transport = new ControlledRemoteTransport({
    intranetRegistry,
    resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
    send: async (req) => {
      if (req.url.hostname === "api.notion.com") {
        if (req.url.pathname === `/v1/pages/${childPageId}`) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            bytes: Buffer.from(JSON.stringify({ id: childPageId, parent: { type: "page_id", page_id: rootPageId }, properties: { title: { type: "title", title: [{ plain_text: "Child Doc" }] } } })),
          };
        }
        if (req.url.pathname === `/v1/pages/${unrelatedPageId}`) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            bytes: Buffer.from(JSON.stringify({ id: unrelatedPageId, parent: { type: "workspace", workspace: true }, properties: { title: { type: "title", title: [{ plain_text: "Secret Root Doc" }] } } })),
          };
        }
        if (req.url.pathname.startsWith("/v1/blocks/")) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            bytes: Buffer.from(JSON.stringify({ results: [{ id: "b1", type: "paragraph", paragraph: { rich_text: [{ plain_text: "Verified child body" }] } }], has_more: false })),
          };
        }
      }
      if (req.url.hostname === "api.github.com") {
        if (req.url.pathname.includes("/git/trees/")) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            bytes: Buffer.from(JSON.stringify({
              tree: [
                { path: "packages/core/index.ts", type: "blob", size: 24 },
                { path: "packages/core-evil/secret.ts", type: "blob", size: 24 },
                { path: "README.md", type: "blob", size: 24 },
              ],
            })),
          };
        }
        if (req.url.pathname === "/repos/acme/repo/contents/packages/core") {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            bytes: Buffer.from(JSON.stringify([
              { name: "index.ts", path: "packages/core/index.ts", type: "file" },
            ])),
          };
        }
        if (req.url.pathname.includes("/contents/packages/core/index.ts")) {
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            bytes: Buffer.from(JSON.stringify({
              type: "file",
              encoding: "base64",
              content: Buffer.from("export const ok = 1;\n").toString("base64"),
            })),
          };
        }
      }
      return { status: 404, headers: { "content-type": "application/json" }, bytes: Buffer.from("{}") };
    },
  });
  const snapshotStore = new SnapshotStore({ directory: path.join(dir, "snapshots") });
  const ephemeralClones = new EphemeralCloneManager({ directory: path.join(dir, "ephemeral"), transport });
  const broker = new CompositeEvidenceBroker({
    ownerId: "owner-s8",
    transport,
    credentialVault,
    intranetRegistry,
    snapshotStore,
    ephemeralClones,
  });
  t.after(async () => { await broker.dispose(); await rm(dir, { recursive: true, force: true }); });

  // 1. Notion ancestry enforcement via CompositeEvidenceBroker + CloudNotesAdapter.
  const notionCred = await credentialVault.save({
    label: "Notion Token",
    platform: "notion",
    instanceOrigin: "https://api.notion.com",
    platformAccountLogin: "notion-user",
    token: "secret_notion_tok_123456",
  });
  const notionGrant: UnderstandingGrant = {
    id: "grant-notion",
    path: `https://www.notion.so/Root-${rootPageId}`,
    label: "Notion Root",
    createdAt: new Date().toISOString(),
    sourceKind: "cloud_note",
    provider: "notion",
    visibility: "private",
    scope: { url: `https://www.notion.so/Root-${rootPageId}`, credentialRefId: notionCred.id },
    contentEgressPolicy: { mode: "local_only" },
  };
  const childRead = await broker.execute(notionGrant, { operation: "read", path: `pages/${childPageId}.md` });
  assert.match(childRead.evidence?.[0]?.excerpt ?? "", /Verified child body/);
  await assert.rejects(
    broker.execute(notionGrant, { operation: "read", path: `pages/${unrelatedPageId}.md` }),
    (err: { code?: string }) => err.code === "notion_page_out_of_scope" || err.code === "path_denied",
  );

  // 2. Yuque single-doc isolation rejects sibling doc paths centrally in CompositeEvidenceBroker.
  const yuqueGrant: UnderstandingGrant = {
    id: "grant-yuque",
    path: "https://www.yuque.com/team/book/doc-a",
    label: "Yuque Doc A",
    createdAt: new Date().toISOString(),
    sourceKind: "cloud_note",
    provider: "yuque",
    visibility: "private",
    scope: { url: "https://www.yuque.com/team/book/doc-a" },
    contentEgressPolicy: { mode: "local_only" },
  };
  await assert.rejects(
    broker.execute(yuqueGrant, { operation: "read", path: "docs/doc-b.md" }),
    (err: { code?: string }) => err.code === "path_denied",
  );

  // 3. Git subpath prefix containment in GitPlatformAdapter & CompositeEvidenceBroker.
  const gitGrant: UnderstandingGrant = {
    id: "grant-git-subpath",
    path: "https://github.com/acme/repo",
    label: "Core Subpath",
    createdAt: new Date().toISOString(),
    sourceKind: "git_repo",
    provider: "github",
    visibility: "public",
    scope: {
      url: "https://github.com/acme/repo",
      branch: "main",
      pinnedCommitSha: "b".repeat(40),
      subpath: "packages/core",
    },
    contentEgressPolicy: { mode: "local_only" },
  };

  const listed = await broker.execute(gitGrant, { operation: "list", path: "." });
  const listedPaths = (listed.entries ?? []).map((e) => e.path);
  assert.equal(listedPaths.some((p) => p.includes("core-evil")), false, "sibling prefix packages/core-evil must not appear");
  assert.equal(listedPaths.some((p) => p === "README.md"), false, "root files outside subpath must not appear");

  // Inside subpath succeeds.
  const okRead = await broker.execute(gitGrant, { operation: "read", path: "packages/core/index.ts" });
  assert.match(okRead.evidence?.[0]?.excerpt ?? "", /export const ok = 1/);

  // Escapes via sibling prefix, traversal, or root file outside subpath MUST fail closed in CompositeEvidenceBroker.
  for (const escaped of ["packages/core-evil/secret.ts", "../README.md", "packages/core/../core-evil/secret.ts", "README.md"]) {
    await assert.rejects(
      broker.execute(gitGrant, { operation: "read", path: escaped }),
      (err: { code?: string }) => err.code === "path_denied" || err.code === "path_traversal_denied",
      `expected ${escaped} to be rejected`,
    );
  }
});

test("S9: one-time cloud egress consent is stripped from Source Library, bound to (taskId, grantId) + TTL, and rejects stale authorizedAt over HTTP", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-s9-"));
  const checkpointer = SqliteSaver.fromConnString(path.join(dir, "cp.sqlite"));
  const server = createAgentServer({
    port: 0,
    host: "127.0.0.1",
    allowedOrigins: ["http://localhost:5173"],
    authToken: "s9-http-token",
    checkpointer,
    identityDirectory: path.join(dir, "id-s9"),
    pricingSyncEnabled: false,
    sourceTransportResolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
    sourceTransportSend: async () => ({
      status: 200,
      headers: { "content-type": "application/json" },
      bytes: Buffer.from(JSON.stringify({ default_branch: "main", private: true })),
    }),
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    checkpointer.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await once(server, "listening");

  const store = new AccountSourceLibraryStore({ ownerId: "owner-s9", directory: path.join(dir, "lib") });
  const saved = await store.save({
    label: "Private Repo",
    url: "https://github.com/acme/private-repo",
    sourceKind: "git_repo",
    provider: "github",
    visibility: "private",
    scope: { url: "https://github.com/acme/private-repo", branch: "main" },
    contentEgressPolicy: {
      mode: "allow_specific_cloud",
      allowedRuntimeIds: ["model:deepseek:https://api.deepseek.com/v1:deepseek-chat"],
      authorizedAt: new Date().toISOString(),
    },
  });
  assert.equal(saved.contentEgressPolicy?.mode, "local_only", "private library item must never persist allow_specific_cloud");

  // Direct updatePolicy to allow_specific_cloud on private item MUST fail with 422 library_cloud_consent_forbidden.
  await assert.rejects(
    store.updatePolicy(saved.id, {
      mode: "allow_specific_cloud",
      allowedRuntimeIds: ["model:deepseek:https://api.deepseek.com/v1:deepseek-chat"],
      authorizedAt: new Date().toISOString(),
    }),
    (err: { code?: string; status?: number }) => err.code === "library_cloud_consent_forbidden" && err.status === 422,
  );

  // Legacy on-disk library record containing allow_specific_cloud is downgraded to local_only on read.
  const libFile = path.join(dir, "lib", "source-library.json");
  await mkdir(path.dirname(libFile), { recursive: true });
  await writeFile(
    libFile,
    JSON.stringify({
      version: 1,
      ownerId: "owner-s9",
      items: [{ ...saved, contentEgressPolicy: { mode: "allow_specific_cloud", allowedRuntimeIds: ["rt-1"] } }],
    }),
  );
  const reloaded = await store.get(saved.id);
  assert.equal(reloaded?.contentEgressPolicy?.mode, "local_only", "legacy library cloud consent must be downgraded on read");

  // Task-bound consent: valid for same taskId before TTL, denied for different taskId or after TTL expiry.
  const cloudRt = {
    kind: "model" as const,
    modelSettings: { provider: "openai-compatible" as const, model: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1", apiKey: "k" },
  };
  const binding = careerRuntimeBinding(cloudRt);
  const t0 = Date.now();
  const grant: UnderstandingGrant = {
    id: "grant-private-1",
    path: "https://github.com/acme/private-repo",
    label: "Private Repo",
    createdAt: new Date(t0).toISOString(),
    sourceKind: "git_repo",
    visibility: "private",
    contentEgressPolicy: {
      mode: "allow_specific_cloud",
      allowedRuntimeIds: [binding.id],
      authorizedAt: new Date(t0).toISOString(),
    },
  };
  const consent = createTaskCloudEgressConsent({
    taskId: "task-A",
    grantId: grant.id,
    allowedRuntimeIds: [binding.id],
    now: t0,
  });

  // Same task before TTL -> allowed
  const boundSameTask = bindGrantsForTaskEgress("task-A", [grant], { [grant.id]: consent }, { now: t0 + 1_000 });
  await assert.doesNotReject(() =>
    assertRuntimeAllowedForGrants({ grants: boundSameTask, runtime: cloudRt, runtimeBinding: binding }),
  );

  // Different task -> downgraded to local_only and DENIED
  const boundOtherTask = bindGrantsForTaskEgress("task-B", [grant], { [grant.id]: consent }, { now: t0 + 1_000 });
  assert.equal(boundOtherTask[0]!.contentEgressPolicy?.mode, "local_only");
  await assert.rejects(
    assertRuntimeAllowedForGrants({ grants: boundOtherTask, runtime: cloudRt, runtimeBinding: binding }),
    (err: { code?: string }) => err.code === "private_source_egress_denied",
  );

  // Same task AFTER TTL -> downgraded and DENIED
  const expiredAt = t0 + ONE_TIME_CLOUD_CONSENT_TTL_MS + 1000;
  const boundExpired = bindGrantsForTaskEgress("task-A", [grant], { [grant.id]: consent }, { now: expiredAt });
  assert.equal(boundExpired[0]!.contentEgressPolicy?.mode, "local_only");
  await assert.rejects(
    assertRuntimeAllowedForGrants({ grants: boundExpired, runtime: cloudRt, runtimeBinding: binding }),
    (err: { code?: string }) => err.code === "private_source_egress_denied",
  );

  // HTTP POST /:id/project/grants rejects stale authorizedAt (> 5 min old) with 422 cloud_egress_consent_expired.
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const identity = await registerTestIdentity(baseUrl, "s9-http-token", "s9_user");
  const headers = { "Content-Type": "application/json", Authorization: "Bearer s9-http-token", ...identity.headers };

  const taskRes = await fetch(`${baseUrl}/api/v1/agent/tasks`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      kind: "project_understanding",
      workspaceKey: "ws-s9",
      objective: "Understand private repo",
      project: { projectKey: "p-s9", label: "Private", sourceText: "Private project" },
      consent: true,
      idempotencyKey: "s9-task-1",
    }),
  });
  assert.equal(taskRes.status, 201);
  const task = ((await taskRes.json()) as { task: { id: string; revision: number } }).task;

  const staleRes = await fetch(`${baseUrl}/api/v1/agent/tasks/${task.id}/project/grants`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      expectedRevision: task.revision,
      remote: {
        url: "https://github.com/acme/private-repo",
        branch: "main",
        visibility: "private",
        contentEgressPolicy: {
          mode: "allow_specific_cloud",
          allowedRuntimeIds: [binding.id],
          authorizedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
        },
      },
    }),
  });
  assert.equal(staleRes.status, 422);
  assert.equal(((await staleRes.json()) as { error?: string }).error, "cloud_egress_consent_expired");
});

test("S10: intranet registry, remote transport redirect handling, and http-cloud adapter block loopback/link-local/metadata SSRF", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-s10-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // 1. Intranet registry rejects loopback, link-local, metadata, unspecified; permits RFC1918.
  for (const forbidden of [
    "127.0.0.1",
    "127.0.0.2",
    "localhost",
    "sub.localhost",
    "169.254.169.254",
    "168.63.129.16",
    "100.100.100.200",
    "::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "metadata.google.internal",
  ]) {
    assert.equal(isForbiddenIntranetHostOrIp(forbidden), true, `${forbidden} must be blocked`);
  }
  assert.equal(isForbiddenIntranetHostOrIp("10.20.30.40"), false, "RFC1918 intranet host remains permitted");
  assert.equal(isForbiddenIntranetHostOrIp("gitlab.corp.internal"), false, "enterprise intranet hostname remains permitted");

  const registry = new TrustedIntranetRegistry({ ownerId: "owner-s10", directory: dir });
  for (const origin of [
    "https://127.0.0.1:8443",
    "https://localhost:8443",
    "https://169.254.169.254",
    "https://metadata.google.internal",
    "https://[::1]:8443",
  ]) {
    await assert.rejects(
      registry.register({ label: "Forbidden", provider: "gitlab", origin }),
      (err: { code?: string }) => err.code === "intranet_host_forbidden",
    );
  }
  const corp = await registry.register({ label: "Corp GitLab", provider: "gitlab", origin: "https://gitlab.corp.internal:8443" });

  // 2. ControlledRemoteTransport blocks DNS-rebound metadata IP even for registered intranet host,
  //    downgrades POST -> GET (dropping body) on 302, and blocks cross-origin 307 POST.
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  const transport = new ControlledRemoteTransport({
    intranetRegistry: registry,
    resolveDns: async (host) => {
      if (host === "gitlab.corp.internal") return [{ address: "169.254.169.254", family: 4 }];
      return [{ address: "93.184.216.34", family: 4 }];
    },
    send: async (req) => {
      calls.push({ method: req.method, url: req.url.href, body: req.body });
      if (req.url.pathname === "/post-302") {
        return { status: 302, headers: { location: "https://other.example.com/landed" } as Record<string, string>, bytes: Buffer.alloc(0) };
      }
      if (req.url.pathname === "/post-307") {
        return { status: 307, headers: { location: "https://other.example.com/replay" } as Record<string, string>, bytes: Buffer.alloc(0) };
      }
      return { status: 200, headers: { "content-type": "text/plain" } as Record<string, string>, bytes: Buffer.from("ok") };
    },
  });

  await assert.rejects(
    transport.request({ url: "https://gitlab.corp.internal:8443/api", trustedInstanceId: corp.id }),
    (err: { code?: string }) => err.code === "ssrf_blocked_private_ip",
  );

  const res302 = await transport.request({
    url: "https://api.example.com/post-302",
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer secret" },
    body: JSON.stringify({ secret: true }),
  });
  assert.equal(res302.status, 200);
  assert.equal(calls[1]?.method, "GET", "POST must downgrade to GET on 302 redirect");
  assert.equal(calls[1]?.body, undefined, "POST body must be dropped on 302 redirect");

  await assert.rejects(
    transport.request({
      url: "https://api.example.com/post-307",
      method: "POST",
      body: JSON.stringify({ secret: true }),
    }),
    (err: { code?: string }) => err.code === "cross_origin_post_redirect_blocked",
  );

  // 3. privacy/http-cloud.ts isLoopbackHost + SSRF guards.
  for (const lb of ["127.0.0.1", "127.0.0.2", "localhost", "api.localhost", "::1", "[::1]", "::ffff:127.0.0.1", "0:0:0:0:0:0:0:1"]) {
    assert.equal(isLoopbackHost(lb), true, `${lb} must be detected as loopback`);
  }
  assert.equal(isLoopbackHost("api.deepseek.com"), false);

  for (const badEndpoint of [
    "https://127.0.0.1/v1",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.5/v1",
    "https://metadata.google.internal/v1",
    "https://localhost/v1",
  ]) {
    assert.throws(
      () => createJsonHttpCloudAdapter({ recipientId: "test-cloud", model: "deepseek-chat", endpoint: badEndpoint }),
      /invalid_cloud_endpoint|SSRF|loopback|private|blocked|reserved/i,
    );
  }
});

test("S15 & S16: career-mcp/stdio rejects tmpdir across /var -> /private/var symlink, and Vork env drops host secrets", async () => {
  // S15: Valid ReviewedStdioSpec whose allowedReadPaths tries to mount os.tmpdir() (or /tmp)
  // MUST be rejected via realpath comparison on both sides (catches macOS /var -> /private/var).
  const nodeHash = createHash("sha256").update(await readFile(process.execPath)).digest("hex");
  const spec = {
    command: process.execPath,
    args: ["-v"],
    executableHash: nodeHash,
    artifacts: [{ path: process.execPath, hash: nodeHash }],
    allowedReadPaths: [os.tmpdir()],
  };
  await assert.rejects(
    createReviewedStdioTransport({ spec, approvedSpecHash: reviewedStdioHash(spec) }),
    /mcp_stdio_artifact_changed_or_scope_invalid/,
  );

  // S16: buildSanitizedVorkEnv strips sensitive process.env keys.
  const prevSecret = process.env.OPENAI_API_KEY;
  const prevToken = process.env.AGENT_HOST_TOKEN;
  const prevBetterMe = process.env.BETTERME_OIDC_CLIENT_SECRET;
  const prevAws = process.env.AWS_SECRET_ACCESS_KEY;
  process.env.OPENAI_API_KEY = "sk-must-not-leak";
  process.env.AGENT_HOST_TOKEN = "token-must-not-leak";
  process.env.BETTERME_OIDC_CLIENT_SECRET = "oidc-must-not-leak";
  process.env.AWS_SECRET_ACCESS_KEY = "aws-must-not-leak";
  try {
    const workDir = path.join(os.tmpdir(), "vork-sanitized-test");
    const env = buildSanitizedVorkEnv(workDir);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.AGENT_HOST_TOKEN, undefined);
    assert.equal(env.BETTERME_OIDC_CLIENT_SECRET, undefined);
    assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
    if (process.platform === "win32") {
      assert.equal(env.TMPDIR, undefined);
      assert.equal(env.TEMP, workDir);
      assert.equal(env.TMP, workDir);
      assert.equal(env.USERPROFILE, workDir);
    } else {
      assert.equal(env.TMPDIR, workDir);
    }
    assert.equal(env.HOME, workDir);
    assert.ok(env.PATH && env.PATH.length > 0);
  } finally {
    if (prevSecret === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevSecret;
    if (prevToken === undefined) delete process.env.AGENT_HOST_TOKEN; else process.env.AGENT_HOST_TOKEN = prevToken;
    if (prevBetterMe === undefined) delete process.env.BETTERME_OIDC_CLIENT_SECRET; else process.env.BETTERME_OIDC_CLIENT_SECRET = prevBetterMe;
    if (prevAws === undefined) delete process.env.AWS_SECRET_ACCESS_KEY; else process.env.AWS_SECRET_ACCESS_KEY = prevAws;
  }
});
