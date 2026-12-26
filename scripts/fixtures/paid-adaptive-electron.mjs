import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { until } from "./agent-os-p0-runtime.mjs";

const { _electron } = createRequire(new URL("../../apps/web/package.json", import.meta.url))("playwright-core");

// Reuse only the existing BetterMe ACP login. Both the desktop and the Web
// test launch the Host with an otherwise empty, per-run home.
export async function prepareAcpHome(home) {
  assert.equal(process.platform, "darwin");
  assert.match(path.basename(home), /^betterme-(?:qa|agent-os-p0)-[a-zA-Z0-9]+$/);
  assert.equal(path.dirname(await fs.realpath(home)), await fs.realpath(os.tmpdir()));
  const bin = path.join(home, ".local", "bin");
  await fs.mkdir(bin, { recursive: true, mode: 0o700 });
  const loginHome = os.homedir();
  const scopes = (await fs.readdir(path.join(loginHome, ".gemini"))).filter(v => /^betterme-acp-[a-f0-9]{12}$/.test(v));
  assert.equal(scopes.length, 1, "Expected one existing BetterMe Antigravity login");
  const executable = await fs.realpath(path.join(loginHome, ".local/bin/agy"));
  await fs.writeFile(path.join(home, "run.json"), JSON.stringify({ loginHome, scope: scopes[0], executable }), { mode: 0o600, flag: "wx" });
  const literal = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const guard = fileURLToPath(new URL("./paid-adaptive-acp.mjs", import.meta.url));
  await fs.writeFile(path.join(bin, "agy"), "#!/bin/sh\nexec " + literal(process.execPath) + " " + literal(guard) + ' "$@"\n', { mode: 0o700, flag: "wx" });
  const permit = async (prompt, mark, history, exactPlot = false) =>
    fs.writeFile(path.join(home, "permit.json"), JSON.stringify({ prompt, mark, history, exactPlot }), { mode: 0o600, flag: "wx" });
  const blocked = async () => (await fs.readFile(path.join(home, "blocked"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  return { bin, permit, blocked };
}

export async function launchPaid({ bundle, report, cleanup, audio }) {
  assert.equal(process.platform, "darwin");
  const temp = await fs.realpath(os.tmpdir());
  const home = await fs.mkdtemp(path.join(temp, "betterme-qa-"));
  const profile = await fs.mkdtemp(path.join(temp, "betterme-desktop-smoke-"));
  cleanup.push(async () => {
    for (const dir of [home, profile]) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });
  const { bin, permit, blocked } = await prepareAcpHome(home);
  cleanup.push(async () => { report.guard = await blocked(); });
  const env = {
    HOME: home, USERPROFILE: home, TMPDIR: temp, TEMP: temp, TMP: temp, LANG: "zh_CN.UTF-8", PATH: bin + ":/usr/bin:/bin:/usr/sbin:/sbin",
    BETTERME_AUTH_MODE: "local", NODE_ENV: "test"
  };
  const executablePath = await fs.realpath(path.join(bundle, "Contents/MacOS/BetterMe"));
  if (audio) {
    // Chromium's media capture service also reads this switch in a child
    // process. Keep its input local to this profile, with a short ASCII path.
    const wav = path.join(home, "microphone.wav");
    await fs.copyFile(audio, wav);
    assert.equal(createHash("sha256").update(await fs.readFile(wav)).digest("hex"), report.audio.sha256);
    audio = wav;
  }
  const asar = path.join(bundle, "Contents/Resources/app.asar");
  report.asarSha256 = createHash("sha256").update(await fs.readFile(asar)).digest("hex");
  const desktop = await _electron.launch({
    executablePath, env, timeout: 60000, args: [
      "-ApplePersistenceIgnoreState", "YES", "-NSQuitAlwaysKeepsWindows", "NO",
      "--use-mock-keychain", "--password-store=basic", "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--betterme-smoke-test", "--betterme-smoke-interactive", "--betterme-smoke-profile=" + profile,
      "--use-fake-device-for-media-stream", ...(audio ? ["--use-file-for-fake-audio-capture=" + audio] : [])]
  });
  const phases = async () => (await fs.readFile(path.join(profile, "smoke-phases.txt"), "utf8").catch(() => "")).trim().split("\n");
  cleanup.push(async () => { await desktop.close(); report.phases = await phases(); assert(report.phases.includes("runtime-exited")); });
  await until(async () => (await phases()).includes("interactive-ready"), "isolated installed desktop", 60000);
  const info = await desktop.evaluate(({ app, BrowserWindow }) => ({
    packaged: app.isPackaged, name: app.getName(), userData: app.getPath("userData"), version: app.getVersion(),
    windows: BrowserWindow.getAllWindows().map(w => [w.isVisible(), w.isFocused()]), electron: process.versions.electron
  }));
  assert(info.packaged && info.name === "BetterMe"); assert.deepEqual(info.windows, [[false, false]]); assert.equal(await fs.realpath(info.userData), profile);
  report.version = info.version; report.electron = info.electron;
  const page = await desktop.firstWindow();
  const origin = new URL(page.url()).origin;
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && ![32741, 32751, 32761].includes(Number(new URL(origin).port)));
  const smoke = JSON.parse(await fs.readFile(path.join(profile, "smoke-result.json"), "utf8"));
  assert.equal(origin, smoke.origin); assert(smoke.rendererMounted);
  const context = page.context();
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === origin || ["blob:", "data:"].includes(url.protocol) ? route.continue() : route.abort();
  });
  await context.routeWebSocket("**/*", ws => ws.close());
  page.setDefaultTimeout(16000);
  page.on("pageerror", error => report.pageErrors.push(error.name));
  const handle = await desktop.browserWindow(page);
  let foreground = false;
  if (audio) {
    const verified = await desktop.evaluate(({ app }, file) =>
      app.commandLine.hasSwitch("use-fake-device-for-media-stream") &&
      app.commandLine.getSwitchValue("use-file-for-fake-audio-capture") === file &&
      !app.commandLine.hasSwitch("use-fake-ui-for-media-stream"), audio);
    assert(verified, "No capture without a synthetic device and WAV");
    report.virtualInput = verified;
    report.audio.mutedByLaunch = await desktop.evaluate(({ app }) => app.commandLine.hasSwitch("mute-audio"));
    report.audio.webContentsMuted = await handle.evaluate(win => win.webContents.isAudioMuted());
  }
  const showForVoice = async () => {
    assert(audio && report.virtualInput);
    // Desktop mic permission requires the actual focused main window.
    // Change only the QA app's foreground policy. Leave IPC/permissions intact.
    await desktop.evaluate(({ app }) => app.setActivationPolicy("accessory"));
    await handle.evaluate(win => { win.show(); win.focus(); });
    await desktop.evaluate(({ app }) => app.focus({ steal: true }));
    await until(() => handle.evaluate(win => win.isVisible() && win.isFocused()), "voice window foreground");
    foreground = true;
  };
  const hideAfterVoice = async () => {
    await handle.evaluate(win => win.hide());
    await desktop.evaluate(({ app }) => app.setActivationPolicy("prohibited"));
    foreground = false;
  };
  const snapshot = async file => {
    if (await page.locator('input[type="password"]:visible').count()) return;
    const encoded = await handle.evaluate(async (win, voice) => {
      if (!voice && (win.isVisible() || win.isFocused())) throw Error("visible window");
      return (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64");
    }, foreground);
    await fs.writeFile(file, Buffer.from(encoded, "base64"), { mode: 0o600 });
  };
  return { page, snapshot, permit, showForVoice, hideAfterVoice };
}
