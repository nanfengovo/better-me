import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { build } from "vite";

// Node can resolve the optional package with createRequire even if the Vite
// bundle falls back in the browser. Exercise the emitted adapter in isolation.
test("the browser uses the ChatGPT UI when the extension is bundled", { timeout: 30_000 }, async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const entry = fileURLToPath(new URL("../src/components/composer/siwc-ui-adapter.tsx", import.meta.url));
  const available = existsSync(new URL("../../../extensions/siwc-react/dist/index.js", import.meta.url));
  const output = await build({
    configFile: false, envFile: false, root, logLevel: "silent",
    build: { write: false, lib: { entry, formats: ["iife"], name: "ChatGptUi" } },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  const bundle = Array.isArray(output) ? output[0] : output;
  assert.ok(bundle && "output" in bundle);
  const script = bundle.output.find(chunk => chunk.type === "chunk" && chunk.isEntry);
  assert.ok(script?.type === "chunk");
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
    args: ["--proxy-server=http://127.0.0.1:1", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => route.abort());
    await page.setContent('<base href="https://settings.example.invalid/">');
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addScriptTag({ content: script.code });
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate("ChatGptUi.isSiwcUiAvailable()"), available);
  } finally {
    await browser.close();
  }
});
