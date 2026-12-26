import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../..", import.meta.url));
const { chromium, _electron } = createRequire(new URL("../../apps/web/package.json", import.meta.url))("playwright-core");
const args = ["--use-mock-keychain", "--password-store=basic", "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"];
const temp = await fs.realpath(os.tmpdir());

export async function until(check, reason, timeout = 15_000) {
  const end = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(70);
  } while (Date.now() < end);
  throw Error("Timed out: " + reason);
}

const createPrivateDir = async prefix => fs.realpath(await fs.mkdtemp(path.join(temp, prefix)));
const isolatedEnv = home => ({
  HOME: home, TMPDIR: temp, PATH: process.env.PATH, LANG: "zh_CN.UTF-8",
  BETTERME_AUTH_MODE: "local", NODE_ENV: "test",
});

function webApp(home, signal) {
  const child = fork(new URL("./agent-os-p0-web.mjs", import.meta.url), [], {
    cwd: root, execArgv: ["--import", "tsx"], env: { ...isolatedEnv(home), TMPDIR: home }, silent: true,
  });
  const exited = once(child, "exit");
  let diagnostic = "";
  child.stderr.on("data", data => diagnostic = (diagnostic + data.toString()).slice(-2_000));
  child.stdout.resume();
  const ready = Promise.race([
    once(child, "message", { signal }).then(([result]) => result.origin),
    exited.then(() => { throw Error("Isolated web runtime exited before startup. " + diagnostic); }),
  ]);
  return { ready, async close() {
    if (child.connected) child.disconnect();
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    try {
      const [code] = await exited;
      assert.equal(code, 0, "Isolated web services did not close cleanly");
    } finally { clearTimeout(timer); }
  } };
}

function validateOrigin(value) {
  const url = new URL(value);
  assert.equal(url.protocol, "http:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(+url.port > 1024 && ![5173, 5178, 5179, 11434, 11435].includes(+url.port));
  return url.origin;
}

export async function launchApplication({ bundle, provider, cleanup, report }) {
  const home = await createPrivateDir("betterme-agent-os-p0-");
  cleanup.push(() => fs.rm(home, { recursive: true, force: true }));
  let page, context, origin;
  if (!bundle) {
    const html = await fs.readFile(path.join(root, "apps/web/dist/index.html"));
    report.webIndexSha256 = createHash("sha256").update(html).digest("hex");
    const web = webApp(home, AbortSignal.timeout(90_000));
    cleanup.push(() => web.close());
    origin = validateOrigin(await web.ready);
    console.log("Web gateway and isolated services ready");
    const executablePath = [
      process.env.CHROME_PATH,
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    ].find(candidate => candidate && existsSync(candidate));
    const browser = await chromium.launch({ executablePath, headless: true, args, env: isolatedEnv(home) });
    cleanup.push(() => browser.close());
    context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1500, height: 1020 } });
    page = await context.newPage();
    report.browser = browser.version();
  } else {
    const profile = await createPrivateDir("betterme-desktop-smoke-");
    cleanup.push(() => fs.rm(profile, { recursive: true, force: true }));
    const executablePath = path.join(await fs.realpath(bundle), "Contents", "MacOS", "BetterMe");
    await fs.access(executablePath);
    const desktop = await _electron.launch({
      executablePath, env: isolatedEnv(home), timeout: 60_000,
      args: [...args, "--betterme-smoke-test", "--betterme-smoke-interactive", "--betterme-smoke-profile=" + profile],
    });
    const phases = async () => (await fs.readFile(path.join(profile, "smoke-phases.txt"), "utf8").catch(() => "")).trim().split("\n");
    cleanup.push(async () => {
      await desktop.close();
      report.packagedPhases = await phases();
      assert.ok(report.packagedPhases.includes("runtime-exited"), "Packaged runtime must exit with its owner");
    });
    await until(async () => {
      if (existsSync(path.join(profile, "smoke-error.txt"))) throw Error("Packaged smoke failed after " + (await phases()).at(-1));
      return (await phases()).includes("interactive-ready");
    }, "packaged isolated profile ready", 50_000);
    const smoke = JSON.parse(await fs.readFile(path.join(profile, "smoke-result.json"), "utf8"));
    assert.ok(smoke.rendererMounted && smoke.recruitmentReady);
    const appState = await desktop.evaluate(({ app, BrowserWindow }) => ({
      packaged: app.isPackaged, name: app.getName(), userData: app.getPath("userData"),
      windows: BrowserWindow.getAllWindows().map(w => ({ visible: w.isVisible(), focused: w.isFocused() })),
      version: app.getVersion(), electron: process.versions.electron,
    }));
    assert.equal(appState.packaged, true);
    assert.equal(appState.name, "BetterMe");
    assert.equal(appState.userData, profile);
    assert.deepEqual(appState.windows, [{ visible: false, focused: false }]);
    report.packagedVersion = appState.version;
    report.browser = "Electron " + appState.electron;
    page = await desktop.firstWindow();
    context = page.context();
    origin = validateOrigin(page.url());
    assert.equal(origin, validateOrigin(smoke.origin));
    assert.equal(appState.version, smoke.version);
    assert.ok(![32741, 32751, 32761].includes(+new URL(origin).port), "A production profile may not be used");
  }
  const allowed = new Set([origin, provider.origin]);
  provider.setBrowserOrigin(origin);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return allowed.has(url.origin) || url.protocol === "data:" || url.protocol === "blob:"
      ? route.continue() : route.abort();
  });
  await context.routeWebSocket("**/*", ws => ws.close());
  page.setDefaultTimeout(22_000);
  page.on("pageerror", error => report.pageErrors.push(error.name + " " + error.message.slice(0, 155)));
  const tasks = new Map();
  page.on("request", request => {
    const url = new URL(request.url());
    if (request.method() === "POST" && /^\/api\/v1\/agent\/tasks(\/|$)/.test(url.pathname)) {
      const [, task, action] = url.pathname.slice("/api/v1/agent/tasks".length).split("/");
      if (!task) {
        const payload = request.postDataJSON();
        (report.taskInputs ??= []).push({
          kind: payload.kind, location: payload.runtimeBinding?.location,
          contextKeys: Object.keys(payload.conversation?.context ?? {}),
        });
      }
      if (task && !tasks.has(task)) tasks.set(task, "T" + (tasks.size + 1));
      report.taskWrites.push(task ? tasks.get(task) + "/" + action : "create");
    }
  });
  if (!bundle) await page.goto(origin + "/?workspace=resume", { waitUntil: "domcontentloaded" });
  return page;
}
