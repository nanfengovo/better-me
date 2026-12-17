import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import type { CuaClient, CuaInvokeInput, CuaRunInput, CuaStatusResponse } from "../src/services/cua-client";

const hooks = registerHooks({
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
    binaryPath: "/usr/local/bin/cua-driver",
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

function showSettings(client: CuaClient, active = true) {
  return flush(() => {
    root!.render(React.createElement(UiPreferencesProvider, null,
      React.createElement(DesktopMcpSettings, { client, active }),
    ));
  });
}

function renderSettings(client: CuaClient, active = true) {
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container);
  return showSettings(client, active).then(() => container);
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

after(async () => {
  hooks.deregister();
  await dom.happyDOM.close();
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
  assert.ok(pre?.textContent?.includes('"/usr/local/bin/cua-driver"'));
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
  assert.equal(consentCheckbox.checked, false, "Consent applies to a single run");
  await flush(() => consentCheckbox.click());
  await flush(() => setInputValue(targetAppInput!, "Finder"));
  assert.equal(consentCheckbox.checked, false);
  assert.equal(runBtn.disabled, true);
  assert.ok(!container.textContent?.includes("Safari is open on BetterMe."));
});

const localClient: CuaClient = {
  async getStatus() { return makeStatus(); },
  async invokeTool() { throw Error("unexpected probe"); },
  async runTask() { throw Error("unexpected task"); },
};

function button(name: string) {
  const result = [...dom.document.querySelectorAll("button")].find(el => el.textContent.includes(name));
  assert.ok(result, `Missing button ${name}`);
  return result;
}

function field(name: string) {
  const input = dom.document.querySelector<HTMLInputElement>(`input[name="betterme-mcp-path-${name}"]`);
  assert.ok(input, `Missing field ${name}`);
  return input;
}

function config() {
  return JSON.parse(dom.document.querySelector("pre")!.textContent).mcpServers.betterme;
}

test("keeps examples separate from supplied paths, omits optional arguments and preserves edits across clients", async () => {
  const container = await renderSettings(localClient);
  assert.ok(container.textContent.includes("search_available_tools"));
  assert.equal(field("repo").value, "");
  assert.equal(field("resume").value, "");
  assert.ok(button("复制模板"));
  assert.ok(!config().args.includes("--opportunities"));
  assert.ok(!config().args.includes("--drafts-dir"));
  const repo = "/tmp/示例 工作区";
  const resume = '/tmp/备份 "v2".json';
  await flush(() => setInputValue(field("repo"), `  ${repo}/  `));
  await flush(() => setInputValue(field("resume"), resume));
  assert.deepEqual(config(), {
    command: "node", args: [repo + "/apps/agent-host/scripts/local-mcp.mjs", "--resume", resume],
  });
  assert.ok(button("复制 JSON"));
  await flush(() => setInputValue(field("opportunities"), " /tmp/jobs.json "));
  await flush(() => setInputValue(field("drafts"), "/tmp/drafts"));
  assert.deepEqual(config().args.slice(-4), ["--opportunities", "/tmp/jobs.json", "--drafts-dir", "/tmp/drafts"]);
  await flush(() => button("Cursor").click());
  assert.deepEqual(config().args.slice(1), ["--resume", resume, "--opportunities", "/tmp/jobs.json", "--drafts-dir", "/tmp/drafts"]);
  await flush(() => setInputValue(field("opportunities"), " "));
  await flush(() => setInputValue(field("drafts"), ""));
  await flush(() => button("Antigravity").click());
  assert.deepEqual(config().args.slice(1), ["--resume", resume]);
  assert.equal(field("resume").value, resume);
  await flush(() => setInputValue(field("resume"), "backup.json"));
  assert.equal(field("resume").getAttribute("aria-invalid"), "true");
  assert.equal(config().args.includes("backup.json"), false);
  assert.ok(button("复制 JSON").disabled);
  await flush(() => setInputValue(field("resume"), " "));
  assert.ok(button("复制模板"));
});

test("the copy action tracks only the current preview and leaves a manual fallback if permission is denied", async t => {
  let copied = "";
  const write = t.mock.method(dom.navigator.clipboard, "writeText", async (text: string) => { copied = text; });
  const panel = await renderSettings(localClient);
  await flush(() => button("复制模板").click());
  assert.equal(copied, panel.querySelector("pre")!.textContent);
  assert.ok(panel.textContent.includes("已复制"));
  await flush(() => setInputValue(field("repo"), "/tmp/repo"));
  assert.ok(!panel.textContent.includes("已复制"));
  let done!: () => void;
  write.mock.mockImplementationOnce(() => new Promise<void>(r => { done = r; }));
  await flush(() => button("复制模板").click());
  await flush(() => button("Cursor").click());
  await flush(done);
  assert.ok(!panel.textContent.includes("已复制"));
  write.mock.mockImplementationOnce(async () => { throw Error("blocked"); });
  await flush(() => button("复制模板").click());
  assert.match(panel.querySelector('[role="alert"]')!.textContent, /手动复制/);
  await flush(() => setInputValue(field("resume"), "/tmp/local.json"));
  assert.ok(!panel.textContent.includes("手动复制"));
  await flush(() => button("复制 JSON").click());
  assert.equal(copied, panel.querySelector("pre")!.textContent);
});

test("refresh errors never retain a ready status, a previous result or a usable probe", async () => {
  let calls = 0;
  const panel = await renderSettings({
    ...localClient,
    async getStatus() {
      if (++calls === 2) throw new Error("offline");
      return makeStatus({ tools: calls > 2 ? [] : [{ name: "list_apps" }] });
    },
    async invokeTool(input) {
      assert.equal(input.tool, "list_apps");
      return { ok: false, tool: input.tool, result: "access denied", durationMs: 5 };
    },
  });
  await flush(() => button("列出应用").click());
  assert.ok(panel.textContent.includes("读取失败"));
  assert.ok(panel.textContent.includes("access denied"));
  await flush(() => button("刷新状态").click());
  assert.ok(panel.textContent.includes("offline"));
  assert.ok(!panel.textContent.includes("已安装 · MCP 就绪"));
  assert.ok(!panel.textContent.includes("未安装"));
  assert.ok(!panel.textContent.includes("access denied"));
  await flush(() => button("刷新状态").click());
  assert.ok(panel.textContent.includes("已安装 · MCP 就绪"));
  assert.ok(!panel.textContent.includes("列出当前桌面窗口"));
  assert.ok(!panel.textContent.includes("列出应用"));
  assert.ok(panel.textContent.includes("没有可用的桌面工具"));
  assert.equal(panel.querySelector<HTMLInputElement>('.mcp-task input[type="checkbox"]')!.disabled, true);
  assert.equal(button("执行后台任务").disabled, true);
});

test("unconfirmed Cua Driver is a template, not a usable Antigravity connection", async () => {
  const panel = await renderSettings({
    ...localClient,
    async getStatus() {
      return makeStatus({ installed: false, binaryPath: null, mcpReady: false, error: "cua_driver_not_installed" });
    },
  });
  await flush(() => setInputValue(field("repo"), "/tmp/better-me"));
  await flush(() => setInputValue(field("resume"), "/tmp/backup.json"));
  await flush(() => button("Antigravity").click());
  assert.ok(button("复制模板"));
  assert.ok(panel.textContent.includes("取消勾选"));
  assert.ok(!panel.textContent.includes("cua_driver_not_installed"));
  await flush(() => panel.querySelector<HTMLInputElement>('.mcp-form input[type="checkbox"]')!.click());
  assert.ok(button("复制 JSON"));
  assert.ok(!panel.querySelector("pre")!.textContent.includes("cua-driver"));
});

test("hidden settings never poll Cua and ignore late status while preserving path edits", async () => {
  const resolvers: ((value: CuaStatusResponse) => void)[] = [];
  const client: CuaClient = { ...localClient, getStatus: () => new Promise(r => resolvers.push(r)) };
  const panel = await renderSettings(client, false);
  assert.equal(resolvers.length, 0);
  await showSettings(client, true);
  await flush(() => setInputValue(field("repo"), "/local/example"));
  await showSettings(client, false);
  await showSettings(client, true);
  assert.equal(resolvers.length, 2);
  await flush(() => resolvers[1]!(makeStatus({ version: "current" })));
  await flush(() => resolvers[0]!(makeStatus({ version: "stale" })));
  assert.ok(panel.textContent.includes("current"));
  assert.ok(!panel.textContent.includes("stale"));
  assert.equal(field("repo").value, "/local/example");
});

test("a stalled driver check can be retried and a malformed reply does not block the JSON generator", async () => {
  let calls = 0;
  let first: AbortSignal | undefined;
  const panel = await renderSettings({
    ...localClient,
    async getStatus(signal) {
      calls++;
      if (calls === 1) {
        first = signal;
        return new Promise<CuaStatusResponse>(() => {});
      }
      if (calls === 2) return { installed: true, mcpReady: true } as CuaStatusResponse;
      return makeStatus();
    },
  });
  await flush(() => button("重新检测").click());
  assert.ok(first?.aborted);
  assert.ok(panel.textContent.includes("检测失败"));
  assert.ok(button("复制模板"));
  await flush(() => button("刷新状态").click());
  assert.ok(panel.textContent.includes("已安装 · MCP 就绪"));
});
