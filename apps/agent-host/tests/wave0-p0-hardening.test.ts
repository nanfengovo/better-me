import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { careerRuntimeBinding } from "@better-me/agent-contracts";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import {
  AntigravityAcpService,
  antigravityOwnerProfileRelDir,
} from "../src/antigravity/service.js";
import {
  buildSafeCuaSubprocessEnv,
  CuaDriverError,
  CuaDriverService,
} from "../src/cua-driver/service.js";
import type { DeviceMirrorService } from "../src/device-mirror/index.js";
import { HardwareLeaseError, HostHardwareLeaseManager } from "../src/hardware/lease-manager.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { createPhoneNavigator, createPhoneUseService } from "../src/phone-use/index.js";
import type { PhoneDriver } from "../src/phone-use/driver.js";
import { buildSafeRunSubprocessEnv } from "../src/runs/run-manager.js";
import { createAgentServer } from "../src/server.js";
import { CompositeEvidenceBroker } from "../src/sources/composite-broker.js";
import { SourceCredentialVault } from "../src/sources/credential-vault.js";
import { assertRuntimeAllowedForGrants } from "../src/sources/egress-policy.js";
import { EphemeralCloneManager } from "../src/sources/ephemeral-clone.js";
import { TrustedIntranetRegistry } from "../src/sources/intranet-registry.js";
import { ControlledRemoteTransport } from "../src/sources/remote-transport.js";
import { SnapshotStore } from "../src/sources/snapshot-store.js";

describe("Phase 0 Track 2 P0 Security, Multi-Tenant Hardware Lease & Kernel Regressions", () => {
  it("scrubs AGENT_HOST_TOKEN and host API secrets from CUA and RunManager subprocess environments", () => {
    const pollutedEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin",
      HOME: "/tmp/synthetic-home",
      TMPDIR: "/tmp",
      AGENT_HOST_TOKEN: "super-secret-host-bearer-token",
      OPENAI_API_KEY: "sk-live-secret",
      GEMINI_API_KEY: "AIzaSy-secret",
      AWS_SECRET_ACCESS_KEY: "aws-secret",
      SOURCE_VAULT_KEY: "vault-master-key",
    };

    const cuaEnv = buildSafeCuaSubprocessEnv(pollutedEnv);
    assert.equal(cuaEnv.PATH, "/usr/bin:/bin");
    assert.equal(cuaEnv.HOME, "/tmp/synthetic-home");
    assert.equal(cuaEnv.AGENT_HOST_TOKEN, undefined);
    assert.equal(cuaEnv.OPENAI_API_KEY, undefined);
    assert.equal(cuaEnv.GEMINI_API_KEY, undefined);
    assert.equal(cuaEnv.AWS_SECRET_ACCESS_KEY, undefined);
    assert.equal(cuaEnv.SOURCE_VAULT_KEY, undefined);

    const runEnv = buildSafeRunSubprocessEnv(
      pollutedEnv,
      { CUSTOM_ADAPTER_FLAG: "1", AGENT_HOST_TOKEN: "attempted-override" },
      "run_synthetic_01",
    );
    assert.equal(runEnv.PATH, "/usr/bin:/bin");
    assert.equal(runEnv.CUSTOM_ADAPTER_FLAG, "1");
    assert.equal(runEnv.BETTER_ME_RUN_ID, "run_synthetic_01");
    assert.equal(runEnv.AGENT_HOST_TOKEN, undefined);
    assert.equal(runEnv.OPENAI_API_KEY, undefined);
    assert.equal(runEnv.GEMINI_API_KEY, undefined);
    assert.equal(runEnv.AWS_SECRET_ACCESS_KEY, undefined);
  });

  it("bounds CuaDriverService MCP stdout buffering and fails closed with mcp_stdout_limit_exceeded", async (t) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cua-overflow-test-"));
    t.after(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    // Helper script that prints > 2048 bytes without a newline when invoked as MCP server
    const fakeMcpScript = path.join(tmpDir, "runaway-mcp.mjs");
    await fs.writeFile(
      fakeMcpScript,
      `process.stdin.on("data", () => { process.stdout.write("A".repeat(4096)); });`,
      { mode: 0o700 },
    );

    const service = new CuaDriverService({
      binaryPath: process.execPath,
      binaryArgs: [fakeMcpScript],
      maxStdoutBufferBytes: 1024,
      existsSync: () => true,
      execVersion: async () => "0.73.0-test",
    });
    t.after(async () => {
      await service.close();
    });

    await assert.rejects(
      () => service.invokeTool({ tool: "list_windows", consent: true }),
      (err: unknown) =>
        err instanceof CuaDriverError &&
        err.code === "mcp_stdout_limit_exceeded" &&
        err.status === 502,
    );
  });

  it("scopes Antigravity custom profile storage per ownerId and guards headless --login without hanging", async (t) => {
    const sharedRoot = await fs.mkdtemp(path.join(os.tmpdir(), "agy-owner-isolation-"));
    const fakeBin = path.join(sharedRoot, "fake-agy");
    await fs.writeFile(fakeBin, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });

    const dirAlice = path.join(sharedRoot, "owner-alice-store");
    const dirBob = path.join(sharedRoot, "owner-bob-store");
    await fs.mkdir(dirAlice, { recursive: true });
    await fs.mkdir(dirBob, { recursive: true });

    let clockMs = Date.parse("2026-12-07T05:00:00Z");
    const aliceService = new AntigravityAcpService({
      ownerId: "owner-alice",
      directory: dirAlice,
      storageDirectory: dirAlice,
      homeDirectory: sharedRoot,
      binaryPath: fakeBin,
      env: { PATH: process.env.PATH, BETTERME_HEADLESS: "1" },
      now: () => new Date(clockMs),
    });
    const bobService = new AntigravityAcpService({
      ownerId: "owner-bob",
      directory: dirBob,
      storageDirectory: dirBob,
      homeDirectory: sharedRoot,
      binaryPath: fakeBin,
      env: { PATH: process.env.PATH, BETTERME_HEADLESS: "1" },
      now: () => new Date(clockMs),
    });
    t.after(() => {
      aliceService.close();
      bobService.close();
      return fs.rm(sharedRoot, { recursive: true, force: true });
    });

    const aliceCreated = await aliceService.createProfile("Alice Work");
    const bobCreated = await bobService.createProfile("Bob Personal");
    const aliceCustom = aliceCreated.profiles!.find((p) => !p.isDefault)!;
    const bobCustom = bobCreated.profiles!.find((p) => !p.isDefault)!;

    const aliceRelDir = antigravityOwnerProfileRelDir("owner-alice", aliceCustom.id);
    const bobRelDir = antigravityOwnerProfileRelDir("owner-bob", bobCustom.id);
    assert.ok(aliceRelDir.startsWith(".betterme-agy-profiles/owners/"));
    assert.ok(bobRelDir.startsWith(".betterme-agy-profiles/owners/"));
    assert.notEqual(aliceRelDir, bobRelDir);

    // Seed OAuth credential marker ONLY in Alice's owner-scoped custom profile directory
    const aliceCredFile = path.join(sharedRoot, ...aliceRelDir.split("/"), "oauth_creds.json");
    await fs.mkdir(path.dirname(aliceCredFile), { recursive: true });
    await fs.writeFile(aliceCredFile, '{"synthetic":true}', { mode: 0o600 });
    clockMs += 35_000;

    const aliceRefreshed = await aliceService.state(undefined, aliceCustom.id);
    const bobRefreshed = await bobService.state(undefined, bobCustom.id);
    assert.equal(aliceRefreshed.authenticated, true);
    assert.equal(bobRefreshed.authenticated, false);

    // Headless --login returns manual_terminal_required immediately without spawning the 30s sleep binary
    const startedAt = Date.now();
    const headlessLogin = await aliceService.login(undefined, undefined, { profileId: aliceCustom.id });
    assert.equal(headlessLogin.status, "manual_terminal_required");
    assert.ok(Date.now() - startedAt < 2_000);
  });

  it("fences device-mirror and phone-use across owners via HostHardwareLeaseManager and releases on sign-out", async (t) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hardware-lease-http-"));
    const checkpointer = SqliteSaver.fromConnString(path.join(tmpDir, "cp.sqlite"));
    const authToken = "lease-test-bearer-token";

    const fakeMirror = {
      getStatus: async () => ({
        platform: "darwin",
        android: { adbAvailable: true, scrcpyAvailable: true, devices: [] },
        ios: { supported: true, windowFound: false },
      }),
      listAndroidDevices: async () => [],
      launchAndroidScrcpy: async () => ({ launched: false, message: "stub" }),
      activateIosMirroring: async () => ({ activated: false, windowFound: false, message: "stub" }),
      getIosAnchorRect: async () => null,
      captureSnapshot: async () => null,
      startStreamSession: async () => {},
    } as unknown as DeviceMirrorService;

    // Fix cast syntax cleanly via `as unknown as DeviceMirrorService`
    const phoneUseService = createPhoneUseService({ deviceMirrorService: fakeMirror });
    const hardwareLeaseManager = new HostHardwareLeaseManager({ defaultTtlMs: 30_000 });

    const server = createAgentServer({
      port: 0,
      host: "127.0.0.1",
      allowedOrigins: ["http://127.0.0.1:5173"],
      authToken,
      checkpointer,
      runsDirectory: path.join(tmpDir, "runs"),
      identityDirectory: path.join(tmpDir, "accounts"),
      deviceMirrorService: fakeMirror,
      phoneUseService,
      hardwareLeaseManager,
    });
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once("listening", () => resolve());
    });
    t.after(async () => {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      // This fixture owns its injected saver; the HTTP server does not own the SQLite handle.
      checkpointer.db.close();
      assert.equal(checkpointer.db.open, false);
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    const address = server.address();
    assert.ok(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    async function registerOwner(username: string) {
      const res = await fetch(`${baseUrl}/api/v1/agent/identity/register`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${authToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ username, password: "SyntheticPassword!234" }),
      });
      assert.equal(res.status, 200);
      const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
      const body = (await res.json()) as { principal: { id: string } };
      return { ownerId: body.principal.id, cookie };
    }

    const alice = await registerOwner("alice_hw");
    const bob = await registerOwner("bob_hw");

    // 1. Alice acquires the hardware lease by requesting a device-mirror stream ticket
    const aliceTicketRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/stream-ticket`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authToken}`,
        cookie: alice.cookie,
        "x-betterme-owner": alice.ownerId,
        "content-type": "application/json",
      },
      body: JSON.stringify({ deviceType: "ios-continuity" }),
    });
    assert.equal(aliceTicketRes.status, 200);
    assert.equal(hardwareLeaseManager.snapshot()?.ownerId, alice.ownerId);

    // 2. While Alice holds the active lease, Bob is blocked with 409 on both device-mirror and phone-use
    const bobMirrorRes = await fetch(`${baseUrl}/api/v1/agent/device-mirror/stream-ticket`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authToken}`,
        cookie: bob.cookie,
        "x-betterme-owner": bob.ownerId,
        "content-type": "application/json",
      },
      body: JSON.stringify({ deviceType: "ios-continuity" }),
    });
    assert.equal(bobMirrorRes.status, 409);
    const bobMirrorBody = (await bobMirrorRes.json()) as { error: string };
    assert.equal(bobMirrorBody.error, "hardware_lease_held_by_another_owner");

    const bobPhoneRes = await fetch(`${baseUrl}/api/v1/agent/phone-use/apps/discover`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authToken}`,
        cookie: bob.cookie,
        "x-betterme-owner": bob.ownerId,
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.equal(bobPhoneRes.status, 409);
    const bobPhoneBody = (await bobPhoneRes.json()) as { error: string };
    assert.equal(bobPhoneBody.error, "hardware_lease_held_by_another_owner");

    // 3. Alice signs out -> her hardware lease is immediately invalidated so Bob can take control
    const signOutRes = await fetch(`${baseUrl}/api/v1/agent/identity/sign-out`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authToken}`,
        cookie: alice.cookie,
        "x-betterme-owner": alice.ownerId,
      },
    });
    assert.equal(signOutRes.status, 200);
    assert.equal(hardwareLeaseManager.snapshot(), null);

    const bobNowAllowed = await fetch(`${baseUrl}/api/v1/agent/device-mirror/stream-ticket`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${authToken}`,
        cookie: bob.cookie,
        "x-betterme-owner": bob.ownerId,
        "content-type": "application/json",
      },
      body: JSON.stringify({ deviceType: "ios-continuity" }),
    });
    assert.equal(bobNowAllowed.status, 200);
    assert.equal(hardwareLeaseManager.snapshot()?.ownerId, bob.ownerId);

    // Direct unit check on HardwareLeaseError contract
    await assert.rejects(
      () => hardwareLeaseManager.acquire({ ownerId: alice.ownerId, channel: "phone-use" }),
      (err: unknown) =>
        err instanceof HardwareLeaseError &&
        err.status === 409 &&
        err.code === "hardware_lease_held_by_another_owner",
    );
  });

  it("does not fabricate target_app_job_list on Android without screen verification and caps folder VLM calls", async () => {
    // 1. Android discoverApps when foreground package is BOSS but screen observation returns 0 OCR blocks (e.g. splash/black screen)
    const unverifiedAndroidDriver = {
      getStatus: async () => ({
        platform: "darwin",
        activeDeviceType: "android-scrcpy",
        ready: true,
        androidDevices: [],
        android: { adbAvailable: true, scrcpyAvailable: true, devices: [] },
        ios: { supported: false, windowFound: false, controlReady: false },
      }),
      listAndroidPackages: async () => new Set(["com.hpbr.bosszhipin"]),
      getAndroidForegroundPackage: async () => "com.hpbr.bosszhipin",
      observe: async () => ({
        ok: true,
        deviceType: "android-scrcpy",
        width: 1080,
        height: 2400,
        sha256: "empty_splash",
        blocks: [],
        cards: [],
        humanGate: null,
      }),
    } as unknown as PhoneDriver;

    const androidNav = createPhoneNavigator({ driver: unverifiedAndroidDriver, settleMs: 0 });
    const androidDisc = await androidNav.discoverApps({ deviceType: "android-scrcpy" });
    assert.equal(androidDisc.ok, true);
    assert.equal(androidDisc.activePlatform, "boss");
    assert.equal(androidDisc.screenState, "unknown");

    // 2. iOS Home Screen folder VLM calls count toward MAX_SWEEP_VLM_CALLS (2 max across multi-page sweep!)
    let vlmLocateCalls = 0;
    let pageCounter = 0;
    const iosFolderSweepDriver = {
      getStatus: async () => ({
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        ready: true,
        android: { adbAvailable: false, scrcpyAvailable: false, devices: [] },
        ios: { supported: true, windowFound: true, controlReady: true },
      }),
      observe: async () => {
        pageCounter += 1;
        return {
          ok: true,
          deviceType: "ios-continuity",
          width: 1170,
          height: 2532,
          imagePath: `/tmp/synthetic-page-${pageCounter}.png`,
          sha256: `unique_page_sha_${pageCounter}`,
          blocks: [
            { text: "日历", confidence: 0.99, bbox: [0.1, 0.2, 0.2, 0.23], center: [0.15, 0.215] },
            { text: "天气", confidence: 0.99, bbox: [0.35, 0.2, 0.45, 0.23], center: [0.4, 0.215] },
            { text: "设置", confidence: 0.99, bbox: [0.6, 0.2, 0.7, 0.23], center: [0.65, 0.215] },
            { text: `Page${pageCounter}`, confidence: 0.99, bbox: [0.8, 0.2, 0.9, 0.23], center: [0.85, 0.215] },
          ],
          cards: [],
          humanGate: null,
        };
      },
      tap: async () => ({ ok: true, action: "tap" }),
      swipe: async () => ({ ok: true, action: "swipe" }),
      key: async () => ({ ok: true, action: "key" }),
      type: async () => ({ ok: true, action: "type" }),
    } as unknown as PhoneDriver;

    const iosNav = createPhoneNavigator({
      driver: iosFolderSweepDriver,
      settleMs: 0,
      launchSettleMs: 0,
      visionAdvisor: {
        checkHealth: async () => ({ available: true, provider: "ollama", modelName: "qwen2.5vl:7b" }),
        locateAppsOnScreen: async () => {
          vlmLocateCalls += 1;
          // Page 1 outer VLM suggests opening a folder; inner folder VLM finds nothing; Page 2+ must NOT call VLM!
          return vlmLocateCalls === 1
            ? { ok: true, icons: [], openFolderCenter: [0.4, 0.4], modelName: "synthetic-vlm" }
            : { ok: true, icons: [], modelName: "synthetic-vlm" };
        },
        diagnoseStuckScreen: async () => ({ ok: false, action: { kind: "none", reason: "none" } }),
      },
    });

    const launchRes = await iosNav.launchApp({ platform: "liepin", deviceType: "ios-continuity" });
    assert.equal(launchRes.ok, false);
    assert.equal(vlmLocateCalls, 2, "Outer page VLM (1) + inner folder VLM (1) must cap total sweep VLM calls at 2");
  });

  it("handles empty evidenceIds without z.enum([]) crash and invalidates carried-over cloud consent when grants expand", async (t) => {
    // 1. Empty evidenceIds in project_understanding protocol (previously crashed on z.enum([]))
    const projectReplyOnlyProto = careerTaskProtocol("project_understanding", undefined, {
      mode: "project_reply_only",
      evidenceIds: [],
    });
    const validEmptyCitationReply = {
      kind: "reply" as const,
      message: "尚无可引用证据，请补充目录授权。",
      understanding: {
        summary: "尚无已核验源码或对话证据。",
        terms: [],
        boundaries: ["尚未读取源码"],
        claims: [
          {
            id: "c1",
            text: "当前仅完成任务初始化，尚无引用条目。",
            kind: "unknown" as const,
            evidenceIds: [],
          },
        ],
        unknowns: ["源码边界待补充"],
      },
      readyForConfirmation: false,
      question: {
        id: "q_scope",
        text: "请授权项目源码目录或确认项目简述？",
        why: "建立可核验引用基础",
        options: [{ id: "opt_dir", label: "授权本地目录" }],
        allowMultiple: false,
      },
    };
    const parsedProject = projectReplyOnlyProto.schema.parse(validEmptyCitationReply) as { kind: string };
    assert.equal(parsedProject.kind, "reply");
    assert.throws(() =>
      projectReplyOnlyProto.schema.parse({
        ...validEmptyCitationReply,
        understanding: {
          ...validEmptyCitationReply.understanding,
          claims: [
            {
              id: "c1",
              text: "伪造引用测试",
              kind: "source",
              evidenceIds: ["ev_fabricated"],
            },
          ],
        },
      }),
    );

    // 2. Carried-over cloud consent invalidation when authorized project grants expand
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "consent-invalidation-"));
    const localExtraDir = path.join(tmpDir, "local-private-repo");
    const remoteMockRepoDir = path.join(tmpDir, "remote-git-fixture");
    await fs.mkdir(localExtraDir, { recursive: true });
    await fs.writeFile(path.join(localExtraDir, "notes.md"), "# Private local architecture notes\n");
    await fs.mkdir(remoteMockRepoDir, { recursive: true });

    // Initialize tiny local git repo to act as remote source fixture
    const { execFileSync } = await import("node:child_process");
    execFileSync("git", ["init", "-b", "main"], { cwd: remoteMockRepoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "synthetic@example.test"], { cwd: remoteMockRepoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Synthetic Test"], { cwd: remoteMockRepoDir, stdio: "ignore" });
    await fs.writeFile(path.join(remoteMockRepoDir, "README.md"), "# Synthetic Private Service\n");
    execFileSync("git", ["add", "README.md"], { cwd: remoteMockRepoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: remoteMockRepoDir, stdio: "ignore" });

    const kernelDir = path.join(tmpDir, "kernel");
    const intranetRegistry = new TrustedIntranetRegistry({
      ownerId: "owner-consent",
      directory: path.join(tmpDir, "sources"),
    });
    const credentialVault = new SourceCredentialVault({
      directory: path.join(tmpDir, "sources"),
      ownerId: "owner-consent",
    });
    const transport = new ControlledRemoteTransport({ intranetRegistry });
    const snapshotStore = new SnapshotStore({ directory: path.join(tmpDir, "remote-snapshots") });
    const ephemeralClones = new EphemeralCloneManager({
      directory: path.join(tmpDir, "ephemeral-sources"),
      transport,
      allowLocalTestRepos: true,
    });
    const broker = new CompositeEvidenceBroker({
      ownerId: "owner-consent",
      transport,
      credentialVault,
      intranetRegistry,
      snapshotStore,
      ephemeralClones,
      forbiddenRoots: [kernelDir],
    });
    const kernel = new AgentTaskKernel({
      ownerId: "owner-consent",
      directory: kernelDir,
      broker,
    });
    t.after(async () => {
      await kernel.close();
      await broker.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    const access = { session: "consent-session", valid: async () => true };
    const cloudBinding = careerRuntimeBinding({
      kind: "model",
      modelSettings: { provider: "openai-compatible", model: "gpt-5.4", baseUrl: "https://api.openai.com/v1" },
    });

    let projectTask = await kernel.createTask(
      {
        kind: "project_understanding",
        workspaceKey: "ws-consent",
        objective: "Verify cloud consent invalidation on scope expansion",
        project: {
          projectKey: "proj-consent",
          label: "Consent Guard Project",
          sourceText: "Synthetic service overview.",
        },
        runtimeBinding: cloudBinding,
        consent: true,
        idempotencyKey: "consent-expansion-1",
      },
      access,
    );

    // Grant remote private repo with explicit per-task cloud consent for openai-api
    projectTask = (await kernel.grantProjectRemote(
      projectTask.id,
      projectTask.revision,
      {
        url: `file://${remoteMockRepoDir}`,
        visibility: "private",
        label: "private-remote",
        contentEgressPolicy: {
          mode: "allow_specific_cloud",
          allowedRuntimeIds: ["openai-api"],
        },
      },
      access,
    )) as typeof projectTask;

    assert.equal(projectTask.project.grants[0]?.contentEgressPolicy?.mode, "allow_specific_cloud");

    // Expand scope by granting an additional PUBLIC remote source -> carried-over cloud consent on grant[0] MUST still be invalidated!
    projectTask = (await kernel.grantProjectRemote(
      projectTask.id,
      projectTask.revision,
      {
        url: `file://${remoteMockRepoDir}`,
        branch: "main",
        visibility: "public",
        label: "public-companion",
      },
      access,
    )) as typeof projectTask;
    // Also expand with a local directory grant -> ensures both grantProjectRemote and grantProject invalidate carried-over cloud consents!
    projectTask = (await kernel.grantProject(
      projectTask.id,
      projectTask.revision,
      localExtraDir,
      access,
    )) as typeof projectTask;

    assert.equal(
      projectTask.project.grants[0]?.contentEgressPolicy?.mode,
      "local_only",
      "Existing private remote grant must downgrade to local_only when grants expand",
    );

    let modelDispatched = false;
    await assert.rejects(
      () =>
        kernel.run(
          projectTask.id,
          "start",
          {
            expectedRevision: projectTask.revision,
            sourceFingerprint: projectTask.sourceFingerprint,
            runtimeBinding: cloudBinding,
            consent: true,
            projectTurn: {
              expectedRevision: projectTask.revision,
              idempotencyKey: "turn_after_expand_1",
              answer: "",
              selectedOptionIds: [],
              consentToSend: true,
            },
          },
          {
            runtimeFingerprint: "fp:openai-api",
            checkEgress: async (boundGrants) => {
              await assertRuntimeAllowedForGrants({
                grants: boundGrants,
                runtimeBinding: cloudBinding,
              });
            },
            reasoner: async () => {
              modelDispatched = true;
              return JSON.stringify({ kind: "question", question: "Should never run", evidenceIds: [] });
            },
          },
          access,
        ),
      /private_source_egress_denied/,
    );
    assert.equal(modelDispatched, false);
  });
});
