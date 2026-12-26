// Offline component replay only. The sole input is a previously accepted,
// synthetic plot. This cannot measure model delivery or full-app performance.
// Run node scripts/fixtures/cloud-linked-replay.mjs plot-web-<run-id>.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { root } from "./agent-os-p0-runtime.mjs";
import { cloudPlotPrompt, verifyPlotUI } from "./cloud-linked-visual.mjs";

const run = process.argv[2];
assert(/^plot-web-[a-zA-Z0-9]+$/.test(run));
const dir = path.join(root, "output/verification/cloud-linked");
const web = path.join(root, "apps/web");
const webRequire = createRequire(path.join(web, "package.json"));
const { chromium } = webRequire("playwright-core");
const { build } = createRequire(path.join(root, "apps/desktop/package.json"))("esbuild");
const original = JSON.parse(await fs.readFile(path.join(dir, run, "receipt.json"), "utf8"));
assert.equal(original.prompt, cloudPlotPrompt);
assert(original.complete && original.calls === 1 && original.tools === 0 && original.model === "gemini-4-neon-medium");
const [block] = original.assistant.adaptive;
assert(block?.type === "plot" && original.assistant.adaptive.length === 1);
const out = await fs.mkdtemp(path.join(dir, "offline-"));
const sha256 = input => createHash("sha256").update(input).digest("hex");
const row = { checks: [], assistant: { adaptive: [block] } };
const report = {
  source: run, offline: true, component: "AdaptivePlot", fullApp: false, calls: 0,
  blockSha256: sha256(JSON.stringify(block)), started: new Date().toISOString(), passed: false,
  errors: [], blocked: [], row,
};
console.log("Offline component replay", path.relative(root, out));
const app = [
  'import {createRoot} from "react-dom/client";',
  'import {AdaptivePlot} from "./src/components/AdaptivePlot";',
  'import {UiPreferencesProvider} from "./src/lib/ui-preferences";',
  'import {AdaptivePlotSchema} from "@better-me/agent-contracts";',
  'window.mountPlot = input => createRoot(document.getElementById("plot")).render(',
  '  <UiPreferencesProvider><AdaptivePlot block={AdaptivePlotSchema.parse(input)} isDark={false}/></UiPreferencesProvider>',
  ');',
].join("\n");
const html = [
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8">',
  '<link rel="stylesheet" href="/plot.css">',
  '<style>*{box-sizing:border-box}body{font:14px system-ui;margin:0}main{width:810px;max-width:100%;margin:20px auto}</style>',
  '<main><div id="plot" data-adaptive-type="plot" data-adaptive-status="committed"></div></main>',
  '<script type="module" src="/plot.js"></script></html>',
].join("\n");
let browser;
try {
  // Bundle only this component and its CSS in memory, with KaTeX fonts
  // inlined. No app build, Vite cache, gateway or model provider is needed.
  const { outputFiles } = await build({
    stdin: { contents: app, resolveDir: web, loader: "tsx" }, absWorkingDir: web, outfile: "plot.js",
    jsx: "automatic", bundle: true, platform: "browser", format: "esm", minify: true, write: false,
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env.BASE_URL": '"/"' },
  });
  const assets = { "/": { body: html, contentType: "text/html; charset=utf-8" } };
  for (const file of outputFiles) {
    const name = path.basename(file.path);
    assert(["plot.js", "plot.css"].includes(name));
    assets["/" + name] = { body: Buffer.from(file.contents), contentType: name.endsWith(".css") ? "text/css" : "text/javascript" };
  }
  report.assets = Object.fromEntries(outputFiles.map(f => [path.basename(f.path), sha256(f.contents)]));
  browser = await chromium.launch({ channel: "chrome", headless: true, args: [
    "--disable-background-networking", "--use-mock-keychain", "--password-store=basic", "--host-resolver-rules=MAP * ~NOTFOUND",
  ] });
  report.browser = browser.version();
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 1020 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", e => report.errors.push(e.message.slice(0, 200)));
  const origin = "http://127.0.0.1:17981";
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && assets[url.pathname]) return route.fulfill(assets[url.pathname]);
    report.blocked.push(url.origin);
    return route.abort();
  });
  await page.routeWebSocket("**/*", socket => socket.close());
  await page.goto(origin);
  await page.evaluate(data => window.mountPlot(data), block);
  await page.locator("[data-plot-path]").waitFor();
  await page.evaluate(() => document.fonts.ready);
  const snapshot = name => page.screenshot({ path: path.join(out, name + ".png"), animations: "disabled" });
  await verifyPlotUI({ page, row, answer: page.locator("main"), snapshot });
  report.passed = !report.errors.length && !report.blocked.length && row.checks.every(c => c.pass);
} catch (e) {
  report.error = String(e.message).slice(0, 350);
  console.error(report.error);
} finally {
  await browser?.close();
  report.finished = new Date().toISOString();
  await fs.writeFile(path.join(out, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  console.log({ passed: report.passed, checks: row.checks.length, failed: row.checks.filter(c => !c.pass).map(c => c.name), errors: report.errors });
  if (!report.passed) process.exitCode = 1;
}
