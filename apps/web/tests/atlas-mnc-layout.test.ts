import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getDefaultCompanyColorConfig } from "@better-me/opportunities";
import { chromium } from "playwright-core";
import * as React from "react";
import { Window } from "happy-dom";
import { AtlasQuickFilters } from "../src/components/atlas/AtlasQuickFilters";
import { countryName, FOREIGN_REGION_GROUPS } from "../src/components/atlas/atlas-filter-presets";

function stylesheet(name: string): string {
  const path = new URL("../src/components/atlas/" + name, import.meta.url);
  return readFileSync(path, "utf8").replace(/@import\s+["']\.\/(.+?)["'];/g, (_, file: string) => stylesheet(file));
}

// Both the nested craft rules and the final journey overrides affect the source row.
const css = [
  "atlas-workbench.css", "atlas.css", "atlas-harvest-progress.css", "background-enrichment.css",
  "harvest-recovery.css", "atlas-experience.css", "atlas-command-center.css", "atlas-nearby-radar.css",
  "atlas-desktop-layout.css", "atlas-precision.css", "atlas-spatial-craft.css", "atlas-journey.css", "atlas-reading.css",
].map(stylesheet).join("\n");
const foreignOrigins = ["US", "DE", "FR", "JP", "KR", "CH", "HK", "SG", "GB", "NL", "IT", "DK", "CA", "IE", "SE", "AT", "FI", "AU"];
const groups = FOREIGN_REGION_GROUPS.map(group => group.label);
const labels = [...groups, "收起地区", ...foreignOrigins.map(countryName)];

function filters(filtersCollapsed: boolean, selected = true) {
  const noop = () => undefined;
  return React.createElement(AtlasQuickFilters, {
    activeFilterCount: Number(selected), activeFilterPills: selected ? [{ key: "mnc", label: "在华外企", onClear: noop }] : [],
    filtersCollapsed, hasLiveHarvest: false, coverage: { ownership: { supported: true }, controller: { supported: true } },
    mncView: selected ? "china-mnc" : "", ownership: "", origin: selected ? "FOREIGN_ALL" : "",
    foreignOrigins, colors: getDefaultCompanyColorConfig(),
    employmentSignalFilter: "", hybridOnly: false, englishEnvOnly: false, rndCenterOnly: false,
    platformFilter: "", salaryFilter: "", distanceFilter: "", pubFilter: "", anchor: undefined,
    latitude: "", longitude: "", maxKm: "", text: "", penetratedCount: 0, aiPenetratedOnly: false, result: null,
    onSelectMncView: noop, setOwnership: noop, setOrigin: noop, setEmploymentSignalFilter: noop, setHybridOnly: noop,
    setEnglishEnvOnly: noop, setRndCenterOnly: noop, setPlatformFilter: noop, setSalaryFilter: noop, setDistanceFilter: noop,
    setPubFilter: noop, setMaxKm: noop, setAiPenetratedOnly: noop, onOpenHomeSettings: noop, onResetFilters: noop, t: zh => zh,
  });
}

// Measure both states of the real disclosure in Chrome, including the touch layout.
async function renderFilterStates() {
  const dom = new Window({ url: "http://atlas-layout.invalid/" });
  const bindings = { window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(bindings).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(bindings)) Object.defineProperty(globalThis, key, { configurable: true, value });
  try {
    const { createRoot } = await import("react-dom/client");
    const host = dom.document.createElement("div");
    const root = createRoot(host as unknown as HTMLDivElement);
    const states = new Map<boolean, { compact: string, expanded: string }>();
    const toggle = () => {
      const button = [...host.querySelectorAll("button")].find(node => node.classList.contains("atlas-country-toggle"));
      assert.ok(button);
      button.click();
    };
    try {
      await React.act(async () => root.render(filters(true, false)));
      assert.doesNotMatch(host.innerHTML, /atlas-mnc-subrow/);
      for (const collapsed of [true, false]) {
        await React.act(async () => root.render(filters(collapsed)));
        const compact = host.innerHTML;
        await React.act(toggle);
        states.set(collapsed, { compact, expanded: host.innerHTML });
        await React.act(toggle);
        assert.equal(host.innerHTML, compact);
      }
      return states;
    } finally { await React.act(async () => root.unmount()); }
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await dom.happyDOM.close();
  }
}

test("Atlas keeps mainland MNC sources accessible without displacing the job list", { timeout: 30_000 }, async t => {
  const browser = await chromium.launch({ headless: true, channel: process.platform === "win32" ? "msedge" : "chrome" });
  try {
    const desktop = await browser.newPage({ viewport: { width: 2260, height: 1108 }, reducedMotion: "reduce" });
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: "dark", reducedMotion: "reduce",
    });
    for (const page of [desktop, phone]) await page.route("**/*", route => route.abort());
    const states = await renderFilterStates();
    for (const [layout, windowWidth, paneWidth] of [["wide", 2260, 1400], ["wide", 2260, 620], ["medium", 820, 368], ["narrow", 328, 300], ["narrow", 390, 368]] as const) {
      await t.test(`${layout} with ${paneWidth}px job pane`, async () => {
        const touch = windowWidth === 390;
        const page = touch ? phone : desktop;
        for (const collapsed of [true, false]) for (const expanded of [false, true]) {
          const state = states.get(collapsed)!;
          await page.setContent(`<!doctype html><html data-theme="${touch ? "dark" : "light"}"><style>*{box-sizing:border-box}body{margin:0}${css}</style>
            <main class="os-desktop" data-page="atlas" style="width:${windowWidth}px">
              <section class="atlas-workspace atlas-experience atlas-command-center atlas-journey" data-pane-layout="${layout}" data-flexible-layout>
                <div class="atlas-workbench" data-arrangement="columns" ${layout === "narrow" ? "data-mobile" : ""}>
                  <div class="atlas-main-grid atlas-workbench-grid is-detail-collapsed" style="height:620px;grid-template-columns:${paneWidth}px">
                    <section class="atlas-workbench-pane" data-workbench-pane="jobs">
                      <div class="atlas-workbench-pane-body"><aside class="atlas-results">
                        <div class="atlas-spatial-lens-bar"><button>岗位探索</button><button>通勤等时圈</button><button>租房与黄金圈</button></div>
                        <div class="atlas-results-heading">
                          <div class="atlas-results-heading-left"><h2>探索机会<span>36</span></h2></div>
                          <div class="atlas-results-heading-actions"><button class="atlas-sort-trigger">相关度 · 降序</button>
                            <button class="atlas-filter-toggle-btn">${collapsed ? "展开" : "收起"}筛选</button></div>
                        </div>
                        ${expanded ? state.expanded : state.compact}
                        <div class="atlas-job-list">
                          ${Array.from({ length: 12 }, (_, i) => `<div class="atlas-job-card-row"><button class="atlas-job-card"><strong>示例岗位 ${i}</strong></button></div>`).join("")}
                        </div>
                      </aside></div>
                    </section>
                  </div>
                </div>
              </section>
            </main>`);
          const results = page.locator(".atlas-results");
          const source = results.locator(".atlas-mnc-subrow");
          const buttons = source.getByRole("button");
          const firstJob = results.locator(".atlas-job-card").first();
          assert.equal(await results.locator(".atlas-quick-filters").isVisible(), !collapsed);
          if (layout === "narrow" && collapsed) {
            assert.equal(await source.isVisible(), false, "the collapsed phone layout should only show active filters");
            for (const name of ["清除在华外企", "重置"]) {
              const action = results.getByRole("button", { name });
              assert.ok(await action.isVisible());
              if (touch) {
                const hit = await action.boundingBox();
                assert.ok(hit && hit.width >= 36 && hit.height >= 36);
                await action.tap({ position: { x: 5, y: 5 }, timeout: 2000 });
              }
            }
            assert.ok(await results.getByRole("button", { name: "展开筛选" }).isVisible());
            const card = await firstJob.boundingBox();
            const area = await results.boundingBox();
            assert.ok(card && area && card.y + card.height <= area.y + area.height);
            continue;
          }
          assert.deepEqual(await buttons.allTextContents(), expanded ? labels : [...groups, `更多国家 / 地区 · ${foreignOrigins.length}`]);
          assert.equal(await source.locator(".atlas-country-toggle").getAttribute("aria-expanded"), String(expanded));
          const region = await source.boundingBox();
          const pane = await results.boundingBox();
          const job = await firstJob.boundingBox();
          assert.ok(region && pane && job);
          assert.ok(region.height <= pane.height / 3, `controller options took ${region.height}px of ${pane.height}px`);
          if (collapsed || paneWidth >= 620) {
            assert.ok(job.y + job.height <= pane.y + pane.height, `first job ends at ${job.y + job.height}px`);
          }
          if (paneWidth === 1400) {
            const firstGroup = await buttons.first().boundingBox();
            const firstCountry = await buttons.nth(groups.length + Number(expanded)).boundingBox();
            assert.ok(firstGroup && firstCountry && Math.abs(firstGroup.y - firstCountry.y) < 1);
          }
          assert.ok(await source.getByText("控股来源", { exact: true }).isVisible());
          const overflow = await page.locator(".atlas-results, .atlas-mnc-views, .atlas-mnc-subrow, .atlas-mnc-subrow .atlas-filter-pills")
            .evaluateAll(elements => elements.map(el => el.scrollWidth - el.clientWidth));
          assert.ok(overflow.every(value => value <= 1), `horizontal overflow: ${overflow}`);
          const withinPane = await buttons.evaluateAll((nodes, bounds) => nodes.every(node => {
            const { left, right } = node.getBoundingClientRect();
            return left >= bounds.x && right <= bounds.x + bounds.width;
          }), pane);
          assert.ok(withinPane);
          if (touch) {
            assert.ok(await buttons.evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height >= 36)));
            await buttons.last().tap({ timeout: 2000 });
            await buttons.first().tap({ timeout: 2000 });
          } else {
            await buttons.last().click({ timeout: 2000 });
            await buttons.first().click({ timeout: 2000 });
          }
          assert.equal(await results.evaluate(el => el.scrollTop), 0, "source scrolling should stay inside the source row");
          await firstJob.click({ timeout: 2000 });
        }
      });
    }
  } finally { await browser.close(); }
});
