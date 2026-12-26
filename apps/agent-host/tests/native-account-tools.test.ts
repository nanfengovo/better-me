import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { RuntimeRegistry, BUILTIN_RUNTIME_DEFINITIONS } from "../src/runtime/registry.js";
import { NativeAccountTools, type NativeLease } from "../src/native-tools/service.js";
import { AntigravityAcpService } from "../src/antigravity/service.js";
import { NativeOutput } from "../src/native-tools/adapters.js";
import { IsolatedNativeProcess, NativeToolError, isPublicProviderAddress, nativeEnvironment, nativeSandboxProfile } from "../src/native-tools/process.js";
import { FixtureNativeProcess, nativeFrames } from "./fixtures/native-process.js";
import { windowsPowerShellEnvironment } from "./fixtures/windows-powershell.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import { ModelUsageMeter } from "../src/tasks/usage-meter.js";
import { providerJournalFields } from "../src/tasks/provider-observation.js";
import { careerRuntimeBinding,FreeChatTaskSchema,CareerTaskEventTraceSchema,NATIVE_CLI_MODEL_CATALOGS } from "@better-me/agent-contracts";
import type { AgentRouting } from "../src/routing/service.js";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {nativeProtocolIssueReceipt} from "../src/native-tools/dispatch-observation.js";

const lease = (session = "session-a"): NativeLease => ({ session, valid: async () => true });
const authorization = (apiKey = "synthetic-account-a-key") => ({ mode: "api-key", apiKey, model: "synthetic-model", consent: true });

/** POSIX mode bits do not describe Windows access. Check the real synthetic file ACL there. */
async function assertPrivateCredentialFile(file: string) {
  const stats = await fs.lstat(file);
  assert.equal(stats.isFile() && !stats.isSymbolicLink(), true);
  if (process.platform !== "win32") { assert.equal(stats.mode & 0o777, 0o600); return; }
  const script = `$ErrorActionPreference = 'Stop'
$acl = Get-Acl -LiteralPath '${file.replaceAll("'", "''")}'
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($sid, 'S-1-5-18', 'S-1-5-32-544')
if ($allowed -notcontains $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value) { exit 2 }
$other = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | Where-Object { $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and $allowed -notcontains $_.IdentityReference.Value })
if ($other.Count -gt 0) { exit 3 }
Write-Output 'private-synthetic-credential-acl'`;
  const result = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", timeout: 45_000, env: windowsPowerShellEnvironment(process.env) });
  assert.equal(result.trim(), "private-synthetic-credential-acl", "Credential ACL permits only its owner, SYSTEM and local administrators");
}

test("legacy PowerShell ACL child removes inherited module paths without mutating its parent", () => {
  const inherited = { PSModulePath: "synthetic-pwsh7-modules", PSMODULEPATH: "synthetic-upper", psmodulepath: "synthetic-lower", Path: "synthetic-system-path", SystemRoot: "synthetic-windows-root", CI: "true" };
  const before = { ...inherited };
  assert.deepEqual(windowsPowerShellEnvironment(inherited), { Path: inherited.Path, SystemRoot: inherited.SystemRoot, CI: inherited.CI });
  assert.deepEqual(inherited, before, "Only the ACL-check child environment may change");
});

test("production isolation never advertises an unsupported OS as sandboxed", async () => {
  const available = await new IsolatedNativeProcess().isolation();
  assert.equal(typeof available, "boolean");
  if (process.platform !== "darwin") assert.equal(available, false, "Unsupported production isolation must remain fail-closed, independent of fixture file permissions");
});
test("isolated macOS CLI uses the explicit public system CA file without disabling TLS or importing owner trust material", () => {
  const environment = nativeEnvironment("/synthetic/own");
  assert.equal(environment["SSL_CERT_FILE"], process.platform === "darwin" ? "/private/etc/ssl/cert.pem" : undefined);
  for (const name of ["NODE_TLS_REJECT_UNAUTHORIZED", "SSL_CERT_DIR", "CODEX_CA_CERTIFICATE"]) assert.equal(environment[name], undefined);
  const profile = nativeSandboxProfile("/synthetic/own", [], 0, false, true);
  assert.ok(profile.includes('(allow file-read* (literal "/private/etc/ssl/cert.pem"))'));
  assert.ok(!profile.includes('(subpath "/Library/Keychains")'));
  assert.ok(!profile.includes('(subpath "/private/etc")'));
});
test("provider proxy rejects local, reserved, translated and tunnel addresses but accepts public IPv4 and IPv6", () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "172.16.1.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "198.18.0.1", "192.0.2.1", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1", "2001:0000:7f00:0001:0000:0000:0000:0001"]) assert.equal(isPublicProviderAddress(address), false, address);
  for (const address of ["1.1.1.1", "8.8.8.8", "2001:4860:4860::8888", "2606:4700:4700::1111"]) assert.equal(isPublicProviderAddress(address), true, address);
});
async function setup() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-native-test-"));
  const registry = new RuntimeRegistry({ definitions: BUILTIN_RUNTIME_DEFINITIONS.map(definition => ({ ...definition, command: process.execPath, fallbackCommands: [] })) });
  await registry.discoverExecutables();
  const runner = new FixtureNativeProcess();
  const a = new NativeAccountTools({ directory: path.join(directory, "a"), registry, runner });
  const b = new NativeAccountTools({ directory: path.join(directory, "b"), registry, runner });
  return { directory, runner, registry, a, b, async close() { await a.close(); await b.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}

test("Codex terminal usage reaches the owner meter through the actual career task adapter", async () => {
  const f = await setup();
  const meter = new ModelUsageMeter();
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: f.a, routing: {} as AgentRouting, scan: async () => {}, usage: meter });
  try {
    await f.a.authorizeApi("codex", authorization(), lease());
    const selected = { kind: "native" as const, runtimeId: "codex" };
    const runtime = await resolve(selected, lease(), { id: "synthetic", runtimeBinding: careerRuntimeBinding(selected) }, async () => {});
    f.runner.usage = { input_tokens: 1234, cached_input_tokens: 1000, output_tokens: 56 };
    const first = await runtime.reasoner("synthetic prompt", new AbortController().signal, "free_chat");
    f.runner.usage = { input_tokens: -1, output_tokens: 99 };
    const second = await runtime.reasoner("synthetic prompt", new AbortController().signal, "free_chat");
    const firstReceipt = providerJournalFields(first, 1).providerObservation?.nativeDispatch;
    const secondReceipt = providerJournalFields(second, 2).providerObservation?.nativeDispatch;
    assert.equal(firstReceipt?.mode, "one-shot-isolated");
    assert.equal(firstReceipt?.timeline?.deliveryPolicy,"not_requested");
    assert.equal(firstReceipt?.timeline?.firstHostReplyReleaseMs,null);
    assert.ok(typeof firstReceipt?.timeline?.terminalFrameMs==="number");
    assert.equal(secondReceipt?.timeline?.deliveryPolicy,"not_requested");
    assert.equal(providerJournalFields(first,1).providerObservation?.cachedInputTokens,1000);
    assert.equal(secondReceipt?.mode, "one-shot-isolated", "missing usage must not suppress a completed dispatch receipt");
    assert.match(firstReceipt!.dispatchId, /^[0-9a-f-]{36}$/);
    assert.notEqual(firstReceipt?.dispatchId, secondReceipt?.dispatchId);
    assert.equal(f.runner.executions.length, 2);
    assert.notEqual(f.runner.executions[0]!.directory, f.runner.executions[1]!.directory);
    for (const execution of f.runner.executions) await assert.rejects(fs.stat(execution.directory), /ENOENT/);
    const [entry] = meter.snapshot().models;
    assert.equal(entry?.calls, 2);
    assert.equal(entry?.metered, true);
    assert.equal(entry?.inputTokens, 1234);
    assert.equal(entry?.outputTokens, 56);
    assert.equal(meter.snapshot().telemetry?.codex?.cachedInputTokens,1000);
    assert.deepEqual(meter.snapshot().active, []);
    runtime.release?.();
  } finally { resolve.close(); await f.close(); }
});

test("task release aborts the isolated dispatcher and a released queued task never launches", { timeout: 15_000 }, async () => {
  const f = await setup(), meter = new ModelUsageMeter();
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: f.a, routing: {} as AgentRouting, scan: async () => {}, usage: meter });
  const gate = Promise.withResolvers<void>();
  try {
    await f.a.authorizeApi("codex", authorization(), lease());
    f.runner.gate = gate.promise;
    const selected = { kind: "native" as const, runtimeId: "codex" };
    const task = (id: string) => ({ id, runtimeBinding: careerRuntimeBinding(selected) });
    const first = await resolve(selected, lease(), task("first"), async () => {});
    const sibling = await resolve(selected, lease(), task("queued"), async () => {});
    const running = first.reasoner("first synthetic prompt", new AbortController().signal, "free_chat");
    const denied = assert.rejects(running, /native_task_binding_released/);
    while (!f.runner.executions.length) await new Promise<void>(done => setTimeout(done, 1));
    const queued = sibling.reasoner("queued synthetic prompt", new AbortController().signal, "free_chat");
    const deniedQueued = assert.rejects(queued, /native_task_binding_released/);
    while (meter.snapshot().active.length !== 2) await new Promise<void>(done => setTimeout(done, 1));
    const isolatedSignal = f.runner.executions[0]!.signal!;
    sibling.release?.(); assert.equal(isolatedSignal.aborted, false);
    await deniedQueued; // Do not wait for the original process to settle.
    assert.equal(meter.snapshot().active.length, 1);
    assert.equal(f.runner.executions.length, 1);
    first.release?.(); assert.equal(isolatedSignal.aborted, true);
    gate.resolve(); await denied;
    assert.equal(f.runner.executions.length, 1);
    assert.equal(meter.snapshot().models[0]?.calls, 2, "already-admitted work is not refunded on cancellation");
    assert.deepEqual(meter.snapshot().active, []);
    await assert.rejects(fs.stat(f.runner.executions[0]!.directory), /ENOENT/);
    assert.equal((await f.a.capabilities()).find(item => item.id === "codex")?.code, "needs_verification");
  } finally { gate.resolve(); resolve.close(); await f.close(); }
});

test("installed tools require fresh owner authorization; no shared environment/key/history import", async () => {
  const fixture = await setup();
  try {
    const statuses = await fixture.a.capabilities();
    for (const id of ["codex", "claude-code", "opencode", "gemini-cli"]) assert.equal(statuses.find(item => item.id === id)?.code, "needs_authorization");
    assert.equal(statuses.find(item => item.id === "pi")?.code, "adapter_missing");
    await assert.rejects(fixture.a.reasoner("codex", lease()), /authorization_required/);
    assert.equal(fixture.runner.executions.length, 0);
    const environment = nativeEnvironment("/synthetic/own");
    for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "NODE_OPTIONS", "SSH_AUTH_SOCK", "AWS_ACCESS_KEY_ID"]) assert.equal(environment[key], undefined);
    assert.equal(environment["CODEX_HOME"], path.join("/synthetic/own", "codex"));
    assert.equal(environment["CLAUDE_CODE_TMPDIR"], path.join("/synthetic/own", "tmp"), "Claude must not use its shared /tmp/claude-uid default");
  } finally { await fixture.close(); }
});

test("saved authorization remains visible and revocable when OS isolation later becomes unavailable", async () => {
  const f = await setup();
  try {
    await f.a.authorizeApi("opencode", authorization(), lease());
    f.runner.isolated = false;
    const blocked = (await f.a.capabilities()).find(item => item.id === "opencode");
    assert.equal(blocked?.code, "sandbox_unavailable"); assert.equal(blocked?.supported, false); assert.equal(blocked?.authorized, true);
    await f.a.disconnect("opencode", lease());
    assert.equal((await f.a.capabilities()).find(item => item.id === "opencode")?.authorized, false);
    assert.equal((await f.b.capabilities()).find(item => item.id === "opencode")?.authorized, false);
  } finally { await f.close(); }
});

for (const id of ["codex", "claude-code", "opencode", "gemini-cli"] as const) test(`${id}: production adapter with synthetic process verifies owner configuration, output protocol and revocation`, async () => {
  const f = await setup();
  try {
    await f.a.authorizeApi(id, authorization(), lease());
    assert.equal((await f.a.capabilities()).find(item => item.id === id)?.code, "needs_verification");
    assert.equal((await f.b.capabilities()).find(item => item.id === id)?.code, "needs_authorization");
    const run = await f.a.reasoner(id, lease());
    assert.equal(await run("only synthetic evidence", new AbortController().signal), f.runner.text);
    assert.equal((await f.a.capabilities()).find(item => item.id === id)?.code, "ready");
    const input = f.runner.executions[0]!;
    assert.ok(input.directory.startsWith(path.join(f.directory, "a")));
    assert.equal(input.stdin, "only synthetic evidence"); assert.ok(!input.args.includes("only synthetic evidence"));
    assert.equal(input.environment?.["OPENAI_API_KEY"], undefined);
    assert.ok(!JSON.stringify(await f.a.capabilities()).includes("synthetic-account-a-key"));
    await assertPrivateCredentialFile(path.join(f.directory, "a", id, "connection.json"));
    await f.a.disconnect(id, lease());
    await assert.rejects(run("late", new AbortController().signal), /authorization_changed/);
  } finally { await f.close(); }
});

test("logout invalidates both running and queued native calls, including A to B to A and an ignored abort", async () => {
  const f = await setup(); let release!: () => void;
  try {
    await f.a.authorizeApi("opencode", authorization(), lease());
    f.runner.gate = new Promise<void>(resolve => { release = resolve; });
    const run = await f.a.reasoner("opencode", lease());
    const first = run("first", new AbortController().signal); const rejected = assert.rejects(first);
    const queued = run("queued", new AbortController().signal); const rejectedQueued = assert.rejects(queued);
    while (!f.runner.executions.length) await new Promise(resolve => setTimeout(resolve, 1));
    await f.a.invalidateSession("session-a"); release();
    await Promise.all([rejected, rejectedQueued]);
    assert.equal(f.runner.executions.length, 1, "queued task never launched");
    assert.equal((await f.a.capabilities()).find(item => item.id === "opencode")?.code, "needs_verification");
    await assert.rejects(f.a.reasoner("opencode", lease()), /identity_changed/);
    const fresh = await f.a.reasoner("opencode", lease("session-a-returned")); assert.equal(await fresh("fresh", new AbortController().signal), f.runner.text);
  } finally { release?.(); await f.close(); }
});

test("canceling a queued native waiter settles immediately but preserves the physical process barrier", { timeout: 15_000 }, async () => {
  const f = await setup(), gate = Promise.withResolvers<void>();
  try {
    await f.a.authorizeApi("opencode", authorization(), lease());
    const run = await f.a.reasoner("opencode", lease());
    f.runner.gate = gate.promise;
    const first = run("first synthetic", new AbortController().signal);
    while (!f.runner.executions.length) await new Promise<void>(done => setTimeout(done, 1));
    const cancel = new AbortController();
    const queued = run("canceled synthetic", cancel.signal);
    const rejected = assert.rejects(queued, /native_task_binding_released/);
    cancel.abort(new NativeToolError("native_task_binding_released", 409));
    await rejected;
    const third = run("third synthetic", new AbortController().signal);
    assert.equal(f.runner.executions.length, 1);
    gate.resolve(); await Promise.all([first, third]);
    assert.deepEqual(f.runner.executions.map(execution => execution.stdin), ["first synthetic", "third synthetic"]);
    for (const execution of f.runner.executions) await assert.rejects(fs.stat(execution.directory), /ENOENT/);
  } finally { gate.resolve(); await f.close(); }
});

test("reauthorization and source cancellation reject late success without overwriting current credentials", async () => {
  const f = await setup(); let release!: () => void;
  try {
    await f.a.authorizeApi("claude-code", authorization(), lease());
    f.runner.gate = new Promise<void>(resolve => { release = resolve; });
    const run = await f.a.reasoner("claude-code", lease());
    const signal = new AbortController(); const result = run("synthetic", signal.signal); const denied = assert.rejects(result);
    while (!f.runner.executions.length) await new Promise(resolve => setTimeout(resolve, 1));
    signal.abort(); await f.a.authorizeApi("claude-code", authorization("synthetic-account-a-replacement"), lease()); release(); await denied;
    const raw = await fs.readFile(path.join(f.directory, "a", "claude-code", "connection.json"), "utf8");
    assert.match(raw, /synthetic-account-a-replacement/); assert.doesNotMatch(raw, /verifiedAt/);
  } finally { release?.(); await f.close(); }
});

test("native device login is session-scoped, file-only and cannot commit after logout", async () => {
  const f = await setup(); let release!: () => void;
  try {
    f.runner.deviceGate = new Promise<void>(resolve => { release = resolve; });
    await f.a.startDeviceLogin(lease());
    const login = await f.a.loginStatus(lease()); assert.equal(login.userCode, "ABCD-EFGH");
    assert.equal((await f.a.loginStatus(lease("other-session"))).userCode, undefined);
    const invalidating = f.a.invalidateSession("session-a"); release(); await invalidating;
    assert.equal((await f.a.capabilities()).find(item => item.id === "codex")?.code, "needs_authorization");
    await assert.rejects(fs.readFile(path.join(f.directory, "a", "codex", "auth.json")), /ENOENT/);
  } finally { release?.(); await f.close(); }
});

test("native device login creates a new owner-local auth home without reading global auth, and is usable after service recreation", async () => {
  const f = await setup();
  try {
    await f.a.startDeviceLogin(lease());
    for (let i = 0; i < 100 && (await f.a.loginStatus(lease())).state === "pending"; i++) await new Promise(resolve => setTimeout(resolve, 2));
    assert.equal((await f.a.loginStatus(lease())).state, "complete");
    assert.equal((await f.b.capabilities()).find(item => item.id === "codex")?.supported, false);
    const recreated = new NativeAccountTools({ directory: path.join(f.directory, "a"), registry: f.registry, runner: f.runner });
    try { const run = await recreated.reasoner("codex", lease()); assert.equal(await run("synthetic", new AbortController().signal), f.runner.text); } finally { await recreated.close(); }
  } finally { await f.close(); }
});

test("unavailable states are specific; sandbox failure never enables an unisolated fallback", async () => {
  const f = await setup();
  try {
    f.runner.isolated = false;
    assert.equal((await f.a.capabilities()).find(item => item.id === "codex")?.code, "sandbox_unavailable");
    await assert.rejects(f.a.authorizeApi("codex", authorization(), lease()), /sandbox_unavailable/);
    assert.equal(f.runner.executions.length, 0);
  } finally { await f.close(); }
});

async function helpFixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bm-help-refresh-"));
  const command = path.join(directory, "fixture-cli");
  await fs.writeFile(command, "");
  const registry = new RuntimeRegistry({definitions: BUILTIN_RUNTIME_DEFINITIONS
    .filter(d => d.id === "opencode" || d.id === "gemini-cli")
    .map(d => ({...d,command,fallbackCommands:[]}))});
  await registry.discoverExecutables();
  const runner = new FixtureNativeProcess();
  const seed = new NativeAccountTools({directory,registry,runner});
  const service = new NativeAccountTools({directory,registry,runner});
  t.after(async () => { await seed.close(); await service.close(); await fs.rm(directory,{recursive:true,force:true}); });
  for (const id of ["opencode","gemini-cli"]) await seed.authorizeApi(id,authorization(),lease());
  return {directory,runner,service};
}

test("native help failures block use but a fresh capability/profile read can recover existing authorizations", async t => {
  const {directory,runner,service} = await helpFixture(t);
  const original = runner.run.bind(runner);
  let failure = "timeout", calls = 0;
  runner.run = async input => {
    if (!input.args.includes("--help")) return original(input);
    calls++;
    if (failure === "incompatible") return "unsupported help";
    if (failure) throw new NativeToolError(failure);
    return original(input);
  };
  const profiles = await service.listProviderProfiles();
  for (const state of profiles.filter(p => p.installed)) {
    assert.match(state.unavailableReason ?? "",/检查超时/);
    assert.equal(state.supported,false);
    assert.equal(state.profiles[0]?.status,"unavailable");
    assert.equal(state.profiles[0]?.authorized,true);
  }
  assert.equal(calls,2);
  assert.ok((await service.capabilities()).every(c => c.code === "protocol_check_timeout" && !c.supported && c.authorized));
  await assert.rejects(service.reasoner("gemini-cli",lease()),/protocol_check_timeout/);
  failure = "runtime_terminated";
  const blocked = await service.capabilities();
  assert.ok(blocked.every(c => c.code === "runtime_terminated" && !c.supported && c.authorized));
  failure = "incompatible";
  await assert.rejects(service.reasoner("opencode",lease()),/protocol_incompatible/);
  assert.equal(runner.executions.length,0);
  failure = "";
  const refreshed = await service.listProviderProfiles();
  for (const state of refreshed.filter(p => p.installed)) {
    assert.equal(state.supported,true);
    assert.equal(state.profiles[0]?.status,"needs_verification");
  }
  const afterRecovery = calls;
  assert.ok((await service.capabilities()).every(c => c.code === "needs_verification" && c.supported));
  assert.equal(calls,afterRecovery,"successful checks remain cached for this executable");
  assert.equal((await fs.readdir(directory)).filter(file => file.startsWith("probe-")).length,0);
});

test("native help uses one read deadline across isolation and both providers; refresh joins outstanding checks", async t => {
  const {runner,service} = await helpFixture(t);
  const original = runner.run.bind(runner);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const calls: Array<{hosts:string[];timeoutMs?:number}> = [];
  t.mock.timers.enable({apis:["Date","setTimeout"],now:Date.now()});
  runner.isolation = async () => { t.mock.timers.tick(6_000); return true; };
  runner.run = async input => {
    calls.push({hosts:input.hosts,timeoutMs:input.timeoutMs});
    if (calls.length === 2) entered.resolve();
    input.signal?.addEventListener("abort",() => release.resolve(),{once:true});
    await release.promise;
    return original(input);
  };
  const list = service.capabilities();
  await entered.promise;
  t.mock.timers.tick(4_000);
  const pending = await list;
  assert.deepEqual(calls,[{hosts:[],timeoutMs:60_000},{hosts:[],timeoutMs:60_000}]);
  assert.ok(pending.every(c => c.code === "protocol_check_pending" && !c.supported && c.authorized));
  runner.isolation = async () => true;
  const refreshed = service.capabilities();
  release.resolve();
  assert.ok((await refreshed).every(c => c.code === "needs_verification" && c.supported));
  assert.equal(calls.length,2);
  assert.equal(runner.executions.length,0);
});

test("native help stays blocked while isolation is pending and shutdown reaps background checks", async t => {
  const {directory,runner,service} = await helpFixture(t);
  t.mock.timers.enable({apis:["setTimeout"]});
  const isolating = Promise.withResolvers<void>(), isolated = Promise.withResolvers<boolean>();
  runner.isolation = async () => { isolating.resolve(); return isolated.promise; };
  const blocked = assert.rejects(service.reasoner("opencode",lease()),/protocol_check_pending/);
  await isolating.promise;
  t.mock.timers.tick(10_000);
  await blocked;
  isolated.resolve(true);
  const entered = Promise.withResolvers<void>();
  let calls = 0, aborted = 0;
  runner.run = async input => {
    if (++calls === 2) entered.resolve();
    await new Promise<void>(resolve => input.signal?.addEventListener("abort",() => { aborted++; resolve(); },{once:true}));
    throw new NativeToolError("cancelled");
  };
  const list = service.listProviderProfiles();
  await entered.promise;
  t.mock.timers.tick(10_000);
  for (const state of (await list).filter(p => p.installed)) {
    assert.match(state.unavailableReason ?? "",/正在检查/);
    assert.equal(state.profiles[0]?.status,"unavailable");
    assert.equal(state.profiles[0]?.authorized,true);
  }
  await service.close();
  assert.equal(aborted,2);
  assert.equal((await fs.readdir(directory)).filter(file => file.startsWith("probe-")).length,0);
});

test("native help gates executable model discovery while keeping installed fallback catalogs", {skip:process.platform === "win32"}, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bm-help-discovery-"));
  const command = path.join(directory,"synthetic-claude");
  const marker = command + ".called";
  // Only discovery can launch this synthetic binary. Protocol checks use the
  // fixture runner. A positive control below proves the marker is observable.
  await fs.writeFile(command, "#!/bin/sh\nprintf '%s' \"$1\" > \"$0.called\"\nprintf \"%s\\n\" \"--model 'opus'\"\n",{mode:0o700});
  const registry = new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS
    .filter(d => d.id === "claude-code").map(d => ({...d,command,fallbackCommands:[]}))});
  await registry.discoverExecutables();
  const runner = new FixtureNativeProcess();
  const service = new NativeAccountTools({directory,registry,runner});
  t.after(async () => { await service.close(); await fs.rm(directory,{recursive:true,force:true}); });
  const original = runner.run.bind(runner);
  runner.run = async () => { throw new NativeToolError("timeout"); };
  for (const isolated of [false,true]) {
    runner.isolated = isolated;
    const list = await service.listProviderProfiles();
    const blocked = list.find(state => state.providerId === "claude-code");
    assert.equal(blocked?.supported,false);
    assert.deepEqual(blocked?.models,NATIVE_CLI_MODEL_CATALOGS["claude-code"]);
    assert.equal(list.find(state => state.providerId === "codex")?.models,undefined);
    await assert.rejects(fs.access(marker),{code:"ENOENT"});
  }
  runner.run = original;
  assert.equal((await service.providerProfilesState("claude-code")).supported,true);
  assert.equal(await fs.readFile(marker,"utf8"),"--help");
});

test("managed policy and OS termination are typed blockers, not missing authorization or ordinary version mismatch", async () => {
  const f = await setup();
  try {
    const original = f.runner.run.bind(f.runner);
    f.runner.run = async input => {
      if (input.args.includes("--bare") && input.args.includes("--help")) throw new NativeToolError("runtime_terminated");
      if (input.environment?.["BETTERME_NATIVE_API_KEY"] === "betterme-offline-preflight-only") throw new NativeToolError("managed_policy_unavailable");
      return original(input);
    };
    const statuses = await f.a.capabilities();
    assert.equal(statuses.find(item => item.id === "claude-code")?.code, "runtime_terminated");
    assert.equal(statuses.find(item => item.id === "codex")?.code, "managed_policy_unavailable");
    await assert.rejects(f.a.startDeviceLogin(lease()), /managed_policy_unavailable/);
    assert.equal(f.runner.deviceStarts, 0);
    assert.equal((await fs.readdir(path.join(f.directory, "a"))).some(name => name === "codex"), false);
  } finally { await f.close(); }
});

test("unsafe endpoints, client owner fields, absent consent and credential exfiltration are rejected", async () => {
  const f = await setup();
  try {
    for (const extra of [{ endpoint: "http://127.0.0.1:5179" }, { ownerId: "bob" }, { consent: false }, { endpoint: "https://name:secret@example.com" }]) {
      await assert.rejects(f.a.authorizeApi("opencode", { ...authorization(), ...extra }, lease()));
    }
    await f.a.authorizeApi("opencode", authorization(), lease()); f.runner.text = "synthetic-account-a-key";
    await assert.rejects((await f.a.reasoner("opencode", lease()))("synthetic", new AbortController().signal), /sensitive_output/);
  } finally { await f.close(); }
});

test("Claude native subscription metadata cannot enable tools or replace a completed reply", () => {
  const data = nativeFrames("claude-code", "synthetic"), lines = data.trim().split("\n");
  const allowed = JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed", isUsingOverage: false }, uuid: "synthetic" }) + "\n";
  const valid = new NativeOutput("claude-code"); valid.feed(lines.slice(0, -1).join("\n") + "\n" + allowed + lines.at(-1) + "\n");
  assert.equal(valid.finish(), "synthetic"); assert.throws(() => valid.feed(allowed), /protocol_violation/);
  for (const frame of [allowed.replace('"allowed"', '"rejected"'), allowed.replace('"uuid":"synthetic"', '"tool_use":{"name":"shell"}')]) {
    const denied = new NativeOutput("claude-code"); denied.feed(lines[0] + "\n"); assert.throws(() => denied.feed(frame));
  }
  const incomplete = new NativeOutput("claude-code"); incomplete.feed(lines[0] + "\n" + allowed); assert.throws(() => incomplete.finish(), /incomplete_result/);
});

test("optional provider session identity is checked within an isolated dispatch and never needed for resuming", () => {
  for (const id of ["codex", "claude-code", "opencode", "gemini-cli"] as const) {
    const field = id === "codex" ? "thread_id" : id === "opencode" ? "sessionID" : "session_id";
    const events = nativeFrames(id, "synthetic").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
    const valid = new NativeOutput(id);
    for (const event of events) valid.feed(JSON.stringify({ ...event, [field]: "fixture-session" }) + "\n");
    assert.equal(valid.finish(), "synthetic"); assert.equal(valid.providerSessionObserved, true);
    const changed = new NativeOutput(id);
    changed.feed(JSON.stringify({ ...events[0], [field]: "fixture-session" }) + "\n");
    assert.throws(() => changed.feed(JSON.stringify({ ...events[1], [field]: "other-session" }) + "\n"), /protocol_violation/);
    const absent = new NativeOutput(id); absent.feed(nativeFrames(id, "synthetic"));
    assert.equal(absent.finish(), "synthetic"); assert.equal(absent.providerSessionObserved, false);
  }
  const duplicate = new NativeOutput("codex"); duplicate.feed('{"type":"thread.started"}\n{"type":"turn.started"}\n');
  assert.throws(() => duplicate.feed('{"type":"turn.started"}\n'), /protocol_violation/);
  const missing = new NativeOutput("codex"); missing.feed('{"type":"thread.started"}\n');
  assert.throws(() => missing.feed('{"type":"turn.completed"}\n'), /protocol_violation/);
});

test("output decoders reject tools, duplicate completion, truncation and malformed JSON for every installed adapter", () => {
  for (const id of ["codex", "claude-code", "gemini-cli", "opencode"] as const) {
    const valid = new NativeOutput(id); const data = nativeFrames(id, "synthetic");
    for (const character of data) valid.feed(character); assert.equal(valid.finish(), "synthetic");
    const truncated = new NativeOutput(id); truncated.feed(data.split("\n").slice(0, -2).join("\n") + "\n"); assert.throws(() => truncated.finish());
    const tool = new NativeOutput(id); assert.throws(() => tool.feed('{"type":"tool_use","name":"read_file"}\n'));
    const duplicate = new NativeOutput(id); duplicate.feed(data); assert.throws(() => duplicate.feed('{"type":"result"}\n'));
  }
  const profile = nativeSandboxProfile("/synthetic/account-a/run", ["/synthetic/tool-code"], 12345);
  assert.doesNotMatch(profile, /subpath "\/private\/tmp"|subpath "\/Users"|subpath "\/System"|allow network-outbound\)/);
  assert.doesNotMatch(profile, /\(allow file-read-metadata\)/);
  assert.match(profile, /localhost:12345/);
});

test("NativeAccountTools reports Antigravity ACP readiness and authorization fingerprint when AntigravityAcpService is wired", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-native-agy-"));
  const tempHome = path.join(dir, "home");
  await fs.mkdir(tempHome, { recursive: true });
  let clockMs = 1_700_000_000_000;
  const acp = new AntigravityAcpService({
    ownerId: "owner-agy-test",
    directory: path.join(dir, "agy"),
    storageDirectory: path.join(dir, "agy"),
    homeDirectory: tempHome,
    appDataDir: "antigravity-cli",
    binaryPath: process.execPath,
    now: () => new Date(clockMs),
  });
  const registry = new RuntimeRegistry({
    definitions: BUILTIN_RUNTIME_DEFINITIONS.map((def) => ({
      ...def,
      command: process.execPath,
      fallbackCommands: [],
    })),
  });
  await registry.discoverExecutables();
  const native = new NativeAccountTools({
    directory: path.join(dir, "native"),
    registry,
    runner: new FixtureNativeProcess(),
    antigravity: acp,
  });
  try {
    const before = (await native.capabilities()).find((item) => item.id === "antigravity");
    assert.equal(before?.code, "needs_authorization");
    assert.equal(before?.supported, false);
    assert.equal(before?.authorized, false);

    await fs.mkdir(path.join(tempHome, ".gemini", "antigravity-cli"), { recursive: true });
    await fs.writeFile(path.join(tempHome, ".gemini", "antigravity-cli", "oauth_creds.json"), "{}", "utf8");
    clockMs += 31_000;

    const after = (await native.capabilities()).find((item) => item.id === "antigravity");
    assert.equal(after?.code, "ready");
    assert.equal(after?.supported, true);
    assert.equal(after?.authorized, true);
    assert.equal(after?.authorizationMode, "native");

    const pin = await native.authorizationFingerprint("antigravity", lease());
    assert.match(pin, /^[a-f0-9]{64}$/);
  } finally {
    await native.close();
    await acp.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("IsolatedNativeProcess tunnels allowlisted hosts via upstream HTTP CONNECT proxy while rejecting non-allowlisted hosts", async () => {
  const connectedTargets: string[] = [];
  const echoServer = net.createServer(socket => {
    socket.once("data", chunk => socket.end(chunk));
  });
  await new Promise<void>(resolve => echoServer.listen(0, "127.0.0.1", resolve));
  const echoAddress = echoServer.address();
  assert.ok(echoAddress && typeof echoAddress === "object");

  const proxyServer = http.createServer((_req, res) => {
    res.writeHead(403);
    res.end();
  });
  proxyServer.on("connect", (req, client, head) => {
    connectedTargets.push(req.url ?? "");
    const target = net.connect({ host: "127.0.0.1", port: echoAddress.port });
    target.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) target.write(head);
      client.pipe(target);
      target.pipe(client);
    });
    target.on("error", () => client.destroy());
    client.on("error", () => target.destroy());
  });
  await new Promise<void>(resolve => proxyServer.listen(0, "127.0.0.1", resolve));
  const proxyAddress = proxyServer.address();
  assert.ok(proxyAddress && typeof proxyAddress === "object");

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-native-proxy-test-"));
  try {
    const runner = new IsolatedNativeProcess({
      resolveUpstreamProxy: async () => new URL(`http://127.0.0.1:${proxyAddress.port}`),
    });
    if (!(await runner.isolation())) return;

    const childScript = `
      const net = require("node:net");
      const proxyUrl = new URL(process.env.HTTPS_PROXY);
      const auth = Buffer.from(decodeURIComponent(proxyUrl.username) + ":" + decodeURIComponent(proxyUrl.password)).toString("base64");
      function sendConnect(host) {
        return new Promise((resolve, reject) => {
          const sock = net.connect({ host: proxyUrl.hostname, port: Number(proxyUrl.port) });
          sock.once("connect", () => {
            sock.write("CONNECT " + host + ":443 HTTP/1.1\\r\\nHost: " + host + ":443\\r\\nProxy-Authorization: Basic " + auth + "\\r\\n\\r\\n");
          });
          let buf = "";
          sock.on("data", chunk => {
            buf += chunk.toString();
            if (buf.includes("200 Connection Established")) {
              sock.write("PING_ALLOWLISTED");
            } else if (buf.includes("403 Forbidden")) {
              sock.destroy();
              resolve("DENIED");
            }
            if (buf.includes("PING_ALLOWLISTED")) {
              sock.destroy();
              resolve("TUNNELED");
            }
          });
          sock.once("error", reject);
        });
      }
      Promise.all([sendConnect("auth.openai.com"), sendConnect("evil.example.com")]).then(([a, b]) => {
        process.stdout.write(a + "," + b);
      });
    `;
    const stdout = await runner.run({
      command: process.execPath,
      args: ["-e", childScript],
      directory: tempDir,
      hosts: ["auth.openai.com"],
      timeoutMs: 10_000,
    });
    assert.equal(stdout.trim(), "TUNNELED,DENIED");
    assert.deepEqual(connectedTargets, ["auth.openai.com:443"]);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
    await new Promise<void>(resolve => proxyServer.close(() => resolve()));
    await new Promise<void>(resolve => echoServer.close(() => resolve()));
  }
});

test("startDeviceLogin sets runtimeId codex, allows Codex login hosts, and preserves safe errorCode on failure", async () => {
  const f = await setup();
  try {
    const originalRun = f.runner.run.bind(f.runner);
    let seenHosts: string[] = [];
    f.runner.run = async input => {
      if (input.args.includes("--device-auth")) {
        seenHosts = [...input.hosts];
        throw new NativeToolError("network_proxy_blocked");
      }
      return originalRun(input);
    };
    const started = await f.a.startDeviceLogin(lease());
    assert.equal(started.runtimeId, "codex");
    for (let i = 0; i < 100 && (await f.a.loginStatus(lease())).state === "pending"; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const status = await f.a.loginStatus(lease());
    assert.equal(status.state, "failed");
    assert.equal(status.runtimeId, "codex");
    assert.equal(status.errorCode, "network_proxy_blocked");
    assert.deepEqual(seenHosts, ["auth.openai.com", "chatgpt.com", "api.openai.com"]);
  } finally {
    await f.close();
  }
});

test("providerProxy tears down the client tunnel immediately when an upstream connection resets", async () => {
  const dropServer = net.createServer(socket => {
    socket.once("data", () => socket.resetAndDestroy());
  });
  await new Promise<void>(resolve => dropServer.listen(0, "127.0.0.1", resolve));
  const dropAddress = dropServer.address();
  assert.ok(dropAddress && typeof dropAddress === "object");

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-native-drop-test-"));
  try {
    const runner = new IsolatedNativeProcess({
      connectProvider: async () => net.connect({ host: "127.0.0.1", port: dropAddress.port }),
    });
    if (!(await runner.isolation())) return;

    const childScript = `
      const net = require("node:net");
      const proxyUrl = new URL(process.env.HTTPS_PROXY);
      const auth = Buffer.from(decodeURIComponent(proxyUrl.username) + ":" + decodeURIComponent(proxyUrl.password)).toString("base64");
      const sock = net.connect({ host: proxyUrl.hostname, port: Number(proxyUrl.port) });
      sock.once("connect", () => {
        sock.write("CONNECT auth.openai.com:443 HTTP/1.1\\r\\nHost: auth.openai.com:443\\r\\nProxy-Authorization: Basic " + auth + "\\r\\n\\r\\n");
      });
      let established = false;
      sock.on("data", chunk => {
        if (!established && chunk.toString().includes("200 Connection Established")) {
          established = true;
          sock.write("HELLO");
        }
      });
      sock.on("close", () => {
        process.stdout.write("CLOSED");
        process.exit(0);
      });
    `;
    const stdout = await runner.run({
      command: process.execPath,
      args: ["-e", childScript],
      directory: tempDir,
      hosts: ["auth.openai.com"],
      timeoutMs: 5_000,
    });
    assert.equal(stdout.trim(), "CLOSED");
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
    await new Promise<void>(resolve => dropServer.close(() => resolve()));
  }
});

test("Claude 2.1.330 startup UI invalidation admits only one exact inert metadata envelope before init",()=>{
 const data=nativeFrames("claude-code","synthetic response"),init=data.trim().split("\n")[0]!+"\n";
 const harmless={type:"system",subtype:"ui_invalidate",event:"ui.render",session_id:"fixture-session",uuid:"fixture-event"};
 const line=(v:unknown)=>JSON.stringify(v)+"\n";
 const valid=new NativeOutput("claude-code");valid.feed(line(harmless));assert.equal(valid.acceptedReply,"");assert.equal(valid.dispatchStarted,false);valid.feed(data);assert.equal(valid.finish(),"synthetic response");
 for(const bad of [{...harmless,event:"tool.use"},{...harmless,tool_use:{name:"shell"}},{...harmless,uuid:undefined}])assert.throws(()=>new NativeOutput("claude-code").feed(line(bad)));
 const duplicate=new NativeOutput("claude-code");duplicate.feed(line(harmless));assert.throws(()=>duplicate.feed(line(harmless)),/protocol_violation/);
 const late=new NativeOutput("claude-code");late.feed(init);assert.throws(()=>late.feed(line(harmless)),/protocol_violation/);
});

test("Claude API error metadata reports only trusted HTTP status, never text or tool output",()=>{
 const initial=nativeFrames("claude-code","fixture").trim().split("\n")[0]!+"\n";
 const line=(v:unknown)=>JSON.stringify(v)+"\n";
 for(const status of [400,401,429,503]){
  const decoder=new NativeOutput("claude-code");decoder.feed(initial);
  const event={type:"assistant",is_api_error_message:true,api_error_status:status,error:"synthetic-private-message",message:{content:[{type:"text",text:"synthetic-private-message"}]}};
  assert.throws(()=>decoder.feed(line(event)),e=>e instanceof NativeToolError&&e.status===status&&e.code===(status===429?"rate_limited":`model_provider_${status}`)&&!String(e).includes("synthetic-private-message"));
  assert.equal(decoder.acceptedReply,"");
 }
 const late=new NativeOutput("claude-code");late.feed(initial);assert.throws(()=>late.feed(line({type:"result",subtype:"success",is_error:true,api_error_status:400,result:"synthetic-private-message"})),e=>e instanceof NativeToolError&&e.code==="model_provider_400"&&!String(e).includes("synthetic-private-message"));
 const unsafe=new NativeOutput("claude-code");unsafe.feed(initial);assert.throws(()=>unsafe.feed(line({type:"assistant",is_api_error_message:true,api_error_status:400,message:{content:[{type:"tool_use"}]}})),/native_tools_denied/);
 const unknown=new NativeOutput("claude-code");unknown.feed(initial);assert.throws(()=>unknown.feed(line({type:"assistant",is_api_error_message:true,api_error_status:200,message:{content:[{type:"text",text:"synthetic-private-message"}]}})),/native_provider_error/);
});

test("Claude decoder diagnosis is finite; raw unknown subtype, text, sessions and tools cannot leak",()=>{
 const line=(v:unknown)=>JSON.stringify(v)+"\n";const init={type:"system",subtype:"init",tools:[],mcp_servers:[],plugins:[],session_id:"fixture-session"};
 const cases:[string,unknown[],string, string][]=[
  ["invalid_json",[],"{not-json synthetic-secret\n","none"],
  ["invalid_session",[init],line({type:"assistant",session_id:"synthetic-secret",message:{content:[]}}),"assistant"],
  ["duplicate_init",[init],line(init),"system"],
  ["init_tools",[],line({...init,tools:["shell"]}),"system"],
  ["init_mcp",[],line({...init,mcp_servers:["synthetic-secret"]}),"system"],
  ["init_plugins",[],line({...init,plugins:["synthetic-secret"]}),"system"],
  ["preinit_event",[],line({type:"assistant",message:{content:[]}}),"assistant"],
  ["assistant_content",[init],line({type:"assistant",message:{content:[{type:"tool_use",name:"synthetic-secret"}]}}),"assistant"],
  ["user_result",[init],line({type:"user",message:{content:[{type:"tool_result",result:"synthetic-secret"}]}}),"user"],
  ["system_subtype",[init],line({type:"system",subtype:"synthetic-secret"}),"system"],
  ["final_result",[init],line({type:"result",subtype:"synthetic-secret",is_error:false}),"result"],
  ["unknown_event",[init],line({type:"synthetic-secret"}),"unknown"],
 ];
 for(const [stage,prefix,invalid,eventType] of cases){
  const decoder=new NativeOutput("claude-code");for(const e of prefix)decoder.feed(line(e));
  assert.throws(()=>decoder.feed(invalid),error=>{const issue=nativeProtocolIssueReceipt(error);assert.ok(issue);assert.equal(issue.stage,stage);assert.equal(issue.eventType,eventType);assert.doesNotMatch(JSON.stringify(issue),/synthetic-secret|fixture-session/);assert.equal(CareerTaskEventTraceSchema.safeParse({generation:1,nativeProtocolIssue:issue}).success,true);return true;});
 }
 const multiple=new NativeOutput("claude-code");multiple.feed(line(init)+line({type:"assistant",message:{content:[{type:"thinking",thinking:"synthetic-secret"},{type:"redacted_thinking",data:"synthetic-secret"}]}})+line({type:"assistant",message:{content:[{type:"text",text:"fixture"}]}})+line({type:"result",subtype:"success",is_error:false,result:"fixture"}));assert.equal(multiple.finish(),"fixture");
 assert.throws(()=>multiple.feed(line({type:"result",result:"synthetic-secret"})),error=>nativeProtocolIssueReceipt(error)?.stage==="postterminal");
});

test("Claude decoder diagnosis survives isolated runtime and correlates to the owner terminal trace",async()=>{
 const f=await setup();const kernel=new AgentTaskKernel({directory:path.join(f.directory,"kernel"),ownerId:"synthetic-claude-issue"});
 try{
  const access=lease();await f.a.authorizeApi("claude-code",authorization(),access);
  const original=f.runner.run.bind(f.runner);f.runner.run=async input=>{if(input.args.includes("--help"))return original(input);f.runner.executions.push(input);input.onOutput?.('{"type":"system","subtype":"init","tools":[],"mcp_servers":[],"plugins":[]}\n{"type":"system","subtype":"status","status":"synthetic-private-value"}\n');return "";};
  const selected={kind:"native" as const,runtimeId:"claude-code"};const binding=careerRuntimeBinding(selected);
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture",objective:"fixture",idempotencyKey:"fixture-claude-issue",consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60_000},conversation:{messages:[{id:"u",role:"user",content:"Explain a fictional English phrase; no private sources."}]}},access));
  const resolve=createCareerTaskRuntimeResolver({nativeTools:f.a,routing:{} as AgentRouting,scan:async()=>{}});const runtime=await resolve(selected,access,task,async()=>{});
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"failed");assert.equal(done.error,"native_cli_claude_protocol_violation_system_subtype");assert.equal(done.usage.modelCalls,1);assert.equal(done.usage.toolCalls,0);
  const terminal=done.events.at(-1)!;assert.equal(terminal.kind,"stopped");assert.ok(terminal.trace?.resultOf);assert.deepEqual(terminal.trace?.nativeProtocolIssue,{version:1,executorId:"claude-code",stage:"system_subtype",eventType:"system",systemSubtype:"status"});
  assert.equal(CareerTaskEventTraceSchema.safeParse({...terminal.trace,nativeProtocolIssue:{...terminal.trace?.nativeProtocolIssue,raw:"synthetic-private-value"}}).success,false);
  assert.doesNotMatch(JSON.stringify(terminal.trace),/synthetic-private-value/);assert.equal(f.runner.executions.length,1);
 }finally{await kernel.close();await f.close();}
});

test("Claude thinking progress accepts only bounded numeric metadata after init and never exposes reasoning",()=>{
 const line=(v:unknown)=>JSON.stringify(v)+"\n";const init={type:"system",subtype:"init",tools:[],mcp_servers:[],plugins:[],session_id:"fixture-session"};
 const progress={type:"system",subtype:"thinking_tokens",estimated_tokens:12,estimated_tokens_delta:4,session_id:"fixture-session",uuid:"fixture-event"};
 const decoder=new NativeOutput("claude-code");decoder.feed(line(init)+line(progress)+line({...progress,estimated_tokens:13,estimated_tokens_delta:1}));
 assert.equal(decoder.acceptedReply,"");decoder.feed(line({type:"assistant",message:{content:[{type:"thinking",thinking:"synthetic private reasoning"},{type:"text",text:"fixture"}]}})+line({type:"result",subtype:"success",is_error:false,result:"fixture"}));assert.equal(decoder.finish(),"fixture");
 for(const invalid of [{...progress,estimated_tokens:"synthetic-secret"},{...progress,estimated_tokens:1e30},{...progress,estimated_tokens_delta:-1},{...progress,thinking:"synthetic-secret"}]){const denied=new NativeOutput("claude-code");denied.feed(line(init));assert.throws(()=>denied.feed(line(invalid)),error=>nativeProtocolIssueReceipt(error)?.systemSubtype==="thinking_tokens");assert.equal(denied.acceptedReply,"");}
 assert.throws(()=>new NativeOutput("claude-code").feed(line(progress)),error=>nativeProtocolIssueReceipt(error)?.stage==="preinit_event");
});
