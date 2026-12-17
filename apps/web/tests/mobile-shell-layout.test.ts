import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright-core";

test("phone settings, a modal above the keyboard and landscape app navigation remain usable", { timeout: 60_000 }, async () => {
  const styles = await Promise.all([
    "components/agent-sidebar.css", "components/responsive-workspace.css", "styles/global-mobile.css", "components/desktop/desktop-tokens.css",
    "components/desktop/desktop-window.css", "components/desktop/window-resize.css", "components/desktop/desktop-dock-stage.css",
    "components/desktop/desktop-menubar-overlays.css", "components/desktop/desktop-launchpad-settings.css",
    "components/desktop/app-menu.css", "components/desktop/desktop-settings-polish.css",
    "components/atlas/atlas-command-center.css",
  ].map(name => readFile(new URL("../src/" + name, import.meta.url), "utf8")));
  const browser = await chromium.launch({ headless: true, channel: process.platform === "win32" ? "msedge" : "chrome" });
  try {
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } });
    await page.route("**/*", route => route.abort());
    await page.setContent(`<!doctype html><style>* {box-sizing:border-box;animation:none!important}
      body {margin:0} ${styles.join("\n")}</style>
      <main class="agent-layout" data-desktop-page="atlas"><div class="agent-layout-app"><div class="os-desktop">
        <div class="os-menubar-system"><header class="os-menubar">
          <div class="os-menubar-glass os-menubar-apps"><details class="os-app-menu"><summary>岗位地图</summary>
            <nav>${Array.from({length:8},(_,i)=>"<button>应用"+i+"</button>").join("")}</nav>
          </details></div>
        </header></div>
        <div class="os-stage"><div class="os-window os-settings-window">
          <div class="os-window-toolbar">系统设置</div>
          <div class="os-window-content"><div class="os-settings" data-detail="false">
            <aside class="os-settings-sidebar"><nav><button>外观</button></nav></aside>
            <div class="os-settings-content" data-section="appearance">
              <div class="os-settings-narrow-nav"><button class="os-settings-back">全部设置</button></div>
              <header class="os-settings-page-head"><h1>外观</h1></header>
              <div class="os-settings-card os-appearance-options"><button>浅色</button><button>深色</button></div>
              <div class="os-settings-card"><div class="os-setting-row"><span>工作台配色</span>
                <div class="os-palette-control"><div class="os-palette-swatches">
                  ${["atelier", "navy", "plum", "graphite"].map(id =>
                    `<button aria-label="${id}" data-palette="${id}" class="os-palette-dot"></button>`).join("")}
                </div><div class="bm-select-wrap"><button class="bm-select-trigger">钛金石墨</button></div></div>
              </div></div>
            </div>
          </div></div></div>
          <div class="os-window os-business-window is-centered" data-layout-key="microapp-offer" hidden style="display:none">
            <div class="os-window-toolbar"><div class="os-traffic"><button>关闭模拟微应用</button></div></div>
            <div class="os-window-content">Offer</div>
          </div>
        </div>
        <section class="atlas-workspace atlas-command-center">
          <dialog class="atlas-settings-dialog"><div style="height:900px"><input></div><button>确认</button></dialog>
        </section>
      </div></div></main>`);
    const sidebar = page.locator(".os-settings-sidebar");
    const settings = page.locator(".os-settings-window");
    assert.equal((await sidebar.boundingBox())?.width, 390);
    await sidebar.locator("button").tap({ trial: true });
    await settings.locator(".os-settings").evaluate(el => { el.setAttribute("data-detail", "true"); });
    const appearance = settings.locator(".os-settings-content");
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const swatch = appearance.getByRole("button", { name: "graphite" });
      const box = await swatch.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44 && box.x + box.width <= width);
      await swatch.tap({ trial: true });
      await appearance.getByRole("button", { name: "钛金石墨" }).tap({ trial: true });
      assert.ok(await appearance.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }
    await settings.locator(".os-settings").evaluate(el => { el.setAttribute("data-detail", "false"); });
    await page.evaluate(() => {
      const root = document.documentElement;
      root.setAttribute("data-keyboard-open", "");
      root.style.setProperty("--bm-viewport-top", "28px");
      root.style.setProperty("--bm-viewport-height", "440px");
      document.querySelector("dialog")!.showModal();
    });
    for (const surface of [settings, page.locator("dialog")]) {
      const box = await surface.boundingBox();
      assert.ok(box && box.height > 260 && box.y >= 28 && box.y + box.height <= 468, JSON.stringify(box));
    }
    await page.locator("dialog button").tap({trial:true});
    await page.evaluate(() => {
      document.querySelector("dialog")!.close();
      document.documentElement.removeAttribute("data-keyboard-open");
    });
    await settings.evaluate(el => { el.style.display = "none"; });
    const micro = page.locator('[data-layout-key="microapp-offer"]');
    for (const width of [320, 390]) {
      await page.setViewportSize({width, height: 844});
      await micro.evaluate(el => { el.removeAttribute("hidden"); el.style.display = ""; });
      const box = await micro.boundingBox();
      assert.ok(box && Math.round(box.x) === 0 && Math.round(box.width) === width, JSON.stringify(box));
      await micro.getByRole("button", { name: "关闭模拟微应用" }).tap({ trial: true });
      await micro.evaluate(el => { el.setAttribute("hidden", ""); el.style.display = "none"; });
    }
    await settings.evaluate(el => { el.style.display = ""; });
    for (const [width, height] of [[320, 640], [844, 390], [1280, 800]]) {
      await page.setViewportSize({width, height});
      await page.locator("summary").tap();
      await page.locator("nav button").first().tap({trial:true, timeout:3000});
      await page.locator(".os-app-menu nav button").last().tap({trial:true, timeout:3000});
      await page.locator("summary").tap();
    }
  } finally { await browser.close(); }
});
