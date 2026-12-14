import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { compareMacMirrorIdentity, mirrorHelper, withDistributionLock } from "./distribute.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const installed = path.resolve(root, "../BetterMe.app");
const bundleId = "io.github.nanfengovo.betterme";
const panes = { screenRecording: "ScreenCapture", accessibility: "Accessibility" };
const labels = { screenRecording: "录屏与系统录音", accessibility: "辅助功能" };

function command(binary, args) {
  return execFileSync(binary, args, { timeout: 30_000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function identity(target) {
  // codesign writes display information to stderr even on success.
  const result = spawnSync("/usr/bin/codesign", ["-dv", "--verbose=4", target], { encoding: "utf8", timeout: 5000 });
  const hash = /^CDHash=([a-f0-9]{40})$/m.exec(result.stderr)?.[1];
  if (result.status !== 0 || !hash) throw new Error("无法核实 BetterMe 的代码签名。");
  return hash;
}

export function readInstallation(app, expectedId = bundleId) {
  const plist = path.join(app, "Contents/Info.plist");
  const metadata = JSON.parse(command("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist]));
  if (metadata.CFBundleIdentifier !== expectedId || metadata.CFBundleExecutable !== "BetterMe") {
    throw new Error("当前安装目录中的应用身份与 BetterMe 不符。");
  }
  const executable = path.join(app, "Contents/MacOS/BetterMe");
  const assistant = path.join(app, mirrorHelper);
  command("/usr/bin/codesign", ["--verify", "--strict", app]);
  command("/usr/bin/codesign", ["--verify", "--strict", assistant]);
  const appHash = identity(app);
  const helperHash = identity(assistant);
  const processes = command("/bin/ps", ["-axo", "pid=,comm="]).split("\n");
  for (const line of processes) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (!match || (match[2] !== executable && match[2] !== assistant)) continue;
    if (identity("+" + match[1]) !== (match[2] === executable ? appHash : helperHash)) {
      throw new Error("运行中的 BetterMe 与安装包签名不一致。请先保存工作并重新打开应用。");
    }
  }
  return { app, executable, appHash, helperHash, headless: metadata.BetterMeMirrorPermissionProbe === "1" };
}

export async function runProbe(build, repair, allowWindow) {
  const { app, executable, headless } = build;
  if (!headless && !allowWindow) return { state: "legacy" };
  const profile = await realpath(await mkdtemp(path.join(tmpdir(), "betterme-desktop-smoke-")));
  const mode = repair ? "repair" : "check";
  const args = ["-gj", "-n", "-W", app, "--args", "--betterme-smoke-test",
    "--betterme-smoke-profile=" + profile, headless ? "--mirror-permissions=" + mode : "--mirror-preflight"];
  // Launch via macOS. A process started from the terminal can inherit its permissions.
  try {
    await promisify(execFile)("/usr/bin/open", args, { timeout: repair && headless ? 160_000 : 60_000 });
    const name = headless ? "mirror-permissions.json" : "smoke-result.json";
    const report = JSON.parse(await readFile(path.join(profile, name), "utf8"));
    if (headless ? report.executable !== executable : report.mirror?.helperReady !== true) {
      throw new Error("安装版助手未能完成检查。");
    }
    const permissions = headless ? report.permissions : report.mirror.permissions;
    const keys = Object.keys(panes);
    if (!keys.every(key => ["granted", "denied"].includes(permissions?.[key]))) {
      throw new Error("系统权限状态未知，请在工作台使用 F8 检查。");
    }
    const missing = keys.filter(key => permissions[key] === "denied");
    return { state: missing.length ? "needs-consent" : "ready", missing, permissions };
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

// An explicit rebind can clear *only* a permission currently refused to this
// bundle. macOS still decides whether to approve the subsequent request.
export function resetDeniedPermissions(report, run = command) {
  if (report.state !== "needs-consent" ||
      !Object.keys(panes).every(key => ["granted", "denied"].includes(report.permissions?.[key]))) return;
  for (const [key, service] of Object.entries(panes)) {
    if (report.permissions[key] === "denied") run("/usr/bin/tccutil", ["reset", service, bundleId]);
  }
}

function assertUnchanged(build) {
  const current = readInstallation(installed);
  if (current.appHash !== build.appHash || current.helperHash !== build.helperHash) {
    throw new Error("检查时安装版发生变化，本次结果已作废。");
  }
}

async function main(options) {
  if (process.platform !== "darwin") throw new Error("此命令仅适用于 macOS。");
  if (await realpath(installed) !== installed) throw new Error("请使用项目旁的实际 BetterMe.app 目录。");
  const build = readInstallation(installed);
  console.log("BetterMe 安装版", build.appHash.slice(0, 8), "镜像助手", build.helperHash.slice(0, 8));
  if (options.candidate) {
    const comparison = compareMacMirrorIdentity(installed, path.resolve(options.candidate));
    console.log("更新前签名检查", comparison);
    if (Object.values(comparison).some(value => value !== "compatible")) {
      throw new Error("更新包可能使原许可失效。请保留当前安装版，用独立 QA 包验证，或用同一签名身份重新打包。");
    }
    return;
  }
  let report = await runProbe(build, options.repair, options["allow-window"]);
  if (report.state === "legacy") {
    console.warn("当前版仅支持带窗口预检。允许短暂显示测试窗口时加 --allow-window，或在工作台用 F8 验证。");
    process.exitCode = 3;
    return;
  }
  assertUnchanged(build);
  if (options.rebind && report.state === "needs-consent") {
    resetDeniedPermissions(report);
    if (build.headless) {
      report = await runProbe(build, true, false);
      assertUnchanged(build);
    }
  }
  console.log(JSON.stringify({ permissions: report.permissions, liveCaptureVerified: false }));
  if (report.state === "ready") {
    console.log("两项许可预检通过。若工作台仍提示授权，请断开旧镜像并重新连接。");
    return;
  }
  console.warn("需要本人确认的许可", report.missing.map(key => labels[key]).join("、"));
  if ((options.repair || options.rebind) && !build.headless) {
    command("/usr/bin/open", ["-R", installed]);
    command("/usr/bin/open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_" + panes[report.missing[0]]]);
    console.warn("已定位当前安装版。完成系统确认后重新运行命令复查。");
  } else if (!options.repair && !options.rebind) {
    console.warn("加 --repair 可请求缺失的系统许可。");
  }
  process.exitCode = 2;
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2).filter(arg => arg !== "--"),
      options: {
        repair: { type: "boolean" }, rebind: { type: "boolean" }, "allow-window": { type: "boolean" },
        candidate: { type: "string" }, help: { type: "boolean" },
      },
    });
    if (values.help) {
      console.log([
        "pnpm desktop:permissions  后台核对当前安装版、运行进程和两项镜像权限",
        "  --repair           只请求缺少的权限，等待本人确认，最多两分钟后结束复查",
        "  --rebind           仅当系统开关已开但预检拒绝时，重置 BetterMe 对应的拒绝项并重新请求",
        "  --allow-window     兼容旧版，允许短暂打开测试窗口。旧版授权后需再次运行检查",
        "  --candidate 路径   单独比对更新包签名要求，主程序或助手不兼容时返回失败",
      ].join("\n"));
      process.exit(0);
    }
    if (values.repair && values.rebind) throw new Error("请选择 --repair 或 --rebind。");
    if (values.candidate !== undefined && (!values.candidate || values.repair || values.rebind || values["allow-window"])) {
      throw new Error("--candidate 仅用于独立核对更新包签名，请提供应用路径。");
    }
    await withDistributionLock(path.join(root, "output/.desktop-distribution"), () => main(values));
  } catch (error) {
    console.error(error.code === "ELOCKED" ? "正在打包或检查权限，请稍后再试。" : error.message);
    process.exitCode = 1;
  }
}
