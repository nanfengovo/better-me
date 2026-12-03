import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

function findBrowserExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const home = os.homedir();
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  const pwCache = path.join(home, "Library", "Caches", "ms-playwright");
  if (fs.existsSync(pwCache)) {
    for (const dir of fs.readdirSync(pwCache).filter((d) => d.startsWith("chromium-")).sort().reverse()) {
      candidates.push(
        path.join(
          pwCache,
          dir,
          "chrome-mac-arm64",
          "Google Chrome for Testing.app",
          "Contents",
          "MacOS",
          "Google Chrome for Testing",
        ),
      );
      candidates.push(
        path.join(
          pwCache,
          dir,
          "chrome-mac",
          "Chromium.app",
          "Contents",
          "MacOS",
          "Chromium",
        ),
      );
    }
  }
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error("No Chrome/Chromium executable found. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.");
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}

const PERF_INIT_SCRIPT = () => {
  window.__BM_PERF = {
    paints: {},
    lcp: 0,
    lcpElement: "",
    longTasks: [],
    events: [],
    phase: "boot",
  };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__BM_PERF.paints[e.name] = Number(e.startTime.toFixed(2));
      }
    }).observe({ type: "paint", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__BM_PERF.lcp = Number(e.startTime.toFixed(2));
        window.__BM_PERF.lcpElement = e.element
          ? `${e.element.tagName}.${(e.element.className || "").toString().slice(0, 40)}`
          : "";
      }
    }).observe({ type: "largest-contentful-paint", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__BM_PERF.longTasks.push({
          phase: window.__BM_PERF.phase,
          startTime: Number(e.startTime.toFixed(2)),
          duration: Number(e.duration.toFixed(2)),
        });
      }
    }).observe({ type: "longtask", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__BM_PERF.events.push({
          phase: window.__BM_PERF.phase,
          name: e.name,
          duration: Number(e.duration.toFixed(2)),
        });
      }
    }).observe({ type: "event", durationThreshold: 16, buffered: true });
  } catch {}

  window.__startFrameMeter = () => {
    const frames = [];
    let running = true;
    let last = performance.now();
    function loop(now) {
      if (!running) return;
      frames.push(now - last);
      last = now;
      requestAnimationFrame(loop);
    }
    requestAnimationFrame((now) => {
      last = now;
      requestAnimationFrame(loop);
    });
    window.__stopFrameMeter = () => {
      running = false;
      return frames;
    };
  };
};

async function getCdpMetrics(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const map = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  return {
    jsHeapUsedMB: Number(((map.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2)),
    jsHeapTotalMB: Number(((map.JSHeapTotalSize || 0) / (1024 * 1024)).toFixed(2)),
    cdpNodes: map.Nodes || 0,
    layoutCount: map.LayoutCount || 0,
    recalcStyleCount: map.RecalcStyleCount || 0,
    taskDurationSec: Number((map.TaskDuration || 0).toFixed(3)),
  };
}

function summarizeLongTasks(tasks) {
  const durations = tasks.map((t) => t.duration);
  const tbt = durations.reduce((acc, d) => acc + Math.max(0, d - 50), 0);
  return {
    count: tasks.length,
    maxMs: durations.length ? Number(Math.max(...durations).toFixed(2)) : 0,
    totalBlockingTimeMs: Number(tbt.toFixed(2)),
  };
}

function summarizeFrames(frames) {
  if (!frames.length) {
    return {
      frameCount: 0,
      avgFps: 0,
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
      droppedOver16ms: 0,
      jankOver50ms: 0,
    };
  }
  const totalMs = frames.reduce((a, b) => a + b, 0);
  return {
    frameCount: frames.length,
    avgFps: totalMs > 0 ? Number(((frames.length * 1000) / totalMs).toFixed(1)) : 0,
    p50Ms: percentile(frames, 50),
    p95Ms: percentile(frames, 95),
    maxMs: Number(Math.max(...frames).toFixed(2)),
    droppedOver16ms: frames.filter((f) => f > 18).length,
    jankOver50ms: frames.filter((f) => f > 50).length,
  };
}

async function runProbe(page, name, fn) {
  const beforeIdx = await page.evaluate((n) => {
    window.__BM_PERF.phase = n;
    window.__startFrameMeter();
    return {
      ltLen: window.__BM_PERF.longTasks.length,
      evLen: window.__BM_PERF.events.length,
    };
  }, name);
  const t0 = performance.now();
  await fn();
  await page.waitForTimeout(300);
  const wallMs = Number((performance.now() - t0).toFixed(2));
  const after = await page.evaluate(({ ltLen, evLen }) => {
    const frames = window.__stopFrameMeter ? window.__stopFrameMeter() : [];
    const newLt = window.__BM_PERF.longTasks.slice(ltLen);
    const newEv = window.__BM_PERF.events.slice(evLen);
    return {
      frames,
      newLt,
      newEv,
      domNodes: document.querySelectorAll("*").length,
    };
  }, beforeIdx);

  const maxEventMs = after.newEv.length
    ? Number(Math.max(...after.newEv.map((e) => e.duration)).toFixed(2))
    : 0;
  return {
    probe: name,
    wallMs,
    domNodes: after.domNodes,
    inpMaxMs: maxEventMs,
    longTasks: summarizeLongTasks(after.newLt),
    frames: summarizeFrames(after.frames),
  };
}

async function dismissBootAndGuides(page) {
  for (let round = 0; round < 3; round++) {
    const clicked = await page.evaluate(() => {
      const actions = [];
      for (const b of Array.from(document.querySelectorAll("button"))) {
        const txt = (b.textContent || "").trim();
        const aria = (b.getAttribute("aria-label") || "").trim();
        if (
          /跳过动画|Skip animation|跳过引导|稍后再说|开始使用|我知道了|关闭引导|Skip|Dismiss/i.test(txt) ||
          /关闭引导|Close guide/i.test(aria)
        ) {
          b.click();
          actions.push(txt || aria);
        }
      }
      return actions;
    });
    if (!clicked.length) break;
    await page.waitForTimeout(250);
  }
}

function analyzeNetwork(allSentInPhase, finishedInPhase) {
  let jsBytes = 0;
  let jsCount = 0;
  let cssBytes = 0;
  let cssCount = 0;
  let apiBytes = 0;
  let apiCount = 0;
  let totalBytes = 0;
  let mp4Bytes = 0;

  for (const r of finishedInPhase) {
    const bytes = r.encodedBytes || 0;
    totalBytes += bytes;
    const isJs = r.type === "Script" || /\.(m?js|tsx?)(\?|$)/.test(r.url);
    const isCss = r.type === "Stylesheet" || /\.css(\?|$)/.test(r.url);
    const isApi =
      r.type === "Fetch" ||
      r.type === "XHR" ||
      r.url.includes("/api/") ||
      r.url.includes(":5178") ||
      r.url.includes(":5179");
    if (isJs) {
      jsCount++;
      jsBytes += bytes;
    }
    if (isCss) {
      cssCount++;
      cssBytes += bytes;
    }
    if (isApi) {
      apiCount++;
      apiBytes += bytes;
    }
    if (/\.mp4(\?|$)/i.test(r.url)) {
      mp4Bytes += bytes;
    }
  }

  // Count ALL .mp4 requests initiated during this phase (including range/streaming requests)
  const mp4SentUrls = allSentInPhase
    .filter((r) => /\.mp4(\?|$)/i.test(r.url))
    .map((r) => r.url);

  const seenKeys = new Map();
  for (const r of allSentInPhase) {
    const cleanUrl = r.url.replace(/[?&]t=\d+/, "");
    const key = `${r.method} ${cleanUrl} ${r.postData}`;
    seenKeys.set(key, (seenKeys.get(key) || 0) + 1);
  }
  const duplicates = [...seenKeys.entries()]
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([key, count]) => ({ request: key.slice(0, 140), count }));

  const largest = [...finishedInPhase]
    .sort((a, b) => (b.encodedBytes || 0) - (a.encodedBytes || 0))
    .slice(0, 10)
    .map((r) => ({
      type: r.type,
      url: r.url.slice(0, 110),
      kb: Number(((r.encodedBytes || 0) / 1024).toFixed(1)),
      durationMs: r.durationMs,
    }));

  const apiCalls = finishedInPhase
    .filter(
      (r) =>
        r.type === "Fetch" ||
        r.type === "XHR" ||
        r.url.includes("/api/") ||
        r.url.includes(":5178") ||
        r.url.includes(":5179"),
    )
    .map((r) => ({
      method: r.method,
      url: r.url.slice(0, 110),
      status: r.status,
      kb: Number(((r.encodedBytes || 0) / 1024).toFixed(1)),
      ttfbMs: r.ttfbMs,
      durationMs: r.durationMs,
      serverTiming: r.headers?.serverTiming || "",
    }));

  return {
    totalRequests: allSentInPhase.length,
    finishedRequests: finishedInPhase.length,
    totalKB: Number((totalBytes / 1024).toFixed(1)),
    jsCount,
    jsKB: Number((jsBytes / 1024).toFixed(1)),
    cssCount,
    cssKB: Number((cssBytes / 1024).toFixed(1)),
    apiCount,
    apiKB: Number((apiBytes / 1024).toFixed(1)),
    mp4WallpaperRequests: mp4SentUrls.length,
    mp4WallpaperUrls: mp4SentUrls,
    mp4WallpaperKB: Number((mp4Bytes / 1024).toFixed(1)),
    duplicates,
    largest,
    apiCalls,
  };
}

export async function runBrowserBench(options = {}) {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const baseUrl = (options.baseUrl ?? process.env.PERF_WEB_URL ?? "http://localhost:5173").replace(/\/$/, "");
  const outputDir = options.outputDir ?? path.join(repoRoot, "output", "perf-bench");
  const screenshotPath = options.screenshotPath ?? path.join(outputDir, "workbench-1440x900.png");

  const require = createRequire(path.join(repoRoot, "apps", "web", "package.json"));
  const { chromium } = require("playwright-core");
  const executablePath = findBrowserExecutable();

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      "--window-size=1440,900",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
    ],
  });

  try {
    // Warm Vite's server-side on-demand TS/TSX transform cache in a disposable context
    // so the subsequent fresh browser context measures real cold-client performance
    // rather than one-time post-edit dev bundler transforms.
    const warmupCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await warmupCtx.route("**/api/v1/agent/**", async (route) => {
        const url = route.request().url();
        if (url.includes("/identity/session") || url.includes("/identity/account")) {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              principal: {
                id: "00000000-0000-4000-8000-000000000001",
                username: "perfprobe",
                displayName: "Perf Probe",
              },
              externalIdentities: [],
            }),
          });
          return;
        }
        const resp = await route.fetch();
        if (resp.status() === 401) {
          await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
          return;
        }
        await route.fulfill({ response: resp });
      });
      const warmPage = await warmupCtx.newPage();
      await warmPage.goto(`${baseUrl}/?workspace=resume`, { waitUntil: "load", timeout: 45000 });
      await warmPage.waitForTimeout(600);
      for (const ws of ["atlas", "opportunities", "autopilot"]) {
        await warmPage.evaluate((id) => {
          document.querySelector(`button[data-dock-app="${id}"]`)?.click();
        }, ws);
        await warmPage.waitForTimeout(350);
      }
    } catch {
      // Best-effort dev server transform warmup
    } finally {
      await warmupCtx.close();
    }

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "light",
    });
    await context.addInitScript(PERF_INIT_SCRIPT);

    let identitySessionCallCount = 0;
    let identityAccountCallCount = 0;
    await context.route("**/api/v1/agent/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/identity/session")) {
        identitySessionCallCount++;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            principal: {
              id: "00000000-0000-4000-8000-000000000001",
              username: "perfprobe",
              displayName: "Perf Probe",
            },
          }),
        });
        return;
      }
      if (url.includes("/identity/account")) {
        identityAccountCallCount++;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            principal: {
              id: "00000000-0000-4000-8000-000000000001",
              username: "perfprobe",
              displayName: "Perf Probe",
            },
            externalIdentities: [],
          }),
        });
        return;
      }
      const resp = await route.fetch();
      if (resp.status() === 401) {
        await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
        return;
      }
      await route.fulfill({ response: resp });
    });

    const page = await context.newPage();
    const consoleErrors = [];
    page.on("pageerror", (err) => consoleErrors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!text.includes("favicon")) consoleErrors.push(text.slice(0, 240));
      }
    });

    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    await cdp.send("Network.enable");

    let netPhase = "cold";
    const netRecords = new Map();
    const allSentRequests = [];
    const finishedRequests = [];

    cdp.on("Network.requestWillBeSent", (ev) => {
      const rec = {
        phase: netPhase,
        url: ev.request.url,
        method: ev.request.method,
        postData: (ev.request.postData || "").slice(0, 120),
        type: ev.type || "Other",
        startTime: ev.timestamp,
        encodedBytes: 0,
      };
      netRecords.set(ev.requestId, rec);
      allSentRequests.push(rec);
    });
    cdp.on("Network.dataReceived", (ev) => {
      const rec = netRecords.get(ev.requestId);
      if (rec) {
        rec.encodedBytes = (rec.encodedBytes || 0) + (ev.encodedDataLength || 0);
      }
    });
    cdp.on("Network.responseReceived", (ev) => {
      const rec = netRecords.get(ev.requestId);
      if (rec) {
        rec.status = ev.response.status;
        rec.headers = {
          contentEncoding:
            ev.response.headers["content-encoding"] || ev.response.headers["Content-Encoding"] || "none",
          cacheControl:
            ev.response.headers["cache-control"] || ev.response.headers["Cache-Control"] || "none",
          serverTiming:
            ev.response.headers["server-timing"] || ev.response.headers["Server-Timing"] || "",
        };
        rec.ttfbMs = ev.response.timing
          ? Number((ev.response.timing.receiveHeadersEnd - ev.response.timing.sendEnd).toFixed(2))
          : 0;
      }
    });
    cdp.on("Network.loadingFinished", (ev) => {
      const rec = netRecords.get(ev.requestId);
      if (rec) {
        if (ev.encodedDataLength) rec.encodedBytes = ev.encodedDataLength;
        rec.durationMs = Number(((ev.timestamp - rec.startTime) * 1000).toFixed(2));
        finishedRequests.push(rec);
      }
    });

    const extractNavMetrics = async () =>
      page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0];
        const resources = performance.getEntriesByType("resource");
        const activeVideos = Array.from(document.querySelectorAll("video")).filter(
          (v) => Boolean(v.currentSrc || v.getAttribute("src")),
        );
        return {
          ttfbMs: nav ? Number((nav.responseStart - nav.requestStart).toFixed(2)) : 0,
          domInteractiveMs: nav ? Number(nav.domInteractive.toFixed(2)) : 0,
          domContentLoadedMs: nav ? Number(nav.domContentLoadedEventEnd.toFixed(2)) : 0,
          loadEventMs: nav ? Number(nav.loadEventEnd.toFixed(2)) : 0,
          fcpMs: window.__BM_PERF.paints["first-contentful-paint"] || 0,
          lcpMs: window.__BM_PERF.lcp || 0,
          lcpElement: window.__BM_PERF.lcpElement || "",
          domNodes: document.querySelectorAll("*").length,
          activeVideoElements: activeVideos.length,
          resourceEntryCount: resources.length,
          longTasks: window.__BM_PERF.longTasks,
        };
      });

    // 1. COLD NAVIGATION (?workspace=resume)
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    const coldStart = performance.now();
    await page.goto(`${baseUrl}/?workspace=resume`, { waitUntil: "load", timeout: 45000 });
    await page.waitForTimeout(600);
    await dismissBootAndGuides(page);
    await page.waitForTimeout(2600);
    await dismissBootAndGuides(page);
    const coldWallMs = Number((performance.now() - coldStart).toFixed(2));

    const coldNav = await extractNavMetrics();
    const coldCdp = await getCdpMetrics(cdp);
    const coldNetwork = analyzeNetwork(
      allSentRequests.filter((r) => r.phase === "cold"),
      finishedRequests.filter((r) => r.phase === "cold"),
    );

    // 2. WARM NAVIGATION
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
    netPhase = "warm";
    await page.reload({ waitUntil: "load", timeout: 45000 });
    await page.waitForTimeout(500);
    await dismissBootAndGuides(page);
    await page.waitForTimeout(2200);
    await dismissBootAndGuides(page);

    const warmNav = await extractNavMetrics();
    const warmCdp = await getCdpMetrics(cdp);
    const warmNetwork = analyzeNetwork(
      allSentRequests.filter((r) => r.phase === "warm"),
      finishedRequests.filter((r) => r.phase === "warm"),
    );

    if (screenshotPath) {
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
      await page.screenshot({ path: screenshotPath, fullPage: false });
    }

    // 3. INTERACTIVE JANK PROBES
    netPhase = "interactive";
    const probes = [];
    const clickDock = async (appId) => {
      await page.evaluate((id) => {
        const btn = document.querySelector(`button[data-dock-app="${id}"]`);
        if (btn) btn.click();
      }, appId);
    };

    probes.push(
      await runProbe(page, "typing:resume-editor", async () => {
        const input = page
          .locator(
            '.fact-editor textarea:visible, .fact-editor input[type="text"]:visible, textarea:visible, input:visible',
          )
          .first();
        if ((await input.count()) > 0) {
          await input.click({ force: true });
          await page.keyboard.type("BetterMe Latency Probe 2026", { delay: 16 });
        }
      }),
    );

    const switchTargets = ["agent", "atlas", "opportunities", "growth", "autopilot", "home", "resume"];
    for (const target of switchTargets) {
      probes.push(
        await runProbe(page, `switch:${target}`, async () => {
          await clickDock(target);
          await page.waitForTimeout(target === "atlas" ? 1400 : 450);
        }),
      );
    }

    // Switch to Atlas for real 11k-job list scroll + canvas/map pan
    await clickDock("atlas");
    await page
      .waitForFunction(
        () => {
          const atlasList = document.querySelector(".atlas-results");
          if (atlasList && atlasList.scrollHeight > atlasList.clientHeight + 40) return true;
          return Array.from(document.querySelectorAll("*")).some((el) => {
            const st = getComputedStyle(el);
            return (
              (st.overflowY === "auto" || st.overflowY === "scroll" || st.overflow === "auto") &&
              el.scrollHeight > el.clientHeight + 80 &&
              el.clientHeight > 120
            );
          });
        },
        { timeout: 4000 },
      )
      .catch(() => {});
    await page.waitForTimeout(400);

    probes.push(
      await runProbe(page, "scroll:atlas-list", async () => {
        await page.evaluate(async () => {
          const explicit = document.querySelector(".atlas-results");
          let target =
            explicit && explicit.scrollHeight > explicit.clientHeight + 40 ? explicit : null;
          if (!target) {
            const els = Array.from(document.querySelectorAll("*")).filter((el) => {
              const st = getComputedStyle(el);
              return (
                (st.overflowY === "auto" || st.overflowY === "scroll" || st.overflow === "auto") &&
                el.scrollHeight > el.clientHeight + 80 &&
                el.clientHeight > 120
              );
            });
            els.sort((a, b) => b.scrollHeight - a.scrollHeight);
            target = els[0] || document.scrollingElement || document.documentElement;
          }
          if (!target) return;
          for (let i = 1; i <= 14; i++) {
            target.scrollTop = Math.min(target.scrollHeight - target.clientHeight, i * 180);
            await new Promise((r) => requestAnimationFrame(() => r()));
          }
          for (let i = 13; i >= 0; i--) {
            target.scrollTop = i * 180;
            await new Promise((r) => requestAnimationFrame(() => r()));
          }
        });
      }),
    );

    // Let deferred tile/IDB settle finish before measuring canvas pan FPS
    await page.waitForTimeout(500);

    probes.push(
      await runProbe(page, "pan:atlas-canvas-map", async () => {
        const canvas = page.locator("canvas:visible").first();
        let box = (await canvas.count()) > 0 ? await canvas.boundingBox() : null;
        if (!box) box = { x: 450, y: 240, width: 650, height: 460 };
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        for (let i = 1; i <= 12; i++) {
          await page.mouse.move(cx + i * 16, cy + (i % 2 === 0 ? 14 : -14), { steps: 2 });
        }
        await page.mouse.up();
        await page.mouse.wheel(0, -280);
        await page.waitForTimeout(100);
        await page.mouse.wheel(0, 280);
      }),
    );

    // Return to primary Resume workspace after sweeping all secondary workspaces so inactive
    // KeepAlive workspaces enter active===false hibernation and we measure true post-sweep retained DOM.
    await clickDock("resume");
    await page.waitForTimeout(400);
    const postSweepDomNodes = await page.evaluate(() => document.querySelectorAll("*").length);

    const postInteractCdp = await getCdpMetrics(cdp);
    const interactiveNetwork = analyzeNetwork(
      allSentRequests.filter((r) => r.phase === "interactive"),
      finishedRequests.filter((r) => r.phase === "interactive"),
    );

    const inAppTelemetry = await page.evaluate(() => {
      const api = window.__BETTERME_PERF__;
      const triggerBtn = Boolean(
        document.querySelector('button[aria-label*="性能监测"], button[title*="性能监测"]'),
      );
      if (!api || typeof api.getSnapshot !== "function") {
        return { available: false, menuBarTriggerPresent: triggerBtn, snapshot: null };
      }
      return {
        available: true,
        menuBarTriggerPresent: triggerBtn,
        snapshot: api.getSnapshot(),
      };
    });

    // 4. ATLAS WARM RELOAD SNAPSHOT CACHE PROBE (?workspace=atlas)
    // Runs after postSweepDomNodes and inAppTelemetry are finalized so earlier probes remain unperturbed.
    // Dedicated Web Worker fetches bypass page-level CDP Network events, so we observe them via context.route().
    let atlasReloadCache = {
      probed: false,
      browseRequestCount: 0,
      sentSnapshotCursor: false,
      wireBytes: null,
      wireKB: null,
      kind: null,
      status: null,
      durationMs: null,
      cacheHitUnder2KB: false,
    };
    const atlasBrowseRecords = [];
    const atlasBrowsePattern = "**/api/v1/atlas/browse";
    try {
      // Ensure the deferred 1500ms IDB write from switch:atlas has completed before reloading Atlas.
      await page.waitForTimeout(1600);
      if (options.observeServerBrowse) {
        await context.route(atlasBrowsePattern, async (route) => {
          const req = route.request();
          if (req.method() === "POST") {
            atlasBrowseRecords.push({
              method: "POST",
              postData: req.postData() || "",
            });
          }
          await route.continue();
        });
      } else {
        await context.route(atlasBrowsePattern, async (route) => {
          const req = route.request();
          const postData = req.postData() || "";
          const t0 = performance.now();
          try {
            const reqHeaders = req.headers();
            const fetchHeaders = reqHeaders.origin
              ? reqHeaders
              : { ...reqHeaders, origin: new URL(baseUrl).origin };
            const resp = await route.fetch({ headers: fetchHeaders });
            const bodyBuf = await resp.body();
            const durationMs = Number((performance.now() - t0).toFixed(2));
            const headers = resp.headers();
            const clHeader = headers["content-length"];
            const wireBytes =
              clHeader && /^\d+$/.test(clHeader) ? Number(clHeader) : bodyBuf.byteLength;
            let kind = null;
            if (bodyBuf.byteLength < 8192) {
              try {
                const parsed = JSON.parse(bodyBuf.toString("utf8"));
                kind = parsed?.value?.kind ?? parsed?.kind ?? null;
              } catch {}
            }
            atlasBrowseRecords.push({
              method: req.method(),
              postData,
              status: resp.status(),
              wireBytes,
              rawBytes: bodyBuf.byteLength,
              kind,
              durationMs,
            });
            await route.fulfill({ response: resp });
          } catch (err) {
            await route.abort().catch(() => {});
            atlasBrowseRecords.push({
              method: req.method(),
              postData,
              status: 0,
              wireBytes: null,
              rawBytes: null,
              kind: null,
              durationMs: Number((performance.now() - t0).toFixed(2)),
              error: err instanceof Error ? err.message : String(err),
            });
          }
        });
      }

      const preReloadCount = options.observeServerBrowse ? options.observeServerBrowse().length : 0;
      await page.goto(`${baseUrl}/?workspace=atlas`, { waitUntil: "load", timeout: 45000 });
      const waitDeadline = Date.now() + 9000;
      while (Date.now() < waitDeadline) {
        if (options.observeServerBrowse) {
          if (options.observeServerBrowse().length > preReloadCount) break;
        } else if (atlasBrowseRecords.some((r) => r.method === "POST")) {
          break;
        }
        await page.waitForTimeout(150);
      }
      await page.waitForTimeout(200);
      const postRecords = atlasBrowseRecords.filter((r) => r.method === "POST");
      const serverRecords = options.observeServerBrowse ? options.observeServerBrowse().slice(preReloadCount) : [];
      const firstBrowse = options.observeServerBrowse ? (serverRecords[0] ?? null) : (postRecords[0] ?? null);
      const sentSnapshotCursor = postRecords.some((r) => /"snapshot"\s*:\s*"[^"]+"/.test(r.postData || ""));
      const wireBytes = firstBrowse ? firstBrowse.wireBytes : null;
      atlasReloadCache = {
        probed: true,
        browseRequestCount: postRecords.length,
        sentSnapshotCursor,
        wireBytes,
        wireKB: wireBytes !== null ? Number((wireBytes / 1024).toFixed(2)) : null,
        kind: firstBrowse?.kind ?? null,
        status: firstBrowse?.status ?? null,
        durationMs: firstBrowse?.durationMs ?? null,
        cacheHitUnder2KB: Boolean(
          firstBrowse &&
            sentSnapshotCursor &&
            firstBrowse.status === 200 &&
            wireBytes !== null &&
            wireBytes < 2048,
        ),
      };
    } catch (err) {
      atlasReloadCache = {
        ...atlasReloadCache,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await context.unroute(atlasBrowsePattern).catch(() => {});
    }

    const probeMap = Object.fromEntries(probes.map((p) => [p.probe, p]));
    const switchProbes = probes.filter((p) => p.probe.startsWith("switch:"));
    let workspaceSwitchMaxTbtMs = 0;
    let workspaceSwitchSlowestProbe = "";
    for (const sp of switchProbes) {
      if (sp.longTasks.totalBlockingTimeMs >= workspaceSwitchMaxTbtMs) {
        workspaceSwitchMaxTbtMs = Number(sp.longTasks.totalBlockingTimeMs.toFixed(2));
        workspaceSwitchSlowestProbe = sp.probe;
      }
    }
    const coldLtSummary = summarizeLongTasks(coldNav.longTasks);
    const warmLtSummary = summarizeLongTasks(warmNav.longTasks);

    return {
      timestamp: new Date().toISOString(),
      baseUrl,
      screenshotPath,
      identitySessionCallCount,
      identityAccountCallCount,
      consoleErrorCount: consoleErrors.length,
      consoleErrors: consoleErrors.slice(0, 10),
      cold: {
        wallMs: coldWallMs,
        ...coldNav,
        longTasksSummary: coldLtSummary,
        cdp: coldCdp,
        network: coldNetwork,
      },
      warm: {
        ...warmNav,
        longTasksSummary: warmLtSummary,
        cdp: warmCdp,
        network: warmNetwork,
      },
      probes,
      derived: {
        warmLcpMs: warmNav.lcpMs,
        coldBootTbtMs: coldLtSummary.totalBlockingTimeMs,
        typingResumeInpMs: probeMap["typing:resume-editor"]?.inpMaxMs ?? 0,
        typingResumeTbtMs: probeMap["typing:resume-editor"]?.longTasks.totalBlockingTimeMs ?? 0,
        typingResumeAvgFps: probeMap["typing:resume-editor"]?.frames.avgFps ?? 0,
        scrollAtlasAvgFps: probeMap["scroll:atlas-list"]?.frames.avgFps ?? 0,
        scrollAtlasTbtMs: probeMap["scroll:atlas-list"]?.longTasks.totalBlockingTimeMs ?? 0,
        panAtlasAvgFps: probeMap["pan:atlas-canvas-map"]?.frames.avgFps ?? 0,
        panAtlasTbtMs: probeMap["pan:atlas-canvas-map"]?.longTasks.totalBlockingTimeMs ?? 0,
        panAtlasInpMs: probeMap["pan:atlas-canvas-map"]?.inpMaxMs ?? 0,
        workspaceSwitchMaxTbtMs,
        workspaceSwitchSlowestProbe,
        postSweepDomNodes,
      },
      atlasReloadCache,
      postInteractCdp,
      interactiveNetwork,
      inAppTelemetry,
    };
  } finally {
    await browser.close();
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runBrowserBench()
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
