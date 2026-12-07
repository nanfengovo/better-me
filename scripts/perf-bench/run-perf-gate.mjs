import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runBackendBench } from "./backend-bench.mjs";
import { runBrowserBench } from "./browser-bench.mjs";
import { runBundleCheck } from "./bundle-check.mjs";
import { runStaticPerfGuard } from "./static-perf-guard.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const BUDGETS_PATH = path.join(__dirname, "perf-budgets.json");

export function parseArgs(argv) {
  const ci = argv.includes("--ci");
  const opts = {
    ci,
    reportOnly: false,
    reuseDist: ci,
    skipBuild: ci,
    strictLive: false,
    only: ci
      ? new Set(["static", "bundle", "backend"])
      : new Set(["static", "bundle", "backend", "browser"]),
    screenshotPath: undefined,
  };
  for (const arg of argv) {
    if (arg === "--report-only") opts.reportOnly = true;
    else if (arg === "--reuse-dist") {
      opts.reuseDist = true;
      opts.skipBuild = true;
    } else if (arg === "--skip-build") opts.skipBuild = true;
    else if (arg === "--strict-live") opts.strictLive = true;
    else if (arg.startsWith("--only=")) {
      opts.only = new Set(
        arg
          .slice("--only=".length)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else if (arg.startsWith("--screenshot=")) {
      opts.screenshotPath = arg.slice("--screenshot=".length).trim();
    }
  }
  return opts;
}

export function compareRule(actual, rule, extra = {}) {
  if (actual === undefined || actual === null || Number.isNaN(actual)) {
    return { passed: false, stretchPassed: null, note: "Metric unavailable" };
  }
  let passed = false;
  switch (rule.operator) {
    case "lt":
      passed = actual < rule.limit;
      break;
    case "lte":
      passed = actual <= rule.limit;
      break;
    case "gt":
      passed = actual > rule.limit;
      break;
    case "gte":
      passed = actual >= rule.limit;
      break;
    case "eq":
      passed = actual === rule.limit;
      break;
    default:
      throw new Error(`Unsupported operator: ${String(rule.operator)}`);
  }

  let note = "";
  if (rule.requiredEncoding) {
    const enc = String(extra.encoding || "").toLowerCase();
    if (enc !== rule.requiredEncoding.toLowerCase()) {
      passed = false;
      note = `encoding=${enc || "none"} (expected ${rule.requiredEncoding})`;
    } else {
      note = extra.note ? `encoding=${enc}, ${extra.note}` : `encoding=${enc}`;
    }
    if (extra.decompressValid === false) {
      passed = false;
      note += ", decompress FAILED";
    }
  } else if (extra.note) {
    note = extra.note;
  }

  let stretchPassed = null;
  if (typeof rule.stretchLimit === "number") {
    switch (rule.operator) {
      case "lt":
        stretchPassed = actual < rule.stretchLimit;
        break;
      case "lte":
        stretchPassed = actual <= rule.stretchLimit;
        break;
      case "gt":
        stretchPassed = actual > rule.stretchLimit;
        break;
      case "gte":
        stretchPassed = actual >= rule.stretchLimit;
        break;
      default:
        stretchPassed = actual < rule.stretchLimit;
    }
    const opSym =
      rule.operator === "lte" ? "<=" : rule.operator === "gt" ? ">" : rule.operator === "gte" ? ">=" : "<";
    const stretchTag = stretchPassed
      ? `stretch ${opSym}${rule.stretchLimit}${rule.unit} MET`
      : `stretch ${opSym}${rule.stretchLimit}${rule.unit}`;
    note = note ? `${note}; ${stretchTag}` : stretchTag;
  }

  return { passed, stretchPassed, note };
}

function formatOp(op, limit, unit) {
  const sym =
    op === "lt" ? "<" : op === "lte" ? "<=" : op === "gt" ? ">" : op === "gte" ? ">=" : "===";
  if (unit === "bool" || typeof limit === "boolean") {
    return `${sym} ${String(limit)}`;
  }
  return `${sym} ${limit} ${unit}`;
}

function formatActual(actual, unit) {
  if (actual === null || actual === undefined) return "n/a";
  if (unit === "bool" || typeof actual === "boolean") return String(actual);
  return `${actual} ${unit}`;
}

export function evaluateAllBudgets(budgetsDoc, { staticGuard, bundle, browser, backend }) {
  const rows = [];
  const pushEval = (category, key, rule, actual, extra = {}) => {
    if (!rule) return;
    const res = compareRule(actual, rule, extra);
    rows.push({
      category,
      key,
      label: rule.label || `${category}.${key}`,
      budgetText: formatOp(rule.operator, rule.limit, rule.unit),
      actual,
      actualText: formatActual(actual, rule.unit),
      passed: res.passed,
      stretchPassed: res.stretchPassed,
      note: res.note,
    });
  };

  if (staticGuard && budgetsDoc.budgets.staticGuard) {
    const sg = budgetsDoc.budgets.staticGuard;
    const firstViolation = staticGuard.violations?.[0];
    pushEval("staticGuard", "violations", sg.violations, staticGuard.violationCount, {
      note: firstViolation
        ? `${firstViolation.file}:${firstViolation.line} [${firstViolation.rule}]`
        : `${staticGuard.scannedFiles} files scanned in ${staticGuard.elapsedMs}ms`,
    });
  }

  if (bundle) {
    const b = budgetsDoc.budgets.bundle;
    pushEval("bundle", "appChunkRawKB", b.appChunkRawKB, bundle.appChunk.rawKB, {
      note: bundle.appChunk.file,
    });
    pushEval("bundle", "indexPreloadJsRawKB", b.indexPreloadJsRawKB, bundle.indexPreloadJs.rawKB, {
      note: `${bundle.indexPreloadJs.fileCount} files (${bundle.indexPreloadJs.gzipKB} kB gzip)`,
    });
    pushEval("bundle", "criticalBootJsRawKB", b.criticalBootJsRawKB, bundle.criticalBootJs.rawKB, {
      note: `${bundle.criticalBootJs.fileCount} files (${bundle.criticalBootJs.gzipKB} kB gzip)`,
    });
    pushEval("bundle", "circularChunkWarnings", b.circularChunkWarnings, bundle.circularChunkWarnings, {
      note: bundle.circularChunkDetails[0] || "clean chunk graph",
    });
  }

  if (browser) {
    const br = budgetsDoc.budgets.browser;
    pushEval("browser", "coldFcpMs", br.coldFcpMs, browser.cold.fcpMs);
    pushEval("browser", "coldLcpMs", br.coldLcpMs, browser.cold.lcpMs, {
      note: browser.cold.lcpElement ? `el=${browser.cold.lcpElement}` : "",
    });
    pushEval("browser", "warmLcpMs", br.warmLcpMs, browser.derived.warmLcpMs ?? browser.warm.lcpMs, {
      note: browser.warm.lcpElement ? `el=${browser.warm.lcpElement}` : "",
    });
    pushEval(
      "browser",
      "coldBootTbtMs",
      br.coldBootTbtMs,
      browser.derived.coldBootTbtMs ?? browser.cold.longTasksSummary.totalBlockingTimeMs,
      {
        note: `longTasks=${browser.cold.longTasksSummary.count}, max=${browser.cold.longTasksSummary.maxMs}ms`,
      },
    );
    pushEval("browser", "coldDomNodes", br.coldDomNodes, browser.cold.domNodes);
    pushEval("browser", "postSweepDomNodes", br.postSweepDomNodes, browser.derived.postSweepDomNodes, {
      note: `cold=${browser.cold.domNodes}`,
    });
    pushEval("browser", "coldJsHeapUsedMB", br.coldJsHeapUsedMB, browser.cold.cdp.jsHeapUsedMB);
    pushEval(
      "browser",
      "coldMp4WallpaperRequests",
      br.coldMp4WallpaperRequests,
      browser.cold.network.mp4WallpaperRequests,
      {
        note: `${browser.cold.network.mp4WallpaperKB} KB .mp4, activeVideos=${browser.cold.activeVideoElements}`,
      },
    );

    const ix = budgetsDoc.budgets.interactions;
    pushEval("interactions", "typingResumeInpMs", ix.typingResumeInpMs, browser.derived.typingResumeInpMs, {
      note: `fps=${browser.derived.typingResumeAvgFps}`,
    });
    pushEval("interactions", "typingResumeTbtMs", ix.typingResumeTbtMs, browser.derived.typingResumeTbtMs);
    pushEval("interactions", "scrollAtlasAvgFps", ix.scrollAtlasAvgFps, browser.derived.scrollAtlasAvgFps);
    pushEval("interactions", "scrollAtlasTbtMs", ix.scrollAtlasTbtMs, browser.derived.scrollAtlasTbtMs);
    pushEval("interactions", "panAtlasAvgFps", ix.panAtlasAvgFps, browser.derived.panAtlasAvgFps, {
      note: `inp=${browser.derived.panAtlasInpMs ?? 0}ms`,
    });
    pushEval("interactions", "panAtlasTbtMs", ix.panAtlasTbtMs, browser.derived.panAtlasTbtMs);
    pushEval(
      "interactions",
      "workspaceSwitchMaxTbtMs",
      ix.workspaceSwitchMaxTbtMs,
      browser.derived.workspaceSwitchMaxTbtMs,
      {
        note: browser.derived.workspaceSwitchSlowestProbe
          ? `slowest=${browser.derived.workspaceSwitchSlowestProbe}`
          : "",
      },
    );
  }

  if (backend) {
    const be = budgetsDoc.budgets.backend;
    pushEval("backend", "atlasBrowseWarmP50Ms", be.atlasBrowseWarmP50Ms, backend.atlasBrowse.warmTotalP50Ms, {
      note: `ttfbP50=${backend.atlasBrowse.warmTtfbP50Ms}ms, cold=${backend.atlasBrowse.coldTotalMs}ms`,
    });
    pushEval("backend", "atlasBrowseWireMiB", be.atlasBrowseWireMiB, backend.atlasBrowse.wireMiB, {
      encoding: backend.atlasBrowse.contentEncoding,
      decompressValid: backend.atlasBrowse.decompressValid,
      note:
        backend.atlasBrowse.wireMiB < 0.05 && backend.atlasBrowse.wireKB
          ? `${backend.atlasBrowse.wireKB} KiB`
          : undefined,
    });
    if (be.atlasBrowseUnchangedP50Ms) {
      const unch = backend.atlasBrowseUnchanged;
      pushEval("backend", "atlasBrowseUnchangedP50Ms", be.atlasBrowseUnchangedP50Ms, unch?.warmTotalP50Ms ?? null, {
        note: unch?.valid
          ? `kind=${unch.kind}, ttfbP50=${unch.warmTtfbP50Ms}ms`
          : `invalid kind=${String(unch?.kind ?? "none")} status=${unch?.status ?? 0}`,
      });
    }
    if (be.atlasBrowseUnchangedWireBytes) {
      const unch = backend.atlasBrowseUnchanged;
      pushEval(
        "backend",
        "atlasBrowseUnchangedWireBytes",
        be.atlasBrowseUnchangedWireBytes,
        unch?.wireBytes ?? null,
        {
          note: unch?.valid
            ? `kind=${unch.kind}, encoding=${unch.contentEncoding}`
            : `invalid kind=${String(unch?.kind ?? "none")} status=${unch?.status ?? 0}`,
        },
      );
    }
    pushEval("backend", "serverTimingPresent", be.serverTimingPresent, backend.telemetry.serverTimingPresent, {
      note: backend.atlasBrowse.serverTiming || "missing",
    });
    pushEval(
      "backend",
      "agentPerfTelemetryValid",
      be.agentPerfTelemetryValid,
      backend.telemetry.agentPerf.valid,
      {
        note: backend.telemetry.agentPerf.valid
          ? backend.telemetry.webGatewayAgentPerf?.skippedInCi
            ? "mode=ci-ephemeral"
            : `gateway=${backend.telemetry.webGatewayAgentPerf.valid ? "ok" : "warn"}`
          : backend.telemetry.agentPerf.reason,
      },
    );
    pushEval("backend", "jobPerfTelemetryValid", be.jobPerfTelemetryValid, backend.telemetry.jobPerf.valid, {
      note: backend.telemetry.jobPerf.valid
        ? `routes=${backend.telemetry.jobPerf.summary.routeCount}`
        : backend.telemetry.jobPerf.reason,
    });
    pushEval("backend", "openJobRepoReadOnlyMs", be.openJobRepoReadOnlyMs, backend.openJobRepoReadOnlyMs, {
      note: backend.syntheticDb
        ? `synthetic sqlite (${backend.sqlite.sizeMB} MB)`
        : `${backend.sqlite.sizeMB} MB jobs.sqlite`,
    });
    if (be.sqliteQueryPlanScans) {
      const qp = backend.sqlite.queryPlans;
      const v8 = backend.sqlite.v8Indexes;
      const jm = backend.sqlite.pragmas?.journalMode;
      const sync = backend.sqlite.pragmas?.synchronous;
      pushEval("backend", "sqliteQueryPlanScans", be.sqliteQueryPlanScans, qp?.gateFailureCount ?? null, {
        note: qp
          ? `wal=${jm === "wal"}, sync=${sync}, v8Idx=${v8?.present ?? 0}/${v8?.expected ?? 6}, indexed=${qp.indexBackedCount}/${qp.checked}`
          : "missing queryPlans",
      });
    }
    if (be.desktopRuntimeCachingValid) {
      const dr = backend.desktopRuntime;
      pushEval("backend", "desktopRuntimeCachingValid", be.desktopRuntimeCachingValid, dr?.valid ?? false, {
        note: dr?.valid
          ? `${dr.assetFile} (${dr.contentEncoding}, immutable, ETag->${dr.notModifiedStatus})`
          : dr?.reason || "desktop runtime check missing",
      });
    }
  }

  return rows;
}

export function buildMarkdownReport({
  timestamp,
  ci,
  reportOnly,
  evaluations,
  staticGuard,
  bundle,
  browser,
  backend,
}) {
  const passedCount = evaluations.filter((e) => e.passed).length;
  const statusBanner =
    passedCount === evaluations.length
      ? `PASS (${passedCount}/${evaluations.length} budgets green)`
      : `FAIL (${passedCount}/${evaluations.length} budgets passed)`;
  const modeText = ci
    ? "ci (deterministic static + dist + synthetic sqlite/http)"
    : reportOnly
      ? "bench (report-only)"
      : "gate (enforced)";

  const lines = [
    `# BetterMe Performance Benchmark & Regression Gate`,
    ``,
    `- **Timestamp**: \`${timestamp}\``,
    `- **Mode**: \`${modeText}\``,
    `- **Result**: **${statusBanner}**`,
    ``,
    `## 1. Budget Gate Summary`,
    ``,
    `| Status | Metric | Budget | Measured | Details |`,
    `| :---: | :--- | ---: | ---: | :--- |`,
  ];

  for (const row of evaluations) {
    const icon = row.passed ? "PASS" : "FAIL";
    lines.push(
      `| **${icon}** | ${row.label} | \`${row.budgetText}\` | **\`${row.actualText}\`** | ${row.note || "—"} |`,
    );
  }

  if (staticGuard) {
    lines.push(
      ``,
      `## 2. Static Performance Anti-Pattern Guard`,
      ``,
      `- **Scanned Files**: \`${staticGuard.scannedFiles}\` in \`${staticGuard.elapsedMs} ms\``,
      `- **Violations**: \`${staticGuard.violationCount}\``,
    );
    for (const v of staticGuard.violations ?? []) {
      lines.push(`  - \`${v.file}:${v.line}:${v.column}\` [\`${v.rule}\`] ${v.message}`);
    }
  }

  if (bundle) {
    lines.push(
      ``,
      `## 3. Production Bundle Breakdown`,
      ``,
      `- **Build Duration**: \`${bundle.viteReportedSec ?? bundle.buildWallSec ?? "reused-dist"}s\` (\`${bundle.jsChunkCount}\` JS chunks, \`${bundle.cssChunkCount}\` CSS chunks, check \`${bundle.checkElapsedMs} ms\`)`,
      `- **Circular Chunk Warnings**: \`${bundle.circularChunkWarnings}\``,
      `- **Dynamic/Static Mixed Import Warnings**: \`${bundle.dynamicStaticMixWarnings}\``,
      `- **\`App\` Entry Chunk**: \`${bundle.appChunk.rawKB} kB\` raw / \`${bundle.appChunk.gzipKB} kB\` gzip (\`${bundle.appChunk.file}\`)`,
      `- **\`desktop-shell\` Chunk**: \`${bundle.desktopShellChunk.rawKB} kB\` raw / \`${bundle.desktopShellChunk.gzipKB} kB\` gzip (\`${bundle.desktopShellChunk.file}\`)`,
      `- **\`index.html\` Preload JS**: \`${bundle.indexPreloadJs.rawKB} kB\` raw / \`${bundle.indexPreloadJs.gzipKB} kB\` gzip (\`${bundle.indexPreloadJs.fileCount}\` files)`,
      `- **Critical Boot JS**: \`${bundle.criticalBootJs.rawKB} kB\` raw / \`${bundle.criticalBootJs.gzipKB} kB\` gzip`,
    );
  }

  if (browser) {
    lines.push(
      ``,
      `## 4. Live Browser Navigation & Interactive Jank Probes (\`1440x900\`)`,
      ``,
      `- **Cold Boot (\`?workspace=resume\`)**: TTFB \`${browser.cold.ttfbMs} ms\`, FCP \`${browser.cold.fcpMs} ms\`, LCP \`${browser.cold.lcpMs} ms\` (\`${browser.cold.lcpElement || "n/a"}\`), DOM \`${browser.cold.domNodes}\`, Heap \`${browser.cold.cdp.jsHeapUsedMB} MB\`, Long Tasks \`${browser.cold.longTasksSummary.count}\` (TBT \`${browser.cold.longTasksSummary.totalBlockingTimeMs} ms\`)`,
      `- **Warm Reload**: FCP \`${browser.warm.fcpMs} ms\`, LCP \`${browser.warm.lcpMs} ms\`, DOM \`${browser.warm.domNodes}\`, Heap \`${browser.warm.cdp.jsHeapUsedMB} MB\`, TBT \`${browser.warm.longTasksSummary.totalBlockingTimeMs} ms\``,
      `- **Post-Sweep Retained DOM (\`?workspace=resume\`)**: \`${browser.derived.postSweepDomNodes} nodes\``,
      `- **Atlas Reload Snapshot Cache (\`?workspace=atlas\`)**: ${browser.atlasReloadCache?.probed ? `wire \`${browser.atlasReloadCache.wireBytes ?? "n/a"} B\` (\`kind=${browser.atlasReloadCache.kind ?? "n/a"}\`, \`snapshotCursor=${browser.atlasReloadCache.sentSnapshotCursor}\`, \`hitUnder2KB=${browser.atlasReloadCache.cacheHitUnder2KB}\`, \`${browser.atlasReloadCache.durationMs ?? "n/a"} ms\`)` : "`not probed`"}`,
      `- **Cold Network**: \`${browser.cold.network.totalRequests}\` reqs / \`${browser.cold.network.totalKB} KB\` (\`.mp4\` wallpaper downloads: \`${browser.cold.network.mp4WallpaperRequests}\`)`,
      `- **In-App Perf Telemetry (\`window.__BETTERME_PERF__\`)**: \`${browser.inAppTelemetry.available ? "available" : "not mounted"}\`, menu-bar trigger: \`${browser.inAppTelemetry.menuBarTriggerPresent ? "present" : "missing"}\`, console errors: \`${browser.consoleErrorCount}\``,
      ``,
      `| Probe | INP Max | Avg FPS | P95 Frame | Max Frame | Long Tasks (Max / TBT) | DOM Nodes |`,
      `| :--- | ---: | ---: | ---: | ---: | ---: | ---: |`,
    );
    for (const p of browser.probes) {
      lines.push(
        `| \`${p.probe}\` | \`${p.inpMaxMs} ms\` | \`${p.frames.avgFps}\` | \`${p.frames.p95Ms} ms\` | \`${p.frames.maxMs} ms\` | \`${p.longTasks.count}\` (\`${p.longTasks.maxMs} ms\` / \`${p.longTasks.totalBlockingTimeMs} ms\`) | \`${p.domNodes}\` |`,
      );
    }
  }

  if (backend) {
    const qp = backend.sqlite.queryPlans;
    const v8 = backend.sqlite.v8Indexes;
    lines.push(
      ``,
      `## 5. Backend HTTP, Compression, SQLite & Runtime Telemetry`,
      ``,
      `- **Targets**: job-service=\`${backend.jobServiceTarget}\`, agent-host=\`${backend.agentHostTarget}\``,
      `- **\`openJobRepository(readOnly)\`**: \`${backend.openJobRepoReadOnlyMs} ms\` (\`${backend.sqlite.sizeMB} MB\` \`jobs.sqlite\`, \`journal_mode=${backend.sqlite.pragmas?.journalMode}\`, \`synchronous=${backend.sqlite.pragmas?.synchronous}\`)`,
      `- **SQLite V8 Indexes & Query Plans**: \`${v8?.present ?? 0}/${v8?.expected ?? 6}\` V8 indexes present, \`${qp?.indexBackedCount ?? 0}/${qp?.checked ?? 6}\` hot queries index-backed, \`${qp?.unexpectedFullTableScans ?? 0}\` full-table scans`,
      `- **\`POST /api/v1/atlas/browse\`**: warm P50 \`${backend.atlasBrowse.warmTotalP50Ms} ms\` (TTFB \`${backend.atlasBrowse.warmTtfbP50Ms} ms\`), wire \`${backend.atlasBrowse.wireMiB} MiB\` / \`${backend.atlasBrowse.wireKB} KiB\` (\`${backend.atlasBrowse.contentEncoding}\`), \`Server-Timing: ${backend.atlasBrowse.serverTiming || "none"}\``,
      `- **\`POST /api/v1/atlas/browse\` (unchanged snapshot)**: valid=\`${backend.atlasBrowseUnchanged?.valid ?? false}\`, kind=\`${backend.atlasBrowseUnchanged?.kind ?? "n/a"}\`, P50 \`${backend.atlasBrowseUnchanged?.warmTotalP50Ms ?? "n/a"} ms\`, wire \`${backend.atlasBrowseUnchanged?.wireBytes ?? "n/a"} B\``,
      `- **Desktop Runtime Packaged Server**: valid=\`${backend.desktopRuntime?.valid ?? false}\`, asset=\`${backend.desktopRuntime?.assetFile ?? "n/a"}\` (\`${backend.desktopRuntime?.contentEncoding ?? "none"}\`, \`${backend.desktopRuntime?.brotliBytes ?? 0} B\`, \`${backend.desktopRuntime?.cacheControl ?? "none"}\`, \`ETag -> ${backend.desktopRuntime?.notModifiedStatus ?? 0}\`)`,
      `- **Telemetry Endpoints**: \`/api/v1/perf\`=\`${backend.telemetry.jobPerf.valid}\`, \`/api/v1/agent/perf\`=\`${backend.telemetry.agentPerf.valid}\`${backend.telemetry.webGatewayAgentPerf?.skippedInCi ? "" : ` (gateway proxy=\`${backend.telemetry.webGatewayAgentPerf.valid}\`)`}`,
    );
  }

  lines.push(``);
  return lines.join("\n");
}

function printConsoleTable(evaluations, allPassed, reportOnly) {
  console.log("\n=== BetterMe Performance Budget Gate ===");
  for (const row of evaluations) {
    const badge = row.passed ? "[PASS]" : "[FAIL]";
    const detail = row.note ? `  (${row.note})` : "";
    console.log(
      `${badge} ${row.label.padEnd(52)} budget ${row.budgetText.padEnd(16)} measured ${row.actualText}${detail}`,
    );
  }
  const passedCount = evaluations.filter((e) => e.passed).length;
  console.log(
    `\nSummary: ${passedCount}/${evaluations.length} budgets passed${reportOnly ? " (--report-only mode)" : ""}.`,
  );
  if (!allPassed && !reportOnly) {
    console.error("Performance gate FAILED: one or more budgets exceeded.");
  }
}

export async function runPerfGate(rawOptions = {}) {
  const repoRoot = rawOptions.repoRoot ?? REPO_ROOT;
  const budgetsPath = rawOptions.budgetsPath ?? BUDGETS_PATH;
  const outputDir = rawOptions.outputDir ?? path.join(repoRoot, "output", "perf-bench");
  const stepSummaryPath = rawOptions.stepSummaryPath ?? process.env.GITHUB_STEP_SUMMARY;
  const quiet = Boolean(rawOptions.quiet);

  const ci = Boolean(rawOptions.ci);
  const reportOnly = Boolean(rawOptions.reportOnly);
  const reuseDist = ci || Boolean(rawOptions.reuseDist);
  const skipBuild = reuseDist || Boolean(rawOptions.skipBuild);
  const strictLive = !ci && Boolean(rawOptions.strictLive);
  const only =
    rawOptions.only ??
    (ci ? new Set(["static", "bundle", "backend"]) : new Set(["static", "bundle", "backend", "browser"]));

  const budgetsDoc = JSON.parse(fs.readFileSync(budgetsPath, "utf8"));
  fs.mkdirSync(outputDir, { recursive: true });

  let staticGuard = null;
  let bundle = null;
  let backend = null;
  let browser = null;

  if (only.has("static")) {
    if (!quiet) console.log("[perf-bench] Running static performance anti-pattern guard...");
    staticGuard = runStaticPerfGuard({ repoRoot });
  }

  if (only.has("bundle")) {
    if (!quiet) console.log(`[perf-bench] Inspecting Vite production bundle${reuseDist ? " (--reuse-dist)" : ""}...`);
    bundle = await runBundleCheck({
      repoRoot,
      reuseDist,
      skipBuild,
      outputDir,
      budgetsPath,
    });
  }

  if (only.has("backend")) {
    if (!quiet) {
      console.log(
        `[perf-bench] Benchmarking backend HTTP, Brotli, telemetry & SQLite${ci ? " (--ci synthetic)" : ""}...`,
      );
    }
    backend = await runBackendBench({
      repoRoot,
      ci,
      strictLive,
    });
  }

  if (only.has("browser") && !ci) {
    const explicitWebUrl = rawOptions.baseUrl ?? process.env.PERF_WEB_URL;
    const distHtml = path.join(repoRoot, "apps/web/dist/index.html");
    const desktopServerPath = path.join(repoRoot, "apps/desktop/src/runtime/server.ts");
    const dbPath = path.join(
      process.env.BETTERME_DATA_DIR ||
        (process.platform === "darwin"
          ? path.join(os.homedir(), "Library", "Application Support", "BetterMe")
          : process.platform === "win32"
            ? path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "BetterMe")
            : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "BetterMe")),
      "job-atlas",
      "jobs.sqlite",
    );

    if (!explicitWebUrl && fs.existsSync(distHtml) && fs.existsSync(desktopServerPath) && fs.existsSync(dbPath)) {
      if (!quiet) {
        console.log(
          "[perf-bench] Running Playwright cold/warm navigation & jank probes against production dist + createDesktopRuntimeServer (1440x900)...",
        );
      }
      const { tsImport } = await import("tsx/esm/api");
      const { openJobRepository } = await tsImport(
        pathToFileURL(path.join(repoRoot, "apps/job-service/src/repository.ts")).href,
        import.meta.url,
      );
      const { createJobApplication } = await tsImport(
        pathToFileURL(path.join(repoRoot, "apps/job-service/src/application.ts")).href,
        import.meta.url,
      );
      const { createJobHttpServer } = await tsImport(
        pathToFileURL(path.join(repoRoot, "apps/job-service/src/http.ts")).href,
        import.meta.url,
      );
      const { createDesktopRuntimeServer } = await tsImport(
        pathToFileURL(desktopServerPath).href,
        import.meta.url,
      );

      const jobToken = "perf-prod-dist-job-token-0123456789abcdef01234";
      const agentToken = "perf-prod-dist-agent-token-0123456789abcdef012";
      const distPort = await new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once("error", reject);
        probe.listen(0, "127.0.0.1", () => {
          const port = probe.address().port;
          probe.close((err) => (err ? reject(err) : resolve(port)));
        });
      });
      const distOrigin = `http://127.0.0.1:${distPort}`;
      const origins = [distOrigin];

      const roRepo = openJobRepository(dbPath, { readOnly: true });
      const jobApp = createJobApplication({ repository: roRepo, backgroundEnrichment: false });
      const jobSrv = createJobHttpServer({
        registry: jobApp.registry,
        health: jobApp.health,
        token: jobToken,
        allowedOrigins: origins,
        host: "127.0.0.1",
        port: 0,
      });
      const jobAddr = await jobSrv.listen();
      const jobUrl = `http://127.0.0.1:${jobAddr.port}`;
      const srv = createDesktopRuntimeServer({
        root: path.join(repoRoot, "apps/web/dist"),
        origins,
        agentEndpoint: process.env.PERF_AGENT_URL ?? "http://127.0.0.1:5179",
        jobEndpoint: jobUrl,
        agentToken,
        jobToken,
      });

      const serverBrowseObservations = [];
      srv.on("request", (req, res) => {
        if (req.method !== "POST" || !(req.url || "").startsWith("/api/v1/atlas/browse")) return;
        const started = performance.now();
        let bytes = 0;
        const origWrite = res.write.bind(res);
        const origEnd = res.end.bind(res);
        res.write = (chunk, ...rest) => {
          if (chunk) bytes += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(String(chunk));
          return origWrite(chunk, ...rest);
        };
        res.end = (chunk, ...rest) => {
          if (chunk) bytes += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(String(chunk));
          const clHeader = res.getHeader("content-length");
          const wireBytes = clHeader && /^\d+$/.test(String(clHeader)) ? Number(clHeader) : bytes;
          serverBrowseObservations.push({
            status: res.statusCode,
            wireBytes,
            kind: wireBytes < 2048 && res.statusCode === 200 ? "unchanged" : "view",
            durationMs: Number((performance.now() - started).toFixed(2)),
          });
          return origEnd(chunk, ...rest);
        };
      });

      await new Promise((resolve) => srv.listen(distPort, "127.0.0.1", resolve));
      // Pre-warm the read-only job-service browse projection cache so switch:atlas does not race cold SQLite projection during switch:opportunities.
      await fetch(`${jobUrl}/api/v1/atlas/browse`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${jobToken}`,
          Origin: distOrigin,
          "Content-Type": "application/json",
        },
        body: "{}",
      })
        .then((r) => r.body?.cancel().catch(() => {}))
        .catch(() => {});
      try {
        browser = await runBrowserBench({
          repoRoot,
          baseUrl: distOrigin,
          outputDir,
          screenshotPath: rawOptions.screenshotPath,
          observeServerBrowse: () => serverBrowseObservations,
        });
      } finally {
        srv.closeAllConnections?.();
        await new Promise((resolve) => srv.close(resolve));
        await jobSrv.close().catch(() => {});
        await jobApp.shutdown().catch(() => {});
        roRepo.close();
      }
    } else {
      if (!quiet) console.log("[perf-bench] Running Playwright cold/warm navigation & jank probes (1440x900)...");
      browser = await runBrowserBench({
        repoRoot,
        baseUrl: explicitWebUrl,
        outputDir,
        screenshotPath: rawOptions.screenshotPath,
      });
    }
  }

  const evaluations = evaluateAllBudgets(budgetsDoc, { staticGuard, bundle, browser, backend });
  const allPassed = evaluations.every((e) => e.passed);
  const timestamp = new Date().toISOString();

  const jsonPayload = {
    timestamp,
    ci,
    reportOnly,
    allPassed,
    passedCount: evaluations.filter((e) => e.passed).length,
    totalBudgets: evaluations.length,
    evaluations,
    staticGuard,
    bundle,
    backend,
    browser,
  };

  const baseName = ci ? "ci-latest" : "latest";
  const outJsonPath = path.join(outputDir, `${baseName}.json`);
  const outMdPath = path.join(outputDir, `${baseName}.md`);
  const markdownReport = buildMarkdownReport({
    timestamp,
    ci,
    reportOnly,
    evaluations,
    staticGuard,
    bundle,
    browser,
    backend,
  });

  fs.writeFileSync(outJsonPath, JSON.stringify(jsonPayload, null, 2), "utf8");
  fs.writeFileSync(outMdPath, markdownReport, "utf8");

  if (stepSummaryPath && stepSummaryPath.trim().length > 0) {
    fs.mkdirSync(path.dirname(path.resolve(stepSummaryPath)), { recursive: true });
    fs.appendFileSync(stepSummaryPath, `${markdownReport}\n`, "utf8");
  }

  if (!quiet) {
    printConsoleTable(evaluations, allPassed, reportOnly);
    console.log(`Artifacts written to:\n  - ${outJsonPath}\n  - ${outMdPath}`);
    if (stepSummaryPath && stepSummaryPath.trim().length > 0) {
      console.log(`  - Appended GitHub Actions summary -> ${stepSummaryPath}`);
    }
  }

  return {
    ...jsonPayload,
    outJsonPath,
    outMdPath,
    markdownReport,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  runPerfGate(opts)
    .then((res) => {
      if (!res.allPassed && !opts.reportOnly) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error("[perf-bench] Fatal error:", err);
      process.exit(1);
    });
}
