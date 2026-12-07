import { z } from "zod";
import { haversineKm, Wgs84CoordinateSchema, type Wgs84Coordinate } from "./geo.js";
import {
  DEG_TO_RAD,
  EARTH_RADIUS_METERS,
  RAD_TO_DEG,
  type CommuteMode,
  type DepartureSlot,
} from "./commute-coords.js";
import {
  DOMESTIC_METRO_STATIONS,
  buildMetroAdjacency,
  findNearbyMetroStations,
  type MetroStationNode,
} from "./commute-l1-metro.js";
import { estimateCoordinateCommuteL1 } from "./commute-evaluator.js";

export type IsochroneBandFeature = {
  type: "Feature";
  properties: {
    minutes: number;
    mode: CommuteMode;
    label: string;
    fillColor: string;
    strokeColor: string;
    fillOpacity: number;
  };
  geometry: {
    type: "Polygon";
    coordinates: [number, number][][];
  };
};

export type IsochroneFeatureCollection = {
  type: "FeatureCollection";
  features: IsochroneBandFeature[];
};

const ISOCHRONE_PALETTE: Readonly<Record<number, { fill: string; stroke: string; opacity: number }>> = {
  15: { fill: "#10B981", stroke: "#059669", opacity: 0.20 },
  30: { fill: "#0EA5E9", stroke: "#0284C7", opacity: 0.15 },
  45: { fill: "#F59E0B", stroke: "#D97706", opacity: 0.11 },
  60: { fill: "#F43F5E", stroke: "#E11D48", opacity: 0.08 },
};

/**
 * Generates smooth nested isochrone contours around an anchor.
 * In transit mode, reachable metro corridors organically stretch the radial envelope along rail lines.
 */
export function buildCommuteIsochroneGeoJson(
  origin: Wgs84Coordinate,
  mode: CommuteMode,
  minuteBands: readonly number[] = [15, 30, 45, 60],
  departureSlot: DepartureSlot = "morning-peak",
  steps = 72,
): IsochroneFeatureCollection {
  if (!Wgs84CoordinateSchema.safeParse(origin).success) {
    return { type: "FeatureCollection", features: [] };
  }
  const sortedDesc = [...new Set(minuteBands.filter((m) => Number.isFinite(m) && m >= 5 && m <= 120))].sort(
    (a, b) => b - a,
  );
  const safeSteps = Math.max(36, Math.min(120, Math.floor(steps)));
  const latRad = origin.latitude * DEG_TO_RAD;
  const cosLat = Math.max(0.08, Math.cos(latRad));

  const metroReach = new Map<number, { station: MetroStationNode; minCost: number }>();
  if (mode === "transit") {
    const startStations = findNearbyMetroStations(origin, 2.5);
    if (startStations.length > 0) {
      const city = startStations[0]!.station.city;
      const adjacency = buildMetroAdjacency();
      const waitPenalty = departureSlot === "daytime" ? 5.0 : 3.5;
      const transferPenalty = departureSlot === "morning-peak" ? 5.5 : 4.5;
      const dist = new Map<string, number>();
      const queue: Array<{ key: string; nodeIdx: number; line: string; cost: number }> = [];
      for (const s of startStations) {
        if (s.station.city !== city) continue;
        for (const line of s.station.lines) {
          const key = `${s.index}::${line}`;
          const cost = s.walkMinutes + waitPenalty;
          dist.set(key, cost);
          queue.push({ key, nodeIdx: s.index, line, cost });
        }
      }
      while (queue.length > 0) {
        queue.sort((a, b) => a.cost - b.cost);
        const cur = queue.shift()!;
        if (cur.cost > (dist.get(cur.key) ?? Infinity) + 1e-6) continue;
        const existing = metroReach.get(cur.nodeIdx);
        if (!existing || cur.cost < existing.minCost) {
          metroReach.set(cur.nodeIdx, { station: DOMESTIC_METRO_STATIONS[cur.nodeIdx]!, minCost: cur.cost });
        }
        for (const edge of adjacency[cur.nodeIdx]!) {
          const nextCost = cur.cost + edge.minutes + (edge.line !== cur.line ? transferPenalty : 0);
          if (nextCost > 90) continue;
          const nextKey = `${edge.toIndex}::${edge.line}`;
          if (nextCost < (dist.get(nextKey) ?? Infinity)) {
            dist.set(nextKey, nextCost);
            queue.push({ key: nextKey, nodeIdx: edge.toIndex, line: edge.line, cost: nextCost });
          }
        }
      }
    }
  }

  const baseRadiusMetersForMinutes = (minutes: number): number => {
    if (mode === "walking") return Math.max(250, ((minutes * 4.7) / 60 / 1.24) * 1000);
    if (mode === "cycling") return Math.max(400, ((Math.max(1, minutes - 1.5) * 16.5) / 60 / 1.27) * 1000);
    if (mode === "driving") {
      const speed = departureSlot === "daytime" ? 34 : 25;
      return Math.max(600, ((Math.max(2, minutes - 4) * speed) / 60 / 1.34) * 1000);
    }
    if (minutes <= 15) return Math.max(500, ((minutes * 4.7) / 60 / 1.24) * 1000);
    return Math.max(900, (((minutes - 9) * 21) / 60 / 1.38) * 1000);
  };

  const features: IsochroneBandFeature[] = [];
  for (const minutes of sortedDesc) {
    const baseR = baseRadiusMetersForMinutes(minutes);
    const radii = new Float64Array(safeSteps).fill(baseR);

    if (mode === "transit" && metroReach.size > 0) {
      for (const { station, minCost } of metroReach.values()) {
        const remainingWalkMin = minutes - minCost;
        if (remainingWalkMin <= 1) continue;
        const walkRadiusM = Math.min(2800, (remainingWalkMin * 78) / 1.26);
        const dxM = (station.longitude - origin.longitude) * DEG_TO_RAD * EARTH_RADIUS_METERS * cosLat;
        const dyM = (station.latitude - origin.latitude) * DEG_TO_RAD * EARTH_RADIUS_METERS;
        const distM = Math.hypot(dxM, dyM);
        if (distM < 200) {
          for (let i = 0; i < safeSteps; i++) radii[i] = Math.max(radii[i]!, walkRadiusM);
          continue;
        }
        const stationAngle = Math.atan2(dyM, dxM);
        const angularSpread = Math.min(Math.PI / 2.2, Math.max(0.24, Math.atan2(walkRadiusM * 1.35, distM)));
        for (let i = 0; i < safeSteps; i++) {
          const theta = (i / safeSteps) * Math.PI * 2 - Math.PI;
          let diff = Math.abs(theta - stationAngle);
          if (diff > Math.PI) diff = Math.PI * 2 - diff;
          if (diff <= angularSpread) {
            const weight = Math.cos((diff / angularSpread) * (Math.PI / 2));
            const reachAlongRay = baseR + (distM + walkRadiusM - baseR) * weight;
            if (reachAlongRay > radii[i]!) radii[i] = reachAlongRay;
          }
        }
      }
      const smoothed = new Float64Array(safeSteps);
      for (let i = 0; i < safeSteps; i++) {
        const prevR = radii[(i - 1 + safeSteps) % safeSteps]!;
        const nextR = radii[(i + 1) % safeSteps]!;
        smoothed[i] = prevR * 0.22 + radii[i]! * 0.56 + nextR * 0.22;
      }
      radii.set(smoothed);
    }

    const ring: [number, number][] = [];
    for (let i = 0; i <= safeSteps; i++) {
      const idx = i % safeSteps;
      const theta = (idx / safeSteps) * Math.PI * 2 - Math.PI;
      const rMeters = radii[idx]!;
      const dLon = ((rMeters * Math.cos(theta)) / (EARTH_RADIUS_METERS * cosLat)) * RAD_TO_DEG;
      const dLat = ((rMeters * Math.sin(theta)) / EARTH_RADIUS_METERS) * RAD_TO_DEG;
      const lon = Math.max(-180, Math.min(180, origin.longitude + dLon));
      const lat = Math.max(-85, Math.min(85, origin.latitude + dLat));
      ring.push([Number(lon.toFixed(6)), Number(lat.toFixed(6))]);
    }

    const palette = ISOCHRONE_PALETTE[minutes] ?? { fill: "#38BDF8", stroke: "#0284C7", opacity: 0.10 };
    features.push({
      type: "Feature",
      properties: {
        minutes,
        mode,
        label: `${minutes} 分钟可达圈`,
        fillColor: palette.fill,
        strokeColor: palette.stroke,
        fillOpacity: palette.opacity,
      },
      geometry: {
        type: "Polygon",
        coordinates: [ring],
      },
    });
  }

  return { type: "FeatureCollection", features };
}

export const SweetSpotTargetSchema = z.object({
  id: z.string().trim().min(1).max(240),
  label: z.string().trim().min(1).max(160),
  companyName: z.string().trim().max(160).optional(),
  coordinates: Wgs84CoordinateSchema,
  weight: z.number().finite().min(0.1).max(10).default(1),
  weeklyOnsiteDays: z.number().int().min(1).max(7).default(5),
}).strict();
export type SweetSpotTarget = z.infer<typeof SweetSpotTargetSchema>;

export type ExternalRentalLink = {
  platform: "beike" | "lianjia" | "ziroom";
  label: string;
  url: string;
};

const CITY_PORTAL_PREFIX: Readonly<Record<string, string>> = {
  上海: "sh",
  shanghai: "sh",
  北京: "bj",
  beijing: "bj",
  深圳: "sz",
  shenzhen: "sz",
  广州: "gz",
  guangzhou: "gz",
  杭州: "hz",
  hangzhou: "hz",
  成都: "cd",
  chengdu: "cd",
  苏州: "su",
  suzhou: "su",
  南京: "nj",
  nanjing: "nj",
  武汉: "wh",
  wuhan: "wh",
};

/**
 * Generates external rental portal deep links ONLY for supported domestic cities.
 * Never silently falls back overseas or unknown cities to Shanghai (`sh.zu.ke.com`).
 */
export function buildExternalRentalSearchLinks(city: string | undefined, keyword: string): ExternalRentalLink[] {
  const cleanCity = (city ?? "").replace(/市$/, "").trim().toLowerCase();
  const prefix = cleanCity ? CITY_PORTAL_PREFIX[cleanCity] : undefined;
  if (!prefix) return [];
  const q = encodeURIComponent(keyword.trim());
  const ziroomPrefix = prefix === "bj" ? "www" : prefix;
  return [
    {
      platform: "beike",
      label: "贝壳租房",
      url: `https://${prefix}.zu.ke.com/zufang/rs${q}/`,
    },
    {
      platform: "lianjia",
      label: "链家租房",
      url: `https://${prefix}.lianjia.com/zufang/rs${q}/`,
    },
    {
      platform: "ziroom",
      label: "自如找房",
      url: `https://${ziroomPrefix}.ziroom.com/z/?qwd=${q}`,
    },
  ];
}

export type SweetSpotZone = {
  id: string;
  rank: number;
  name: string;
  city?: string;
  district?: string;
  lines: string[];
  kind: "metro-hub" | "corridor-grid";
  coordinates: Wgs84Coordinate;
  radiusMeters: number;
  maxCommuteMinutes: number;
  avgCommuteMinutes: number;
  withinTargetLimit: boolean;
  perTarget: Array<{
    targetId: string;
    label: string;
    durationMinutes: number;
    distanceMeters: number;
    transfersCount?: number;
  }>;
  externalSearchLinks: ExternalRentalLink[];
};

/**
 * Solves multi-job (and optional partner workplace) optimal residential zones using minimax + weighted-mean commute cost.
 */
export function computeHousingSweetSpots(
  targetsInput: readonly SweetSpotTarget[],
  options: {
    mode?: CommuteMode;
    departureSlot?: DepartureSlot;
    maxMinutesLimit?: number;
    topK?: number;
  } = {},
): SweetSpotZone[] {
  const targets = targetsInput
    .map((item) => SweetSpotTargetSchema.safeParse(item))
    .filter((res): res is { success: true; data: SweetSpotTarget } => res.success)
    .map((res) => res.data);
  if (targets.length === 0) return [];

  const mode = options.mode ?? "transit";
  const departureSlot = options.departureSlot ?? "morning-peak";
  const maxMinutesLimit = options.maxMinutesLimit ?? 45;
  const topK = Math.max(1, Math.min(10, options.topK ?? 5));

  const totalWeight = targets.reduce((sum, t) => sum + t.weight * (t.weeklyOnsiteDays / 5), 0) || 1;
  const centroidLat = targets.reduce((sum, t) => sum + t.coordinates.latitude * (t.weight * (t.weeklyOnsiteDays / 5)), 0) / totalWeight;
  const centroidLon = targets.reduce((sum, t) => sum + t.coordinates.longitude * (t.weight * (t.weeklyOnsiteDays / 5)), 0) / totalWeight;

  type CandidateSeed = {
    id: string;
    name: string;
    city?: string;
    district?: string;
    lines: string[];
    kind: "metro-hub" | "corridor-grid";
    coordinates: Wgs84Coordinate;
  };

  const candidates: CandidateSeed[] = [];

  for (const st of DOMESTIC_METRO_STATIONS) {
    const kmToCentroid = haversineKm(
      { latitude: centroidLat, longitude: centroidLon, coordinateSystem: "WGS84" },
      { latitude: st.latitude, longitude: st.longitude, coordinateSystem: "WGS84" },
    );
    if (kmToCentroid !== undefined && kmToCentroid <= 35) {
      candidates.push({
        id: `sweet-${st.id}`,
        name: `${st.name} · ${st.lines.slice(0, 2).join("/")}`,
        city: st.city,
        district: st.district,
        lines: [...st.lines],
        kind: "metro-hub",
        coordinates: { latitude: st.latitude, longitude: st.longitude, coordinateSystem: "WGS84" },
      });
    }
  }

  const gridOffsets = [-0.04, -0.02, 0, 0.02, 0.04];
  for (const dLat of gridOffsets) {
    for (const dLon of gridOffsets) {
      const lat = Number((centroidLat + dLat).toFixed(5));
      const lon = Number((centroidLon + dLon).toFixed(5));
      if (Math.abs(lat) > 85 || Math.abs(lon) > 180) continue;
      const dirLabel =
        dLat === 0 && dLon === 0
          ? "几何折中核心区"
          : `${dLat > 0 ? "偏北" : dLat < 0 ? "偏南" : ""}${dLon > 0 ? "偏东" : dLon < 0 ? "偏西" : ""}宜居折中带`;
      candidates.push({
        id: `sweet-grid-${lat}_${lon}`,
        name: dirLabel,
        lines: [],
        kind: "corridor-grid",
        coordinates: { latitude: lat, longitude: lon, coordinateSystem: "WGS84" },
      });
    }
  }

  const scored: Array<{ score: number; zone: Omit<SweetSpotZone, "rank"> }> = [];
  for (const seed of candidates) {
    let maxCommute = 0;
    let weightedSum = 0;
    const perTarget: SweetSpotZone["perTarget"] = [];
    for (const target of targets) {
      const quote = estimateCoordinateCommuteL1(seed.coordinates, target.coordinates, target.id, mode, {
        departureSlot,
        precision: "exact-office",
      });
      if (quote.durationMinutes > maxCommute) maxCommute = quote.durationMinutes;
      const effectiveW = (target.weight * (target.weeklyOnsiteDays / 5)) / totalWeight;
      weightedSum += quote.durationMinutes * effectiveW;
      perTarget.push({
        targetId: target.id,
        label: target.companyName ? `${target.companyName}（${target.label}）` : target.label,
        durationMinutes: quote.durationMinutes,
        distanceMeters: quote.distanceMeters,
        ...(quote.transfersCount !== undefined ? { transfersCount: quote.transfersCount } : {}),
      });
    }
    const avgCommute = Math.round(weightedSum);
    const overBudgetPenalty = maxCommute > maxMinutesLimit ? (maxCommute - maxMinutesLimit) * 2.4 : 0;
    const hubBonus = seed.kind === "metro-hub" ? -1.8 - Math.min(1.5, (seed.lines.length - 1) * 0.5) : 0;
    const score = maxCommute * 0.55 + weightedSum * 0.45 + overBudgetPenalty + hubBonus;

    const searchWord = seed.kind === "metro-hub" ? seed.name.split(" · ")[0]! : seed.name;
    scored.push({
      score,
      zone: {
        id: seed.id,
        name: seed.name,
        ...(seed.city ? { city: seed.city } : {}),
        ...(seed.district ? { district: seed.district } : {}),
        lines: seed.lines,
        kind: seed.kind,
        coordinates: seed.coordinates,
        radiusMeters: 1100,
        maxCommuteMinutes: maxCommute,
        avgCommuteMinutes: avgCommute,
        withinTargetLimit: maxCommute <= maxMinutesLimit,
        perTarget,
        externalSearchLinks: buildExternalRentalSearchLinks(seed.city, searchWord),
      },
    });
  }

  scored.sort((a, b) => a.score - b.score || a.zone.id.localeCompare(b.zone.id));

  const selected: SweetSpotZone[] = [];
  for (const entry of scored) {
    if (selected.length >= topK) break;
    const tooClose = selected.some((existing) => {
      const km = haversineKm(existing.coordinates, entry.zone.coordinates) ?? 0;
      return km < 1.25;
    });
    if (tooClose) continue;
    selected.push({
      ...entry.zone,
      rank: selected.length + 1,
    });
  }
  return selected;
}
