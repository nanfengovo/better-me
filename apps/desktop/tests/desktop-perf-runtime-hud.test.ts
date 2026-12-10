import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { buildSync } from "esbuild";
import { createDesktopRuntimeServer } from "../src/runtime/server.js";
import { openJobRepository } from "../../job-service/src/repository.js";
import { createCheckpointer } from "../../agent-host/src/checkpointer.js";
import { SqlitePricingStore } from "../../agent-host/src/pricing/sqlite-store.js";
import { SqliteEvalStore } from "../../agent-host/src/evals/store.js";
import { StudioArtifactStore } from "../../agent-host/src/career-studio/storage.js";
import { SqliteHarvesterLedger } from "../../agent-host/src/evidence-harvester/sqlite-ledger.js";

const here = path.dirname(fileURLToPath(import.meta.url));

async function listenLoopback(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.closeAllConnections();
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function rawGet(
  url: string,
  headers: Record<string, string> = {},
  method: "GET" | "HEAD" = "GET",
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(Buffer.from(c)));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

test("packaged desktop runtime server serves Brotli/Gzip, immutable LRU chunks, ETag 304, no-cache index.html, and upstream Server-Timing", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "betterme-r4-runtime-"));
  await mkdir(path.join(root, "assets"), { recursive: true });

  const largeHtml = `<!DOCTYPE html><html><head><title>BetterMe</title></head><body><div id="root">${"桌面性能优化验证 ".repeat(140)}</div></body></html>`;
  const largeJs = `export const chunkPayload = ${JSON.stringify("const x = 42; /* hot bundle */ ".repeat(160))};\n`;
  const largeGeoJson = JSON.stringify({
    type: "FeatureCollection",
    features: Array.from({ length: 40 }, (_, i) => ({
      type: "Feature",
      properties: { id: `district-${i}`, name: `园区-${i}` },
      geometry: { type: "Point", coordinates: [121.4 + i * 0.01, 31.2 + i * 0.01] },
    })),
  });
  const tinyCss = ".tiny{color:#0ff}";

  const jsFile = path.join(root, "assets/App-C4q5U33w.js");
  await Promise.all([
    writeFile(path.join(root, "index.html"), largeHtml, "utf8"),
    writeFile(jsFile, largeJs, "utf8"),
    writeFile(path.join(root, "assets/china-geo-A1b2C3d4.geojson"), largeGeoJson, "utf8"),
    writeFile(path.join(root, "assets/tiny-99887766.css"), tinyCss, "utf8"),
  ]);

  const agentToken = "a".repeat(43);
  const jobToken = "j".repeat(43);
  const upstream = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Server-Timing", 'sqlite;dur=1.84, app;dur=6.12;desc="atlas"');
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  const upstreamUrl = await listenLoopback(upstream);

  const server = createDesktopRuntimeServer({
    root,
    agentEndpoint: upstreamUrl,
    jobEndpoint: upstreamUrl,
    agentToken,
    jobToken,
    networkSettingsFile: path.join(root, "network-settings.json"),
  });
  const baseUrl = await listenLoopback(server);

  try {
    // 1. Hashed >=1KB JS bundle: Brotli + immutable + ETag + exact Content-Length
    const brRes = await rawGet(`${baseUrl}/assets/App-C4q5U33w.js`, { "Accept-Encoding": "br, gzip" });
    assert.equal(brRes.status, 200);
    assert.equal(brRes.headers["content-encoding"], "br");
    assert.equal(brRes.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.match(String(brRes.headers["vary"]), /Accept-Encoding/i);
    assert.equal(Number(brRes.headers["content-length"]), brRes.body.byteLength);
    assert.equal(brotliDecompressSync(brRes.body).toString("utf8"), largeJs);
    const jsEtag = String(brRes.headers["etag"] ?? "");
    assert.ok(jsEtag.length > 4);

    // 2. Gzip negotiation on same immutable chunk
    const gzRes = await rawGet(`${baseUrl}/assets/App-C4q5U33w.js`, { "Accept-Encoding": "gzip" });
    assert.equal(gzRes.status, 200);
    assert.equal(gzRes.headers["content-encoding"], "gzip");
    assert.equal(gunzipSync(gzRes.body).toString("utf8"), largeJs);

    // 3. ETag -> 304 Not Modified (exact weak ETag & stripped strong ETag)
    const notModWeak = await rawGet(`${baseUrl}/assets/App-C4q5U33w.js`, { "If-None-Match": jsEtag });
    assert.equal(notModWeak.status, 304);
    assert.equal(notModWeak.body.byteLength, 0);
    assert.equal(notModWeak.headers["etag"], jsEtag);

    const strongVariant = jsEtag.replace(/^W\//i, "");
    const notModStrong = await rawGet(`${baseUrl}/assets/App-C4q5U33w.js`, { "If-None-Match": strongVariant });
    assert.equal(notModStrong.status, 304);

    // 4. Hot in-memory LRU cache serves pre-compressed buffer with zero disk reads
    await unlink(jsFile);
    const lruHit = await rawGet(`${baseUrl}/assets/App-C4q5U33w.js`, { "Accept-Encoding": "br" });
    assert.equal(lruHit.status, 200);
    assert.equal(lruHit.headers["content-encoding"], "br");
    assert.equal(brotliDecompressSync(lruHit.body).toString("utf8"), largeJs);

    // 5. GeoJSON >= 1KB compresses with Brotli; < 1KB CSS stays uncompressed
    const geoRes = await rawGet(`${baseUrl}/assets/china-geo-A1b2C3d4.geojson`, { "Accept-Encoding": "br" });
    assert.equal(geoRes.status, 200);
    assert.equal(geoRes.headers["content-encoding"], "br");
    assert.equal(brotliDecompressSync(geoRes.body).toString("utf8"), largeGeoJson);

    const tinyRes = await rawGet(`${baseUrl}/assets/tiny-99887766.css`, { "Accept-Encoding": "br, gzip" });
    assert.equal(tinyRes.status, 200);
    assert.equal(tinyRes.headers["content-encoding"], undefined);
    assert.equal(tinyRes.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal(tinyRes.body.toString("utf8"), tinyCss);

    // 6. index.html uses Cache-Control: no-cache + ETag + 304 + Brotli + runtime.js injection
    const htmlRes = await rawGet(`${baseUrl}/?workspace=resume`, { "Accept-Encoding": "br" });
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers["cache-control"], "no-cache");
    assert.equal(htmlRes.headers["content-encoding"], "br");
    const renderedHtml = brotliDecompressSync(htmlRes.body).toString("utf8");
    assert.match(renderedHtml, /\/__better-me\/runtime\.js/);
    const htmlEtag = String(htmlRes.headers["etag"] ?? "");
    assert.ok(htmlEtag.length > 4);

    const html304 = await rawGet(`${baseUrl}/?workspace=resume`, { "If-None-Match": htmlEtag });
    assert.equal(html304.status, 304);
    assert.equal(html304.body.byteLength, 0);

    // 7. Proxied /api/v1/* preserves upstream Server-Timing & Access-Control-Expose-Headers
    const perfUrl = `${baseUrl}/api/v1/perf`;
    assert.equal((await rawGet(perfUrl)).status, 401);
    assert.equal((await rawGet(perfUrl, { Authorization: `Bearer ${agentToken}` })).status, 401);
    const apiRes = await rawGet(perfUrl, {
      Authorization: `Bearer ${jobToken}`,
    });
    assert.equal(apiRes.status, 200);
    assert.match(String(apiRes.headers["server-timing"] ?? ""), /app;dur=6\.12/);
    assert.match(String(apiRes.headers["access-control-expose-headers"] ?? ""), /Server-Timing/i);
  } finally {
    await closeServer(server);
    await closeServer(upstream);
    await rm(root, { recursive: true, force: true });
  }
});

test("STAR Prompter HUD defers BrowserWindow creation until invoked, avoids double loadURL, and throttles when hidden", () => {
  const hudSource = buildSync({
    entryPoints: [path.resolve(here, "../src/main/hud-window.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    write: false,
  }).outputFiles[0]!.text;

  interface MockHudWin extends EventEmitter {
    options: Record<string, unknown>;
    visible: boolean;
    focused: boolean;
    destroyed: boolean;
    loadedUrls: string[];
    sentMessages: Array<{ channel: string; payload: unknown }>;
    throttlingHistory: boolean[];
    webContents: EventEmitter & {
      mainFrame: object;
      setBackgroundThrottling: (allowed: boolean) => void;
      setWindowOpenHandler: () => void;
      send: (channel: string, payload: unknown) => void;
    };
  }

  const createdWindows: MockHudWin[] = [];

  class MockBrowserWindow extends EventEmitter {
    options: Record<string, unknown>;
    visible = false;
    focused = false;
    destroyed = false;
    loadedUrls: string[] = [];
    sentMessages: Array<{ channel: string; payload: unknown }> = [];
    throttlingHistory: boolean[] = [];
    webContents: MockHudWin["webContents"];

    constructor(options: Record<string, unknown>) {
      super();
      this.options = options;
      const history = this.throttlingHistory;
      const messages = this.sentMessages;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        setBackgroundThrottling(allowed: boolean) {
          history.push(allowed);
        },
        setWindowOpenHandler() {},
        send(channel: string, payload: unknown) {
          messages.push({ channel, payload });
        },
      });
      createdWindows.push(this);
    }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    show() {
      this.visible = true;
      this.emit("show");
    }
    focus() { this.focused = true; }
    hide() {
      this.visible = false;
      this.emit("hide");
    }
    close() {
      this.destroyed = true;
      this.visible = false;
      this.emit("closed");
    }
    async loadURL(url: string) {
      this.loadedUrls.push(url);
    }
  }

  const mod: { exports: Record<string, unknown> } = { exports: {} };
  vm.runInNewContext(hudSource, {
    module: mod,
    exports: mod.exports,
    require: (id: string) => {
      if (id === "electron") return { BrowserWindow: MockBrowserWindow };
      throw new Error(`Unexpected require: ${id}`);
    },
    setTimeout,
    clearTimeout,
  });

  const hud = mod.exports as {
    isStarHudWindowCreated: () => boolean;
    getStarHudStateSnapshot: () => { cards: unknown[]; windowCreated: boolean; dirtyWhenHidden: boolean };
    syncStarHud: (preload: string, payload: unknown) => boolean;
    toggleStarHud: (preload: string) => MockHudWin;
    clearStarHud: () => void;
  };

  // 1. Lazy at boot: zero BrowserWindow created
  assert.equal(hud.isStarHudWindowCreated(), false);
  assert.equal(createdWindows.length, 0);

  // 2. Background sync with open: false stores cards in RAM without creating BrowserWindow
  const sampleCard = {
    id: "card-1",
    orgZh: "BetterMe",
    orgEn: "BetterMe",
    roleZh: "架构师",
    roleEn: "Architect",
    projectZh: "性能优化",
    projectEn: "Perf",
    period: "2026",
    ownershipLabelZh: "主导",
    ownershipLabelEn: "Lead",
    situationZh: "冷启动慢",
    situationEn: "Slow boot",
    taskZh: "降延迟",
    taskEn: "Cut latency",
    actionsZh: ["按需创建窗口"],
    actionsEn: ["Lazy window"],
    resultsZh: ["省 100MB 内存"],
    resultsEn: ["Saved 100MB"],
    defensesZh: ["零回归"],
    defensesEn: ["Zero regressions"],
    keywordsZh: ["Electron"],
    keywordsEn: ["Electron"],
  };
  assert.equal(hud.syncStarHud("/mock/preload.cjs", { cards: [sampleCard], open: false }), true);
  assert.equal(createdWindows.length, 0, "open: false must not allocate a BrowserWindow");
  assert.equal(hud.getStarHudStateSnapshot().cards.length, 1);

  // 3. First toggle creates hidden window (show: false) and shows only after ready-to-show, with single loadURL and strict script-src 'none' CSP
  const win = hud.toggleStarHud("/mock/hud.cjs");
  assert.equal(createdWindows.length, 1);
  assert.equal(win.options.show, false);
  assert.equal(win.options.backgroundColor, "#00000000");
  assert.equal((win.options.webPreferences as Record<string, unknown>).preload, "/mock/hud.cjs");
  assert.equal((win.options.webPreferences as Record<string, unknown>).sandbox, true);
  assert.equal((win.options.webPreferences as Record<string, unknown>).backgroundThrottling, true);
  assert.equal(win.loadedUrls.length, 1, "must load HUD HTML once, never double-load");
  const decodedHtml = decodeURIComponent(win.loadedUrls[0]!.replace(/^data:text\/html;charset=utf-8,/, ""));
  assert.match(decodedHtml, /script-src 'none'/);
  assert.doesNotMatch(decodedHtml, /script-src[^;]*'unsafe-inline'/);
  assert.doesNotMatch(decodedHtml, /<script[\s>]/i);
  assert.equal(win.visible, false, "waits for ready-to-show before revealing");
  win.emit("ready-to-show");
  assert.equal(win.visible, true);

  // 4. Hiding HUD throttles background timers and defers state pushes until shown again
  hud.toggleStarHud("/mock/hud.cjs");
  assert.equal(win.visible, false);
  assert.equal(win.throttlingHistory.at(-1), true);

  hud.syncStarHud("/mock/hud.cjs", { cards: [{ ...sampleCard, id: "card-2" }], open: false });
  assert.equal(win.loadedUrls.length, 1, "hidden HUD must not reload DOM while invisible");
  assert.equal(win.sentMessages.length, 0, "hidden HUD must defer IPC state push until shown");
  assert.equal(hud.getStarHudStateSnapshot().dirtyWhenHidden, true);

  // 5. Re-showing flushes deferred update via hud:state IPC without reloading the document
  hud.toggleStarHud("/mock/hud.cjs");
  assert.equal(win.visible, true);
  assert.equal(win.loadedUrls.length, 1);
  assert.equal(win.sentMessages.length, 1);
  assert.equal(win.sentMessages[0]!.channel, "hud:state");
  assert.equal(hud.getStarHudStateSnapshot().dirtyWhenHidden, false);

  // 6. clearStarHud closes and releases window
  hud.clearStarHud();
  assert.equal(hud.isStarHudWindowCreated(), false);
  assert.equal(win.destroyed, true);
});

test("all writable SQLite WAL stores enforce PRAGMA journal_size_limit = 4194304 (4 MB cap)", async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "betterme-r4-wal-cap-")));
  try {
    const readJournalMode = (dbPath: string): string => {
      const probe = new DatabaseSync(dbPath);
      try {
        const modeRow = probe.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
        return String(modeRow.journal_mode).toLowerCase();
      } finally {
        probe.close();
      }
    };

    // 1. job-service repository (writable + readOnly check)
    const jobsDbPath = path.join(dir, "jobs.sqlite");
    const repo = openJobRepository(jobsDbPath);
    repo.close();
    assert.equal(readJournalMode(jobsDbPath), "wal");
    const roRepo = openJobRepository(jobsDbPath, { readOnly: true });
    roRepo.close();

    // Verify in-connection pragma value on writable connection
    const pricingDbPath = path.join(dir, "pricing", "model-pricing.sqlite");
    const pricing = new SqlitePricingStore(pricingDbPath);
    const evalDbPath = path.join(dir, "evals", "eval-runs.sqlite");
    const evalStore = new SqliteEvalStore(evalDbPath);
    const studioDir = path.join(dir, "studio");
    const studio = new StudioArtifactStore("local", studioDir);
    const harvesterDir = path.join(dir, "harvester");
    const harvester = new SqliteHarvesterLedger("local", harvesterDir);
    const cpPath = path.join(dir, "agent", "checkpoints.sqlite");
    const cp = createCheckpointer(cpPath);

    try {
      const pricingInternalDb = (pricing as unknown as { db: DatabaseSync }).db;
      assert.equal(
        (pricingInternalDb.prepare("PRAGMA journal_size_limit").get() as { journal_size_limit: number }).journal_size_limit,
        4194304,
      );
      const evalInternalDb = (evalStore as unknown as { db: DatabaseSync }).db;
      assert.equal(
        (evalInternalDb.prepare("PRAGMA journal_size_limit").get() as { journal_size_limit: number }).journal_size_limit,
        4194304,
      );
      const studioInternalDb = (studio as unknown as { db: DatabaseSync }).db;
      assert.equal(
        (studioInternalDb.prepare("PRAGMA journal_size_limit").get() as { journal_size_limit: number }).journal_size_limit,
        4194304,
      );
      const harvesterInternalDb = (harvester as unknown as { db: DatabaseSync }).db;
      assert.equal(
        (harvesterInternalDb.prepare("PRAGMA journal_size_limit").get() as { journal_size_limit: number }).journal_size_limit,
        4194304,
      );
      const cpDb = (cp as unknown as { db?: { pragma?: (s: string, opts?: { simple?: boolean }) => unknown; prepare?: (s: string) => { get: () => Record<string, unknown> } } }).db;
      if (cpDb?.pragma) {
        assert.equal(Number(cpDb.pragma("journal_size_limit", { simple: true })), 4194304);
      } else if (cpDb?.prepare) {
        assert.equal(Number(cpDb.prepare("PRAGMA journal_size_limit").get().journal_size_limit), 4194304);
      }
    } finally {
      pricing.close();
      evalStore.close();
      studio.close();
      harvester.close();
      (cp as unknown as { db?: { close?: () => void } }).db?.close?.();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
