import type { AddProtocolAction, RequestParameters } from "maplibre-gl";
import { isStaticPublicPreview } from "../../../../lib/runtime-mode";

const CACHE_NAME = "betterme-atlas-map-cache-v1";
const HEADER_CACHED_AT = "x-betterme-cached-at";
const HEADER_FRESH_UNTIL = "x-betterme-fresh-until";
const HEADER_STALE_UNTIL = "x-betterme-stale-until";
const HEADER_ORIGINAL_STATUS = "x-betterme-original-status";
const MAX_CACHE_ENTRIES = 1_500;
const PRUNE_TARGET_ENTRIES = 1_250;
const PRUNE_EVERY_WRITES = 80;
const MAX_SINGLE_BYTES = 8 * 1024 * 1024;

type ClientCacheRule = {
  pattern: RegExp;
  freshTtlMs: number;
  staleTtlMs: number;
  assetProtocolEligible: boolean;
};

const CLIENT_MAP_RULES: readonly ClientCacheRule[] = [
  // OpenFreeMap versioned planet vector tiles (managed by openfreemap-requests.ts)
  {
    pattern: /^https:\/\/tiles\.openfreemap\.org\/planet\/[\w.-]+\/\d{1,2}\/\d+\/\d+\.pbf$/,
    freshTtlMs: 14 * 24 * 60 * 60 * 1000,
    staleTtlMs: 60 * 24 * 60 * 60 * 1000,
    assetProtocolEligible: false,
  },
  // OpenFreeMap TileJSON manifest (managed by openfreemap-requests.ts)
  {
    pattern: /^https:\/\/tiles\.openfreemap\.org\/planet$/,
    freshTtlMs: 60 * 60 * 1000,
    staleTtlMs: 30 * 24 * 60 * 60 * 1000,
    assetProtocolEligible: false,
  },
  // OpenFreeMap vector styles (managed by vector-style.ts)
  {
    pattern: /^https:\/\/tiles\.openfreemap\.org\/styles\/(?:positron|dark|liberty|bright)$/,
    freshTtlMs: 24 * 60 * 60 * 1000,
    staleTtlMs: 30 * 24 * 60 * 60 * 1000,
    assetProtocolEligible: false,
  },
  // OpenFreeMap sprites
  {
    pattern: /^https:\/\/tiles\.openfreemap\.org\/sprites\/[\w./@%-]+$/,
    freshTtlMs: 14 * 24 * 60 * 60 * 1000,
    staleTtlMs: 60 * 24 * 60 * 60 * 1000,
    assetProtocolEligible: true,
  },
  // Esri ArcGIS World Imagery satellite raster tiles
  {
    pattern: /^https:\/\/server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery\/MapServer\/tile\/\d{1,2}\/\d+\/\d+$/,
    freshTtlMs: 7 * 24 * 60 * 60 * 1000,
    staleTtlMs: 30 * 24 * 60 * 60 * 1000,
    assetProtocolEligible: true,
  },
  // AWS Mapzen Terrarium elevation DEM tiles
  {
    pattern: /^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\/\d{1,2}\/\d+\/\d+\.png$/,
    freshTtlMs: 14 * 24 * 60 * 60 * 1000,
    staleTtlMs: 60 * 24 * 60 * 60 * 1000,
    assetProtocolEligible: true,
  },
  // OpenStreetMap standard raster tiles (viewport caching only; no bulk prefetch)
  {
    pattern: /^https:\/\/tile\.openstreetmap\.org\/\d{1,2}\/\d+\/\d+\.png$/,
    freshTtlMs: 7 * 24 * 60 * 60 * 1000,
    staleTtlMs: 30 * 24 * 60 * 60 * 1000,
    assetProtocolEligible: true,
  },
];

export function matchClientMapRule(rawUrl: string): ClientCacheRule | null {
  if (!rawUrl || rawUrl.length > 512) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash || parsed.search) {
      return null;
    }
    const href = parsed.href;
    for (const rule of CLIENT_MAP_RULES) {
      if (rule.pattern.test(href)) return rule;
    }
  } catch {
    return null;
  }
  return null;
}

export type MapTileCacheEntry = {
  response: Response;
  fresh: boolean;
  stale: boolean;
  cachedAt: number;
};

export type BrowserMapTileCache = {
  read: (url: string) => Promise<MapTileCacheEntry | undefined>;
  write: (url: string, response: Response) => Promise<void>;
  fetchNetwork: (url: string, init?: RequestInit & { bypassProxyFresh?: boolean }) => Promise<Response>;
  fetchWithCache: (url: string, init?: RequestInit & { bypassFresh?: boolean }) => Promise<Response>;
};

export type CreateBrowserMapTileCacheOptions = {
  cacheStorage?: CacheStorage | null;
  fetcher?: typeof fetch;
  useLocalProxy?: boolean;
  origin?: string;
  now?: () => number;
};

function canUseDefaultLocalProxy(): boolean {
  if (typeof window === "undefined" || isStaticPublicPreview()) return false;
  try {
    const { protocol, hostname } = window.location;
    if (hostname.endsWith(".invalid") || hostname.endsWith(".example")) return false;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function isCacheableResponseHeaders(headers: Headers): boolean {
  const policy = headers.get("cache-control") ?? "";
  if (/\bno-store\b/i.test(policy)) return false;
  const varies = (headers.get("vary") ?? "")
    .split(",")
    .some((name) => name.trim() && name.trim().toLowerCase() !== "accept-encoding");
  return !varies;
}

function parseMaxAgeMs(headers: Headers): number | undefined {
  const policy = headers.get("cache-control") ?? "";
  const match = /(?:^|,)\s*max-age\s*=\s*(?:"(\d+)"|(\d+))\s*(?:,|$)/i.exec(policy);
  if (!match) return undefined;
  const seconds = Number(match[1] ?? match[2]);
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

export function createBrowserMapTileCache(options: CreateBrowserMapTileCacheOptions = {}): BrowserMapTileCache {
  const storage = options.cacheStorage === undefined
    ? (typeof globalThis.caches !== "undefined" ? globalThis.caches : null)
    : options.cacheStorage;
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? (() => Date.now());
  const origin = options.origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  let proxyAvailable = options.useLocalProxy ?? canUseDefaultLocalProxy();
  let cacheOpenPromise: Promise<Cache | null> | undefined;
  const pendingWrites = new Map<string, Promise<void>>();
  let writesSincePrune = 0;
  let pruning = false;

  const openCache = (): Promise<Cache | null> => {
    if (!storage) return Promise.resolve(null);
    cacheOpenPromise ??= storage.open(CACHE_NAME).catch(() => null);
    return cacheOpenPromise;
  };

  async function pruneIfNeeded(cache: Cache): Promise<void> {
    if (pruning || ++writesSincePrune < PRUNE_EVERY_WRITES) return;
    writesSincePrune = 0;
    pruning = true;
    try {
      const keys = await cache.keys();
      if (keys.length <= MAX_CACHE_ENTRIES) return;
      const excess = keys.length - PRUNE_TARGET_ENTRIES;
      // Cache API preserves insertion order in Chromium/WebKit; evict oldest entries first.
      for (const req of keys.slice(0, excess)) {
        await cache.delete(req).catch(() => undefined);
      }
    } catch {
      /* Pruning is best-effort. */
    } finally {
      pruning = false;
    }
  }

  async function read(url: string): Promise<MapTileCacheEntry | undefined> {
    if (!matchClientMapRule(url)) return undefined;
    const inflightWrite = pendingWrites.get(url);
    if (inflightWrite) {
      await inflightWrite.catch(() => undefined);
    }
    const cache = await openCache();
    if (!cache) return undefined;
    try {
      const matched = await cache.match(url);
      if (!matched) return undefined;
      const currentTime = now();
      const cachedAt = Number(matched.headers.get(HEADER_CACHED_AT) ?? 0);
      const freshUntil = Number(matched.headers.get(HEADER_FRESH_UNTIL) ?? 0);
      const staleUntil = Number(matched.headers.get(HEADER_STALE_UNTIL) ?? 0);
      if (!Number.isFinite(staleUntil) || currentTime > staleUntil) {
        void cache.delete(url).catch(() => undefined);
        return undefined;
      }
      const originalStatus = Number(matched.headers.get(HEADER_ORIGINAL_STATUS) ?? matched.status);
      let restored = matched;
      if (originalStatus === 204 && matched.status !== 204) {
        const headers = new Headers(matched.headers);
        headers.delete(HEADER_CACHED_AT);
        headers.delete(HEADER_FRESH_UNTIL);
        headers.delete(HEADER_STALE_UNTIL);
        headers.delete(HEADER_ORIGINAL_STATUS);
        restored = new Response(null, { status: 204, headers });
      }
      const fresh = currentTime <= freshUntil;
      return { response: restored, fresh, stale: !fresh, cachedAt };
    } catch {
      return undefined;
    }
  }

  function write(url: string, response: Response): Promise<void> {
    const rule = matchClientMapRule(url);
    if (!rule) return Promise.resolve();
    if (response.status !== 200 && response.status !== 204) return Promise.resolve();
    if (!isCacheableResponseHeaders(response.headers)) return Promise.resolve();
    // Clone synchronously before yielding so the caller can immediately consume the original response body.
    let bodyPromise: Promise<ArrayBuffer>;
    try {
      bodyPromise = response.status === 204
        ? Promise.resolve(new ArrayBuffer(0))
        : response.clone().arrayBuffer();
    } catch {
      return Promise.resolve();
    }
    const responseHeaders = new Headers(response.headers);
    const responseStatus = response.status;
    const task = (async () => {
      const cache = await openCache();
      if (!cache) return;
      try {
        const bytes = await bodyPromise;
        if (bytes.byteLength > MAX_SINGLE_BYTES) return;
        const currentTime = now();
        const upstreamMaxAge = parseMaxAgeMs(responseHeaders);
        const freshTtl = Math.max(rule.freshTtlMs, Math.min(upstreamMaxAge ?? 0, 30 * 24 * 60 * 60 * 1000));
        const staleTtl = Math.max(rule.staleTtlMs, freshTtl);
        const headers = new Headers();
        for (const name of ["content-type", "cache-control", "expires", "etag", "date"]) {
          const value = responseHeaders.get(name);
          if (value) headers.set(name, value);
        }
        if (!headers.has("cache-control")) {
          headers.set("cache-control", `public, max-age=${Math.floor(freshTtl / 1000)}`);
        }
        headers.set(HEADER_CACHED_AT, String(currentTime));
        headers.set(HEADER_FRESH_UNTIL, String(currentTime + freshTtl));
        headers.set(HEADER_STALE_UNTIL, String(currentTime + staleTtl));
        headers.set(HEADER_ORIGINAL_STATUS, String(responseStatus));
        // Cache API requires 200 (not 204) in several engines; HEADER_ORIGINAL_STATUS preserves 204.
        const storable = new Response(bytes, { status: 200, headers });
        await cache.put(url, storable);
        void pruneIfNeeded(cache);
      } catch {
        /* Storage write failures never disrupt live map rendering. */
      }
    })();
    pendingWrites.set(url, task);
    void task.finally(() => {
      if (pendingWrites.get(url) === task) pendingWrites.delete(url);
    });
    return task;
  }

  async function fetchNetwork(
    url: string,
    init: RequestInit & { bypassProxyFresh?: boolean } = {},
  ): Promise<Response> {
    const { bypassProxyFresh, ...fetchInit } = init;
    if (proxyAvailable && origin && matchClientMapRule(url)) {
      const proxyUrl = `${origin}/api/map-cache?url=${encodeURIComponent(url)}${bypassProxyFresh ? "&refresh=1" : ""}`;
      try {
        const proxied = await fetcher(proxyUrl, {
          ...fetchInit,
          credentials: "include",
          cache: bypassProxyFresh ? "no-store" : "default",
        });
        if (proxied.status === 404 || proxied.status === 405 || proxied.status === 501) {
          void proxied.body?.cancel().catch(() => undefined);
          proxyAvailable = false;
        } else if (proxied.status !== 502 && proxied.status !== 503 && proxied.status !== 504 && proxied.status !== 401 && proxied.status !== 403) {
          return proxied;
        } else {
          void proxied.body?.cancel().catch(() => undefined);
        }
      } catch (error) {
        if (fetchInit.signal?.aborted) throw error;
        // Fall through to direct HTTPS fetch if local proxy errored.
      }
    }
    return fetcher(url, {
      ...fetchInit,
      credentials: "omit",
    });
  }

  async function fetchWithCache(
    url: string,
    init: RequestInit & { bypassFresh?: boolean } = {},
  ): Promise<Response> {
    const bypass = init.bypassFresh === true || init.cache === "reload" || init.cache === "no-store";
    const cached = await read(url);
    if (cached && cached.fresh && !bypass) {
      return cached.response;
    }
    try {
      const networkResponse = await fetchNetwork(url, { ...init, bypassProxyFresh: bypass });
      if (networkResponse.ok) {
        if (init.cache !== "no-store") {
          void write(url, networkResponse);
        }
        return networkResponse;
      }
      if (cached && networkResponse.status >= 500) {
        void networkResponse.body?.cancel().catch(() => undefined);
        return cached.response;
      }
      return networkResponse;
    } catch (error) {
      if (init.signal?.aborted) throw error;
      if (cached) return cached.response;
      throw error;
    }
  }

  return { read, write, fetchNetwork, fetchWithCache };
}

let defaultCacheInstance: BrowserMapTileCache | null | undefined;

/** Returns the browser-scoped persistent map cache, or undefined in headless/Node environments without Cache API or local proxy. */
export function getDefaultBrowserMapTileCache(): BrowserMapTileCache | undefined {
  if (defaultCacheInstance !== undefined) return defaultCacheInstance ?? undefined;
  const hasCaches = typeof globalThis.caches !== "undefined";
  const hasLocalProxy = canUseDefaultLocalProxy();
  if (!hasCaches && !hasLocalProxy) {
    defaultCacheInstance = null;
    return undefined;
  }
  defaultCacheInstance = createBrowserMapTileCache();
  return defaultCacheInstance;
}

type ProtocolRegistry = {
  addProtocol?: (name: string, load: AddProtocolAction) => void;
  removeProtocol?: (name: string) => void;
};

let assetProtocolCounter = 0;

/** Caches allowlisted public map imagery, terrain DEM, OSM raster tiles, and sprites across reloads. */
export function installCachedMapAssetProtocol(
  mapSignal: AbortSignal,
  registry: ProtocolRegistry,
  options: { cache?: BrowserMapTileCache; deadlineMs?: number } = {},
) {
  const cache = options.cache ?? getDefaultBrowserMapTileCache();
  if (!cache || !registry.addProtocol || !registry.removeProtocol || mapSignal.aborted) return undefined;

  const protocol = `atlas-cached-asset-${++assetProtocolCounter}`;
  const prefix = `${protocol}://`;
  const deadlineMs = options.deadlineMs ?? 12_000;

  type InFlightEntry = { owner: AbortController; readers: number; result: ReturnType<AddProtocolAction> };
  const inFlight = new Map<string, InFlightEntry>();

  const loadResource = async (params: RequestParameters, owner: AbortController) => {
    const url = "https://" + params.url.slice(prefix.length);
    const rule = matchClientMapRule(url);
    if (!params.url.startsWith(prefix) || !rule || !rule.assetProtocolEligible) {
      throw new Error("Disallowed cached map asset URL.");
    }
    const signal = AbortSignal.any([mapSignal, owner.signal, AbortSignal.timeout(deadlineMs)]);
    const response = await cache.fetchWithCache(url, {
      signal,
      headers: params.headers as HeadersInit | undefined,
      cache: params.cache,
      referrerPolicy: params.referrerPolicy,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw Object.assign(new Error(`Map asset HTTP ${response.status}`), {
        status: response.status,
        httpStatus: response.status,
      });
    }
    const contentType = response.headers.get("content-type") ?? "";
    const isJson = params.type === "json" || url.endsWith(".json") || contentType.includes("application/json");
    const data = isJson ? await response.json() : await response.arrayBuffer();
    signal.throwIfAborted();
    return {
      data,
      cacheControl: response.headers.get("cache-control"),
      expires: response.headers.get("expires"),
      etag: response.headers.get("etag") ?? undefined,
    };
  };

  const load: AddProtocolAction = async (params, controller) => {
    const signal = AbortSignal.any([mapSignal, controller.signal]);
    signal.throwIfAborted();
    const key = `${params.type ?? "bin"}|${params.url}`;
    let entry = inFlight.get(key);
    if (!entry) {
      const owner = new AbortController();
      const result = loadResource(params, owner).finally(() => {
        if (inFlight.get(key)?.owner === owner) inFlight.delete(key);
      });
      entry = { owner, readers: 0, result };
      inFlight.set(key, entry);
    }
    const shared = entry;
    shared.readers += 1;
    const release = () => {
      if (--shared.readers === 0 && inFlight.get(key) === shared) {
        inFlight.delete(key);
        shared.owner.abort();
      }
    };
    let cancel: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => { release(); reject(signal.reason); };
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      const resolved = await Promise.race([shared.result, cancelled]);
      signal.throwIfAborted();
      if (resolved.data instanceof ArrayBuffer) {
        return { ...resolved, data: resolved.data.slice(0) };
      }
      return resolved;
    } finally {
      signal.removeEventListener("abort", cancel!);
      if (!signal.aborted) release();
    }
  };

  registry.addProtocol(protocol, load);
  mapSignal.addEventListener("abort", () => registry.removeProtocol!(protocol), { once: true });

  return {
    transform(url: string, type?: string): RequestParameters | undefined {
      if (type === "Style") return undefined;
      const rule = matchClientMapRule(url);
      if (!rule || !rule.assetProtocolEligible) return undefined;
      return { url: prefix + url.slice("https://".length) };
    },
  };
}
