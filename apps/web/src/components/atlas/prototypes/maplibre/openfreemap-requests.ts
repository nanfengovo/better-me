import type { PreviewLease } from "./flight-return";
import type { createFlightSurface } from "./flight-surface";
import { registerFlightTiles } from "./flight-tiles";
import { createStreetTileWindow } from "../buildings3d/street-tiles";
import type { AddProtocolAction, RequestParameters } from "maplibre-gl";
import { ATLAS_BASEMAPS, type AtlasBasemapConfig } from "../basemaps";
import { getDefaultBrowserMapTileCache, type BrowserMapTileCache } from "./map-tile-cache";

const ORIGIN = "https://tiles.openfreemap.org";
const MANIFEST = ORIGIN + "/planet";
const TILE = /^https:\/\/tiles\.openfreemap\.org\/planet\/[\w.-]+\/\d+\/\d+\/\d+\.pbf(?:\?[^#]*)?$/;
const TRANSIENT = new Set([408, 500, 502, 503, 504]);
let instance = 0;

type ProtocolRegistry = {
  addProtocol?: (name: string, load: AddProtocolAction) => void;
  removeProtocol?: (name: string) => void;
};

function backoff(signal: AbortSignal, ms: number) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", cancel); resolve(); }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

// Memory-only scene data shares the provider's freshness limit, including
// when an overzoom or a reverse flight asks for the same bytes again.
function responseFreshness(headers: Headers) {
  const policy = headers.get("cache-control") ?? "";
  const maxAge = /(?:^|,)\s*max-age\s*=\s*(?:"(\d+)"|(\d+))\s*(?:,|$)/i.exec(policy);
  const now = Date.now();
  const date = Date.parse(headers.get("date") ?? "");
  const expires = Date.parse(headers.get("expires") ?? "");
  const age = Math.max(Number(headers.get("age") ?? 0) * 1000, Number.isFinite(date) ? now - date : 0, 0);
  const lifetime = maxAge ? Number(maxAge[1] ?? maxAge[2]) * 1000
    : Number.isFinite(expires) ? expires - (Number.isFinite(date) ? date : now) : undefined;
  const remaining = lifetime === undefined ? 90_000 : lifetime - age;
  const until = remaining > 0 && !/\bno-(?:store|cache)\b/i.test(policy)
    ? performance.now() + Math.min(90_000, remaining) : 0;
  // Scene previews also support a short heuristic lease. Replaying a network
  // response requires explicit freshness and no unhandled request variation.
  const varies = (headers.get("vary") ?? "").split(",").some(name => name.trim() && name.trim().toLowerCase() !== "accept-encoding");
  return { until, canReplay: until > 0 && lifetime !== undefined && !varies };
}

/** A request stays owned by MapLibre. A camera change, map disposal or deadline
 * cancels the body as well as its headers. Retries never replace the whole style. */
export function installOpenFreeMapRequests(
  provider: AtlasBasemapConfig | null, mapSignal: AbortSignal, registry: ProtocolRegistry,
  {
    fetcher = fetch,
    deadlineMs = 10_000,
    delayMs = 650,
    online = () => globalThis.navigator?.onLine !== false,
    persistentCache,
  }: {
    fetcher?: typeof fetch;
    deadlineMs?: number;
    delayMs?: number;
    online?: () => boolean;
    persistentCache?: BrowserMapTileCache | null;
  } = {},
) {
  if (!registry.addProtocol || !registry.removeProtocol || mapSignal.aborted || provider?.type !== "vector-style" ||
    !ATLAS_BASEMAPS.some(item => item.type === "vector-style" && item.id === provider.id && item.styleUrl === provider.styleUrl)) return;

  // Enable browser + local-proxy persistent cache only in real runtimes (default fetch) or when explicitly injected.
  const tileCache = persistentCache !== undefined
    ? (persistentCache ?? undefined)
    : (fetcher === fetch ? getDefaultBrowserMapTileCache() : undefined);

  const protocol = "atlas-streets-" + ++instance;
  const prefix = protocol + "://";
  const district = createStreetTileWindow(mapSignal);
  let tileBase = "", manifestRequest = 0;
  const leases = new WeakMap<ArrayBuffer, PreviewLease>();
  let finishCurrent: (() => void) | undefined;
  // Retain only reusable coarse levels for the return animation. No fetch
  // is made for the departure side, and the window is scoped to this map.
  const parents = new Map<string, { bytes: ArrayBuffer; lease: PreviewLease }>();
  mapSignal.addEventListener("abort", () => parents.clear(), { once: true });
  const pending = new Set<AbortController>();
  let retries = 0;
  let lastUserRetry = -Infinity;
  const fetchResource: AddProtocolAction = async (params, controller) => {
    const url = "https://" + params.url.slice(prefix.length);
    const manifest = url === MANIFEST;
    if (!params.url.startsWith(prefix) || (!manifest && !TILE.test(url))) throw new Error("Unknown basemap resource.");
    const owner = AbortSignal.any([mapSignal, controller.signal]);
    const sequence = manifest ? ++manifestRequest : 0;
    const bypassPersistent = params.cache === "reload" || params.cache === "no-store" || Boolean(params.headers);
    const finalizeResponse = async (
      response: Response,
      signal: AbortSignal,
      persistToCache: boolean,
    ) => {
      const freshness = responseFreshness(response.headers);
      const metadata = { cacheControl: response.headers.get("cache-control"), expires: response.headers.get("expires"),
        etag: response.headers.get("etag") ?? undefined };
      const clonedForCache = persistToCache && tileCache && !params.headers && response.status !== 206
        && !response.headers.has("content-range") && params.cache !== "no-store"
        ? response.clone()
        : undefined;
      const data = manifest ? await response.json() : await response.arrayBuffer();
      signal.throwIfAborted();
      // MapLibre takes a copy below before transferring the bytes to its worker.
      if (!manifest && !params.headers && response.status !== 206 && !response.headers.has("content-range") &&
        data instanceof ArrayBuffer && tileBase && url.startsWith(tileBase)) {
        const until = params.cache === "no-store" ? 0 : freshness.until;
        const lease = { until };
        leases.set(data, lease);
        const replay = freshness.canReplay && response.status === 200 ? metadata : undefined;
        district.remember(url, data, until, replay);
        if (/\/(5|7|10|12)\/\d+\/\d+\.pbf$/.test(url)) {
          parents.delete(url);
          // One large coastline tile can span a whole estuary.
          // Keep the combined allocation below the original memory cap.
          const maxKiB = /\/5\/\d+\/\d+\.pbf$/.test(url) ? 512 : 384;
          if (until > 0 && data.byteLength <= maxKiB * 1024) {
            parents.set(url, { bytes: data, lease });
            let bytes = 0;
            for (const item of parents.values()) bytes += item.bytes.byteLength;
            while (parents.size > 10 || bytes > 3840 * 1024) {
              const key = parents.keys().next().value!;
              bytes -= parents.get(key)!.bytes.byteLength;
              parents.delete(key);
            }
          }
        }
      }
      if (manifest && (!Array.isArray(data?.tiles) || !data.tiles.length ||
        data.tiles.some((entry: unknown) => typeof entry !== "string" || !entry.trim()))) {
        throw new Error("Basemap TileJSON has no tile templates.");
      }
      if (manifest && sequence === manifestRequest) {
        // Never construct requests for arbitrary origins, query strings or credentials.
        const template = data.tiles[0];
        const base: string = /^https:\/\/tiles\.openfreemap\.org\/planet\/[\w.-]+\/\{z\}\/\{x\}\/\{y\}\.pbf$/.test(template)
          ? template.slice(0, -"{z}/{x}/{y}.pbf".length) : "";
        if (base !== tileBase) {
          finishCurrent?.();
          parents.clear();
          district.clear();
          tileBase = base;
        }
      }
      if (clonedForCache && tileCache) {
        void tileCache.write(url, clonedForCache);
      }
      return { data, ...metadata };
    };
    let staleEntry: Awaited<ReturnType<BrowserMapTileCache["read"]>> | undefined;
    if (tileCache && !bypassPersistent) {
      const cached = await tileCache.read(url);
      owner.throwIfAborted();
      if (cached) {
        if (cached.fresh) {
          try {
            return await finalizeResponse(cached.response, owner, false);
          } catch (error) {
            if (owner.aborted) throw error;
          }
        } else {
          staleEntry = cached;
        }
      }
    }
    const request = async (early?: AbortController) => {
      owner.throwIfAborted();
      const deadline = AbortSignal.timeout(deadlineMs);
      const signal = AbortSignal.any(early ? [owner, deadline, early.signal] : [owner, deadline]);
      if (early) pending.add(early);
      try {
        const headers = new Headers(params.headers);
        if (manifest && !headers.has("Accept")) headers.set("Accept", "application/json");
        const response = tileCache && !params.headers
          ? await tileCache.fetchNetwork(url, {
              signal, headers, cache: params.cache, referrerPolicy: params.referrerPolicy,
              bypassProxyFresh: bypassPersistent,
            })
          : await fetcher(url, {
              signal, headers, credentials: "omit", cache: params.cache, referrerPolicy: params.referrerPolicy,
            });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw Object.assign(new Error("Basemap HTTP " + response.status), {
            // MapLibre otherwise converts a vector HTTP 404 into successful empty data.
            httpStatus: response.status,
            status: !manifest && response.status === 404 ? undefined : response.status,
            retryable: TRANSIENT.has(response.status) && !response.headers.has("Retry-After"),
          });
        }
        return await finalizeResponse(response, signal, true);
      } catch (error) {
        owner.throwIfAborted();
        // MapLibre treats AbortError as a camera cancellation and drops it.
        if (deadline.aborted || early?.signal.aborted) {
          throw Object.assign(new Error("Basemap request interrupted."), { retryable: true });
        }
        throw error;
      } finally { if (early) pending.delete(early); }
    };
    try {
      return await request(new AbortController());
    } catch (error) {
      owner.throwIfAborted();
      if (!online() || retries >= 4 || !(error instanceof TypeError || (error as { retryable?: boolean })?.retryable)) {
        if (staleEntry) {
          try { return await finalizeResponse(staleEntry.response.clone(), owner, false); } catch { /* surface original error */ }
        }
        throw error;
      }
      retries++;
      try {
        await backoff(owner, delayMs * (1 + (retries - 1) / 3));
        if (!online()) throw error;
        return await request();
      } catch (retryError) {
        owner.throwIfAborted();
        if (staleEntry) {
          try { return await finalizeResponse(staleEntry.response.clone(), owner, false); } catch { /* surface retry error */ }
        }
        throw retryError;
      } finally { retries--; }
    }
  };

  // Several overzoomed children can request one native PBF at once.
  // A worker transfers (detaches) its buffer, so each consumer needs a copy.
  type SharedTile = { owner: AbortController; readers: number; result: ReturnType<AddProtocolAction> };
  const inFlight = new Map<string, SharedTile>();
  const sharedLoad: AddProtocolAction = async (params, controller) => {
    const { url } = params;
    if (!url.includes(".pbf")) return fetchResource(params, controller);
    const signal = AbortSignal.any([controller.signal, mapSignal]);
    signal.throwIfAborted();
    let tile = inFlight.get(url);
    if (!tile) {
      const owner = new AbortController();
      const result = fetchResource(params, owner).finally(() => {
        if (inFlight.get(url)?.owner === owner) inFlight.delete(url);
      });
      tile = { owner, result, readers: 0 };
      inFlight.set(url, tile);
    }
    const shared = tile;
    shared.readers++;
    const release = () => {
      if (--shared.readers === 0 && inFlight.get(url) === shared) {
        inFlight.delete(url);
        shared.owner.abort();
      }
    };
    // Each reader owns its deadline. A cancelled child should not be held
    // open by a slow sibling, nor abort the sibling's network response.
    let cancel: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => { release(); reject(signal.reason); };
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      const response = await Promise.race([shared.result, cancelled]);
      signal.throwIfAborted();
      if (!(response.data instanceof ArrayBuffer)) throw new Error("Unexpected vector tile data.");
      const copy = response.data.slice(0);
      leases.set(copy, leases.get(response.data) ?? { until: 0 });
      return { ...response, data: copy };
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel!);
      if (!signal.aborted) release();
    }
  };
  // MapLibre may overzoom one file several times during arrival. Keep bounded
  // copies for this flight only. Every transfer uses a fresh buffer.
  const warm = new Map<string, Awaited<ReturnType<AddProtocolAction>> | undefined>();
  const load: AddProtocolAction = async (params, controller) => {
    mapSignal.throwIfAborted();
    controller.signal.throwIfAborted();
    const reusable = (!params.cache || params.cache === "default" || params.cache === "force-cache") && !params.headers;
    if (reusable) {
      const tile = warm.get(params.url);
      if (tile?.data instanceof ArrayBuffer && (leases.get(tile.data)?.until ?? 0) > performance.now()) {
        return { ...tile, data: tile.data.slice(0) };
      }
      if (!warm.has(params.url) && !inFlight.has(params.url) && tileBase && params.url.startsWith(prefix)) {
        const url = "https://" + params.url.slice(prefix.length);
        if (url.startsWith(tileBase + "14/")) {
          const completed = district.copyResponse(url);
          if (completed) {
            await Promise.resolve();
            mapSignal.throwIfAborted();
            controller.signal.throwIfAborted();
            return completed;
          }
        }
      }
    }
    return sharedLoad(params, controller);
  };
  let start: ReturnType<typeof createFlightSurface> | undefined;
  let threshold = 0;
  const prepare = (levels: readonly string[], end: number, center: [number, number], departure: readonly string[]) => {
    finishCurrent?.();
    if (!tileBase || mapSignal.aborted) return;
    // Returning to the globe can use still-fresh parents even after
    // connectivity drops. Only new landing requests require a network.
    if (!online()) levels = [];
    const nearby = departure.flatMap(path => {
      const cache = parents.get(tileBase + path + ".pbf");
      return cache && performance.now() < cache.lease.until ? [{ path, ...cache }] : [];
    });
    if (!levels.length && !nearby.length) return;
    const owner = new AbortController();
    const departing = !levels.length && end < 9 && nearby.length > 0;
    const preview = start?.(center, departing ? nearby.map(tile => tile.path) : levels, departing);
    for (const tile of nearby) preview?.draw(tile.path, tile.bytes, tile.lease);
    threshold = preview ? end - .56 : 0;
    let bytes = 0;
    for (const path of levels) {
      const url = prefix + tileBase.slice("https://".length) + path + ".pbf";
      warm.set(url, undefined);
      void sharedLoad({ url }, owner).then(response => {
        if (owner.signal.aborted || mapSignal.aborted || !(response.data instanceof ArrayBuffer)) return;
        bytes += response.data.byteLength;
        if (bytes > 5 * 1024 * 1024) return;
        const lease = leases.get(response.data);
        if (lease && lease.until > performance.now()) warm.set(url, response);
        const parent = parents.get(tileBase + path + ".pbf");
        preview?.draw(path, response.data, parent?.lease === lease ? lease : undefined);
      }).catch(() => { /* Only MapLibre reports failures of actually visible tiles. */ });
    }
    const finish = () => {
      if (finishCurrent !== finish) return;
      finishCurrent = undefined;
      owner.abort();
      warm.clear();
      preview?.finish();
      mapSignal.removeEventListener("abort", finish);
    };
    finishCurrent = finish;
    mapSignal.addEventListener("abort", finish, { once: true });
    return preview && (departing || end >= 9 && levels.length)
      ? Object.assign(finish, { pace: preview.pace }) : finish;
  };
  registry.addProtocol(protocol, load);
  mapSignal.addEventListener("abort", () => registry.removeProtocol!(protocol), { once: true });
  return {
    attach(map: object, surface?: typeof start) {
      start = surface;
      district.attach(map);
      registerFlightTiles(map, prepare, mapSignal);
    },
    approaching(url: string, zoom: number) {
      if (!warm.size || zoom < threshold) return false;
      if (warm.has(url)) return true;
      // MapLibre transforms overzoomed child URLs before resolving the native parent.
      const base = prefix + tileBase.slice("https://".length);
      if (!url.startsWith(base)) return false;
      const parts = /^(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(url.slice(base.length));
      if (!parts || +parts[1]! <= 14 || +parts[1]! > 24) return false;
      const scale = 2 ** (+parts[1]! - 14);
      return warm.has(base + "14/" + Math.floor(+parts[2]! / scale) + "/" + Math.floor(+parts[3]! / scale) + ".pbf");
    },
    transform(url: string, type?: string): RequestParameters | undefined {
      if ((type === "Source" && url === MANIFEST) || (type === "Tile" && TILE.test(url))) {
        return { url: prefix + url.slice("https://".length) };
      }
    },
    retryPending() {
      const oldest = pending.values().next().value;
      const now = performance.now();
      if (!oldest || retries >= 4 || !online() || now - lastUserRetry < 650) return;
      lastUserRetry = now;
      oldest.abort();
    },
  };
}
