/* eslint-disable @typescript-eslint/no-require-imports -- The main-process fixture mirrors the compiled Electron entry. */
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { buildSync } = require("esbuild");

const { text: source } = buildSync({
  entryPoints: [path.resolve(__dirname, "../src/main/agent-companion-window.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  write: false,
}).outputFiles[0];
const fixture = { exports: {} };
vm.runInNewContext(source, {
  module: fixture,
  require: (id) => id === "electron" ? {} : require(id),
  process,
});
const { sanitizeAgentCompanion, sceneOf } = fixture.exports;
const origin = "http://127.0.0.1:5173";
const snapshot = { surface: "desktop", pack: null, pose: "idle", motion: true, name: "Agent" };

test("native companion serves bundled portraits without pose layers", () => {
  for (const portrait of ["betterme", "antigravity", "local"]) {
    const scene = sceneOf(sanitizeAgentCompanion({ ...snapshot, portrait }), origin);
    assert.equal(scene.artwork, `${origin}/agent-characters/bundled/${portrait}-v3.webp`);
    assert.equal(scene.layers, undefined);
  }
});

test("native companion retains published pose layers and rejects arbitrary portrait paths", () => {
  const scene = sceneOf(sanitizeAgentCompanion({ ...snapshot, pack: "gemini" }), origin);
  assert.equal(scene.artwork, `${origin}/agent-characters/local/agent-speed/gemini/idle.webp`);
  assert.equal(scene.layers.length, 2);
  assert.equal(sanitizeAgentCompanion({ ...snapshot, portrait: "../local/codex.glb" }), null);
  assert.equal(sanitizeAgentCompanion({ ...snapshot, portrait: "https://example.invalid/image" }), null);
  assert.equal(sanitizeAgentCompanion({ ...snapshot, portrait: "local", pack: "gemini" }), null);
});

test("native companion resolves four forms independently of task phase and retains a base fallback", () => {
  const roles = [
    ...["betterme", "antigravity", "local"].map(portrait => [`bundled/effort/${portrait}`, { portrait }]),
    ...["gpt", "claude", "gemini", "deepseek", "qwen", "glm", "kimi", "grok", "minimax",
      "llama", "mistral", "hunyuan", "seed", "perplexity", "wenxin", "jev", "rwkv"].map(pack =>
      [`local/agent-speed/${pack}/effort`, { pack }]),
  ];
  for (const [folder, role] of roles) {
    const identity = { ...snapshot, ...role };
    const baseline = sceneOf(sanitizeAgentCompanion(identity), origin).artwork;
    assert.ok(baseline);
    for (const phase of ["idle", "attention", "running"]) {
      for (const effort of ["low", "medium", "high", "xhigh"]) {
        const scene = sceneOf(sanitizeAgentCompanion({ ...identity, phase, effort }), origin);
        assert.equal(scene.phase, phase);
        assert.equal(scene.effort, effort);
        assert.equal(scene.effortArtwork, `${origin}/agent-characters/${folder}/${effort}.webp`);
        assert.equal(scene.artwork, baseline);
      }
    }
  }
});

test("native companion keeps base artwork for default and invalid effort input", () => {
  const identity = { ...snapshot, portrait: "local" };
  for (const phase of ["idle", "attention", "running"]) {
    for (const effort of ["default", "../low", "https://example.invalid/img"]) {
      const scene = sceneOf(sanitizeAgentCompanion({ ...identity, phase, effort }), origin);
      assert.equal(scene.effort, undefined);
      assert.equal(scene.effortArtwork, undefined);
      assert.equal(scene.artwork, `${origin}/agent-characters/bundled/local-v3.webp`);
    }
  }
});

test("native companion adds matching detail images only above the shared zoom threshold", () => {
  const selected = sanitizeAgentCompanion({ ...snapshot, pack: "gpt", effort: "medium" });
  const compact = sceneOf(selected, origin, 1.35);
  assert.equal(compact.detailEffortArtwork, undefined);
  const enlarged = sceneOf(selected, origin, 1.36);
  assert.equal(enlarged.effortArtwork, compact.effortArtwork);
  assert.equal(enlarged.detailEffortArtwork, `${origin}/agent-characters/local/agent-speed/gpt/effort/medium-detail.webp`);
  assert.equal(enlarged.artwork, compact.artwork);
  const portrait = sanitizeAgentCompanion({ ...snapshot, portrait: "antigravity", effort: "xhigh" });
  const enlargedPortrait = sceneOf(portrait, origin, 1.5);
  assert.equal(enlargedPortrait.detailEffortArtwork, `${origin}/agent-characters/bundled/effort/antigravity/xhigh-detail.webp`);
  assert.equal(enlargedPortrait.detailArtwork, `${origin}/agent-characters/bundled/antigravity-v3-detail.webp`);
  assert.equal(enlargedPortrait.artwork, `${origin}/agent-characters/bundled/antigravity-v3.webp`);
});

test("native companion matches the browser idle artwork for the default effort", () => {
  const original = sceneOf(sanitizeAgentCompanion({
    ...snapshot, pack: "gpt", phase: "running", pose: "focus", effort: "default",
  }), origin);
  assert.equal(original.effort, undefined);
  assert.equal(original.effortArtwork, undefined);
  assert.equal(original.artwork, `${origin}/agent-characters/local/agent-speed/gpt/idle.webp`);
});

test("native HUD forwards measured values and uses the actual running pose", () => {
  const frame = { ...snapshot, pack: "gpt", phase: "running", pose: "think", effort: "default" };
  const value = { stage: "thinking", tokenRate: 38, rateKind: "live", download: 100, upload: 50 };
  const scene = sceneOf(sanitizeAgentCompanion({ ...frame, telemetry: value }), origin);
  assert.deepEqual(structuredClone(scene.telemetry), value);
  assert.equal(scene.artwork, `${origin}/agent-characters/local/agent-speed/gpt/think.webp`);
  assert.equal(sanitizeAgentCompanion({ ...frame, telemetry: { stage: "thinking", tool: "../private-input" } }).telemetry, undefined);
});

test("native HUD validates extended speedTheme, idleHide, and host CPU/RAM telemetry strictly", () => {
  const frame = {
    ...snapshot,
    pack: "gemini",
    phase: "running",
    pose: "overdrive",
    speedTheme: "cultivation",
    idleHide: true,
    telemetry: {
      stage: "generating",
      tokenRate: 132,
      rateKind: "live",
      speedTheme: "cultivation",
      score: 1120,
      perfDeltaPct: 12,
      cacheHitPct: 48.5,
      cpuPct: 35.2,
      cpuCores: 12,
      memPct: 61.5,
      memUsedBytes: 10_000_000_000,
      memTotalBytes: 16_000_000_000,
    },
  };
  const sanitized = sanitizeAgentCompanion(frame);
  assert.equal(sanitized.speedTheme, "cultivation");
  assert.equal(sanitized.idleHide, true);
  assert.equal(sanitized.telemetry.cpuPct, 35.2);
  assert.equal(sanitized.telemetry.memPct, 61.5);
  assert.equal(sceneOf(sanitized, origin).artwork, `${origin}/agent-characters/local/agent-speed/gemini/overdrive.webp`);

  // Reject out-of-range percentages, unknown themes, or unknown keys
  assert.equal(sanitizeAgentCompanion({ ...frame, telemetry: { cpuPct: 140 } }).telemetry, undefined);
  assert.equal(sanitizeAgentCompanion({ ...frame, telemetry: { speedTheme: "hacked" } }).telemetry, undefined);
  assert.equal(sanitizeAgentCompanion({ ...frame, telemetry: { secretPrompt: "leak" } }).telemetry, undefined);
});

test("native HUD preserves lifecycle poses (cheer, sleepy, greet) even under default effort", () => {
  for (const pose of ["cheer", "sleepy", "greet"]) {
    const phase = pose === "greet" ? "running" : "idle";
    const scene = sceneOf(sanitizeAgentCompanion({
      ...snapshot,
      pack: "gpt",
      phase,
      pose,
      effort: "default",
      telemetry: { tokenRate: 42, rateKind: "average" },
    }), origin);
    assert.equal(scene.artwork, `${origin}/agent-characters/local/agent-speed/gpt/${pose}.webp`);
  }
});

test("native overlay handles idle-hide and temporary docking without recreating the window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ipcHandlers = new Map();
  const ipcListeners = new Map();
  let visible = false;
  let hideCount = 0;
  let showInactiveCount = 0;
  let windowCount = 0;
  let destroyCount = 0;
  let webContentsListeners = {};
  const fakeWin = {
    isDestroyed: () => false,
    isVisible: () => visible,
    hide: () => { visible = false; hideCount += 1; },
    showInactive: () => { visible = true; showInactiveCount += 1; },
    destroy: () => { destroyCount++; },
    setAlwaysOnTop: () => {},
    setVisibleOnAllWorkspaces: () => {},
    setIgnoreMouseEvents: () => {},
    setBounds: () => {},
    getBounds: () => ({ x: 100, y: 100, width: 180, height: 312 }),
    on: () => {},
    once: () => {},
    loadURL: () => Promise.resolve(),
    webContents: {
      mainFrame: { url: `${origin}/` },
      getURL: () => `${origin}/`,
      send: () => {},
      setWindowOpenHandler: () => {},
      on: (evt, fn) => { webContentsListeners[evt] = fn; },
      session: {
        protocol: { handle: () => {} },
        setPermissionRequestHandler: () => {},
        setPermissionCheckHandler: () => {},
      },
    },
  };
  const fakeElectron = {
    app: { getPath: () => "/tmp" },
    BrowserWindow: function BrowserWindow() { windowCount++; return fakeWin; },
    ipcMain: {
      handle: (channel, fn) => ipcHandlers.set(channel, fn),
      on: (channel, fn) => ipcListeners.set(channel, fn),
    },
    Menu: { buildFromTemplate: () => ({ popup: () => {} }) },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
      getCursorScreenPoint: () => ({ x: 200, y: 200 }),
      on: () => {},
      removeListener: () => {},
    },
  };
  const mod = { exports: {} };
  vm.runInNewContext(source, {
    module: mod,
    require: (id) => (id === "electron" ? fakeElectron : require(id)),
    // Exercise a supported native overlay even when the unit suite runs on Linux.
    process: { platform: "darwin" },
    URL,
    setTimeout,
    clearTimeout,
  });
  const controller = mod.exports.registerAgentCompanion("/fake/preload.cjs");
  const fakeMain = {
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: () => {},
    show: () => {},
    focus: () => {},
    getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    once: () => {},
    webContents: {
      mainFrame: { url: `${origin}/` },
      getURL: () => `${origin}/`,
      send: () => {},
      on: () => {},
    },
  };
  controller.attach(fakeMain, `${origin}/`);
  const syncHandler = ipcHandlers.get("desktop:sync-agent-companion");
  const readyHandler = ipcListeners.get("companion:ready");
  const mainEvent = { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame };
  const overlayEvent = { sender: fakeWin.webContents, senderFrame: fakeWin.webContents.mainFrame };

  // Starting on Atlas must not create a separate, always-on-top window.
  assert.equal(syncHandler(mainEvent, { ...snapshot, toolbarDocked: true }), false);
  assert.equal(windowCount, 0);

  // Initial sync creates overlay; ready pushes first scene and starts 60s idle timer
  assert.equal(syncHandler(mainEvent, { ...snapshot, pack: "gpt", phase: "idle", idleHide: true, telemetry: { download: 100 } }), true);
  readyHandler(overlayEvent);
  assert.equal(visible, true);

  // Periodic 15s network telemetry updates must NOT reset the 60s idle-hide countdown
  t.mock.timers.tick(15_000);
  syncHandler(mainEvent, { ...snapshot, pack: "gpt", phase: "idle", idleHide: true, telemetry: { download: 200 } });
  t.mock.timers.tick(15_000);
  syncHandler(mainEvent, { ...snapshot, pack: "gpt", phase: "idle", idleHide: true, telemetry: { download: 300 } });
  t.mock.timers.tick(15_000);
  syncHandler(mainEvent, { ...snapshot, pack: "gpt", phase: "idle", idleHide: true, telemetry: { download: 400 } });
  assert.equal(hideCount, 0, "still visible at 45s");

  t.mock.timers.tick(15_000);
  assert.equal(hideCount, 1, "hides cleanly at 60s despite periodic telemetry polls");
  assert.equal(visible, false);

  // New running task wakes the hidden overlay immediately via showInactive()
  const beforeShow = showInactiveCount;
  syncHandler(mainEvent, { ...snapshot, pack: "gpt", phase: "running", idleHide: true, telemetry: { stage: "generating", tokenRate: 80, rateKind: "live" } });
  assert.equal(visible, true);
  assert.equal(showInactiveCount, beforeShow + 1);

  // Return to idle, then hover (`companion:hit` = true) at 55s: overlay must NOT vanish under the cursor at 60s
  const hitHandler = ipcListeners.get("companion:hit");
  syncHandler(mainEvent, { ...snapshot, pack: "gpt", phase: "idle", idleHide: true, telemetry: { download: 500 } });
  t.mock.timers.tick(55_000);
  hitHandler(overlayEvent, true);
  t.mock.timers.tick(20_000);
  assert.equal(visible, true, "hovering pauses/cancels the 60s idle auto-hide so window never vanishes under cursor");

  // Leaving hover (`companion:hit` = false) schedules a fresh full 60s countdown
  hitHandler(overlayEvent, false);
  t.mock.timers.tick(59_000);
  assert.equal(visible, true);
  t.mock.timers.tick(1_000);
  assert.equal(visible, false, "hides 60s after pointer leaves");

  // Switching character/model while idle-hidden immediately reveals the updated companion
  syncHandler(mainEvent, { ...snapshot, pack: "claude", model: "claude-opus-5-5", phase: "idle", idleHide: true, telemetry: { download: 500 } });
  assert.equal(visible, true, "switching character/model wakes idle-hidden companion immediately");

  const toolbar = { ...snapshot, pack: "claude", toolbarDocked: true, idleHide: true };
  assert.equal(syncHandler(mainEvent, toolbar), false);
  assert.equal(visible, false);
  readyHandler(overlayEvent);
  syncHandler(mainEvent, { ...toolbar, phase: "running", telemetry: { tokenRate: 42, rateKind: "live" } });
  assert.equal(visible, false, "a delayed ready message or task update cannot reveal a docked companion");
  assert.equal(syncHandler(mainEvent, { ...toolbar, toolbarDocked: false }), true);
  assert.equal(visible, true);
  assert.equal(windowCount, 1);
  assert.equal(destroyCount, 0);
  controller.close();
});
