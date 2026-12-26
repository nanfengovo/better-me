import { mkdtemp, readFile, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { macBuildID, maintainBackups } from "./app-backups.mjs";
import { afterLocalBuild } from "./local-retention.mjs";
import { withDistributionLock } from "./distribute.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const qaEdition = process.argv.includes("--qa-edition");
const product = qaEdition ? "BetterMe QA" : "BetterMe";
const output = path.join(root, qaEdition ? "output/desktop/qa/standard"
  : process.argv.includes("--local-agent-art") ? "output/agent-speed/desktop" : "release", `${process.platform}-${process.arch}`);
const macApp = process.argv.includes("--installed") ? path.resolve(root, "../BetterMe.app")
  : path.join(output, process.arch === "arm64" ? "mac-arm64" : "mac", product + ".app");
const executable = process.platform === "darwin" ? path.join(macApp, "Contents/MacOS", product)
  : process.platform === "win32" ? path.join(output, "win-unpacked", product + ".exe") : path.join(output, "linux-unpacked/betterme");
await stat(executable);
const archive = process.platform === "darwin" && !process.env.CI && !qaEdition &&
  !["--mirror-preflight", "--qa", "--dev", "--background"].some(flag => process.argv.includes(flag));
const buildID = archive ? macBuildID(macApp) : undefined;
const profile = await realpath(await mkdtemp(path.join(tmpdir(), "betterme-desktop-smoke-")));
const env = { ...process.env };
for (const key of Object.keys(env)) if (["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NODE_PATH"].includes(key.toUpperCase())) delete env[key];
const smokeArgs = ["--betterme-smoke-test", `--betterme-smoke-profile=${profile}`];
// A crashed previous build can trigger AppKit's restore dialog before Electron
// becomes ready. This isolated launch must never reopen personal windows.
if (process.platform === "darwin") smokeArgs.unshift("-ApplePersistenceIgnoreState", "YES", "-NSQuitAlwaysKeepsWindows", "NO");
if (process.argv.includes("--mirror-preflight")) smokeArgs.push("--mirror-preflight");
if (process.argv.includes("--background")) smokeArgs.push("--betterme-smoke-background");
const child = spawn(executable, smokeArgs, { cwd: profile, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
let outputText = "";
async function diagnostics() {
  const phases = await readFile(path.join(profile, "smoke-phases.txt"), "utf8").catch(() => "No startup phases recorded.");
  const error = await readFile(path.join(profile, "smoke-error.txt"), "utf8").catch(() => "No startup error recorded.");
  return `Isolated profile: ${profile}\n${phases}\n${error}\n${outputText}`;
}
child.stdout.on("data", data => { outputText = (outputText + data).slice(-12000); });
child.stderr.on("data", data => { outputText = (outputText + data).slice(-12000); });
const result = await new Promise((accept, reject) => {
  const timeout = setTimeout(() => { child.kill("SIGKILL"); void diagnostics().then(details => reject(new Error("Packaged smoke timed out. " + details))); }, 90_000);
  child.once("error", error => { clearTimeout(timeout); reject(error); });
  child.once("close", (code, signal) => { clearTimeout(timeout); accept({ code, signal }); });
});
let report;
try { report = JSON.parse(await readFile(path.join(profile, "smoke-result.json"), "utf8")); }
catch {
  throw new Error("No smoke result.\n" + await diagnostics());
}
assert.equal(result.code, 0, outputText); assert.equal(result.signal, null);
assert.equal(report.rendererMounted, true); assert.equal(report.recruitmentReady, true); assert.equal(report.platform, process.platform); assert.equal(report.arch, process.arch);
if (process.argv.includes("--background")) assert.equal(report.backgroundRoundTrip, true);
assert.ok(Number(report.node.split(".")[0]) >= 24, "The bundled runtime must support node:sqlite.");
assert.throws(() => process.kill(report.runtimePid, 0), "Owned runtime must exit with its application.");
await assert.rejects(fetch(report.origin + "/healthz", { signal: AbortSignal.timeout(1000) }), "No owned HTTP listener may survive exit.");
if (report.mirror) {
  // The signing identity and responsible process for a normal Finder launch
  // can differ from a command-line smoke run. This probe does not read a frame.
  report.mirror.permissionScope = "isolated-smoke-process";
  report.mirror.liveCaptureVerified = false;
  console.warn("镜像权限仅为隔离进程预检结果。请以正式工作台实际连接和画面回读为准。");
}
if (archive) {
  const backups = await withDistributionLock(path.join(root, "output/.desktop-distribution"), async () => {
    const result = await maintainBackups(root, { app: macApp, id: buildID }, { apply: true });
    await afterLocalBuild(root);
    return result;
  });
  console.error("Verified BetterMe backup retention", { kept: backups.kept.length, removed: backups.removed.length, skipped: backups.skipped.length });
}
console.log(JSON.stringify({ ...report, runtimePid: "exited", origin: "closed", profile, result }, null, 2));
