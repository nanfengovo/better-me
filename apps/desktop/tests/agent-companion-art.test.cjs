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
