import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright-core";
import { WORKSPACE_THEME_IDS, workspaceThemeVariables } from "../src/themes/workspace-theme.ts";

function readStyles(url: URL): string {
  return readFileSync(url, "utf8").replace(/@import\s+["'](.+?)["'];/g, (_, file: string) => readStyles(new URL(file, url)));
}

test("map chrome follows all workspace palettes independently of globe distance and basemap brightness", { timeout: 60_000 }, async t => {
  const browser = await chromium.launch({ headless: true, channel: process.platform === "win32" ? "msedge" : "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const atlas = new URL("../src/components/atlas/", import.meta.url);
  const css = ["../../../node_modules/maplibre-gl/dist/maplibre-gl.css", "../../themes/workspace-theme.css", "atlas.css", "atlas-experience.css", "atlas-spatial-craft.css",
    "distribution.css", "map3d/map3d.css", "map-focus.css", "map-interactions.css", "svg-overview.css",
    "prototypes/maplibre/landmark-tour.css", "prototypes/maplibre/street-explorer.css"].map(file => readStyles(new URL(file, atlas)));
  await page.setContent(`<style>${css.join("\n")}*{transition:none!important;animation:none!important}</style>
    <main class="studio-app"><div class="atlas-workspace atlas-experience atlas-command-center" data-pane-layout="wide">
    <div class="atlas-map-card"><div class="atlas-scene"><div class="atlas-map-viewport" data-atlas-renderer="viewport">
      <div class="atlas-scene-sourcebar"><details class="atlas-scene-options"><summary>Layers</summary></details></div>
      <dialog open class="atlas-scene-config"><p class="atlas-scene-coverage-note">Coverage</p></dialog>
      <div class="atlas-scene-stage"><div data-atlas-renderer="maplibre">
        <div class="atlas-map-zoom-hud" data-orbit="true"><button class="atlas-zoom-pitch-btn atlas-fit-building">Fit</button></div>
        <div class="atlas-map-pick-menu"><div class="atlas-map-pick-menu-heading"><small>Location</small></div></div>
        <div class="atlas-map-geolocate-bar"><div class="atlas-user-location-notice is-picking">Pick</div></div>
        <div class="atlas-map-notices"><details class="atlas-focus-card"><summary>Office</summary></details></div>
        <div class="maplibregl-ctrl-group"><button><span class="maplibregl-ctrl-icon"></span></button></div>
        <div class="atlas-street-scene"><div class="atlas-street-top"><button>Exit</button></div></div>
        <div class="atlas-tour-controls"><button><span>Tour</span></button></div>
      </div></div></div>
      <div class="atlas-map-viewport" data-atlas-renderer="viewport"><div class="atlas-cesium"><button class="atlas-earth-city"></button><button class="atlas-earth-city is-selected"></button></div></div>
      <div class="atlas-map-viewport" data-atlas-renderer="viewport"><div class="atlas-svg-overview"><button data-atlas-pin="cluster">2</button></div></div>
    </div></div></div></main>`);
  const checks = [
    [".atlas-scene-sourcebar", "background-color", "surface"], [".atlas-scene-options summary", "color", "text"],
    [".atlas-scene-coverage-note", "color", "warning"], [".atlas-map-zoom-hud", "background-color", "surface"],
    [".atlas-fit-building", "color", "accent"], [".atlas-map-pick-menu", "background-color", "surface"],
    [".atlas-map-pick-menu-heading small", "color", "text-secondary"], [".atlas-focus-card", "color", "text"],
    [".atlas-user-location-notice", "color", "info"], [".maplibregl-ctrl-group", "background-color", "surface"],
    [".atlas-street-top button", "background-color", "surface"], [".atlas-tour-controls span", "color", "accent"],
    [".atlas-earth-city", "color", "accent"], [".atlas-earth-city.is-selected", "color", "on-action"],
    [".atlas-earth-city.is-selected", "background-color", "action"], [".atlas-svg-overview", "background-color", "canvas"],
    ["[data-atlas-pin]", "color", "on-action"], [".atlas-earth-city", "-webkit-text-stroke-color", "surface", "::after"],
  ];
  for (const id of WORKSPACE_THEME_IDS) for (const appearance of ["light", "dark"] as const) {
    const vars = workspaceThemeVariables(id, appearance);
    const colors = Object.fromEntries(Object.entries(vars).filter(([, value]) => /^#[a-f\d]{6}$/i.test(value)).map(([name, value]) => {
      const channels = [1, 3, 5].map(index => Number.parseInt(value.slice(index, index + 2), 16));
      return [name, `rgb(${channels.join(", ")})`];
    }));
    for (const basemap of ["light", "dark"]) {
      const failures = await page.evaluate(({ id, appearance, basemap, vars, colors, checks }) => {
        const root = document.documentElement;
        root.dataset.theme = appearance;
        root.dataset.workspaceTheme = id;
        for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value);
        for (const node of document.querySelectorAll(".atlas-map-viewport,.atlas-map-card")) {
          node.classList.toggle("light", appearance === "light");
          node.classList.toggle("dark", appearance === "dark");
        }
        const map = document.querySelector<HTMLElement>('[data-atlas-renderer="maplibre"]')!;
        map.dataset.surfaceTheme = basemap;
        for (const node of map.querySelectorAll(".atlas-map-zoom-hud,.atlas-map-pick-menu,.atlas-map-geolocate-bar")) node.classList.toggle("light", basemap === "light");
        return ["true", "false"].flatMap(orbit => {
          map.querySelector<HTMLElement>(".atlas-map-zoom-hud")!.dataset.orbit = orbit;
          return checks.flatMap(([selector, prop, token, pseudo]) => {
            const expected = colors["--workspace-" + token];
            const actual = getComputedStyle(document.querySelector(selector!)!, pseudo).getPropertyValue(prop!);
            return expected === actual ? [] : [{ selector, prop, expected, actual, orbit }];
          });
        });
      }, { id, appearance, basemap, vars, colors, checks });
      assert.deepEqual(failures, [], `${id}/${appearance} with ${basemap} basemap`);
    }
  }
});
