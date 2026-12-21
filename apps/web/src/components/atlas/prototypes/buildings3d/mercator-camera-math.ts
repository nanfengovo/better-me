import type { CanopyPlacement } from "./place-model";

export type BuildingLayerVisualMode = "dark" | "street" | "satellite" | "evening";

export interface ArchitecturalLightPreset {
  sunAzimuthDeg: number;
  sunElevationDeg: number;
  sunColor: [number, number, number];
  sunIntensity: number;
  skyZenithColor: [number, number, number];
  skyHorizonColor: [number, number, number];
  groundBounceColor: [number, number, number];
  fogColor: [number, number, number];
  shadowColor: [number, number, number];
  dirShadowAlpha: number;
  contactAoAlpha: number;
  nightEmissive: number;
  glassBoost: number;
  opacity: number;
}

/** Physically tuned mode presets aligning directional shadows, sky reflections, and facade materials. */
export const ARCHITECTURAL_LIGHT_PRESETS: Record<BuildingLayerVisualMode, ArchitecturalLightPreset> = {
  street: {
    sunAzimuthDeg: 236,
    sunElevationDeg: 36,
    sunColor: [1.0, 0.91, 0.79],
    sunIntensity: 1.19,
    skyZenithColor: [0.30, 0.49, 0.69],
    skyHorizonColor: [0.69, 0.80, 0.89],
    groundBounceColor: [0.60, 0.57, 0.49],
    fogColor: [0.62, 0.72, 0.80],
    shadowColor: [0.09, 0.15, 0.26],
    dirShadowAlpha: 0.37,
    contactAoAlpha: 0.38,
    nightEmissive: 0.0,
    glassBoost: 0.98,
    opacity: 1.0,
  },
  evening: {
    sunAzimuthDeg: 286,
    sunElevationDeg: 9.84,
    sunColor: [1.0, .57, .27],
    sunIntensity: 1.64,
    skyZenithColor: [.22, .25, .42],
    skyHorizonColor: [.81, .50, .41],
    groundBounceColor: [.23,.19,.23],
    fogColor: [.89,.66,.54],
    shadowColor: [.14,.15,.25],
    dirShadowAlpha: .48,
    contactAoAlpha: .43,
    nightEmissive: .28,
    glassBoost: 1.20,
    opacity: 1,
  },
  dark: {
    sunAzimuthDeg: 214,
    sunElevationDeg: 38,
    sunColor: [0.72, 0.88, 1.0],
    sunIntensity: 0.31,
    skyZenithColor: [0.05, 0.14, 0.30],
    skyHorizonColor: [0.16, 0.38, 0.64],
    groundBounceColor: [0.04, 0.09, 0.18],
    fogColor: [0.084, 0.133, 0.242],
    shadowColor: [0.005, 0.012, 0.028],
    dirShadowAlpha: 0.41,
    contactAoAlpha: 0.48,
    nightEmissive: 0.78,
    glassBoost: 1.04,
    opacity: 1.0,
  },
  satellite: {
    sunAzimuthDeg: 218,
    sunElevationDeg: 43,
    sunColor: [1.0, 0.96, 0.88],
    sunIntensity: 1.32,
    skyZenithColor: [0.28, 0.56, 0.88],
    skyHorizonColor: [0.74, 0.86, 0.96],
    groundBounceColor: [0.42, 0.45, 0.43],
    fogColor: [0.03, 0.06, 0.11],
    shadowColor: [0.02, 0.05, 0.11],
    dirShadowAlpha: 0.42,
    contactAoAlpha: 0.38,
    nightEmissive: 0.0,
    glassBoost: 0.96,
    opacity: 1.0,
  },
};

export const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * 6378137;
export const MAX_MERCATOR_LAT = 85.05112878;
export const DEG_TO_RAD = Math.PI / 180;
export const CONTACT_AO_WIDTH_M = 3.4;
export const MAX_SHADOW_PROJ_TAN = 2.15;
export const DEFAULT_MAX_BUILDINGS_PER_CHUNK = 750;

export interface BuildingFeatureInput {
  id?: string | number;
  geometry:
    | { type: "Polygon"; coordinates: number[][][] }
    | { type: "MultiPolygon"; coordinates: number[][][][] };
  properties?: Record<string, unknown> | null;
}

/** Only source-supplied heights with an exposed wall can produce an extrusion. */
export function buildingElevations(properties: BuildingFeatureInput["properties"]) {
  const hidden = properties?.hide_3d;
  if (hidden === true || hidden === 1 || hidden === "true" || hidden === "1") return null;
  const meters = (value: unknown) => typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  const top = meters(properties?.render_height ?? properties?.height);
  const bottom = Math.max(0, meters(properties?.render_min_height ?? properties?.min_height ?? 0));
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) return null;
  return { top, bottom };
}

/** Matches the native MapLibre fill-extrusion height and base expressions. */
export function buildingHeightScale(zoom: number) {
  return Math.max(0, Math.min(1, (zoom - 13) / 2));
}

export interface ArchitecturalChunkData {
  originX: number;
  originY: number;
  mercPerMeter: number;
  featureCount: number;
  landmarkSeeds?: number[];
  streetModels?: string[];
  groveContacts?: CanopyPlacement[];
  treeCount?: number;
  waterVertices?: Float32Array;
  solidVertices: Float32Array;
  solidVertexCount: number;
  shadowVertices: Float32Array;
  shadowVertexCount: number;
  aoVertices: Float32Array;
  aoVertexCount: number;
  signature: string;
}

/** Project `[lng, lat]` to Web Mercator `[0..1, 0..1]` matching MapLibre's `MercatorCoordinate`. */
export function lngLatToMercatorXY(lng: number, lat: number): [number, number] {
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const x = (lng + 180) / 360;
  const sinLat = Math.sin(clampedLat * DEG_TO_RAD);
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return [x, y];
}

/** One meter expressed in Web Mercator `[0..1]` coordinate units at `lat`. */
export function mercatorUnitsPerMeterAtLat(lat: number): number {
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  return 1 / (EARTH_CIRCUMFERENCE_M * Math.cos(clampedLat * DEG_TO_RAD));
}

/** Sun unit direction vector in local East-North-Up `(E, N, U)` coordinates. */
export function sunDirectionENU(azimuthDeg: number, elevationDeg: number): [number, number, number] {
  const az = azimuthDeg * DEG_TO_RAD;
  const el = elevationDeg * DEG_TO_RAD;
  const cosEl = Math.cos(el);
  return [Math.sin(az) * cosEl, Math.cos(az) * cosEl, Math.sin(el)];
}

/** Inverse sun horizontal shadow offset vector in Mercator delta per meter of building elevation. */
export function sunShadowMercatorPerMeter(
  azimuthDeg: number,
  elevationDeg: number,
  mercPerMeter: number,
): [number, number] {
  const [sx, sy, sz] = sunDirectionENU(azimuthDeg, elevationDeg);
  const lenXY = Math.hypot(sx, sy) || 1;
  const cotEl = Math.min(MAX_SHADOW_PROJ_TAN, lenXY / Math.max(1e-6, sz));
  const eastFactor = (-sx / lenXY) * cotEl;
  const southFactor = (sy / lenXY) * cotEl;
  return [eastFactor * mercPerMeter, southFactor * mercPerMeter];
}

/** Compose local-origin `MVP` matrix in 64-bit float so high-zoom building vertices retain sub-mm precision. */
export function composeLocalMvpFloat32(
  mainMatrix: ArrayLike<number>,
  originX: number,
  originY: number,
  zMercPerMeter: number,
  out64?: Float64Array,
  out32?: Float32Array,
): Float32Array {
  const col0_0 = mainMatrix[0]!;
  const col0_1 = mainMatrix[1]!;
  const col0_2 = mainMatrix[2]!;
  const col0_3 = mainMatrix[3]!;
  const col1_0 = mainMatrix[4]!;
  const col1_1 = mainMatrix[5]!;
  const col1_2 = mainMatrix[6]!;
  const col1_3 = mainMatrix[7]!;
  const col2_0 = mainMatrix[8]! * zMercPerMeter;
  const col2_1 = mainMatrix[9]! * zMercPerMeter;
  const col2_2 = mainMatrix[10]! * zMercPerMeter;
  const col2_3 = mainMatrix[11]! * zMercPerMeter;
  const col3_0 = mainMatrix[0]! * originX + mainMatrix[4]! * originY + mainMatrix[12]!;
  const col3_1 = mainMatrix[1]! * originX + mainMatrix[5]! * originY + mainMatrix[13]!;
  const col3_2 = mainMatrix[2]! * originX + mainMatrix[6]! * originY + mainMatrix[14]!;
  const col3_3 = mainMatrix[3]! * originX + mainMatrix[7]! * originY + mainMatrix[15]!;

  if (out64) {
    out64[0] = col0_0; out64[1] = col0_1; out64[2] = col0_2; out64[3] = col0_3;
    out64[4] = col1_0; out64[5] = col1_1; out64[6] = col1_2; out64[7] = col1_3;
    out64[8] = col2_0; out64[9] = col2_1; out64[10] = col2_2; out64[11] = col2_3;
    out64[12] = col3_0; out64[13] = col3_1; out64[14] = col3_2; out64[15] = col3_3;
  }

  const target = out32 ?? new Float32Array(16);
  target[0] = col0_0; target[1] = col0_1; target[2] = col0_2; target[3] = col0_3;
  target[4] = col1_0; target[5] = col1_1; target[6] = col1_2; target[7] = col1_3;
  target[8] = col2_0; target[9] = col2_1; target[10] = col2_2; target[11] = col2_3;
  target[12] = col3_0; target[13] = col3_1; target[14] = col3_2; target[15] = col3_3;
  return target;
}

/** 64-bit matrix inversion using cofactor expansion for recovering exact camera position from `MVP`. */
export function invertMat4Float64(m: ArrayLike<number>, out64?: Float64Array): Float64Array | null {
  const m00 = m[0]!, m01 = m[1]!, m02 = m[2]!, m03 = m[3]!;
  const m10 = m[4]!, m11 = m[5]!, m12 = m[6]!, m13 = m[7]!;
  const m20 = m[8]!, m21 = m[9]!, m22 = m[10]!, m23 = m[11]!;
  const m30 = m[12]!, m31 = m[13]!, m32 = m[14]!, m33 = m[15]!;

  const b00 = m00 * m11 - m01 * m10;
  const b01 = m00 * m12 - m02 * m10;
  const b02 = m00 * m13 - m03 * m10;
  const b03 = m01 * m12 - m02 * m11;
  const b04 = m01 * m13 - m03 * m11;
  const b05 = m02 * m13 - m03 * m12;
  const b06 = m20 * m31 - m21 * m30;
  const b07 = m20 * m32 - m22 * m30;
  const b08 = m20 * m33 - m23 * m30;
  const b09 = m21 * m32 - m22 * m31;
  const b10 = m21 * m33 - m23 * m31;
  const b11 = m22 * m33 - m23 * m32;

  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-24) return null;
  const invDet = 1 / det;

  const out = out64 ?? new Float64Array(16);
  out[0] = (m11 * b11 - m12 * b10 + m13 * b09) * invDet;
  out[1] = (m02 * b10 - m01 * b11 - m03 * b09) * invDet;
  out[2] = (m31 * b05 - m32 * b04 + m33 * b03) * invDet;
  out[3] = (m22 * b04 - m21 * b05 - m23 * b03) * invDet;
  out[4] = (m12 * b08 - m10 * b11 - m13 * b07) * invDet;
  out[5] = (m00 * b11 - m02 * b08 + m03 * b07) * invDet;
  out[6] = (m32 * b02 - m30 * b05 - m33 * b01) * invDet;
  out[7] = (m20 * b05 - m22 * b02 + m23 * b01) * invDet;
  out[8] = (m10 * b10 - m11 * b08 + m13 * b06) * invDet;
  out[9] = (m01 * b08 - m00 * b10 - m03 * b06) * invDet;
  out[10] = (m30 * b04 - m31 * b02 + m33 * b00) * invDet;
  out[11] = (m21 * b02 - m20 * b04 - m23 * b00) * invDet;
  out[12] = (m11 * b07 - m10 * b09 - m12 * b06) * invDet;
  out[13] = (m00 * b09 - m01 * b07 + m02 * b06) * invDet;
  out[14] = (m31 * b01 - m30 * b03 - m32 * b00) * invDet;
  out[15] = (m20 * b03 - m21 * b01 + m22 * b00) * invDet;
  return out;
}

/** Extract camera eye position in local `(eastMeters, northMeters, zMeters)` directly from local MVP. */
export function extractCameraLocalPositionMeters(
  localMvp: ArrayLike<number>,
  mercPerMeter: number,
  invScratch64?: Float64Array,
  outVec3?: [number, number, number],
): [number, number, number] {
  const out = outVec3 ?? [0, -280, 420];
  const inv = invertMat4Float64(localMvp, invScratch64);
  if (!inv) {
    out[0] = 0; out[1] = -280; out[2] = 420;
    return out;
  }
  const cx = -inv[8]!;
  const cy = -inv[9]!;
  const cz = -inv[10]!;
  const cw = -inv[11]!;
  if (!Number.isFinite(cw) || Math.abs(cw) < 1e-18) {
    const nw = inv[15]! - inv[11]!;
    if (!Number.isFinite(nw) || Math.abs(nw) < 1e-18) {
      out[0] = 0; out[1] = -280; out[2] = 420;
      return out;
    }
    const nx = (inv[12]! - inv[8]!) / nw;
    const ny = (inv[13]! - inv[9]!) / nw;
    const nz = (inv[14]! - inv[10]!) / nw;
    out[0] = nx / mercPerMeter;
    out[1] = -ny / mercPerMeter;
    out[2] = nz;
    return out;
  }
  out[0] = cx / cw / mercPerMeter;
  out[1] = -(cy / cw) / mercPerMeter;
  out[2] = cz / cw;
  return out;
}
