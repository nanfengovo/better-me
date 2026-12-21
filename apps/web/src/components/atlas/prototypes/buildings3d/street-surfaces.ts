/** Common OMT interpretation for visible pavement and foliage exclusions. */
export const ROAD_HALF_WIDTHS = new Map(Object.entries({
  motorway: 10, trunk: 8.6, primary: 6.8, secondary: 5.7,
  tertiary: 4.6, minor: 3.3, residential: 3.2, unclassified: 3.2, living_street: 3, service: 2.5, track: 1.8,
  path: 1.25, footway: 1.2, sidewalk: 1.2, pedestrian: 2.4, cycleway: 1.45, steps: 1.15
}));

export const PAVED_PLAZAS = ["pedestrian", "square", "plaza"];
export const GREEN_DENSITY = new Map(Object.entries({
  wood: .76, forest: .76, park: .39, garden: .42, grass: .23, meadow: .12, village_green: .26, recreation_ground: .20,
}));

export function sourceHalfWidth(value: unknown) {
  const full = typeof value === "number" ? value : typeof value === "string" && /^\d+(?:\.\d+)?(?:\s*m)?$/.test(value.trim()) ? parseFloat(value) : 0;
  return Number.isFinite(full) && full > 0 ? full / 2 : 0;
}
