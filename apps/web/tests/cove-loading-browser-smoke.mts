import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import type { AddressInfo } from "node:net";

const root = fileURLToPath(new URL("../", import.meta.url));
const cache = await mkdtemp(path.join(os.tmpdir(), "cove-loading-vite-"));
const vite = await createServer({ root, cacheDir: cache, configFile: false, esbuild: { jsx: "automatic" },
  server: { host: "127.0.0.1", port: 0, hmr: false } });
let browser;
try {
  await vite.listen();
  const origin = "http://127.0.0.1:" + (vite.httpServer!.address() as AddressInfo).port;
  browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome",
    headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  for (const scenario of ["slow-assets", "broken-asset", "missing-module", "no-webgl2"] as const) {
    const page = await browser.newPage({ viewport: scenario === "no-webgl2" ? { width: 390, height: 844 } : { width: 1440, height: 900 } });
    let assetReads = 0, dispatched = 0, blocked = true;
    const hold = Promise.withResolvers<void>();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      if (scenario === "no-webgl2") {
        await page.addInitScript(() => {
          if (window === window.parent) return;
          const native = HTMLCanvasElement.prototype.getContext;
          Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
            value(this: HTMLCanvasElement, kind: string, ...args: unknown[]) {
              if (kind === "webgl2") return null;
              return Reflect.apply(native, this, [kind, ...args]);
            },
          });
        });
      }
      await page.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname.endsWith("/cove/models")) return route.fulfill({ json: {
          models: [{ name: "fixture-local", digest: "a".repeat(64) }],
        } });
        if (url.pathname.endsWith("/cove/turn")) { dispatched++; return route.abort(); }
        if (scenario === "missing-module" && blocked && url.pathname.endsWith("/agent-cove/stage.js")) return route.abort();
        if (url.pathname.endsWith(".glb")) {
          assetReads++;
          if (scenario === "slow-assets") await hold.promise;
          if (scenario === "broken-asset" && /atelier|codex-head/.test(url.pathname)) {
            return route.fulfill({ status: 404 });
          }
        }
        return route.continue();
      });
      const started = performance.now();
      await page.goto(origin + "/tests/ui-lab/cove-loading.html", { waitUntil: "domcontentloaded" });
      const input = page.locator("textarea");
      await input.fill("测试草稿，不触发模型");
      const inputReady = performance.now();
      if (scenario === "slow-assets" || scenario === "broken-asset") {
        await page.locator('[data-cove-scene="ready"]').waitFor({ timeout: 10_000 });
        await page.frameLocator("iframe").getByRole("button", { name: "Agent 1" }).waitFor();
        const readyMs = Math.round(performance.now() - inputReady);
        const navigationMs = Math.round(performance.now() - started);
        assert.ok(assetReads < 13, "first frame must not wait for all six actors and the room");
        const assetReadsBeforeReady = assetReads;
        hold.resolve();
        if (scenario === "broken-asset") {
          await page.frameLocator("iframe").getByRole("button", { name: "Agent 2" }).click();
          assert.equal(await page.locator('[data-cove-scene="ready"]').count(), 1, "missing GLBs do not remove the live scene");
        }
        console.log(JSON.stringify({ scenario, readyMs, navigationMs, assetReadsBeforeReady }));
      } else {
        await page.locator('[data-cove-scene="failed"]').waitFor({ timeout: 15_000 });
        assert.equal(await page.locator(".ai-cove-flat-seats li").count(), 3);
        assert.equal(await input.inputValue(), "测试草稿，不触发模型");
        assert.equal(await page.locator("iframe").count(), 0);
        const failedMs = Math.round(performance.now() - started);
        if (scenario === "missing-module") {
          blocked = false;
          await page.getByRole("button", { name: "重试 3D" }).click();
          await page.locator('[data-cove-scene="ready"]').waitFor({ timeout: 10_000 });
        }
        console.log(JSON.stringify({ scenario, failedMs }));
      }
      assert.equal(await input.inputValue(), "测试草稿，不触发模型");
      assert.equal(dispatched, 0);
      assert.deepEqual(errors, []);
    } finally {
      hold.resolve();
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await vite.close();
  await rm(cache, { force: true, recursive: true });
}
