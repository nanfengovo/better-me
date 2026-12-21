import { LANDMARKS, landmarkMaterialSeed } from "../buildings3d/city-landmarks";

export type OfficePoint = { longitude: number; latitude: number };
export type OfficeVolume = OfficePoint & {
  height: number;
  diameter: number;
  landmarkSeed?: number;
  /** Only the coordinates that actually hit the roof. Never transfer job data to the worker. */
  officePin?: OfficePoint;
  /** Aim towards an occupied wing when the frame centre falls in a void. */
  streetAnchor?: OfficePoint;
};

export function officeHitPoint(target: OfficeVolume) {
  return target.officePin ?? target.streetAnchor ?? target;
}

// Below z13 the city renderer collapses all extrusions to the ground.
export const MIN_OFFICE_FRAME_ZOOM = 13.6;

/** A landmark replaces the vector parts at its own axis and size. Keep the
 * original volume for the address, the highlight and the map's height label. */
export function officeFrame(volume: OfficeVolume): OfficeVolume {
  if (volume.landmarkSeed === undefined) return volume;
  const site = LANDMARKS.find(item => landmarkMaterialSeed(item) === volume.landmarkSeed);
  if (!site) return volume;
  return { longitude: site.longitude, latitude: site.latitude, height: site.height,
    diameter: Math.hypot(...site.size), landmarkSeed: volume.landmarkSeed };
}
