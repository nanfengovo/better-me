import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

type Input = { cell: string; dark: boolean; bytes: ArrayBuffer };
const roadWidths: Record<string, number> = {
  motorway: 22, trunk: 19, primary: 17, secondary: 13, tertiary: 10, minor: 7, residential: 6, service: 4,
};

/** An unlabelled, georeferenced underlay, drawn once while the native renderer
 * builds its vector buckets. Decode only the visible features from this PBF.
 * Geometry stays in tile coordinates, including polygon holes and tile buffers. */
function rasterize({ cell, bytes, dark }: Input) {
  const layers = new VectorTile(new PbfReader(new Uint8Array(bytes))).layers;
  const z = Number(cell.split("/")[0]);
  const side = z >= 14 ? 1024 : 768;
  const canvas = new OffscreenCanvas(side, side);
  const pen = canvas.getContext("2d", { alpha: false });
  if (!pen) return;
  let remaining = 40_000;
  const street = z >= 14, region = z <= 5;
  const paint = (day: string, night: string) => dark ? night : day;
  pen.fillStyle = paint(region ? "#d4d6c4" : street ? "#c9c4b9" : z >= 12 ? "#dfdbd1" : "#f1efe9", "#192e43");
  pen.fillRect(0, 0, side, side);
  pen.lineJoin = "round";
  pen.lineCap = "round";
  const water = paint(region ? "#7babc3" : street ? "#4b8588" : z >= 12 ? "#6fa2b0" : "#8abcdb", "#0a2138");
  for (const id of ["landcover", "landuse", "park", "water", "waterway", "transportation", "building"]) {
    const layer = layers[id];
    if (!layer || (id === "building" && !street)) continue;
    if ((remaining -= layer.length) < 0 || layer.extent <= 0) break;
    const factor = side / layer.extent;
    pen.setTransform(factor, 0, 0, factor, 0, 0);
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      if (feature.type !== 2 && feature.type !== 3) continue;
      const kind = String(feature.properties.class);
      let color: string, width = 1;
      if (region && id === "transportation" && feature.type === 2 && kind !== "motorway" && kind !== "trunk") continue;
      if (id === "water" || id === "waterway") {
        color = water;
        width = kind === "river" ? 3.2 : 1.25;
      } else if (id === "building") {
        if (feature.properties.hide_3d) continue;
        color = paint("#a6a091", "#3b5265");
      } else if (id === "transportation") {
        const metres = roadWidths[kind];
        if (typeof metres !== "number" || feature.properties.brunnel === "tunnel") continue;
        width = street ? Math.max(1, metres * .45) : z < 10 ? Math.max(.55, metres * .044) : Math.max(.8, metres * .081);
        color = paint(street ? "#7a7e7b" : (metres >= 13 ? "#c7bdaa" : "#d1cdbe"), "#577286");
      } else if (id === "park" || /^(wood|forest|grass|meadow|village_green|garden|recreation_ground)$/.test(kind)) {
        color = paint(region ? "#91b595" : street ? "#739566" : "#bed6b5", "#234b44");
      } else if (/^(industrial|residential|commercial|retail)$/.test(kind)) {
        color = paint(street ? "#b8b4ab" : z >= 12 ? "#d5d0c5" : "#e5e0d9", "#20384c");
      } else continue;
      pen.beginPath();
      for (const line of feature.loadGeometry()) {
        for (let k = 0; k < line.length; k++) {
          const p = line[k]!;
          if (k === 0) pen.moveTo(p.x, p.y);
          else pen.lineTo(p.x, p.y);
        }
      }
      if (feature.type === 3) {
        pen.fillStyle = color;
        pen.fill("evenodd");
      } else {
        pen.strokeStyle = color;
        pen.lineWidth = width / factor;
        pen.stroke();
      }
    }
  }
  return canvas.transferToImageBitmap();
}

self.onmessage = ({ data }: MessageEvent<Input>) => {
  try {
    const image = rasterize(data);
    if (image) self.postMessage({ cell: data.cell, image }, { transfer: [image] });
  } catch { /* The native source owns the error UI and normal retry policy. */ }
};
