import { haversineKm, Wgs84CoordinateSchema, type Wgs84Coordinate } from "./geo.js";
import type { JobLocation } from "./schema.js";
import type { CommuteMode, CommuteRouteQuote, DepartureSlot } from "./commute-coords.js";
import { solveOfflineMetroPath } from "./commute-l1-metro.js";

export const MAX_DAILY_COMMUTE_STRAIGHT_KM = 150;

function clampDurationMinutes(value: number): number {
  return Math.max(1, Math.min(1440, Math.round(value)));
}

function clampLegDistanceMeters(value: number): number {
  return Math.max(0, Math.min(5_000_000, Math.round(value)));
}

function clampQuoteDistanceMeters(value: number): number {
  return Math.max(0, Math.min(20_000_000, Math.round(value)));
}

function clampWalkingMeters(value: number): number {
  return Math.max(0, Math.min(500_000, Math.round(value)));
}

function clampTransitCostCny(value: number): number {
  return Math.max(0, Math.min(5000, Math.round(value)));
}

export function estimateCoordinateCommuteL1(
  origin: Wgs84Coordinate,
  destination: Wgs84Coordinate,
  destinationId: string,
  mode: CommuteMode,
  options: {
    departureSlot?: DepartureSlot;
    precision?: "exact-office" | "street-approx";
    observedAt?: string;
  } = {},
): CommuteRouteQuote {
  const departureSlot = options.departureSlot ?? "morning-peak";
  const precision = options.precision ?? "exact-office";
  const observedAt = options.observedAt ?? new Date().toISOString();
  const straightKm = Math.max(0.05, haversineKm(origin, destination) ?? 0.05);

  if (mode === "transit") {
    if (straightKm <= 1.2) {
      const walkMeters = clampWalkingMeters(straightKm * 1.24 * 1000);
      const mins = clampDurationMinutes(Math.max(2, Math.round(walkMeters / 78)));
      return {
        destinationId,
        mode: "transit",
        departureSlot,
        durationMinutes: mins,
        distanceMeters: walkMeters,
        transfersCount: 0,
        walkingMeters: walkMeters,
        transitCostCny: 0,
        confidence: "offline-circuity",
        provider: "offline-circuity",
        precision,
        legs: [
          {
            kind: "walk",
            label: "近距离直达步行",
            durationMinutes: mins,
            distanceMeters: walkMeters,
            coordinates: [
              [origin.longitude, origin.latitude],
              [destination.longitude, destination.latitude],
            ],
          },
        ],
        polyline: [
          [origin.longitude, origin.latitude],
          [destination.longitude, destination.latitude],
        ],
        observedAt,
      };
    }
    const metroQuote = solveOfflineMetroPath(origin, destination, departureSlot);
    const roadTransitMinutes = clampDurationMinutes(Math.max(8, Math.round((straightKm * 1.38) / 21 * 60 + 11)));
    if (metroQuote && metroQuote.durationMinutes <= roadTransitMinutes + 12) {
      return {
        ...metroQuote,
        destinationId,
        durationMinutes: clampDurationMinutes(metroQuote.durationMinutes),
        distanceMeters: clampQuoteDistanceMeters(metroQuote.distanceMeters),
        ...(metroQuote.walkingMeters !== undefined ? { walkingMeters: clampWalkingMeters(metroQuote.walkingMeters) } : {}),
        ...(metroQuote.transitCostCny !== undefined ? { transitCostCny: clampTransitCostCny(metroQuote.transitCostCny) } : {}),
        legs: metroQuote.legs.map((leg) => ({
          ...leg,
          durationMinutes: clampDurationMinutes(leg.durationMinutes),
          distanceMeters: clampLegDistanceMeters(leg.distanceMeters),
        })),
        precision,
        observedAt,
      };
    }
    const rawBusMeters = Math.round(straightKm * 1.38 * 1000);
    const busMeters = clampQuoteDistanceMeters(rawBusMeters);
    const legBusMeters = clampLegDistanceMeters(rawBusMeters);
    const walkMeters = Math.min(900, Math.round(busMeters * 0.14));
    const transfersCount = straightKm > 14 ? 1 : 0;
    return {
      destinationId,
      mode: "transit",
      departureSlot,
      durationMinutes: roadTransitMinutes,
      distanceMeters: busMeters,
      transfersCount,
      walkingMeters: clampWalkingMeters(walkMeters),
      transitCostCny: clampTransitCostCny(straightKm > 12 ? 4 : 2),
      confidence: "offline-circuity",
      provider: "offline-circuity",
      precision,
      legs: [
        {
          kind: "bus",
          label: "地面公交 / 路网估算",
          lineColor: "#0284C7",
          durationMinutes: roadTransitMinutes,
          distanceMeters: legBusMeters,
          coordinates: [
            [origin.longitude, origin.latitude],
            [destination.longitude, destination.latitude],
          ],
        },
      ],
      polyline: [
        [origin.longitude, origin.latitude],
        [destination.longitude, destination.latitude],
      ],
      observedAt,
    };
  }

  if (mode === "cycling") {
    const rawMeters = Math.round(straightKm * 1.27 * 1000);
    const meters = clampQuoteDistanceMeters(rawMeters);
    const legMeters = clampLegDistanceMeters(rawMeters);
    const mins = clampDurationMinutes(Math.max(3, Math.round((rawMeters / 1000 / 16.5) * 60 + 1.5)));
    return {
      destinationId,
      mode: "cycling",
      departureSlot,
      durationMinutes: mins,
      distanceMeters: meters,
      walkingMeters: 0,
      transitCostCny: 0,
      confidence: "offline-circuity",
      provider: "offline-circuity",
      precision,
      legs: [
        {
          kind: "cycle",
          label: "骑行 / 电瓶车路网估算",
          lineColor: "#10B981",
          durationMinutes: mins,
          distanceMeters: legMeters,
          coordinates: [
            [origin.longitude, origin.latitude],
            [destination.longitude, destination.latitude],
          ],
        },
      ],
      polyline: [
        [origin.longitude, origin.latitude],
        [destination.longitude, destination.latitude],
      ],
      observedAt,
    };
  }

  if (mode === "walking") {
    const rawMeters = Math.round(straightKm * 1.24 * 1000);
    const meters = clampQuoteDistanceMeters(rawMeters);
    const legMeters = clampLegDistanceMeters(rawMeters);
    const mins = clampDurationMinutes(Math.max(2, Math.round((rawMeters / 1000 / 4.7) * 60)));
    return {
      destinationId,
      mode: "walking",
      departureSlot,
      durationMinutes: mins,
      distanceMeters: meters,
      walkingMeters: clampWalkingMeters(rawMeters),
      transitCostCny: 0,
      confidence: "offline-circuity",
      provider: "offline-circuity",
      precision,
      legs: [
        {
          kind: "walk",
          label: "步行路网估算",
          lineColor: "#64748B",
          durationMinutes: mins,
          distanceMeters: legMeters,
          coordinates: [
            [origin.longitude, origin.latitude],
            [destination.longitude, destination.latitude],
          ],
        },
      ],
      polyline: [
        [origin.longitude, origin.latitude],
        [destination.longitude, destination.latitude],
      ],
      observedAt,
    };
  }

  const rawMeters = Math.round(straightKm * 1.34 * 1000);
  const meters = clampQuoteDistanceMeters(rawMeters);
  const legMeters = clampLegDistanceMeters(rawMeters);
  const peakFactor = departureSlot === "daytime" ? 34 : straightKm > 18 ? 31 : 23;
  const mins = clampDurationMinutes(Math.max(5, Math.round((rawMeters / 1000 / peakFactor) * 60 + 4)));
  return {
    destinationId,
    mode: "driving",
    departureSlot,
    durationMinutes: mins,
    distanceMeters: meters,
    walkingMeters: 150,
    transitCostCny: clampTransitCostCny((rawMeters / 1000) * 0.85),
    confidence: "offline-circuity",
    provider: "offline-circuity",
    precision,
    legs: [
      {
        kind: "drive",
        label: departureSlot === "daytime" ? "平峰驾车估算" : "高峰期驾车估算（含寻位缓冲）",
        lineColor: "#6366F1",
        durationMinutes: mins,
        distanceMeters: legMeters,
        coordinates: [
          [origin.longitude, origin.latitude],
          [destination.longitude, destination.latitude],
        ],
      },
    ],
    polyline: [
      [origin.longitude, origin.latitude],
      [destination.longitude, destination.latitude],
    ],
    observedAt,
  };
}

export type JobLocationCommuteEvaluation =
  | { status: "remote"; label: string }
  | { status: "needs-office-lookup"; reason: string; cityEstimateKm?: number }
  | { status: "unavailable"; reason: string }
  | { status: "available"; locationId: string; quote: CommuteRouteQuote };

/** Strictly refuses to fabricate door-to-door commute times for city centroids or remote regions. */
export function evaluateLocationCommuteL1(
  origin: Wgs84Coordinate,
  location: JobLocation,
  mode: CommuteMode,
  options: { departureSlot?: DepartureSlot; observedAt?: string } = {},
): JobLocationCommuteEvaluation {
  if (!Wgs84CoordinateSchema.safeParse(origin).success) {
    return { status: "unavailable", reason: "未设置有效参照坐标" };
  }
  if (location.kind === "remote-region") {
    return { status: "remote", label: "远程居家 · 无需日常通勤" };
  }
  if (location.kind === "unknown") {
    return { status: "unavailable", reason: "地点类型待核实" };
  }
  const hasConfirmedOffice = Boolean(location.officeResolution);
  if (!location.coordinates || location.coordinates.coordinateSystem !== "WGS84") {
    return { status: "needs-office-lookup", reason: "尚未解析办公楼坐标，反查具体办公点后可计算通勤" };
  }
  if (location.precision === "city" && !hasConfirmedOffice) {
    const cityKm = haversineKm(origin, location.coordinates);
    return {
      status: "needs-office-lookup",
      reason: "当前仅为城市中心参考，不生成虚假通勤路线；反查具体办公楼后可算真实通勤",
      ...(cityKm !== undefined ? { cityEstimateKm: Number(cityKm.toFixed(1)) } : {}),
    };
  }
  if (location.precision === "country" || location.precision === "region" || location.precision === "unknown") {
    return { status: "unavailable", reason: "位置精度不足以计算通勤" };
  }
  const straightKm = haversineKm(origin, location.coordinates);
  if (straightKm !== undefined && straightKm > MAX_DAILY_COMMUTE_STRAIGHT_KM) {
    return { status: "unavailable", reason: "跨城距离超出日常通勤范围" };
  }
  const precision = location.precision === "street" && !hasConfirmedOffice ? "street-approx" : "exact-office";
  const quote = estimateCoordinateCommuteL1(origin, location.coordinates, location.id, mode, {
    departureSlot: options.departureSlot,
    precision,
    observedAt: options.observedAt,
  });
  return { status: "available", locationId: location.id, quote };
}

export type JobCommuteSummary =
  | { status: "remote"; label: string }
  | { status: "needs-office-lookup"; reason: string; cityEstimateKm?: number }
  | { status: "unavailable"; reason: string }
  | {
      status: "available";
      bestLocationId: string;
      quote: CommuteRouteQuote;
      weeklyOnsiteDays: number;
      weeklyCommuteMinutes: number;
    };

export function evaluateJobCommute(
  origin: Wgs84Coordinate,
  locations: readonly JobLocation[],
  mode: CommuteMode,
  options: {
    departureSlot?: DepartureSlot;
    l2QuotesByLocationId?: ReadonlyMap<string, CommuteRouteQuote>;
    weeklyOnsiteDays?: number;
    workMode?: "remote" | "hybrid" | "onsite" | "unknown";
    observedAt?: string;
  } = {},
): JobCommuteSummary {
  if (options.workMode === "remote" || (locations.length > 0 && locations.every((l) => l.kind === "remote-region"))) {
    return { status: "remote", label: "远程居家 · 无需日常通勤" };
  }
  const weeklyOnsiteDays = options.weeklyOnsiteDays ?? (options.workMode === "hybrid" ? 3 : 5);
  let bestQuote: CommuteRouteQuote | undefined;
  let bestLocationId: string | undefined;
  let needsLookupHint: { reason: string; cityEstimateKm?: number } | undefined;
  let unavailableReason: string | undefined;

  for (const location of locations) {
    const l2 = options.l2QuotesByLocationId?.get(location.id);
    if (l2 && l2.mode === mode) {
      if (
        !bestQuote ||
        l2.durationMinutes < bestQuote.durationMinutes ||
        (l2.durationMinutes === bestQuote.durationMinutes && location.id < (bestLocationId ?? ""))
      ) {
        bestQuote = l2;
        bestLocationId = location.id;
      }
      continue;
    }
    const evaluated = evaluateLocationCommuteL1(origin, location, mode, {
      departureSlot: options.departureSlot,
      observedAt: options.observedAt,
    });
    if (evaluated.status === "available") {
      if (
        !bestQuote ||
        evaluated.quote.durationMinutes < bestQuote.durationMinutes ||
        (evaluated.quote.durationMinutes === bestQuote.durationMinutes && evaluated.locationId < (bestLocationId ?? ""))
      ) {
        bestQuote = evaluated.quote;
        bestLocationId = evaluated.locationId;
      }
    } else if (evaluated.status === "needs-office-lookup" && !needsLookupHint) {
      needsLookupHint = { reason: evaluated.reason, cityEstimateKm: evaluated.cityEstimateKm };
    } else if (evaluated.status === "unavailable" && (!unavailableReason || evaluated.reason.includes("跨城"))) {
      unavailableReason = evaluated.reason;
    }
  }

  if (bestQuote && bestLocationId) {
    return {
      status: "available",
      bestLocationId,
      quote: bestQuote,
      weeklyOnsiteDays,
      weeklyCommuteMinutes: Math.round(bestQuote.durationMinutes * 2 * weeklyOnsiteDays),
    };
  }
  if (needsLookupHint) {
    return { status: "needs-office-lookup", ...needsLookupHint };
  }
  if (locations.some((l) => l.kind === "remote-region")) {
    return { status: "remote", label: "远程居家 · 无需日常通勤" };
  }
  return { status: "unavailable", reason: unavailableReason ?? "暂无可用办公点坐标" };
}
