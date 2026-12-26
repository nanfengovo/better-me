import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { packagedRuntimeEnv, sanitizePackagedRuntimeEnv } from "../src/main/packaged-runtime-env.js";

const desktop = createRequire(new URL("../package.json", import.meta.url));
const ambient = { ESBUILD_BINARY_PATH: "/untrusted", EsBuild_Binary_Path: "/also-untrusted",
  NODE_OPTIONS: "--require=/untrusted", Node_Path: "/untrusted", DYLD_INSERT_LIBRARIES: "unknown", LANG: "en" };

function fixture(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "betterme packaged runtime-")));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  writeFileSync(path.join(root, "app.asar"), "synthetic archive");
  const modules = path.join(root, "app.asar.unpacked", "node_modules");
  return { root, modules };
}

test("packaged runtime selects only its platform's unpacked compiler and strips caller overrides", t => {
  const { root, modules } = fixture(t);
  const config = desktop("./electron-builder.json");
  assert.equal(config.asar, true);
  assert.ok(config.asarUnpack.includes("**/@esbuild/**"));
  assert.deepEqual(sanitizePackagedRuntimeEnv(ambient), { LANG: "en" });
  for (const [platform, arch, leaf] of [
    ["win32", "x64", "esbuild.exe"], ["win32", "arm64", "esbuild.exe"],
    ["darwin", "arm64", "bin/esbuild"], ["darwin", "x64", "bin/esbuild"],
    ["linux", "x64", "bin/esbuild"], ["linux", "arm64", "bin/esbuild"],
  ] as const) {
    const file = path.join(modules, "@esbuild", platform + "-" + arch, leaf);
    assert.throws(() => packagedRuntimeEnv(ambient, root, platform, arch), { code: "ENOENT" });
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "synthetic executable", { mode: 0o755 });
    assert.deepEqual(packagedRuntimeEnv(ambient, root, platform, arch), { LANG: "en", ESBUILD_BINARY_PATH: file });
  }
  assert.equal(ambient.ESBUILD_BINARY_PATH, "/untrusted");
  assert.throws(() => packagedRuntimeEnv(ambient, root, "darwin", "ia32"), /Unsupported/);
});

test("a redirected compiler directory cannot select a binary outside the packaged resources", t => {
  const { root, modules } = fixture(t);
  const foreign = path.join(root, "other");
  mkdirSync(path.join(foreign, "linux-x64", "bin"), { recursive: true });
  writeFileSync(path.join(foreign, "linux-x64", "bin", "esbuild"), "unused", { mode: 0o755 });
  mkdirSync(modules, { recursive: true });
  symlinkSync(foreign, path.join(modules, "@esbuild"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => packagedRuntimeEnv(ambient, root, "linux", "x64"), /unpacked esbuild/);
});

test("the Host's production esbuild starts its sync worker and async service from the physical package", t => {
  const { root, modules } = fixture(t);
  // The desktop's build-time compiler can be a different version from the Host's.
  const host = createRequire(new URL("../../agent-host/package.json", import.meta.url));
  const api = host.resolve("esbuild");
  const subpath = "@esbuild/" + process.platform + "-" + process.arch +
    (process.platform === "win32" ? "/esbuild.exe" : "/bin/esbuild");
  const binary = path.join(modules, subpath);
  mkdirSync(path.dirname(binary), { recursive: true });
  copyFileSync(createRequire(api).resolve(subpath), binary);
  // No adjacent optional dependency or inherited module path can mask an
  // incorrect override. Compile synthetic source without evaluating its output.
  const isolatedApi = path.join(root, "isolated", "lib", "main.js");
  mkdirSync(path.dirname(isolatedApi), { recursive: true });
  copyFileSync(api, isolatedApi);
  const env = packagedRuntimeEnv({ ...ambient, SystemRoot: process.env.SystemRoot, TMPDIR: root, TEMP: root, TMP: root }, root);
  assert.equal(env.ESBUILD_BINARY_PATH, binary);
  const result = spawnSync(process.execPath, ["-e", `
    const compiler = require(process.argv[1]);
    const jsx = compiler.transformSync("const sample = <text/>;", { loader: "jsx", jsxFactory: "render" });
    if (!jsx.code.includes("render(")) throw Error("JSX transform missing");
    compiler.transform("const count: number = 1;", { loader: "ts" }).then(result => {
      if (!result.code.includes("count = 1")) throw Error("TS transform missing");
      console.log("ready");
    }).finally(() => compiler.stop());
  `, isolatedApi], { cwd: root, env, timeout: 20_000, encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "ready");
});
