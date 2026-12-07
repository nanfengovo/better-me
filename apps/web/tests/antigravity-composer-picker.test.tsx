import assert from "node:assert/strict";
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

  const chatGptTab = dom.document.querySelector('[data-provider-tab="chatgpt"]') as HTMLButtonElement;
  await flush(() => chatGptTab.click());
  assert.ok(dom.document.querySelector("[data-oai-siwc-composer-button]"));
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
    assert.equal(dom.document.querySelector(".bm-thinking-tier-value")?.textContent, "Extra");

    // Keyboard ArrowLeft steps down `xhigh` -> `high`
    const slider = dom.document.querySelector('[role="slider"]') as HTMLDivElement;
    await flush(() => {
      slider.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    assert.equal((latestSelection as { effort?: string }).effort, "high");

    // Set back to xhigh, then switch to 3-tier Gemini 4 Carbon -> clamps to `high` and disables `Extra`
    await flush(() => extraStop.click());
    const carbonOption = dom.document.querySelector('[data-model-id="gemini-4-carbon"]') as HTMLButtonElement;
    await flush(() => carbonOption.click());
    assert.equal((latestSelection as { effort?: string }).effort, "high", "3-tier Carbon must clamp xhigh down to high");
    assert.equal((dom.document.querySelector('[data-effort-stop="xhigh"]') as HTMLButtonElement).disabled, true);
    assert.match(trigger.textContent ?? "", /Gemini 4 Carbon High/);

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
