import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import type { CuaClient, CuaInvokeInput, CuaRunInput, CuaStatusResponse } from "../src/services/cua-client";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const dom = new Window({ url: "http://cua-mcp-settings-fixture.invalid" });
const React = await import("react");
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { activatePrincipal, privateStorage } = await import("../src/lib/identity");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { DesktopMcpSettings } = await import("../src/components/desktop/DesktopMcpSettings");

let root: ReturnType<typeof createRoot> | undefined;

async function flush(action: () => void = () => {}) {
  await React.act(async () => {
    action();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function makeStatus(overrides: Partial<CuaStatusResponse> = {}): CuaStatusResponse {
  return {
    installed: true,
    binaryPath: "/Users/feng/.local/bin/cua-driver",
    version: "cua-driver 0.73.0",
    mcpReady: true,
    tools: [
      { name: "list_windows", description: "List desktop windows" },
      { name: "get_accessibility_tree", description: "Read accessibility tree" },
      { name: "click", description: "Click element" },
    ],
    permissionsHint: "Accessibility permission pending",
    ...overrides,
  };
}

function renderSettings(client: CuaClient) {
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container);
  return flush(() => {
    root!.render(
      React.createElement(
        UiPreferencesProvider,
        null,
        React.createElement(DesktopMcpSettings, { client }),
      ),
    );
  }).then(() => container);
}

function setInputValue(input: HTMLInputElement, value: string) {
  const nativeSetter = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")?.set;
  nativeSetter?.call(input, value);
  input.dispatchEvent(new dom.Event("input", { bubbles: true }));
  input.dispatchEvent(new dom.Event("change", { bubbles: true }));
}

afterEach(async () => {
  if (root) {
    await flush(() => root!.unmount());
    root = undefined;
  }
  dom.document.body.innerHTML = "";
  dom.localStorage.clear();
  activatePrincipal(undefined);
});

after(() => {
  for (const [key, desc] of originals.entries()) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test("renders Cua Driver status, tools, permissions hint, and Antigravity cua-driver config toggle", async () => {
  const client: CuaClient = {
    async getStatus() {
      return makeStatus();
    },
    async invokeTool() {
      throw new Error("unexpected invoke");
    },
    async runTask() {
      throw new Error("unexpected run");
    },
  };

  const container = await renderSettings(client);
  assert.ok(container.textContent?.includes("已安装 · MCP 就绪"));
  assert.ok(container.textContent?.includes("cua-driver 0.73.0"));
  assert.ok(container.textContent?.includes("Accessibility permission pending"));
  assert.ok(container.textContent?.includes("list_windows"));

  const antigravityBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("Antigravity"),
  );
  assert.ok(antigravityBtn, "Antigravity button should exist");
  await flush(() => antigravityBtn!.click());

  const pre = container.querySelector("pre");
  assert.ok(pre?.textContent?.includes('"cua-driver"'));
  assert.ok(pre?.textContent?.includes('"/Users/feng/.local/bin/cua-driver"'));
  assert.ok(pre?.textContent?.includes('"betterme"'));

  const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
  const includeCuaCheckbox = checkboxes[0];
  assert.ok(includeCuaCheckbox?.checked, "Cua Driver Antigravity toggle should default to checked");
  await flush(() => includeCuaCheckbox.click());

  assert.equal(pre?.textContent?.includes('"cua-driver"'), false);
  assert.ok(pre?.textContent?.includes('"betterme"'));
});

test("window probe calls list_windows with consent and Gemini task runner enforces consent and pre-fills Gemini key", async () => {
  activatePrincipal({
    id: "11111111-1111-4111-8111-111111111111",
    username: "tester",
    displayName: "Tester",
  });
  privateStorage.setItem(
    "better-me:llm-config",
    JSON.stringify({
      provider: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
      apiKey: "gemini-saved-key-123",
      model: "gemini-3.1-flash-lite",
      temperature: 0.3,
    }),
  );

  const invoked: CuaInvokeInput[] = [];
  const runs: CuaRunInput[] = [];
  const client: CuaClient = {
    async getStatus() {
      return makeStatus({ permissionsHint: undefined });
    },
    async invokeTool(input) {
      invoked.push(input);
      return {
        ok: true,
        tool: input.tool,
        result: [{ app: "Safari", title: "BetterMe" }],
        durationMs: 42,
      };
    },
    async runTask(input) {
      runs.push(input);
      return {
        ok: true,
        model: input.model ?? "gemini-2.5-pro",
        steps: [
          {
            step: 1,
            tool: "list_windows",
            args: {},
            ok: true,
            summary: "Found Safari window",
            durationMs: 35,
          },
        ],
        finalAnswer: "Safari is open on BetterMe.",
      };
    },
  };

  const container = await renderSettings(client);

  const probeBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("列出当前桌面窗口"),
  );
  assert.ok(probeBtn, "Probe button should exist");
  await flush(() => probeBtn!.click());

  assert.equal(invoked.length, 1);
  assert.deepEqual(invoked[0], { tool: "list_windows", args: {}, consent: true });
  assert.ok(container.textContent?.includes("Safari"));

  const inputs = Array.from(container.querySelectorAll("input")) as HTMLInputElement[];
  const goalInput = inputs.find((el) => el.placeholder.includes("Safari"));
  const targetAppInput = inputs.find((el) => el.placeholder === "Safari / Chrome / Finder");
  const apiKeyInput = inputs.find((el) => el.type === "password");
  assert.ok(goalInput && targetAppInput && apiKeyInput);
  assert.equal(apiKeyInput!.value, "gemini-saved-key-123");

  await flush(() => {
    setInputValue(goalInput!, "Read active Safari title");
    setInputValue(targetAppInput!, "Safari");
  });

  const runBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("执行后台任务"),
  ) as HTMLButtonElement | undefined;
  assert.ok(runBtn);
  assert.equal(runBtn!.disabled, true, "Run button must be disabled without consent");

  const consentCheckbox = Array.from(container.querySelectorAll('input[type="checkbox"]')).at(-1) as HTMLInputElement;
  await flush(() => consentCheckbox.click());
  assert.equal(runBtn!.disabled, false, "Run button should enable once consent is checked");

  await flush(() => runBtn!.click());

  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0], {
    goal: "Read active Safari title",
    targetApp: "Safari",
    model: "gemini-2.5-pro",
    apiKey: "gemini-saved-key-123",
    consent: true,
  });
  assert.ok(container.textContent?.includes("#1 list_windows"));
  assert.ok(container.textContent?.includes("Found Safari window"));
  assert.ok(container.textContent?.includes("Safari is open on BetterMe."));
});
