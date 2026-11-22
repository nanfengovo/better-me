import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import type { ChatGptModel, ChatGptState } from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import type { ChatGptClient } from "../src/services/chatgpt-client";

registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (url.endsWith(".svg") || url.endsWith(".woff2")) return { format: "module", source: `export default "${url}";`, shortCircuit: true };
    return next(url, context);
  },
});

const dom = new Window({ url: "http://siwc-ui-fixture.invalid" });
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
  KeyboardEvent: dom.KeyboardEvent,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

// Happy-DOM does not always implement showModal/close on HTMLDialogElement.
const proto = (dom.HTMLElement as unknown as { prototype: Record<string, unknown> }).prototype;
if (typeof proto.showModal !== "function") {
  proto.showModal = function showModal(this: HTMLElement) { this.setAttribute("open", ""); };
}
if (typeof proto.close !== "function") {
  proto.close = function close(this: HTMLElement) { this.removeAttribute("open"); };
}

const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { BetterMeAgentProvider, useBetterMeAgent } = await import("../src/lib/betterme-agent/react");
const { ChatGptComposerMenu } = await import("../src/components/ChatGptComposerMenu");
const { ChatGptAgentControls } = await import("../src/components/ChatGptAgentControls");
const { AgentTopBarStatus } = await import("../src/components/AgentTopBarStatus");
const { AgentPetLauncher } = await import("../src/components/AgentPetLauncher");
const { getPetStateSpeech, getPetVideoPrompt } = await import("../src/lib/pet-media-store");

const baseConfig: LlmConfig = {
  provider: "openai-compatible",
  baseUrl: "https://api.example.invalid/v1",
  apiKey: "",
  model: "deepseek-chat",
  temperature: 0.3,
};

let root: ReturnType<typeof createRoot> | undefined;
async function flush(action: () => void = () => {}) {
  await React.act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 15));
  });
}

function makeFakeClient(initialState: ChatGptState, modelsByProfile: Record<string, ChatGptModel[]> = {}): {
  client: ChatGptClient;
  calls: { state: number; models: string[]; signIn: unknown[]; retry: string[]; selectProfile: string[] };
  setState: (next: ChatGptState) => void;
} {
  let currentState = initialState;
  const calls = { state: 0, models: [] as string[], signIn: [] as unknown[], retry: [] as string[], selectProfile: [] as string[] };
  const client: ChatGptClient = {
    state: async () => { calls.state++; return currentState; },
    signIn: async (options) => {
      calls.signIn.push(options ?? {});
      return { attemptId: "att-1", authorizationUrl: "https://auth.openai.com/oauth/authorize?client_id=test" };
    },
    cancelSignIn: async () => currentState,
    selectProfile: async (profileId) => {
      calls.selectProfile.push(profileId);
      currentState = { ...currentState, activeProfileId: profileId };
      return currentState;
    },
    signOut: async () => ({ state: { ...currentState, profiles: [] }, remoteRevoked: true }),
    models: async (profileId) => { calls.models.push(profileId); return modelsByProfile[profileId] ?? []; },
    retry: async (profileId) => { calls.retry.push(profileId); return currentState; },
    respond: async () => { throw new Error("not used in UI test"); },
  };
  return { client, calls, setState: next => { currentState = next; } };
}

afterEach(async () => {
  await flush(() => root?.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  Reflect.deleteProperty(dom as unknown as Record<string, unknown>, "desktopApi");
});

after(() => {
  dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("ChatGptComposerMenu stays lazy when closed and opens official Continue with ChatGPT flow via desktopApi", async () => {
  const openedUrls: string[] = [];
  (dom as unknown as { desktopApi?: { openExternal: (url: string) => Promise<void> } }).desktopApi = {
    openExternal: async (url: string) => { openedUrls.push(url); },
  };
  const fake = makeFakeClient({
    profiles: [],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
  });

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(
    <UiPreferencesProvider>
      <BetterMeAgentProvider workspaceKey="siwc-test-lazy">
        <ChatGptComposerMenu llmConfig={baseConfig} client={fake.client} />
      </BetterMeAgentProvider>
    </UiPreferencesProvider>,
  ));

  assert.equal(fake.calls.state, 0, "closed composer menu must not poll ChatGPT state on default model");

  const trigger = dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement;
  assert.ok(trigger);
  await flush(() => trigger.click());

  assert.equal(fake.calls.state, 1);
  const continueBtn = dom.document.querySelector("[data-oai-siwc-composer-button]") as HTMLButtonElement;
  assert.ok(continueBtn, "official ContinueWithChatGPTButton must render when disconnected");
  assert.match(continueBtn.textContent ?? "", /使用 ChatGPT 登录|Continue with ChatGPT/);

  await flush(() => continueBtn.click());
  assert.equal(fake.calls.signIn.length, 1);
  assert.deepEqual(openedUrls, ["https://auth.openai.com/oauth/authorize?client_id=test"]);
});

test("ChatGptComposerMenu lists real models, toggles ChatGPT plan switch, renders official usage banner, and syncs AgentTopBarStatus", async () => {
  const openedUrls: string[] = [];
  (dom as unknown as { desktopApi?: { openExternal: (url: string) => Promise<void> } }).desktopApi = {
    openExternal: async (url: string) => { openedUrls.push(url); },
  };
  const fake = makeFakeClient(
    {
      activeProfileId: "prof-1",
      profiles: [{
        id: "prof-1",
        label: "alex@example.com · prof-1",
        name: "Alex",
        email: "alex@example.com",
        state: "connected",
        sharing: true,
      }],
      usageUrl: "https://chatgpt.com/settings/usage",
      automaticBillingFallback: false,
    },
    {
      "prof-1": [
        { slug: "gpt-5-mini", displayName: "GPT-5 Mini" },
        { slug: "gpt-5", displayName: "GPT-5" },
      ],
    },
  );

  let latestSelection: unknown;
  function SelectionObserver() {
    const { snapshot } = useBetterMeAgent();
    latestSelection = snapshot?.data.selection;
    return null;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(
    <UiPreferencesProvider>
      <BetterMeAgentProvider workspaceKey="siwc-test-connected">
        <SelectionObserver />
        <AgentTopBarStatus config={baseConfig} active={false} onNavigateToAgent={() => {}} onOpenAiConfig={() => {}} />
        <ChatGptComposerMenu llmConfig={baseConfig} client={fake.client} />
      </BetterMeAgentProvider>
    </UiPreferencesProvider>,
  ));

  const trigger = dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement;
  await flush(() => trigger.click());

  const options = [...dom.document.querySelectorAll<HTMLButtonElement>("[role='option']")];
  assert.equal(options.length, 2);
  assert.match(options[0]!.textContent ?? "", /GPT-5 Mini/);
  assert.match(options[1]!.textContent ?? "", /GPT-5/);

  // Official @siwc/react ChatGPTUsageIndicator must appear with localized Manage usage CTA
  assert.match(dom.document.body.textContent ?? "", /正在使用 ChatGPT 套餐|Using ChatGPT plan/);
  const manageBtn = [...dom.document.querySelectorAll("button")].find(btn => /(管理用量|Manage usage)/.test(btn.textContent ?? ""));
  assert.ok(manageBtn, "Manage usage button from official @siwc/react must render");
  await flush(() => manageBtn.click());
  assert.deepEqual(openedUrls, ["https://chatgpt.com/settings/usage"]);

  // Select GPT-5 -> switches BetterMeAgent selection to chatgpt + updates top bar without API key
  await flush(() => options[1]!.click());
  assert.deepEqual(latestSelection, { kind: "chatgpt", profileId: "prof-1", model: "gpt-5" });
  assert.match(dom.document.querySelector(".agent-pill-badge")?.textContent ?? "", /ChatGPT · gpt-5/i);

  // Reopen and toggle ChatGPT plan switch off -> returns to configured model
  await flush(() => trigger.click());
  const planSwitch = dom.document.querySelector("[role='switch']") as HTMLButtonElement;
  assert.equal(planSwitch.getAttribute("aria-checked"), "true");
  await flush(() => planSwitch.click());
  assert.deepEqual(latestSelection, { kind: "current", profileId: "", model: "" });
});

test("ChatGptAgentControls renders official connection card, usage callout, and usage-limit recovery with explicit manual retry", async () => {
  const fake = makeFakeClient(
    {
      activeProfileId: "prof-limit",
      profiles: [{
        id: "prof-limit",
        label: "alex@example.com · limit",
        name: "Alex",
        email: "alex@example.com",
        state: "connected",
        sharing: true,
        issue: {
          kind: "limit",
          code: "subscription_sharing_usage_limit_exceeded",
          message: "You reached your ChatGPT plan limit.",
          status: 429,
        },
      }],
      usageUrl: "https://chatgpt.com/settings/usage",
      automaticBillingFallback: false,
    },
    {
      "prof-limit": [{ slug: "gpt-5", displayName: "GPT-5" }],
    },
  );

  let lastReady: boolean | undefined;
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(
    <UiPreferencesProvider>
      <ChatGptAgentControls
        value={{ profileId: "prof-limit", model: "gpt-5" }}
        onChange={() => {}}
        onReady={ready => { lastReady = ready; }}
        client={fake.client}
      />
    </UiPreferencesProvider>,
  ));

  assert.equal(lastReady, false, "usage-limit blocked profile must not report ready");
  assert.ok(dom.document.querySelector(".siwc-connection"), "official ChatGPTConnectionCard must render");
  assert.ok(dom.document.querySelector(".siwc-usage"), "official ChatGPTUsageIndicator must render");
  assert.ok(dom.document.querySelector(".siwc-recovery--inline"), "official ChatGPTRecoveryNotice must render");

  const retryBtn = [...dom.document.querySelectorAll("button")].find(btn => (btn.textContent ?? "").includes("允许下次手动重试"));
  assert.ok(retryBtn, "explicit manual retry action must render");
  await flush(() => retryBtn.click());
  assert.deepEqual(fake.calls.retry, ["prof-limit"]);
});

test("ChatGptAgentControls hides empty selects when disconnected and localizes all SIWC copy in zh and en", async () => {
  const failingClient: ChatGptClient = {
    ...makeFakeClient({ profiles: [], usageUrl: "https://chatgpt.com/settings/usage", automaticBillingFallback: false }).client,
    state: async () => { throw new Error("offline"); },
  };
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  // Chinese locale
  await flush(() => root!.render(
    <UiPreferencesProvider key="zh" initialPreferences={{ locale: "zh", theme: "light", workspaceThemeId: "atelier" }}>
      <ChatGptAgentControls context="setup" value={{ profileId: "", model: "" }} onChange={() => {}} onReady={() => {}} client={failingClient} />
    </UiPreferencesProvider>,
  ));
  assert.equal(dom.document.querySelector(".chatgpt-agent-fields"), null, "disconnected state must not render empty profile/model dropdowns");
  assert.match(dom.document.body.textContent ?? "", /连接你的 ChatGPT 套餐/);
  assert.match(dom.document.body.textContent ?? "", /使用 ChatGPT 登录/);
  assert.match(dom.document.body.textContent ?? "", /暂时无法连接 ChatGPT/);
  assert.match(dom.document.body.textContent ?? "", /重试/);

  // English locale
  await flush(() => root!.render(
    <UiPreferencesProvider key="en" initialPreferences={{ locale: "en", theme: "light", workspaceThemeId: "atelier" }}>
      <ChatGptAgentControls context="setup" value={{ profileId: "", model: "" }} onChange={() => {}} onReady={() => {}} client={failingClient} />
    </UiPreferencesProvider>,
  ));
  assert.match(dom.document.body.textContent ?? "", /Connect your ChatGPT plan/);
  assert.match(dom.document.body.textContent ?? "", /Continue with ChatGPT/);
  assert.match(dom.document.body.textContent ?? "", /Couldn’t connect to ChatGPT/);
  assert.match(dom.document.body.textContent ?? "", /Try again/);
});

test("AgentPetLauncher renders Pixar 3D Corgi media state machine, previews all 8 states, switches characters, and opens Agent", async () => {
  let opened = 0;
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(
    <UiPreferencesProvider>
      <AgentPetLauncher open={false} running={2} deepThinking controlsId="sidebar-1" onOpen={() => { opened++; }} />
    </UiPreferencesProvider>,
  ));

  // Default pet is pixar-corgi in deep_thinking state when deepThinking + running > 0
  const dock = dom.document.querySelector(".agent-pet-dock");
  assert.equal(dock?.getAttribute("data-pet-id"), "pixar-corgi");
  assert.equal(dock?.getAttribute("data-pet-state"), "deep_thinking");
  assert.match(
    dom.document.querySelector<HTMLImageElement>(".agent-pet-media-el.is-active")?.getAttribute("src") ?? "",
    /\/pets\/pixar-corgi\/deep_thinking\.webp$/,
  );
  assert.equal(dom.document.querySelector(".agent-pet-running-badge")?.textContent, "2");

  // Error state maps to tired clip when not running
  await flush(() => root!.render(
    <UiPreferencesProvider>
      <AgentPetLauncher open={false} running={0} hasError controlsId="sidebar-1" onOpen={() => { opened++; }} />
    </UiPreferencesProvider>,
  ));
  assert.equal(dom.document.querySelector(".agent-pet-dock")?.getAttribute("data-pet-state"), "tired");

  // Open 3D Pet Studio popover
  const wardrobeBtn = dom.document.querySelector(".agent-pet-wardrobe-trigger") as HTMLButtonElement;
  assert.ok(wardrobeBtn);
  await flush(() => wardrobeBtn.click());
  assert.ok(dom.document.querySelector(".agent-pet-wardrobe"));

  // All 8 behavior states render; clicking 击掌 previews high_five.webp
  const statePills = [...dom.document.querySelectorAll<HTMLButtonElement>(".agent-pet-state-pill")];
  assert.equal(statePills.length, 8);
  const highFivePill = statePills.find(b => (b.textContent ?? "").includes("击掌"));
  assert.ok(highFivePill);
  await flush(() => highFivePill.click());
  assert.equal(dom.document.querySelector(".agent-pet-dock")?.getAttribute("data-pet-state"), "high_five");
  assert.match(
    dom.document.querySelector<HTMLImageElement>(".agent-pet-media-el.is-active")?.getAttribute("src") ?? "",
    /\/pets\/pixar-corgi\/high_five\.webp(\?p=\d+)?$/,
  );

  // Reference image download & prompt copy tools are available
  const refDownload = dom.document.querySelector<HTMLAnchorElement>('a[download="pixar-corgi-reference.jpg"]');
  assert.equal(refDownload?.getAttribute("href"), "/pets/pixar-corgi/reference.jpg");

  // Switch to official Slowy (慢羊羊村长 — exclusive thinking grass pet) and verify thinking sprout clip
  const sheepBtn = [...dom.document.querySelectorAll<HTMLButtonElement>(".agent-pet-choice")].find(b => (b.textContent ?? "").includes("慢羊羊村长"));
  assert.ok(sheepBtn);
  await flush(() => sheepBtn.click());
  assert.equal(dom.document.querySelector(".agent-pet-dock")?.getAttribute("data-pet-id"), "wisdom-sheep");
  const thinkPill = [...dom.document.querySelectorAll<HTMLButtonElement>(".agent-pet-state-pill")].find(b => (b.textContent ?? "").includes("思考中"));
  assert.ok(thinkPill);
  await flush(() => thinkPill.click());
  assert.match(
    dom.document.querySelector<HTMLImageElement>(".agent-pet-media-el.is-active")?.getAttribute("src") ?? "",
    /\/pets\/wisdom-sheep\/thinking\.webp(\?p=\d+)?$/,
  );
  assert.equal(
    dom.document.querySelector<HTMLAnchorElement>('a[download="wisdom-sheep-reference.jpg"]')?.getAttribute("href"),
    "/pets/wisdom-sheep/reference.jpg",
  );
  // Grass copy & video prompts are exclusive to wisdom-sheep (Slowy)
  assert.match(getPetStateSpeech("wisdom-sheep", "thinking", "zh"), /智慧草/);
  assert.match(getPetVideoPrompt("wisdom-sheep", "deep_thinking", "zh"), /绿叶藤/);
  assert.doesNotMatch(getPetStateSpeech("pixar-corgi", "thinking", "zh"), /草|柳/);
  assert.doesNotMatch(getPetVideoPrompt("pixar-corgi", "deep_thinking", "zh"), /草|柳/);
  assert.doesNotMatch(getPetVideoPrompt("mochi-cat", "thinking", "zh"), /草|柳/);

  // Switch pet to vector cyber-bot and accessory to crown
  const botBtn = [...dom.document.querySelectorAll<HTMLButtonElement>(".agent-pet-choice")].find(b => (b.textContent ?? "").includes("灵动机灵"));
  assert.ok(botBtn);
  await flush(() => botBtn.click());
  assert.ok(dom.document.querySelector(".agent-sidebar-launcher .agent-pet-3d-rig.is-cyber-bot"));

  const crownBtn = [...dom.document.querySelectorAll<HTMLButtonElement>(".agent-pet-acc-pill")].find(b => (b.textContent ?? "").includes("小金冠"));
  assert.ok(crownBtn);
  await flush(() => crownBtn.click());
  assert.match(dom.localStorage.getItem("betterme.ui.preferences.v1") ?? "", /"agentPetId":"cyber-bot"/);
  assert.match(dom.localStorage.getItem("betterme.ui.preferences.v1") ?? "", /"agentPetAccessory":"crown"/);

  // Clicking primary launcher opens Agent
  const launcher = dom.document.querySelector<HTMLButtonElement>(".agent-sidebar-launcher")!;
  await flush(() => launcher.click());
  assert.equal(opened, 1);
});
