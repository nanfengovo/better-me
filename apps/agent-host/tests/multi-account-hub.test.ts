import { syntheticIntent } from "./fixtures/chat-intent.js";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import {
  AgentTaskSchema,
  AntigravityAcpStateSchema,
  AntigravityLoginResultSchema,
  NativeProviderProfilesStateSchema,
  agentTaskSourceFingerprint,
  careerRuntimeBinding,
  formatNativeRuntimeSlot,
} from "@better-me/agent-contracts";
import {
  AntigravityAcpError,
  validateRelativeGeminiDir,
  type AntigravitySpawnFn,
  type AntigravityStdioProcess,
} from "../src/antigravity/client.js";
import {
  AntigravityAcpService,
  antigravityOwnerProfileRelDir,
} from "../src/antigravity/service.js";
import { NativeOutput } from "../src/native-tools/adapters.js";
import { IsolatedNativeProcess, NativeToolError } from "../src/native-tools/process.js";
import { NativeAccountTools, type NativeLease } from "../src/native-tools/service.js";
import { BUILTIN_RUNTIME_DEFINITIONS, RuntimeRegistry } from "../src/runtime/registry.js";
import { createAgentServer } from "../src/server.js";
import { inferUsageProviderKey } from "../src/tasks/usage-meter.js";
import { registerTestIdentity } from "./fixtures/identity.js";
import { FixtureNativeProcess } from "./fixtures/native-process.js";

function createMultiAccountMockAcpSpawner(options: {
  failPromptWith429ForGeminiDir?: Set<string>;
} = {}) {
  const spawnCalls: Array<{ args: string[]; geminiDir?: string; appDataDir?: string }> = [];
  const promptDirs: string[] = [];

  const spawnProcess: AntigravitySpawnFn = (_command, args) => {
    const geminiIdx = args.indexOf("--gemini-dir");
    const geminiDir = geminiIdx >= 0 ? args[geminiIdx + 1] : undefined;
    const appDataIdx = args.indexOf("--app-data-dir");
    const appDataDir = appDataIdx >= 0 ? args[appDataIdx + 1] : undefined;
    spawnCalls.push({ args: [...args], geminiDir, appDataDir });

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const emitter = new EventEmitter();
    let sessionCounter = 0;

    const sendLine = (payload: Record<string, unknown>) => {
      stdout.write(`${JSON.stringify(payload)}\n`);
    };

    let buffer = "";
    stdin.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        idx = buffer.indexOf("\n");
        if (!line) continue;
        const msg = JSON.parse(line) as Record<string, unknown>;
        const id = msg["id"];
        const method = String(msg["method"] ?? "");
        const params = (msg["params"] as Record<string, unknown> | undefined) ?? {};

        if (method === "initialize") {
          sendLine({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "agy", version: "1.5.18" },
              agentCapabilities: { promptCapabilities: { image: true } },
              authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
            },
          });
          continue;
        }

        if (method === "session/new") {
          const sessionId = `sess_${++sessionCounter}`;
          const tier = geminiDir
            ? { id: "g1-pro-tier", name: "Google AI Pro (Secondary)" }
            : { id: "g1-ultra-tier", name: "Google AI Ultra (Primary)" };
          sendLine({
            jsonrpc: "2.0",
            id,
            result: {
              sessionId,
              configOptions: [
                {
                  id: "model",
                  name: "Model",
                  type: "select",
                  currentValue: "gemini-4-neon",
                  options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
                },
                {
                  id: "thought_level",
                  name: "Thinking Level",
                  type: "select",
                  currentValue: "high",
                  options: [
                    { value: "low", name: "Low" },
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                    { value: "xhigh", name: "Extra High" },
                  ],
                },
                {
                  id: "mode",
                  name: "Mode",
                  type: "select",
                  currentValue: "default",
                  options: [
                    { value: "default", name: "Default" },
                    { value: "plan", name: "Plan" },
                  ],
                },
              ],
              models: {
                currentModelId: "gemini-4-neon-high",
                availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }],
              },
              modes: {
                currentModeId: "default",
                availableModes: [
                  { id: "default", name: "Default" },
                  { id: "plan", name: "Plan" },
                ],
              },
              _meta: { antigravity: { tier } },
            },
          });
          continue;
        }

        if (method === "session/set_config_option") {
          sendLine({
            jsonrpc: "2.0",
            id,
            result: {
              configOptions: [
                {
                  id: "model",
                  type: "select",
                  currentValue: "gemini-4-neon",
                  options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
                },
                {
                  id: "thought_level",
                  type: "select",
                  currentValue: "high",
                  options: [
                    { value: "low", name: "Low" },
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                    { value: "xhigh", name: "Extra High" },
                  ],
                },
                {
                  id: "mode",
                  type: "select",
                  currentValue: "plan",
                  options: [{ value: "plan", name: "Plan" }],
                },
              ],
            },
          });
          continue;
        }

        if (method === "session/prompt") {
          promptDirs.push(geminiDir ?? "default");
          const sessionId = String(params["sessionId"] ?? "");
          const key = geminiDir ?? "default";
          if (options.failPromptWith429ForGeminiDir?.has(key)) {
            sendLine({
              jsonrpc: "2.0",
              id,
              error: {
                code: 429,
                message: "HTTP 429 RESOURCE_EXHAUSTED: quota exceeded for current Antigravity account",
              },
            });
            continue;
          }
          const replyPayload = syntheticIntent(params) ?? JSON.stringify({
            kind: "reply",
            content: geminiDir
              ? `来自副号 (${geminiDir}) 的职业规划分析结果。`
              : "来自默认主账号的职业规划分析结果。",
          });
          sendLine({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: replyPayload },
              },
            },
          });
          sendLine({
            jsonrpc: "2.0",
            id,
            result: {
              stopReason: "end_turn",
              usage: {
                inputTokens: 900,
                outputTokens: 180,
                cachedReadTokens: 300,
                thoughtTokens: 90,
                totalTokens: 1170,
              },
            },
          });
          continue;
        }

        if (method === "session/close") {
          sendLine({ jsonrpc: "2.0", id, result: {} });
        }
      }
    });

    const proc: AntigravityStdioProcess = {
      pid: 42000 + spawnCalls.length,
      stdin,
      stdout,
      stderr,
      kill: () => {
        setImmediate(() => emitter.emit("close", 0, null));
        return true;
      },
      on: ((ev: string, listener: (...a: unknown[]) => void) => {
        emitter.on(ev, listener);
        return proc;
      }) as AntigravityStdioProcess["on"],
      once: ((ev: string, listener: (...a: unknown[]) => void) => {
        emitter.once(ev, listener);
        return proc;
      }) as AntigravityStdioProcess["once"],
      removeListener: ((ev: string, listener: (...a: unknown[]) => void) => {
        emitter.removeListener(ev, listener);
        return proc;
      }) as AntigravityStdioProcess["removeListener"],
    };
    return proc;
  };

  return { spawnProcess, spawnCalls, promptDirs };
}

test("Antigravity multi-account slot pool enforces --gemini-dir traversal guards, isolates tiers & logins, tracks 429 rate_limited status, and protects default profile", async () => {
  assert.equal(
    validateRelativeGeminiDir(".betterme-agy-profiles/agy_abcd1234"),
    ".betterme-agy-profiles/agy_abcd1234",
  );
  for (const unsafe of [
    "",
    ".gemini",
    "/.betterme-agy-profiles/agy_abcd1234",
    "../.betterme-agy-profiles/agy_abcd1234",
    ".betterme-agy-profiles/../agy_abcd1234",
    ".betterme-agy-profiles\\agy_abcd1234",
    ".betterme-agy-profiles/default",
    ".betterme-agy-profiles/agy_UPPER",
  ]) {
    assert.throws(
      () => validateRelativeGeminiDir(unsafe),
      (err: unknown) => err instanceof AntigravityAcpError && err.code === "invalid_acp_gemini_dir" && err.status === 400,
      `Expected ${JSON.stringify(unsafe)} to be rejected`,
    );
  }

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-agy-multi-"));
  const fakeHome = path.join(tempRoot, "home");
  const storageDir = path.join(tempRoot, "owner-private");
  await fs.mkdir(path.join(fakeHome, ".gemini"), { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(fakeHome, ".gemini", "oauth_creds.json"), '{"do_not_read":"primary"}', { mode: 0o600 });

  const failSet = new Set<string>();
  const { spawnProcess, spawnCalls } = createMultiAccountMockAcpSpawner({
    failPromptWith429ForGeminiDir: failSet,
  });
  const loginInvocations: string[][] = [];

  const service = new AntigravityAcpService({
    ownerId: "owner-multi-agy",
    directory: path.join(tempRoot, "agy"),
    storageDirectory: storageDir,
    binaryPath: "/usr/local/bin/agy",
    homeDirectory: fakeHome,
    spawnProcess,
    loginRunner: async (_cmd, args) => {
      loginInvocations.push([...args]);
      const gemIdx = args.indexOf("--gemini-dir");
      if (gemIdx >= 0 && args[gemIdx + 1]) {
        const dir = path.join(fakeHome, ...args[gemIdx + 1]!.split("/"));
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        await fs.writeFile(path.join(dir, "oauth_creds.json"), '{"do_not_read":"secondary"}', { mode: 0o600 });
      }
      return { exitCode: 0 };
    },
  });

  try {
    // 1. Default profile probes with no --gemini-dir and gets Primary Ultra tier
    const initialState = await service.state();
    assert.equal(initialState.activeProfileId, "default");
    assert.equal(initialState.tier?.id, "g1-ultra-tier");
    assert.equal(initialState.profiles?.length, 1);
    assert.equal(initialState.profiles?.[0]?.id, "default");
    assert.equal(initialState.profiles?.[0]?.status, "ready");
    assert.equal(spawnCalls[0]?.geminiDir, undefined);

    // 2. Create secondary profile -> starts needs_login without inheriting ambient ~/.gemini
    const afterCreate = await service.createProfile("个人副号");
    const subProfileId = afterCreate.activeProfileId!;
    assert.match(subProfileId, /^agy_[a-z0-9]{8}$/);
    assert.equal(afterCreate.profiles?.length, 2);
    const createdEntry = afterCreate.profiles?.find((p) => p.id === subProfileId);
    assert.equal(createdEntry?.label, "个人副号");
    assert.equal(createdEntry?.authenticated, false);
    assert.equal(createdEntry?.status, "needs_login");

    // 3. Login on secondary profile passes --gemini-dir .betterme-agy-profiles/agy_* --login
    const loginRes = await service.login("oauth-personal", undefined, { profileId: subProfileId });
    assert.equal(loginRes.status, "completed");
    assert.equal(loginRes.authenticated, true);
    assert.equal(loginRes.profileId, subProfileId);
    assert.equal(loginRes.tier?.id, "g1-pro-tier");
    const expectedRelDir = antigravityOwnerProfileRelDir("owner-multi-agy", subProfileId);
    assert.deepEqual(loginInvocations[0], ["acp", "--gemini-dir", expectedRelDir, "--login"]);
    assert.ok(spawnCalls.some((c) => c.geminiDir === expectedRelDir && c.appDataDir?.endsWith(`-${subProfileId}`)));

    // Verify antigravity-profiles.json persisted in storageDirectory without leaking any OAuth JSON
    const rawManifestText = await fs.readFile(path.join(storageDir, "antigravity-profiles.json"), "utf8");
    assert.ok(!rawManifestText.includes("do_not_read"));

    // 4. Simulate 429 RESOURCE_EXHAUSTED on default profile -> marks only default as rate_limited
    failSet.add("default");
    await assert.rejects(
      service.runTaskPrompt({
        prompt: "Trigger 429 on default",
        model: "gemini-4-neon",
        effort: "high",
        profileId: "default",
      }),
      (err: unknown) => err instanceof AntigravityAcpError && err.status === 429,
    );
    const stateAfter429 = await service.state(undefined, subProfileId);
    const defaultAfter429 = stateAfter429.profiles?.find((p) => p.id === "default");
    const subAfter429 = stateAfter429.profiles?.find((p) => p.id === subProfileId);
    assert.equal(defaultAfter429?.status, "rate_limited");
    assert.ok(defaultAfter429?.rateLimitedAt);
    assert.match(defaultAfter429?.lastError ?? "", /额度已达上限|429/);
    assert.equal(subAfter429?.status, "ready");

    // Secondary profile succeeds independently while default is rate-limited
    const subPromptRes = await service.runTaskPrompt({
      prompt: "Run on healthy secondary account",
      model: "gemini-4-neon",
      effort: "high",
      profileId: subProfileId,
    });
    assert.match(subPromptRes.text, new RegExp(expectedRelDir));

    // Clearing 429 on default restores status to ready on next prompt
    failSet.delete("default");
    await service.runTaskPrompt({
      prompt: "Recovered default account",
      model: "gemini-4-neon",
      effort: "high",
      profileId: "default",
    });
    const recoveredState = await service.state(undefined, "default");
    assert.equal(recoveredState.profiles?.find((p) => p.id === "default")?.status, "ready");
    assert.equal(recoveredState.profiles?.find((p) => p.id === "default")?.rateLimitedAt, undefined);

    // 5. Deleting "default" is rejected with 400; deleting secondary removes only its managed folder
    await assert.rejects(
      service.deleteProfile("default"),
      (err: unknown) => err instanceof AntigravityAcpError && err.code === "cannot_delete_default_profile" && err.status === 400,
    );
    const afterDelete = await service.deleteProfile(subProfileId);
    assert.equal(afterDelete.activeProfileId, "default");
    assert.equal(afterDelete.profiles?.length, 1);
    await assert.rejects(fs.stat(path.join(fakeHome, ...expectedRelDir.split("/"))), /ENOENT/);
    // Ambient ~/.gemini/oauth_creds.json remains untouched
    assert.ok(await fs.stat(path.join(fakeHome, ".gemini", "oauth_creds.json")));
  } finally {
    await service.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("Native multi-account profiles isolate OAuth/device credentials across acct_* slots and pass --model & --effort flags cleanly", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-native-multi-"));
  const registry = new RuntimeRegistry({
    definitions: BUILTIN_RUNTIME_DEFINITIONS.map((def) => ({
      ...def,
      command: process.execPath,
      fallbackCommands: [],
    })),
  });
  await registry.discoverExecutables();
  const runner = new FixtureNativeProcess();
  const native = new NativeAccountTools({
    directory: path.join(tempRoot, "native"),
    registry,
    runner,
  });
  const lease = (session = "sess-multi"): NativeLease => ({ session, valid: async () => true });

  try {
    // 1. Read-only listProviderProfiles does not mutate empty directory
    const initialProviders = await native.listProviderProfiles();
    assert.equal(initialProviders.length, 4);
    for (const p of initialProviders) {
      NativeProviderProfilesStateSchema.parse(p);
      assert.equal(p.activeProfileId, "default");
      assert.equal(p.profiles.length, 1);
      assert.equal(p.profiles[0]?.status, "needs_authorization");
    }

    // 2. Authorize default claude-code (native OAuth) AND a secondary claude-code@acct_* (native OAuth) without clobbering default
    await native.startClaudeLogin(lease(), "default");
    await native.submitClaudeCode({ code: "synthetic-code#synthetic-state" }, lease(), "default");
    for (let i = 0; i < 100 && (await native.loginStatus(lease())).state === "pending"; i++) {
      await delay(5);
    }
    assert.equal((await native.loginStatus(lease())).state, "complete");

    const { createdProfileId: claudeSubId, provider: claudeAfterCreate } = await native.createProfile(
      "claude-code",
      "Claude 工作副号",
      lease(),
    );
    assert.match(claudeSubId, /^acct_[a-f0-9]{8}$/);
    assert.equal(claudeAfterCreate.activeProfileId, claudeSubId);
    assert.equal(claudeAfterCreate.profiles.find((p) => p.id === claudeSubId)?.status, "needs_authorization");
    // Default remains authorized!
    assert.equal(claudeAfterCreate.profiles.find((p) => p.id === "default")?.authorized, true);

    await native.startClaudeLogin(lease(), claudeSubId);
    await native.submitClaudeCode(
      { code: "synthetic-code#synthetic-state", profileId: claudeSubId },
      lease(),
    );
    for (let i = 0; i < 100 && (await native.loginStatus(lease())).state === "pending"; i++) {
      await delay(5);
    }
    assert.equal((await native.loginStatus(lease())).state, "complete");

    // Verify separate files on disk
    await fs.stat(path.join(tempRoot, "native", "claude-code", "auth.json"));
    await fs.stat(path.join(tempRoot, "native", "claude-code", "profiles", claudeSubId, "auth.json"));

    // 3. Authorize default codex AND secondary codex@acct_* via device login without clobbering default
    await native.startDeviceLogin(lease(), "default");
    for (let i = 0; i < 100 && (await native.loginStatus(lease())).state === "pending"; i++) {
      await delay(5);
    }
    assert.equal((await native.loginStatus(lease())).state, "complete");

    const { createdProfileId: codexSubId } = await native.createProfile("codex", "Codex 团队号", lease());
    await native.startDeviceLogin(lease(), codexSubId);
    for (let i = 0; i < 100 && (await native.loginStatus(lease())).state === "pending"; i++) {
      await delay(5);
    }
    assert.equal((await native.loginStatus(lease())).state, "complete");
    await fs.stat(path.join(tempRoot, "native", "codex", "auth.json"));
    await fs.stat(path.join(tempRoot, "native", "codex", "profiles", codexSubId, "auth.json"));

    // 4. Verify requested model and effort against the option used by the running CLI.
    runner.executions.length = 0;
    const reportedEfforts: string[] = [];
    const onEffortApplied = (effort: string) => { reportedEfforts.push(effort); };
    const claudeSubSlot = formatNativeRuntimeSlot("claude-code", claudeSubId);
    const runClaude = await native.reasoner(claudeSubSlot, lease(), {
      model: "opus",
      effort: "xhigh",
    });
    await runClaude("Analyze architecture trade-offs", new AbortController().signal, undefined, undefined, onEffortApplied);
    const claudeExec = runner.executions.at(-1)!;
    assert.ok(claudeExec.args.includes("--model") && claudeExec.args[claudeExec.args.indexOf("--model") + 1] === "opus");
    assert.ok(claudeExec.args.includes("--effort") && claudeExec.args[claudeExec.args.indexOf("--effort") + 1] === "xhigh");

    const codexSubSlot = formatNativeRuntimeSlot("codex", codexSubId);
    const runCodex = await native.reasoner(codexSubSlot, lease(), {
      model: "o3",
      effort: "xhigh",
    });
    await runCodex("Review concurrency invariants", new AbortController().signal, undefined, undefined, onEffortApplied);
    const codexExec = runner.executions.at(-1)!;
    assert.ok(codexExec.args.includes("--model") && codexExec.args[codexExec.args.indexOf("--model") + 1] === "o3");
    assert.ok(codexExec.args.includes('model_reasoning_effort="high"'), "xhigh maps to Codex reasoning effort high");

    const { createdProfileId: geminiSubId } = await native.createProfile("gemini-cli", "Gemini 备选号", lease());
    await native.authorizeApi(
      "gemini-cli",
      {
        mode: "api-key",
        apiKey: "synthetic-gemini-sub-api-key",
        model: "gemini-2.5-flash",
        profileId: geminiSubId,
        consent: true,
      },
      lease(),
    );
    const runGemini = await native.reasoner(formatNativeRuntimeSlot("gemini-cli", geminiSubId), lease(), {
      model: "gemini-2.5-pro",
      effort: "xhigh",
    });
    await runGemini("Summarize JD signals", new AbortController().signal, undefined, undefined, onEffortApplied);
    const geminiExec = runner.executions.at(-1)!;
    assert.ok(
      geminiExec.args.includes("--model") &&
        geminiExec.args[geminiExec.args.indexOf("--model") + 1] === "gemini-2.5-pro",
    );
    assert.deepEqual(reportedEfforts, ["xhigh", "high"]);

    // 5. Reject deleting default; deleting secondary preserves default credentials
    await assert.rejects(
      native.deleteProfile("codex", "default", lease()),
      (err: unknown) => typeof err === "object" && err !== null && (err as { status?: number }).status === 400,
    );
    const afterDeleteCodex = await native.deleteProfile("codex", codexSubId, lease());
    assert.equal(afterDeleteCodex.provider.activeProfileId, "default");
    assert.equal(afterDeleteCodex.provider.profiles.length, 1);
    await assert.rejects(
      fs.stat(path.join(tempRoot, "native", "codex", "profiles", codexSubId)),
      /ENOENT/,
    );
    // Default codex remains intact and runnable
    const runDefaultCodex = await native.reasoner("codex", lease());
    await runDefaultCodex("Default still works", new AbortController().signal);
  } finally {
    await native.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("IsolatedNativeProcess preserves NativeToolError('rate_limited', 429) from NativeOutput.feed and marks native profile slot rate_limited", async () => {
  const rejectedFrames = [
    JSON.stringify({ type: "system", subtype: "init", tools: [], mcp_servers: [], plugins: [] }),
    JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected" }, uuid: "rl-429" }),
  ].join("\n") + "\n";

  // 1. Exercise real IsolatedNativeProcess child stdout -> onOutput -> NativeOutput.feed('rate_limited')
  const isolatedRunner = new IsolatedNativeProcess();
  if (await isolatedRunner.isolation()) {
    const sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-isolated-rl-"));
    try {
      const decoder = new NativeOutput("claude-code");
      await assert.rejects(
        isolatedRunner.run({
          command: process.execPath,
          args: ["-e", `process.stdout.write(${JSON.stringify(rejectedFrames)});`],
          directory: sandboxDir,
          hosts: [],
          timeoutMs: 10_000,
          onOutput: (chunk) => decoder.feed(chunk),
        }),
        (err: unknown) => err instanceof NativeToolError && err.code === "rate_limited" && err.status === 429,
      );

      // Malformed JSON retains only the bounded decoder failure stage.
      const badDecoder = new NativeOutput("claude-code");
      await assert.rejects(
        isolatedRunner.run({
          command: process.execPath,
          args: ["-e", 'process.stdout.write("not-json\\n");'],
          directory: sandboxDir,
          hosts: [],
          timeoutMs: 10_000,
          onOutput: (chunk) => badDecoder.feed(chunk),
        }),
        (err: unknown) => err instanceof NativeToolError && err.code === "native_cli_claude_protocol_violation_invalid_json" && err.status === 422,
      );
    } finally {
      await fs.rm(sandboxDir, { recursive: true, force: true });
    }
  }

  // 2. End-to-end NativeAccountTools propagation: rejected rate_limit_event marks acct_* slot status="rate_limited"
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-native-rl-slot-"));
  const registry = new RuntimeRegistry({
    definitions: BUILTIN_RUNTIME_DEFINITIONS.map((def) => ({
      ...def,
      command: process.execPath,
      fallbackCommands: [],
    })),
  });
  await registry.discoverExecutables();
  const runner = new FixtureNativeProcess();
  const origRun = runner.run.bind(runner);
  let emitRateLimit = false;
  runner.run = async (input) => {
    if (emitRateLimit && input.args.includes("--print")) {
      input.onOutput?.(rejectedFrames);
      return rejectedFrames;
    }
    return origRun(input);
  };

  const native = new NativeAccountTools({
    directory: path.join(tempRoot, "native"),
    registry,
    runner,
  });
  const lease = (): NativeLease => ({ session: "sess-rl", valid: async () => true });

  try {
    const { createdProfileId } = await native.createProfile("claude-code", "Claude 限流测试号", lease());
    await native.startClaudeLogin(lease(), createdProfileId);
    await native.submitClaudeCode(
      { code: "synthetic-code#synthetic-state", profileId: createdProfileId },
      lease(),
    );
    for (let i = 0; i < 100 && (await native.loginStatus(lease())).state === "pending"; i++) {
      await delay(5);
    }

    const slot = formatNativeRuntimeSlot("claude-code", createdProfileId);
    const runSlot = await native.reasoner(slot, lease(), { model: "opus", effort: "high" });
    emitRateLimit = true;
    await assert.rejects(
      runSlot("Trigger Claude 429", new AbortController().signal),
      (err: unknown) => err instanceof NativeToolError && err.code === "rate_limited" && err.status === 429,
    );

    const providerState = await native.providerProfilesState("claude-code");
    const limitedProfile = providerState.profiles.find((p) => p.id === createdProfileId);
    assert.equal(limitedProfile?.status, "rate_limited");
    assert.ok(limitedProfile?.rateLimitedAt);

    // Next successful run clears rate_limited back to ready
    emitRateLimit = false;
    await runSlot("Recover after window reset", new AbortController().signal);
    const recoveredState = await native.providerProfilesState("claude-code");
    const recoveredProfile = recoveredState.profiles.find((p) => p.id === createdProfileId);
    assert.equal(recoveredProfile?.status, "ready");
    assert.equal(recoveredProfile?.rateLimitedAt, undefined);
  } finally {
    await native.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("End-to-end HTTP multi-account routes, cryptographic model/effort task binding, and usage-meter provider bucketing", async () => {
  assert.equal(inferUsageProviderKey("Antigravity (agy_sub01) · gemini-4-neon-high"), "antigravity");
  assert.equal(inferUsageProviderKey("claude-code@acct_1234 · opus"), "claude-code");
  assert.equal(inferUsageProviderKey("codex@acct_1234 · gpt-5.4"), "codex");
  assert.equal(inferUsageProviderKey("codex@acct_1234 · o3"), "codex");
  assert.equal(inferUsageProviderKey("gemini-cli@acct_1234 · gemini-2.5-pro"), "gemini");
  assert.equal(inferUsageProviderKey("ChatGPT · o3"), "chatgpt");

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-hub-http-"));
  const runner = new FixtureNativeProcess();
  const run = runner.run.bind(runner);
  const answer = JSON.stringify({
    kind: "reply",
    content: "多账号 CLI 推理完成：已基于绑定模型与思考档位返回建议。",
  });
  runner.run = input => {
    runner.text = syntheticIntent(input.stdin) ?? answer;
    return run(input);
  };
  runner.usage = { input_tokens: 600, cached_input_tokens: 200, output_tokens: 120 };

  const { spawnProcess, promptDirs } = createMultiAccountMockAcpSpawner();
  const agyService = new AntigravityAcpService({
    ownerId: "alice-hub",
    directory: path.join(rootDir, "agy"),
    storageDirectory: path.join(rootDir, "agy-store"),
    binaryPath: "/usr/local/bin/agy",
    homeDirectory: path.join(rootDir, "home"),
    spawnProcess,
    loginRunner: async () => ({ exitCode: 0 }),
  });

  const registry = new RuntimeRegistry({
    definitions: BUILTIN_RUNTIME_DEFINITIONS.map((def) => ({
      ...def,
      command: process.execPath,
      fallbackCommands: [],
    })),
  });
  await registry.discoverExecutables();

  const server = createAgentServer({
    port: 0,
    host: "127.0.0.1",
    authToken: "synthetic-hub-token",
    allowedOrigins: ["http://127.0.0.1:5173"],
    checkpointer: new MemorySaver() as never,
    identityDirectory: path.join(rootDir, "identity"),
    runsDirectory: path.join(rootDir, "runs"),
    understandingDirectory: path.join(rootDir, "understanding"),
    chatGptDirectory: path.join(rootDir, "chatgpt"),
    antigravityService: agyService,
    runtimeDefinitions: BUILTIN_RUNTIME_DEFINITIONS.map((def) => ({
      ...def,
      command: process.execPath,
      fallbackCommands: [],
    })),
    nativeProcessRunner: runner,
  });

  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const base = `http://127.0.0.1:${addr.port}`;
    const alice = await registerTestIdentity(base, "synthetic-hub-token", "alice-hub");
    const headers = () => ({
      ...alice.headers,
      Authorization: "Bearer synthetic-hub-token",
      "Content-Type": "application/json",
    });

    // 1. Antigravity HTTP multi-account lifecycle (`POST /profiles`, `POST /login`, `DELETE /profiles/default` -> 400)
    const createAgyRes = await fetch(`${base}/api/v1/agent/antigravity/profiles`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ label: "Google 副号" }),
    });
    assert.equal(createAgyRes.status, 201);
    const createdAgyState = AntigravityAcpStateSchema.parse(await createAgyRes.json());
    const agySubId = createdAgyState.activeProfileId!;
    assert.match(agySubId, /^agy_[a-z0-9]{8}$/);

    const loginAgyRes = await fetch(`${base}/api/v1/agent/antigravity/login`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ method: "oauth-personal", profileId: agySubId }),
    });
    assert.equal(loginAgyRes.status, 200);
    const loginAgyBody = AntigravityLoginResultSchema.parse(await loginAgyRes.json());
    assert.equal(loginAgyBody.status, "completed");
    assert.equal(loginAgyBody.profileId, agySubId);

    const rejectDeleteDefaultAgy = await fetch(`${base}/api/v1/agent/antigravity/profiles/default`, {
      method: "DELETE",
      headers: headers(),
    });
    assert.equal(rejectDeleteDefaultAgy.status, 400);

    // 2. Native HTTP multi-account lifecycle (`GET /native/profiles`, `POST /native/codex/profiles`, device login, `POST /select`)
    const listNativeRes = await fetch(`${base}/api/v1/agent/understanding/native/profiles`, {
      headers: headers(),
    });
    assert.equal(listNativeRes.status, 200);
    const initialNativeList = (await listNativeRes.json()) as { providers: unknown[] };
    assert.equal(initialNativeList.providers.length, 4);

    const createCodexRes = await fetch(`${base}/api/v1/agent/understanding/native/codex/profiles`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ label: "Codex 副号" }),
    });
    assert.equal(createCodexRes.status, 201);
    const createdCodexBody = (await createCodexRes.json()) as {
      provider: unknown;
      createdProfileId: string;
    };
    const codexSubId = createdCodexBody.createdProfileId;
    NativeProviderProfilesStateSchema.parse(createdCodexBody.provider);

    const startCodexLoginRes = await fetch(`${base}/api/v1/agent/understanding/native/codex/login`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ consent: true, profileId: codexSubId }),
    });
    assert.equal(startCodexLoginRes.status, 202);
    for (let i = 0; i < 100; i++) {
      const poll = await fetch(`${base}/api/v1/agent/understanding/native/codex/login`, {
        headers: headers(),
      });
      const statusBody = (await poll.json()) as { state: string };
      if (statusBody.state !== "pending") {
        assert.equal(statusBody.state, "complete");
        break;
      }
      await delay(10);
    }

    const rejectDeleteDefaultNative = await fetch(
      `${base}/api/v1/agent/understanding/native/codex/profiles/default`,
      { method: "DELETE", headers: headers() },
    );
    assert.equal(rejectDeleteDefaultNative.status, 400);

    // 3. Execute free_chat task bound to `codex@acct_*` + `model: "o3"` + `effort: "high"`
    const codexRuntime = {
      kind: "native" as const,
      runtimeId: formatNativeRuntimeSlot("codex", codexSubId),
      model: "o3",
      effort: "high" as const,
    };
    const codexBinding = careerRuntimeBinding(codexRuntime);
    assert.equal(codexBinding.id, `native:codex@${codexSubId}:o3:high`);
    assert.equal(codexBinding.model, "o3");
    assert.equal(codexBinding.effort, "high");

    const createTaskRes = await fetch(`${base}/api/v1/agent/tasks`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        kind: "free_chat",
        workspaceKey: "multi-acct-ws",
        rootScopeKey: "multi-acct-scope",
        objective: "多账号 Codex 模型与思考档位测试",
        conversation: {
          messages: [{ id: "m1", role: "user", content: "请评估这段分布式事务架构经历的量化指标。" }],
        },
        runtimeBinding: codexBinding,
        consent: true,
        idempotencyKey: "hub-codex-task-1",
      }),
    });
    assert.equal(createTaskRes.status, 201);
    let codexTask = AgentTaskSchema.parse(((await createTaskRes.json()) as { task: unknown }).task);

    // Attempting to start with a mismatched model (e.g. "o4-mini") fails closed with 409 runtime_binding_changed
    const mismatchStart = await fetch(`${base}/api/v1/agent/tasks/${codexTask.id}/start`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        expectedRevision: codexTask.revision,
        sourceFingerprint: agentTaskSourceFingerprint(codexTask),
        runtimeBinding: codexBinding,
        runtime: { ...codexRuntime, model: "o4-mini" },
        consent: true,
      }),
    });
    assert.equal(mismatchStart.status, 409);

    const startCodexRes = await fetch(`${base}/api/v1/agent/tasks/${codexTask.id}/start`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        expectedRevision: codexTask.revision,
        sourceFingerprint: agentTaskSourceFingerprint(codexTask),
        runtimeBinding: codexBinding,
        runtime: codexRuntime,
        consent: true,
      }),
    });
    assert.equal(startCodexRes.status, 202);

    for (let i = 0; i < 100; i++) {
      const check = await fetch(`${base}/api/v1/agent/tasks/${codexTask.id}`, { headers: headers() });
      codexTask = AgentTaskSchema.parse(((await check.json()) as { task: unknown }).task);
      if (codexTask.status !== "running") break;
      await delay(10);
    }
    assert.equal(codexTask.status, "awaiting_answer");
    assert.equal(codexTask.kind, "free_chat");
    assert.equal(codexTask.reply?.meta?.effort, "high");
    assert.equal(codexTask.reply?.content, JSON.parse(answer).content);
    const lastCodexExec = runner.executions.at(-1)!;
    assert.ok(
      lastCodexExec.args.includes("--model") &&
        lastCodexExec.args[lastCodexExec.args.indexOf("--model") + 1] === "o3",
    );
    assert.ok(lastCodexExec.args.includes('model_reasoning_effort="high"'));

    // 4. Execute free_chat task bound to Antigravity secondary profile `agy_*`
    const agyRuntime = {
      kind: "antigravity" as const,
      profileId: agySubId,
      model: "gemini-4-neon",
      effort: "high" as const,
      permissionMode: "plan" as const,
    };
    const agyBinding = careerRuntimeBinding(agyRuntime);
    assert.equal(agyBinding.id, `antigravity:${agySubId}:gemini-4-neon-high`);

    const createAgyTaskRes = await fetch(`${base}/api/v1/agent/tasks`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        kind: "free_chat",
        workspaceKey: "multi-acct-agy-ws",
        rootScopeKey: "multi-acct-agy-scope",
        objective: "Antigravity 副号任务测试",
        conversation: {
          messages: [{ id: "a1", role: "user", content: "请用副号分析岗位匹配亮点。" }],
        },
        runtimeBinding: agyBinding,
        consent: true,
        idempotencyKey: "hub-agy-task-1",
      }),
    });
    assert.equal(createAgyTaskRes.status, 201);
    let agyTask = AgentTaskSchema.parse(((await createAgyTaskRes.json()) as { task: unknown }).task);

    const startAgyRes = await fetch(`${base}/api/v1/agent/tasks/${agyTask.id}/start`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        expectedRevision: agyTask.revision,
        sourceFingerprint: agentTaskSourceFingerprint(agyTask),
        runtimeBinding: agyBinding,
        runtime: agyRuntime,
        consent: true,
      }),
    });
    assert.equal(startAgyRes.status, 202);

    for (let i = 0; i < 100; i++) {
      const check = await fetch(`${base}/api/v1/agent/tasks/${agyTask.id}`, { headers: headers() });
      agyTask = AgentTaskSchema.parse(((await check.json()) as { task: unknown }).task);
      if (agyTask.status !== "running") break;
      await delay(10);
    }
    assert.equal(agyTask.status, "awaiting_answer");
    assert.equal(agyTask.kind, "free_chat");
    // Antigravity answers directly. Only Codex has an additional planning call.
    assert.equal(promptDirs.length, 1);
    assert.ok(promptDirs[0]?.includes(agySubId));
    assert.equal(agyTask.usage.modelCalls, promptDirs.length);
    assert.match(agyTask.reply?.content ?? "", new RegExp(`.betterme-agy-profiles/(?:owners/[a-f0-9]{12}/)?${agySubId}`));

    // 5. Verify /api/v1/agent/usage buckets codex@acct_* under "codex" and Antigravity (agy_*) under "antigravity"
    const usageRes = await fetch(`${base}/api/v1/agent/usage`, { headers: headers() });
    assert.equal(usageRes.status, 200);
    const usageSnap = (await usageRes.json()) as {
      models: Array<{ label: string; calls: number }>;
      history?: Array<{ providers?: Record<string, { calls: number }> }>;
    };
    assert.ok(usageSnap.models.some((m) => m.label === `codex@${codexSubId} · o3` && m.calls === 2));
    assert.ok(
      usageSnap.models.some(
        (m) => m.label === `Antigravity (${agySubId}) · gemini-4-neon-high` && m.calls === promptDirs.length,
      ),
    );
    assert.equal(usageSnap.history?.[0]?.providers?.["codex"]?.calls, 2);
    assert.equal(usageSnap.history?.[0]?.providers?.["antigravity"]?.calls, promptDirs.length);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await agyService.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});
