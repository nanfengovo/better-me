import type { Map as MapLibreMap } from "maplibre-gl";

// Share the camera option with MapLibre: vector tiles beneath this band
// are split into new canonical coordinates beyond the provider's native zoom.
export const VECTOR_OVERSCALE_LEVELS = 4;

type TileId = { canonical?: { x: number; y: number; z: number } };

function key(id?: TileId) {
  const tile = id?.canonical;
  return tile && [tile.z, tile.x, tile.y].every(Number.isInteger) ? [tile.z, tile.x, tile.y].join("/") : undefined;
}

/** An errored tile counts as loaded in MapLibre. Track failed coordinates, not
 * the much larger tile objects. World copies share one canonical coordinate. */
export function createStreetTileFailures(map: MapLibreMap) {
  const missing = new Map<string, Set<string>>();
  const refreshing = new Map<string, Set<string>>();
  const received = new Map<string, Set<string>>();
  const coverage = (sourceId: string) => {
    const source = map.getSource(sourceId);
    if (!source) return [];
    const { tileSize, minzoom, roundZoom } = source;
    const maxzoom = source.type === "vector"
      ? Math.max(source.maxzoom, map.getMaxZoom() - VECTOR_OVERSCALE_LEVELS)
      : source.maxzoom;
    return map.coveringTiles({ tileSize, minzoom, maxzoom, roundZoom });
  };
  const prune = () => {
    for (const [sourceId, ids] of missing) {
      const visible = new Set(coverage(sourceId).map(key));
      for (const id of ids) if (!visible.has(id)) {
        ids.delete(id);
        refreshing.get(sourceId)?.delete(id);
      }
      if (!ids.size) missing.delete(sourceId);
    }
  };
  return {
    get active() { return missing.size > 0; },
    hasVisibleContent() {
      for (const [source, ids] of received) {
        if (coverage(source).some(tile => ids.has(key(tile)!))) return true;
      }
      return false;
    },
    track(source: string, tile: unknown, failed: boolean) {
      const id = key((tile as { tileID?: TileId } | undefined)?.tileID);
      if (!id) return false;
      refreshing.get(source)?.delete(id);
      const ids = missing.get(source) ?? new Set<string>();
      if (failed) {
        ids.add(id);
        missing.set(source, ids);
        received.get(source)?.delete(id);
      } else {
        ids.delete(id);
        if (!ids.size) missing.delete(source);
        const loaded = received.get(source) ?? new Set<string>();
        loaded.delete(id);
        loaded.add(id);
        if (loaded.size > 128) loaded.delete(loaded.values().next().value!);
        received.set(source, loaded);
      }
      return true;
    },
    forgetLoading(source: string, tile: unknown) {
      const id = key((tile as { tileID?: TileId } | undefined)?.tileID);
      if (id) received.get(source)?.delete(id);
    },
    prune,
    retryVisible() {
      prune();
      for (const [source, ids] of missing) {
        const pending = refreshing.get(source) ?? new Set<string>();
        refreshing.set(source, pending);
        const retry = [];
        for (const id of ids) {
          if (pending.has(id)) continue;
          pending.add(id);
          const [z, x, y] = id.split("/").map(Number);
          retry.push({ z: z!, x: x!, y: y! });
        }
        if (retry.length) map.refreshTiles(source, retry);
      }
    },
  };
}
