import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";

test("resume title, preview controls and action menus fit the available window", { timeout: 30_000 }, async () => {
  const styles = await Promise.all([
    "studio.css", "components/desktop/window-resize.css", "components/desktop/desktop-window.css",
    "components/workspace-chrome.css", "components/writing-workspace.css", "components/preview-toolbar.css",
    "components/responsive-workspace.css", "components/studio-workbench.css", "design-system/primitives-inputs.css",
    "styles/global-mobile.css",
  ].map(file => readFile(new URL("../src/" + file, import.meta.url), "utf8")));
  const browser = await chromium.launch({ headless: true, channel: process.platform === "win32" ? "msedge" : "chrome" });
  try {
    const page = await browser.newPage({ hasTouch: true });
    await page.route("**/*", route => route.abort());
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      *{box-sizing:border-box} body{margin:0} [hidden]{display:none!important}
      .os-window-content{height:calc(100dvh - 164px);margin-top:90px}
      .document-actions>button{flex:none;width:85px}
      .preview-display-controls{display:flex}
      .preview-display-controls button{flex:none;width:86px}
      ${styles.join("\n")}
    </style>
    <div class="os-desktop" data-studio="true">
      <div class="os-window-content"><div class="studio-app compact-chrome"><div class="studio-workspace">
        <div class="resume-workspace-body">
          <div class="studio-document-bar">
            <div class="document-heading"><div class="document-title-row">
              <div class="resume-view-picker"><div class="bm-select-wrap">
                <button class="bm-select-trigger" data-appearance="title">
                  <span class="bm-select-label">${"Software Engineer · 上海 ".repeat(8)}</span>
                </button>
              </div></div>
              <div data-onboarding="save"><button style="width:110px">草稿已保护</button></div>
              <span class="document-badge">含示例内容</span>
              <button class="studio-import-btn">导入简历</button>
            </div></div>
            <div class="document-actions">
              ${"<button>操作</button>".repeat(7)}
              <div class="document-menu"><button id="toggle">更多</button>
                <div class="document-dropdown" hidden>
                  <input aria-label="简历名称">
                  ${"<button>操作</button>".repeat(16)}<button>最后一项</button>
                </div>
              </div>
            </div>
          </div>
          <main class="studio-main" data-workspace-layout="single">
            <div class="workspace-view-tabs"><button>编辑</button><button>预览</button></div>
            <div class="studio-preview-pane"><div class="resume-preview">
              <div class="preview-bottom"><div class="preview-display-controls">${"<button>选项</button>".repeat(5)}</div></div>
            </div></div>
          </main>
        </div>
      </div></div></div>
    </div>`);
    for (const [width, height, pane] of [[1024, 768, 1024], [1440, 900, 565], [390, 844, 390], [320, 640, 320]] as const) {
      await page.setViewportSize({ width, height });
      await page.locator(".os-window-content").evaluate((el, size) => { el.style.width = size + "px"; }, pane);
      const overlaps = await page.locator(".document-title-row").evaluate(el => {
        const picker = el.querySelector("button")!.getBoundingClientRect();
        const save = el.querySelector("[data-onboarding]")!.getBoundingClientRect();
        return picker.right > save.left && picker.bottom > save.top;
      });
      assert.equal(overlaps, false, "title obscures save control at " + pane);
      const bar = page.locator(".studio-document-bar");
      assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth), "toolbar exceeds window at " + pane);
      if (width > 640) continue;
      const controls = page.locator(".preview-display-controls");
      assert.equal(await controls.evaluate(el => el.scrollWidth - el.clientWidth), 0, "preview controls clipped");
      const menu = page.locator(".document-dropdown");
      await menu.evaluate(el => el.removeAttribute("hidden"));
      const bounds = await menu.boundingBox();
      assert.ok(bounds && bounds.y >= 89 && bounds.y + bounds.height <= height - 72, "menu under toolbar or Dock");
      await menu.getByRole("textbox").tap({ timeout: 1500 });
      await page.evaluate(() => {
        document.documentElement.dataset.keyboardOpen = "true";
        document.documentElement.style.setProperty("--bm-viewport-height", "350px");
      });
      const resized = await menu.boundingBox();
      assert.ok(resized && resized.y + resized.height <= 350, "menu extends behind keyboard");
      await menu.getByText("最后一项").tap({ timeout: 1500 });
      await menu.evaluate(el => el.setAttribute("hidden", ""));
      await page.evaluate(() => {
        delete document.documentElement.dataset.keyboardOpen;
        document.documentElement.style.removeProperty("--bm-viewport-height");
      });
    }
  } finally { await browser.close(); }
});
