import type { MapBucket } from "@better-me/opportunities";
import { isValidLngLat } from "./prototypes/user-location";

export function mappableCities(cities: readonly MapBucket[] = []) {
  return cities.filter(city => city.jobCount > 0 && isValidLngLat(city.longitude, city.latitude))
    .sort((a, b) => b.jobCount - a.jobCount || a.id.localeCompare(b.id));
}

export type CityGroup = { x: number; y: number; cities: MapBucket[] };
export const CITY_DETAIL_ZOOM = 12;

/** Both projections use CSS pixels. Anchors are real member cities in descending job-count order. */
export function groupCities(cities: readonly MapBucket[], project: (city: MapBucket) => { x: number; y: number } | undefined) {
  const spacing = 76;
  const cells = new Map<string, CityGroup[]>();
  const groups: CityGroup[] = [];
  for (const city of cities) {
    const point = project(city);
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const { x, y } = point;
    const col = Math.floor(x / spacing);
    const row = Math.floor(y / spacing);
    let nearest: CityGroup | undefined;
    let distance = spacing;
    for (let i = col - 1; i <= col + 1; i++) {
      for (let j = row - 1; j <= row + 1; j++) {
        for (const group of cells.get(`${i},${j}`) ?? []) {
          const gap = Math.hypot(group.x - x, group.y - y);
          if (gap < distance) { nearest = group; distance = gap; }
        }
      }
    }
    if (nearest) {
      nearest.cities.push(city);
    } else {
      const group = { x, y, cities: [city] };
      const cell = `${col},${row}`;
      cells.set(cell, [...(cells.get(cell) ?? []), group]);
      groups.push(group);
    }
  }
  return groups;
}

export function citySummary(cities: readonly MapBucket[]) {
  const jobs = new Set<string>();
  for (const city of cities) for (const id of city.jobIds) jobs.add(id);
  const count = jobs.size;
  const label = cities.length > 1 ? cities.length + " 个城市" : cities[0]?.label ?? "";
  const radius = Math.max(String(count).length * 4 + 6, Math.min(27, 12 + Math.sqrt(count) * .56));
  return { count, label, radius };
}

export function matchesCity(city: MapBucket, cityId?: string, job?: string) {
  return city.id === cityId || Boolean(job && city.jobIds.includes(job));
}
