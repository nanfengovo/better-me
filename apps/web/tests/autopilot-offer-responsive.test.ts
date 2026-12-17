import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { SandboxBuildService } from "../../agent-host/src/sandbox/build-service.ts";
import { PRESET_MICRO_APP_TEMPLATES } from "../src/services/sandbox-build-client.ts";
import { offerPresentation } from "../src/components/autopilot/offer-presentation.ts";

const appId = "offer-backcheck-radar";
const build = () => new SandboxBuildService().build({ appId, ...PRESET_MICRO_APP_TEMPLATES[appId]! });

test("Offer presentation keeps the original script, CSP and non-Offer documents untouched", async () => {
  const artifact = await build();
  const original = artifact.bundleHtml;
  const view = offerPresentation(artifact);
  assert.equal(artifact.bundleHtml, original);
  assert.equal(view.slice(view.indexOf("<script>")), original.slice(original.indexOf("<script>")));
  assert.equal(view.slice(0, view.indexOf("<style>")), original.slice(0, original.indexOf("<style>")));
  assert.equal(offerPresentation({ ...artifact, appId: "other" }), original);
  assert.equal(offerPresentation({ ...artifact, version: "3.0" }), original);
  assert.equal(offerPresentation({ ...artifact, verifierVersion: "unknown" }), original);
  assert.equal(offerPresentation({ ...artifact, bundleHtml: "<p>custom</p>" }), "<p>custom</p>");
  assert.equal((view.match(/<label class="offer-field">/g) ?? []).length, 6);
  // The old release has exactly these six fields and a standalone weight label,
  // but no monthly rent field. Only the known legacy layout is eligible.
  const legacy = {
    ...artifact, version: "1.0.0", codeHash: "8f4c2a9e71d03b5c", verifierVersion: "quickjs-wasm-json-v1+container-build-v1",
    bundleHtml: original.replace(/<label[^>]*>\s*<span>月房租.*?<\/label>/s, ""),
  };
  assert.ok(offerPresentation(legacy).includes('class="offer-field"'));
  assert.equal(offerPresentation({ ...legacy, codeHash: "other" }), legacy.bundleHtml);
});

test("Offer: real reviewed iframe fits short, narrow and wide screens before/after local calculations", { timeout: 90_000 }, async () => {
  const artifact = await build();
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome" });
  try {
    const page = await browser.newPage({ hasTouch: true, serviceWorkers: "block" });
    page.setDefaultTimeout(7500);
    await page.route("**/*", route => route.abort());
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("http://offer-fixture.invalid/", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe sandbox="allow-scripts"></iframe>' }));
    await page.goto("http://offer-fixture.invalid/");
    await page.locator("iframe").evaluate((iframe, html) => { iframe.setAttribute("srcdoc", html); }, offerPresentation(artifact));
    const frame = page.frameLocator("iframe");
    await frame.locator(".empty").waitFor({ timeout: 5000 });
    const resize = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      // A cross-origin iframe receives its resize after the top-level page.
      await frame.locator("body").evaluate(async (_, size) => {
        for (let n = 0; n < 40 && (innerWidth !== size.width || innerHeight !== size.height); n++) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
        if (innerWidth !== size.width || innerHeight !== size.height) throw Error("Offer viewport did not resize");
      }, { width, height });
    };
    const check = async () => {
      for (const [width, height] of [[320, 480], [390, 720], [520, 650], [768, 1024], [844, 240], [1024, 560], [1440, 800], [2560, 950]] as const) {
        await resize(width, height);
        const metrics = await frame.locator("body").evaluate(body => {
          const controls = [...body.querySelectorAll<HTMLElement>("button, input")];
          return {
            overflow: document.documentElement.scrollWidth - innerWidth,
            unlabeled: [...body.querySelectorAll<HTMLInputElement>(".addbar input")].filter(input => !input.labels?.length).map(i => i.id),
            spill: controls.filter(el => el.getBoundingClientRect().right > innerWidth + 1 || el.getBoundingClientRect().left < -1).map(el => el.id),
            touch: Math.min(...controls.filter(el => el.offsetWidth).map(el => el.offsetHeight)),
          };
        });
        assert.ok(metrics.overflow <= 1 && !metrics.unlabeled.length && !metrics.spill.length, JSON.stringify({ width, height, metrics }));
        if (width <= 844) assert.ok(metrics.touch >= 44, JSON.stringify({ width, height, metrics }));
      }
    };
    await check();
    await resize(320, 640);
    await frame.locator("#inCo").fill("SYNTHETIC".repeat(12));
    await frame.locator("#inRole").fill("测试岗位");
    await frame.locator("#btnAddOffer").scrollIntoViewIfNeeded();
    await frame.locator("#btnAddOffer").tap();
    await frame.locator("#cards .card.win").waitFor();
    await frame.locator("#inCo").fill("测试对比项");
    await frame.locator("#btnAddOffer").scrollIntoViewIfNeeded();
    await frame.locator("#btnAddOffer").tap();
    assert.equal(await frame.locator("#cards .card").count(), 2);
    await frame.locator("[data-fb]").first().tap();
    await frame.locator(".mini-btn.active").waitFor();
    await frame.locator("#wlb").press("ArrowRight");
    assert.equal(await frame.locator("#wlbTxt").textContent(), "46%");
    await check();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
