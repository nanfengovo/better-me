import type { GeocodingCandidate, JobLocation, JobSearchItem, LocationPrecision } from "@better-me/opportunities";
import { splitAtlasAddressDisplay } from "./address-format";

/** A camera request and its transient highlight, never a persisted geocoding result. */
export type AtlasMapFocus = {
  longitude: number;
  latitude: number;
  zoom?: number;
  requestId?: string;
  jobId?: string;
  locationId?: string;
  label?: string;
  locationLabel?: string;
  precision?: LocationPrecision;
  verification?: JobLocation["verification"];
  estimated?: boolean;
  positionBasis?: "city-reference" | "office-confirmation" | "housing-zone";
  color?: string;
  /** Temporary screen offset supplied by the workspace to keep the pin beside its detail panel. */
  viewportOffset?: [number, number];
};

const precisionZoom: Record<LocationPrecision, number> = {
  country: 4.5, region: 7.5, city: 10.5, street: 14, address: 16.5, manual: 16, unknown: 10.5,
};

export function validMapFocus(target: AtlasMapFocus | undefined): target is AtlasMapFocus {
  return Boolean(target && Number.isFinite(target.longitude) && Number.isFinite(target.latitude)
    && Math.abs(target.longitude) <= 180 && Math.abs(target.latitude) <= 90);
}

/** A different selected job must not inherit the previous job's highlighted location. */
export function activeMapFocus(target: AtlasMapFocus | undefined, selectedJobId?: string): AtlasMapFocus | undefined {
  return validMapFocus(target) && (selectedJobId === undefined || !target.jobId || target.jobId === selectedJobId) ? target : undefined;
}

type FocusJob = Pick<JobSearchItem, "job" | "company" | "locations" | "color" | "mapReferences">;
type FocusOptions = {
  locationId?: string;
  /** An explicit candidate for this location; its reference point remains visibly estimated. */
  cityCandidate?: { locationId: string; candidate: GeocodingCandidate };
};

/** Source coordinates take priority. A separate city reference never changes the source location. */
export function createJobMapFocus(item: FocusJob, requestId: string, options: FocusOptions = {}): AtlasMapFocus | null {
  if (item.job.workMode === "remote") return null;
  const selectedLocationId = options.locationId ?? options.cityCandidate?.locationId;
  const locations = item.locations.filter((location) => location.kind !== "remote-region" && location.verification !== "conflicting"
    && (!selectedLocationId || location.id === selectedLocationId));
  const location = locations.filter((entry) => entry.kind === "office" && entry.coordinates?.coordinateSystem === "WGS84"
    && entry.precision !== "unknown" && validMapFocus(entry.coordinates))
    .sort((left, right) => precisionZoom[right.precision] - precisionZoom[left.precision])[0];
  const common = { requestId, jobId: item.job.id, label: item.job.title.value,
    color: /^#[a-fA-F0-9]{6}$/.test(item.color.color) ? item.color.color : undefined };
  if (location?.coordinates) return {
    ...common, longitude: location.coordinates.longitude, latitude: location.coordinates.latitude,
    locationId: location.id, locationLabel: location.officeResolution?.formattedAddress ?? location.streetAddress ?? location.raw, precision: location.precision,
    verification: location.verification, estimated: ["country", "region", "city", "street"].includes(location.precision) || !!location.officeResolution,
    ...(location.officeResolution ? { positionBasis: "office-confirmation" as const } : {}),
    zoom: precisionZoom[location.precision],
  };
  const candidateInput = options.cityCandidate;
  if (!candidateInput) {
    const reference = item.mapReferences?.find(entry => entry.precision === "city" && entry.estimated === true
      && entry.coordinateMeaning === "populated-place-reference-point" && entry.coordinates.coordinateSystem === "WGS84" && validMapFocus(entry.coordinates)
      && locations.some(location => location.id === entry.locationId && !location.coordinates && location.countryCode === entry.countryCode && location.city === entry.label));
    if (!reference) return null;
    const source = locations.find(location => location.id === reference.locationId)!;
    return { ...common, longitude: reference.coordinates.longitude, latitude: reference.coordinates.latitude,
      locationId: reference.locationId, locationLabel: `${source.raw} · ${reference.label}`,
      precision: "city", verification: "unverified", estimated: true, positionBasis: "city-reference", zoom: 9 };
  }
  const candidateLocation = locations.find((entry) => entry.id === candidateInput.locationId);
  const { candidate } = candidateInput;
  if (!candidateLocation || candidateLocation.kind !== "office" || candidate.precision !== "city" || candidate.estimated !== true
    || candidate.coordinateMeaning !== "populated-place-reference-point" || candidate.verification !== "unverified"
    || candidate.place.coordinates.coordinateSystem !== "WGS84" || !validMapFocus(candidate.place.coordinates)
    || (candidateLocation.countryCode && candidateLocation.countryCode !== candidate.place.countryCode
      && !candidate.place.alternateCountryCodes.includes(candidateLocation.countryCode))) return null;
  return {
    ...common, longitude: candidate.place.coordinates.longitude, latitude: candidate.place.coordinates.latitude,
    locationId: candidateLocation.id, locationLabel: `${candidateLocation.raw} · ${candidate.place.name}`,
    precision: "city", verification: "unverified", estimated: true, zoom: precisionZoom.city,
  };
}

export function mapFocusPrecisionLabel(target: AtlasMapFocus): string {
  if (target.positionBasis === "housing-zone") return "推荐居住区域 · 通勤网格估算";
  const precision: Record<LocationPrecision, string> = {
    country: "国家级概略位置", region: "地区级概略位置", city: "城市估算 · 非办公地址",
    street: "街道 · 非精确办公地址", address: "地址级坐标", manual: "手动设置位置", unknown: "位置精度未说明",
  };
  const label = `${target.positionBasis === "city-reference" ? "城市分布参考 · " : target.positionBasis === "office-confirmation" ? "本机记录 · 办公位置 · " : ""}${precision[target.precision ?? "unknown"]}`;
  if (target.verification === "conflicting") return `${label} · 来源有冲突`;
  if (target.verification !== "verified") return `${label} · 待核实`;
  return label;
}

export function mapFocusCompactPrecisionLabel(target: AtlasMapFocus): string {
  if (target.positionBasis === "housing-zone") return "居住区域 · 估算";
  const precision: Record<LocationPrecision, string> = {
    country: "国家概略", region: "地区概略", city: "城市估算",
    street: "街道坐标", address: "地址坐标", manual: "手动定位", unknown: "精度未明",
  };
  const parts = [
    target.positionBasis === "city-reference" ? "城市参考" : target.positionBasis === "office-confirmation" ? "本机记录" : "",
    precision[target.precision ?? "unknown"],
    target.verification === "conflicting" ? "来源冲突" : target.verification !== "verified" ? "待核实" : "已核验",
  ].filter(Boolean);
  return parts.join(" · ");
}

/** Limit the camera to the actual precision, even if a caller requests building zoom for a city. */
export function mapFocusCameraOptions(target: AtlasMapFocus, maxZoom: number, reducedMotion: boolean) {
  if (!validMapFocus(target)) return null;
  const limit = Number.isFinite(maxZoom) ? Math.max(1, maxZoom) : 22;
  const precisionLimit = target.positionBasis === "city-reference" ? 9
    : target.positionBasis === "housing-zone" && !target.jobId && target.precision === "region" && target.estimated ? 13
      : target.precision ? precisionZoom[target.precision] : 22;
  const requestedZoom = target.zoom !== undefined && Number.isFinite(target.zoom) ? target.zoom : target.precision ? precisionLimit : 16;
  return {
    center: [target.longitude, target.latitude] as [number, number],
    zoom: Math.min(limit, precisionLimit, Math.max(1, requestedZoom)),
    pitch: target.precision === "country" || target.precision === "region" ? 20 : 42,
    bearing: 0, duration: reducedMotion ? 0 : 1600, curve: 1.35, essential: false,
    ...(target.viewportOffset?.every((value) => Number.isFinite(value) && Math.abs(value) <= 1000) ? { offset: target.viewportOffset } : {}),
  };
}

/** Text-only DOM content keeps job/source strings out of HTML and CSS parsers. */
export function createMapFocusMarker(document: Document, target: AtlasMapFocus, light: boolean): HTMLDivElement {
  const root = document.createElement("div");
  root.className = `atlas-focus-marker${light ? " light" : ""}${target.estimated ? " estimated" : ""}`;
  root.setAttribute("aria-hidden", "true");
  root.dataset.jobId = target.jobId ?? "";
  root.style.setProperty("--atlas-focus-color", target.color && /^#[a-fA-F0-9]{6}$/.test(target.color) ? target.color : "var(--workspace-accent, #0b5cab)");
  const pin = document.createElement("span"); pin.className = "atlas-focus-pin";
  pin.appendChild(document.createElement("i"));
  const label = document.createElement("span"); label.className = "atlas-focus-label";
  const title = document.createElement("strong"); title.textContent = target.label || "已定位位置";
  const location = document.createElement("span");
  location.className = "atlas-focus-address";
  const rawLocation = target.locationLabel || `${target.latitude.toFixed(4)}, ${target.longitude.toFixed(4)}`;
  const { primary, secondary } = splitAtlasAddressDisplay(rawLocation);
  if (secondary) {
    const place = document.createElement("span");
    place.className = "atlas-focus-place";
    place.textContent = primary;
    const street = document.createElement("span");
    street.className = "atlas-focus-street";
    street.textContent = secondary;
    location.append(place, street);
  } else {
    location.textContent = primary;
  }
  const precision = document.createElement("small"); precision.textContent = mapFocusPrecisionLabel(target);
  label.append(title, location, precision); root.append(pin, label);
  return root;
}
