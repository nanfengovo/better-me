import { build } from "esbuild";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Bundle our workspace TypeScript; keep third-party packages intact, including
// Playwright's resources, QuickJS WASM and native SQLite bindings.
const manifests = await Promise.all(["../agent-host/package.json", "../job-service/package.json"].map(async file => JSON.parse(await readFile(file, "utf8"))));
const external = [...new Set(manifests.flatMap(pkg => Object.keys(pkg.dependencies ?? {})))].filter(name => !name.startsWith("@better-me/") && !name.startsWith("@siwc/"));
const siwcLocalCandidates = [
  path.resolve("../../extensions/siwc-local/dist/index.js"),
  path.resolve("../../extensions/siwc-local/src/index.ts"),
];
const siwcLocalEntry = siwcLocalCandidates.find(candidate => existsSync(candidate));
await Promise.all([
  build({ entryPoints: ["src/runtime/server.ts"], outfile: "dist/runtime/server.mjs", bundle: true, platform: "node", format: "esm", target: "node24", external,
    banner: { js: "import { createRequire as _createRequire } from 'node:module'; const require = _createRequire(import.meta.url);" },
  }),
  ...(siwcLocalEntry ? [
    build({ entryPoints: [siwcLocalEntry], outfile: "dist/runtime/siwc-local.mjs", bundle: true, platform: "node", format: "esm", target: "node24", external,
      banner: { js: "import { createRequire as _createRequire } from 'node:module'; const require = _createRequire(import.meta.url);" },
    }),
  ] : []),
  // The worker is resolved through import.meta.url at runtime and must be built
  // alongside the bundled service entry.
  build({ entryPoints: ["../job-service/src/application-runtime-worker.ts"], outfile: "dist/runtime/application-runtime-worker.js", bundle: true, platform: "node", format: "esm", target: "node24", external,
    banner: { js: "import { createRequire as _createRequire } from 'node:module'; const require = _createRequire(import.meta.url);" },
  }),
  build({ entryPoints: ["src/preload/hud.ts"], outfile: "dist/preload/hud.cjs", bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"] }),
]);
if (!siwcLocalEntry) {
  await rm("dist/runtime/siwc-local.mjs", { force: true });
}
await rm("dist/runtime/jd-middleware.mjs", { force: true });

// On macOS, precompile the native Swift helper at build time so packaged apps
// never invoke /usr/bin/swiftc on end-user machines and keep a stable TCC path.
if (process.platform === "darwin" && existsSync("/usr/bin/swiftc") && existsSync("src/native/iphone-mirror-helper.swift")) {
  const swiftSrc = await readFile("src/native/iphone-mirror-helper.swift", "utf8");
  const digest = createHash("sha256").update(swiftSrc).digest("hex");
  const nativeOutDir = path.resolve("dist/native");
  const outBin = path.join(nativeOutDir, "iphone-mirror-helper");
  const hashFile = path.join(nativeOutDir, ".iphone-mirror-helper.sha256");
  let existingDigest = "";
  try { existingDigest = (await readFile(hashFile, "utf8")).trim(); } catch { existingDigest = ""; }
  if (!existsSync(outBin) || existingDigest !== digest) {
    await mkdir(nativeOutDir, { recursive: true });
    const tmpBin = path.join(nativeOutDir, `.iphone-mirror-helper.${process.pid}.tmp`);
    try {
      // Keep the build cache outside the signed bundle and writable in a workspace sandbox.
      const moduleCache = path.resolve("node_modules/.cache/iphone-mirror-swift");
      await execFileAsync("/usr/bin/swiftc", [
        "-module-cache-path", moduleCache, "-O", "src/native/iphone-mirror-helper.swift", "-o", tmpBin,
      ], {
        // Cold Intel CI runners can exceed the interactive two-minute budget.
        // Keep a bounded timeout without silently omitting the signed helper.
        timeout: process.env.CI === "true" ? 5 * 60_000 : 120_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      await chmod(tmpBin, 0o755);
      await rename(tmpBin, outBin);
      await writeFile(hashFile, `${digest}\n`, "utf8");
    } finally {
      await rm(tmpBin, { force: true }).catch(() => {});
    }
  }
}
