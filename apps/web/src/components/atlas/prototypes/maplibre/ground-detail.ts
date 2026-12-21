import type { LayerSpecification, Map as MapLibreMap } from "maplibre-gl";

const SIZE = 128;
const group = "atlas:ground:";
const lawn = group + "grass", stone = group + "pavement";
export const isGroundDetail = (id: string) => id.startsWith(group);

// Periodic interpolated noise. Sampling from geographical paint layers
// makes the grain follow the blocks when the camera orbits or pitches.
function octave(period: number, salt: number) {
  let n = salt;
  const knots = Float32Array.from({ length: period * period }, () => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    return n / 2147483648 - 1;
  });
  const fade = (t: number) => t * t * (3 - 2 * t);
  return (i: number, j: number) => {
    const u = i * period / SIZE, v = j * period / SIZE;
    const x = Math.floor(u), y = Math.floor(v);
    const fx = fade(u - x), fy = fade(v - y);
    const row = (a: number) => knots[a * period + x]! * (1 - fx) + knots[a * period + (x + 1) % period]! * fx;
    return row(y) * (1 - fy) + row((y + 1) % period) * fy;
  };
}

/** Translucent detail only. Neither texture encodes roads, parks or buildings. */
export function groundPatina(grass: boolean) {
  const data = new Uint8Array(SIZE * SIZE * 4);
  const wide = octave(5, 5033), mid = octave(13, 11213), fine = octave(43, 9719), grain = octave(SIZE, 4363);
  for (let y = 0, i = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++, i += 4) {
      const value = grass
        ? 48 * wide(x, y) + 30 * mid(x, y) + 12 * fine(x, y) + 3 * grain(x, y)
        : 30 * wide(x, y) + 18 * mid(x, y) + 6 * fine(x, y) + 2 * grain(x, y);
      const bright = value > 0;
      data[i] = bright ? (grass ? 195 : 251) : (grass ? 8 : 34);
      data[i + 1] = bright ? (grass ? 209 : 243) : (grass ? 48 : 59);
      data[i + 2] = bright ? (grass ? 113 : 221) : (grass ? 39 : 65);
      data[i + 3] = Math.min(185, Math.round(Math.abs(value)));
    }
  }
  return { data, width: SIZE, height: SIZE };
}

export function installGroundDetail(map: MapLibreMap, layers: readonly LayerSpecification[], enabled: boolean) {
  if (!map.addImage || !map.hasImage || !map.addLayer || map.getLayer?.(stone)) return;
  const fills = layers.filter(layer => layer.type === "fill" && layer.source === "basemap:openmaptiles");
  const first = fills[0];
  if (!first || !map.getLayer?.(first.id)) return;
  const visibility = enabled ? "visible" : "none";
  try {
    if (!map.hasImage(stone)) map.addImage(stone, groundPatina(false));
    if (!map.hasImage(lawn)) map.addImage(lawn, groundPatina(true));
    map.addLayer({
      id: stone, type: "background", minzoom: 12.8, layout: { visibility },
      paint: { "background-pattern": stone,
        "background-opacity": ["interpolate", ["linear"], ["zoom"], 12.8, 0, 15, .92] },
    }, first.id);
    // Follow the provider's filters and ordering. In particular, lakes, paths,
    // sports courts and buildings must not receive a blanket grass texture.
    for (const [index, layer] of layers.entries()) {
      if (layer.type !== "fill" || layer.source !== "basemap:openmaptiles") continue;
      const green = /^basemap:(?:park|landuse_park|landcover_(?:wood|grass)|inject:park|inject:landcover-grass)$/.test(layer.id);
      const mineral = /^basemap:(?:landuse_residential|inject:landuse-residential|inject:pedestrian-plaza)$/.test(layer.id);
      if (!green && !mineral) continue;
      const before = layers[index + 1]?.id;
      if (!before || !map.getLayer?.(before)) continue;
      map.addLayer({
        ...layer, id: group + layer.id, minzoom: Math.max(layer.minzoom ?? 0, 13.5), layout: { visibility },
        paint: { "fill-pattern": green ? lawn : stone, "fill-antialias": false,
          "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13.5, 0, 15.5, .42, 17.5, green ? .72 : .78] },
      }, before);
    }
  } catch {
    // Optional styling. A full sprite atlas cannot disable the street map.
  }
}
