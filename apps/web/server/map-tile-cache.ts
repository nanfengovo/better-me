import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";
import { getNetworkFetch, isTrustedLocalRequest } from "./network-proxy";

const MAP_CACHE_ROUTE = "/api/map-cache";
const MAX_SINGLE_ASSET_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_CACHE_BYTES = 250 * 1024 * 1024;
const DEFAULT_MAX_CACHE_FILES = 12_000;
const PRUNE_EVERY_WRITES = 96;

type MapCacheRule = {
  pattern: RegExp;
  freshTtlMs: number;
  staleTtlMs: number;
  browserCacheControl: string;
  defaultContentType: string;
};

const ALLOWED_MAP_RULES: readonly MapCacheRule[] = [
  // OpenFreeMap versioned planet vector tiles (content-immutable per planet build).
  {
    pattern: /^https:\/\/tiles\.openfreemap\.org\/planet\/[\w.-]+\/\d{1,2}\/\d+\/\d+\.pbf$/,
    freshTtlMs: 14 * 24 * 60 * 60 * 1000,
    staleTtlMs: 60 * 24 * 60 * 60 * 1000,
    browserCacheControl: "public, max-age=86400",
    defaultContentType: "application/x-protobuf",
  },
  // OpenFreeMap TileJSON manifest (rotates roughly weekly).
  {
    pattern: /^https:\/\/tiles\.openfreemap\.org\/planet$/,
    freshTtlMs: 60 * 60 * 1000,
    staleTtlMs: 30 * 24 * 60 * 60 * 1000,
    browserCacheControl: "public, max-age=1800",
    defaultContentType: "application/json; charset=utf-8",
  },
  // OpenFreeMap style documents.
  {
    pattern: /^https:\/\/tiles\.openfreemap\.org\/styles\/(?:positron|dark|liberty|bright)$/,
    freshTtlMs: 24 * 60 * 60 * 1000,
    staleTtlMs: 30 * 24 * 60 * 60 * 1000,
    browserCacheControl: "public, max-age=3600",
    defaultContentType: "application/json; charset=utf-8",
  },
  // OpenFreeMap sprites.
  {
    pattern: /^https:\/\/tiles\.openfreemap\.org\/sprites\/[\w./@%-]+$/,
    freshTtlMs: 14 * 24 * 60 * 60 * 1000,
    staleTtlMs: 60 * 24 * 60 * 60 * 1000,
    browserCacheControl: "public, max-age=86400",
    defaultContentType: "application/octet-stream",
  },
  // Esri ArcGIS World Imagery satellite raster tiles.
  {
    pattern: /^https:\/\/server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery\/MapServer\/tile\/\d{1,2}\/\d+\/\d+$/,
    freshTtlMs: 7 * 24 * 60 * 60 * 1000,
    staleTtlMs: 30 * 24 * 60 * 60 * 1000,
    browserCacheControl: "public, max-age=86400",
    defaultContentType: "image/jpeg",
  },
  // AWS Mapzen Terrarium elevation DEM tiles.
  {
    pattern: /^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\/\d{1,2}\/\d+\/\d+\.png$/,
    freshTtlMs: 14 * 24 * 60 * 60 * 1000,
    staleTtlMs: 60 * 24 * 60 * 60 * 1000,
    browserCacheControl: "public, max-age=86400",
    defaultContentType: "image/png",
  },
  // OpenStreetMap standard raster tiles (interactive viewport caching only; no bulk prefetch).
  {
    pattern: /^https:\/\/tile\.openstreetmap\.org\/\d{1,2}\/\d+\/\d+\.png$/,
    freshTtlMs: 7 * 24 * 60 * 60 * 1000,
    staleTtlMs: 30 * 24 * 60 * 60 * 1000,
    browserCacheControl: "public, max-age=3600",
    defaultContentType: "image/png",
  },
];

export function matchAllowedMapCacheRule(rawUrl: string): { url: URL; rule: MapCacheRule } | null {
  if (!rawUrl || rawUrl.length > 512) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash || parsed.search) {
    return null;
  }
  const normalized = parsed.href;
  for (const rule of ALLOWED_MAP_RULES) {
    if (rule.pattern.test(normalized)) {
      return { url: parsed, rule };
    }
  }
  return null;
}

export function isAllowedMapCacheUrl(rawUrl: string): boolean {
  return matchAllowedMapCacheRule(rawUrl) !== null;
}

type DiskMeta = {
  url: string;
  status: number;
  contentType: string;
  etag?: string;
  cachedAt: number;
  freshUntil: number;
  staleUntil: number;
  bytes: number;
};

export type MapCacheLookupResult = {
  status: number;
  body: Buffer;
  contentType: string;
  etag?: string;
  cacheControl: string;
  cacheState: "HIT" | "STALE" | "MISS";
};

export type MapTileCacheStoreOptions = {
  directory: string;
  getFetch?: () => Promise<typeof fetch>;
  maxBytes?: number;
  maxFiles?: number;
  upstreamTimeoutMs?: number;
};

function cacheHash(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

async function atomicWriteFile(targetPath: string, data: Buffer | string): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.tmp-${randomUUID()}`);
  try {
    await fs.writeFile(tempPath, data);
    await fs.rename(tempPath, targetPath);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

async function readBoundedResponseBuffer(response: Response, limit: number): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error("map_asset_too_large");
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new Error("map_asset_too_large");
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    reader.releaseLock();
  }
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
}

function parseMaxAgeMs(cacheControl: string | null): number | undefined {
  if (!cacheControl) return undefined;
  const match = /(?:^|,)\s*max-age\s*=\s*(?:"(\d+)"|(\d+))\s*(?:,|$)/i.exec(cacheControl);
  if (!match) return undefined;
  const seconds = Number(match[1] ?? match[2]);
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

export function createMapTileCacheStore(options: MapTileCacheStoreOptions) {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_CACHE_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_CACHE_FILES;
  const upstreamTimeoutMs = options.upstreamTimeoutMs ?? 12_000;
  const getFetch = options.getFetch ?? (() => getNetworkFetch());
  const inFlight = new Map<string, Promise<MapCacheLookupResult>>();
  let writeCounter = 0;
  let pruning = false;

  const pathsFor = (url: string) => {
    const hash = cacheHash(url);
    const shard = path.join(options.directory, hash.slice(0, 2));
    return {
      binPath: path.join(shard, `${hash}.bin`),
      metaPath: path.join(shard, `${hash}.meta.json`),
    };
  };

  async function readFromDisk(url: string): Promise<{ meta: DiskMeta; body: Buffer } | undefined> {
    const { binPath, metaPath } = pathsFor(url);
    try {
      const rawMeta = await fs.readFile(metaPath, "utf8");
      const meta = JSON.parse(rawMeta) as Partial<DiskMeta>;
      if (
        meta.url !== url
        || typeof meta.status !== "number"
        || typeof meta.contentType !== "string"
        || typeof meta.cachedAt !== "number"
        || typeof meta.freshUntil !== "number"
        || typeof meta.staleUntil !== "number"
      ) {
        return undefined;
      }
      const body = await fs.readFile(binPath);
      if (typeof meta.bytes === "number" && body.byteLength !== meta.bytes) {
        return undefined;
      }
      // Touch mtime lazily for approximate LRU retention without failing reads.
      const now = new Date();
      void fs.utimes(metaPath, now, now).catch(() => undefined);
      return { meta: meta as DiskMeta, body };
    } catch {
      return undefined;
    }
  }

  async function writeToDisk(url: string, meta: DiskMeta, body: Buffer): Promise<void> {
    const { binPath, metaPath } = pathsFor(url);
    await atomicWriteFile(binPath, body);
    await atomicWriteFile(metaPath, JSON.stringify(meta));
    if (!pruning && ++writeCounter >= PRUNE_EVERY_WRITES) {
      writeCounter = 0;
      pruning = true;
      void pruneDisk().finally(() => { pruning = false; });
    }
  }

  async function pruneDisk(): Promise<void> {
    try {
      const shards = await fs.readdir(options.directory, { withFileTypes: true });
      const items: Array<{ binPath: string; metaPath: string; mtimeMs: number; size: number }> = [];
      let totalBytes = 0;
      for (const shard of shards) {
        if (!shard.isDirectory()) continue;
        const shardDir = path.join(options.directory, shard.name);
        const entries = await fs.readdir(shardDir).catch(() => [] as string[]);
        for (const name of entries) {
          if (!name.endsWith(".meta.json")) continue;
          const metaPath = path.join(shardDir, name);
          const binPath = path.join(shardDir, `${name.slice(0, -".meta.json".length)}.bin`);
          try {
            const [metaStat, binStat] = await Promise.all([fs.lstat(metaPath), fs.lstat(binPath)]);
            if (!metaStat.isFile() || !binStat.isFile()) continue;
            const size = metaStat.size + binStat.size;
            totalBytes += size;
            items.push({ binPath, metaPath, mtimeMs: metaStat.mtimeMs, size });
          } catch {
            await fs.unlink(metaPath).catch(() => undefined);
            await fs.unlink(binPath).catch(() => undefined);
          }
        }
      }
      if (items.length <= maxFiles && totalBytes <= maxBytes) return;
      items.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const targetFiles = Math.floor(maxFiles * 0.85);
      const targetBytes = Math.floor(maxBytes * 0.85);
      let remainingFiles = items.length;
      let remainingBytes = totalBytes;
      for (const item of items) {
        if (remainingFiles <= targetFiles && remainingBytes <= targetBytes) break;
        await fs.unlink(item.metaPath).catch(() => undefined);
        await fs.unlink(item.binPath).catch(() => undefined);
        remainingFiles -= 1;
        remainingBytes -= item.size;
      }
    } catch {
      /* Disk cache pruning is best-effort. */
    }
  }

  async function fetchUpstream(
    url: URL,
    rule: MapCacheRule,
    staleFallback?: { meta: DiskMeta; body: Buffer },
  ): Promise<MapCacheLookupResult> {
    const normalized = url.href;
    const existing = inFlight.get(normalized);
    if (existing) return existing;
    const work = (async (): Promise<MapCacheLookupResult> => {
      try {
        const fetcher = await getFetch();
        const headers: Record<string, string> = {
          "User-Agent": "BetterMe-Desktop/1.5 (https://github.com/nanfengovo/better-me)",
        };
        if (rule.defaultContentType.includes("json")) {
          headers["Accept"] = "application/json";
        }
        if (staleFallback?.meta.etag) {
          headers["If-None-Match"] = staleFallback.meta.etag;
        }
        const response = await fetcher(normalized, {
          method: "GET",
          headers,
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(upstreamTimeoutMs),
        });
        const now = Date.now();
        if (response.status === 304 && staleFallback) {
          void response.body?.cancel().catch(() => undefined);
          const refreshedMeta: DiskMeta = {
            ...staleFallback.meta,
            cachedAt: now,
            freshUntil: now + rule.freshTtlMs,
            staleUntil: now + rule.staleTtlMs,
          };
          await writeToDisk(normalized, refreshedMeta, staleFallback.body).catch(() => undefined);
          return {
            status: staleFallback.meta.status,
            body: staleFallback.body,
            contentType: staleFallback.meta.contentType,
            etag: refreshedMeta.etag,
            cacheControl: rule.browserCacheControl,
            cacheState: "HIT",
          };
        }
        if (response.status === 200 || response.status === 204) {
          const body = response.status === 204 ? Buffer.alloc(0) : await readBoundedResponseBuffer(response, MAX_SINGLE_ASSET_BYTES);
          const contentType = response.headers.get("content-type")?.trim() || rule.defaultContentType;
          const upstreamCacheControl = response.headers.get("cache-control");
          const etag = response.headers.get("etag") ?? `"${cacheHash(normalized).slice(0, 12)}-${body.byteLength.toString(16)}"`;
          const allowStore = !/\bno-store\b/i.test(upstreamCacheControl ?? "");
          if (allowStore) {
            const upstreamMaxAge = parseMaxAgeMs(upstreamCacheControl);
            const freshTtl = Math.max(rule.freshTtlMs, Math.min(upstreamMaxAge ?? 0, 30 * 24 * 60 * 60 * 1000));
            const meta: DiskMeta = {
              url: normalized,
              status: response.status,
              contentType,
              etag,
              cachedAt: now,
              freshUntil: now + freshTtl,
              staleUntil: now + Math.max(rule.staleTtlMs, freshTtl),
              bytes: body.byteLength,
            };
            await writeToDisk(normalized, meta, body).catch(() => undefined);
          }
          return {
            status: response.status,
            body,
            contentType,
            etag,
            cacheControl: allowStore ? rule.browserCacheControl : "no-store",
            cacheState: "MISS",
          };
        }
        void response.body?.cancel().catch(() => undefined);
        if (staleFallback && staleFallback.meta.staleUntil > now && response.status >= 500) {
          return {
            status: staleFallback.meta.status,
            body: staleFallback.body,
            contentType: staleFallback.meta.contentType,
            etag: staleFallback.meta.etag,
            cacheControl: "public, max-age=300",
            cacheState: "STALE",
          };
        }
        return {
          status: response.status,
          body: Buffer.alloc(0),
          contentType: "application/json; charset=utf-8",
          cacheControl: "no-store",
          cacheState: "MISS",
        };
      } catch {
        const now = Date.now();
        if (staleFallback && staleFallback.meta.staleUntil > now) {
          return {
            status: staleFallback.meta.status,
            body: staleFallback.body,
            contentType: staleFallback.meta.contentType,
            etag: staleFallback.meta.etag,
            cacheControl: "public, max-age=300",
            cacheState: "STALE",
          };
        }
        return {
          status: 502,
          body: Buffer.from(JSON.stringify({ error: "map_upstream_unavailable" })),
          contentType: "application/json; charset=utf-8",
          cacheControl: "no-store",
          cacheState: "MISS",
        };
      }
    })().finally(() => {
      if (inFlight.get(normalized) === work) inFlight.delete(normalized);
    });
    inFlight.set(normalized, work);
    return work;
  }

  async function resolve(rawUrl: string, options?: { bypassFresh?: boolean }): Promise<MapCacheLookupResult | null> {
    const matched = matchAllowedMapCacheRule(rawUrl);
    if (!matched) return null;
    const { url, rule } = matched;
    const disk = await readFromDisk(url.href);
    const now = Date.now();
    if (disk && !options?.bypassFresh && disk.meta.freshUntil > now) {
      return {
        status: disk.meta.status,
        body: disk.body,
        contentType: disk.meta.contentType,
        etag: disk.meta.etag,
        cacheControl: rule.browserCacheControl,
        cacheState: "HIT",
      };
    }
    return fetchUpstream(url, rule, disk);
  }

  return { resolve, pruneDisk };
}

export function createMapTileCacheMiddleware(options: MapTileCacheStoreOptions & { skipTrustCheck?: boolean }) {
  const store = createMapTileCacheStore(options);
  return async (req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> => {
    const parsedUrl = new URL(req.url ?? "/", "http://localhost");
    if (parsedUrl.pathname !== MAP_CACHE_ROUTE) {
      next();
      return;
    }
    if (!options.skipTrustCheck && !isTrustedLocalRequest(req)) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ error: "local_origin_required" }));
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    const targetUrl = parsedUrl.searchParams.get("url") ?? "";
    const bypassFresh = parsedUrl.searchParams.get("refresh") === "1"
      || /\bno-cache\b/i.test(String(req.headers["cache-control"] ?? ""));
    const result = await store.resolve(targetUrl, { bypassFresh });
    if (!result) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ error: "disallowed_map_url" }));
      return;
    }
    const ifNoneMatch = req.headers["if-none-match"];
    if (
      result.status === 200
      && result.etag
      && typeof ifNoneMatch === "string"
      && ifNoneMatch.split(",").some((tag) => {
        const clean = tag.trim();
        return clean === "*" || clean === result.etag || clean === `W/${result.etag}`;
      })
    ) {
      res.writeHead(304, {
        "Cache-Control": result.cacheControl,
        ETag: result.etag,
        "X-BetterMe-Map-Cache": result.cacheState,
        "X-Content-Type-Options": "nosniff",
      });
      res.end();
      return;
    }
    const headers: Record<string, string> = {
      "Content-Type": result.contentType,
      "Cache-Control": result.cacheControl,
      "X-BetterMe-Map-Cache": result.cacheState,
      "X-Content-Type-Options": "nosniff",
      "Content-Length": String(result.body.byteLength),
    };
    if (result.etag) headers["ETag"] = result.etag;
    res.writeHead(result.status, headers);
    res.end(req.method === "HEAD" ? undefined : result.body);
  };
}

export function mapTileCachePlugin(): Plugin {
  let middleware: ReturnType<typeof createMapTileCacheMiddleware>;
  return {
    name: "betterme-map-tile-cache",
    configResolved(config) {
      const cacheDir = path.resolve(config.root, "../..", "data/map-tile-cache");
      middleware = createMapTileCacheMiddleware({ directory: cacheDir });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => { void middleware(req, res, next); });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => { void middleware(req, res, next); });
    },
  };
}
