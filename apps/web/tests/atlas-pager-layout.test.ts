import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";
import { PET_FLOAT_DEFAULT, projectPet } from "../src/lib/pet-float-layout.ts";

test("Atlas page controls and range stay clear of the default floating Agent", { timeout: 30_000 }, async () => {
  const styles = await Promise.all(["atlas/atlas.css", "atlas/atlas-experience.css", "agent-pet-float-stage.css"]
    .map(file => readFile(new URL("../src/components/" + file, import.meta.url), "utf8")));
  const browser = await chromium.launch({ headless: true, channel: process.platform === "win32" ? "msedge" : "chrome" });
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => route.abort());
    for (const [width, height, pagerWidth] of [[1400, 1000, 484], [1024, 768, 344], [1024, 900, 258]] as const) {
      await page.setViewportSize({ width, height });
      const pet = projectPet(PET_FLOAT_DEFAULT, { width, height, left: 0, top: 0, telemetry: true });
      await page.setContent(`<!doctype html><style>*{box-sizing:border-box}${styles.join("\n")}</style>
        <div class="agent-layout" data-desktop-page="atlas">
          <main class="atlas-workspace atlas-experience">
            <div class="atlas-job-list" style="position:fixed;right:23px;bottom:164px;width:${pagerWidth}px;padding:0">
              <nav class="atlas-pager" aria-label="岗位分页">
                <button>上一页</button><span>第 31–60 条，共 100 条</span><button>下一页</button>
              </nav>
            </div>
          </main>
          <aside class="agent-pet-dock is-media-pet is-agent-character" data-agent-stage data-pet-telemetry data-pet-float-side="right"
            style="--pet-float-x:${pet.x}px;--pet-float-y:${pet.y}px;--pet-float-width:${pet.width}px;--pet-float-height:${pet.height}px">
            <button class="agent-sidebar-launcher is-agent-character">Agent</button>
          </aside>
        </div>`);
      const pager = page.getByRole("navigation", { name: "岗位分页" });
      const bounds = await pager.locator("button, span").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().right));
      assert.ok(bounds.every(right => right <= pet.x), `pager width ${pagerWidth} overlaps the floating Agent`);
      await pager.getByRole("button", { name: "下一页" }).click({ timeout: 2000 });
      await pager.getByRole("button", { name: "上一页" }).click({ timeout: 2000 });
    }
  } finally { await browser.close(); }
});
