import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import {
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  type AntigravityAcpState,
  type AntigravityProfile,
  type ChatGptState,
  type NativeProviderId,
  type NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import type { ChatGptClient } from "../src/services/chatgpt-client";
import type { AntigravityAcpClient, AntigravityLoginOptions } from "../src/services/acp-client";
import type { NativeAccountsClient, NativeLoginStatus } from "../src/services/native-accounts-client";

registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (url.endsWith(".svg") || url.endsWith(".woff2")) {
      return { format: "module", source: `export default "${url}";`, shortCircuit: true };
    }
    return next(url, context);
  },
});

const dom = new Window({ url: "http://multi-account-picker-fixture.invalid", width: 1440, height: 900 });
Object.defineProperty(dom, "matchMedia", {
  configurable: true,
  value: () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }),
});

const React = await import("react");
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  HTMLInputElement: dom.HTMLInputElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  HTMLDialogElement: dom.HTMLDialogElement ?? dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  MouseEvent: dom.MouseEvent,
  PointerEvent: dom.PointerEvent ?? dom.MouseEvent,
  KeyboardEvent: dom.KeyboardEvent,
  MutationObserver: dom.MutationObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { BetterMeAgentProvider, useBetterMeAgent } = await import("../src/lib/betterme-agent/react");
const { ChatGptComposerMenu } = await import("../src/components/ChatGptComposerMenu");
const { AgentWorkspace } = await import("../src/components/AgentWorkspace");
const { AgentCompanion } = await import("../src/components/AgentCompanion");

const baseConfig: LlmConfig = {
  provider: "openai-compatible",
  baseUrl: "https://api.example.invalid/v1",
  apiKey: "",
  model: "deepseek-chat",
  temperature: 0.3,
};

function makeChatGptFixture(overrides: Partial<ChatGptState> = {}) {
  let state: ChatGptState = {
    profiles: [],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
    ...overrides,
  };
  const calls = { state: 0, selectProfile: [] as string[] };
  const client: ChatGptClient = {
    state: async () => { calls.state++; return state; },
    signIn: async () => ({ attemptId: "att-1", authorizationUrl: "https://auth.openai.com/oauth/authorize?client_id=test" }),
    cancelSignIn: async () => state,
    selectProfile: async (id) => {
      calls.selectProfile.push(id);
      state = { ...state, activeProfileId: id };
      return state;
    },
    signOut: async () => ({ state, remoteRevoked: true }),
    removeProfile: async () => ({ state, revocation: "no-local-session" }),
    models: async () => [{ slug: "gpt-5", displayName: "GPT-5" }],
    retry: async () => state,
    respond: async () => { throw new Error("unused"); },
  };
  return { client, calls };
}

function makeAcpFixture(initialProfiles?: AntigravityProfile[], overrides: Partial<AntigravityAcpState> = {}) {
  let profiles: AntigravityProfile[] = initialProfiles ?? [
    {
      id: "default",
      label: "默认主账号",
      isDefault: true,
      authenticated: true,
      status: "ready",
      tier: { id: "g1-ultra", name: "Google AI Ultra" },
      createdAt: "2026-12-06T10:00:00.000Z",
    },
  ];
  let activeProfileId = overrides.activeProfileId ?? profiles[0]?.id ?? "default";

  const snapshot = (): AntigravityAcpState => {
    const active = profiles.find(p => p.id === activeProfileId) ?? profiles[0]!;
    return {
      available: true,
      installed: true,
      binaryPath: "/usr/local/bin/agy",
      version: "1.5.18",
      authenticated: Boolean(active?.authenticated),
      tier: active?.tier,
      activeProfileId,
      profiles: [...profiles],
      availableModes: ["default", "accept-edits", "plan", "auto"],
      models: [...DEFAULT_ANTIGRAVITY_MODEL_CATALOG],
      defaultModelId: "gemini-4-neon",
      defaultEffort: "high",
      ...overrides,
    };
  };

  const calls = {
    state: 0,
    selectProfile: [] as string[],
    deleteProfile: [] as string[],
    login: [] as Array<{ method?: string; options?: AntigravityLoginOptions }>,
  };

  const client: AntigravityAcpClient = {
    state: async () => { calls.state++; return snapshot(); },
    probe: async () => snapshot(),
    models: async () => snapshot(),
    selectProfile: async (profileId) => {
      calls.selectProfile.push(profileId);
      activeProfileId = profileId;
      return snapshot();
    },
    deleteProfile: async (profileId) => {
      calls.deleteProfile.push(profileId);
      profiles = profiles.filter(p => p.id !== profileId);
      if (activeProfileId === profileId) activeProfileId = "default";
      return snapshot();
    },
    login: async (method, _signal, options) => {
      calls.login.push({ method, options });
      if (options?.newProfile) {
        const createdId = "agy_alt03";
        const newProf: AntigravityProfile = {
          id: createdId,
          label: options.label || "新账号",
          isDefault: false,
          authenticated: true,
          status: "ready",
          tier: { id: "g1-pro", name: "Google AI Pro" },
          createdAt: "2026-12-06T12:00:00.000Z",
        };
        profiles = [...profiles, newProf];
        activeProfileId = createdId;
        return {
          status: "completed",
          authenticated: true,
          profileId: createdId,
          profiles: [...profiles],
          tier: newProf.tier,
        };
      }
      return {
        status: "completed",
        authenticated: true,
        profileId: options?.profileId ?? activeProfileId,
        profiles: [...profiles],
      };
    },
  };

  return { client, calls };
}

function makeNativeFixture(initial?: NativeProviderProfilesState[]) {
  let providers: NativeProviderProfilesState[] = initial ?? [
    {
      providerId: "claude-code",
      installed: true,
      supported: true,
      activeProfileId: "default",
      profiles: [
        {
          id: "default",
          providerId: "claude-code",
          label: "默认主账号",
          isDefault: true,
          authorized: true,
          authorizationMode: "native",
          status: "ready",
          createdAt: "2026-12-06T10:00:00.000Z",
        },
      ],
    },
    {
      providerId: "codex",
      installed: true,
      supported: true,
      activeProfileId: "default",
      profiles: [
        {
          id: "default",
          providerId: "codex",
          label: "默认主账号",
          isDefault: true,
          authorized: true,
          authorizationMode: "native",
          status: "ready",
          createdAt: "2026-12-06T10:00:00.000Z",
        },
      ],
    },
    {
      providerId: "gemini-cli",
      installed: true,
      supported: true,
      activeProfileId: "default",
      profiles: [
        {
          id: "default",
          providerId: "gemini-cli",
          label: "默认主账号",
          isDefault: true,
          authorized: true,
          authorizationMode: "api-key",
          status: "ready",
          createdAt: "2026-12-06T10:00:00.000Z",
        },
      ],
    },
  ];

  let seq = 1;
  const loginStateByProvider: Partial<Record<"claude-code" | "codex", NativeLoginStatus>> = {};
  const calls = {
    listProviders: 0,
    createProfile: [] as Array<{ providerId: NativeProviderId; label: string }>,
    selectProfile: [] as Array<{ providerId: NativeProviderId; profileId: string }>,
    deleteProfile: [] as Array<{ providerId: NativeProviderId; profileId: string }>,
    startLogin: [] as Array<{ providerId: string; profileId?: string }>,
    submitClaudeCode: [] as Array<{ code: string; profileId?: string }>,
    authorizeApiKey: [] as Array<{providerId:NativeProviderId;profileId?:string;model?:string;endpoint?:string}>,
  };

  const client: NativeAccountsClient = {
    listProviders: async () => {
      calls.listProviders++;
      return structuredClone(providers);
    },
    createProfile: async (providerId, label) => {
      calls.createProfile.push({ providerId, label });
      const createdProfileId = `acct_slot0${seq++}`;
      providers = providers.map(p =>
        p.providerId === providerId
          ? {
              ...p,
              activeProfileId: createdProfileId,
              profiles: [
                ...p.profiles,
                {
                  id: createdProfileId,
                  providerId,
                  label,
                  isDefault: false,
                  authorized: false,
                  status: "needs_authorization",
                  createdAt: "2026-12-06T12:00:00.000Z",
                },
              ],
            }
          : p,
      );
      const updated = providers.find(p => p.providerId === providerId)!;
      return { provider: structuredClone(updated), createdProfileId };
    },
    selectProfile: async (providerId, profileId) => {
      calls.selectProfile.push({ providerId, profileId });
      providers = providers.map(p =>
        p.providerId === providerId ? { ...p, activeProfileId: profileId } : p,
      );
      return { provider: structuredClone(providers.find(p => p.providerId === providerId)!) };
    },
    deleteProfile: async (providerId, profileId) => {
      calls.deleteProfile.push({ providerId, profileId });
      providers = providers.map(p =>
        p.providerId === providerId
          ? {
              ...p,
              activeProfileId: p.activeProfileId === profileId ? "default" : p.activeProfileId,
              profiles: p.profiles.filter(s => s.id !== profileId),
            }
          : p,
      );
      return { provider: structuredClone(providers.find(p => p.providerId === providerId)!) };
    },
    startLogin: async (providerId, options) => {
      calls.startLogin.push({ providerId, profileId: options?.profileId });
      if (providerId === "claude-code") {
        const status: NativeLoginStatus = {
          state: "pending",
          runtimeId: "claude-code",
          profileId: options?.profileId,
          verificationUrl: "https://claude.ai/oauth/authorize",
          acceptsCode: true,
        };
        loginStateByProvider["claude-code"] = status;
        return status;
      }
      const status: NativeLoginStatus = {
        state: "pending",
        runtimeId: "codex",
        profileId: options?.profileId,
        verificationUrl: "https://auth.openai.com/codex/device",
        userCode: "ABCD-1234",
      };
      loginStateByProvider.codex = status;
      return status;
    },
    submitClaudeCode: async (code, options) => {
      calls.submitClaudeCode.push({ code, profileId: options?.profileId });
      const targetSlot = options?.profileId || "default";
      providers = providers.map(p =>
        p.providerId === "claude-code"
          ? {
              ...p,
              profiles: p.profiles.map(s =>
                s.id === targetSlot
                  ? { ...s, authorized: true, authorizationMode: "native", status: "ready" }
                  : s,
              ),
            }
          : p,
      );
      loginStateByProvider["claude-code"] = {
        state: "complete",
        runtimeId: "claude-code",
        profileId: targetSlot,
      };
      return { submitted: true };
    },
    loginStatus: async (providerId) => {
      return loginStateByProvider[providerId] ?? { state: "complete", runtimeId: providerId };
    },
    cancelLogin: async (providerId) => {
      delete loginStateByProvider[providerId];
    },
    authorizeApiKey: async (providerId, input) => {
      calls.authorizeApiKey.push({providerId,profileId:input.profileId,...("model" in input?{model:input.model,endpoint:input.endpoint}:{})});
      const targetSlot = input.profileId || "default";
      providers = providers.map(p =>
        p.providerId === providerId
          ? {
              ...p,
              profiles: p.profiles.map(s =>
                s.id === targetSlot
                  ? { ...s, authorized: true, authorizationMode: "api-key", status: "ready", model: "model" in input ? input.model : s.model }
                  : s,
              ),
            }
          : p,
      );
    },
    disconnect: async () => {},
  };

  return { client, calls, getProviders: () => providers };
}

let root: ReturnType<typeof createRoot> | undefined;
const origFetch = globalThis.fetch;

async function flush(action: () => void = () => {}) {
  await React.act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 25));
  });
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof dom.HTMLTextAreaElement
    ? dom.window.HTMLTextAreaElement.prototype
    : dom.window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new dom.Event("input", { bubbles: true }));
}

afterEach(async () => {
  await flush(() => root?.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  globalThis.fetch = origFetch;
  Reflect.deleteProperty(dom as unknown as Record<string, unknown>, "desktopApi");
});

after(() => {
  dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("1. T3-style 7-provider left rail renders in 672px 3-column mode and selects Claude Code, Codex CLI, and Gemini CLI models + cosmic ThinkingDepthSlider", async () => {
  const acp = makeAcpFixture();
  const siwc = makeChatGptFixture();
  const native = makeNativeFixture();

  let latestSelection: unknown;
  let currentAgent: { ready: Promise<void> } | undefined;
  function Spy() {
    const { agent, snapshot } = useBetterMeAgent();
    currentAgent = agent;
    latestSelection = snapshot?.data.selection;
    return null;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() =>
    root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="mp-rail-7" deferInitialRouting>
          <Spy />
          <ChatGptComposerMenu
            llmConfig={baseConfig}
            client={siwc.client}
            acpClient={acp.client}
            nativeAccountsClient={native.client}
          />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ),
  );
  await React.act(async () => { await currentAgent?.ready; });

  assert.equal(dom.localStorage.length, 0, "zero localStorage writes on mount");
  assert.equal(acp.calls.state, 0, "lazy ACP fetch when closed");
  assert.equal(native.calls.listProviders, 0, "lazy native accounts fetch when closed");

  const trigger = dom.document.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")!;
  await flush(() => trigger.click());

  const railTabs = [...dom.document.querySelectorAll<HTMLButtonElement>(".bm-picker-rail [role='tab']")];
  assert.deepEqual(
    railTabs.map(el => el.getAttribute("data-provider-tab")),
    ["favorites", "antigravity", "claude", "chatgpt", "gemini", "api", "local"],
  );

  // Switch to Claude Code tab -> 3-column 672px layout + Opus/Sonnet/Haiku + ThinkingDepthSlider
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="claude"]')!.click());
  const dialog = dom.document.querySelector<HTMLElement>('[role="dialog"]')!;
  assert.equal(dialog.getAttribute("data-layout-columns"), "3");
  assert.equal(dialog.style.width, "672px");

  const claudeModels = [...dom.document.querySelectorAll<HTMLButtonElement>("[role='option']")];
  assert.deepEqual(claudeModels.map(m => m.getAttribute("data-model-id")), ["opus", "sonnet", "haiku"]);

  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-model-id="sonnet"]')!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-effort-stop="xhigh"]')!.click());
  assert.deepEqual(latestSelection, {
    kind: "native",
    providerId: "claude-code",
    profileId: "",
    model: "sonnet",
    effort: "xhigh",
  });
  assert.match(trigger.textContent ?? "", /Claude Sonnet.*Extra High/);

  // Switch to Haiku (3-tier max `high`) -> clamps xhigh down to high
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-model-id="haiku"]')!.click());
  assert.equal((latestSelection as { effort?: string }).effort, "high");
  assert.equal((dom.document.querySelector('[data-effort-stop="xhigh"]') as HTMLButtonElement).disabled, true);

  // Switch to ChatGPT & Codex tab -> unified 3-col 672px layout across both `ChatGPT 直连` and `Codex CLI`
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="chatgpt"]')!.click());
  assert.equal(dialog.getAttribute("data-layout-columns"), "3");
  assert.equal(dialog.style.width, "672px");
  assert.ok(dom.document.querySelector("[data-oai-siwc-composer-button]"), "preserves @siwc/react direct PKCE pane");

  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-chatgpt-submode="codex"]')!.click());
  assert.equal(dialog.getAttribute("data-layout-columns"), "3");
  assert.equal(dialog.style.width, "672px");

  const codexModels = [...dom.document.querySelectorAll<HTMLButtonElement>("[role='option']")];
  assert.deepEqual(codexModels.map(m => m.getAttribute("data-model-id")), ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra"]);
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-model-id="gpt-6.2-astra"]')!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-effort-stop="xhigh"]')!.click());
  assert.deepEqual(latestSelection, {
    kind: "native",
    providerId: "codex",
    profileId: "",
    model: "gpt-6.2-astra",
    effort: "xhigh",
  });

  // Gemini CLI keeps model selection but has no explicit effort transport.
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="gemini"]')!.click());
  assert.equal(dialog.getAttribute("data-layout-columns"), "3");
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-model-id="gemini-3.1-pro-preview"]')!.click());
  assert.deepEqual(latestSelection, {
    kind: "native",
    providerId: "gemini-cli",
    profileId: "",
    model: "gemini-3.1-pro-preview",
  });
  assert.equal(dialog.querySelector('[data-effort-stop]'), null);
  assert.match(dialog.querySelector('.bm-picker-right-col')?.textContent??"",/不发送显式推理强度/);
  assert.match(dialog.querySelector('[data-model-id="gemini-3.1-pro-preview"]')?.textContent??"",/CLI 默认/);
  assert.doesNotMatch(trigger.textContent??"",/High/);
});

test("2. Antigravity multi-account slot strip shows 429 rate-limit badge, creates new agy_* profile via Google OAuth, switches slots, and deletes non-default slots", async () => {
  const acp = makeAcpFixture([
    {
      id: "default",
      label: "默认主账号",
      isDefault: true,
      authenticated: true,
      status: "rate_limited",
      tier: { id: "g1-ultra", name: "Google AI Ultra" },
      rateLimitedAt: "2026-12-06T11:50:00.000Z",
      createdAt: "2026-12-06T09:00:00.000Z",
    },
    {
      id: "agy_work01",
      label: "工作副号",
      isDefault: false,
      authenticated: true,
      status: "ready",
      tier: { id: "g1-pro", name: "Google AI Pro" },
      createdAt: "2026-12-06T10:00:00.000Z",
    },
  ]);
  const siwc = makeChatGptFixture();
  const native = makeNativeFixture();

  let latestSelection: unknown;
  let currentAgent: { ready: Promise<void> } | undefined;
  function Spy() {
    const { agent, snapshot } = useBetterMeAgent();
    currentAgent = agent;
    latestSelection = snapshot?.data.selection;
    return null;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() =>
    root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="mp-agy-slots" deferInitialRouting>
          <Spy />
          <ChatGptComposerMenu
            llmConfig={baseConfig}
            client={siwc.client}
            acpClient={acp.client}
            nativeAccountsClient={native.client}
          />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ),
  );
  await React.act(async () => { await currentAgent?.ready; });

  await flush(() => dom.document.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="antigravity"]')!.click());

  // Default slot renders amber 429 badge and has NO delete button; multi-account deck uses 2-col `is-multi` mode + rail count badge
  assert.ok(dom.document.querySelector(".bm-account-strip.is-multi"), "2+ accounts switch strip to balanced 2-col grid");
  assert.equal(dom.document.querySelector('[data-testid="bm-account-count-badge"]')?.textContent, "1/2 可用");
  assert.equal(
    dom.document.querySelector('[data-provider-tab="antigravity"] .bm-rail-count-badge')?.textContent,
    "2",
    "left rail provider icon shows multi-account count badge",
  );
  assert.ok(dom.document.querySelector('[data-testid="account-429-badge-default"]'));
  assert.equal(dom.document.querySelector('[data-delete-account="default"]'), null);
  assert.ok(dom.document.querySelector('[data-delete-account="agy_work01"]'));
  assert.equal(
    dom.document.querySelector('[data-account-slot="agy_work01"] .bm-account-tier-chip')?.textContent,
    "Pro",
    "compact tier badge replaces verbose repeated plan string inside multi-account pills",
  );

  // Switch to `agy_work01` -> active account chip appears on composer trigger pill
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-account-slot="agy_work01"]')!.click());
  assert.deepEqual(acp.calls.selectProfile, ["agy_work01"]);
  assert.equal((latestSelection as { profileId?: string }).profileId, "agy_work01");
  assert.equal(
    dom.document.querySelector('[data-testid="composer-active-account-chip"]')?.textContent,
    "工作副号",
    "composer trigger displays active account chip when >= 2 accounts exist",
  );

  // Favorites (`★`) tab also surfaces the multi-account deck when >= 2 Antigravity accounts exist
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="favorites"]')!.click());
  assert.ok(dom.document.querySelector(".bm-account-strip.is-multi"), "Favorites tab surfaces multi-account switcher when >= 2 accounts exist");
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="antigravity"]')!.click());

  // Click `+ 新账号` -> enter label -> `[创建并 Google 登录]`
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-add-account-btn"]')!.click());
  const labelInput = dom.document.querySelector<HTMLInputElement>('[aria-label="新 Antigravity 账号备注名"]')!;
  await flush(() => setInputValue(labelInput, "个人三号"));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-submit-new-account-btn"]')!.click());

  assert.equal(acp.calls.login.length, 1);
  assert.deepEqual(acp.calls.login[0], {
    method: "oauth-personal",
    options: { newProfile: true, label: "个人三号" },
  });
  assert.equal((latestSelection as { profileId?: string }).profileId, "agy_alt03");
  assert.ok(dom.document.querySelector('[data-account-slot="agy_alt03"]'));
  assert.equal(dom.document.querySelector('[data-testid="bm-account-count-badge"]')?.textContent, "2/3 可用");
  assert.equal(dom.document.querySelector('[data-testid="composer-active-account-chip"]')?.textContent, "个人三号");

  // Delete `agy_alt03` -> falls back cleanly to default (`profileId: ""`)
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-delete-account="agy_alt03"]')!.click());
  assert.deepEqual(acp.calls.deleteProfile, ["agy_alt03"]);
  assert.equal(dom.document.querySelector('[data-account-slot="agy_alt03"]'), null);
  assert.equal((latestSelection as { profileId?: string }).profileId, "");
  assert.equal(dom.document.querySelector('[data-testid="composer-active-account-chip"]')?.textContent, "主账号");
});

test("3. Claude Code auth-code login & Codex device-code login flows operate across isolated acct_* slots without touching default", async () => {
  const openedUrls: string[] = [];
  (dom as unknown as { desktopApi?: { openExternal: (url: string) => Promise<void> } }).desktopApi = {
    openExternal: async (url: string) => { openedUrls.push(url); },
  };

  const acp = makeAcpFixture();
  const siwc = makeChatGptFixture();
  const native = makeNativeFixture();

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() =>
    root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="mp-cli-auth" deferInitialRouting>
          <ChatGptComposerMenu
            llmConfig={baseConfig}
            client={siwc.client}
            acpClient={acp.client}
            nativeAccountsClient={native.client}
          />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ),
  );

  await flush(() => dom.document.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="claude"]')!.click());

  // Default slot is already authorized -> no auth card initially
  assert.equal(dom.document.querySelector('[data-testid="native-auth-card-claude-code"]'), null);

  // Create isolated secondary Claude slot `acct_slot01`
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-add-account-btn"]')!.click());
  const claudeSlotInput = dom.document.querySelector<HTMLInputElement>('[aria-label="新 CLI 账号备注名"]')!;
  await flush(() => setInputValue(claudeSlotInput, "Claude 个人副号"));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-submit-new-account-btn"]')!.click());

  assert.deepEqual(native.calls.createProfile, [{ providerId: "claude-code", label: "Claude 个人副号" }]);
  assert.ok(dom.document.querySelector('[data-testid="native-auth-card-claude-code"]'), "unauthenticated acct_* slot shows inline login card");

  // Start Claude browser OAuth -> verify pending UI is strictly scoped to `acct_slot01` (never bleeds onto authorized `default`)
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="claude-start-login-btn"]')!.click());
  assert.deepEqual(native.calls.startLogin, [{ providerId: "claude-code", profileId: "acct_slot01" }]);
  assert.deepEqual(openedUrls, ["https://claude.ai/oauth/authorize"]);
  assert.ok(dom.document.querySelector('[data-testid="claude-auth-code-input"]'));

  // Switch to already-authorized `default` slot -> pending `acct_slot01` auth card & code input MUST hide!
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-account-slot="default"]')!.click());
  assert.equal(dom.document.querySelector('[data-testid="native-auth-card-claude-code"]'), null);
  assert.equal(dom.document.querySelector('[data-testid="claude-auth-code-input"]'), null);

  // Switch back to `acct_slot01` -> pending auth-code input reappears cleanly for `acct_slot01`
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-account-slot="acct_slot01"]')!.click());
  const codeInput = dom.document.querySelector<HTMLInputElement>('[data-testid="claude-auth-code-input"]')!;
  assert.ok(codeInput);
  await flush(() => setInputValue(codeInput, "CLAUDE-CODE-OK-88"));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="claude-submit-code-btn"]')!.click());

  assert.deepEqual(native.calls.submitClaudeCode, [{ code: "CLAUDE-CODE-OK-88", profileId: "acct_slot01" }]);
  assert.equal(dom.document.querySelector('[data-testid="native-auth-card-claude-code"]'), null, "auth card closes once acct_slot01 is ready");

  // Now switch to ChatGPT -> Codex CLI and create isolated Codex slot `acct_slot02`
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="chatgpt"]')!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-chatgpt-submode="codex"]')!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-add-account-btn"]')!.click());

  const codexSlotInput = dom.document.querySelector<HTMLInputElement>('[aria-label="新 CLI 账号备注名"]')!;
  await flush(() => setInputValue(codexSlotInput, "Codex 团队号"));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-submit-new-account-btn"]')!.click());

  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="codex-start-login-btn"]')!.click());
  assert.equal(native.calls.startLogin.at(-1)?.providerId, "codex");
  assert.equal(native.calls.startLogin.at(-1)?.profileId, "acct_slot02");
  assert.equal(dom.document.querySelector('[data-testid="codex-device-code"]')?.textContent, "ABCD-1234");

  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="codex-open-verify-btn"]')!.click());
  assert.equal(openedUrls.at(-1), "https://auth.openai.com/codex/device");

  // Switch to authorized `default` Codex slot -> pending `acct_slot02` device-code chip & auth card MUST hide!
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-account-slot="default"]')!.click());
  assert.equal(dom.document.querySelector('[data-testid="native-auth-card-codex"]'), null);
  assert.equal(dom.document.querySelector('[data-testid="codex-device-code"]'), null);

  // Create a 3rd unauthenticated Codex slot `acct_slot03` -> shows fresh auth card WITHOUT `acct_slot02`'s device code!
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-add-account-btn"]')!.click());
  const codexSlot3Input = dom.document.querySelector<HTMLInputElement>('[aria-label="新 CLI 账号备注名"]')!;
  await flush(() => setInputValue(codexSlot3Input, "Codex 备用三号"));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-submit-new-account-btn"]')!.click());
  assert.ok(dom.document.querySelector('[data-testid="native-auth-card-codex"]'));
  assert.equal(dom.document.querySelector('[data-testid="codex-device-code"]'), null, "acct_slot02 device code must not bleed onto acct_slot03");

  // Switch back to `acct_slot02` -> its pending device code `ABCD-1234` is still intact!
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-account-slot="acct_slot02"]')!.click());
  assert.equal(dom.document.querySelector('[data-testid="codex-device-code"]')?.textContent, "ABCD-1234");
});

test("4. AgentWorkspace & AgentCompanion render 429 1-click backup account switcher while preserving draft without silent auto-send", async () => {
  globalThis.fetch = (async () => Response.json({ runtimes: [] })) as typeof fetch;

  const acp = makeAcpFixture([
    {
      id: "default",
      label: "默认主账号",
      isDefault: true,
      authenticated: true,
      status: "rate_limited",
      tier: { id: "g1-ultra", name: "Google AI Ultra" },
      createdAt: "2026-12-06T09:00:00.000Z",
    },
    {
      id: "agy_backup1",
      label: "个人副号",
      isDefault: false,
      authenticated: true,
      status: "ready",
      tier: { id: "g1-pro", name: "Google AI Pro" },
      createdAt: "2026-12-06T10:00:00.000Z",
    },
  ]);
  const siwc = makeChatGptFixture({
    activeProfileId: "prof-plus",
    profiles: [
      {
        id: "prof-plus",
        label: "ChatGPT Plus",
        state: "connected",
        sharing: true,
      },
    ],
  });
  const native = makeNativeFixture();

  let latestSelection: unknown;
  let agentRef: {
    ready: Promise<void>;
    setSelection: (s: {
      kind: "current" | "chatgpt" | "antigravity" | "native";
      providerId?: NativeProviderId;
      profileId: string;
      model: string;
      effort?: "low" | "medium" | "high" | "xhigh";
      permissionMode?: "default" | "accept-edits" | "plan" | "auto";
    }) => void;
    setAntigravityReady: (ready: boolean) => void;
  } | undefined;

  function SelectionController() {
    const { agent, snapshot } = useBetterMeAgent();
    agentRef = agent;
    latestSelection = snapshot?.data.selection;
    return null;
  }

  let workspaceSendCount = 0;
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  // Part A: AgentWorkspace 429 RESOURCE_EXHAUSTED
  await flush(() =>
    root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="mp-429-workspace" deferInitialRouting>
          <SelectionController />
          <AgentWorkspace
            workspaceKey="mp-429-workspace"
            job={{ title: "AI Agent 架构师", company: "样例科技", description: "负责多模型协同编排。" }}
            resume={null}
            llmConfig={baseConfig}
            chatGptClient={siwc.client}
            acpClient={acp.client}
            nativeAccountsClient={native.client}
            onOpenConfig={() => {}}
            onNavigateToResume={() => {}}
            onApplyToResume={() => {}}
            sendChat={async () => {
              workspaceSendCount++;
              throw new Error("429 RESOURCE_EXHAUSTED: Upstream model quota exhausted");
            }}
          />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ),
  );
  await React.act(async () => { await agentRef?.ready; });
  await flush(() => {
    agentRef!.setSelection({
      kind: "antigravity",
      profileId: "",
      model: "gemini-4-neon",
      effort: "high",
      permissionMode: "accept-edits",
    });
    agentRef!.setAntigravityReady(true);
  });

  const wsTextarea = dom.document.querySelector<HTMLTextAreaElement>("textarea.agent-chat-textarea")!;
  const wsDraft = "请结合岗位要求帮我强化多智能体容灾指标";
  await flush(() => setInputValue(wsTextarea, wsDraft));

  const wsSendBtn = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(
    btn => btn.textContent?.trim() === "发送",
  )!;
  await flush(() => wsSendBtn.click());
  await flush();

  assert.equal(workspaceSendCount, 1);
  assert.equal(wsTextarea.value, wsDraft, "user draft stays preserved on 429 error");

  const wsSwitchBar = dom.document.querySelector('[data-testid="agent-quota-switch-bar"]');
  assert.ok(wsSwitchBar, "AgentWorkspace 429 error renders agent-quota-switch-bar");

  const agyBackupBtn = wsSwitchBar.querySelector<HTMLButtonElement>(
    '[data-testid="quota-switch-candidate-antigravity:agy_backup1"]',
  );
  assert.ok(agyBackupBtn, "same-provider healthy Antigravity backup slot is offered first");
  assert.match(agyBackupBtn.textContent ?? "", /个人副号 \(Antigravity\)/);

  await flush(() => agyBackupBtn.click());
  assert.deepEqual(latestSelection, {
    kind: "antigravity",
    profileId: "agy_backup1",
    model: "gemini-4-neon",
    effort: "high",
    permissionMode: "accept-edits",
  });
  assert.equal(workspaceSendCount, 1, "switching backup account NEVER auto-resends user content");
  assert.equal(wsTextarea.value, wsDraft, "user draft remains intact after switching account");
  assert.match(dom.document.body.textContent ?? "", /已切换至 个人副号 \(Antigravity\)，请核对草稿后按发送重试/);

  // Clicking `[管理多账号]` opens the composer model picker
  const manageBtn = wsSwitchBar.querySelector<HTMLButtonElement>('[data-testid="agent-quota-manage-accounts-btn"]')!;
  await flush(() => manageBtn.click());
  assert.ok(dom.document.querySelector('[role="dialog"]'), "[管理多账号] opens the composer model picker");

  // Part B: AgentCompanion 429 RESOURCE_EXHAUSTED
  await flush(() => root?.unmount());
  dom.document.body.replaceChildren();
  const host2 = dom.document.createElement("div");
  dom.document.body.append(host2);
  root = createRoot(host2 as unknown as Element);

  let companionSendCount = 0;
  await flush(() =>
    root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="mp-429-companion" deferInitialRouting>
          <SelectionController />
          <AgentCompanion
            workspaceKey="mp-429-companion"
            llmConfig={baseConfig}
            chatGptClient={siwc.client}
            acpClient={acp.client}
            nativeAccountsClient={native.client}
            onOpenWorkspace={() => {}}
            onOpenAiConfig={() => {}}
            sendChat={async () => {
              companionSendCount++;
              throw new Error("HTTP 429: RESOURCE_EXHAUSTED");
            }}
          />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ),
  );
  await React.act(async () => { await agentRef?.ready; });
  await flush(() => {
    agentRef!.setSelection({
      kind: "antigravity",
      profileId: "",
      model: "gemini-4-neon",
      effort: "high",
      permissionMode: "accept-edits",
    });
    agentRef!.setAntigravityReady(true);
  });

  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
  const compTextarea = dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
  const compDraft = "帮我准备面试中的高可用限流追问话术";
  await flush(() => setInputValue(compTextarea, compDraft));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
  await flush();

  assert.equal(companionSendCount, 1);
  assert.equal(compTextarea.value, compDraft, "AgentCompanion preserves draft on HTTP 429");

  const compSwitchBar = dom.document.querySelector('[data-testid="agent-quota-switch-bar"]');
  assert.ok(compSwitchBar, "AgentCompanion HTTP 429 banner renders agent-quota-switch-bar");

  const chatGptBackupBtn = compSwitchBar.querySelector<HTMLButtonElement>(
    '[data-testid="quota-switch-candidate-chatgpt:prof-plus"]',
  );
  assert.ok(chatGptBackupBtn);
  await flush(() => chatGptBackupBtn.click());

  assert.deepEqual(latestSelection, {
    kind: "chatgpt",
    profileId: "prof-plus",
    model: "gpt-5",
  });
  assert.equal(companionSendCount, 1, "AgentCompanion NEVER auto-resends on 1-click account switch");
  assert.equal(compTextarea.value, compDraft);
  assert.match(dom.document.body.textContent ?? "", /已切换至 ChatGPT Plus.*请核对草稿后按发送重试/);
});

test("5. ChatGPT Direct pane strips internal hex IDs, isolates domain models, renders sculpted reauth stage without redundant switch, and aligns footer truth", async () => {
  const acp = makeAcpFixture();
  const siwc = makeChatGptFixture({
    activeProfileId: "c66683",
    profiles: [
      {
        id: "c66683",
        label: "alex@example.com · c66683",
        state: "reauth-required",
        sharing: false,
      },
    ],
  });
  const native = makeNativeFixture();

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() =>
    root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="mp-chatgpt-craft" deferInitialRouting>
          <ChatGptComposerMenu
            llmConfig={{ ...baseConfig, model: "gemini-4-hydrogen" }}
            client={siwc.client}
            acpClient={acp.client}
            nativeAccountsClient={native.client}
          />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ),
  );

  await flush(() => dom.document.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="chatgpt"]')!.click());

  const dialog = dom.document.querySelector<HTMLElement>('[role="dialog"]')!;
  const text = dialog.textContent ?? "";

  // 1. Human identity: shows clean `alex@example.com` + `已过期`, never internal hex `c66683`
  assert.match(text, /alex@example\.com/);
  assert.doesNotMatch(text, /c66683/, "internal hex hash suffix must never leak to UI");
  assert.match(text, /已过期/);

  // 2. Domain purity: non-OpenAI `gemini-4-hydrogen` does NOT pollute the ChatGPT Direct pane
  assert.doesNotMatch(text, /gemini-4-hydrogen/, "API model must not pollute ChatGPT Direct pane");

  // 3. Sculpted auth stage (`data-tone="amber"`), single clear CTA, no redundant OFF switch
  const stage = dialog.querySelector('[data-testid="chatgpt-auth-stage"]');
  assert.ok(stage);
  assert.equal(stage.getAttribute("data-tone"), "amber");
  assert.match(stage.textContent ?? "", /登录凭证已到期/);
  assert.match(stage.textContent ?? "", /PKCE 官方直连/);
  assert.ok(stage.querySelector("[data-oai-siwc-composer-button]"));
  assert.equal(dialog.querySelector('[role="switch"]'), null, "redundant OFF toggle switch stays hidden when reauth is required");

  // 4. Footer truth: shows ChatGPT account reauth status instead of Antigravity ACP / Google AI Ultra
  const footerText = dialog.querySelector(".bm-picker-footer")?.textContent ?? "";
  assert.match(footerText, /alex@example\.com · 登录凭证已到期/);
  assert.doesNotMatch(footerText, /Google AI Ultra|Antigravity ACP/);

  // 5. Sliding segmented thumb tracks `direct` -> `codex`
  const thumb = dialog.querySelector(".bm-submode-thumb");
  assert.equal(thumb?.getAttribute("data-pos"), "direct");
  await flush(() => dialog.querySelector<HTMLButtonElement>('[data-chatgpt-submode="codex"]')!.click());
  assert.equal(dialog.querySelector(".bm-submode-thumb")?.getAttribute("data-pos"), "codex");
});

test("6. P0 isolation: apiKeyDraft clears on provider tab switch and secondary Antigravity slot evaluates authenticated independently", async () => {
  const acp = makeAcpFixture(
    [
      {
        id: "default",
        label: "主账号",
        isDefault: true,
        authenticated: true,
        status: "ready",
        tier: { id: "g1-ultra", name: "Google AI Ultra" },
        createdAt: "2026-12-06T10:00:00.000Z",
      },
      {
        id: "acct-work",
        label: "副账号未登录",
        isDefault: false,
        authenticated: false,
        status: "needs_login",
        createdAt: "2026-12-06T11:00:00.000Z",
      },
    ],
    { authenticated: true },
  );
  const siwc = makeChatGptFixture();
  const native = makeNativeFixture();

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() =>
    root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="mp-p0-isolation" deferInitialRouting>
          <ChatGptComposerMenu
            llmConfig={baseConfig}
            client={siwc.client}
            acpClient={acp.client}
            nativeAccountsClient={native.client}
          />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ),
  );

  await flush(() => dom.document.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="antigravity"]')!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-account-slot="acct-work"]')!.click());

  const footerText = dom.document.querySelector(".bm-picker-footer")?.textContent ?? "";
  assert.match(
    footerText,
    /Google 账号登录/,
    "secondary unauthenticated Antigravity slot must render sign-in CTA even if global acpState.authenticated is true",
  );

  // Create an unauthorized slot on Gemini CLI, type secret API key draft, then switch to Claude unauthorized slot -> API Key fallback
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="gemini"]')!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-add-account-btn"]')!.click());
  const addInput = dom.document.querySelector<HTMLInputElement>('[aria-label="新 CLI 账号备注名"]')!;
  await flush(() => setInputValue(addInput, "Gemini 副号"));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-submit-new-account-btn"]')!.click());

  const geminiKeyInput = dom.document.querySelector<HTMLInputElement>('[data-testid="native-apikey-input-gemini-cli"]')!;
  assert.ok(geminiKeyInput);
  await flush(() => setInputValue(geminiKeyInput, "AIzaSy-secret-gemini-draft"));
  assert.equal(geminiKeyInput.value, "AIzaSy-secret-gemini-draft");

  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="claude"]')!.click());
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-add-account-btn"]')!.click());
  const claudeAddInput = dom.document.querySelector<HTMLInputElement>('[aria-label="新 CLI 账号备注名"]')!;
  await flush(() => setInputValue(claudeAddInput, "Claude 副号"));
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-submit-new-account-btn"]')!.click());

  const fallbackBtn = Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button")).find(btn =>
    (btn.textContent ?? "").trim() === "API Key",
  )!;
  assert.ok(fallbackBtn);
  await flush(() => fallbackBtn.click());
  const claudeKeyInput = dom.document.querySelector<HTMLInputElement>('[data-testid="native-apikey-input-claude-code"]')!;
  assert.equal(claudeKeyInput.value, "", "apiKeyDraft must be wiped when switching provider tabs");

  // Also switch back to Gemini CLI without clicking any fallback toggle: Gemini's key input is wiped too
  await flush(() => dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="gemini"]')!.click());
  const geminiKeyAfterReturn = dom.document.querySelector<HTMLInputElement>('[data-testid="native-apikey-input-gemini-cli"]')!;
  assert.equal(geminiKeyAfterReturn.value, "", "returning to Gemini CLI must not resurrect stale apiKeyDraft");
});

test("OpenCode Other CLI creates and explicitly selects independent slots without altering default credentials", async () => {
  const native=makeNativeFixture([{
    providerId:"opencode",installed:true,supported:true,activeProfileId:"default",
    profiles:[{id:"default",providerId:"opencode",label:"Default fixture",isDefault:true,authorized:true,authorizationMode:"api-key",status:"ready",model:"fixture-default",createdAt:"2026-12-06T10:00:00.000Z"}],
  }]);
  const acp=makeAcpFixture(),siwc=makeChatGptFixture();
  let latestSelection:unknown;
  let currentAgent:{ready:Promise<void>}|undefined;
  function Spy(){const {agent,snapshot}=useBetterMeAgent();currentAgent=agent;latestSelection=snapshot?.data.selection;return null;}
  const host=dom.document.createElement("div");dom.document.body.append(host);root=createRoot(host as unknown as Element);
  await flush(()=>root!.render(<UiPreferencesProvider initialPreferences={{locale:"zh",theme:"dark",workspaceThemeId:"atelier"}}>
    <BetterMeAgentProvider workspaceKey="opencode-isolated-slots" deferInitialRouting><Spy/>
      <ChatGptComposerMenu llmConfig={baseConfig} client={siwc.client} acpClient={acp.client} nativeAccountsClient={native.client}/>
    </BetterMeAgentProvider></UiPreferencesProvider>));
  await React.act(async()=>{await currentAgent?.ready;});
  await flush(()=>dom.document.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")!.click());
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="local"]')!.click());
  assert.match(dom.document.body.textContent??"",/OpenCode 隔离账号槽/);
  const create=async(label:string)=>{
    await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-add-account-btn"]')!.click());
    await flush(()=>setInputValue(dom.document.querySelector<HTMLInputElement>('[aria-label="新 CLI 账号备注名"]')!,label));
    await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-submit-new-account-btn"]')!.click());
  };
  await create("Fixture DeepSeek");
  assert.deepEqual(latestSelection,{kind:"native",providerId:"opencode",profileId:"acct_slot01",model:""});
  assert.ok(dom.document.querySelector('[data-testid="native-auth-card-opencode"]'));
  await flush(()=>setInputValue(dom.document.querySelector<HTMLInputElement>('[aria-label="OpenCode 模型 ID"]')!,"deepseek-chat"));
  await flush(()=>setInputValue(dom.document.querySelector<HTMLInputElement>('[aria-label="OpenCode API 地址"]')!,"https://api.deepseek.com/v1"));
  await flush(()=>setInputValue(dom.document.querySelector<HTMLInputElement>('[data-testid="native-apikey-input-opencode"]')!,"synthetic-key-for-test-only"));
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-testid="native-apikey-save-opencode"]')!.click());
  assert.equal(native.getProviders()[0]?.profiles.find(p=>p.id==="acct_slot01")?.model,"deepseek-chat");
  assert.deepEqual(latestSelection,{kind:"native",providerId:"opencode",profileId:"acct_slot01",model:"deepseek-chat"});
  await create("Fixture Gemini");
  assert.deepEqual(latestSelection,{kind:"native",providerId:"opencode",profileId:"acct_slot02",model:""});
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-account-slot="default"]')!.click());
  assert.deepEqual(latestSelection,{kind:"native",providerId:"opencode",profileId:"",model:"fixture-default"});
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-account-slot="acct_slot01"]')!.click());
  assert.deepEqual(latestSelection,{kind:"native",providerId:"opencode",profileId:"acct_slot01",model:"deepseek-chat"});
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-model-id="opencode"]')!.click());
  assert.deepEqual(latestSelection,{kind:"native",providerId:"opencode",profileId:"acct_slot01",model:"deepseek-chat"});
  const {selectAgentTaskRuntime}=await import("../src/lib/agent-task-runtime");
  const {runtime}=selectAgentTaskRuntime(baseConfig,undefined,latestSelection as Parameters<typeof selectAgentTaskRuntime>[2]);
  assert.deepEqual(runtime,{kind:"native",runtimeId:"opencode@acct_slot01",model:"deepseek-chat"});
  assert.equal(native.getProviders()[0]?.profiles.find(p=>p.id==="default")?.model,"fixture-default");
  assert.deepEqual(native.calls.createProfile,[{providerId:"opencode",label:"Fixture DeepSeek"},{providerId:"opencode",label:"Fixture Gemini"}]);
});

test("Gemini API-key slot uses its exact bound stable model, not the discovered preview alias", async () => {
  const stable="gemini-3.1-flash-lite", preview=stable+"-preview";
  const native=makeNativeFixture([{
    providerId:"gemini-cli",installed:true,supported:true,activeProfileId:"default",
    models:[{id:preview,name:"Flash Lite Preview",shortName:"Preview",supportedEfforts:["medium"],defaultEffort:"medium"}],
    profiles:[
      {id:"default",providerId:"gemini-cli",label:"Default fixture",isDefault:true,authorized:true,authorizationMode:"api-key",status:"ready",model:"gemini-3.1-pro-preview",createdAt:"2026-12-06T10:00:00.000Z"},
      {id:"acct_fixture123",providerId:"gemini-cli",label:"Stable fixture",isDefault:false,authorized:true,authorizationMode:"api-key",status:"needs_verification",model:stable,createdAt:"2026-12-06T10:00:00.000Z"},
    ],
  }]);
  const acp=makeAcpFixture(),siwc=makeChatGptFixture();
  let latestSelection:unknown;let currentAgent:{ready:Promise<void>}|undefined;
  function Spy(){const {agent,snapshot}=useBetterMeAgent();currentAgent=agent;latestSelection=snapshot?.data.selection;return null;}
  const host=dom.document.createElement("div");dom.document.body.append(host);root=createRoot(host as unknown as Element);
  await flush(()=>root!.render(<UiPreferencesProvider initialPreferences={{locale:"zh",theme:"dark",workspaceThemeId:"atelier"}}>
    <BetterMeAgentProvider workspaceKey="gemini-exact-slot-model" deferInitialRouting><Spy/>
      <ChatGptComposerMenu llmConfig={baseConfig} client={siwc.client} acpClient={acp.client} nativeAccountsClient={native.client}/>
    </BetterMeAgentProvider></UiPreferencesProvider>));
  await React.act(async()=>{await currentAgent?.ready;});
  await flush(()=>dom.document.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")!.click());
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="gemini"]')!.click());
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-account-slot="acct_fixture123"]')!.click());
  assert.equal((latestSelection as {model?:string}).model,stable);
  assert.equal((latestSelection as {profileId?:string}).profileId,"acct_fixture123");
  assert.match(dom.document.querySelector('[data-testid="bm-account-count-badge"]')?.textContent??"",/1\/2 已验证/);
  assert.match(dom.document.querySelector('.bm-picker-tier-title')?.textContent??"",/Stable fixture.*已授权 · 待运行验证/);
  assert.doesNotMatch(dom.document.querySelector('.bm-picker-tier-title')?.textContent??"",/已授权就绪/);
  assert.ok(dom.document.querySelector('[data-model-id="'+stable+'"]'));
  assert.equal(dom.document.querySelector('[data-model-id="'+preview+'"]'),null);
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-model-id="'+stable+'"]')!.click());
  const {selectAgentTaskRuntime}=await import("../src/lib/agent-task-runtime");
  const {runtime}=selectAgentTaskRuntime(baseConfig,undefined,latestSelection as Parameters<typeof selectAgentTaskRuntime>[2]);
  assert.equal(runtime.kind,"native");
  if(runtime.kind==="native"){
    assert.equal(runtime.runtimeId,"gemini-cli@acct_fixture123");
    assert.equal(runtime.model,stable);
    assert.equal(runtime.effort,undefined);
  }
  assert.equal(native.getProviders()[0]?.profiles.find(p=>p.id==="default")?.model,"gemini-3.1-pro-preview");
});

test("Claude Code API-key slot accepts explicit Anthropic Messages compatible model and destination, rejecting unsafe URLs",async()=>{
 const native=makeNativeFixture([{providerId:"claude-code",installed:true,supported:true,activeProfileId:"default",profiles:[{id:"default",providerId:"claude-code",label:"Default fixture",isDefault:true,authorized:false,status:"needs_authorization",createdAt:"2026-12-06T10:00:00.000Z"}]}]);
 const acp=makeAcpFixture(),siwc=makeChatGptFixture();
 let currentAgent:{ready:Promise<void>}|undefined;let selected:unknown;
 function Spy(){const {agent,snapshot}=useBetterMeAgent();currentAgent=agent;selected=snapshot?.data.selection;return null;}
 const host=dom.document.createElement("div");dom.document.body.append(host);root=createRoot(host as unknown as Element);
 await flush(()=>root!.render(<UiPreferencesProvider initialPreferences={{locale:"zh",theme:"dark",workspaceThemeId:"atelier"}}><BetterMeAgentProvider workspaceKey="claude-explicit-custom-endpoint" deferInitialRouting><Spy/><ChatGptComposerMenu llmConfig={baseConfig} client={siwc.client} acpClient={acp.client} nativeAccountsClient={native.client}/></BetterMeAgentProvider></UiPreferencesProvider>));
 await React.act(async()=>{await currentAgent?.ready;});
 await flush(()=>dom.document.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")!.click());
 await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="claude"]')!.click());
 await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-add-account-btn"]')!.click());
 await flush(()=>setInputValue(dom.document.querySelector<HTMLInputElement>('[aria-label="新 CLI 账号备注名"]')!,"Synthetic third-party"));
 await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-testid="bm-submit-new-account-btn"]')!.click());
 const apiKeyButton=Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button")).find(b=>b.textContent?.trim()==="API Key")!;await flush(()=>apiKeyButton.click());
 const endpoint=dom.document.querySelector<HTMLInputElement>('[aria-label="Claude Code API 地址"]')!;assert.ok(endpoint);assert.equal(endpoint.value,"https://api.anthropic.com");
 const model=dom.document.querySelector<HTMLInputElement>('[aria-label="Claude Code 模型 ID"]')!;assert.ok(model);
 const key=dom.document.querySelector<HTMLInputElement>('[data-testid="native-apikey-input-claude-code"]')!;
 const save=dom.document.querySelector<HTMLButtonElement>('[data-testid="native-apikey-save-claude-code"]')!;
 await flush(()=>setInputValue(key,"synthetic-fixture-key"));assert.equal(save.disabled,true,"must explicitly enter a model");
 await flush(()=>setInputValue(model,"synthetic-claude-compatible"));
 for(const invalid of ["http://fixture.invalid","https://fixture.invalid:8443","https://user:pass@fixture.invalid","https://fixture.invalid?secret=x","https://fixture.invalid#fragment"]){await flush(()=>setInputValue(endpoint,invalid));assert.equal(save.disabled,true);await flush(()=>save.click());}
 assert.equal(native.calls.authorizeApiKey.length,0);
 await flush(()=>setInputValue(endpoint,"https://fixture.invalid/anthropic"));assert.equal(save.disabled,false);
 await flush(()=>save.click());
 assert.deepEqual(native.calls.authorizeApiKey,[{providerId:"claude-code",profileId:"acct_slot01",model:"synthetic-claude-compatible",endpoint:"https://fixture.invalid/anthropic"}]);
 assert.equal(native.getProviders()[0]?.profiles.find(p=>p.id==="default")?.authorized,false);
 assert.equal(native.getProviders()[0]?.profiles.find(p=>p.id==="acct_slot01")?.model,"synthetic-claude-compatible");
 assert.equal((selected as {model?:string}).model,"synthetic-claude-compatible");
});

test("Claude saved provider-default connection never labels or dispatches a synthetic High effort",async()=>{
 const model="fixture-google-default";const native=makeNativeFixture([{providerId:"claude-code",installed:true,supported:true,activeProfileId:"default",profiles:[{id:"default",providerId:"claude-code",label:"Default fixture",isDefault:true,authorized:true,authorizationMode:"api-key",status:"ready",model,effortMode:"provider-default",createdAt:"2026-12-06T10:00:00.000Z"}]}]);
 const acp=makeAcpFixture(),siwc=makeChatGptFixture();let latestSelection:unknown;let currentAgent:{ready:Promise<void>}|undefined;
 function Spy(){const {agent,snapshot}=useBetterMeAgent();currentAgent=agent;latestSelection=snapshot?.data.selection;return null;}
 const host=dom.document.createElement("div");dom.document.body.append(host);root=createRoot(host as unknown as Element);
 await flush(()=>root!.render(<UiPreferencesProvider initialPreferences={{locale:"zh",theme:"dark",workspaceThemeId:"atelier"}}><BetterMeAgentProvider workspaceKey="native-provider-default-effort" deferInitialRouting><Spy/><ChatGptComposerMenu llmConfig={baseConfig} client={siwc.client} acpClient={acp.client} nativeAccountsClient={native.client}/></BetterMeAgentProvider></UiPreferencesProvider>));
 await React.act(async()=>{await currentAgent?.ready;});
 const trigger=dom.document.querySelector<HTMLButtonElement>(".chatgpt-composer-trigger")!;
 await flush(()=>trigger.click());await flush(()=>dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="claude"]')!.click());
 const row=dom.document.querySelector<HTMLButtonElement>(`[data-model-id="${model}"]`)!;assert.ok(row);assert.match(row.textContent??"",/服务商默认/);assert.doesNotMatch(row.textContent??"",/High/);
 await flush(()=>row.click());assert.deepEqual(latestSelection,{kind:"native",providerId:"claude-code",profileId:"",model});assert.doesNotMatch(trigger.textContent??"",/High/);
 const {selectAgentTaskRuntime}=await import("../src/lib/agent-task-runtime");const {runtime}=selectAgentTaskRuntime(baseConfig,undefined,latestSelection as Parameters<typeof selectAgentTaskRuntime>[2]);assert.equal(runtime.kind,"native");if(runtime.kind==="native")assert.equal(runtime.effort,undefined);
});
