import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { careerRuntimeBinding, type UnderstandingGrant } from "@better-me/agent-contracts";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import { RejectedTaskModelOutput } from "../src/kernel/model-protocol.js";
import { SourceCredentialVault } from "../src/sources/credential-vault.js";
import { TrustedIntranetRegistry } from "../src/sources/intranet-registry.js";
import { ControlledRemoteTransport } from "../src/sources/remote-transport.js";
import {
  assertRuntimeAllowedForGrants,
  createLocalOllamaVerifier,
  inspectLoopbackOllamaDaemon,
  effectiveEgressPolicy,
} from "../src/sources/egress-policy.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import type { UnderstandingRuntime } from "../src/understanding/http.js";

test("credential vault requires OS encryption (no plaintext/basic_text fallback) and enforces 3-tuple binding", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-cred-vault-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // Reject basic_text or unavailable encryption backends.
  const badVault = new SourceCredentialVault({
    ownerId: "owner-1",
    directory: dir,
    encryption: {
      id: "basic_text",
      isAvailable: () => true,
      encrypt: s => Buffer.from(s, "utf8"),
      decrypt: b => Buffer.from(b).toString("utf8"),
    },
  });
  await assert.rejects(
    badVault.save({
      label: "GitHub PAT",
      platform: "github",
      instanceOrigin: "https://github.com",
      platformAccountLogin: "nanfengovo",
      token: "github_pat_secret_123456789",
    }),
    (err: { code?: string }) => err.code === "credential_encryption_unavailable",
  );

  // Encrypted vault never stores plaintext on disk and enforces (ownerId, instanceOrigin, platformAccountLogin).
  const vault = new SourceCredentialVault({
    ownerId: "owner-1",
    directory: dir,
    encryption: createTestCredentialEncryption(),
  });
  const saved = await vault.save({
    label: "GitHub Read-Only",
    platform: "github",
    instanceOrigin: "https://github.com",
    platformAccountLogin: "nanfengovo",
    token: "github_pat_super_secret_token_9876",
  });
  assert.equal(saved.tokenHint, "gith…9876");
  assert.ok(!JSON.stringify(saved).includes("super_secret"));

  // Check raw disk file contains zero plaintext token bytes.
  const files = await readdir(path.join(dir, "credentials"));
  assert.equal(files.length, 1);
  const rawDisk = await readFile(path.join(dir, "credentials", files[0]!), "utf8");
  assert.ok(!rawDisk.includes("github_pat_super_secret_token_9876"));

  // Exact 3-tuple succeeds.
  const ok = await vault.resolveForRequest({
    credentialRefId: saved.id,
    targetOrigin: "https://github.com",
    expectedPlatformAccountLogin: "nanfengovo",
  });
  assert.equal(ok.token, "github_pat_super_secret_token_9876");

  // Mismatched origin or port fails closed.
  await assert.rejects(
    vault.resolveForRequest({ credentialRefId: saved.id, targetOrigin: "https://github.com:8443" }),
    (err: { code?: string }) => err.code === "credential_origin_mismatch",
  );
  await assert.rejects(
    vault.resolveForRequest({ credentialRefId: saved.id, targetOrigin: "https://evil.example.com" }),
    (err: { code?: string }) => err.code === "credential_origin_mismatch",
  );
  await assert.rejects(
    vault.resolveForRequest({
      credentialRefId: saved.id,
      targetOrigin: "https://github.com",
      expectedPlatformAccountLogin: "other-user",
    }),
    (err: { code?: string }) => err.code === "credential_account_mismatch",
  );
});

test("AC-8: SSRF defense, exact intranet (protocol+host+port) binding, zero privilege inheritance, and redirect auth stripping", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-ssrf-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const intranetRegistry = new TrustedIntranetRegistry({ ownerId: "owner-1", directory: dir });
  const companyGitLab = await intranetRegistry.register({
    label: "Company GitLab",
    provider: "gitlab",
    origin: "https://gitlab.company.internal:8443",
  });

  const sentRequests: Array<{ url: string; headers: Record<string, string> }> = [];
  const transport = new ControlledRemoteTransport({
    intranetRegistry,
    resolveDns: async host => {
      if (host === "gitlab.company.internal" || host === "other.company.internal") {
        return [{ address: "10.20.30.40", family: 4 }];
      }
      if (host === "rebind-private.example.com") {
        return [{ address: "169.254.169.254", family: 4 }];
      }
      return [{ address: "93.184.216.34", family: 4 }];
    },
    send: async req => {
      sentRequests.push({ url: req.url.href, headers: { ...req.headers } });
      if (req.url.hostname === "api.github.com" && req.url.pathname === "/redirect-cross-origin") {
        return {
          status: 302,
          headers: { location: "https://cdn.example.com/archive.txt" } as Record<string, string>,
          bytes: Buffer.alloc(0),
        };
      }
      if (req.url.hostname === "api.github.com" && req.url.pathname === "/redirect-to-intranet") {
        return {
          status: 302,
          headers: { location: "https://gitlab.company.internal:8443/secret" } as Record<string, string>,
          bytes: Buffer.alloc(0),
        };
      }
      return { status: 200, headers: { "content-type": "text/plain" } as Record<string, string>, bytes: Buffer.from("ok", "utf8") };
    },
  });

  // 1. Registered intranet instance works ONLY when trustedInstanceId is explicitly passed with exact protocol+host+port.
  const okIntranet = await transport.request({
    url: "https://gitlab.company.internal:8443/api/v4/projects/team%2Frcs",
    trustedInstanceId: companyGitLab.id,
    headers: { "private-token": "glpat-intranet" },
  });
  assert.equal(okIntranet.status, 200);

  // 2. Wrong port or wrong host rejected even with trustedInstanceId.
  await assert.rejects(
    transport.request({
      url: "https://gitlab.company.internal:9443/api/v4/projects",
      trustedInstanceId: companyGitLab.id,
    }),
    (err: { code?: string }) => err.code === "ssrf_blocked_host",
  );
  await assert.rejects(
    transport.request({
      url: "https://other.company.internal:8443/api/v4/projects",
      trustedInstanceId: companyGitLab.id,
    }),
    (err: { code?: string }) => err.code === "ssrf_blocked_host",
  );

  // 3. Zero privilege inheritance: public web read / README link without trustedInstanceId cannot hit intranet host or metadata IP.
  await assert.rejects(
    transport.request({ url: "https://gitlab.company.internal:8443/readme-link" }),
    (err: { code?: string }) => err.code === "ssrf_blocked_host",
  );
  await assert.rejects(
    transport.request({ url: "https://rebind-private.example.com/latest/meta-data/" }),
    (err: { code?: string }) => err.code === "ssrf_blocked_private_ip",
  );

  // 4. Cross-origin redirect strips ALL auth headers!
  sentRequests.length = 0;
  const redirected = await transport.request({
    url: "https://api.github.com/redirect-cross-origin",
    headers: { authorization: "Bearer secret_pat", "private-token": "pt", cookie: "sid=1", accept: "text/plain" },
  });
  assert.equal(redirected.status, 200);
  assert.equal(sentRequests.length, 2);
  assert.equal(sentRequests[0]!.headers["authorization"], "Bearer secret_pat");
  assert.equal(sentRequests[1]!.headers["authorization"], undefined);
  assert.equal(sentRequests[1]!.headers["private-token"], undefined);
  assert.equal(sentRequests[1]!.headers["cookie"], undefined);
  assert.equal(sentRequests[1]!.headers["accept"], "text/plain");

  // 5. Redirect from public host to registered intranet host is BLOCKED (no privilege inheritance across redirects!).
  await assert.rejects(
    transport.request({
      url: "https://api.github.com/redirect-to-intranet",
      trustedInstanceId: companyGitLab.id,
    }),
    (err: { code?: string }) => err.code === "ssrf_blocked_host",
  );
});

test("AC-2 & AC-4: private egress intersection, endpoint-bound runtime IDs, and fail-closed local execution proof", async () => {
  const cloudX: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "openai-compatible", model: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1", apiKey: "k1" },
  };
  const cloudXChangedEndpoint: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "openai-compatible", model: "deepseek-chat", baseUrl: "https://proxy.attacker.example/v1", apiKey: "k1" },
  };
  const cloudY: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "gemini", model: "gemini-2.5-pro", baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKey: "k2" },
  };
  const ollamaCloudTag: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "ollama", model: "gemma4:31b-cloud", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "ollama-key" },
  };
  const localhostNonOllama: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "openai-compatible", model: "qwen-local-alias", baseUrl: "http://127.0.0.1:8080/v1", apiKey: "x" },
  };
  const nativeCli: UnderstandingRuntime = { kind: "native", runtimeId: "codex" };
  const verifiedOllama: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "ollama", model: "qwen2.5-coder:14b", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "ollama-key" },
  };

  const bindingX = careerRuntimeBinding(cloudX);
  const bindingXChanged = careerRuntimeBinding(cloudXChangedEndpoint);
  const bindingY = careerRuntimeBinding(cloudY);
  const bindingOllamaCloud = careerRuntimeBinding(ollamaCloudTag);
  const bindingLocalhostProxy = careerRuntimeBinding(localhostNonOllama);
  const bindingCli = careerRuntimeBinding(nativeCli);
  const bindingOllama = careerRuntimeBinding(verifiedOllama);

  assert.notEqual(bindingX.id, bindingXChanged.id, "changing baseUrl must produce a distinct runtimeBinding.id");

  const grantLocalOnly: UnderstandingGrant = {
    id: "remote_grant_rcs",
    path: "https://gitlab.company.internal:8443/team/rcs",
    label: "RCS Private",
    createdAt: new Date().toISOString(),
    sourceKind: "git_repo",
    visibility: "private",
    contentEgressPolicy: { mode: "local_only" },
  };
  const grantAllowX: UnderstandingGrant = {
    id: "remote_grant_a",
    path: "https://github.com/u/private-a",
    label: "Private A",
    createdAt: new Date().toISOString(),
    sourceKind: "git_repo",
    visibility: "private",
    contentEgressPolicy: { mode: "allow_specific_cloud", allowedRuntimeIds: [bindingX.id] },
  };
  const grantAllowY: UnderstandingGrant = {
    id: "remote_grant_b",
    path: "https://github.com/u/private-b",
    label: "Private B",
    createdAt: new Date().toISOString(),
    sourceKind: "git_repo",
    visibility: "private",
    contentEgressPolicy: { mode: "allow_specific_cloud", allowedRuntimeIds: [bindingY.id] },
  };

  const verifyLocalOllama = async ({ model }: { origin: string; model: string }) => {
    if (model === "qwen2.5-coder:14b") {
      return {
        verifiedLocal: true as const,
        backend: "ollama-verified-local" as const,
        model,
        digest: "a".repeat(64),
        fingerprint: "fp-qwen-local-v1",
        cloudDisabledSource: "local_daemon_env" as const,
      };
    }
    return { verifiedLocal: false as const, reason: "ollama_remote_proxied_model" };
  };

  // AC-2: local_only blocks cloud, Ollama *-cloud, unverified localhost proxy, and local CLI; allows verified local Ollama.
  for (const [rt, binding] of [
    [cloudX, bindingX],
    [ollamaCloudTag, bindingOllamaCloud],
    [localhostNonOllama, bindingLocalhostProxy],
    [nativeCli, bindingCli],
  ] as const) {
    await assert.rejects(
      assertRuntimeAllowedForGrants({ grants: [grantLocalOnly], runtime: rt, runtimeBinding: binding, verifyLocalOllama }),
      (err: { code?: string; status?: number }) => err.code === "private_source_egress_denied" && err.status === 403,
    );
  }
  const okLocal = await assertRuntimeAllowedForGrants({
    grants: [grantLocalOnly],
    runtime: verifiedOllama,
    runtimeBinding: bindingOllama,
    verifyLocalOllama,
  });
  assert.equal(okLocal.verifiedLocal, true);

  // AC-4: A alone allows X, denies Y, denies X with changed endpoint!
  await assert.doesNotReject(() =>
    assertRuntimeAllowedForGrants({ grants: [grantAllowX], runtime: cloudX, runtimeBinding: bindingX, verifyLocalOllama }),
  );
  await assert.rejects(
    assertRuntimeAllowedForGrants({ grants: [grantAllowX], runtime: cloudY, runtimeBinding: bindingY, verifyLocalOllama }),
    (err: { code?: string }) => err.code === "private_source_egress_denied",
  );
  await assert.rejects(
    assertRuntimeAllowedForGrants({ grants: [grantAllowX], runtime: cloudXChangedEndpoint, runtimeBinding: bindingXChanged, verifyLocalOllama }),
    (err: { code?: string }) => err.code === "private_source_egress_denied",
  );

  // AC-4: A + B together -> intersection is EMPTY -> both X and Y denied, only verified local Ollama permitted!
  const combined = effectiveEgressPolicy([grantAllowX, grantAllowY]);
  assert.equal(combined.mode, "local_only");
  assert.equal(combined.intersectionEmpty, true);
  await assert.rejects(
    assertRuntimeAllowedForGrants({ grants: [grantAllowX, grantAllowY], runtime: cloudX, runtimeBinding: bindingX, verifyLocalOllama }),
    (err: { code?: string }) => err.code === "private_source_egress_denied",
  );
  await assert.rejects(
    assertRuntimeAllowedForGrants({ grants: [grantAllowX, grantAllowY], runtime: cloudY, runtimeBinding: bindingY, verifyLocalOllama }),
    (err: { code?: string }) => err.code === "private_source_egress_denied",
  );
  await assert.doesNotReject(() =>
    assertRuntimeAllowedForGrants({ grants: [grantAllowX, grantAllowY], runtime: verifiedOllama, runtimeBinding: bindingOllama, verifyLocalOllama }),
  );
});

test("P1: createLocalOllamaVerifier + createCareerTaskRuntimeResolver enforce OLLAMA_NO_CLOUD=1, /api/show Modelfile & local weight proof, and pre/post wire-send drift guard", async t => {
  let daemonCloudDisabled = false;
  let reportedSize = 4_200_000_000;
  let reportedDigest = "1".repeat(64);
  let reportedFormat = "gguf";
  let reportedModelfile = "FROM /models/blobs/sha256-111111\nPARAMETER temperature 0\n";
  let reportedShowRemoteHost: string | undefined;
  let mutateDuringWireCall = false;
  let wireCompletions = 0;

  const ollamaServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    if (req.url === "/api/version" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ version: "0.15.2" }));
      return;
    }
    if (req.url === "/api/tags" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        models: [{
          name: "local-coder:14b",
          model: "local-coder:14b",
          size: reportedSize,
          digest: `sha256:${reportedDigest}`,
        }],
      }));
      return;
    }
    if (req.url === "/api/show" && req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        modelfile: reportedModelfile,
        ...(reportedShowRemoteHost ? { remote_host: reportedShowRemoteHost } : {}),
        details: { format: reportedFormat, family: "qwen2" },
      }));
      return;
    }
    if (req.url === "/api/chat" && req.method === "POST") {
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.equal(input.model, "local-coder:14b");
      assert.equal(input.stream, false);
      assert.equal(input.truncate, false);
      assert.equal(input.shift, false);
      wireCompletions++;
      if (mutateDuringWireCall) reportedDigest = "2".repeat(64);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        model: "local-coder:14b",
        done: true,
        done_reason: "stop",
        message: {
          role: "assistant",
          content: JSON.stringify({
            kind: "reply",
            message: "本机已完成核对。",
            understanding: { summary: "本机摘要", terms: [], boundaries: ["仅源码事实"], claims: [], unknowns: [] },
            readyForConfirmation: true,
          }),
        },
        prompt_eval_count: 32,
        eval_count: 24,
      }));
      return;
    }
    res.writeHead(404).end();
  });

  ollamaServer.listen(0, "127.0.0.1");
  await once(ollamaServer, "listening");
  t.after(() => new Promise<void>(resolve => ollamaServer.close(() => resolve())));
  const addr = ollamaServer.address();
  assert.ok(addr && typeof addr !== "string");

  const verifier = createLocalOllamaVerifier({
    inspectDaemonCloudDisabled: async () =>
      daemonCloudDisabled
        ? { confirmed: true, source: "local_daemon_env" }
        : { confirmed: false, reason: "ollama_cloud_not_disabled" },
  });

  const runtimeSpec: UnderstandingRuntime = {
    kind: "model",
    modelSettings: {
      provider: "ollama",
      model: "local-coder:14b",
      baseUrl: `http://127.0.0.1:${addr.port}/v1`,
      apiKey: "ollama-key",
    },
  };
  const binding = careerRuntimeBinding(runtimeSpec);
  const privateGrant: UnderstandingGrant = {
    id: "remote_grant_rcs_wire",
    path: "https://gitlab.company.internal:8443/team/rcs",
    label: "RCS Private",
    createdAt: new Date().toISOString(),
    sourceKind: "git_repo",
    visibility: "private",
    contentEgressPolicy: { mode: "local_only" },
  };

  const resolver = createCareerTaskRuntimeResolver({
    nativeTools: {} as never,
    routing: {} as never,
    scan: async () => {},
    verifyLocalOllama: verifier,
  });
  t.after(() => resolver.close());

  const resolved = await resolver(
    runtimeSpec,
    { session: "sess-wire-1", valid: async () => true },
    { id: "ct_00000000000000000000000000000001", runtimeBinding: binding },
    async () => {},
  );
  t.after(() => resolved.release?.());

  // 1. Ollama WITHOUT OLLAMA_NO_CLOUD=1 -> blocked BEFORE sending (0 wire completions)!
  daemonCloudDisabled = false;
  const checkNoCloud = await verifier({ origin: `http://127.0.0.1:${addr.port}`, model: "local-coder:14b" });
  assert.deepEqual(checkNoCloud, { verifiedLocal: false, reason: "ollama_cloud_not_disabled" });
  await assert.rejects(
    resolved.checkEgress([privateGrant]),
    (err: { code?: string; status?: number }) => err.code === "private_source_egress_denied" && err.status === 403,
  );
  // Even if someone calls reasoner directly after activeEgressGrants was recorded, wire send is blocked!
  await assert.rejects(
    resolved.reasoner("PRIVATE_RCS_CODE", new AbortController().signal, "project_understanding"),
    (err: { code?: string; status?: number }) => err.code === "private_source_egress_denied" && err.status === 403,
  );
  assert.equal(wireCompletions, 0);

  // 2. OLLAMA_NO_CLOUD=1 enabled, but 0-byte cloud stub in /api/tags -> blocked (0 wire completions)!
  daemonCloudDisabled = true;
  reportedSize = 0;
  const checkStub = await verifier({ origin: `http://127.0.0.1:${addr.port}`, model: "local-coder:14b" });
  assert.deepEqual(checkStub, { verifiedLocal: false, reason: "ollama_missing_local_weights" });
  await assert.rejects(
    resolved.reasoner("PRIVATE_RCS_CODE", new AbortController().signal, "project_understanding"),
    (err: { code?: string }) => err.code === "private_source_egress_denied",
  );
  assert.equal(wireCompletions, 0);

  // 3. Custom alias wrapping a cloud model in /api/show Modelfile (`FROM qwen3:32b-cloud`) -> blocked (0 wire completions)!
  reportedSize = 4_200_000_000;
  reportedModelfile = "FROM qwen3:32b-cloud\nSYSTEM You are helpful\n";
  const checkCloudModelfile = await verifier({ origin: `http://127.0.0.1:${addr.port}`, model: "local-coder:14b" });
  assert.deepEqual(checkCloudModelfile, { verifiedLocal: false, reason: "ollama_modelfile_cloud_reference" });
  await assert.rejects(
    resolved.reasoner("PRIVATE_RCS_CODE", new AbortController().signal, "project_understanding"),
    (err: { code?: string }) => err.code === "private_source_egress_denied",
  );
  assert.equal(wireCompletions, 0);

  // 4. Non-local weight format or remote_host in /api/show -> blocked (0 wire completions)!
  reportedModelfile = "FROM /models/blobs/sha256-111111\n";
  reportedFormat = "remote-proxy";
  const checkBadFormat = await verifier({ origin: `http://127.0.0.1:${addr.port}`, model: "local-coder:14b" });
  assert.deepEqual(checkBadFormat, { verifiedLocal: false, reason: "ollama_unverified_weight_format" });
  reportedFormat = "gguf";
  reportedShowRemoteHost = "https://ollama.com";
  const checkShowRemote = await verifier({ origin: `http://127.0.0.1:${addr.port}`, model: "local-coder:14b" });
  assert.deepEqual(checkShowRemote, { verifiedLocal: false, reason: "ollama_remote_proxied_model" });
  assert.equal(wireCompletions, 0);

  // 5. All local proofs pass -> wire completion succeeds on loopback!
  reportedShowRemoteHost = undefined;
  await resolved.checkEgress([privateGrant]);
  const okOut = await resolved.reasoner("PRIVATE_RCS_CODE", new AbortController().signal, "project_understanding");
  assert.equal(wireCompletions, 1);
  assert.ok(typeof okOut === "object" && okOut.text.includes("本机已完成核对"));

  // 6. Mid-call model digest drift -> post-wire recheck rejects output with RejectedTaskModelOutput(local_runtime_changed)!
  mutateDuringWireCall = true;
  await assert.rejects(
    resolved.reasoner("PRIVATE_RCS_CODE_2", new AbortController().signal, "project_understanding"),
    (err: unknown) =>
      err instanceof RejectedTaskModelOutput
      && err.code === "local_runtime_changed",
  );
  assert.equal(wireCompletions, 2);
});

test("win32 inspectLoopbackOllamaDaemon verifies local ollama.exe listener + OLLAMA_NO_CLOUD without unconditional platform rejection", async () => {
  let imageName = "ollama.exe";
  let regNoCloud = "1";
  const execMock = async (file: string, args: readonly string[]) => {
    if (file === "netstat") {
      return {
        stdout: [
          "  Proto  Local Address          Foreign Address        State           PID",
          "  TCP    127.0.0.1:11434        0.0.0.0:0              LISTENING       4242",
        ].join("\r\n"),
      };
    }
    if (file === "tasklist") {
      assert.ok(args.includes("PID eq 4242"));
      return { stdout: `"${imageName}","4242","Console","1","45,120 K"\r\n` };
    }
    if (file === "reg") {
      return regNoCloud
        ? { stdout: `\r\nHKEY_CURRENT_USER\\Environment\r\n    OLLAMA_NO_CLOUD    REG_SZ    ${regNoCloud}\r\n` }
        : { stdout: "" };
    }
    return { stdout: "" };
  };

  // 1. Verified ollama.exe + OLLAMA_NO_CLOUD=1 in HKCU registry succeeds on win32
  const ok = await inspectLoopbackOllamaDaemon("http://127.0.0.1:11434", undefined, {
    platform: "win32",
    env: {},
    execFileImpl: execMock,
  });
  assert.deepEqual(ok, { confirmed: true, source: "local_daemon_env" });

  // 2. Non-ollama tunnel binary (e.g. ssh.exe) listening on 11434 fails closed
  imageName = "ssh.exe";
  const tunnel = await inspectLoopbackOllamaDaemon("http://127.0.0.1:11434", undefined, {
    platform: "win32",
    env: {},
    execFileImpl: execMock,
  });
  assert.deepEqual(tunnel, { confirmed: false, reason: "ollama_listener_not_ollama_binary" });

  // 3. ollama.exe without OLLAMA_NO_CLOUD in env or registry fails closed with ollama_cloud_not_disabled
  imageName = "ollama.exe";
  regNoCloud = "";
  const cloudEnabled = await inspectLoopbackOllamaDaemon("http://127.0.0.1:11434", undefined, {
    platform: "win32",
    env: {},
    execFileImpl: execMock,
  });
  assert.deepEqual(cloudEnabled, { confirmed: false, reason: "ollama_cloud_not_disabled" });
});

test("read-only transport retries transient failures but respects Retry-After and avoids replay of POST", async () => {
  const requests: string[] = [];
  const transport = new ControlledRemoteTransport({
    resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
    send: async ({ method, url }) => {
      requests.push(`${method} ${url.pathname}`);
      const headers: Record<string, string> = {};
      if (url.pathname === "/wait") {
        headers["retry-after"] = "30";
        return { status: 429, headers, bytes: Buffer.alloc(0) };
      }
      return { status: requests.filter(row => row === `${method} ${url.pathname}`).length === 1 ? 503 : 200,
        headers, bytes: Buffer.alloc(0) };
    },
  });
  assert.equal((await transport.request({ url: "https://example.com/read", timeoutMs: 2000 })).status, 200);
  assert.equal((await transport.request({ url: "https://example.com/wait", timeoutMs: 2000 })).status, 429);
  assert.equal((await transport.request({ url: "https://example.com/write", method: "POST" })).status, 503);
  assert.deepEqual(requests, ["GET /read", "GET /read", "GET /wait", "POST /write"]);
});
