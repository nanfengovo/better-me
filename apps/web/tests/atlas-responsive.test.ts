import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright-core";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AtlasPrimarySearchBar } from "../src/components/atlas/AtlasPrimarySearchBar";
import { buildChinaRegionFilter } from "../src/components/atlas/china-regions";

function stylesheet(name: string): string {
  const path = new URL("../src/components/atlas/" + name, import.meta.url);
  return readFileSync(path, "utf8").replace(/@import\s+["']\.\/(.+?)["'];/g, (_, file: string) => stylesheet(file));
}

// Match AtlasWorkspace's stylesheet order, including the nested craft overrides.
const css = [
  "atlas-workbench.css", "atlas.css", "atlas-harvest-progress.css", "background-enrichment.css",
  "harvest-recovery.css", "atlas-experience.css", "atlas-command-center.css", "atlas-nearby-radar.css",
  "atlas-desktop-layout.css", "atlas-precision.css", "atlas-spatial-craft.css", "atlas-journey.css",
].map(stylesheet).join("\n");

function searchBar(mode: "global" | "domestic", compact: boolean) {
  const noop = () => undefined;
  return renderToStaticMarkup(React.createElement(AtlasPrimarySearchBar, {
    active: true, mode, compact, onModeChange: noop, text: "", setText: noop, chinaFilter: buildChinaRegionFilter(),
    chinaSelection: {}, setChinaSelection: noop, chinaCities: [], chinaDistricts: [],
    country: "", setCountry: noop, countryOptions: null, setRegion: noop, regionText: "", setRegionText: noop,
    sourceSearching: false, connecting: false, commandOpen: false, onOpenSettings: noop, onOpenPlatformSearch: noop,
    searchFilterCount: 0, searchableSources: [], searchSourceId: "", setSearchSourceId: noop, cancelSourceSearch: noop, onSwitchToIndex: noop,
    searchDepth: "standard", setSearchDepth: noop, searchConcurrency: 4, setSearchConcurrency: noop,
    collectionOpen: false, setCollectionOpen: noop, allowVisualFallback: false, setAllowVisualFallback: noop,
    collectionChannel: "platforms", setCollectionChannel: noop, platformReady: true, platformCapabilityMessage: "",
    collectionRegion: "", connected: true, onManageSources: noop, onOpenJobSearch: noop, onDiscoverOfficialJobs: noop,
    onOpenAuthHub: noop, onSearchSourceJobs: async () => {}, connectionError: "", dataMode: "demo", liveData: null,
    onRetryConnection: noop, onOpenConnectionSettings: noop, preview: undefined, endpoint: "", token: "",
    onConnect: async () => {}, sourceSearchError: "", indexError: "", t: zh => zh,
  }));
}

test("Atlas responds to embedded window and split pane widths", { timeout: 30_000 }, async t => {
  const browser = await chromium.launch({
    headless: true, channel: process.platform === "win32" ? "msedge" : "chrome",
    // This fixture is entirely in memory. Avoid OS proxy discovery and background DNS during shutdown.
    args: ["--proxy-server=http://127.0.0.1:1", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 2260, height: 1108 } });
    await page.route("**/*", route => route.abort());
    await page.setContent(`<!doctype html><style>*{box-sizing:border-box}body{margin:0}${css}</style>
      <main class="os-desktop" data-page="atlas">
        <section class="atlas-workspace atlas-experience atlas-command-center atlas-journey" data-pane-layout="wide" data-flexible-layout>
          <div class="atlas-workbench" data-arrangement="columns">
            <div class="atlas-main-grid atlas-workbench-grid is-detail-collapsed" style="height:880px">
              <section class="atlas-workbench-pane" data-workbench-pane="jobs">
                <div class="atlas-workbench-pane-body"><aside class="atlas-results">
                  <div class="atlas-job-list">
                    ${Array.from({ length: 5 }, (_, i) => `<div class="atlas-job-card-row"><button class="atlas-job-card"><strong>示例岗位 ${i}</strong></button></div>`).join("")}
                    <nav class="atlas-pager"><button>上一页</button><span>共 10 条</span><button>下一页</button></nav>
                  </div>
                </aside></div>
              </section>
            </div>
          </div>
        </section>
      </main>`);
    const workspace = page.locator(".atlas-workspace");
    await t.test("uncapped desktop fills the window and rows reflow without breaking virtual measurement", async () => {
      assert.equal((await workspace.boundingBox())?.width, 2260);
      for (const [width, columns, virtual] of [[1500, 3, false], [970, 2, false], [600, 1, false], [1500, 1, true]] as const) {
        await page.locator(".atlas-workbench-grid").evaluate((grid, w) => { grid.style.gridTemplateColumns = w + "px"; }, width);
        await page.locator(".atlas-job-list").evaluate((list, active) => {
          if (active) list.dataset.virtualized = "true";
          else delete list.dataset.virtualized;
        }, virtual);
        const rows = await page.locator(".atlas-job-card-row").evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
        assert.equal(rows.filter(row => row.top === rows[0].top).length, columns, `${width}px virtual=${virtual}`);
        const pager = await page.locator(".atlas-pager").boundingBox();
        assert.ok(pager && pager.y >= rows.at(-1).bottom);
        assert.ok(Math.abs(pager.x - rows[0].left) < 1 && Math.abs(pager.x + pager.width - rows[columns - 1].right) < 1);
      }
    });
    await t.test("search, region and collection actions remain visible in a narrow window on a wide desktop", async () => {
      for (const mode of ["global", "domestic"] as const) {
        const full = searchBar(mode, false);
        const mobile = searchBar(mode, true);
        for (const [width, layout] of [[1440, "wide"], [820, "medium"], [740, "medium"], [620, "narrow"], [390, "narrow"], [320, "narrow"]] as const) {
          await workspace.evaluate((el, size) => {
            el.innerHTML = size.html;
            el.parentElement!.style.width = size.width + "px";
            el.dataset.paneLayout = size.layout;
          }, { width, layout, html: layout === "narrow" ? mobile : full });
          const controls = await page.locator(".atlas-search-fields > *, .atlas-search-tools > button, .atlas-search-tools > details > summary")
            .evaluateAll(nodes => nodes.map(node => {
              const { x, y, right, width, height } = node.getBoundingClientRect();
              const target = document.elementFromPoint(x + width / 2, y + height / 2);
              return { name: node.className || node.tagName, x, y, right, bottom: y + height, clickable: node.contains(target) };
            }));
          assert.ok(await workspace.getByRole("textbox", { name: "搜索地图岗位", exact: true }).isVisible());
          assert.ok(await workspace.getByRole("button", { name: "采集新岗位", exact: true }).isVisible());
          assert.ok(await workspace.getByRole("button", { name: layout === "narrow" ? "筛选" : "筛选与设置", exact: true }).isVisible());
          const operations = workspace.locator(".atlas-operations-menu");
          await operations.locator("summary").click();
          for (const name of ["全网平台", "招聘账号", "对话寻岗", "按简历发现官网岗位"]) {
            await operations.getByRole("button", { name, exact: true }).click({ trial: true });
          }
          await operations.locator("summary").click();
          if (layout !== "narrow") assert.ok(await workspace.getByRole("combobox", { name: "工作市场", exact: true }).isVisible());
          if (mode === "global" && layout !== "narrow") {
            assert.ok(await workspace.getByRole("combobox", { name: "工作国家或地区", exact: true }).isVisible());
            assert.ok(await workspace.getByRole("textbox", { name: "工作城市或地区关键词", exact: true }).isVisible());
          }
          if (mode === "domestic" && layout !== "narrow") {
            const region = workspace.locator(".atlas-region-menu");
            await region.locator("summary").click();
            await region.getByRole("combobox", { name: "工作省份", exact: true }).click({ trial: true });
            await region.locator("summary").click();
          }
          for (const control of controls) {
            assert.ok(control.clickable && control.x >= 0 && control.right <= width, `${mode} ${width}px ${JSON.stringify(control)}`);
          }
          for (const [index, item] of controls.entries()) {
            for (const other of controls.slice(index + 1)) {
              const overlapX = Math.min(item.right, other.right) - Math.max(item.x, other.x);
              const overlapY = Math.min(item.bottom, other.bottom) - Math.max(item.y, other.y);
              assert.ok(overlapX < 1 || overlapY < 1, `${mode} ${width}px ${item.name} overlaps ${other.name}`);
            }
          }
          if (layout === "medium") assert.equal(new Set(controls.map(item => Math.round(item.y))).size, 2);
          if (layout === "narrow") {
            const menu = workspace.locator(".atlas-mobile-region");
            await menu.locator("summary").click();
            assert.ok(await menu.getByRole("combobox", { name: "工作市场", exact: true }).isVisible());
            if (mode === "global") {
              assert.ok(await menu.getByRole("combobox", { name: "工作国家或地区", exact: true }).isVisible());
              assert.ok(await menu.getByRole("textbox", { name: "工作城市或地区关键词", exact: true }).isVisible());
            } else {
              for (const name of ["工作省份", "工作城市", "工作区县"]) {
                assert.ok(await menu.getByRole("combobox", { name, exact: true }).isVisible());
              }
            }
            const fieldWidths = await menu.locator("select:visible, input:visible")
              .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
            assert.ok(fieldWidths.length >= 2 && fieldWidths.every(width => width >= 180),
              mode + " region fields need room for names " + fieldWidths.join(", "));
            await menu.locator("summary").click();
            assert.equal(new Set(controls.map(item => Math.round(item.y))).size, 2, "one search row and a tool row");
          }
        }
      }
    });
  } finally { await browser.close(); }
});
