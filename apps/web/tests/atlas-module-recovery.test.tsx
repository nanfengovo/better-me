import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import ts from "typescript";
const dom = new Window();
const globals = { window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const hooks = registerHooks({ load(url, context, next) { return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : next(url, context); } });
const React = await import("react");
Object.defineProperty(globalThis, "React", { configurable: true, value: React });
const { createRoot } = await import("react-dom/client");
const { RecoverableModule } = await import("../src/components/atlas/RecoverableModule");
after(() => { hooks.deregister(); void dom.happyDOM.abort(); Reflect.deleteProperty(globalThis, "React"); for (const [key, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } });

test("rejected map module stays isolated; explicit retry creates a fresh lazy loader and preserves other UI", async () => {
  const host = dom.document.createElement("div"); dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement, { onCaughtError() {} });
  let calls = 0, exits = 0;
  const load = async () => { if (++calls === 1) throw new Error("synthetic unavailable chunk"); return { default: (({ title }: { title: string }) => React.createElement("p", null, title)) as React.ComponentType<object> }; };
  const flush = async (action: () => void) => { await React.act(async () => { action(); for (let i = 0; i < 6; i++) await nextTurn(); }); };
  try {
    await flush(() => root.render(React.createElement("main", null, React.createElement("input", { defaultValue: "保留草稿" }), React.createElement(RecoverableModule, { load, componentProps: { title: "地图加载成功" }, label: "岗位地图", onExit: () => exits++ }))));
    assert.match(host.textContent!, /暂时无法打开/);
    await flush(() => [...host.querySelectorAll("button")].find(button => button.textContent === "返回机会列表")!.click());
    assert.equal(exits, 1);
    await flush(() => [...host.querySelectorAll("button")].find(button => button.textContent === "重新加载")!.click());
    assert.equal(calls, 2); assert.match(host.textContent!, /地图加载成功/);
    assert.equal(host.querySelector("input")!.value, "保留草稿");
    assert.equal(host.querySelector('[role="alert"]'), null);
  } finally { await flush(() => root.unmount()); host.remove(); }
});

function hasAtlasNavigationEffect(text: string) {
  const source = ts.createSourceFile("App.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found = false;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useEffect") {
      const [callback, dependencies] = node.arguments;
      if (callback && ts.isArrowFunction(callback) && dependencies && ts.isArrayLiteralExpression(dependencies)
        && dependencies.elements.some(item => ts.isIdentifier(item) && item.text === "page")) {
        function inspect(child: ts.Node) {
          if (ts.isIfStatement(child) && ts.isBinaryExpression(child.expression)) {
            const condition = child.expression;
            const statement = child.thenStatement;
            if (ts.isIdentifier(condition.left) && condition.left.text === "page"
              && condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
              && ts.isStringLiteral(condition.right) && condition.right.text === "atlas"
              && ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)
              && ts.isIdentifier(statement.expression.expression) && statement.expression.expression.text === "setAtlasInitialized"
              && statement.expression.arguments.length === 1 && statement.expression.arguments[0].kind === ts.SyntaxKind.TrueKeyword) found = true;
          }
          ts.forEachChild(child, inspect);
        }
        inspect(callback.body);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

test("every page navigation initializes atlas and passes camera reset through to module recovery", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /const \{ page, setPage,[^\n]*\} = useWorkspaceNavigation\(\)/);
  // Inspect the wiring, not one-line formatting or an effect dedicated only to Atlas.
  assert.equal(hasAtlasNavigationEffect(app), true);
  assert.equal(hasAtlasNavigationEffect('useEffect(() => { if (page === "atlas") setAtlasInitialized(true); }, [page, agentMode]);'), true);
  assert.equal(hasAtlasNavigationEffect('useEffect(() => { if (page === "atlas") setAtlasInitialized(true); }, []);'), false);
  assert.equal(hasAtlasNavigationEffect('useEffect(() => { if (page === "atlas") setOtherInitialized(true); }, [page]);'), false);
  assert.match(app, /onOpenAtlas=\{\(\) => setPage\("atlas"\)\}/);
  const workspace = readFileSync(new URL("../src/components/AtlasWorkspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /<AtlasMap resetRevision=\{mapKey\}/);
  assert.match(workspace, /<RecoverableModule [^>]*resetRevision=\{props.resetRevision\}/);
});


test("camera reset retries a failed lazy module and preserves a healthy module", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement, { onCaughtError() {} });
  let calls = 0;
  const load = async () => {
    if (++calls === 1) throw new Error("synthetic unavailable chunk");
    return { default: () => React.createElement("input", { defaultValue: "当前地图配置" }) };
  };
  const render = async (resetRevision: number) => {
    await React.act(async () => {
      root.render(React.createElement(RecoverableModule, { load, componentProps: {}, label: "岗位地图", resetRevision }));
      for (let i = 0; i < 8; i++) await nextTurn();
    });
  };
  try {
    await render(0);
    assert.match(host.textContent!, /暂时无法打开/);
    await render(1);
    assert.equal(calls, 2);
    const input = host.querySelector("input")!;
    assert.ok(input);
    input.value = "用户当前输入";
    await render(2);
    assert.equal(calls, 2);
    assert.equal(host.querySelector("input"), input);
    assert.equal(input.value, "用户当前输入");
  } finally { await React.act(async () => root.unmount()); host.remove(); }
});

test("module-recovery classifies errors, builds cache-busted URLs, filters sensitive backup keys, and runs 3-step repair", async () => {
  const {
    classifyModuleError,
    sanitizeErrorMessage,
    formatModuleRecoveryReport,
    buildCacheBustedUrl,
    collectSafeLocalBackupPayload,
    tryAutoRecoverStaleChunk,
    runOneClickWorkspaceRecovery,
  } = await import("../src/components/atlas/module-recovery");

  assert.equal(
    classifyModuleError(new SyntaxError("The requested module '/node_modules/.vite/deps/@better-me_core.js?v=123' does not provide an export named 'hasTerminalPunctuation'")),
    "stale_chunk",
  );
  assert.equal(classifyModuleError(new TypeError("Failed to fetch dynamically imported module: https://app.invalid/assets/App-abc.js")), "stale_chunk");
  assert.equal(classifyModuleError(new TypeError("Failed to fetch")), "network");
  assert.equal(classifyModuleError(new TypeError("Cannot read properties of undefined (reading 'id')")), "runtime");

  const sanitized = sanitizeErrorMessage("Error at /Users/alice/private/resume/App.tsx:42");
  assert.equal(sanitized.includes("/Users/alice"), false);
  assert.match(sanitized, /<local-path>/);

  const report = formatModuleRecoveryReport({
    label: "工作区",
    kind: "stale_chunk",
    error: new Error("Failed to fetch dynamically imported module"),
    attempt: 1,
    occurredAt: "2026-12-06T07:30:00.000Z",
  });
  assert.match(report, /Code: BM-CACHE-02/);
  assert.match(report, /Module: 工作区/);

  const busted = buildCacheBustedUrl("http://localhost:5173/?workspace=resume", 1700000000000);
  assert.equal(busted, "http://localhost:5173/?workspace=resume&_bm_recover=1700000000000");

  // Backup collector includes BetterMe drafts but strictly excludes auth tokens / API keys
  const kv: Array<[string, string]> = [
    ["betterme.recovery.v1:resume", '{"draft":"ok"}'],
    ["better-me:auto-save:v1", "true"],
    ["betterme.llm-config.v1", '{"apiKey":"sk-secret"}'],
    ["betterme.session_token", "secret-token"],
    ["unrelated-key", "ignore"],
  ];
  const mockLocalStorage = {
    length: kv.length,
    key: (idx: number) => kv[idx]?.[0] ?? null,
    getItem: (key: string) => kv.find(([k]) => k === key)?.[1] ?? null,
  };
  const backup = collectSafeLocalBackupPayload(mockLocalStorage);
  assert.equal(backup.entryCount, 2);
  assert.equal("betterme.llm-config.v1" in backup.records, false);
  assert.equal("betterme.session_token" in backup.records, false);

  const store = new Map<string, string>();
  const mockSessionStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
  let reloads = 0;
  let cacheClears = 0;
  assert.equal(
    tryAutoRecoverStaleChunk({
      storage: mockSessionStorage,
      now: 1000,
      scopeKey: "/?workspace=resume",
      clearCaches: async () => { cacheClears += 1; },
      reload: () => { reloads += 1; },
    }),
    true,
  );
  await nextTurn();
  assert.equal(cacheClears, 1);
  assert.equal(reloads, 1);
  // Second attempt within 15s cooldown must NOT trigger an infinite reload loop
  assert.equal(
    tryAutoRecoverStaleChunk({
      storage: mockSessionStorage,
      now: 5000,
      scopeKey: "/?workspace=resume",
      clearCaches: async () => { cacheClears += 1; },
      reload: () => { reloads += 1; },
    }),
    false,
  );
  assert.equal(reloads, 1);

  const updates: string[] = [];
  let navigated = 0;
  await runOneClickWorkspaceRecovery({
    settleMs: 0,
    clearCaches: async () => ({ clearedCaches: 1, unregisteredWorkers: 0 }),
    inspectData: async () => ({ storageEntries: 2, databaseCount: 1 }),
    onStep: (u) => updates.push(`${u.index}:${u.status}:${u.detail}`),
    onNavigate: () => { navigated += 1; },
    labels: {
      cleaning: "清理中",
      cleaned: "已清理",
      verifying: "核验中",
      verified: (s) => `${s.storageEntries + s.databaseCount}项完好`,
      reloading: "同步中",
      ready: "已就绪",
    },
  });
  assert.deepEqual(updates, [
    "0:running:清理中",
    "0:done:已清理",
    "1:running:核验中",
    "1:done:3项完好",
    "2:running:同步中",
    "2:done:已就绪",
  ]);
  assert.equal(navigated, 1);
});

test("RecoverableModule hides raw exceptions by default, runs 3-step one-click repair, and keeps diagnostics in an optional sheet", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement, { onCaughtError() {} });
  let fullReloads = 0;
  const load = async () => {
    throw new SyntaxError("The requested module '/node_modules/.vite/deps/@better-me_core.js?v=33bfff12' does not provide an export named 'hasTerminalPunctuation'");
  };
  try {
    await React.act(async () => {
      root.render(
        React.createElement(RecoverableModule, {
          load,
          componentProps: {},
          label: "工作区",
          fullViewport: true,
          repairSettleMs: 0,
          onReloadPage: () => { fullReloads += 1; },
        }),
      );
      for (let i = 0; i < 6; i++) await nextTurn();
    });

    const alert = host.querySelector<HTMLElement>('[role="alert"]');
    assert.ok(alert);
    assert.equal(alert.getAttribute("data-error-kind"), "stale_chunk");
    assert.match(alert.textContent ?? "", /工作区需要同步更新/);
    assert.match(alert.textContent ?? "", /不会丢失/);

    // Raw JS exception must NEVER be exposed on the default screen
    assert.doesNotMatch(alert.textContent ?? "", /SyntaxError/);
    assert.doesNotMatch(alert.textContent ?? "", /hasTerminalPunctuation/);
    assert.equal(host.querySelector('[role="dialog"]'), null);

    // Optional diagnostics sheet opens only on explicit user click
    const diagBtn = [...alert.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === "排查信息");
    assert.ok(diagBtn);
    await React.act(async () => { diagBtn.click(); });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent ?? "", /BM-CACHE-02/);
    assert.match(dialog.textContent ?? "", /hasTerminalPunctuation/);

    const closeBtn = [...dialog.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === "关闭");
    assert.ok(closeBtn);
    await React.act(async () => { closeBtn.click(); });
    assert.equal(host.querySelector('[role="dialog"]'), null);

    // Clicking One-Click Repair runs all 3 steps and triggers cache-busted recovery
    const primaryBtn = alert.querySelector<HTMLButtonElement>(".atlas-module-primary-btn");
    assert.ok(primaryBtn);
    assert.match(primaryBtn.textContent ?? "", /一键修复并恢复/);
    await React.act(async () => {
      primaryBtn.click();
      for (let i = 0; i < 10; i++) await nextTurn();
    });
    assert.equal(fullReloads, 1);
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
  }
});

test("vite.config.ts excludes workspace ESM packages from optimizeDeps pre-bundling", () => {
  const configSource = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  const excludeBlock = configSource.match(/exclude:\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  const includeBlock = configSource.match(/include:\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  for (const pkg of ["@better-me/core", "@better-me/agent-contracts", "@better-me/opportunities", "@better-me/storage"]) {
    assert.ok(excludeBlock.includes(`"${pkg}"`), `${pkg} must be excluded from Vite optimizeDeps`);
    assert.ok(!includeBlock.includes(`"${pkg}"`), `${pkg} must not be pre-bundled in optimizeDeps.include`);
  }
});
