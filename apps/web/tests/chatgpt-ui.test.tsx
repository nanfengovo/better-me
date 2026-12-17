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
const { ChatGptComposerMenu, composerPopoverPlacement } = await import("../src/components/ChatGptComposerMenu");
const { ChatGptAgentControls } = await import("../src/components/ChatGptAgentControls");
const { AgentCompanion } = await import("../src/components/AgentCompanion");
const { createMemoryAgentRepository, emptyAgentState } = await import("../src/lib/betterme-agent/storage");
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
    removeProfile: async id => {
      currentState = { ...currentState, profiles: currentState.profiles.filter(profile => profile.id !== id),
        activeProfileId: currentState.activeProfileId === id ? undefined : currentState.activeProfileId };
      return { state: currentState, revocation: "no-local-session" };
    },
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
  assert.equal(dom.document.querySelector(".chatgpt-composer-popover")?.parentElement, dom.document.body, "popover escapes the clipped composer and sidebar");

  assert.equal(fake.calls.state, 1);
  const continueBtn = dom.document.querySelector("[data-oai-siwc-composer-button]") as HTMLButtonElement;
  assert.ok(continueBtn, "official ContinueWithChatGPTButton must render when disconnected");
  assert.match(continueBtn.textContent ?? "", /使用 ChatGPT 登录|Continue with ChatGPT/);

  await flush(() => continueBtn.click());
  assert.equal(fake.calls.signIn.length, 1);
  assert.deepEqual(openedUrls, ["https://auth.openai.com/oauth/authorize?client_id=test"]);
});

test("composer popover positions within the sidebar or viewport and flips above/below its trigger", () => {
  const sidebar = { left: 1100, right: 1600 }, viewport = { width: 1600, height: 900 };
  const leftEdge = composerPopoverPlacement({ left: 1112, right: 1240, top: 840, bottom: 870 }, viewport, 332, "right", sidebar);
  assert.equal(leftEdge.side, "above");
  assert.equal(leftEdge.left, 1112);
  assert.equal(leftEdge.width, 332);
  assert.ok(leftEdge.left + leftEdge.width <= sidebar.right - 12);
  const short = composerPopoverPlacement({ left: 7, right: 102, top: 10, bottom: 37 }, { width: 280, height: 220 }, 344, "left");
  assert.equal(short.side, "below");
  assert.equal(short.left, 12);
  assert.equal(short.width, 256);
  assert.ok(short.top! + short.maxHeight <= 208);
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
  let ready: boolean | undefined;
  function SelectionObserver() {
    const { snapshot } = useBetterMeAgent();
    latestSelection = snapshot?.data.selection;
    ready = snapshot?.chatGptReady;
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

  assert.match(dom.document.body.textContent ?? "", /ChatGPT 套餐调度|ChatGPT plan routing/i);
  const manageBtn = [...dom.document.querySelectorAll("button")].find(btn => /(查看用量明细|Manage usage|View usage)/i.test(btn.textContent ?? ""));
  assert.ok(manageBtn, "The account usage link is available before selecting a model");
  await flush(() => manageBtn.click());
  assert.equal(manageBtn.getAttribute("aria-expanded"), "true");
  assert.deepEqual(openedUrls, [], "Reading BetterMe usage stays in the model picker");

  // Select GPT-5 -> switches BetterMeAgent selection to chatgpt + updates top bar without API key
  await flush(() => options[1]!.click());
  assert.deepEqual(latestSelection, { kind: "chatgpt", profileId: "prof-1", model: "gpt-5", effort: "medium" });
  assert.match(dom.document.querySelector(".agent-pill-badge")?.textContent ?? "", /ChatGPT · gpt-5/i);

  // Reopen and toggle ChatGPT plan switch off -> returns to configured model
  await flush(() => trigger.click());
  const activeSlot = dom.document.querySelector<HTMLButtonElement>('[data-chatgpt-account-slot="prof-1"]')!;
  assert.equal(ready, true);
  const effort = dom.document.querySelector<HTMLButtonElement>('[data-effort-stop="xhigh"]')!;
  assert.ok(effort && !effort.disabled);
  await flush(() => effort.click());
  assert.deepEqual(latestSelection, { kind: "chatgpt", profileId: "prof-1", model: "gpt-5", effort: "xhigh" });
  assert.equal(ready, true, "changing the reasoning level does not invalidate the account or model");
  await flush(() => activeSlot.click());
  assert.equal(ready, true, "clicking the already chosen account must retain the validated catalog");
  assert.equal(dom.document.querySelectorAll("[role='option']").length, 2);
  assert.equal(fake.calls.signIn.length, 0);
  const anotherModel = [...dom.document.querySelectorAll<HTMLButtonElement>("[role='option']")].find(row => row.textContent?.includes("GPT-5 Mini"))!;
  await flush(() => anotherModel.click());
  assert.equal(ready, true, "selecting another verified model on the same account restores readiness");
  await flush(() => trigger.click());
  const planSwitch = dom.document.querySelector("[role='switch']") as HTMLButtonElement;
  assert.equal(planSwitch.getAttribute("aria-checked"), "true");
  await flush(() => planSwitch.click());
  assert.deepEqual(latestSelection, { kind: "current", profileId: "", model: "" });
});

test("the companion restores a saved ChatGPT choice and clears its pending readiness notice", async () => {
  const profileId = "saved-chatgpt", model = "gpt-5", workspaceKey = "siwc-restored-companion";
  const fake = makeFakeClient({
    activeProfileId: profileId,
    profiles: [{ id: profileId, label: "Synthetic account", state: "connected", sharing: true }],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
  });
  const catalog = Promise.withResolvers<ChatGptModel[]>();
  const client: ChatGptClient = { ...fake.client, models: async () => catalog.promise };
  const repository = createMemoryAgentRepository();
  const saved = emptyAgentState(workspaceKey);
  saved.selection = { kind: "chatgpt", profileId, model, effort: "xhigh" };
  saved.revision = 1;
  await repository.save(saved, 0);
  const runs: unknown[] = [];
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await flush(() => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}>
      <BetterMeAgentProvider workspaceKey={workspaceKey} repository={repository} deferInitialRouting>
        <AgentCompanion
          workspaceKey={workspaceKey}
          llmConfig={baseConfig}
          chatGptClient={client}
          onOpenAiConfig={() => {}}
          onOpenWorkspace={() => {}}
          sendChat={async params => {
            runs.push(params.runtime);
            return { id: "siwc-fixture-reply", role: "assistant", content: "已收到。" };
          }}
        />
      </BetterMeAgentProvider>
    </UiPreferencesProvider>,
  ));
  await flush(() => host.querySelector<HTMLButtonElement>('[aria-label="打开 Agent 伴侣"]')!.click());
  const composer = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
  await flush(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, "合成测试问题");
    composer.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  const send = () => host.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click();
  await flush(send);
  assert.equal(runs.length, 0);
  assert.match(host.querySelector(".agent-companion-chat-error")?.textContent ?? "", /尚未确认可用/);
  assert.equal(composer.value, "合成测试问题");
  await flush(() => catalog.resolve([{ slug: model, displayName: "GPT-5" }]));
  assert.equal(host.querySelector(".agent-companion-chat-error"), null);
  await flush(send);
  assert.deepEqual(runs, [{ kind: "chatgpt", profileId, model, effort: "xhigh" }]);
  assert.equal(fake.calls.signIn.length, 0);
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

test("model settings distinguish a connected account from an explicitly chosen model", async () => {
  const fake = makeFakeClient({
    activeProfileId: "profile",
    profiles: [{ id: "profile", label: "alex@example.com", state: "connected", sharing: true }],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
  }, { profile: [{ slug: "example", displayName: "Example" }] });
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  let ready = false;
  const choices: string[] = [];
  function Settings() {
    const [value, setValue] = React.useState({ profileId: "profile", model: "" });
    return <ChatGptAgentControls context="settings" value={value} client={fake.client}
      onChange={next => { choices.push(next.model); setValue(next); }} onReady={next => { ready = next; }} />;
  }
  await flush(() => root!.render(<UiPreferencesProvider><Settings /></UiPreferencesProvider>));
  assert.equal(host.querySelectorAll(".siwc-manage").length, 1);
  assert.ok(host.querySelector(".siwc-connection--connected"));
  assert.equal(host.querySelector(".siwc-usage"), null);
  assert.equal(ready, false);
  assert.deepEqual(choices, []);
  const model = host.querySelectorAll("select")[1]!;
  assert.equal(model.value, "");
  await flush(() => {
    model.value = "example";
    model.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
  assert.deepEqual(choices, ["example"]);
  assert.equal(ready, true);
  assert.equal(fake.calls.signIn.length, 0);
});

test("disconnecting a displayed Host account never switches the active Agent source to it", async () => {
  const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog");
  const fake = makeFakeClient({
    activeProfileId: "displayed",
    profiles: [{ id: "displayed", label: "Alex", state: "connected", sharing: true }],
    usageUrl: "https://chatgpt.com/settings/usage", automaticBillingFallback: false,
  });
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  const changes: string[] = [], signedOut: string[] = [];
  const client: ChatGptClient = { ...fake.client, signOut: async id => {
    signedOut.push(id);
    const result = await fake.client.signOut(id);
    fake.setState(result.state);
    return result;
  } };
  const render = (disabled: boolean) => flush(() => root!.render(
    <UiPreferencesProvider><ConfirmationProvider>
      <ChatGptAgentControls context="settings" disabled={disabled} client={client}
        value={{ profileId: "", model: "" }} onChange={choice => changes.push(choice.profileId)} onReady={() => {}} />
    </ConfirmationProvider></UiPreferencesProvider>,
  ));
  const disconnect = () => host.querySelector<HTMLButtonElement>(".siwc-connection__actions .siwc-action--secondary")!;
  await render(true);
  await flush(() => disconnect().click());
  assert.equal(host.querySelector("dialog"), null);
  await render(false);
  await flush(() => disconnect().click());
  await flush(() => host.querySelector<HTMLButtonElement>("dialog button:first-of-type")!.click());
  assert.deepEqual(signedOut, []);
  await flush(() => disconnect().click());
  await flush(() => host.querySelector<HTMLButtonElement>("dialog button.danger")!.click());
  assert.deepEqual(signedOut, ["displayed"]);
  assert.deepEqual(changes, []);
});

test("model settings do not offer an inert login action when the host cannot authorize", async () => {
  const fake = makeFakeClient({
    profiles: [], authorizationUnavailableReason: "Test host cannot authorize",
    usageUrl: "https://chatgpt.com/settings/usage", automaticBillingFallback: false,
  });
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await flush(() => root!.render(
    <UiPreferencesProvider>
      <ChatGptAgentControls context="settings" value={{ profileId: "", model: "" }}
        onChange={() => {}} onReady={() => {}} client={fake.client} />
    </UiPreferencesProvider>,
  ));
  assert.match(host.textContent ?? "", /Test host cannot authorize/);
  assert.equal(host.querySelector(".siwc-continue, select"), null);
  assert.deepEqual(fake.calls.models, []);
});

test("ChatGptAgentControls groups labeled native selects and shows both phases of refresh", async () => {
  const connected: ChatGptState = {
    activeProfileId: "profile",
    profiles: [{
      id: "profile", label: "Alex", name: "Alex", email: "alex@example.com", state: "connected", sharing: true,
    }],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
  };
  const fake = makeFakeClient(connected);
  const openedUrls: string[] = [];
  (dom as unknown as { desktopApi: { openExternal: (url: string) => Promise<void> } }).desktopApi = {
    openExternal: async url => { openedUrls.push(url); },
  };
  const modelList = [{ slug: "gpt-5", displayName: "GPT-5" }];
  const refreshedState = Promise.withResolvers<ChatGptState>();
  const refreshedModels = Promise.withResolvers<ChatGptModel[]>();
  let refreshStarted = false;
  const client: ChatGptClient = {
    ...fake.client,
    state: () => refreshStarted ? refreshedState.promise : Promise.resolve(connected),
    models: () => refreshStarted ? refreshedModels.promise : Promise.resolve(modelList),
  };
  const selection = { profileId: "profile", model: "" };
  const changes: typeof selection[] = [];
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", workspaceThemeId: "atelier" }}>
      <ChatGptAgentControls value={selection} onChange={value => changes.push(value)} onReady={() => {}} client={client} />
    </UiPreferencesProvider>,
  ));

  const controls = host.querySelector('section[aria-label="ChatGPT 账号 Agent"]');
  assert.ok(controls);
  const connection = controls.querySelector('section.siwc-connection--connected[aria-label="ChatGPT 连接"]');
  assert.ok(connection);
  assert.equal(connection.querySelector(".siwc-connection__identity strong")?.textContent, "Alex");
  assert.equal(connection.querySelector(".siwc-connection__status")?.textContent, "已连接");
  const manageButton = connection.querySelector<HTMLButtonElement>("button.siwc-manage--secondary");
  assert.ok(manageButton);
  await flush(() => manageButton.click());
  assert.deepEqual(openedUrls, [connected.usageUrl]);
  assert.ok(connection.querySelector(".siwc-connection__actions .siwc-action--secondary"));

  const fields = controls.querySelectorAll(".chatgpt-agent-fields > .chatgpt-agent-field-item");
  assert.equal(fields.length, 2);
  for (const [field, labelText] of [[fields[0], "ChatGPT 账号"], [fields[1], "GPT 推理模型"]] as const) {
    const label = field.querySelector("label.chatgpt-agent-field-label");
    const select = field.querySelector(".chatgpt-agent-select-wrap > select");
    assert.ok(select?.id);
    assert.equal(label?.getAttribute("for"), select.id);
    assert.equal(label?.textContent, labelText);
    assert.ok(label?.querySelector('svg[aria-hidden="true"]'));
    assert.ok(select.parentElement?.querySelector('.chatgpt-agent-select-chevron[aria-hidden="true"]'));
  }

  const modelSelect = fields[1].querySelector("select");
  const refreshButton = fields[1].querySelector<HTMLButtonElement>("button.chatgpt-agent-inline-btn");
  assert.ok(modelSelect);
  assert.ok(refreshButton);
  const addButton = fields[0].querySelector<HTMLButtonElement>("button.chatgpt-agent-inline-btn");
  assert.ok(addButton);
  assert.equal(addButton.textContent, "添加账号");
  await flush(() => {
    modelSelect.value = "gpt-5";
    modelSelect.dispatchEvent(new dom.Event("change", { bubbles: true }));
  });
  assert.deepEqual(changes, [{ profileId: "profile", model: "gpt-5" }]);

  refreshStarted = true;
  await flush(() => refreshButton.click());
  assert.equal(refreshButton.disabled, true);
  assert.ok(refreshButton.querySelector(".is-spinning"));
  await flush(() => refreshedState.resolve(connected));
  assert.equal(refreshButton.disabled, false);
  assert.equal(modelSelect.disabled, true);
  assert.ok(refreshButton.querySelector(".is-spinning"));
  await flush(() => refreshedModels.resolve(modelList));
  assert.equal(refreshButton.querySelector(".is-spinning"), null);
  assert.equal(modelSelect.disabled, false);

  await flush(() => addButton.click());
  assert.deepEqual(fake.calls.signIn, [{ newProfile: true }]);
  assert.equal(openedUrls.at(-1), "https://auth.openai.com/oauth/authorize?client_id=test");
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

test("AgentPetLauncher renders 3D Corgi media state machine, previews all 8 states, switches characters, and opens Agent", async () => {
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

  // Switch to Wisdom Sheep (智慧绵羊 — exclusive thinking grass pet) and verify thinking sprout clip
  const sheepBtn = [...dom.document.querySelectorAll<HTMLButtonElement>(".agent-pet-choice")].find(b => {
    const label = b.textContent ?? "";
    return label.includes("智慧绵羊") || label.includes("慢羊羊");
  });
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
  // Grass copy & video prompts are exclusive to wisdom-sheep and contain zero commercial cartoon IP names
  assert.match(getPetStateSpeech("wisdom-sheep", "thinking", "zh"), /智慧草/);
  assert.match(getPetVideoPrompt("wisdom-sheep", "deep_thinking", "zh"), /绿叶藤/);
  assert.doesNotMatch(getPetVideoPrompt("wisdom-sheep", "deep_thinking", "en"), /Pixar|Pleasant Goat|Slowy/i);
  assert.doesNotMatch(getPetVideoPrompt("pixar-corgi", "idle", "en"), /Pixar|Disney/i);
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

test("AgentPetLauncher follows the current Agent and keeps a fixed character across Agent changes", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  const render = (agentIdentity?: import("../src/lib/pet-agent-identity").PetAgentIdentity) => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", agentPetId: "wisdom-sheep" }}>
      <AgentPetLauncher followAgentAvailable agentIdentity={agentIdentity} open={false} running={0}
        hasError={agentIdentity?.phase === "running"} controlsId="sidebar-1" onOpen={() => {}} />
    </UiPreferencesProvider>,
  );
  const dock = () => host.querySelector(".agent-pet-dock");
  const portrait = () => host.querySelector(".agent-sidebar-launcher .agent-pet-character");
  const button = (name: string) => {
    const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(candidate => candidate.textContent?.trim() === name);
    assert.ok(found, `Missing button ${name}`);
    return found;
  };

  await flush(() => render());
  assert.equal(dock()?.getAttribute("data-pet-character"), "betterme");
  assert.match(portrait()?.querySelector("img")?.getAttribute("src") ?? "", /agent-characters\/bundled\/betterme-v3\.webp$/);
  await flush(() => render({ family: "claude", provider: "Claude Code", label: "Claude Code · sonnet", model: "sonnet", phase: "running" }));
  assert.equal(portrait()?.getAttribute("data-character"), "claude");
  assert.equal(portrait()?.getAttribute("data-state"), "working");
  assert.match(portrait()?.querySelector("img")?.getAttribute("src") ?? "", /claude\/focus\.webp$/);
  assert.equal(host.querySelector(".agent-pet-telemetry-model")?.getAttribute("title"), "Claude Code · sonnet");
  assert.equal(host.querySelector(".agent-pet-telemetry-status[role=status]")?.textContent, "执行中");
  assert.ok(host.querySelector(".agent-pet-speed-ring[data-flowing]"));
  await flush(() => host.querySelector<HTMLButtonElement>(".agent-pet-wardrobe-trigger")!.click());
  assert.match(host.querySelector(".agent-pet-role-copy")?.textContent ?? "", /Claude Code.*sonnet/);

  await flush(() => button("固定角色").click());
  assert.equal(portrait()?.getAttribute("data-character"), "claude");
  for (const id of ["betterme", "antigravity", "local"]) {
    const thumb = host.querySelector(`.agent-pet-role-thumb [data-character="${id}"] img`);
    assert.equal(thumb?.getAttribute("src"), `/agent-characters/bundled/${id}-v3.webp`);
  }
  await flush(() => button("智慧绵羊").click());
  assert.equal(dock()?.getAttribute("data-pet-character"), null);
  assert.equal(dock()?.getAttribute("data-pet-id"), "wisdom-sheep");
  const characterCard = host.querySelector<HTMLButtonElement>(".agent-pet-role-grid button:has([data-character=gemini])");
  assert.ok(characterCard);
  await flush(() => characterCard.click());
  assert.equal(portrait()?.getAttribute("data-character"), "gemini");
  assert.match(dom.localStorage.getItem("betterme.ui.preferences.v1") ?? "", /"agentPetDisplay":"gemini"/);

  await flush(() => render({ family: "codex", provider: "Codex CLI", label: "Codex CLI · gpt-5.4", model: "gpt-5.4", phase: "attention" }));
  assert.equal(portrait()?.getAttribute("data-character"), "gemini");
  assert.match(host.querySelector(".agent-pet-role-copy")?.textContent ?? "", /待关注.*Codex CLI.*gpt-5\.4/);
  await flush(() => button("跟随 Agent").click());
  assert.equal(portrait()?.getAttribute("data-character"), "codex");
  assert.equal(portrait()?.getAttribute("data-state"), "attention");
  assert.match(dom.localStorage.getItem("betterme.ui.preferences.v1") ?? "", /"agentPetDisplay":"follow-agent"/);
  assert.match(portrait()?.querySelector("img")?.getAttribute("src") ?? "", /gpt\/wait\.webp$/);
});

test("the detached Agent stays tracked when its panel opens and can return to the application window", async (t) => {
  type Command = import("../src/lib/agent-companion-bridge").AgentCompanionCommand;
  type Snapshot = import("../src/lib/agent-companion-bridge").AgentCompanionSnapshot;
  const snapshots: Array<Snapshot | null> = [];
  let receive: ((value: Command) => void) | undefined;
  Object.defineProperty(dom, "desktopApi", { configurable: true, value: {
    platform: "darwin",
    syncAgentCompanion: async (value: Snapshot | null) => {
      snapshots.push(value);
      return value?.surface === "desktop";
    },
    onAgentCompanionCommand: (callback: (value: Command) => void) => {
      receive = callback;
      return () => { receive = undefined; };
    },
  } });
  t.after(() => Reflect.deleteProperty(dom, "desktopApi"));
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  let opens = 0;
  const render = (open: boolean) => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}>
      <AgentPetLauncher followAgentAvailable open={open} running={0} controlsId="sidebar-1" onOpen={() => { opens += 1; }}
        agentIdentity={{ family: "antigravity", provider: "Antigravity", label: "Antigravity · gemini-4-hydrogen",
          model: "gemini-4-hydrogen", phase: "selected" }} />
    </UiPreferencesProvider>,
  );
  const dock = () => host.querySelector<HTMLElement>(".agent-pet-dock");
  await flush(() => render(false));
  assert.equal(snapshots.at(-1)?.pack, null);
  assert.equal(snapshots.at(-1)?.portrait, "antigravity");
  assert.equal(snapshots.at(-1)?.name, "Antigravity");
  assert.equal(dock()?.hidden, true);
  await flush(() => receive?.({ type: "set-role", role: "antigravity" }));
  assert.equal(snapshots.at(-1)?.pack, null);
  assert.equal(snapshots.at(-1)?.portrait, "antigravity");
  assert.equal(snapshots.at(-1)?.model, "gemini-4-hydrogen");
  await flush(() => receive?.({ type: "set-role", role: "follow-agent" }));
  assert.equal(snapshots.at(-1)?.portrait, "antigravity");
  await flush(() => receive?.({ type: "open-agent" }));
  assert.equal(opens, 1);
  await flush(() => render(true));
  assert.equal(snapshots.at(-1)?.surface, "desktop");
  await flush(() => receive?.({ type: "set-surface", surface: "window" }));
  assert.equal(snapshots.at(-1)?.surface, "window");
  // The in-window companion moves beside the sidebar while the panel stays open.
  assert.equal(dock()?.hidden, false);
  assert.equal(dock()?.dataset.petSidebarOpen, "true");
  assert.equal(dock()?.querySelector(".agent-sidebar-launcher")?.getAttribute("aria-expanded"), "true");
  await flush(() => render(false));
  assert.equal(dock()?.hidden, false);
  await flush(() => receive?.({ type: "toggle-name" }));
  assert.equal(dock()?.dataset.petNameHidden, "true");
  assert.equal(dock()?.querySelector(".agent-pet-telemetry-model")?.getAttribute("title"), "gemini-4-hydrogen");
  await flush(() => receive?.({ type: "set-surface", surface: "hidden" }));
  assert.equal(dock()?.hidden, true);
  await flush(() => receive?.({ type: "set-surface", surface: "desktop" }));
  assert.equal(snapshots.at(-1)?.surface, "desktop");
});

test("floating Agent artwork keeps the last decoded pose through an interrupted change", async (t) => {
  const { AgentPetCharacter } = await import("../src/components/AgentPetCharacter");
  const pending = new Map<string, () => void>();
  const prototype = dom.HTMLImageElement.prototype;
  const previous = Object.getOwnPropertyDescriptor(prototype, "decode");
  Object.defineProperty(prototype, "decode", {
    configurable: true,
    value(this: HTMLImageElement) {
      return new Promise<void>(resolve => pending.set(new URL(this.src).pathname.split("/").pop()!, resolve));
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(prototype, "decode", previous);
    else Reflect.deleteProperty(prototype, "decode");
  });
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  const render = (pose: "idle" | "focus" | "wait") => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", reduceMotion: true }}>
      <AgentPetCharacter character="codex" pose={pose} floating />
    </UiPreferencesProvider>,
  );
  const visible = () => host.querySelector("img[data-visible=true]")?.getAttribute("src")?.split("/").pop();
  const resolveDecode = (file: string) => {
    const resolve = pending.get(file);
    assert.ok(resolve, `missing decode for ${file}`);
    resolve();
  };
  await flush(() => render("idle"));
  await flush(() => resolveDecode("idle.webp"));
  assert.equal(visible(), "idle.webp");
  assert.equal(host.querySelector(".agent-pet-idle-layers"), null, "reduced motion skips the extra images");
  await flush(() => render("focus"));
  await flush(() => render("wait"));
  await flush(() => resolveDecode("focus.webp"));
  assert.equal(visible(), "idle.webp", "a superseded decode must not paint");
  await flush(() => resolveDecode("wait.webp"));
  assert.equal(visible(), "wait.webp");
  assert.equal(host.querySelectorAll("img").length, 1, "reduced motion swaps without an outgoing frame");
});

test("ChatGptAgentControls preserves network error details and retries the model catalog", async () => {
  const message = "无法连接 ChatGPT 服务，请检查网络或代理设置；输入已保留，未切换付费 API。";
  const fake = makeFakeClient({
    activeProfileId: "prof-notice",
    profiles: [{ id: "prof-notice", label: "Test account", state: "connected", sharing: true }],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
  });
  let catalogRequests = 0;
  const client: ChatGptClient = {
    ...fake.client,
    models: async () => {
      if (++catalogRequests === 1) throw new Error(message);
      return [];
    },
  };
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await flush(() => root!.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", workspaceThemeId: "atelier" }}>
      <ChatGptAgentControls value={{ profileId: "prof-notice", model: "old-model" }}
        onChange={() => {}} onReady={() => {}} client={client} />
    </UiPreferencesProvider>,
  ));

  const error = host.querySelector('.chatgpt-agent-notice.is-error[role="alert"]');
  assert.ok(error);
  assert.ok(error.querySelector(".lucide-wifi-off"));
  assert.equal(error.querySelector(".chatgpt-agent-notice__title")?.textContent, "暂时无法连接 ChatGPT 服务");
  assert.equal(error.querySelector(".chatgpt-agent-notice__body")?.textContent, message);
  assert.deepEqual([...error.querySelectorAll(".chatgpt-agent-notice__meta > span")].map(chip => chip.textContent),
    ["输入已保留", "未切换付费 API"]);

  assert.equal(host.querySelector(".chatgpt-agent-notice.is-warning"), null);

  const retry = error.querySelector("button");
  assert.equal(retry?.textContent, "重试");
  const stateRequests = fake.calls.state;
  await flush(() => retry!.click());
  assert.equal(fake.calls.state, stateRequests + 1);
  assert.equal(catalogRequests, 2);
  assert.equal(host.querySelector(".chatgpt-agent-notice.is-error"), null);
  assert.equal(host.querySelector('.chatgpt-agent-notice.is-info[role="status"] strong')?.textContent, "暂无可用模型");
  assert.equal(host.querySelector('.chatgpt-agent-notice.is-warning[role="alert"] strong')?.textContent, "所选模型暂不可用");
});

test("account picker waits for selection to commit and removes only the confirmed saved or pending account", async () => {
  const { ConfirmationProvider } = await import("../src/components/ConfirmationDialog");
  const state: ChatGptState = { profiles: [
    { id: "saved-a", label: "Account A", state: "connected" },
    { id: "saved-b", label: "Account B", state: "connected" },
    { id: "unfinished", label: "Pending C", state: "signed-out", pending: true },
  ], activeProfileId: "saved-a", automaticBillingFallback: false, usageUrl: "https://chatgpt.com/settings/usage" };
  const fake = makeFakeClient(state, { "saved-a": [{ slug: "a", displayName: "A model" }], "saved-b": [{ slug: "b", displayName: "B model" }] });
  const selecting = Promise.withResolvers<void>();
  const removed: string[] = [];
  const client: ChatGptClient = { ...fake.client,
    selectProfile: async id => { await selecting.promise; return fake.client.selectProfile(id); },
    removeProfile: async id => { removed.push(id); return fake.client.removeProfile(id); },
  };
  function Accounts() {
    const [value, onChange] = React.useState({ profileId: "saved-a", model: "a" });
    return <ChatGptAgentControls value={value} onChange={onChange} onReady={() => {}} client={client} />;
  }
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await flush(() => root!.render(<UiPreferencesProvider><ConfirmationProvider><Accounts /></ConfirmationProvider></UiPreferencesProvider>));
  const picker = host.querySelector("select")!;
  await flush(() => { picker.value = "saved-b"; picker.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.deepEqual(fake.calls.models, ["saved-a"]);
  await flush(() => selecting.resolve());
  assert.deepEqual(fake.calls.models, ["saved-a", "saved-b"]);
  assert.equal(host.querySelectorAll("select")[1]!.value, "");
  const click = async (selector: string) => {
    const button = host.querySelector(selector);
    assert.ok(button, selector);
    await flush(() => (button as HTMLButtonElement).click());
  };
  await click('button[title*="Pending C"]');
  await click("dialog button:first-of-type");
  assert.deepEqual(removed, []);
  await click('button[title*="Pending C"]');
  await click("dialog button:last-of-type");
  assert.deepEqual(removed, ["unfinished"]);
  assert.equal(picker.value, "saved-b");
  await click('button[title*="Account B"]');
  await click("dialog button:last-of-type");
  assert.deepEqual(removed, ["unfinished", "saved-b"]);
  assert.equal(picker.value, "");
  assert.ok(host.textContent?.includes("Account A"));
  assert.doesNotMatch(host.textContent ?? "", /Account B|Pending C/);
  assert.match(host.textContent ?? "", /本机账号记录已删除/);
  (dom as unknown as { desktopApi: { openExternal: () => Promise<void> } }).desktopApi = { openExternal: async () => {} };
  await click('button[title="添加新的 ChatGPT 账号"]');
  assert.deepEqual(fake.calls.signIn, [{ newProfile: true }]);
  assert.doesNotMatch(host.textContent ?? "", /本机账号记录已删除/);
});

test("non-Electron ChatGPT sign-in requests openInSystemBrowser without popup and Reopen in browser cancels stale attempt before restarting", async () => {
  const openCalls: unknown[][] = [];
  const originalOpen = dom.open;
  (dom as unknown as { open: (...args: unknown[]) => unknown }).open = (...args: unknown[]) => {
    openCalls.push(args);
    return null;
  };
  let attemptSeq = 0;
  const cancelled: string[] = [];
  const signInCalls: unknown[] = [];
  let currentState: ChatGptState = {
    activeProfileId: "prof-expired",
    profiles: [{
      id: "prof-expired",
      label: "测试账号 · fixture-login@example.test",
      name: "测试账号",
      email: "fixture-login@example.test",
      state: "reauth-required",
      sharing: true,
    }],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
  };
  const client: ChatGptClient = {
    state: async () => currentState,
    signIn: async (options) => {
      signInCalls.push(options ?? {});
      attemptSeq += 1;
      const attemptId = `att-${attemptSeq}`;
      currentState = {
        ...currentState,
        attempt: {
          id: attemptId,
          profileId: "prof-expired",
          phase: "waiting",
          expiresAt: "2099-01-01T00:00:00.000Z",
        },
      };
      return {
        attemptId,
        authorizationUrl: `http://127.0.0.1:43210/auth/continue/${`tok${attemptSeq}_`.padEnd(43, "a")}`,
        openedInSystemBrowser: true,
      };
    },
    cancelSignIn: async (attemptId) => {
      cancelled.push(attemptId);
      currentState = { ...currentState, attempt: undefined };
      return currentState;
    },
    selectProfile: async () => currentState,
    signOut: async () => ({ state: currentState, remoteRevoked: true }),
    removeProfile: async () => ({ state: currentState, revocation: "no-local-session" }),
    models: async () => [],
    retry: async () => currentState,
    respond: async () => { throw new Error("not used in UI test"); },
  };

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host as unknown as Element);

    await flush(() => root!.render(
      <UiPreferencesProvider>
        <BetterMeAgentProvider workspaceKey="siwc-test-system-browser">
          <ChatGptComposerMenu llmConfig={baseConfig} client={client} />
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ));

    const trigger = dom.document.querySelector(".chatgpt-composer-trigger") as HTMLButtonElement;
    await flush(() => trigger.click());

    const continueBtn = dom.document.querySelector("[data-oai-siwc-composer-button]") as HTMLButtonElement;
    assert.ok(continueBtn, "continue button must render");
    assert.equal(continueBtn.disabled, false, "continue button must remain clickable even when @siwc/react package is absent");
    await flush(() => continueBtn.click());

    assert.deepEqual(openCalls, [], "non-Electron signIn handled by host browser must not open eager popup");
    assert.deepEqual(signInCalls, [{ profileId: "prof-expired", openInSystemBrowser: true }]);
    assert.match(dom.document.body.textContent ?? "", /已改由本机默认浏览器完成授权/);

    const reopenBtn = [...dom.document.querySelectorAll<HTMLButtonElement>(".chatgpt-composer-waiting-actions button")]
      .find(b => /重新在浏览器打开授权页|Reopen in browser/.test(b.textContent ?? ""));
    assert.ok(reopenBtn, "Reopen in browser button must render when waiting");
    await flush(() => reopenBtn.click());

    assert.deepEqual(cancelled, ["att-1"]);
    assert.deepEqual(signInCalls, [
      { profileId: "prof-expired", openInSystemBrowser: true },
      { profileId: "prof-expired", openInSystemBrowser: true },
    ]);
    assert.deepEqual(openCalls, []);
  } finally {
    (dom as unknown as { open: typeof dom.open }).open = originalOpen;
  }
});

test("an older runtime scan cannot clear a newer refresh or report its failure", async t => {
  const { SWRConfig } = await import("swr");
  const { useLocalAgentRuntime } = await import("../src/lib/local-agent-runtime");
  const older = Promise.withResolvers<Response>(), newer = Promise.withResolvers<Response>();
  const requests = [older, newer];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.ok(url.endsWith("/api/v1/agent/runtimes/scan"));
    return requests.shift()!.promise;
  });
  let state!: ReturnType<typeof useLocalAgentRuntime>;
  function Probe() {
    state = useLocalAgentRuntime();
    return null;
  }
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await flush(() => root!.render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnMount: false }}>
      <Probe />
    </SWRConfig>,
  ));
  let first!: Promise<void>, second!: Promise<void>;
  await flush(() => { first = state.refresh(true); second = state.refresh(true); });
  assert.equal(requests.length, 0);
  await React.act(async () => { older.resolve(new Response("", { status: 503 })); await first; });
  assert.equal(state.refreshing, true);
  assert.notEqual(state.online, false);
  await React.act(async () => { newer.resolve(Response.json({ runtimes: [] })); await second; });
  assert.equal(state.refreshing, false);
  assert.equal(state.online, true);
});

test("settings lets the user stop a pending catalog lookup and explicitly retry", async () => {
  const fake = makeFakeClient({
    activeProfileId: "profile",
    profiles: [{ id: "profile", label: "Fixture", state: "connected", sharing: true }],
    usageUrl: "https://chatgpt.com/settings/usage",
    automaticBillingFallback: false,
  });
  let requests = 0;
  let pending: AbortSignal | undefined;
  const client: ChatGptClient = { ...fake.client, models: (_id, signal) => {
    requests++;
    pending = signal;
    return requests === 1 ? new Promise(() => {}) : Promise.resolve([{ slug: "fixture", displayName: "Fixture model" }]);
  } };
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await flush(() => root!.render(<UiPreferencesProvider><ChatGptAgentControls context="settings"
    value={{ profileId: "profile", model: "" }} client={client} onChange={() => {}} onReady={() => {}} /></UiPreferencesProvider>));
  const stop = [...host.querySelectorAll("button")].find(item => item.textContent?.includes("停止等待"));
  assert.ok(stop, "the pending model catalog has a visible stop action");
  await flush(() => stop.click());
  assert.equal(pending?.aborted, true);
  assert.equal(requests, 1, "stopping does not silently retry");
  const refresh = host.querySelector<HTMLButtonElement>('button[title="刷新账号状态与模型目录"]')!;
  await flush(() => refresh.click());
  assert.equal(requests, 2);
  assert.ok([...host.querySelectorAll("option")].some(option => option.value === "fixture"));
});
