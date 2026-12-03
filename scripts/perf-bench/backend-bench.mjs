import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

export const EXPECTED_V8_INDEXES = [
  "listings_job",
  "enrichment_tasks_state",
  "merge_decisions_owner_rev",
  "location_decisions_owner_rev",
  "office_decisions_owner_rev",
  "dataset_changes_rev_cover",
];

const HOT_INDEXED_QUERY_SPECS = [
  {
    index: "listings_job",
    sql: "SELECT id, document FROM listings WHERE job_id = ?",
    params: ["job-ci-0"],
  },
  {
    index: "enrichment_tasks_state",
    sql: "SELECT document FROM enrichment_tasks WHERE state = 'running'",
    params: [],
  },
  {
    index: "merge_decisions_owner_rev",
    sql: "SELECT document FROM merge_decisions WHERE owner_id = ? ORDER BY revision",
    params: ["local"],
  },
  {
    index: "location_decisions_owner_rev",
    sql: "SELECT document FROM location_decisions WHERE owner_id = ? ORDER BY revision",
    params: ["local"],
  },
  {
    index: "office_decisions_owner_rev",
    sql: "SELECT document FROM office_decisions WHERE owner_id = ? ORDER BY revision",
    params: ["local"],
  },
  {
    index: "dataset_changes_rev_cover",
    sql: "SELECT table_name, entity_id, deleted FROM dataset_changes WHERE revision > ? ORDER BY revision LIMIT ?",
    params: [0, 50],
  },
];

function resolveAppSupportDir() {
  if (process.env.BETTERME_DATA_DIR) return process.env.BETTERME_DATA_DIR;
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "BetterMe");
  }
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "BetterMe");
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "BetterMe");
}

function discoverSyntheticOrLocalOwnerId(agentDir) {
  const ownersDir = path.join(agentDir, "accounts-v1", "owners");
  try {
    if (fs.existsSync(ownersDir)) {
      const entries = fs
        .readdirSync(ownersDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^[0-9a-f-]{36}$/i.test(d.name));
      if (entries.length > 0) return entries[0].name;
    }
  } catch {
    // Fall through to synthetic UUID
  }
  return "00000000-0000-4000-8000-000000000001";
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}

function decompressBuffer(buf, encoding) {
  const enc = (encoding || "none").toLowerCase().trim();
  if (enc === "br") return brotliDecompressSync(buf);
  if (enc === "gzip") return gunzipSync(buf);
  if (enc === "deflate") return inflateSync(buf);
  return buf;
}

function safeRmDir(dirPath) {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Best-effort cleanup on Windows file-handle release lag
  }
}

export function buildSyntheticAtlasDataset(size = 64, prefix = "ci") {
  const observedAt = "2026-10-28T00:00:00.000Z";
  const dataset = {
    schemaVersion: 1,
    revision: 0,
    sources: [
      {
        sourceId: "synthetic-ci-source",
        name: "Synthetic CI Source",
        adapterId: "synthetic",
        adapterVersion: "1",
        capabilities: [],
        runtime: ["local-service"],
        entityType: "job-posting",
        enabled: false,
        status: "disabled",
        remoteFilters: [],
        endpointPolicy: {
          allowedHosts: ["careers.example.test"],
          allowedPathPrefixes: ["/"],
          requireHttps: true,
          allowRedirects: false,
          maxRedirects: 0,
        },
        attribution: {
          label: "Synthetic CI Source",
          usage: "metadata",
          requiresAttribution: true,
        },
        refreshPolicy: {
          mode: "manual",
          minIntervalSeconds: 0,
          maxRecords: 200,
          maxPages: 10,
          requestsPerMinute: 30,
        },
      },
    ],
    companies: [],
    jobs: [],
    locations: [],
    compensations: [],
    listings: [],
    observations: [],
    snapshots: [],
  };

  for (let i = 0; i < size; i++) {
    const id = `${prefix}-${i}`;
    const listingId = `listing-${id}`;
    const observationId = `observation-${id}`;
    const snapshotId = `snapshot-${id}`;
    const url = `https://careers.example.test/jobs/${id}`;
    const roleLabel = i % 2 === 0 ? "Staff TypeScript Platform Engineer" : "Principal Distributed Systems Engineer";
    const text = `${roleLabel} (${id})\n` + "High-throughput SQLite WAL + Brotli HTTP telemetry benchmark payload. ".repeat(14);
    const contentHash = createHash("sha256").update(text).digest("hex");
    const hasCoords = i % 3 !== 0;

    dataset.companies.push({
      id: `company-${id}`,
      names: [`Synthetic Corp ${i % 16}`],
      domains: [],
      parentCompanyIds: [],
      ultimateControllers: {
        value: [],
        evidence: [],
        method: "source-structured",
        verification: "unverified",
        revision: 0,
      },
      manualOverrides: [],
    });

    dataset.locations.push({
      id: `location-${id}`,
      raw: i % 2 === 0 ? "上海市浦东新区张江高科技园区" : "北京市海淀区中关村软件园",
      kind: "office",
      precision: hasCoords ? "address" : "unknown",
      verification: "unverified",
      ...(hasCoords
        ? {
            countryCode: "CN",
            coordinates: {
              latitude: Number((31.201 + (i % 40) * 0.002).toFixed(6)),
              longitude: Number((121.592 + (i % 40) * 0.002).toFixed(6)),
              coordinateSystem: "WGS84",
            },
          }
        : {}),
      evidence: [
        {
          observationId,
          sourceUrl: url,
          observedAt,
          quote: i % 2 === 0 ? "上海浦东" : "北京海淀",
        },
      ],
    });

    dataset.jobs.push({
      id: `job-${id}`,
      companyId: `company-${id}`,
      title: {
        value: roleLabel,
        evidence: [],
        method: "source-structured",
        verification: "unverified",
        revision: 0,
      },
      description: text,
      locationIds: [`location-${id}`],
      compensationIds: [],
      listingIds: [listingId],
      selectedSnapshotId: snapshotId,
      workMode: i % 4 === 0 ? "hybrid" : "on-site",
      employmentType: "social",
      remoteEligibleRegions: [],
      status: "unknown",
      revision: 0,
      updatedAt: observedAt,
    });

    dataset.listings.push({
      id: listingId,
      sourceId: "synthetic-ci-source",
      sourceRecordId: id,
      canonicalUrl: url,
      canonicalJobId: `job-${id}`,
      locationIds: [`location-${id}`],
      observationIds: [observationId],
      firstDiscoveredAt: observedAt,
    });

    dataset.observations.push({
      id: observationId,
      listingId,
      fetchedAt: observedAt,
      contentHash,
      snapshotId,
      rawText: text,
      result: "read",
      availability: "unknown",
      completeness: "detail",
      warnings: [],
    });

    dataset.snapshots.push({
      id: snapshotId,
      listingId,
      observationId,
      text,
      contentHash,
      createdAt: observedAt,
      sourceUrl: url,
      extractionMethod: "source-structured",
      completeness: "detail",
    });
  }

  return dataset;
}

function httpProbe({
  url,
  method = "GET",
  headers = {},
  body = undefined,
  timeoutMs = 15000,
  captureBody = false,
  parseJson = true,
}) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const payloadBuf =
      body !== undefined ? Buffer.from(typeof body === "string" ? body : JSON.stringify(body)) : undefined;
    const reqHeaders = {
      Origin: "http://localhost:5173",
      "Accept-Encoding": "br, gzip, deflate",
      Connection: "close",
      ...headers,
    };
    if (reqHeaders.Origin === null) {
      delete reqHeaders.Origin;
    }
    if (payloadBuf) {
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = payloadBuf.byteLength;
    }

    const t0 = performance.now();
    let ttfb = 0;
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const req = http.request(
      {
        hostname: u.hostname,
        port: Number(u.port) || (u.protocol === "https:" ? 443 : 80),
        path: u.pathname + u.search,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        ttfb = performance.now() - t0;
        let wireBytes = 0;
        const chunks = [];
        res.on("data", (chunk) => {
          wireBytes += chunk.byteLength;
          if (captureBody || wireBytes <= 4096) {
            chunks.push(chunk);
          }
        });
        res.on("end", () => {
          const totalMs = performance.now() - t0;
          const contentEncoding = String(res.headers["content-encoding"] || "none");
          const serverTiming = String(res.headers["server-timing"] || "");
          const exposeHeaders = String(res.headers["access-control-expose-headers"] || "");
          let bodyBuf = captureBody ? Buffer.concat(chunks) : null;
          let parsedJson = null;
          let snapshotId = null;
          let bodyTextSample = "";
          let decompressedBytes = null;
          let decompressError = null;

          if (captureBody && bodyBuf) {
            try {
              const raw = decompressBuffer(bodyBuf, contentEncoding);
              decompressedBytes = raw.byteLength;
              if (parseJson !== false) {
                if (raw.byteLength < 8 * 1024 * 1024) {
                  parsedJson = JSON.parse(raw.toString("utf8"));
                  const innerVal = parsedJson?.value ?? parsedJson;
                  if (typeof innerVal?.snapshot === "string") {
                    snapshotId = innerVal.snapshot;
                  }
                } else {
                  const headWindow = raw.subarray(0, 1024).toString("utf8");
                  const tailWindow = raw.subarray(Math.max(0, raw.byteLength - 1024)).toString("utf8");
                  const head = headWindow.trimStart();
                  const tail = tailWindow.trimEnd();
                  if (head.startsWith("{") && tail.endsWith("}")) {
                    const snapMatch =
                      headWindow.match(/"snapshot"\s*:\s*"([^"]+)"/) ??
                      tailWindow.match(/"snapshot"\s*:\s*"([^"]+)"/);
                    snapshotId = snapMatch ? snapMatch[1] : null;
                    parsedJson = {
                      _largeObjectVerified: true,
                      decompressedBytes: raw.byteLength,
                      snapshot: snapshotId,
                    };
                  }
                }
              } else {
                bodyTextSample = raw.subarray(0, Math.min(4096, raw.byteLength)).toString("utf8");
              }
            } catch (err) {
              decompressError = err instanceof Error ? err.message : String(err);
            }
            bodyBuf = null;
          }

          done({
            status: res.statusCode ?? 0,
            ttfbMs: Number(ttfb.toFixed(2)),
            totalMs: Number(totalMs.toFixed(2)),
            wireBytes,
            contentEncoding,
            serverTiming,
            exposeHeaders,
            cacheControl: String(res.headers["cache-control"] || "none"),
            etag: res.headers["etag"] ? "present" : "none",
            etagValue: res.headers["etag"] ? String(res.headers["etag"]) : "",
            maxAge: String(res.headers["access-control-max-age"] || "none"),
            decompressedBytes,
            decompressError,
            parsedJson,
            snapshotId,
            bodyTextSample,
          });
        });
      },
    );

    req.on("timeout", () => req.destroy(new Error(`timeout>${timeoutMs}ms`)));
    req.on("error", (err) =>
      done({
        status: 0,
        ttfbMs: 0,
        totalMs: Number((performance.now() - t0).toFixed(2)),
        wireBytes: 0,
        contentEncoding: "error",
        serverTiming: "",
        exposeHeaders: "",
        cacheControl: "error",
        etag: "none",
        maxAge: "none",
        error: err.message,
      }),
    );

    if (payloadBuf) req.write(payloadBuf);
    req.end();
  });
}

async function benchEndpoint(spec, runs = 6) {
  const cold = await httpProbe({ ...spec, captureBody: Boolean(spec.verifyBody) });
  if (cold.status >= 400 || cold.status === 0) {
    return {
      name: spec.name,
      method: spec.method || "GET",
      status: cold.status,
      coldTtfbMs: cold.ttfbMs,
      coldTotalMs: cold.totalMs,
      ttfbP50Ms: cold.ttfbMs,
      ttfbP95Ms: cold.ttfbMs,
      totalP50Ms: cold.totalMs,
      totalP95Ms: cold.totalMs,
      wireBytes: cold.wireBytes,
      wireMiB: Number((cold.wireBytes / (1024 * 1024)).toFixed(2)),
      contentEncoding: cold.contentEncoding,
      serverTiming: cold.serverTiming,
      exposeHeaders: cold.exposeHeaders,
      cacheControl: cold.cacheControl,
      etag: cold.etag,
      maxAge: cold.maxAge,
      error: cold.error || cold.decompressError || `HTTP ${cold.status}`,
    };
  }

  const warmCount = cold.totalMs > 1500 ? 3 : Math.max(1, runs - 1);
  const warmSamples = [];
  for (let i = 0; i < warmCount; i++) {
    warmSamples.push(
      await httpProbe({
        ...spec,
        captureBody: Boolean(spec.verifyBody) && i === warmCount - 1,
      }),
    );
  }

  const ttfbs = warmSamples.map((s) => s.ttfbMs).sort((a, b) => a - b);
  const totals = warmSamples.map((s) => s.totalMs).sort((a, b) => a - b);
  const last = warmSamples[warmSamples.length - 1] ?? cold;

  return {
    name: spec.name,
    method: spec.method || "GET",
    status: last.status,
    coldTtfbMs: cold.ttfbMs,
    coldTotalMs: cold.totalMs,
    ttfbP50Ms: percentile(ttfbs, 50),
    ttfbP95Ms: percentile(ttfbs, 95),
    totalP50Ms: percentile(totals, 50),
    totalP95Ms: percentile(totals, 95),
    wireBytes: last.wireBytes,
    wireMiB: Number((last.wireBytes / (1024 * 1024)).toFixed(2)),
    contentEncoding: last.contentEncoding,
    serverTiming: last.serverTiming || cold.serverTiming,
    exposeHeaders: last.exposeHeaders || cold.exposeHeaders,
    cacheControl: last.cacheControl,
    etag: last.etag,
    etagValue: last.etagValue || cold.etagValue || "",
    maxAge: last.maxAge,
    decompressedBytes: last.decompressedBytes ?? cold.decompressedBytes ?? null,
    decompressError: last.decompressError ?? cold.decompressError ?? null,
    parsedJson: last.parsedJson ?? cold.parsedJson ?? null,
    snapshotId: last.snapshotId ?? cold.snapshotId ?? null,
  };
}

export async function probeDesktopRuntimeServer({
  repoRoot,
  ciMode,
  tsImport,
  activeJobUrl,
  activeAgentUrl,
  jobToken,
  agentToken,
}) {
  const desktopServerPath = path.join(repoRoot, "apps/desktop/src/runtime/server.ts");
  const gatewayTsPath = path.join(repoRoot, "apps/web/server/runtime-gateway.ts");
  if (!fs.existsSync(desktopServerPath) || !fs.existsSync(gatewayTsPath)) {
    return {
      valid: false,
      reason: "Missing apps/desktop/src/runtime/server.ts or apps/web/server/runtime-gateway.ts",
    };
  }

  const desktopServerSrc = fs.readFileSync(desktopServerPath, "utf8");
  if (!/\bcreateRuntimeGateway\b/.test(desktopServerSrc) || !/mode\s*:\s*["']desktop["']/.test(desktopServerSrc)) {
    return {
      valid: false,
      reason: 'apps/desktop/src/runtime/server.ts no longer wires createRuntimeGateway({ mode: "desktop" })',
    };
  }

  const tempRuntimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "betterme-perf-desktop-rt-"));
  let gatewayServer = null;
  try {
    const realWebDist = path.join(repoRoot, "apps/web/dist");
    const realAssetsDir = path.join(realWebDist, "assets");
    let webRoot = realWebDist;
    let syntheticWebDist = false;
    let hashedAssetFile = null;
    let expectedRawBytes = 0;

    if (fs.existsSync(path.join(realWebDist, "index.html")) && fs.existsSync(realAssetsDir)) {
      const hashedJsCandidates = fs
        .readdirSync(realAssetsDir)
        .filter((name) => /^.+-[\w-]{8,}\.js$/.test(name))
        .map((name) => {
          const full = path.join(realAssetsDir, name);
          const st = fs.statSync(full);
          return st.isFile() ? { name, size: st.size } : null;
        })
        .filter((item) => item && item.size >= 1024);

      const preferred =
        hashedJsCandidates.find((c) => c.name.startsWith("App-")) ??
        hashedJsCandidates.sort((a, b) => b.size - a.size)[0] ??
        null;

      if (preferred) {
        hashedAssetFile = preferred.name;
        expectedRawBytes = preferred.size;
      }
    }

    if (!hashedAssetFile) {
      if (!ciMode) {
        return {
          valid: false,
          reason: `No hashed /assets/*.js (>=1KB) found in ${realAssetsDir}; run web build first`,
        };
      }
      // In CI unit tests before pnpm build runs, create a realistic synthetic web dist root
      syntheticWebDist = true;
      webRoot = path.join(tempRuntimeDir, "web-dist");
      fs.mkdirSync(path.join(webRoot, "assets"), { recursive: true });
      fs.writeFileSync(
        path.join(webRoot, "index.html"),
        "<!doctype html><html><head><title>BetterMe Desktop Runtime Probe</title></head><body><div id=\"root\"></div></body></html>",
        "utf8",
      );
      hashedAssetFile = "App-c1g4t399.js";
      const syntheticJs =
        "export function renderDesktopWorkbench() {\n" +
        '  return "BetterMe packaged desktop runtime Brotli + immutable + ETag 304 probe payload ";\n'.repeat(80) +
        "}\n";
      const fullAsset = path.join(webRoot, "assets", hashedAssetFile);
      fs.writeFileSync(fullAsset, syntheticJs, "utf8");
      expectedRawBytes = Buffer.byteLength(syntheticJs, "utf8");
    }

    const desktopModUrl = pathToFileURL(desktopServerPath).href;
    const desktopMod = await tsImport(desktopModUrl, import.meta.url);
    const origins = [];
    if (typeof desktopMod.createDesktopRuntimeServer === "function") {
      gatewayServer = desktopMod.createDesktopRuntimeServer({
        root: webRoot,
        origins,
        agentEndpoint: activeAgentUrl,
        jobEndpoint: activeJobUrl,
        agentToken,
        jobToken,
        networkSettingsFile: path.join(tempRuntimeDir, "network-settings.json"),
        health: async () => true,
      });
    } else {
      const gatewayModUrl = pathToFileURL(gatewayTsPath).href;
      const { createRuntimeGateway } = await tsImport(gatewayModUrl, import.meta.url);
      gatewayServer = createRuntimeGateway({
        mode: "desktop",
        root: webRoot,
        origins,
        agentEndpoint: activeAgentUrl,
        jobEndpoint: activeJobUrl,
        agentToken,
        jobToken,
        networkSettingsFile: path.join(tempRuntimeDir, "network-settings.json"),
        health: async () => true,
      });
    }

    await new Promise((resolve, reject) => {
      gatewayServer.once("error", reject);
      gatewayServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = gatewayServer.address();
    const desktopOrigin = `http://127.0.0.1:${addr.port}`;
    origins.push(desktopOrigin);

    // 1. Cold GET on hashed /assets/*.js -> must return 200, br, immutable, ETag, and byte-exact decompression
    const assetProbe = await httpProbe({
      url: `${desktopOrigin}/assets/${hashedAssetFile}`,
      headers: { Origin: desktopOrigin },
      captureBody: true,
      parseJson: false,
    });

    // 2. Conditional GET with If-None-Match -> must return 304 Not Modified with 0 body bytes
    const notModifiedProbe = assetProbe.etagValue
      ? await httpProbe({
          url: `${desktopOrigin}/assets/${hashedAssetFile}`,
          headers: { Origin: desktopOrigin, "If-None-Match": assetProbe.etagValue },
          captureBody: true,
          parseJson: false,
        })
      : { status: 0, wireBytes: -1, totalMs: 0 };

    // 3. Root index.html -> must inject runtime.js and must NOT be immutable
    const indexProbe = await httpProbe({
      url: `${desktopOrigin}/`,
      headers: { Origin: desktopOrigin },
      captureBody: true,
      parseJson: false,
    });

    // 4. Same-origin GET /api/v1/agent/perf -> must return 200 and preserve upstream Server-Timing header
    const proxiedPerfProbe = await httpProbe({
      url: `${desktopOrigin}/api/v1/agent/perf`,
      headers: { Origin: null },
      captureBody: true,
      parseJson: true,
    });

    const checks = [];
    if (assetProbe.status !== 200) checks.push(`asset HTTP ${assetProbe.status}`);
    if (assetProbe.contentEncoding !== "br") checks.push(`encoding=${assetProbe.contentEncoding} (expected br)`);
    if (assetProbe.decompressError || assetProbe.decompressedBytes !== expectedRawBytes) {
      checks.push(`decompressed=${assetProbe.decompressedBytes}B (expected ${expectedRawBytes}B)`);
    }
    if (!/\bimmutable\b/i.test(assetProbe.cacheControl) || !/\bmax-age=\d+/i.test(assetProbe.cacheControl)) {
      checks.push(`cache-control=${assetProbe.cacheControl}`);
    }
    if (!assetProbe.etagValue) checks.push("missing ETag header");
    if (notModifiedProbe.status !== 304 || notModifiedProbe.wireBytes !== 0) {
      checks.push(`ETag conditional status=${notModifiedProbe.status} bytes=${notModifiedProbe.wireBytes}`);
    }
    const indexRuntimeInjected =
      indexProbe.status === 200 &&
      indexProbe.bodyTextSample.includes("/__better-me/runtime.js") &&
      !/\bimmutable\b/i.test(indexProbe.cacheControl);
    if (!indexRuntimeInjected) {
      checks.push(`index.html status=${indexProbe.status} cache=${indexProbe.cacheControl}`);
    }
    const proxiedServerTimingValid =
      proxiedPerfProbe.status === 200 && Boolean(proxiedPerfProbe.serverTiming?.includes("dur="));
    if (!proxiedServerTimingValid) {
      checks.push(`proxied Server-Timing missing (status=${proxiedPerfProbe.status})`);
    }

    return {
      valid: checks.length === 0,
      reason: checks.length ? checks.join("; ") : null,
      syntheticWebDist,
      assetFile: hashedAssetFile,
      rawBytes: expectedRawBytes,
      brotliBytes: assetProbe.wireBytes,
      contentEncoding: assetProbe.contentEncoding,
      cacheControl: assetProbe.cacheControl,
      etag: assetProbe.etagValue,
      notModifiedStatus: notModifiedProbe.status,
      indexCacheControl: indexProbe.cacheControl,
      indexRuntimeInjected,
      proxiedServerTiming: proxiedPerfProbe.serverTiming || "",
      coldAssetMs: assetProbe.totalMs,
      etag304Ms: notModifiedProbe.totalMs,
    };
  } finally {
    if (gatewayServer) {
      try {
        gatewayServer.closeAllConnections?.();
      } catch {}
      await new Promise((resolve) => gatewayServer.close(() => resolve()));
    }
    safeRmDir(tempRuntimeDir);
  }
}

function validateTelemetryPayload(payload, expectedService) {
  if (!payload || typeof payload !== "object") {
    return { valid: false, reason: "Response is not a JSON object" };
  }
  if (expectedService && payload.service !== expectedService) {
    return { valid: false, reason: `Expected service="${expectedService}", got "${String(payload.service)}"` };
  }
  if (typeof payload.uptimeSec !== "number") {
    return { valid: false, reason: "Missing numeric uptimeSec" };
  }
  if (!payload.memory || typeof payload.memory.rssMB !== "number" || typeof payload.memory.heapUsedMB !== "number") {
    return { valid: false, reason: "Missing memory.{rssMB,heapUsedMB}" };
  }
  if (!payload.eventLoop || typeof payload.eventLoop.p95Ms !== "number" || typeof payload.eventLoop.maxMs !== "number") {
    return { valid: false, reason: "Missing eventLoop.{p95Ms,maxMs}" };
  }
  if (!Array.isArray(payload.routes)) {
    return { valid: false, reason: "Missing routes array" };
  }
  return {
    valid: true,
    summary: {
      service: payload.service,
      uptimeSec: payload.uptimeSec,
      memory: payload.memory,
      eventLoop: payload.eventLoop,
      routeCount: payload.routes.length,
      slowQueryCount: Array.isArray(payload.sqliteSlowQueries) ? payload.sqliteSlowQueries.length : 0,
    },
  };
}

export function inspectJobsSqlite(dbPath, options = {}) {
  if (!fs.existsSync(dbPath)) {
    return {
      exists: false,
      sizeMB: 0,
      walKB: 0,
      pragmas: {},
      v8Indexes: { expected: EXPECTED_V8_INDEXES.length, present: 0, missing: EXPECTED_V8_INDEXES },
      queryPlans: {
        checked: 0,
        indexBackedCount: 0,
        unexpectedFullTableScans: EXPECTED_V8_INDEXES.length,
        gateFailureCount: EXPECTED_V8_INDEXES.length,
        allValid: false,
        plans: [],
      },
      sqlTimings: [],
    };
  }
  const stat = fs.statSync(dbPath);
  const walStat = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`) : null;
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    // Mirror repository.ts connection pragmas (synchronous=NORMAL is per-connection in SQLite; journal_mode=wal is persisted)
    db.exec("PRAGMA synchronous = NORMAL; PRAGMA cache_size = -64000; PRAGMA mmap_size = 268435456; PRAGMA temp_store = MEMORY;");
    const pragma = (name) => {
      try {
        const row = db.prepare(`PRAGMA ${name}`).get();
        return row ? Object.values(row)[0] : null;
      } catch {
        return null;
      }
    };
    const tables = db
      .prepare(`SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
      .get();
    const indexRows = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'`)
      .all();
    const existingIndexNames = new Set(indexRows.map((r) => String(r.name)));
    const missingV8Indexes = EXPECTED_V8_INDEXES.filter((idx) => !existingIndexNames.has(idx));

    const journalMode = String(pragma("journal_mode") ?? "").toLowerCase();
    const synchronous = Number(pragma("synchronous") ?? -1);
    const cacheSize = pragma("cache_size");
    const mmapSize = pragma("mmap_size");

    // Verify repository.ts also sets synchronous=NORMAL in source (not regressed to FULL)
    const writerSynchronousNormal = options.writerSynchronousNormal !== false;

    const plans = [];
    let unexpectedFullTableScans = 0;
    let indexBackedCount = 0;

    for (const q of HOT_INDEXED_QUERY_SPECS) {
      try {
        const rows = db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all(...q.params);
        const details = rows.map((r) => String(r.detail ?? ""));
        const combined = details.join(" | ");
        const hasFullScan = details.some((d) => /\bSCAN\b/i.test(d));
        const usesIndex =
          details.some((d) => /\bSEARCH\b[\s\S]*?\bUSING\s+(?:COVERING\s+)?INDEX\b/i.test(d)) &&
          combined.includes(q.index);
        if (hasFullScan || !usesIndex) {
          unexpectedFullTableScans++;
        } else {
          indexBackedCount++;
        }
        plans.push({
          expectedIndex: q.index,
          sql: q.sql,
          usesIndex,
          hasFullScan,
          details,
        });
      } catch (err) {
        unexpectedFullTableScans++;
        plans.push({
          expectedIndex: q.index,
          sql: q.sql,
          usesIndex: false,
          hasFullScan: true,
          details: [`ERROR: ${err instanceof Error ? err.message : String(err)}`],
        });
      }
    }

    const pragmaPenalties =
      (journalMode === "wal" ? 0 : 1) + (synchronous === 1 && writerSynchronousNormal ? 0 : 1);
    const gateFailureCount = unexpectedFullTableScans + missingV8Indexes.length + pragmaPenalties;

    const sqlTimings = [];
    for (const [qName, sql] of [
      ["jobs sequential scan", `SELECT id, document FROM jobs`],
      ["observations sequential scan", `SELECT id, document FROM observations`],
    ]) {
      try {
        const t0 = performance.now();
        const rows = db.prepare(sql).all();
        rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        sqlTimings.push({
          name: qName,
          rows: rows.length,
          ms: Number((performance.now() - t0).toFixed(2)),
        });
      } catch {
        // Table may not exist on empty fixture DBs
      }
    }

    return {
      exists: true,
      sizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
      walKB: Number(((walStat?.size ?? 0) / 1024).toFixed(1)),
      pragmas: {
        journalMode,
        synchronous,
        cacheSize,
        mmapSize,
      },
      v8Indexes: {
        expected: EXPECTED_V8_INDEXES.length,
        present: EXPECTED_V8_INDEXES.length - missingV8Indexes.length,
        missing: missingV8Indexes,
      },
      queryPlans: {
        checked: HOT_INDEXED_QUERY_SPECS.length,
        indexBackedCount,
        unexpectedFullTableScans,
        gateFailureCount,
        allValid: gateFailureCount === 0,
        plans,
      },
      tableCount: Number(tables?.cnt ?? 0),
      indexCount: existingIndexNames.size,
      sqlTimings,
    };
  } finally {
    db.close();
  }
}

export async function runBackendBench(options = {}) {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const ciMode = Boolean(options.ci);
  const strictLive = !ciMode && Boolean(options.strictLive);
  const webUrl = options.webUrl ?? process.env.PERF_WEB_URL ?? "http://localhost:5173";
  const liveJobUrl = options.jobUrl ?? process.env.PERF_JOB_URL ?? "http://127.0.0.1:5178";
  const liveAgentUrl = options.agentUrl ?? process.env.PERF_AGENT_URL ?? "http://127.0.0.1:5179";

  const appSupport = resolveAppSupportDir();
  const jobAtlasDir = path.join(appSupport, "job-atlas");
  const agentDir = path.join(appSupport, "agent");
  const dbPath = path.join(jobAtlasDir, "jobs.sqlite");
  const tokenFile = path.join(jobAtlasDir, "service.token");

  const useSyntheticDb = ciMode || (!strictLive && !fs.existsSync(dbPath));
  const jobToken = useSyntheticDb
    ? "ci-synthetic-job-service-token-0123456789abcdef"
    : fs.existsSync(tokenFile)
      ? fs.readFileSync(tokenFile, "utf8").trim()
      : "0".repeat(44);
  const agentToken = useSyntheticDb
    ? "ci-synthetic-agent-host-token"
    : process.env.BETTERME_AGENT_TOKEN || "better-me-agent-token";
  const ownerId = useSyntheticDb
    ? "00000000-0000-4000-8000-000000000001"
    : discoverSyntheticOrLocalOwnerId(agentDir);

  const repoTsPath = path.join(repoRoot, "apps/job-service/src/repository.ts");
  const writerSynchronousNormal = fs.existsSync(repoTsPath)
    ? /PRAGMA\s+synchronous\s*=\s*NORMAL/i.test(fs.readFileSync(repoTsPath, "utf8"))
    : true;

  const { tsImport } = await import("tsx/esm/api");
  const repoModUrl = pathToFileURL(repoTsPath).href;
  const { openJobRepository } = await tsImport(repoModUrl, import.meta.url);

  // 1. Seed temporary synthetic SQLite DB when --ci is active or no user jobs.sqlite exists
  let tempDbDir = null;
  let targetDbPath = dbPath;
  if (useSyntheticDb) {
    tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), "betterme-perf-ci-sqlite-"));
    targetDbPath = path.join(tempDbDir, "jobs.sqlite");
    const appModUrl = pathToFileURL(path.join(repoRoot, "apps/job-service/src/application.ts")).href;
    const { createJobApplication } = await tsImport(appModUrl, import.meta.url);

    const seedRepo = openJobRepository(targetDbPath);
    const seedApp = createJobApplication({ repository: seedRepo, backgroundEnrichment: false });
    try {
      const seedDataset = buildSyntheticAtlasDataset(64, "ci");
      await seedRepo.importSnapshot(seedDataset, {
        actorScope: "synthetic",
        idempotencyKey: "perf-ci-seed-v1",
      });
      await seedApp.registry.execute(
        "jobs.plan-address-enrichment",
        { idempotencyKey: "perf-ci-plan-enrich-v1" },
        { actorScope: "synthetic", ownerId },
      );
    } finally {
      await seedApp.shutdown().catch(() => {});
      seedRepo.close();
    }
  }

  // 2. Measure openJobRepository(readOnly)
  const openT0 = performance.now();
  const roRepo = openJobRepository(targetDbPath, { readOnly: true });
  const openJobRepoReadOnlyMs = Number((performance.now() - openT0).toFixed(2));
  let roRepoOpen = true;

  let ephemeralJobServer = null;
  let ephemeralJobApp = null;
  let ephemeralAgentServer = null;
  let ephemeralCheckpointer = null;
  let ephemeralAgentDir = null;
  let jobServiceTarget = `live (${liveJobUrl})`;
  let agentHostTarget = `live (${liveAgentUrl})`;
  let activeJobUrl = liveJobUrl;
  let activeAgentUrl = liveAgentUrl;

  try {
    const jobHeaders = { Authorization: `Bearer ${jobToken}`, "X-BetterMe-Owner": ownerId };
    const agentHeaders = { Authorization: `Bearer ${agentToken}`, "X-BetterMe-Owner": ownerId };

    let shouldSpawnEphemeralJob = ciMode || useSyntheticDb;
    if (!shouldSpawnEphemeralJob) {
      const liveJobPerfProbe = await httpProbe({
        url: `${liveJobUrl}/api/v1/perf`,
        headers: jobHeaders,
        timeoutMs: 3000,
        captureBody: true,
      });
      if (liveJobPerfProbe.status !== 200) {
        shouldSpawnEphemeralJob = !strictLive;
      } else if (!strictLive) {
        // Detect if live :5178 is an orphaned pre-reload daemon lacking current repo's zero-copy browseViewHit fast-path
        await httpProbe({
          url: `${liveJobUrl}/api/v1/atlas/browse`,
          method: "POST",
          headers: jobHeaders,
          body: {},
          timeoutMs: 15000,
        });
        const warmCheck = await httpProbe({
          url: `${liveJobUrl}/api/v1/atlas/browse`,
          method: "POST",
          headers: jobHeaders,
          body: {},
          timeoutMs: 15000,
        });
        const durMatch = warmCheck.serverTiming.match(/app;dur=([\d.]+)/);
        const appDurMs = durMatch ? Number(durMatch[1]) : warmCheck.totalMs;
        if (warmCheck.status !== 200 || appDurMs > 80) {
          shouldSpawnEphemeralJob = true;
        }
      }
    }

    if (shouldSpawnEphemeralJob) {
      const appModUrl = pathToFileURL(path.join(repoRoot, "apps/job-service/src/application.ts")).href;
      const httpModUrl = pathToFileURL(path.join(repoRoot, "apps/job-service/src/http.ts")).href;
      const { createJobApplication } = await tsImport(appModUrl, import.meta.url);
      const { createJobHttpServer } = await tsImport(httpModUrl, import.meta.url);

      ephemeralJobApp = createJobApplication({ repository: roRepo, backgroundEnrichment: false });
      ephemeralJobServer = createJobHttpServer({
        registry: ephemeralJobApp.registry,
        health: ephemeralJobApp.health,
        token: jobToken,
        allowedOrigins: ["http://localhost:5173", "http://127.0.0.1:5173"],
        host: "127.0.0.1",
        port: 0,
      });
      const addr = await ephemeralJobServer.listen();
      activeJobUrl = `http://127.0.0.1:${addr.port}`;
      jobServiceTarget = `${ciMode ? "ci-ephemeral" : "ephemeral-readonly"} (${activeJobUrl})`;
    } else {
      roRepo.close();
      roRepoOpen = false;
    }

    let shouldSpawnEphemeralAgent = ciMode;
    if (!shouldSpawnEphemeralAgent) {
      const liveAgentPerfProbe = await httpProbe({
        url: `${liveAgentUrl}/api/v1/agent/perf`,
        headers: agentHeaders,
        timeoutMs: 3000,
        captureBody: true,
      });
      shouldSpawnEphemeralAgent = !strictLive && liveAgentPerfProbe.status !== 200;
    }

    if (shouldSpawnEphemeralAgent) {
      ephemeralAgentDir = fs.mkdtempSync(path.join(os.tmpdir(), "betterme-perf-agent-"));
      const serverModUrl = pathToFileURL(path.join(repoRoot, "apps/agent-host/src/server.ts")).href;
      const ckptModUrl = pathToFileURL(path.join(repoRoot, "apps/agent-host/src/checkpointer.ts")).href;
      const serverMod = await tsImport(serverModUrl, import.meta.url);
      const createAgentHostServer = serverMod.createAgentHostServer ?? serverMod.createAgentServer;
      const { createCheckpointer } = await tsImport(ckptModUrl, import.meta.url);
      ephemeralCheckpointer = createCheckpointer(path.join(ephemeralAgentDir, "checkpoints.sqlite"));
      ephemeralAgentServer = createAgentHostServer({
        port: 0,
        host: "127.0.0.1",
        allowedOrigins: ["http://localhost:5173", "http://127.0.0.1:5173"],
        authToken: agentToken,
        checkpointer: ephemeralCheckpointer,
        runsDirectory: path.join(ephemeralAgentDir, "runs"),
        pricingDbPath: path.join(ephemeralAgentDir, "pricing.sqlite"),
        pricingSyncEnabled: false,
        evalDbPath: path.join(ephemeralAgentDir, "evals.sqlite"),
        understandingDirectory: path.join(ephemeralAgentDir, "understanding"),
        identityDirectory: path.join(ephemeralAgentDir, "identity"),
      });
      if (!ephemeralAgentServer.listening) {
        await new Promise((resolve) => ephemeralAgentServer.once("listening", resolve));
      }
      const addr = ephemeralAgentServer.address();
      activeAgentUrl = `http://127.0.0.1:${addr.port}`;
      agentHostTarget = `${ciMode ? "ci-ephemeral" : "ephemeral-isolated"} (${activeAgentUrl})`;
    }

    const endpointSpecs = [
      {
        name: "OPTIONS atlas.browse",
        method: "OPTIONS",
        url: `${activeJobUrl}/api/v1/atlas/browse`,
        headers: {
          Origin: "http://localhost:5173",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Authorization, Content-Type, X-BetterMe-Owner",
        },
      },
      {
        name: "atlas.browse",
        method: "POST",
        url: `${activeJobUrl}/api/v1/atlas/browse`,
        headers: jobHeaders,
        body: {},
        verifyBody: true,
      },
      {
        name: "sources.list",
        url: `${activeJobUrl}/api/v1/sources`,
        headers: jobHeaders,
      },
      {
        name: "enrichment.status",
        url: `${activeJobUrl}/api/v1/enrichment/status`,
        headers: jobHeaders,
      },
      {
        name: "job.perf",
        url: `${activeJobUrl}/api/v1/perf`,
        headers: jobHeaders,
        verifyBody: true,
      },
      {
        name: "agent.identity.providers",
        url: `${activeAgentUrl}/api/v1/agent/identity/providers`,
        headers: agentHeaders,
      },
      {
        name: "agent.runtime.engines",
        url: `${activeAgentUrl}/api/v1/agent/runtime/engines`,
        headers: agentHeaders,
      },
      {
        name: "agent.perf",
        url: `${activeAgentUrl}/api/v1/agent/perf`,
        headers: agentHeaders,
        verifyBody: true,
      },
      ...(ciMode
        ? []
        : [
            {
              name: "web.gateway.agent.perf",
              url: `${webUrl}/api/v1/agent/perf`,
              headers: { Origin: "http://localhost:5173" },
              verifyBody: true,
            },
            {
              name: "web.cesium.Viewer.css",
              url: `${webUrl}/cesium/Widgets/Viewer/Viewer.css`,
            },
          ]),
    ];

    const endpoints = [];
    for (const spec of endpointSpecs) {
      endpoints.push(await benchEndpoint(spec, 6));
    }

    const byName = Object.fromEntries(endpoints.map((e) => [e.name, e]));
    const atlasBrowse = byName["atlas.browse"];
    const jobPerfEp = byName["job.perf"];
    const agentPerfEp = byName["agent.perf"];
    const webGatewayAgentPerfEp = byName["web.gateway.agent.perf"];

    const browseEnvelopeVal = atlasBrowse?.parsedJson?.value ?? atlasBrowse?.parsedJson;
    const currentSnapshotId =
      atlasBrowse?.snapshotId ||
      (typeof browseEnvelopeVal?.snapshot === "string" ? browseEnvelopeVal.snapshot : null);

    let atlasBrowseUnchangedEp = null;
    if (currentSnapshotId) {
      atlasBrowseUnchangedEp = await benchEndpoint(
        {
          name: "atlas.browse.unchanged",
          method: "POST",
          url: `${activeJobUrl}/api/v1/atlas/browse`,
          headers: jobHeaders,
          body: { snapshot: currentSnapshotId },
          verifyBody: true,
        },
        6,
      );
      endpoints.push(atlasBrowseUnchangedEp);
    }

    const unchangedEnvelopeVal = atlasBrowseUnchangedEp?.parsedJson?.value ?? atlasBrowseUnchangedEp?.parsedJson;
    const unchangedKindValid = Boolean(
      currentSnapshotId &&
        atlasBrowseUnchangedEp &&
        atlasBrowseUnchangedEp.status === 200 &&
        !atlasBrowseUnchangedEp.decompressError &&
        unchangedEnvelopeVal?.kind === "unchanged" &&
        unchangedEnvelopeVal?.snapshot === currentSnapshotId,
    );

    const desktopRuntime = await probeDesktopRuntimeServer({
      repoRoot,
      ciMode,
      tsImport,
      activeJobUrl,
      activeAgentUrl,
      jobToken,
      agentToken,
    });

    const jobPerfCheck =
      jobPerfEp?.status === 200
        ? validateTelemetryPayload(jobPerfEp.parsedJson, "job-service")
        : { valid: false, reason: `HTTP ${jobPerfEp?.status ?? 0}` };

    const agentPerfCheck =
      agentPerfEp?.status === 200
        ? validateTelemetryPayload(agentPerfEp.parsedJson, "agent-host")
        : { valid: false, reason: `HTTP ${agentPerfEp?.status ?? 0}` };

    const webGatewayPerfCheck = ciMode
      ? { valid: false, skippedInCi: true, reason: "ci-ephemeral-mode" }
      : webGatewayAgentPerfEp?.status === 200
        ? validateTelemetryPayload(webGatewayAgentPerfEp.parsedJson, "agent-host")
        : { valid: false, reason: `HTTP ${webGatewayAgentPerfEp?.status ?? 0}` };

    const jobServerTimingPresent = Boolean(atlasBrowse?.serverTiming && atlasBrowse.serverTiming.includes("dur="));
    const agentServerTimingPresent = Boolean(
      (agentPerfEp?.serverTiming && agentPerfEp.serverTiming.includes("dur=")) ||
        (byName["agent.identity.providers"]?.serverTiming &&
          byName["agent.identity.providers"].serverTiming.includes("dur=")),
    );

    const sqlite = inspectJobsSqlite(targetDbPath, { writerSynchronousNormal });

    // Strip full parsedJson blobs before returning structured result
    const cleanEndpoints = endpoints.map((ep) => {
      const copy = { ...ep };
      delete copy.parsedJson;
      return copy;
    });

    return {
      timestamp: new Date().toISOString(),
      ciMode,
      syntheticDb: useSyntheticDb,
      jobServiceTarget,
      agentHostTarget,
      openJobRepoReadOnlyMs,
      atlasBrowse: {
        status: atlasBrowse?.status ?? 0,
        snapshotId: currentSnapshotId,
        coldTotalMs: atlasBrowse?.coldTotalMs ?? 0,
        warmTtfbP50Ms: atlasBrowse?.ttfbP50Ms ?? 0,
        warmTotalP50Ms: atlasBrowse?.totalP50Ms ?? 0,
        warmTotalP95Ms: atlasBrowse?.totalP95Ms ?? 0,
        wireBytes: atlasBrowse?.wireBytes ?? 0,
        wireKB: Number(((atlasBrowse?.wireBytes ?? 0) / 1024).toFixed(2)),
        wireMiB: atlasBrowse?.wireMiB ?? 0,
        contentEncoding: atlasBrowse?.contentEncoding ?? "none",
        decompressedBytes: atlasBrowse?.decompressedBytes ?? null,
        decompressValid: atlasBrowse?.status === 200 && !atlasBrowse?.decompressError,
        decompressError: atlasBrowse?.decompressError ?? null,
        serverTiming: atlasBrowse?.serverTiming ?? "",
        exposeHeaders: atlasBrowse?.exposeHeaders ?? "",
      },
      atlasBrowseUnchanged: {
        valid: unchangedKindValid,
        snapshotId: currentSnapshotId,
        status: atlasBrowseUnchangedEp?.status ?? 0,
        kind: unchangedEnvelopeVal?.kind ?? null,
        coldTotalMs: atlasBrowseUnchangedEp?.coldTotalMs ?? null,
        warmTtfbP50Ms: atlasBrowseUnchangedEp?.ttfbP50Ms ?? null,
        warmTotalP50Ms: unchangedKindValid ? atlasBrowseUnchangedEp.totalP50Ms : null,
        warmTotalP95Ms: unchangedKindValid ? atlasBrowseUnchangedEp.totalP95Ms : null,
        wireBytes: unchangedKindValid ? atlasBrowseUnchangedEp.wireBytes : null,
        contentEncoding: atlasBrowseUnchangedEp?.contentEncoding ?? "none",
        serverTiming: atlasBrowseUnchangedEp?.serverTiming ?? "",
      },
      desktopRuntime,
      telemetry: {
        serverTimingPresent: jobServerTimingPresent && agentServerTimingPresent,
        jobServerTimingPresent,
        agentServerTimingPresent,
        jobPerf: jobPerfCheck,
        agentPerf: agentPerfCheck,
        webGatewayAgentPerf: webGatewayPerfCheck,
      },
      endpoints: cleanEndpoints,
      sqlite,
    };
  } finally {
    if (ephemeralJobServer) {
      await ephemeralJobServer.close().catch(() => {});
    }
    if (ephemeralJobApp) {
      await ephemeralJobApp.shutdown().catch(() => {});
    }
    if (roRepoOpen) {
      try {
        roRepo.close();
      } catch {}
    }
    if (ephemeralAgentServer) {
      await new Promise((resolve) => ephemeralAgentServer.close(() => resolve()));
    }
    if (ephemeralCheckpointer && typeof ephemeralCheckpointer.conn?.close === "function") {
      try {
        ephemeralCheckpointer.conn.close();
      } catch {}
    }
    safeRmDir(ephemeralAgentDir);
    safeRmDir(tempDbDir);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const ci = process.argv.includes("--ci");
  const strictLive = process.argv.includes("--strict-live");
  runBackendBench({ ci, strictLive })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
