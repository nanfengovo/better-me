import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import type { AntigravityAcpState, UnderstandingCapability } from "@better-me/agent-contracts";
import type { AntigravityAcpClient, AntigravityLoginOptions } from "../src/services/acp-client";
import type { UnderstandingClient, NativeApiAuthorization } from "../src/services/understanding-client";
registerHooks({ load(url, context, next) { return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context); } });
const dom = new Window({ url: "https://native-synthetic.invalid" });
const React = await import("react");
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement, Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true })) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createElement: h, act, StrictMode } = React;
const { createRoot } = await import("react-dom/client");
const { NativeToolConnections } = await import("../src/components/NativeToolConnections");
const { AntigravityQuickLoginBar } = await import("../src/components/composer/AntigravityQuickLoginBar");
const { describeTaskIssue, AgentTaskClientError } = await import("../src/services/agent-task-transport");
const { buildCompanionTaskGuidance } = await import("../src/lib/agent-guidance");
const { isQuotaOrRateLimitError } = await import("../src/lib/quota-fallback");
const { describeNativeLoginFailure, nativeToolStatus } = await import("../src/lib/native-tool-status");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const items: UnderstandingCapability[] = [
  { id: "codex", name: "Codex", available: true, supported: false, code: "needs_authorization", authMethods: ["device", "api-key"], reason: "请为本账号单独登录。" },
  { id: "opencode", name: "OpenCode", available: true, supported: true, code: "needs_verification", authMethods: ["api-key"], reason: "保存凭据不代表供应商已连接。" },
  { id: "pi", name: "Pi", available: false, supported: false, code: "not_installed", authMethods: [] },
];
function fixture() {
  const saved: NativeApiAuthorization[] = [], disconnected: string[] = [];
  let loginStarts = 0, changes = 0, cancelled = 0, release: (() => void) | undefined, saveSignal: AbortSignal | undefined;
  const unused = async (): Promise<never> => { throw new Error("unrelated client method used"); };
  const client: UnderstandingClient = { createSession: unused, getSession: unused, updateSource: unused, addGrant: unused, revokeGrant: unused, startTurn: unused, confirm: unused, cancel: unused, getCapabilities: async () => items,
    authorizeNative: async (_id, input, signal) => { saved.push(input); saveSignal = signal; if (release) await new Promise<void>(resolve => { release = resolve; }); return { saved: true }; },
    disconnectNative: async id => { disconnected.push(id); },
    startNativeLogin: async () => { loginStarts++; return { state: "pending", verificationUrl: "https://auth.openai.com/codex/device", userCode: "TEST-ONLY" }; },
    getNativeLogin: async () => ({ state: "pending", verificationUrl: "https://auth.openai.com/codex/device", userCode: "TEST-ONLY" }),
    cancelNativeLogin: async () => { cancelled++; },
  };
  return { client, saved, disconnected, onChange: () => { changes++; }, get changes() { return changes; }, get loginStarts() { return loginStarts; }, get cancelled() { return cancelled; }, get saveSignal() { return saveSignal; }, defer() { release = () => {}; }, release() { release?.(); } };
}
let root: ReturnType<typeof createRoot> | undefined;
async function flush(action: () => void = () => {}) { await act(async () => { action(); await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function render(f: ReturnType<typeof fixture>, key = "alice", capabilities = items) {
  if (!root) { const main = dom.document.createElement("main"); dom.document.body.append(main); root = createRoot(main as unknown as Element); }
  await flush(() => root!.render(h(StrictMode, {}, h(NativeToolConnections, { key, items: capabilities, client: f.client, onChange: f.onChange }))));
}
function button(text: string) { const result = [...dom.document.querySelectorAll("button")].find(value => value.textContent === text); assert.ok(result, text); return result; }
async function fill(selector: string, value: string) {
  const input = dom.document.querySelector(selector); assert.ok(input, selector);
  await flush(() => { Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new dom.Event("input", { bubbles: true })); });
}
async function unmount() { await act(async () => { root?.unmount(); root = undefined; }); dom.document.body.replaceChildren(); }
afterEach(async () => { await unmount(); assert.equal(dom.localStorage.length, 0, "keys and device codes must not be persisted in browser storage"); });
after(() => { dom.happyDOM.abort(); for (const [key, value] of originals) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); } });

test("all unavailable reasons have distinct labels; rendering does not initiate authorization", async () => {
  const f = fixture(); await render(f); assert.equal(f.loginStarts, 0); assert.equal(f.saved.length, 0);
  const codes = ["ready", "needs_authorization", "needs_verification", "authorization_pending", "not_installed", "adapter_missing", "sandbox_unavailable", "protocol_incompatible", "managed_policy_unavailable", "runtime_terminated"] as const;
  assert.equal(new Set(codes.map(code => nativeToolStatus({ ...items[0]!, code }))).size, codes.length);
  assert.match(dom.document.body.textContent!, /待本账号授权/); assert.match(dom.document.body.textContent!, /未安装/);
});
test("slow CLI startup is distinct from incompatibility and cannot initiate authorization", async () => {
  const f = fixture();
  const pending = { ...items[1]!, code: "protocol_check_pending", supported: false, reason: undefined } as const;
  const timeout = { ...items[0]!, code: "protocol_check_timeout", supported: false, reason: undefined } as const;
  await render(f, "alice", [pending, timeout]);
  assert.match(dom.document.body.textContent!, /正在检查 CLI/);
  assert.match(dom.document.body.textContent!, /CLI 检查超时/);
  assert.doesNotMatch(dom.document.body.textContent!, /不兼容|独立 API 授权|为本账号登录/);
  assert.match(nativeToolStatus(pending, (_zh, en) => en), /Checking/);
  assert.match(nativeToolStatus(timeout, (_zh, en) => en), /timed out/);
  await render(f, "alice", [items[1]!]);
  assert.ok(button("独立 API 授权"));
  await flush(() => button("独立 API 授权").click());
  assert.ok(dom.document.querySelector("form.native-tool-form"));
  await render(f, "alice", [pending]);
  assert.equal(dom.document.querySelector("form.native-tool-form"), null);
  assert.equal(f.loginStarts + f.saved.length + f.disconnected.length, 0);
});
test("F21: English UI shows no Chinese in tool status, actions or the API form", async () => {
  const codes = ["ready", "needs_authorization", "needs_verification", "authorization_pending", "not_installed", "adapter_missing", "sandbox_unavailable", "protocol_incompatible", "managed_policy_unavailable", "runtime_terminated"] as const;
  const translate = (_zh: string, en: string) => en;
  const english = codes.map(code => nativeToolStatus({ ...items[0]!, code }, translate));
  assert.equal(new Set(english).size, codes.length); for (const label of english) assert.doesNotMatch(label, /[\u4e00-\u9fff]/);
  const f = fixture(); const main = dom.document.createElement("main"); dom.document.body.append(main); root = createRoot(main as unknown as Element);
  const english2 = items.map(({ reason: _reason, ...item }) => item);
  await flush(() => root!.render(h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "light", reduceMotion: true } }, h(NativeToolConnections, { items: english2, client: f.client, onChange: f.onChange }))));
  assert.ok(button("Sign in to Codex for this account")); await flush(() => button("Separate API authorization").click());
  assert.doesNotMatch(dom.document.body.textContent!, /[\u4e00-\u9fff]/); assert.match(dom.document.body.textContent!, /Save authorization for this account/);
  assert.equal(f.loginStarts, 0); assert.equal(f.saved.length, 0);
});
test("native Codex login renders inline inside the Codex item, offers copy code, and surfaces failure guidance", async () => {
  const f = fixture();
  let copied = "";
  const originalClipboard = Object.getOwnPropertyDescriptor(dom.navigator, "clipboard");
  Object.defineProperty(dom.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (value: string) => { copied = value; } },
  });
  let pollFailed = false;
  f.client.getNativeLogin = async () =>
    pollFailed
      ? { state: "failed", runtimeId: "codex", errorCode: "network_proxy_blocked" }
      : { state: "pending", runtimeId: "codex", verificationUrl: "https://auth.openai.com/codex/device", userCode: "TEST-ONLY" };

  try {
    await render(f);
    await flush(() => button("为本账号登录 Codex").click());
    const listItems = [...dom.document.querySelectorAll(".native-tool-connections > ul > li")];
    assert.ok(listItems[0], "Codex list item should exist");
    assert.ok(listItems[0]!.querySelector("section.native-tool-device"), "device login section should render inline inside Codex <li>");
    assert.ok(button("复制设备码"));
    await flush(() => button("复制设备码").click());
    assert.equal(copied, "TEST-ONLY");
    assert.ok(button("已复制"));

    pollFailed = true;
    for (let i = 0; i < 15 && !listItems[0]!.querySelector('[role="status"]'); i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
    }
    const statusBanner = listItems[0]!.querySelector('[role="status"]');
    assert.ok(statusBanner, "failure status notice should render inside the Codex <li>");
    assert.match(statusBanner!.textContent!, /TUN 虚拟 IP/);

    const enMsg = describeNativeLoginFailure("network_proxy_blocked", (_zh, en) => en);
    assert.doesNotMatch(enMsg, /[\u4e00-\u9fff]/);
    assert.match(enMsg, /HTTP proxy/);
  } finally {
    if (originalClipboard) Object.defineProperty(dom.navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(dom.navigator, "clipboard");
  }
});

test("native Codex login hydrates when authorization_pending is rendered and manual check completes transition", async () => {
  const f = fixture();
  let completed = false;
  f.client.getNativeLogin = async () =>
    completed
      ? { state: "complete", runtimeId: "codex" }
      : { state: "pending", runtimeId: "codex", verificationUrl: "https://auth.openai.com/codex/device", userCode: "HYDR-ATE01" };

  await render(f, "alice", [
    { ...items[0]!, code: "authorization_pending", reason: "等待本账号完成官方原生登录；尚未允许读取资料。" },
  ]);
  assert.match(dom.document.body.textContent!, /HYDR-ATE01/);
  assert.ok(button("立即检查状态"));

  completed = true;
  await flush(() => button("立即检查状态").click());
  assert.ok(f.changes >= 1);
  assert.match(dom.document.body.textContent!, /本账号的原生登录已保存/);
});

test("native Codex login is explicit, scoped and cancellable under React StrictMode", async () => {
  const f = fixture(); await render(f); await flush(() => button("为本账号登录 Codex").click());
  assert.equal(f.loginStarts, 1); assert.match(dom.document.body.textContent!, /TEST-ONLY/);
  assert.equal(dom.document.querySelector("a")?.getAttribute("href"), "https://auth.openai.com/codex/device");
  await flush(() => button("取消本次登录").click()); assert.equal(f.cancelled, 1); assert.doesNotMatch(dom.document.body.textContent!, /TEST-ONLY/);
});
test("a blocked installed tool still allows revoking its existing owner authorization", async () => {
  const f = fixture(); await render(f, "alice", [{ ...items[0]!, supported: false, authorized: true, code: "managed_policy_unavailable" }]);
  assert.equal(dom.document.querySelectorAll("button").length, 1);
  await flush(() => button("撤销本账号授权").click()); assert.deepEqual(f.disconnected, ["codex"]);
});
test("API authorization requires explicit consent and model; key clears on save", async () => {
  const f = fixture(); await render(f); await flush(() => button("独立 API 授权").click());
  assert.equal(button("保存本账号授权").disabled, true);
  await fill('input[type="password"]', "synthetic-only-key"); await fill('input[placeholder="填写本工具实际支持的模型"]', "synthetic-model");
  assert.equal(button("保存本账号授权").disabled, true);
  await flush(() => dom.document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await flush(() => dom.document.querySelector("form")!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(f.saved.length, 1); assert.equal(f.saved[0]!.mode,"api-key"); if(f.saved[0]!.mode==="api-key")assert.equal(f.saved[0]!.apiKey, "synthetic-only-key"); assert.equal(f.saved[0]!.consent, true);
  assert.equal(dom.document.querySelector('input[type="password"]'), null); assert.match(dom.document.body.textContent!, /还没有调用模型/);
});
test("identity switch aborts pending save and discards stale completion without refreshing another account", async () => {
  const f = fixture(); f.defer(); await render(f);
  await flush(() => button("独立 API 授权").click()); await fill('input[type="password"]', "synthetic-only-key"); await fill('input[placeholder="填写本工具实际支持的模型"]', "synthetic-model");
  await flush(() => dom.document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await flush(() => dom.document.querySelector("form")!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(dom.document.querySelector<HTMLInputElement>('input[type="password"]')?.value, "");
  await render(f, "bob"); assert.equal(f.saveSignal?.aborted, true); await flush(() => f.release()); assert.equal(f.changes, 0);
  assert.doesNotMatch(dom.document.body.textContent!, /凭据已保存/);
});
test("revocation targets only selected tool and cancellation discards typed key", async () => {
  const f = fixture(); await render(f);
  await flush(() => button("撤销本账号授权").click()); assert.deepEqual(f.disconnected, ["opencode"]);
  await flush(() => button("独立 API 授权").click()); await fill('input[type="password"]', "synthetic-discard-key");
  await flush(() => button("取消").click()); await flush(() => button("独立 API 授权").click());
  assert.equal(dom.document.querySelector<HTMLInputElement>('input[type="password"]')?.value, ""); assert.equal(f.saved.length, 0);
});

test("Claude subscription native login shows the official code entry without creating or persisting an API key", async () => {
  const f = fixture(); let submitted = "";
  const login = { state: "pending" as const, runtimeId: "claude-code" as const, acceptsCode: true, verificationUrl: "https://claude.com/cai/oauth/authorize?response_type=code&state=synthetic-state" };
  f.client.startNativeLogin = async (_signal, id) => { assert.equal(id, "claude-code"); return login; };
  f.client.getNativeLogin = async () => login;
  f.client.submitNativeCode = async code => { submitted = code; };
  await render(f, "alice", [{ id: "claude-code", name: "Claude Code", available: true, supported: false, code: "needs_authorization", authMethods: ["browser", "api-key"] }]);
  await flush(() => button("为本账号登录 Claude 订阅").click());
  assert.match(dom.document.querySelector("a")!.href, /^https:\/\/claude\.com\/cai\/oauth\/authorize/);
  await fill('input[type="password"]', "synthetic-code#synthetic-state");
  await flush(() => dom.document.querySelector("form")!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true })));
  assert.equal(submitted, "synthetic-code#synthetic-state"); assert.equal(dom.document.querySelector<HTMLInputElement>('input[type="password"]')!.value, ""); assert.equal(f.saved.length, 0);
  await flush(() => button("取消本次登录").click()); assert.equal(dom.document.querySelector('input[type="password"]'), null);
});

test("Antigravity card renders verified ACP status, probe action, isolated secondary slot form, and full English parity", async () => {
  const f = fixture();
  let probes = 0;
  const logins: Array<{ method?: string; options?: AntigravityLoginOptions }> = [];
  const acpState: AntigravityAcpState = {
    available: true,
    installed: true,
    authenticated: true,
    activeProfileId: "default",
    profiles: [
      {
        id: "default",
        label: "默认主账号",
        isDefault: true,
        authenticated: true,
        status: "ready",
        createdAt: "2026-12-08T00:00:00.000Z",
        tier: { id: "pro", name: "Google AI Pro" },
      },
    ],
    models: [
      {
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        shortName: "4 Neon",
        family: "gemini",
        supportedEfforts: ["low", "medium", "high", "xhigh"],
        isOrchestrator: false,
      },
    ],
    defaultModelId: "gemini-4-neon",
    defaultEffort: "high",
    tier: { id: "pro", name: "Google AI Pro" },
    checkedAt: "2026-12-08T00:00:00.000Z",
  };
  const acpClient: AntigravityAcpClient = {
    state: async () => acpState,
    probe: async () => { probes++; return acpState; },
    models: async () => acpState,
    login: async (method, _signal, options) => {
      logins.push({ method, options });
      return {
        status: "completed",
        authenticated: true,
        profileId: options?.newProfile ? "agy_test01" : "default",
        message: "ok",
      };
    },
    selectProfile: async () => acpState,
    deleteProfile: async () => acpState,
  };
  const agyItems: UnderstandingCapability[] = [
    {
      id: "antigravity",
      name: "Antigravity",
      available: true,
      supported: true,
      authorized: true,
      authorizationMode: "native",
      code: "ready",
      authMethods: ["browser"],
      model: "gemini-4-neon (high)",
    },
  ];

  const main = dom.document.createElement("main");
  dom.document.body.append(main);
  root = createRoot(main as unknown as Element);
  await flush(() => root!.render(h(StrictMode, {}, h(NativeToolConnections, { items: agyItems, client: f.client, acpClient, onChange: f.onChange }))));
  assert.match(dom.document.body.textContent!, /已验证 · 本账号可用/);
  assert.doesNotMatch(dom.document.body.textContent!, /尚未接入|为本账号登录 Claude 订阅/);

  await flush(() => button("验证 ACP 协议").click());
  assert.equal(probes, 1);
  assert.match(dom.document.body.textContent!, /Antigravity ACP 协议握手通过/);

  await flush(() => button("新建隔离副号").click());
  await fill('input[placeholder*="个人副号"]', "个人副号");
  await flush(() => button("创建隔离槽位并登录").click());
  assert.equal(logins.length, 1);
  assert.deepEqual(logins[0], { method: "oauth-personal", options: { newProfile: true, label: "个人副号" } });

  await flush(() => root!.render(
    h(UiPreferencesProvider, { initialPreferences: { locale: "en", theme: "light", reduceMotion: true } },
      h(NativeToolConnections, { items: agyItems, client: f.client, acpClient, onChange: f.onChange })),
  ));
  assert.ok(button("Verify ACP protocol"));
  assert.ok(button("New isolated slot"));
  assert.doesNotMatch(dom.document.body.textContent!, /[\u4e00-\u9fff]/);
});

test("Antigravity card runs T3-style non-blocking browser OAuth flow, shows reopen URL, and auto-completes on poll", async () => {
  const f = fixture();
  let pollTicks = 0;
  let currentAcp: AntigravityAcpState = {
    available: false,
    installed: true,
    authenticated: false,
    activeProfileId: "default",
    profiles: [
      {
        id: "default",
        label: "默认主账号",
        isDefault: true,
        authenticated: false,
        status: "needs_login",
        createdAt: "2026-12-08T00:00:00.000Z",
      },
    ],
    models: [],
    defaultModelId: "gemini-4-neon",
    defaultEffort: "high",
    checkedAt: "2026-12-08T00:00:00.000Z",
  };
  const acpClient: AntigravityAcpClient = {
    state: async () => currentAcp,
    probe: async () => currentAcp,
    models: async () => currentAcp,
    login: async () => ({
      status: "pending",
      authenticated: false,
      profileId: "default",
      verificationUrl: "https://accounts.google.com/o/oauth2/auth?client_id=synthetic-agy",
      expiresAt: Date.now() + 60_000,
    }),
    loginStatus: async () => {
      pollTicks += 1;
      if (pollTicks >= 1) {
        currentAcp = {
          ...currentAcp,
          available: true,
          authenticated: true,
          tier: { id: "g1-ultra-tier", name: "Google AI Ultra" },
          profiles: [{ ...currentAcp.profiles![0]!, authenticated: true, status: "ready" }],
        };
        return {
          status: "completed",
          authenticated: true,
          profileId: "default",
          tier: { id: "g1-ultra-tier", name: "Google AI Ultra" },
          message: "Antigravity Google 登录并自动验证完成。",
        };
      }
      return { status: "pending", authenticated: false, profileId: "default" };
    },
    cancelLogin: async () => ({ status: "cancelled", authenticated: false }),
  };
  const pendingItems: UnderstandingCapability[] = [
    {
      id: "antigravity",
      name: "Antigravity",
      available: true,
      supported: false,
      authorized: false,
      code: "needs_authorization",
      authMethods: ["browser"],
      reason: "已检测到本机 Antigravity CLI (agy)；点击「使用 Google 账号登录」即可自动打开浏览器完成授权并验证接入。",
    },
  ];
  const main = dom.document.createElement("main");
  dom.document.body.append(main);
  root = createRoot(main as unknown as Element);
  await flush(() => root!.render(h(StrictMode, {}, h(NativeToolConnections, { items: pendingItems, client: f.client, acpClient, onChange: f.onChange }))));
  assert.doesNotMatch(dom.document.body.textContent!, /agy acp --login/);

  await flush(() => button("使用 Google 账号登录").click());
  const reopenLink = dom.document.querySelector('a[href^="https://accounts.google.com/"]');
  assert.ok(reopenLink, "should render safe reopen link for Google OAuth page");
  assert.ok(button("取消本次登录"));

  for (let i = 0; i < 20 && pollTicks < 1; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
  }
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  assert.ok(pollTicks >= 1);
  assert.ok(f.changes >= 1);
  assert.match(dom.document.body.textContent!, /Antigravity Google 登录并自动验证完成（Google AI Ultra）/);
});

test("antigravity_auth_required maps to clear guidance (not quota 429) and AntigravityQuickLoginBar supports 1-click OAuth & retry", async () => {
  const issueZh = describeTaskIssue("antigravity_auth_required");
  assert.ok(issueZh);
  assert.match(issueZh, /使用 Google 账号登录/);
  assert.equal(isQuotaOrRateLimitError("antigravity_auth_required"), false);

  const guidance = buildCompanionTaskGuidance(
    new AgentTaskClientError(issueZh, "antigravity_auth_required", "ct_demo_auth"),
    (zh) => zh,
  );
  assert.ok(guidance);
  assert.equal(guidance.code, "antigravity_auth_required");
  assert.equal(guidance.tone, "warning");
  assert.match(guidance.detail, /agy acp/);

  let pollTicks = 0;
  let retries = 0;
  const acpClient: AntigravityAcpClient = {
    state: async () => ({
      available: false,
      installed: true,
      authenticated: false,
      models: [],
      defaultModelId: "gemini-4-neon",
      defaultEffort: "high",
      checkedAt: "2026-12-08T00:00:00.000Z",
    }),
    probe: async () => acpClient.state(),
    models: async () => acpClient.state(),
    login: async () => ({
      status: "pending",
      authenticated: false,
      profileId: "default",
      verificationUrl: "https://accounts.google.com/o/oauth2/auth?client_id=synthetic-quick",
      expiresAt: Date.now() + 60_000,
    }),
    loginStatus: async () => {
      pollTicks += 1;
      return {
        status: "completed",
        authenticated: true,
        profileId: "default",
        tier: { id: "g1-pro-tier", name: "Google AI Pro" },
      };
    },
    cancelLogin: async () => ({ status: "cancelled", authenticated: false }),
  };

  const main = dom.document.createElement("main");
  dom.document.body.append(main);
  root = createRoot(main as unknown as Element);
  await flush(() =>
    root!.render(
      h(
        StrictMode,
        {},
        h(AntigravityQuickLoginBar, {
          acpClient,
          canRetrySend: true,
          onRetrySend: () => {
            retries += 1;
          },
        }),
      ),
    ),
  );

  await flush(() => button("使用 Google 账号登录").click());
  for (let i = 0; i < 20 && pollTicks < 1; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
  }
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.ok(pollTicks >= 1);
  assert.match(dom.document.body.textContent!, /Google AI Pro/);
  await flush(() => button("立即发送草稿").click());
  assert.equal(retries, 1);
});

test("saved CLI connection sends only exact profile reference after consent and excludes incompatible providers", async()=>{
 const f=fixture(); const id="mp_"+"a".repeat(32),revision="b".repeat(64);
 const profile={id,revision,provider:"openai-compatible" as const,model:"gpt-6.2-sol",baseUrl:"https://api.openai.com/v1",hasKey:true,updatedAt:"2026-12-23",encryptionBackend:"test",nativeTargets:[{id:"codex" as const,endpoint:"https://api.openai.com/v1"}]};
 f.client.listSavedModelProfiles=async()=>({available:true,profiles:[profile,{...profile,id:"mp_"+"c".repeat(32),model:"incompatible-model",nativeTargets:[{id:"gemini-cli" as const,endpoint:"https://generativelanguage.googleapis.com"}]}]});
 await render(f); await flush(()=>button("独立 API 授权").click());
 const select=dom.document.querySelector<HTMLSelectElement>(".native-tool-form select")!;assert.ok(select);assert.equal(select.options.length,2);assert.doesNotMatch(select.textContent!,/incompatible-model/);
 await flush(()=>{select.value=id;select.dispatchEvent(new dom.Event("change",{bubbles:true}));});
 assert.equal(dom.document.querySelector('input[type="password"]'),null);assert.equal(button("保存本账号授权").disabled,true);assert.equal(f.saved.length,0);
 await flush(()=>dom.document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
 await flush(()=>dom.document.querySelector("form")!.dispatchEvent(new dom.Event("submit",{bubbles:true,cancelable:true})));
 assert.deepEqual(f.saved,[{mode:"saved-model-profile",modelProfileId:id,expectedRevision:revision,consent:true}]);
});
