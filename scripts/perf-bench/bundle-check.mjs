import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");
const DEFAULT_BUDGETS_PATH = path.join(__dirname, "perf-budgets.json");

const STATIC_CHUNK_IMPORT_RE =
  /(?:^|[;\n\r}])\s*(?:import|export)\s*(?:[^"'();]*?\s*from\s*)?["']\.\/([^"']+\.js)["']/g;

/**
 * Vite reports asset sizes in decimal kilobytes (bytes / 1000).
 */
function toViteKB(bytes) {
  return Number((bytes / 1000).toFixed(2));
}

function runViteBuild(repoRoot, buildLogPath) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const child = spawn("pnpm", ["--filter", "@better-me/web", "build"], {
      cwd: repoRoot,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    let combined = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      combined += chunk;
    });
    child.stderr.on("data", (chunk) => {
      combined += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const wallSec = Number(((performance.now() - t0) / 1000).toFixed(2));
      if (buildLogPath) {
        fs.mkdirSync(path.dirname(buildLogPath), { recursive: true });
        fs.writeFileSync(buildLogPath, combined, "utf8");
      }
      if (code !== 0) {
        reject(new Error(`@better-me/web build exited with code ${code}:\n${combined.slice(-3000)}`));
        return;
      }
      resolve({ output: combined, wallSec });
    });
  });
}

function parseIndexHtmlReferences(indexHtml) {
  const scriptSrcs = [];
  const preloadHrefs = [];
  const stylesheetHrefs = [];

  for (const match of indexHtml.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
    scriptSrcs.push(match[1]);
  }
  for (const match of indexHtml.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const relMatch = tag.match(/\brel=["']([^"']+)["']/i);
    const hrefMatch = tag.match(/\bhref=["']([^"']+)["']/i);
    if (!relMatch || !hrefMatch) continue;
    const rel = relMatch[1].toLowerCase();
    const href = hrefMatch[1];
    if (rel === "modulepreload") preloadHrefs.push(href);
    else if (rel === "stylesheet") stylesheetHrefs.push(href);
  }

  return {
    scriptSrcs,
    preloadHrefs,
    stylesheetHrefs,
  };
}

function measureFile(filePath, parseStaticJsDeps = false) {
  const buf = fs.readFileSync(filePath);
  const gz = gzipSync(buf);
  let staticImports = undefined;
  if (parseStaticJsDeps) {
    const src = buf.toString("utf8");
    const deps = new Set();
    for (const match of src.matchAll(STATIC_CHUNK_IMPORT_RE)) {
      deps.add(match[1]);
    }
    staticImports = [...deps];
  }
  return {
    file: path.basename(filePath),
    rawBytes: buf.byteLength,
    gzipBytes: gz.byteLength,
    rawKB: toViteKB(buf.byteLength),
    gzipKB: toViteKB(gz.byteLength),
    ...(staticImports !== undefined ? { staticImports } : {}),
  };
}

/**
 * Deterministically detects static ES module chunk cycles across emitted Rollup `.js` chunks
 * so `--reuse-dist` works on any CI runner without needing a prior `vite-build.log`.
 */
export function detectStaticChunkCycles(chunkDepsMap) {
  const state = new Map(); // 0=unvisited, 1=visiting, 2=done
  const stack = [];
  const seenCycleSignatures = new Set();
  const cycles = [];

  function canonicalCycleSignature(nodes) {
    // Normalize rotation so A->B->A and B->A->B deduplicate cleanly
    const ring = nodes.slice(0, -1);
    if (ring.length === 0) return "";
    let minIdx = 0;
    for (let i = 1; i < ring.length; i++) {
      if (ring[i] < ring[minIdx]) minIdx = i;
    }
    const rotated = [...ring.slice(minIdx), ...ring.slice(0, minIdx)];
    return rotated.join("->");
  }

  function dfs(node) {
    state.set(node, 1);
    stack.push(node);
    const deps = chunkDepsMap.get(node) ?? [];
    for (const dep of deps) {
      if (!chunkDepsMap.has(dep)) continue;
      const depState = state.get(dep) ?? 0;
      if (depState === 1) {
        const idx = stack.indexOf(dep);
        const cyclePath = [...stack.slice(idx), dep];
        const sig = canonicalCycleSignature(cyclePath);
        if (sig && !seenCycleSignatures.has(sig)) {
          seenCycleSignatures.add(sig);
          cycles.push(`Circular chunk: ${cyclePath.join(" -> ")}`);
        }
      } else if (depState === 0) {
        dfs(dep);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const file of [...chunkDepsMap.keys()].sort()) {
    if ((state.get(file) ?? 0) === 0) {
      dfs(file);
    }
  }

  return cycles;
}

function evaluateBundleBudgets(result, budgetsPath = DEFAULT_BUDGETS_PATH) {
  if (!fs.existsSync(budgetsPath)) {
    return { passed: true, checks: [] };
  }
  const doc = JSON.parse(fs.readFileSync(budgetsPath, "utf8"));
  const b = doc?.budgets?.bundle;
  if (!b) return { passed: true, checks: [] };

  const checks = [
    {
      key: "appChunkRawKB",
      label: b.appChunkRawKB.label,
      actual: result.appChunk.rawKB,
      limit: b.appChunkRawKB.limit,
      passed: result.appChunk.file !== "missing" && result.appChunk.rawKB < b.appChunkRawKB.limit,
    },
    {
      key: "indexPreloadJsRawKB",
      label: b.indexPreloadJsRawKB.label,
      actual: result.indexPreloadJs.rawKB,
      limit: b.indexPreloadJsRawKB.limit,
      passed: result.indexPreloadJs.rawKB < b.indexPreloadJsRawKB.limit,
    },
    {
      key: "criticalBootJsRawKB",
      label: b.criticalBootJsRawKB.label,
      actual: result.criticalBootJs.rawKB,
      limit: b.criticalBootJsRawKB.limit,
      passed: result.criticalBootJs.rawKB < b.criticalBootJsRawKB.limit,
    },
    {
      key: "circularChunkWarnings",
      label: b.circularChunkWarnings.label,
      actual: result.circularChunkWarnings,
      limit: b.circularChunkWarnings.limit,
      passed: result.circularChunkWarnings === b.circularChunkWarnings.limit,
    },
  ];

  return {
    passed: checks.every((c) => c.passed),
    checks,
  };
}

export async function runBundleCheck(options = {}) {
  const t0 = performance.now();
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const reuseDist = Boolean(options.reuseDist);
  const skipBuild = reuseDist || Boolean(options.skipBuild);
  const outputDir = options.outputDir ?? path.join(repoRoot, "output", "perf-bench");
  const buildLogPath = path.join(outputDir, "vite-build.log");
  const distDir = options.distDir ?? path.join(repoRoot, "apps", "web", "dist");
  const assetsDir = path.join(distDir, "assets");
  const indexHtmlPath = path.join(distDir, "index.html");
  const budgetsPath = options.budgetsPath ?? DEFAULT_BUDGETS_PATH;

  let buildOutput = "";
  let buildLogAvailable = false;
  let buildWallSec = null;

  if (reuseDist) {
    if (!fs.existsSync(indexHtmlPath) || !fs.existsSync(assetsDir)) {
      throw new Error(
        `Missing web build artifacts in ${distDir}. Run 'pnpm --filter @better-me/web build' before --reuse-dist.`,
      );
    }
    if (fs.existsSync(buildLogPath)) {
      buildOutput = fs.readFileSync(buildLogPath, "utf8");
      buildLogAvailable = true;
    }
  } else if (!skipBuild || !fs.existsSync(indexHtmlPath)) {
    const res = await runViteBuild(repoRoot, buildLogPath);
    buildOutput = res.output;
    buildLogAvailable = true;
    buildWallSec = res.wallSec;
  } else if (fs.existsSync(buildLogPath)) {
    buildOutput = fs.readFileSync(buildLogPath, "utf8");
    buildLogAvailable = true;
  }

  if (!fs.existsSync(indexHtmlPath) || !fs.existsSync(assetsDir)) {
    throw new Error(`Missing web build artifacts in ${distDir}. Run without --skip-build first.`);
  }

  const logCircularMatches = [...buildOutput.matchAll(/Circular chunk:[^\n\r]+/g)].map((m) => m[0].trim());
  const dynamicStaticMixMatches = [
    ...buildOutput.matchAll(/[^\n\r]*is dynamically imported by[^\n\r]+but also statically imported by[^\n\r]+/g),
  ].map((m) => m[0].trim());
  const builtInMatch = buildOutput.match(/built in\s+([\d.]+)s/i);
  const viteReportedSec = builtInMatch ? Number(builtInMatch[1]) : buildWallSec;

  const assetEntries = fs.readdirSync(assetsDir);
  const jsMetrics = [];
  const cssMetrics = [];
  const chunkDepsMap = new Map();

  for (const name of assetEntries) {
    const full = path.join(assetsDir, name);
    const stat = fs.statSync(full);
    if (!stat.isFile()) continue;
    if (name.endsWith(".js")) {
      const measured = measureFile(full, true);
      chunkDepsMap.set(measured.file, measured.staticImports ?? []);
      delete measured.staticImports;
      jsMetrics.push(measured);
    } else if (name.endsWith(".css")) {
      cssMetrics.push(measureFile(full, false));
    }
  }

  const graphCycles = detectStaticChunkCycles(chunkDepsMap);
  const circularDetails = logCircularMatches.length > 0 ? logCircularMatches : graphCycles;
  const circularChunkWarnings = Math.max(logCircularMatches.length, graphCycles.length);

  const byAssetRel = new Map();
  for (const m of [...jsMetrics, ...cssMetrics]) {
    byAssetRel.set(`/assets/${m.file}`, m);
    byAssetRel.set(`assets/${m.file}`, m);
    byAssetRel.set(m.file, m);
  }

  const indexHtml = fs.readFileSync(indexHtmlPath, "utf8");
  const refs = parseIndexHtmlReferences(indexHtml);

  const preloadFilesSet = new Set();
  for (const ref of [...refs.scriptSrcs, ...refs.preloadHrefs]) {
    const clean = ref.replace(/^\.\//, "/");
    const metric = byAssetRel.get(clean) ?? byAssetRel.get(path.basename(clean));
    if (metric) preloadFilesSet.add(metric);
  }
  const preloadFiles = [...preloadFilesSet];

  const appChunk = jsMetrics.find((m) => /^App-[A-Za-z0-9_-]+\.js$/.test(m.file)) ?? null;
  const desktopShellChunk = jsMetrics.find((m) => /^desktop-shell-[A-Za-z0-9_-]+\.js$/.test(m.file)) ?? null;
  const simpleIconsChunk = jsMetrics.find((m) => /^vendor-simple-icons-[A-Za-z0-9_-]+\.js$/.test(m.file)) ?? null;

  const criticalSet = new Set(preloadFiles);
  if (appChunk) criticalSet.add(appChunk);
  if (desktopShellChunk) criticalSet.add(desktopShellChunk);
  if (simpleIconsChunk) criticalSet.add(simpleIconsChunk);
  const criticalFiles = [...criticalSet];

  const initialCssSet = new Set();
  for (const href of refs.stylesheetHrefs) {
    const clean = href.replace(/^\.\//, "/");
    const metric = byAssetRel.get(clean) ?? byAssetRel.get(path.basename(clean));
    if (metric) initialCssSet.add(metric);
  }
  const initialCssFiles = [...initialCssSet];

  const sumRawKB = (items) => Number(items.reduce((acc, x) => acc + x.rawKB, 0).toFixed(2));
  const sumGzipKB = (items) => Number(items.reduce((acc, x) => acc + x.gzipKB, 0).toFixed(2));

  const largestJsChunks = [...jsMetrics].sort((a, b) => b.rawKB - a.rawKB).slice(0, 12);
  const largestCssChunks = [...cssMetrics].sort((a, b) => b.rawKB - a.rawKB).slice(0, 8);

  const payload = {
    timestamp: new Date().toISOString(),
    reuseDist,
    skipBuild,
    checkElapsedMs: Number((performance.now() - t0).toFixed(2)),
    buildLogAvailable,
    buildWallSec,
    viteReportedSec,
    circularChunkWarnings,
    circularChunkDetails: circularDetails,
    dynamicStaticMixWarnings: dynamicStaticMixMatches.length,
    dynamicStaticMixDetails: dynamicStaticMixMatches,
    jsChunkCount: jsMetrics.length,
    cssChunkCount: cssMetrics.length,
    totalAssetsJsRawKB: sumRawKB(jsMetrics),
    totalAssetsJsGzipKB: sumGzipKB(jsMetrics),
    totalAssetsCssRawKB: sumRawKB(cssMetrics),
    totalAssetsCssGzipKB: sumGzipKB(cssMetrics),
    appChunk: appChunk ?? { file: "missing", rawKB: 0, gzipKB: 0 },
    desktopShellChunk: desktopShellChunk ?? { file: "missing", rawKB: 0, gzipKB: 0 },
    simpleIconsChunk: simpleIconsChunk ?? { file: "none", rawKB: 0, gzipKB: 0 },
    indexPreloadJs: {
      fileCount: preloadFiles.length,
      rawKB: sumRawKB(preloadFiles),
      gzipKB: sumGzipKB(preloadFiles),
      files: preloadFiles.map((f) => ({ file: f.file, rawKB: f.rawKB, gzipKB: f.gzipKB })),
    },
    criticalBootJs: {
      fileCount: criticalFiles.length,
      rawKB: sumRawKB(criticalFiles),
      gzipKB: sumGzipKB(criticalFiles),
      files: criticalFiles.map((f) => ({ file: f.file, rawKB: f.rawKB, gzipKB: f.gzipKB })),
    },
    indexInitialCss: {
      fileCount: initialCssFiles.length,
      rawKB: sumRawKB(initialCssFiles),
      gzipKB: sumGzipKB(initialCssFiles),
      files: initialCssFiles.map((f) => ({ file: f.file, rawKB: f.rawKB, gzipKB: f.gzipKB })),
    },
    largestJsChunks,
    largestCssChunks,
  };

  payload.budgetEvaluation = evaluateBundleBudgets(payload, budgetsPath);
  return payload;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const reuseDist = process.argv.includes("--reuse-dist");
  const skipBuild = reuseDist || process.argv.includes("--skip-build");
  const compact = process.argv.includes("--compact");
  const reportOnly = process.argv.includes("--report-only");

  runBundleCheck({ reuseDist, skipBuild })
    .then((res) => {
      if (compact) {
        const status = res.budgetEvaluation.passed ? "PASS" : "FAIL";
        console.log(
          `[bundle-check] ${status} (${res.checkElapsedMs}ms) — App=${res.appChunk.rawKB}kB, Preload=${res.indexPreloadJs.rawKB}kB, CriticalBoot=${res.criticalBootJs.rawKB}kB, CircularWarnings=${res.circularChunkWarnings}`,
        );
      } else {
        console.log(JSON.stringify(res, null, 2));
      }
      if (!res.budgetEvaluation.passed && !reportOnly) {
        const failed = res.budgetEvaluation.checks.filter((c) => !c.passed);
        for (const f of failed) {
          console.error(`[bundle-check] Budget exceeded: ${f.label} (measured=${f.actual}, limit=${f.limit})`);
        }
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
