import { DEG_TO_RAD, EARTH_CIRCUMFERENCE_M } from "./mercator-camera-math";
import type { CanopyPlacement } from "./place-model";
import type { StreetProp } from "./street-planting";
import type { StreetStand } from "./street-view-plan";

export type StreetEye = Pick<StreetStand, "longitude" | "latitude" | "track">;
type Point = [number, number];
const METRES = EARTH_CIRCUMFERENCE_M / 360;
const wrap = (degrees: number) => degrees - 360 * Math.floor((degrees + 180) / 360);

/** Resolve the independently sampled park and sidewalk layers once, in the
 * street worker. Anchor at the actual eye, not the rounded 96 m park cell.
 * Keep the same mesh for the whole walk so no crown switches in view. */
export function streetGrove(eye: StreetEye, trees: readonly CanopyPlacement[], props: readonly StreetProp[],
  models: { has(name: string): boolean }) {
  const east = METRES * Math.cos(eye.latitude * DEG_TO_RAD);
  const point = (p: CanopyPlacement): Point => [wrap(p.longitude - eye.longitude) * east, (p.latitude - eye.latitude) * METRES];
  const sites = props.map(p => ({ xy: point(p), clearance: p.model === "PlaneTree" ? 5.8 : 3.1 }));
  const nearby: { tree: CanopyPlacement; distance: number }[] = [];
  const low = models.has("Canopy"), high = models.has("PlaneTree");
  const skip = new Set<CanopyPlacement>();
  for (const tree of trees) {
    const [x, y] = point(tree);
    let distance = Math.hypot(x, y);
    if (distance > 174) continue;
    // Track samples are spaced every 0.5 m. Keep the corridor clear even
    // where separately mapped park polygons cover the footway.
    if (distance <= 125 && eye.track) {
      for (const [a,b] of eye.track.points) distance = Math.min(distance, Math.hypot(x-a, y-b));
    }
    if (distance < 2.5 || sites.some(({xy,clearance}) => Math.hypot(x-xy[0],y-xy[1]) < clearance)) {
      skip.add(tree);
      continue;
    }
    if (distance <= 94) nearby.push({tree, distance});
  }
  nearby.sort((a,b) => a.distance - b.distance || a.tree.longitude - b.tree.longitude || a.tree.latitude - b.tree.latitude);
  const detail: StreetProp[] = [], contacts: CanopyPlacement[] = [];
  for (const {tree, distance} of nearby) {
    if (high && distance <= 55 && detail.length < 16) {
      // An 80% PlaneTree has a 3.1 m radius, safely inside the park
      // clearance, with a 2.7% height difference from Canopy.glb.
      detail.push({...tree, model: "PlaneTree", scale: tree.scale * .8});
      skip.add(tree);
    } else if (!low) continue;
    if (contacts.length < 64) contacts.push(tree);
  }
  return { distant: low ? trees.filter(t => !skip.has(t)) : [], detail, contacts };
}
