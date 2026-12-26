import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import test from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));

test("exportWindowToPdf re-checks destroyed window after save dialog and catches printToPDF failures cleanly", async () => {
  const source = buildSync({
    entryPoints: [path.resolve(here, "../src/main/pdf-export.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron", "node:fs/promises"],
    write: false,
  }).outputFiles[0]!.text;

  let destroyed = false;
  let printShouldReject = false;
  const electronMock = {
    app: { getPath: () => "/tmp" },
    dialog: {
      showSaveDialog: async () => {
        if (destroyed) {
          return { canceled: false, filePath: "/tmp/out.pdf" };
        }
        // Simulate window closing while user had the native save dialog open
        destroyed = true;
        return { canceled: false, filePath: "/tmp/out.pdf" };
      },
    },
  };

  const mod: { exports: Record<string, unknown> } = { exports: {} };
  vm.runInNewContext(source, {
    module: mod,
    exports: mod.exports,
    require: (id: string) => {
      if (id === "electron") return electronMock;
      if (id === "node:path") return path;
      if (id === "node:fs/promises") return { writeFile: async () => {} };
      throw new Error(`Unexpected require: ${id}`);
    },
  });

  const exportWindowToPdf = mod.exports.exportWindowToPdf as (win: unknown, name?: unknown) => Promise<{ ok: boolean; error?: string }>;

  let printCalled = false;
  const winClosingDuringDialog = {
    isDestroyed: () => destroyed,
    webContents: {
      isDestroyed: () => destroyed,
      printToPDF: async () => {
        printCalled = true;
        return Buffer.from("%PDF-1.4");
      },
    },
  };
  const closedRes = await exportWindowToPdf(winClosingDuringDialog, "resume");
  assert.equal(closedRes.ok, false);
  assert.equal(printCalled, false, "must not call printToPDF when window closed during save dialog");

  // Also verify printToPDF rejection returns { ok: false, error } instead of rejecting
  electronMock.dialog.showSaveDialog = async () => ({ canceled: false, filePath: "/tmp/out.pdf" });
  destroyed = false;
  printShouldReject = true;
  const winRejectingPrint = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      printToPDF: async () => {
        if (printShouldReject) throw new Error("Print spooler failed");
        return Buffer.from("%PDF-1.4");
      },
    },
  };
  const failedRes = await exportWindowToPdf(winRejectingPrint, "resume");
  assert.equal(failedRes.ok, false);
  assert.match(failedRes.error ?? "", /Print spooler failed|导出 PDF 失败/);
});

test("desktop runtime server wires BUILTIN_RUNTIME_DEFINITIONS (without echo), packaged.ts guards disconnected IPC, and index.ts defaults dev URL to 127.0.0.1:5173", async () => {
  const [desktopServer, packagedSrc, mainIndexSrc, webRuntimeServer] = await Promise.all([
    readFile(path.resolve(here, "../src/runtime/server.ts"), "utf8"),
    readFile(path.resolve(here, "../src/main/packaged.ts"), "utf8"),
    readFile(path.resolve(here, "../src/main/index.ts"), "utf8"),
    readFile(path.resolve(here, "../../web/server/runtime-server.ts"), "utf8"),
  ]);

  assert.match(desktopServer, /BUILTIN_RUNTIME_DEFINITIONS\.filter\(\(def\)\s*=>\s*def\.id\s*!==\s*"echo"\)/);
  assert.doesNotMatch(desktopServer, /runtimeDefinitions:\s*\[\s*\]/);

  // packaged.ts must never invoke unguarded child?.send(...) in betterme:siwc-crypto
  assert.doesNotMatch(packagedSrc, /child\?\.send\(/);
  assert.match(packagedSrc, /ownedRuntime === child && ownedRuntime\.connected/);

  // index.ts dev fallback matches WebServerManager (127.0.0.1:5173)
  assert.match(mainIndexSrc, /http:\/\/127\.0\.0\.1:5173\/\?workspace=resume/);
  assert.doesNotMatch(mainIndexSrc, /http:\/\/localhost:5173\/\?workspace=resume/);

  // web runtime-server.ts passes pricingDbPath & networkSettingsFile in /data
  assert.match(webRuntimeServer, /pricingDbPath:\s*resolve\(data,\s*"agent",\s*"model-pricing\.sqlite"\)/);
  assert.match(webRuntimeServer, /pricingNetworkSettingsPath:\s*resolve\(data,\s*"network-settings\.json"\)/);
  assert.match(webRuntimeServer, /networkSettingsFile:\s*resolve\(data,\s*"network-settings\.json"\)/);

  // Desktop Electron security hardening assertions
  assert.match(desktopServer, /sandboxMode:\s*"auto"/);
  assert.doesNotMatch(desktopServer, /sandboxMode:\s*"disabled"/);
  assert.match(packagedSrc, /packagedRuntimeEnv\(process\.env, process\.resourcesPath\)/);
  const { sanitizePackagedRuntimeEnv } = await import("../src/main/packaged-runtime-env.js");
  assert.deepEqual(sanitizePackagedRuntimeEnv({
    DYLD_INSERT_LIBRARIES: "fixture", DYLD_LIBRARY_PATH: "fixture", LD_PRELOAD: "fixture",
    ESBUILD_BINARY_PATH: "fixture", LANG: "en",
  }), { LANG: "en" });
  assert.match(packagedSrc, /\.\.\/preload\/hud\.cjs/);
  assert.match(mainIndexSrc, /\.\.\/preload\/hud\.cjs/);

  const [windowSrc, hudPreloadSrc] = await Promise.all([
    readFile(path.resolve(here, "../src/main/window.ts"), "utf8"),
    readFile(path.resolve(here, "../src/preload/hud.ts"), "utf8"),
  ]);
  assert.match(windowSrc, /sandbox:\s*true/);
  assert.match(windowSrc, /will-attach-webview/);
  assert.match(windowSrc, /will-frame-navigate/);
  assert.match(hudPreloadSrc, /exposeInMainWorld\("starHudApi"/);
  assert.doesNotMatch(hudPreloadSrc, /desktop:get-agent-info|iphone-mirror|desktop:open-external|desktop:export-pdf/);
});
