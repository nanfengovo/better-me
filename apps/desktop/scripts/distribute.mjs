import { constants } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { afterLocalBuild, markStage } from "./local-retention.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const desktop = path.join(root, "apps/desktop");
const require = createRequire(path.join(desktop, "package.json"));
export const mirrorHelper = "Contents/Resources/app.asar.unpacked/dist/native/iphone-mirror-helper";

// Check the old designated requirement against the actual candidate, including
// certificate renewal. Matching bundle IDs alone cannot predict permission reuse.
export function compareMacMirrorIdentity(installed, candidate, run = spawnSync) {
  function compare(component) {
    const previous = path.join(installed, component);
    const next = path.join(candidate, component);
    const codesign = (...args) => run("/usr/bin/codesign", args, { encoding: "utf8", timeout: 15_000 });
    const info = codesign("-d", "-r-", previous);
    if (info.status !== 0) return "unknown";
    const output = [info.stdout, info.stderr].join("\n");
    const rule = output.match(/^(?:#\s*)?designated => (.+)$/m)?.[1]?.trim();
    if (!rule || codesign("--verify", "--strict", previous).status !== 0 ||
        codesign("--verify", "--strict", next).status !== 0) return "unknown";
    const check = codesign("--verify", "--strict", "-R=" + rule, next);
    if (check.error || check.status === null) return "unknown";
    return check.status === 0 ? "compatible" : "changed";
  }
  return { app: compare(""), helper: compare(mirrorHelper) };
}

// Use the exact SHA-1 fingerprint printed by security find-identity -v -p codesigning.
// An omitted variable preserves the existing local/CI ad-hoc build.
export function distributionPlan(config, args, platform, arch, identity, run = execFileSync) {
  const variants = args.filter(arg => arg === "--dev" || arg === "--qa");
  if (variants.length > 1 || (variants.length && !args.includes("--dir"))) {
    throw new Error("Choose one local variant with --dir --dev or --dir --qa.");
  }
  const variant = variants[0]?.slice(2);
  const art = args.includes("--local-agent-art");
  const directory = variant
    ? path.join("output", "desktop", variant, art ? "local-agent-art" : "standard")
    : art ? "output/agent-speed/desktop" : "release";
  const output = path.join(root, directory, `${platform}-${arch}`);
  const productName = variant ? `${config.productName} ${variant === "qa" ? "QA" : "Dev"}` : config.productName;
  const appId = variant ? `${config.appId}.${variant}` : config.appId;
  const options = { ...config, productName, appId };
  if (variant) options.extraMetadata = { ...config.extraMetadata, productName };
  if (identity === undefined) return { options, output };
  const hash = identity.trim().toUpperCase();
  if (platform !== "darwin" || !/^[0-9A-F]{40}$/.test(hash)) {
    throw new Error("BETTERME_MAC_SIGN_IDENTITY must be a macOS keychain certificate fingerprint.");
  }
  const entries = run("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" });
  const certificate = entries.split(/\r?\n/).map(line => line.match(/^\s*\d+\)\s+([\da-f]{40})\s+"([^"]+)"/i))
    .find(match => match?.[1].toUpperCase() === hash)?.[2];
  if (!certificate) throw new Error("The selected macOS signing identity is unavailable in the local keychain.");
  const development = /^(Apple Development|Mac Developer):/.test(certificate);
  if (development && !variant) throw new Error("Use --dir --dev or --dir --qa for a development certificate.");
  options.forceCodeSigning = true;
  options.mac = { ...config.mac, identity: hash, type: development ? "development" : "distribution",
    binaries: [...(config.mac.binaries ?? []), mirrorHelper], notarize: false };
  let verified = false;
  options.afterSign = async ({ appOutDir }) => {
    const app = path.join(appOutDir, productName + ".app");
    const requirement = `-R=certificate leaf = H"${hash}"`;
    for (const target of [app, path.join(app, mirrorHelper)]) {
      run("/usr/bin/codesign", ["--verify", "--strict", requirement, target], { stdio: "inherit" });
    }
    verified = true;
  };
  return { options, output, assertSigned() {
    if (!verified) throw new Error("macOS signing was requested but the app and mirror helper were not verified.");
  } };
}

export async function withDistributionLock(directory, distribute) {
  // pnpm deploy also mutates shared workspace state, even for different artifacts.
  const workspaceRequire = createRequire(path.join(root, "apps/agent-host/package.json"));
  const { lock } = workspaceRequire("proper-lockfile");
  await mkdir(directory, { recursive: true });
  const release = await lock(directory, { stale: 30 * 60_000, update: 10_000, retries: 0 });
  try { return await distribute(); }
  finally { await release(); }
}

if (import.meta.main) await withDistributionLock(path.join(root, "output/.desktop-distribution"), distribute);

async function distribute() {
const { build, Platform, Arch } = require("electron-builder");
const pkg = JSON.parse(await readFile(path.join(desktop, "package.json"), "utf8"));
const rootPkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
if (pkg.version !== rootPkg.version) throw new Error("Desktop and repository versions differ.");
const args = process.argv.slice(2).filter(arg => arg !== "--");
const localAgentArt = args.includes("--local-agent-art");
if (args.some(arg => !["--dir", "--x64", "--arm64", "--local-agent-art", "--dev", "--qa"].includes(arg))) throw new Error("Usage: pnpm desktop:dist [--dir] [--x64|--arm64] [--local-agent-art] [--dev|--qa]; build on each target OS.");
if (localAgentArt && !args.includes("--dir")) throw new Error("Use --dir for a local Agent artwork application.");
const arch = args.includes("--x64") ? "x64" : args.includes("--arm64") ? "arm64" : process.arch;
if (arch !== process.arch) throw new Error("Use a native runner for each architecture; cross-built native dependencies are not release-validated.");
if (!["darwin", "win32", "linux"].includes(process.platform)) throw new Error("Unsupported desktop platform.");
const { options: config, output, assertSigned } = distributionPlan(
  JSON.parse(await readFile(path.join(desktop, "electron-builder.json"), "utf8")),
  args, process.platform, arch, process.env.BETTERME_MAC_SIGN_IDENTITY,
);
for (const key of ["CSC_LINK", "CSC_KEY_PASSWORD", "WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD", "CSC_NAME", "CSC_KEYCHAIN"]) delete process.env[key];
process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
if (config.forceCodeSigning) await stat(path.join(desktop, "dist/native/iphone-mirror-helper"));
for (const file of ["dist/main/index.cjs", "dist/preload/index.cjs", "dist/runtime/server.mjs", "dist/runtime/application-runtime-worker.js", "resources/icon.png"]) await stat(path.join(desktop, file));
if (process.platform === "darwin" && !(await readFile(path.join(desktop, "dist/main/index.cjs"), "utf8")).includes("mirror-permissions.json")) {
  throw new Error("桌面主程序缺少后台权限检查入口，请先执行 pnpm desktop:build。");
}
await stat(path.join(root, "apps/web/dist/index.html"));
const localPack = path.join(root, "output/agent-speed/pack");
if (localAgentArt) await stat(path.join(localPack, "credits.json"));
const stage = await mkdtemp(path.join(tmpdir(), "betterme-distribution-"));
const appDir = path.join(stage, "app"), runtime = path.join(stage, "runtime");
try {
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("Run this script using pnpm desktop:dist.");
function command(executable, argv) {
  const result = spawnSync(executable, argv, { cwd: root, stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Distribution step failed (${result.status}).`);
}
// An isolated production dependency tree; no credentials, developer profile,
// .env, source checkout or real career data is added to the application.
command(process.execPath, [pnpm, "--filter", "@better-me/desktop", "deploy", "--prod", "--legacy", "--virtual-store-dir", path.join(appDir, "node_modules/.pnpm"), appDir]);
// pnpm 11 legacy deploy records its production-only settings in the source
// workspace state. Restore the existing frozen development tree offline so the
// next command does not try to purge/reinstall it as a production workspace.
command(process.execPath, [pnpm, "install", "--offline", "--frozen-lockfile"]);
// Legacy deploy hard-links workspace sources and dist files. A concurrent build
// can change their byte lengths between ASAR indexing and writing the payload.
// Keep the deployed path so pnpm's absolute links still resolve inside the copy.
const linked = path.join(stage, "linked");
await rename(appDir, linked);
await cp(linked, appDir, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
await mkdir(runtime, { recursive: true });
await cp(path.join(root, "apps/web/dist"), path.join(runtime, "web"), { recursive: true });
if (localAgentArt) {
  const local = path.join(runtime, "web/agent-characters/local");
  await cp(localPack, path.join(local, "agent-speed"), { recursive: true });
  const sample = path.join(root, "output/agent-3d");
  const hasSample = await stat(path.join(sample, "Codex.glb")).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (hasSample?.isFile()) {
    await cp(path.join(sample, "Codex-CREDITS.txt"), path.join(local, "Codex-CREDITS.txt"));
    await cp(path.join(sample, "Codex.glb"), path.join(local, "codex.glb"));
  }
}
await cp(path.join(desktop, "resources/icon.png"), path.join(runtime, "icon.png"));
const legal = path.join(runtime, "web/legal");
await mkdir(legal, { recursive: true });
command(process.execPath, ["docker/collect-licenses.mjs", path.join(legal, "dependencies")]);
await cp(path.join(root, "templates/licenses"), path.join(legal, "templates/licenses"), { recursive: true });
await cp(path.join(root, "apps/web/src/components/templates"), path.join(legal, "adapted-source/templates"), { recursive: true });
for (const name of ["README.md", "CATALOG.md", "catalog.json"]) await cp(path.join(root, "templates", name), path.join(legal, "templates", name));
await cp(path.join(root, "docker/legal.html"), path.join(legal, "index.html"));
// SQLite v13 ships stable Node-API binaries (not V8/Node ABI-specific builds).
// Do not rebuild them against Electron headers or mutate pnpm's source store;
// each native runner's packaged startup must still load the actual addon.
if (pkg.dependencies["better-sqlite3"] !== "13.0.0" || config.npmRebuild !== false) throw new Error("Revisit the native-addon packaging contract before changing SQLite.");
const platform = process.platform === "darwin" ? Platform.MAC : process.platform === "win32" ? Platform.WINDOWS : Platform.LINUX;
const targets = platform.createTarget(args.includes("--dir") ? ["dir"] : undefined, arch === "arm64" ? Arch.arm64 : Arch.x64);
await markStage(root, stage).catch(error => console.warn("Stage receipt skipped:", error.message));
const artifacts = await build({ targets, projectDir: appDir, publish: "never", config: { ...config, electronVersion: pkg.devDependencies.electron,
  directories: { app: appDir, output, buildResources: path.join(desktop, "resources") },
  // Bundled job modules resolve ../../../config from app.asar/dist/runtime.
  extraResources: [{ from: runtime, to: "runtime" }, { from: path.join(root, "config"), to: "config" }],
  mac: { ...config.mac, icon: path.join(desktop, "resources/icon.png") },
  win: { ...config.win, icon: path.join(desktop, "resources/icon.png") },
  linux: { ...config.linux, icon: path.join(desktop, "resources/icon.png"), artifactName: `BetterMe-\${version}-linux-${arch}.\${ext}` },
} });
assertSigned?.();
if (process.platform === "darwin" && args.includes("--dir") && !args.includes("--qa") && !args.includes("--dev")) {
  const installed = path.resolve(root, "../BetterMe.app");
  const existing = await stat(installed).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (existing?.isDirectory()) {
    const candidate = path.join(output, arch === "arm64" ? "mac-arm64" : "mac", "BetterMe.app");
    const compatibility = compareMacMirrorIdentity(installed, candidate);
    console.log("macOS mirror upgrade preflight", compatibility);
    if (Object.values(compatibility).some(result => result !== "compatible")) {
      console.warn("当前更新包与已安装版的权限身份可能不兼容。正式版请固定 BETTERME_MAC_SIGN_IDENTITY，日常测试可用 --dir --qa。更新后可运行 pnpm desktop:permissions --repair。");
    }
  }
}
const checksums = [];
for (const file of artifacts) {
  if (!/\.(dmg|zip|exe|AppImage)$/i.test(file)) continue;
  const info = await stat(file); if (!info.isFile()) continue;
  checksums.push(createHash("sha256").update(await readFile(file)).digest("hex") + "  " + path.basename(file));
}
await mkdir(output, { recursive: true });
await writeFile(path.join(output, `SHA256SUMS-${process.platform}-${arch}.txt`), checksums.join("\n") + "\n");
console.log(`Desktop distribution ready: ${output}`);
} finally {
  // This exact directory was created above by mkdtemp for this invocation only.
  await rm(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
await afterLocalBuild(root, args.includes("--qa") || args.includes("--dev"));
}
