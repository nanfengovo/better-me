// After a production build, run node apps/web/scripts/check-lazy-bundles.mjs [dist] [chromiumExecutable].
// The optional browser check also catches idle imports invisible to the static graph.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { parseAst } from "vite";

const dist = resolve(process.argv[2] ?? fileURLToPath(new URL("../dist", import.meta.url)));
const assets = join(dist, "assets");
const files = readdirSync(assets);
const chunk = (name) => {
  const file = files.find((item) => item.replace(/-[\w-]{8}\.js$/, "") === name);
  assert(file, "Missing independent chunk " + name);
  return file;
};

const metrics = new Map();
function closure(roots) {
  const result = new Set(roots);
  for (const file of result) {
    if (!metrics.has(file)) {
      const js = readFileSync(join(assets, file));
      // Top-level import declarations and re-exports only. Dynamic imports have
      // no top-level source and are costed when the user enters that feature.
      const dependencies = parseAst(js.toString()).body
        .filter((statement) => statement.source)
        .map((statement) => basename(statement.source.value));
      metrics.set(file, { dependencies, raw: js.byteLength, gzip: gzipSync(js).byteLength });
    }
    for (const dependency of metrics.get(file).dependencies) result.add(dependency);
  }
  return result;
}

const report = {};
function budget(label, group, maxRaw, maxGzip) {
  let raw = 0, gzip = 0;
  for (const file of group) {
    raw += metrics.get(file).raw;
    gzip += metrics.get(file).gzip;
  }
  report[label] = { files: group.size, raw, gzip };
  assert(raw <= maxRaw && gzip <= maxGzip, label + " over budget " + JSON.stringify(report[label]));
}

const html = readFileSync(join(dist, "index.html"), "utf8");
const scripts = [...html.matchAll(/<(?:script|link)\b[^>]+>/gi)]
  .filter(([tag]) => /^<script|rel=["']modulepreload["']/i.test(tag))
  .map(([tag]) => tag.match(/(?:src|href)=["']([^"']+\.js)["']/)?.[1])
  .filter(Boolean).map((url) => basename(url));
// Shared packages can also produce index-*.js. Only the HTML entry starts login.
const mainScript = html.match(/<script\b[^>]*\bsrc=["']([^"']+\.js)["']/i)?.[1];
assert(mainScript && /^index-[\w-]{8}\.js$/.test(basename(mainScript)), "Missing HTML entry");
const login = closure(scripts);
const workspace = closure([...login, chunk("App")]);
const importer = closure([chunk("ResumeImportModal")]);
const resume = closure([...workspace, chunk("ResumeStudioPane")]);
const agent = closure([...workspace, chunk("AgentWorkspace"), chunk("AgentTaskNavigation")]);
budget("login", login, 700_000, 210_000);
// Charge both routes for login and shared code, before counting feature-only loads.
budget("workspace", workspace, 2_250_000, 735_000);
budget("resume", resume, 2_650_000, 865_000);
budget("agent", agent, 3_200_000, 1_025_000);
assert(!login.has(chunk("App")));
assert(resume.has(chunk("fact-editor")));
assert(!resume.has(chunk("AgentWorkspace")));
assert(!agent.has(chunk("fact-editor")) && !agent.has(chunk("ResumeStudioPane")));
const deferred = ["AgentA2ui", "pdf-import", "vendor-pdfjs", "vendor-mammoth", "vendor-docx", "pdf-static-markup", "CesiumWidget", "vendor-maplibre", "vendor-three"];
for (const name of deferred) {
  const file = chunk(name);
  assert(!resume.has(file) && !agent.has(file) && !importer.has(file), "Eager asset " + name);
}
const tools = ["workspace-overlays", "AgentReaderTools", "BackgroundJobWatch", "CareerCoachWorkspace", "CareerTaskPanel", "MockInterviewPanel"];
for (const name of tools) {
  assert(!resume.has(chunk(name)) && !agent.has(chunk(name)), "Eager tool " + name);
}
assert(!files.some(file => file.startsWith("resume-theme-styles-")), "Individual theme loaders were merged");
const families = ["rendercv-themes", "jsonresume-themes", "jsonresume-community-themes", "jsonresume-extra-themes",
  "newfuture-theme", "billryan-theme", "best-resume-themes", "community-themes", "lppl-community-themes",
  "cc-community-themes", "deedy-theme", "rickosborne-theme"];
for (const theme of families) {
  const matches = files.filter(file => file.replace(/-[\w-]{8}\.js$/, "") === theme);
  assert(matches.length && matches.every(file => !resume.has(file)), "Missing or eager template family " + theme);
}
assert(!closure([chunk("vendor-docx")]).has(chunk("vendor-mammoth")));
assert(!closure([chunk("vendor-mammoth")]).has(chunk("vendor-docx")));
assert(closure([chunk("pdf-import")]).has(chunk("vendor-pdfjs")));
for (const scene of ["cesium-runtime", "cesium-scene"]) {
  const incremental = closure([chunk(scene)]);
  for (const file of workspace) incremental.delete(file);
  assert(incremental.has(chunk("CesiumWidget")));
  budget(scene, incremental, 4_000_000, 1_100_000);
}
for (const file of ["LICENSE.md", "ThirdParty.json", "ThirdParty.extra.json", "Assets/Textures/NaturalEarthII/tilemapresource.xml"]) {
  assert(existsSync(join(dist, "cesium", file)), "Missing offline asset " + file);
}
assert(readdirSync(join(dist, "cesium/Workers")).some((file) => file.endsWith(".js")));

if (process.argv[3]) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true, executablePath: process.argv[3] });
  try {
    const origin = "http://127.0.0.1:48191";
    for (const routeName of ["guest", "resume", "agent"]) {
      const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1512, height: 980 } });
      page.setDefaultTimeout(10_000);
      const requests = new Set(), duplicates = [], errors = [];
      const principal = routeName === "guest" ? null : {
        id: "11111111-1111-4111-a111-111111111111", username: "synthetic", displayName: "Bundle test",
      };
      page.on("pageerror", error => errors.push(error.message));
      await page.routeWebSocket("**/*", socket => socket.close());
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { principal, providers: [] } });
        const path = resolve(dist, url.pathname === "/" ? "index.html" : "." + url.pathname);
        if (!path.startsWith(dist + sep) || !existsSync(path)) return route.abort();
        if (path.endsWith(".js")) {
          const file = basename(path);
          if (requests.has(file)) duplicates.push(file);
          requests.add(file);
        }
        return route.fulfill({ path });
      });
      const isResume = routeName === "resume";
      await page.goto(origin + "/?workspace=" + (isResume ? "resume" : "agent"));
      await page.waitForSelector(!principal ? ".identity-screen" : isResume ? ".resume-workspace-body" : ".advisor-workspace");
      // Allow early idle imports while excluding the deliberate 15 s warmup.
      await page.waitForTimeout(2500);
      if (!principal) {
        assert.deepEqual(requests, login);
        report.guestScripts = requests.size;
      } else {
        for (const file of isResume ? resume : agent) assert(requests.has(file), "Missing route asset " + file);
        for (const name of [...deferred, ...tools, isResume ? "AgentWorkspace" : "ResumeStudioPane"]) {
          assert(!requests.has(chunk(name)), "Unexpected startup request " + name);
        }
        const loaded = closure(requests);
        assert.deepEqual(loaded, requests);
        if (isResume) {
          budget("resumeBrowser", loaded, 2_700_000, 880_000);
        } else {
          budget("agentBrowser", loaded, 3_200_000, 1_025_000);
          await page.locator(".advisor-tasks button").filter({ hasText: /学习提升|Learning/ }).click();
          await page.waitForSelector(".career-coach-shell .coach-tabs", { state: "attached" });
          assert(requests.has(chunk("CareerCoachWorkspace")));
          await page.locator(".advisor-navigation .advisor-back").click();
          await page.waitForSelector(".resume-workspace-body");
          assert(requests.has(chunk("fact-editor")));
        }
      }
      assert.deepEqual(errors, [], "Uncaught errors during " + routeName);
      assert.deepEqual(duplicates, [], "Duplicate script requests during " + routeName);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
console.log(JSON.stringify(report, null, 2));
