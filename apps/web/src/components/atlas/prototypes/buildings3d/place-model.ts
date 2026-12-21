import { lngLatToMercatorXY, mercatorUnitsPerMeterAtLat } from "./mercator-camera-math";
import type { StaticPart } from "./landmark-mesh";
import type { Float32Builder } from "./polygon-triangulator";

export type CanopyPlacement = { longitude: number; latitude: number; angle: number; scale: number };

/** Merge indexed Blender primitives into the existing solid and backup shadow passes.
 * glTF +Y is up and +Z south. Do the anchor subtraction in double precision, before
 * appending attributes to the GPU buffer. Never round a world-scale position to f32.
 */
export function appendModel(solid: Float32Builder, shadow: Float32Builder | null, parts: StaticPart[],
  originX: number, originY: number, longitude: number, latitude: number,
  seed: number, height: number, angle = 0, scale = 1) {
  const [x, y] = lngLatToMercatorXY(longitude, latitude);
  const dx = x - originX, dy = y - originY;
  const units = mercatorUnitsPerMeterAtLat(latitude) * scale;
  const c = Math.cos(angle), s = Math.sin(angle);
  const tri = new Float64Array(9);
  for (const { indices, positions, normals, meters, color, role } of parts) {
    const [red, green, blue] = color;
    let offset = 0;
    for (const index of indices) {
      const i = index * 3;
      const east = positions[i]! * c + positions[i + 2]! * s;
      const south = positions[i + 2]! * c - positions[i]! * s;
      const a = dx + east * units, b = dy + south * units, h = Math.max(0, positions[i + 1]! * scale);
      solid.push14(a, b, h, normals[i]! * c + normals[i + 2]! * s,
        normals[i]! * s - normals[i + 2]! * c, normals[i + 1]!,
        meters[index * 2]!, role, 0, height, seed, red, green, role === 9 ? meters[index * 2 + 1]! : blue);
      if (!shadow) continue;
      tri[offset++] = a;
      tri[offset++] = b;
      tri[offset++] = h;
      if (offset === 9) {
        shadow.push12(tri[0]!, tri[1]!, tri[2]!, 1, tri[3]!, tri[4]!, tri[5]!, 1, tri[6]!, tri[7]!, tri[8]!, 1);
        offset = 0;
      }
    }
  }
}
