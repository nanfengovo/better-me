import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { installGitHooks } from "../install-git-hooks.mjs";
import { EXPECTED_V8_INDEXES, runBackendBench } from "../perf-bench/backend-bench.mjs";
import { detectStaticChunkCycles, runBundleCheck } from "../perf-bench/bundle-check.mjs";
import { buildMarkdownReport, evaluateAllBudgets, runPerfGate } from "../perf-bench/run-perf-gate.mjs";
import { runStaticPerfGuard } from "../perf-bench/static-perf-guard.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const BUDGETS_PATH = path.join(REPO_ROOT, "scripts", "perf-bench", "perf-budgets.json");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupTempDir(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Ignore transient Windows handle lag
  }
}

function writeFixtureFile(root, relPath, content) {
  const full = path.join(root, ...relPath.split("/"));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

test("perf-budgets.json enforces all 30 Round 4 tightened & expanded budgets", () => {
  const doc = JSON.parse(fs.readFileSync(BUDGETS_PATH, "utf8"));
  const categories = Object.entries(doc.budgets);
  const allRules = categories.flatMap(([cat, group]) =>
    Object.entries(group).map(([key, rule]) => ({ cat, key, ...rule })),
  );

  assert.equal(allRules.length, 30, `Expected 30 enforced budgets, found ${allRules.length}`);

  const ciRules = allRules.filter((r) => r.ci === true);
  assert.equal(ciRules.length, 15, "Expected 15 deterministic CI budgets (1 static + 4 bundle + 10 backend)");

  // Verify tightened Round 3 + Round 4 thresholds & newly added budgets
  assert.equal(doc.budgets.browser.coldLcpMs.limit, 1500);
  assert.equal(doc.budgets.browser.warmLcpMs.limit, 1200);
  assert.equal(doc.budgets.browser.coldBootTbtMs.limit, 260);
  assert.equal(doc.budgets.browser.postSweepDomNodes.limit, 3500);
  assert.equal(doc.budgets.interactions.typingResumeTbtMs.limit, 100);
  assert.equal(doc.budgets.interactions.panAtlasAvgFps.limit, 48);
  assert.equal(doc.budgets.interactions.panAtlasAvgFps.operator, "gte");
  assert.equal(doc.budgets.interactions.panAtlasTbtMs.limit, 180);
  assert.equal(doc.budgets.interactions.workspaceSwitchMaxTbtMs.limit, 100);
  assert.equal(doc.budgets.staticGuard.violations.limit, 0);
  assert.equal(doc.budgets.backend.atlasBrowseUnchangedP50Ms.limit, 15);
  assert.equal(doc.budgets.backend.atlasBrowseUnchangedWireBytes.limit, 2048);
  assert.equal(doc.budgets.backend.sqliteQueryPlanScans.limit, 0);
  assert.equal(doc.budgets.backend.desktopRuntimeCachingValid.limit, true);
});

test("static-perf-guard passes on live repository in < 1.5s and supports --json CLI", () => {
  const res = runStaticPerfGuard({ repoRoot: REPO_ROOT });
  assert.equal(res.ok, true, `Unexpected violations: ${JSON.stringify(res.violations, null, 2)}`);
  assert.equal(res.violationCount, 0);
  assert.ok(res.scannedFiles > 100);
  assert.ok(res.elapsedMs < 1500, `Expected static-perf-guard < 1500ms, took ${res.elapsedMs}ms`);

  const cli = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, "scripts/perf-bench/static-perf-guard.mjs"), "--json"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  assert.equal(cli.status, 0, cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.violationCount, 0);
});

test("static-perf-guard catches each of the 6 anti-patterns with actionable file:line diagnostics", () => {
  const fixtureRoot = makeTempDir("bm-perf-guard-violations-");
  try {
    // 1. Bare simple-icons value import without simpleIconsSubsetPlugin in vite.config.ts
    writeFixtureFile(
      fixtureRoot,
      "apps/web/vite.config.ts",
      `import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n`,
    );
    writeFixtureFile(
      fixtureRoot,
      "apps/web/src/IconUser.tsx",
      `import type { SimpleIcon } from "simple-icons";\nimport { siGithub } from "simple-icons";\nexport const x: SimpleIcon = siGithub;\n`,
    );

    // 2. Unbounded PRAGMA quick_check without !options.readOnly & pageCount guard
    writeFixtureFile(
      fixtureRoot,
      "apps/job-service/src/repository.ts",
      `export function openJobRepository(db: any) {\n  const check = db.prepare("PRAGMA quick_check").get();\n  return check;\n}\n`,
    );

    // 3. Un-occluded os-wallpaper-video autoPlay without !isWallpaperOccluded
    writeFixtureFile(
      fixtureRoot,
      "apps/web/src/components/desktop/DesktopShell.tsx",
      `export function DesktopShell() {\n  const shouldPlay = true;\n  return (\n    <video\n      className="os-wallpaper-video"\n      autoPlay={shouldPlay}\n    />\n  );\n}\n`,
    );

    // 4. Infinite @keyframes animating box-shadow in guarded CSS file
    writeFixtureFile(
      fixtureRoot,
      "apps/web/src/components/desktop/dynamic-island.css",
      `.dot {\n  animation: islandGlow 1.6s ease-in-out infinite;\n}\n@keyframes islandGlow {\n  0% { opacity: 0.8; }\n  50% { box-shadow: 0 0 18px red; }\n}\n`,
    );

    // 5. Eager < 4000ms scheduleIdleWorkspaceWarmup in App.tsx & workspace-preload.ts
    writeFixtureFile(
      fixtureRoot,
      "apps/web/src/app-shell/workspace-preload.ts",
      `export function scheduleIdleWorkspaceWarmup(initialDelayMs = 800) { return initialDelayMs; }\n`,
    );
    writeFixtureFile(
      fixtureRoot,
      "apps/web/src/App.tsx",
      `import { scheduleIdleWorkspaceWarmup } from "./app-shell/workspace-preload";\nexport function App() {\n  scheduleIdleWorkspaceWarmup(420);\n}\n`,
    );

    // 6. Runtime gateway missing Brotli / immutable / ETag 304 static caching
    writeFixtureFile(
      fixtureRoot,
      "apps/web/server/runtime-gateway.ts",
      `export function createRuntimeGateway() { return { listen() {} }; }\n`,
    );

    const res = runStaticPerfGuard({ repoRoot: fixtureRoot });
    assert.equal(res.ok, false);

    const byRule = new Map();
    for (const v of res.violations) {
      const list = byRule.get(v.rule) ?? [];
      list.push(v);
      byRule.set(v.rule, list);
    }

    assert.equal(byRule.get("simple-icons-barrel-import")?.[0]?.file, "apps/web/src/IconUser.tsx");
    assert.equal(byRule.get("simple-icons-barrel-import")?.[0]?.line, 2);

    assert.equal(byRule.get("sqlite-unbounded-quick-check")?.[0]?.file, "apps/job-service/src/repository.ts");
    assert.equal(byRule.get("sqlite-unbounded-quick-check")?.[0]?.line, 2);

    assert.equal(
      byRule.get("unoccluded-wallpaper-video-autoplay")?.[0]?.file,
      "apps/web/src/components/desktop/DesktopShell.tsx",
    );
    assert.equal(byRule.get("unoccluded-wallpaper-video-autoplay")?.[0]?.line, 6);

    assert.equal(
      byRule.get("non-composited-infinite-keyframes-box-shadow")?.[0]?.file,
      "apps/web/src/components/desktop/dynamic-island.css",
    );
    assert.equal(byRule.get("non-composited-infinite-keyframes-box-shadow")?.[0]?.line, 6);

    const warmupViolations = byRule.get("eager-idle-workspace-warmup") ?? [];
    assert.equal(warmupViolations.length, 2);

    assert.equal(
      byRule.get("runtime-gateway-missing-static-caching")?.[0]?.file,
      "apps/web/server/runtime-gateway.ts",
    );
  } finally {
    cleanupTempDir(fixtureRoot);
  }
});

test("bundle-check --reuse-dist inspects dist in < 0.5s and detects static ES chunk cycles", async () => {
  const cleanGraph = new Map([
    ["index-abc123.js", ["vendor-react-111.js", "boot-runtime-222.js"]],
    ["vendor-react-111.js", []],
    ["boot-runtime-222.js", ["vendor-react-111.js"]],
  ]);
  assert.deepEqual(detectStaticChunkCycles(cleanGraph), []);

  const cyclicGraph = new Map([
    ["writing-copilot-aaa.js", ["fact-editor-bbb.js"]],
    ["fact-editor-bbb.js", ["desktop-shell-ccc.js"]],
    ["desktop-shell-ccc.js", ["writing-copilot-aaa.js"]],
  ]);
  const cycles = detectStaticChunkCycles(cyclicGraph);
  assert.equal(cycles.length, 1);
  assert.match(cycles[0], /Circular chunk:/);

  const tmpRepo = makeTempDir("bm-bundle-reuse-dist-");
  try {
    writeFixtureFile(
      tmpRepo,
      "apps/web/dist/index.html",
      `<!doctype html><html><head><link rel="modulepreload" href="/assets/vendor-react-a1.js"><script type="module" src="/assets/index-b2.js"></script></head><body></body></html>`,
    );
    writeFixtureFile(tmpRepo, "apps/web/dist/assets/vendor-react-a1.js", `export const r = 1;\n`);
    writeFixtureFile(
      tmpRepo,
      "apps/web/dist/assets/index-b2.js",
      `import { r } from "./vendor-react-a1.js";\nconsole.log(r);\n`,
    );
    writeFixtureFile(
      tmpRepo,
      "apps/web/dist/assets/App-c3.js",
      `import { r } from "./vendor-react-a1.js";\nexport function App(){ return r; }\n`,
    );
    writeFixtureFile(
      tmpRepo,
      "apps/web/dist/assets/desktop-shell-d4.js",
      `import { s } from "./cycle-peer-e5.js";\nexport const d = s + 1;\n`,
    );
    writeFixtureFile(
      tmpRepo,
      "apps/web/dist/assets/cycle-peer-e5.js",
      `import { d } from "./desktop-shell-d4.js";\nexport const s = d + 1;\n`,
    );

    const cyclicResult = await runBundleCheck({
      repoRoot: tmpRepo,
      reuseDist: true,
      budgetsPath: BUDGETS_PATH,
    });
    assert.ok(cyclicResult.checkElapsedMs < 500, `Expected < 500ms, got ${cyclicResult.checkElapsedMs}ms`);
    assert.equal(cyclicResult.circularChunkWarnings, 1);
    assert.equal(cyclicResult.budgetEvaluation.passed, false);

    // Break the cycle and verify all 4 bundle budgets pass
    writeFixtureFile(tmpRepo, "apps/web/dist/assets/cycle-peer-e5.js", `export const s = 42;\n`);
    const cleanResult = await runBundleCheck({
      repoRoot: tmpRepo,
      reuseDist: true,
      budgetsPath: BUDGETS_PATH,
    });
    assert.equal(cleanResult.circularChunkWarnings, 0);
    assert.equal(cleanResult.budgetEvaluation.passed, true);
  } finally {
    cleanupTempDir(tmpRepo);
  }
});

test("install-git-hooks configures core.hooksPath=.githooks idempotently in standard repos and git worktrees", () => {
  const baseDir = makeTempDir("bm-git-hooks-test-");
  const mainRepo = path.join(baseDir, "main");
  const linkedWorktree = path.join(baseDir, "wt");
  try {
    fs.mkdirSync(mainRepo, { recursive: true });
    execFileSync("git", ["init"], { cwd: mainRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "ci@example.test"], { cwd: mainRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "CI"], { cwd: mainRepo, stdio: "ignore" });

    const hookSrc = fs.readFileSync(path.join(REPO_ROOT, ".githooks", "pre-commit"), "utf8");
    writeFixtureFile(mainRepo, ".githooks/pre-commit", hookSrc);
    writeFixtureFile(mainRepo, "README.md", "# synthetic\n");
    execFileSync("git", ["add", "."], { cwd: mainRepo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init", "--no-verify"], { cwd: mainRepo, stdio: "ignore" });

    const first = installGitHooks({ repoRoot: mainRepo });
    const second = installGitHooks({ repoRoot: mainRepo });
    assert.equal(first.hooksPath, ".githooks");
    assert.equal(second.hooksPath, ".githooks");

    execFileSync("git", ["worktree", "add", "-b", "wt-branch", linkedWorktree], {
      cwd: mainRepo,
      stdio: "ignore",
    });
    const wtRes = installGitHooks({ repoRoot: linkedWorktree });
    assert.equal(wtRes.hooksPath, ".githooks");
    const wtConfigured = execFileSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: linkedWorktree,
      encoding: "utf8",
    }).trim();
    assert.equal(wtConfigured, ".githooks");

    if (process.platform !== "win32") {
      const skipRun = spawnSync("sh", [path.join(linkedWorktree, ".githooks", "pre-commit")], {
        cwd: linkedWorktree,
        env: { ...process.env, BETTER_ME_SKIP_PERF_HOOK: "1" },
        encoding: "utf8",
      });
      assert.equal(skipRun.status, 0, skipRun.stderr);
      assert.match(skipRun.stdout, /Skipped/);
    }
  } finally {
    cleanupTempDir(baseDir);
  }
});

test("backend-bench --ci seeds synthetic SQLite, verifies WAL/V8 EXPLAIN QUERY PLANs, RFC 7932 Brotli & telemetry, and writes GITHUB_STEP_SUMMARY", async () => {
  const tmpOut = makeTempDir("bm-perf-ci-out-");
  const tmpDistRepo = makeTempDir("bm-perf-ci-dist-");
  try {
    // 1. Direct backend-bench --ci verification
    const backend = await runBackendBench({ repoRoot: REPO_ROOT, ci: true });

    assert.equal(backend.ciMode, true);
    assert.equal(backend.syntheticDb, true);
    assert.ok(backend.openJobRepoReadOnlyMs < 50, `openJobRepoReadOnlyMs=${backend.openJobRepoReadOnlyMs}`);

    // SQLite WAL, synchronous=NORMAL (1), 6 V8 indexes, and 6/6 index-backed EXPLAIN QUERY PLANs
    assert.equal(backend.sqlite.pragmas.journalMode, "wal");
    assert.equal(backend.sqlite.pragmas.synchronous, 1);
    assert.equal(backend.sqlite.v8Indexes.expected, EXPECTED_V8_INDEXES.length);
    assert.equal(backend.sqlite.v8Indexes.present, EXPECTED_V8_INDEXES.length);
    assert.deepEqual(backend.sqlite.v8Indexes.missing, []);
    assert.equal(backend.sqlite.queryPlans.checked, 6);
    assert.equal(backend.sqlite.queryPlans.indexBackedCount, 6);
    assert.equal(backend.sqlite.queryPlans.unexpectedFullTableScans, 0);
    assert.equal(backend.sqlite.queryPlans.allValid, true);

    // POST /api/v1/atlas/browse RFC 7932 Brotli + Server-Timing + warm P50 < 60ms
    assert.equal(backend.atlasBrowse.status, 200);
    assert.equal(backend.atlasBrowse.contentEncoding, "br");
    assert.equal(backend.atlasBrowse.decompressValid, true);
    assert.ok((backend.atlasBrowse.decompressedBytes ?? 0) >= 1024);
    assert.match(backend.atlasBrowse.serverTiming, /app;dur=/);
    assert.ok(backend.atlasBrowse.warmTotalP50Ms < 60, `warmTotalP50Ms=${backend.atlasBrowse.warmTotalP50Ms}`);

    // POST /api/v1/atlas/browse unchanged-snapshot fast-path (< 2048 B & < 15 ms P50)
    assert.equal(backend.atlasBrowseUnchanged.valid, true);
    assert.equal(backend.atlasBrowseUnchanged.kind, "unchanged");
    assert.ok(backend.atlasBrowseUnchanged.wireBytes < 2048, `unchanged wireBytes=${backend.atlasBrowseUnchanged.wireBytes}`);
    assert.ok(
      backend.atlasBrowseUnchanged.warmTotalP50Ms < 15,
      `unchanged P50=${backend.atlasBrowseUnchanged.warmTotalP50Ms}ms`,
    );

    // Packaged desktop runtime server Brotli + immutable + ETag -> 304 Not Modified + Server-Timing proxy
    assert.equal(backend.desktopRuntime.valid, true, backend.desktopRuntime.reason || "");
    assert.equal(backend.desktopRuntime.contentEncoding, "br");
    assert.match(backend.desktopRuntime.cacheControl, /immutable/i);
    assert.equal(backend.desktopRuntime.notModifiedStatus, 304);
    assert.equal(backend.desktopRuntime.indexRuntimeInjected, true);
    assert.match(backend.desktopRuntime.proxiedServerTiming, /dur=/);

    // GET /api/v1/perf and GET /api/v1/agent/perf valid telemetry JSON
    assert.equal(backend.telemetry.serverTimingPresent, true);
    assert.equal(backend.telemetry.jobPerf.valid, true);
    assert.equal(backend.telemetry.agentPerf.valid, true);

    // 2. Verify evaluateAllBudgets + buildMarkdownReport + GITHUB_STEP_SUMMARY via runPerfGate({ ci: true })
    const budgetsDoc = JSON.parse(fs.readFileSync(BUDGETS_PATH, "utf8"));
    const staticGuard = runStaticPerfGuard({ repoRoot: REPO_ROOT });
    const mockBundle = {
      reuseDist: true,
      skipBuild: true,
      checkElapsedMs: 12.4,
      viteReportedSec: null,
      buildWallSec: null,
      jsChunkCount: 10,
      cssChunkCount: 4,
      circularChunkWarnings: 0,
      circularChunkDetails: [],
      dynamicStaticMixWarnings: 0,
      appChunk: { file: "App-test.js", rawKB: 147.2, gzipKB: 50.1 },
      desktopShellChunk: { file: "desktop-shell-test.js", rawKB: 356.4, gzipKB: 114.7 },
      indexPreloadJs: { fileCount: 6, rawKB: 752.5, gzipKB: 221.9 },
      criticalBootJs: { fileCount: 8, rawKB: 1264.4, gzipKB: 389.5 },
    };
    const ciEvaluations = evaluateAllBudgets(budgetsDoc, { staticGuard, bundle: mockBundle, backend });
    assert.equal(ciEvaluations.length, 15);
    assert.equal(
      ciEvaluations.every((e) => e.passed),
      true,
      `Expected all 15 CI budgets green: ${JSON.stringify(ciEvaluations.filter((e) => !e.passed))}`,
    );

    const summaryFile = path.join(tmpOut, "step-summary.md");
    const gateRes = await runPerfGate({
      repoRoot: REPO_ROOT,
      ci: true,
      only: new Set(["static", "backend"]),
      outputDir: tmpOut,
      stepSummaryPath: summaryFile,
      quiet: true,
    });
    assert.equal(gateRes.allPassed, true);
    assert.ok(fs.existsSync(path.join(tmpOut, "ci-latest.json")));
    assert.ok(fs.existsSync(path.join(tmpOut, "ci-latest.md")));
    const summaryContent = fs.readFileSync(summaryFile, "utf8");
    assert.match(summaryContent, /# BetterMe Performance Benchmark & Regression Gate/);
    assert.match(summaryContent, /PASS \(\d+\/\d+ budgets green\)/);

    const md = buildMarkdownReport({
      timestamp: "2026-12-03T00:00:00.000Z",
      ci: true,
      reportOnly: false,
      evaluations: ciEvaluations,
      staticGuard,
      bundle: mockBundle,
      backend,
      browser: null,
    });
    assert.match(md, /SQLite: V8 index & EXPLAIN QUERY PLAN full-table scans/);
  } finally {
    cleanupTempDir(tmpOut);
    cleanupTempDir(tmpDistRepo);
  }
});

test("ci-pages.yml wires perf:guard and perf:ci using only pinned actions and pure run steps", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(pkg.scripts["perf:guard"], "node scripts/perf-bench/static-perf-guard.mjs");
  assert.equal(pkg.scripts["perf:ci"], "node scripts/perf-bench/run-perf-gate.mjs --ci");
  assert.equal(pkg.scripts["hooks:install"], "node scripts/install-git-hooks.mjs");

  const wf = fs.readFileSync(path.join(REPO_ROOT, ".github/workflows/ci-pages.yml"), "utf8");
  assert.match(wf, /run:\s*pnpm perf:guard/);
  assert.match(wf, /run:\s*node --test scripts\/tests\/perf-ci-gate\.test\.mjs/);

  const buildIdx = wf.indexOf("run: pnpm build");
  const perfCiIdx = wf.indexOf("run: pnpm perf:ci");
  const pagesRebuildIdx = wf.indexOf("vite build --base=");
  assert.ok(buildIdx > 0 && perfCiIdx > buildIdx, "pnpm perf:ci must run after pnpm build");
  assert.ok(pagesRebuildIdx > perfCiIdx, "pnpm perf:ci must run before the --base static preview rebuild");

  // Ensure every uses: action in ci-pages.yml remains pinned to a 40-hex commit SHA
  for (const match of wf.matchAll(/^\s*-\s*uses:\s*([^\s#]+)/gm)) {
    assert.match(match[1], /@[0-9a-f]{40}$/, `Unpinned GitHub Action prohibited: ${match[1]}`);
  }
});
