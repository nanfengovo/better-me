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
  return {
    get active() { return missing.size > 0; },
    track(source: string, tile: unknown, failed: boolean) {
      const id = key((tile as { tileID?: TileId } | undefined)?.tileID);
      if (!id) return false;
      const ids = missing.get(source) ?? new Set<string>();
      if (failed) {
        ids.add(id);
        missing.set(source, ids);
      } else {
        ids.delete(id);
        if (!ids.size) missing.delete(source);
      }
      return true;
    },
    // Only compute a covering set after changes to a degraded view. A cached
    // area does not emit a new "sourcedata" event when a previous tile leaves.
    prune() {
      for (const [sourceId, ids] of missing) {
        const source = map.getSource(sourceId);
        if (!source) { missing.delete(sourceId); continue; }
        const { tileSize, minzoom, roundZoom } = source;
        const maxzoom = source.type === "vector"
          ? Math.max(source.maxzoom, map.getMaxZoom() - VECTOR_OVERSCALE_LEVELS)
          : source.maxzoom;
        const visible = new Set(map.coveringTiles({ tileSize, minzoom, maxzoom, roundZoom }).map(key));
        for (const id of ids) if (!visible.has(id)) ids.delete(id);
        if (!ids.size) missing.delete(sourceId);
      }
    },
  };
}
