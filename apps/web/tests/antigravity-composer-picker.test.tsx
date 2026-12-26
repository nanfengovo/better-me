import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import {
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  type AntigravityAcpState,
  type AntigravityAuthMethodId,
  type ChatGptState,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import type { ChatGptClient } from "../src/services/chatgpt-client";
import type { AntigravityAcpClient } from "../src/services/acp-client";
import type { NativeAccountsClient } from "../src/services/native-accounts-client";
import { AgentStorageConflict, createMemoryAgentRepository, emptyAgentState, type AgentRepository } from "../src/lib/betterme-agent/storage";

registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (url.endsWith(".svg") || url.endsWith(".woff2")) return { format: "module", source: `export default "${url}";`, shortCircuit: true };
    return next(url, context);
  },
});

const dom = new Window({ url: "http://acp-picker-fixture.invalid" });
const React = await import("react");
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  HTMLDialogElement: dom.HTMLDialogElement ?? dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  MouseEvent: dom.MouseEvent,
  PointerEvent: dom.PointerEvent ?? dom.MouseEvent,
  KeyboardEvent: dom.KeyboardEvent,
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
const { ChatGptComposerMenu, composerPopoverPlacement } = await import("../src/components/ChatGptComposerMenu");

const baseConfig: LlmConfig = {
  provider: "openai-compatible",
  baseUrl: "https://api.example.invalid/v1",
  apiKey: "",
  model: "deepseek-chat",
  temperature: 0.3,
};

function makeIdleChatGptClient(overrides: Partial<ChatGptState> = {}): ChatGptClient {
  const emptyState: ChatGptState = {
    profiles: [],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
    ...overrides,
  };
  return {
    state: async () => emptyState,
    signIn: async () => ({ attemptId: "att-1", authorizationUrl: "https://auth.openai.com/oauth/authorize?client_id=test" }),
    cancelSignIn: async () => emptyState,
    selectProfile: async () => emptyState,
    signOut: async () => ({ state: emptyState, remoteRevoked: true }),
    removeProfile: async () => ({ state: emptyState, revocation: "no-local-session" }),
    models: async () => [],
    retry: async () => emptyState,
    respond: async () => { throw new Error("unused"); },
  };
}

function makeFakeAcpClient(overrides: Partial<AntigravityAcpState> = {}) {
  let current: AntigravityAcpState = {
    available: true,
    installed: true,
    binaryPath: "/usr/local/bin/agy",
    version: "1.5.18",
    authenticated: true,
    tier: { id: "g1-ultra-tier", name: "Google AI Ultra" },
    availableModes: ["default", "accept-edits", "plan", "auto"],
    models: [...DEFAULT_ANTIGRAVITY_MODEL_CATALOG],
    defaultModelId: "gemini-4-neon",
    defaultEffort: "high",
    ...overrides,
  };
  const calls = { state: 0, probe: 0, login: [] as Array<AntigravityAuthMethodId | undefined> };
  const client: AntigravityAcpClient = {
    state: async () => { calls.state++; return current; },
    probe: async () => { calls.probe++; return current; },
    models: async () => current,
    login: async (method) => {
      calls.login.push(method);
      current = { ...current, authenticated: true, tier: { id: "g1-ultra-tier", name: "Google AI Ultra" } };
      return { status: "completed", authenticated: true, tier: current.tier };
    },
  };
  return { client, calls };
}

let root: ReturnType<typeof createRoot> | undefined;
async function flush(action: () => void = () => {}) {
  await React.act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}

afterEach(async () => {
  await flush(() => root?.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
});

after(() => {
  dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("Compact 336px Antigravity popover fits sidebars cleanly and never overflows narrow viewports", () => {
  const narrowSidebar = { left: 1220, right: 1600 }; // 380px docked right sidebar
  const viewport = { width: 1600, height: 900 };
  const placed = composerPopoverPlacement(
    { left: 1260, right: 1410, top: 840, bottom: 870 },
    viewport,
    336,
    "right",
    narrowSidebar,
  );
  assert.equal(placed.width, 336);
  assert.ok(placed.left >= 1220 + 12 && placed.left + placed.width <= 1600 - 12);

  // Ultra-narrow 360px mobile viewport clamps strictly within [12, 348]
  const mobileViewport = { width: 360, height: 780 };
  const clampedMobile = composerPopoverPlacement(
    { left: 180, right: 330, top: 700, bottom: 730 },
    mobileViewport,
    336,
    "right",
  );
  assert.equal(clampedMobile.width, 336);
  assert.equal(clampedMobile.left, 12);
});

test("ModelPickerPopover stays lazy & zero-localStorage on mount, switches channels, filters search, and supports ⌘1–⌘8 shortcuts", async () => {
  const acp = makeFakeAcpClient();
  const siwc = makeIdleChatGptClient();
  let latestSelection: unknown;
  let currentAgent: { ready: Promise<void> } | undefined;

  function SelectionSpy() {
    const { agent, snapshot } = useBetterMeAgent();
    currentAgent = agent;
    latestSelection = snapshot?.data.selection;
    return null;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
      <BetterMeAgentProvider workspaceKey="acp-picker-1" deferInitialRouting>
        <SelectionSpy />
        <ChatGptComposerMenu llmConfig={baseConfig} client={siwc} acpClient={acp.client} />
      </BetterMeAgentProvider>
    </UiPreferencesProvider>,
  ));
  await React.act(async () => {
    await currentAgent?.ready;
  });

  assert.equal(acp.calls.state, 0, "closed picker must not poll ACP state");
  assert.equal(dom.localStorage.length, 0, "mount must never write to localStorage");

  const trigger = dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement;
  await flush(() => trigger.click());

  assert.equal(acp.calls.state, 1);
  assert.equal(dom.localStorage.length, 0, "opening picker must not write to localStorage");
  assert.match(dom.document.body.textContent ?? "", /Google AI Ultra/);

  // Press ⌘1 -> selects Gemini 4 Neon (High)
  await flush(() => {
    dom.document.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "1", metaKey: true, bubbles: true }));
  });
  assert.deepEqual(latestSelection, {
    kind: "antigravity",
    profileId: "",
    model: "gemini-4-neon",
    effort: "high",
    permissionMode: "accept-edits",
  });
  assert.match(trigger.textContent ?? "", /Gemini 4 Neon High/);

  // Search filtering narrows model list
  const searchInput = dom.document.querySelector('input[aria-label="搜索模型"]') as HTMLInputElement;
  assert.ok(searchInput);
  await flush(() => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(searchInput, "Opus");
    searchInput.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  const filteredOptions = [...dom.document.querySelectorAll<HTMLButtonElement>("[role='option']")];
  assert.equal(filteredOptions.length, 1);
  assert.match(filteredOptions[0]!.textContent ?? "", /Claude Opus 5\.5/);

  // Switch provider tabs cleanly (API & ChatGPT)
  const apiTab = dom.document.querySelector('[data-provider-tab="api"]') as HTMLButtonElement;
  await flush(() => apiTab.click());
  assert.match(dom.document.body.textContent ?? "", /deepseek-chat/);
  assert.ok(dom.document.querySelector('[data-character-preview="deepseek"][data-current-form="default"]'));
  assert.equal(dom.document.querySelector('[role="slider"]'), null, "third-party endpoints do not gain unsupported controls");

  const chatGptTab = dom.document.querySelector('[data-provider-tab="chatgpt"]') as HTMLButtonElement;
  await flush(() => chatGptTab.click());
  assert.ok(dom.document.querySelector("[data-oai-siwc-composer-button]"));
  assert.ok(dom.document.querySelector('[data-character-preview="codex"]'));
  const directSlider = dom.document.querySelector('[role="slider"]');
  assert.ok(directSlider, "ChatGPT Direct renders interactive reasoning depth slider");
  const stopHigh = dom.document.querySelector('[data-effort-stop="high"]') as HTMLButtonElement;
  assert.ok(stopHigh);
  assert.equal(stopHigh.disabled, false);
  await flush(() => stopHigh.click());
  assert.equal(dom.document.querySelector(".bm-thinking-tier-value")?.getAttribute("data-effort"), "high");
  assert.ok(dom.document.querySelector('[data-character-preview="codex"][data-current-form="high"]'));

  const claude = dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="claude"]')!;
  await flush(() => claude.click());
  assert.equal(dom.document.querySelectorAll('[data-character-preview="claude"] [data-preview-form]').length, 5);
  const gemini = dom.document.querySelector<HTMLButtonElement>('[data-provider-tab="gemini"]')!;
  await flush(() => gemini.click());
  assert.equal(gemini.getAttribute("aria-selected"), "true");
  assert.match(dom.document.body.textContent ?? "", /Gemini CLI 适配器不发送显式推理强度|Gemini CLI adapter does not send an explicit reasoning effort/);
  assert.equal(dom.document.querySelector('[data-character-preview="gemini"], [role="slider"]'), null);
});

test("Cosmic Starfield slider adapts to 4-tier Extra High, 3-tier Carbon ceiling, Orchestrator lock, and opens cascading Quota Popover", async () => {
  const acp = makeFakeAcpClient();
  const siwc = makeIdleChatGptClient({
    activeProfileId: "p-limit",
    profiles: [
      {
        id: "p-limit",
        label: "alex@example.com",
        state: "connected",
        sharing: true,
        issue: {
          kind: "limit",
          code: "rate_limit",
          message: "Rate limit reached",
          status: 429,
        },
      },
    ],
  });
  let latestSelection: unknown;
  let currentAgent: { ready: Promise<void> } | undefined;

  function SelectionSpy() {
    const { agent, snapshot } = useBetterMeAgent();
    currentAgent = agent;
    latestSelection = snapshot?.data.selection;
    return null;
  }

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 401 })) as typeof fetch;

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  try {
    await flush(() => root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="acp-picker-2" deferInitialRouting>
          <SelectionSpy />
          <ChatGptComposerMenu llmConfig={baseConfig} client={siwc} acpClient={acp.client} />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ));
    await React.act(async () => {
      await currentAgent?.ready;
    });

    const trigger = dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement;
    await flush(() => trigger.click());

    // Switch to Antigravity tab (since connected ChatGPT profile defaults to chatgpt tab initially)
    const agyTab = dom.document.querySelector('[data-provider-tab="antigravity"]') as HTMLButtonElement;
    await flush(() => agyTab.click());

    assert.ok(dom.document.querySelector(".bm-slider-header"), "Reasoning level header must render");
    assert.ok(dom.document.querySelector(".bm-pill-track--nebula.is-starry"), "Cosmic starfield track must render");

    const hydrogenOption = dom.document.querySelector('[data-model-id="gemini-4-hydrogen"]') as HTMLButtonElement;
    await flush(() => hydrogenOption.click());
    const medStop = dom.document.querySelector('[data-effort-stop="medium"]') as HTMLButtonElement;
    await flush(() => medStop.click());
    assert.match(trigger.textContent ?? "", /Gemini 4 Hydrogen Medium/);

    // 1. Select Gemini 4 Neon (4-tier) and set Extra High (`xhigh`)
    const neonOption = dom.document.querySelector('[data-model-id="gemini-4-neon"]') as HTMLButtonElement;
    await flush(() => neonOption.click());

    const extraStop = dom.document.querySelector('[data-effort-stop="xhigh"]') as HTMLButtonElement;
    assert.equal(extraStop.disabled, false);
    await flush(() => extraStop.click());

    assert.deepEqual(latestSelection, {
      kind: "antigravity",
      profileId: "",
      model: "gemini-4-neon",
      effort: "xhigh",
      permissionMode: "accept-edits",
    });
    assert.match(trigger.textContent ?? "", /Gemini 4 Neon Extra High/);
    assert.equal(dom.document.querySelector(".bm-thinking-tier-value")?.textContent, "Extra High");
    let appearance = dom.document.querySelector('[data-character-preview="antigravity"][data-current-form="xhigh"]');
    assert.ok(appearance);
    assert.deepEqual(
      [...appearance.querySelectorAll("[data-preview-form]")].map(button => button.getAttribute("data-preview-form")),
      ["default", "low", "medium", "high", "xhigh"],
    );
    const originalButton = appearance.querySelector<HTMLButtonElement>('button[aria-label="查看原画"]')!;
    assert.equal(originalButton.disabled, false);
    await flush(() => originalButton.click());
    const originalDialog = appearance.querySelector<HTMLDialogElement>("dialog[open]")!;
    assert.ok(originalDialog);
    assert.equal(originalDialog.querySelector(".bm-character-detail-art [data-effort-form]")?.getAttribute("data-effort-form"), "default");
    assert.equal(appearance.querySelector(".bm-thinking-character-stage [data-effort-form]")?.getAttribute("data-effort-form"), "xhigh");
    assert.equal((latestSelection as { effort?: string }).effort, "xhigh");
    await flush(() => originalDialog.close());

    // Keyboard ArrowLeft steps down `xhigh` -> `high`
    const slider = dom.document.querySelector('[role="slider"]') as HTMLDivElement;
    await flush(() => {
      slider.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    assert.equal((latestSelection as { effort?: string }).effort, "high");
    assert.equal(appearance.querySelector('[data-preview-form="high"]')?.getAttribute("aria-pressed"), "true");

    await flush(() => appearance!.querySelector<HTMLButtonElement>('[data-preview-form="medium"]')!.click());
    assert.equal((latestSelection as { effort?: string }).effort, "medium");
    assert.equal(dom.document.querySelector('[data-effort-stop="medium"]')?.getAttribute("aria-checked"), "true");
    assert.equal(appearance.querySelector(".bm-thinking-character-stage [data-effort-form]")?.getAttribute("data-effort-form"), "medium");

    // Set back to xhigh, then switch to 3-tier Gemini 4 Carbon -> clamps to `high` and disables `Extra`
    await flush(() => extraStop.click());
    const carbonOption = dom.document.querySelector('[data-model-id="gemini-4-carbon"]') as HTMLButtonElement;
    await flush(() => carbonOption.click());
    assert.equal((latestSelection as { effort?: string }).effort, "high", "3-tier Carbon must clamp xhigh down to high");
    assert.equal((dom.document.querySelector('[data-effort-stop="xhigh"]') as HTMLButtonElement).disabled, true);
    assert.match(trigger.textContent ?? "", /Gemini 4 Carbon High/);
    appearance = dom.document.querySelector('[data-character-preview="antigravity"][data-current-form="high"]');
    assert.ok(appearance);
    assert.equal(appearance.querySelector<HTMLButtonElement>('[data-preview-form="xhigh"]')!.disabled, true);
    assert.equal(appearance.querySelector(".bm-thinking-character-stage [data-effort-form]")?.getAttribute("data-effort-form"), "high");

    // 2. Switch to Orchestrator (Neon) -> locks slider into Auto mode and omits `effort`
    const orchOption = dom.document.querySelector('[data-model-id="gemini-pro-orchestrator-neon"]') as HTMLButtonElement;
    await flush(() => orchOption.click());
    assert.deepEqual(latestSelection, {
      kind: "antigravity",
      profileId: "",
      model: "gemini-pro-orchestrator-neon",
      permissionMode: "accept-edits",
    });
    assert.equal(dom.document.querySelector('[role="slider"]')?.getAttribute("aria-disabled"), "true");

    // 3. Click `查看用量明细` -> opens cascading Quota Details Popover showing Gemini & Claude/GPT 0% left
    assert.equal(dom.document.querySelector('[data-testid="bm-quota-popover"]'), null);
    const quotaBtn = dom.document.querySelector('[data-testid="bm-picker-quota-trigger"]') as HTMLButtonElement;
    assert.ok(quotaBtn);
    await flush(() => quotaBtn.click());
    const quotaPopover = dom.document.querySelector('[data-testid="bm-quota-popover"]');
    assert.ok(quotaPopover, "Cascading quota sub-popover must open on trigger click");
    assert.match(quotaPopover.textContent ?? "", /Gemini 模型/);
    assert.match(quotaPopover.textContent ?? "", /Claude 与 GPT 模型/);
    assert.match(quotaPopover.textContent ?? "", /0% left/);

    // 4. Switch Permission Mode (`accept-edits` -> `plan`) and ensure `yolo` is never offered
    const permTrigger = dom.document.querySelector(".bm-picker-perm-btn") as HTMLButtonElement;
    await flush(() => permTrigger.click());
    const permItems = [...dom.document.querySelectorAll<HTMLButtonElement>("[role='menuitemradio']")];
    assert.deepEqual(
      permItems.map(el => el.getAttribute("data-permission-mode")),
      ["default", "accept-edits", "plan", "auto"],
    );
    const planItem = dom.document.querySelector('[data-permission-mode="plan"]') as HTMLButtonElement;
    await flush(() => planItem.click());
    assert.equal((latestSelection as { permissionMode?: string }).permissionMode, "plan");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Unauthenticated Antigravity ACP footer exposes 1-click official Google OAuth login", async () => {
  const acp = makeFakeAcpClient({ authenticated: false, tier: undefined });
  const siwc = makeIdleChatGptClient();

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
      <BetterMeAgentProvider workspaceKey="acp-picker-auth" deferInitialRouting>
        <ChatGptComposerMenu llmConfig={baseConfig} client={siwc} acpClient={acp.client} />
      </BetterMeAgentProvider>
    </UiPreferencesProvider>,
  ));

  const trigger = dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement;
  await flush(() => trigger.click());

  const agyTab = dom.document.querySelector('[data-provider-tab="antigravity"]') as HTMLButtonElement;
  await flush(() => agyTab.click());

  const loginBtn = dom.document.querySelector(".bm-picker-login-btn") as HTMLButtonElement;
  assert.ok(loginBtn);
  await flush(() => loginBtn.click());
  assert.deepEqual(acp.calls.login, ["oauth-personal"]);
  assert.match(dom.document.body.textContent ?? "", /Google AI Ultra/);
});

test("Unauthenticated Antigravity manual_terminal_required login retains agy acp --login hint alongside login action", async () => {
  const baseAcp = makeFakeAcpClient({ authenticated: false, tier: undefined });
  const siwc = makeIdleChatGptClient();
  let loginCalls = 0;
  const manualAcpClient: AntigravityAcpClient = {
    ...baseAcp.client,
    login: async () => {
      loginCalls++;
      return {
        status: "manual_terminal_required",
        authenticated: false,
        commandHint: "agy acp --login",
        message: "请在终端完成首次授权",
      };
    },
  };

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
      <BetterMeAgentProvider workspaceKey="acp-picker-manual-login" deferInitialRouting>
        <ChatGptComposerMenu llmConfig={baseConfig} client={siwc} acpClient={manualAcpClient} />
      </BetterMeAgentProvider>
    </UiPreferencesProvider>,
  ));

  const trigger = dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement;
  await flush(() => trigger.click());

  const agyTab = dom.document.querySelector('[data-provider-tab="antigravity"]') as HTMLButtonElement;
  await flush(() => agyTab.click());

  const loginBtn = dom.document.querySelector(".bm-picker-login-btn") as HTMLButtonElement;
  assert.ok(loginBtn);
  await flush(() => loginBtn.click());

  assert.equal(loginCalls, 1);
  const hintEl = dom.document.querySelector(".bm-picker-login-hint");
  assert.ok(hintEl, "manual_terminal_required hint must remain visible after post-login refresh");
  assert.match(hintEl.textContent ?? "", /agy acp --login/);
  assert.ok(dom.document.querySelector(".bm-picker-login-btn"), "retry login button must remain visible alongside hint");
});

test("Unified Orchestrator row exposes right-column Planner switcher, ★ favorites toggle cleanly without mount writes, and api tab auto-discovers local free Ollama models", async () => {
  const acp = makeFakeAcpClient();
  const siwc = makeIdleChatGptClient();
  const origFetch = globalThis.fetch;
  const localScans: boolean[] = [];
  let releaseRefresh: (() => void) | undefined;
  let refreshSignal: AbortSignal | null | undefined;
  let latestSelection: unknown;
  let currentAgent: { ready: Promise<void> } | undefined;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/v1/agent/local-models")) {
      const forced = new URL(url).searchParams.get("refresh") === "1";
      localScans.push(forced);
      if (forced) {
        refreshSignal = init?.signal;
        await new Promise<void>(resolve => { releaseRefresh = resolve; });
      }
      return Response.json({
        models: [
          {
            id: "gemma4:e2b-it-qat",
            name: "gemma4:e2b-it-qat",
            source: "ollama",
            baseUrl: "http://127.0.0.1:11434/v1",
            parameterSize: "4.5B",
            quantization: "Q4_0",
            family: "gemma4",
            isLocalWeights: true,
          },
        ],
        probedAt: "2026-12-08T12:00:00.000Z",
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  function SelectionSpy() {
    const { agent, snapshot } = useBetterMeAgent();
    currentAgent = agent;
    latestSelection = snapshot?.data.selection;
    return null;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  try {
    await flush(() => root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="acp-picker-unified-v2" deferInitialRouting>
          <SelectionSpy />
          <ChatGptComposerMenu llmConfig={baseConfig} client={siwc} acpClient={acp.client} />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ));
    await React.act(async () => { await currentAgent?.ready; });

    assert.equal(dom.localStorage.length, 0, "still zero localStorage writes before user interaction");

    await flush(() => (dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement).click());
    await flush(() => (dom.document.querySelector('[data-provider-tab="antigravity"]') as HTMLButtonElement).click());
    assert.equal(dom.localStorage.length, 0, "opening & browsing tabs never writes favorites to localStorage");

    assert.deepEqual(localScans, [], "unrelated model tabs do not start a local discovery");
    await flush(() => (dom.document.querySelector('[data-provider-tab="favorites"]') as HTMLButtonElement).click());
    assert.deepEqual(localScans, [false], "viewing the default favorites starts discovery");
    assert.match(dom.document.body.textContent ?? "", /gemma4:e2b-it-qat/);
    assert.equal(dom.localStorage.length, 0, "discovered default favorites do not write user preferences");
    const trigger = dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement;
    await flush(() => trigger.click());
    await flush(() => trigger.click());
    await flush(() => (dom.document.querySelector('[data-provider-tab="antigravity"]') as HTMLButtonElement).click());
    assert.deepEqual(localScans, [false], "reopening a remote tab does not probe");
    localScans.length = 0;
    // 1. Multiple Orchestrator models collapse into ONE Orchestrator row; right column offers Planner choices
    const orchOptions = [...dom.document.querySelectorAll<HTMLButtonElement>("[data-model-id*='orchestrator']")];
    assert.equal(orchOptions.length, 1, "Orchestrator planners collapse into 1 unified row");
    await flush(() => orchOptions[0]!.click());
    assert.equal((latestSelection as { model?: string }).model, "gemini-pro-orchestrator-neon");

    const carbonPlannerBtn = dom.document.querySelector<HTMLButtonElement>('[data-planner-model-id="gemini-pro-orchestrator"]')!;
    assert.ok(carbonPlannerBtn, "Right column exposes official Orchestrator Planner choices");
    await flush(() => carbonPlannerBtn.click());
    assert.equal((latestSelection as { model?: string }).model, "gemini-pro-orchestrator");

    // 2. Starring a non-default model (`Claude Sonnet 5.5`) persists into Favorites (`★`)
    const sonnetShell = dom.document.querySelector('[data-model-id="claude-sonnet-5-5"]')?.closest(".bm-picker-model-row-shell");
    const starBtn = sonnetShell?.querySelector<HTMLButtonElement>(".bm-picker-fav-btn");
    assert.ok(starBtn);
    await flush(() => starBtn.click());
    assert.deepEqual(localScans, [false], "first customization includes discovered defaults");
    assert.match(dom.localStorage.getItem("betterme.favoriteModels.v1") ?? "", /local-free:ollama:gemma4/, "customizing preserves the local default favorite");

    await flush(() => (dom.document.querySelector('[data-provider-tab="favorites"]') as HTMLButtonElement).click());
    assert.match(dom.document.body.textContent ?? "", /Claude Sonnet 5\.5/);

    // 3. `api` tab auto-lists local free Ollama models and 1-click updates `better-me:llm-config`
    await flush(() => (dom.document.querySelector('[data-provider-tab="api"]') as HTMLButtonElement).click());
    assert.deepEqual(localScans, [false], "favorites and API share this menu's discovery");
    const rescan = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes("重新扫描本机免费模型"));
    assert.ok(rescan);
    await flush(() => rescan.click());
    assert.deepEqual(localScans, [false, true], "explicit refresh bypasses the catalog cache");
    await flush(() => (dom.document.querySelector('[data-provider-tab="antigravity"]') as HTMLButtonElement).click());
    assert.equal(refreshSignal?.aborted, true, "leaving the catalog cancels an outstanding rescan");
    await flush(() => releaseRefresh?.());
    await flush(() => (dom.document.querySelector('[data-provider-tab="api"]') as HTMLButtonElement).click());
    assert.deepEqual(localScans, [false, true, false], "returning after cancellation starts a fresh read");
    const ollamaOption = dom.document.querySelector<HTMLButtonElement>('[data-model-id="gemma4:e2b-it-qat"]')!;
    assert.ok(ollamaOption, "auto-discovered Ollama local free model renders directly in api tab");
    await flush(() => ollamaOption.click());

    assert.equal((latestSelection as { kind?: string }).kind, "current");
    const persistedRaw = dom.localStorage.getItem("better-me:llm-config") ?? "";
    assert.match(persistedRaw, /"provider":"ollama"/);
    assert.match(persistedRaw, /"model":"gemma4:e2b-it-qat"/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("★ Favorites tab switches cleanly across Antigravity (including suffixed slugs), Codex CLI, and Ollama local free, syncing right inspector", async () => {
  const acp = makeFakeAcpClient();
  const siwc = makeIdleChatGptClient();
  const origFetch = globalThis.fetch;
  let latestSelection: { kind?: string; providerId?: string; model?: string; effort?: string } = {};
  let currentAgent: { ready: Promise<void> } | undefined;

  const nativeClient: NativeAccountsClient = {
    listProviders: async () => [
      {
        providerId: "codex",
        installed: true,
        supported: true,
        activeProfileId: "default",
        profiles: [
          { id: "default", providerId: "codex", label: "默认主账号", isDefault: true, authorized: true, status: "ready", createdAt: "" },
        ],
        models: [
          {
            id: "gpt-6.2-sol",
            name: "GPT-6.2-Sol",
            shortName: "6.2 Sol",
            recommended: true,
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "medium",
          },
        ],
      },
    ],
    createProfile: async () => { throw new Error("unused"); },
    selectProfile: async () => { throw new Error("unused"); },
    deleteProfile: async () => { throw new Error("unused"); },
    startLogin: async () => { throw new Error("unused"); },
    submitClaudeCode: async () => ({ submitted: true }),
    loginStatus: async () => ({ runtimeId: "codex", state: "complete" }),
    cancelLogin: async () => {},
    authorizeApiKey: async () => {},
    disconnect: async () => {},
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/v1/agent/local-models")) {
      return Response.json({
        models: [
          {
            id: "betterme-eval-gemma4-e2b:latest",
            name: "betterme-eval-gemma4-e2b:latest",
            source: "ollama",
            baseUrl: "http://127.0.0.1:11434/v1",
            parameterSize: "4.6B",
            isLocalWeights: true,
          },
        ],
        probedAt: "2026-12-08T12:00:00.000Z",
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  // Seed a suffixed Antigravity slug alongside Codex & Ollama in persisted favorites
  dom.localStorage.setItem(
    "betterme.favoriteModels.v1",
    JSON.stringify([
      { key: "antigravity:gemini-4-carbon", kind: "antigravity", modelId: "gemini-4-carbon-high", title: "Gemini 4 Carbon", subtitle: "Antigravity" },
      { key: "antigravity:orchestrator", kind: "antigravity", modelId: "gemini-pro-orchestrator-neon", title: "Orchestrator", subtitle: "Antigravity · Planner · Neon" },
      { key: "native-cli:codex:gpt-6.2-sol", kind: "native-cli", providerId: "codex", modelId: "gpt-6.2-sol", title: "GPT-6.2-Sol", subtitle: "Codex" },
      { key: "local-free:ollama:betterme-eval-gemma4-e2b:latest", kind: "local-free", localSource: "ollama", baseUrl: "http://127.0.0.1:11434/v1", modelId: "betterme-eval-gemma4-e2b:latest", title: "betterme-eval-gemma4-e2b:latest", subtitle: "Ollama 本机免费 · 4.6B" },
    ]),
  );

  function SelectionSpy() {
    const { agent, snapshot } = useBetterMeAgent();
    currentAgent = agent;
    latestSelection = snapshot?.data.selection ?? {};
    return null;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  try {
    await flush(() => root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", workspaceThemeId: "atelier" }}>
        <BetterMeAgentProvider workspaceKey="acp-picker-fav-switch" deferInitialRouting>
          <SelectionSpy />
          <ChatGptComposerMenu llmConfig={{ ...baseConfig, provider: "ollama", model: "betterme-eval-gemma4-e2b:latest" }} client={siwc} acpClient={acp.client} nativeAccountsClient={nativeClient} />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ));
    await React.act(async () => { await currentAgent?.ready; });

    await flush(() => (dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement).click());
    await flush(() => (dom.document.querySelector('[data-provider-tab="favorites"]') as HTMLButtonElement).click());

    // Initially Ollama (`current`) is selected; right column shows Ollama local free summary instead of Antigravity
    assert.match(dom.document.querySelector(".bm-right-model-summary")?.textContent ?? "", /betterme-eval-gemma4-e2b:latest/);
    assert.ok(dom.document.querySelector('[data-character-preview="local"][data-current-form="default"]'));

    // 1. Click suffixed Antigravity favorite (`gemini-4-carbon-high` -> normalizes to `gemini-4-carbon`)
    const carbonBtn = dom.document.querySelector<HTMLButtonElement>('[data-model-id="gemini-4-carbon-high"]')!;
    assert.ok(carbonBtn);
    await flush(() => carbonBtn.click());
    assert.equal(latestSelection.kind, "antigravity");
    assert.equal(latestSelection.model, "gemini-4-carbon");
    assert.equal(carbonBtn.getAttribute("aria-selected"), "true", "suffixed favorite row marks aria-selected=true");

    // 2. Click Codex favorite -> switches to Codex AND right column updates to Codex CLI thinking control
    const codexBtn = dom.document.querySelector<HTMLButtonElement>('[data-model-id="gpt-6.2-sol"]')!;
    await flush(() => codexBtn.click());
    assert.equal(latestSelection.kind, "native");
    assert.equal(latestSelection.providerId, "codex");
    assert.equal(latestSelection.model, "gpt-6.2-sol");
    assert.equal(codexBtn.getAttribute("aria-selected"), "true");
    assert.match(dom.document.querySelector(".bm-right-model-summary")?.textContent ?? "", /GPT-6\.2-Sol|Codex CLI/);
    assert.ok(dom.document.querySelector('[data-character-preview="codex"]'));

    // 3. Click Orchestrator favorite -> switches back to Antigravity and renders right-column Planner choices
    const orchBtn = dom.document.querySelector<HTMLButtonElement>('[data-model-id="gemini-pro-orchestrator-neon"]')!;
    await flush(() => orchBtn.click());
    assert.equal(latestSelection.kind, "antigravity");
    assert.equal(latestSelection.model, "gemini-pro-orchestrator-neon");
    assert.ok(dom.document.querySelector(".bm-planner-card"), "Planner choices appear in right column for Orchestrator favorite");

    // 4. Click Ollama local free favorite -> closes popover and switches selection.kind back to `current`
    const ollamaBtn = dom.document.querySelector<HTMLButtonElement>('[data-model-id="betterme-eval-gemma4-e2b:latest"]')!;
    await flush(() => ollamaBtn.click());
    assert.equal(latestSelection.kind, "current");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Storage-blocked BetterMeAgent shows inline sync-and-switch recovery in ModelPickerPopover without uncaught throw", async () => {
  const acp = makeFakeAcpClient();
  const siwc = makeIdleChatGptClient();
  const memoryRepo = createMemoryAgentRepository();
  const initial = {
    ...emptyAgentState("acp-picker-blocked-recovery"),
    selection: { kind: "current" as const, profileId: "", model: "" },
  };
  await memoryRepo.save({ ...initial, revision: 1 }, 0);
  // External window bumps persisted revision to 2
  await memoryRepo.save({ ...initial, revision: 2 }, 1);

  let loadCount = 0;
  let forceConflictOnce = true;
  const flakyRepo: AgentRepository = {
    load: async (key) => {
      loadCount++;
      if (loadCount === 1) {
        // First load sees stale revision 1 while repo is already at revision 2
        return { ...initial, revision: 1 };
      }
      return memoryRepo.load(key);
    },
    save: async (state, expected) => {
      if (forceConflictOnce) {
        forceConflictOnce = false;
        throw new AgentStorageConflict();
      }
      return memoryRepo.save(state, expected);
    },
  };

  let latestSelection: { kind?: string; model?: string } = {};
  let currentAgent: { ready: Promise<void>; setSelection: (s: { kind: "antigravity"; profileId: string; model: string }) => void } | undefined;

  function SelectionSpy() {
    const { agent, snapshot } = useBetterMeAgent();
    currentAgent = agent;
    latestSelection = snapshot?.data.selection ?? {};
    return null;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", workspaceThemeId: "atelier" }}>
      <BetterMeAgentProvider workspaceKey="acp-picker-blocked-recovery" repository={flakyRepo} deferInitialRouting>
        <SelectionSpy />
        <ChatGptComposerMenu llmConfig={{ ...baseConfig, provider: "ollama", model: "betterme-eval-gemma4-e2b:latest" }} client={siwc} acpClient={acp.client} />
      </BetterMeAgentProvider>
    </UiPreferencesProvider>,
  ));
  await React.act(async () => { await currentAgent?.ready; });

  // Trigger the initial storage conflict so `blocked = true`
  await flush(() => {
    currentAgent!.setSelection({ kind: "antigravity", profileId: "", model: "gemini-4-neon" });
  });

  await flush(() => (dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement).click());
  await flush(() => (dom.document.querySelector('[data-provider-tab="favorites"]') as HTMLButtonElement).click());

  const alertBefore = dom.document.querySelector<HTMLElement>('[data-testid="picker-selection-error-banner"]');
  assert.ok(alertBefore, "blocked agent renders recovery banner immediately inside popover");

  // Clicking a favorite model while blocked must NOT throw uncaught, and saves pending selection
  const carbonBtn = dom.document.querySelector<HTMLButtonElement>('[data-model-id="gemini-4-carbon"]')!;
  await flush(() => carbonBtn.click());
  const syncBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="picker-reload-and-retry-selection"]');
  assert.ok(syncBtn, "Sync & switch button is visible");

  await flush(() => syncBtn.click());
  assert.equal(dom.document.querySelector('[data-testid="picker-selection-error-banner"]'), null, "banner clears after sync");
  assert.equal(latestSelection.kind, "antigravity");
  assert.equal(latestSelection.model, "gemini-4-carbon");
});

test("Model picker CSS locks steady popover height, neutral thinking card background, 4-col slider labels, and 68px preview forms", () => {
  const composerDir = resolve(import.meta.dirname, "../src/components/composer");
  const popoverCss = readFileSync(resolve(composerDir, "model-picker-popover.css"), "utf8");
  const previewCss = readFileSync(resolve(composerDir, "thinking-character-preview.css"), "utf8");
  const sliderTsx = readFileSync(resolve(composerDir, "ThinkingDepthSlider.tsx"), "utf8");

  assert.match(popoverCss, /\.chatgpt-composer-popover\.bm-model-picker-popover\s*\{[\s\S]*?height:\s*min\(528px,\s*var\(--bm-picker-avail-h/);
  assert.doesNotMatch(popoverCss, /\.bm-thinking-card\s*\{[^}]*--bm-card-accent-bg/);
  assert.doesNotMatch(sliderTsx, /--bm-card-accent-bg/);
  assert.match(popoverCss, /\.bm-pill-labels-row\s*\{[\s\S]*?grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(previewCss, /\.bm-thinking-form\s*\{[\s\S]*?height:\s*68px/);
  assert.match(previewCss, /\.bm-thinking-character-stage-art\s*\{[\s\S]*?block-size:\s*136px/);
});
