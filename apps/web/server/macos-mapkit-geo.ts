import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const A_ELLIPSOID = 6378245.0;
const EE_ELLIPSOID = 0.006693421622965943;

export function isMainlandChinaCoord(lon: number, lat: number): boolean {
  return lon >= 72.004 && lon <= 137.8347 && lat >= 0.8293 && lat <= 55.8271;
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320.0 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLon(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}

function toGcj02IfChina(wgsLon: number, wgsLat: number): { longitude: number; latitude: number; shifted: boolean } {
  if (!isMainlandChinaCoord(wgsLon, wgsLat)) {
    return { longitude: wgsLon, latitude: wgsLat, shifted: false };
  }
  const dLat = transformLat(wgsLon - 105.0, wgsLat - 35.0);
  const dLon = transformLon(wgsLon - 105.0, wgsLat - 35.0);
  const radLat = (wgsLat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE_ELLIPSOID * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const deltaLat = (dLat * 180.0) / (((A_ELLIPSOID * (1 - EE_ELLIPSOID)) / (magic * sqrtMagic)) * Math.PI);
  const deltaLon = (dLon * 180.0) / ((A_ELLIPSOID / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return {
    longitude: Number((wgsLon + deltaLon).toFixed(6)),
    latitude: Number((wgsLat + deltaLat).toFixed(6)),
    shifted: true,
  };
}

function fromGcj02IfChina(gcjLon: number, gcjLat: number, countryCode?: string): { longitude: number; latitude: number } {
  const isHkMoTw = countryCode === "HK" || countryCode === "MO" || countryCode === "TW";
  if (isHkMoTw || !isMainlandChinaCoord(gcjLon, gcjLat)) {
    return { longitude: Number(gcjLon.toFixed(6)), latitude: Number(gcjLat.toFixed(6)) };
  }
  let wgsLon = gcjLon;
  let wgsLat = gcjLat;
  for (let i = 0; i < 3; i++) {
    const dLat = transformLat(wgsLon - 105.0, wgsLat - 35.0);
    const dLon = transformLon(wgsLon - 105.0, wgsLat - 35.0);
    const radLat = (wgsLat / 180.0) * Math.PI;
    let magic = Math.sin(radLat);
    magic = 1 - EE_ELLIPSOID * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    const deltaLat = (dLat * 180.0) / (((A_ELLIPSOID * (1 - EE_ELLIPSOID)) / (magic * sqrtMagic)) * Math.PI);
    const deltaLon = (dLon * 180.0) / ((A_ELLIPSOID / sqrtMagic) * Math.cos(radLat) * Math.PI);
    wgsLat = gcjLat - deltaLat;
    wgsLon = gcjLon - deltaLon;
  }
  return {
    longitude: Number(wgsLon.toFixed(6)),
    latitude: Number(wgsLat.toFixed(6)),
  };
}

const MAPKIT_SWIFT_SOURCE = `import CoreLocation
import Foundation
import MapKit

func jsonOut(_ obj: Any) -> Never {
    if let data = try? JSONSerialization.data(withJSONObject: obj),
       let text = String(data: data, encoding: .utf8) {
        print(text)
    } else {
        print("{\\"ok\\":false}")
    }
    fflush(stdout)
    exit(0)
}

let args = CommandLine.arguments
guard args.count >= 2 else { jsonOut(["ok": false]) }
let mode = args[1]
if mode == "ping" {
    jsonOut(["ok": true])
}

Task {
    let locale = Locale(identifier: "zh_CN")
    if mode == "reverse", args.count >= 4, let lat = Double(args[2]), let lon = Double(args[3]) {
        let geocoder = CLGeocoder()
        let loc = CLLocation(latitude: lat, longitude: lon)
        guard let mark = try? await geocoder.reverseGeocodeLocation(loc, preferredLocale: locale).first else {
            jsonOut(["ok": false])
        }
        var aoi = mark.areasOfInterest?.first ?? ""
        if aoi.isEmpty {
            let req = MKLocalSearch.Request()
            req.naturalLanguageQuery = "公司"
            req.region = MKCoordinateRegion(center: loc.coordinate, latitudinalMeters: 180, longitudinalMeters: 180)
            if let resp = try? await MKLocalSearch(request: req).start() {
                for item in resp.mapItems {
                    let pLoc = CLLocation(latitude: item.placemark.coordinate.latitude, longitude: item.placemark.coordinate.longitude)
                    if pLoc.distance(from: loc) <= 130, let n = item.name, !n.isEmpty {
                        aoi = n
                        break
                    }
                }
            }
        }
        jsonOut([
            "ok": true,
            "countryCode": mark.isoCountryCode ?? "",
            "state": mark.administrativeArea ?? "",
            "city": mark.locality ?? "",
            "district": mark.subLocality ?? "",
            "road": mark.thoroughfare ?? "",
            "houseNumber": mark.subThoroughfare ?? "",
            "name": mark.name ?? "",
            "aoi": aoi,
        ])
    } else if mode == "geocode", args.count >= 3 {
        let query = args[2]
        let searchReq = MKLocalSearch.Request()
        searchReq.naturalLanguageQuery = query
        if let resp = try? await MKLocalSearch(request: searchReq).start(),
           let firstItem = resp.mapItems.first {
            let c = firstItem.placemark.coordinate
            jsonOut([
                "ok": true,
                "latitude": c.latitude,
                "longitude": c.longitude,
                "countryCode": firstItem.placemark.isoCountryCode ?? "",
                "state": firstItem.placemark.administrativeArea ?? "",
                "city": firstItem.placemark.locality ?? "",
                "district": firstItem.placemark.subLocality ?? "",
                "road": firstItem.placemark.thoroughfare ?? "",
                "houseNumber": firstItem.placemark.subThoroughfare ?? "",
                "name": firstItem.name ?? "",
                "aoi": firstItem.name ?? "",
            ])
        }
        let geocoder = CLGeocoder()
        guard let mark = try? await geocoder.geocodeAddressString(query, in: nil, preferredLocale: locale).first,
              let loc = mark.location else {
            jsonOut(["ok": false])
        }
        jsonOut([
            "ok": true,
            "latitude": loc.coordinate.latitude,
            "longitude": loc.coordinate.longitude,
            "countryCode": mark.isoCountryCode ?? "",
            "state": mark.administrativeArea ?? "",
            "city": mark.locality ?? "",
            "district": mark.subLocality ?? "",
            "road": mark.thoroughfare ?? "",
            "houseNumber": mark.subThoroughfare ?? "",
            "name": mark.name ?? "",
            "aoi": mark.areasOfInterest?.first ?? "",
        ])
    } else if mode == "nearby", args.count >= 5,
              let lat = Double(args[2]), let lon = Double(args[3]), let radius = Double(args[4]) {
        let span = max(600.0, min(10000.0, radius * 2.0))
        let center = CLLocationCoordinate2D(latitude: lat, longitude: lon)
        let queries = ["公司", "半导体", "研发", "科技", "制造", "大厦"]
        var itemsOut: [[String: Any]] = []
        var failures = 0
        await withTaskGroup(of: [[String: Any]]?.self) { group in
            for q in queries {
                group.addTask {
                    let req = MKLocalSearch.Request()
                    req.naturalLanguageQuery = q
                    req.region = MKCoordinateRegion(center: center, latitudinalMeters: span, longitudinalMeters: span)
                    let resp: MKLocalSearch.Response
                    do {
                        resp = try await MKLocalSearch(request: req).start()
                    } catch let error as MKError where error.code == .placemarkNotFound {
                        return []
                    } catch {
                        return nil
                    }
                    var batch: [[String: Any]] = []
                    for item in resp.mapItems {
                        guard let name = item.name, !name.isEmpty else { continue }
                        let c = item.placemark.coordinate
                        batch.append([
                            "name": name,
                            "latitude": c.latitude,
                            "longitude": c.longitude,
                            "countryCode": item.placemark.isoCountryCode ?? "",
                            "district": item.placemark.subLocality ?? "",
                            "road": item.placemark.thoroughfare ?? "",
                            "houseNumber": item.placemark.subThoroughfare ?? "",
                            "title": item.placemark.title ?? "",
                        ])
                    }
                    return batch
                }
            }
            for await batch in group {
                guard let batch = batch else { failures += 1; continue }
                itemsOut.append(contentsOf: batch)
            }
        }
        jsonOut(["ok": failures < queries.count, "partial": failures > 0, "items": itemsOut])
    } else {
        jsonOut(["ok": false])
    }
}

RunLoop.main.run(until: Date().addingTimeInterval(6.0))
jsonOut(["ok": false])
`;

const HELPER_FINGERPRINT = createHash("sha256").update(MAPKIT_SWIFT_SOURCE).digest("hex").slice(0, 16);
let helperBuildPromise: Promise<string | null> | null = null;

function helperBaseDir(): string {
  return path.join(os.homedir(), "Library", "Application Support", "BetterMe", "mapkit-geo");
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export async function ensureMacosMapKitGeoBinary(baseDir = helperBaseDir()): Promise<string | null> {
  if (process.platform !== "darwin" || process.env.BETTERME_DISABLE_MAPKIT_GEO === "1") {
    return null;
  }
  const binaryPath = path.join(baseDir, "BetterMeMapKitGeo");
  const stampPath = path.join(baseDir, "helper.version");
  try {
    const stamp = (await readFile(stampPath, "utf8")).trim();
    if (stamp === HELPER_FINGERPRINT && (await exists(binaryPath))) {
      return binaryPath;
    }
  } catch {
    // Compile helper below.
  }

  if (!helperBuildPromise) {
    helperBuildPromise = (async () => {
      try {
        const srcPath = path.join(baseDir, "BetterMeMapKitGeo.swift");
        await mkdir(baseDir, { recursive: true });
        await writeFile(srcPath, MAPKIT_SWIFT_SOURCE, "utf8");
        await execFileAsync("swiftc", ["-O", "-suppress-warnings", srcPath, "-o", binaryPath], { timeout: 30_000 });
        await execFileAsync("codesign", ["--force", "-s", "-", binaryPath], { timeout: 8_000 }).catch(() => {});
        await execFileAsync(binaryPath, ["ping"], { timeout: 8_000 }).catch(() => {});
        await writeFile(stampPath, HELPER_FINGERPRINT, "utf8");
        return binaryPath;
      } catch {
        return null;
      } finally {
        helperBuildPromise = null;
      }
    })();
  }
  return helperBuildPromise;
}

async function runMapKitGeoHelper(args: string[], timeoutMs: number): Promise<Record<string, unknown> | null> {
  const binary = await ensureMacosMapKitGeoBinary();
  if (!binary) return null;
  try {
    const { stdout } = await execFileAsync(binary, args, {
      timeout: Math.max(4_500, timeoutMs),
      maxBuffer: 512 * 1024,
    });
    const line = stdout.trim().split("\n").pop()?.trim();
    if (!line) return null;
    const parsed = JSON.parse(line) as Record<string, unknown>;
    return parsed && parsed.ok === true ? parsed : null;
  } catch {
    return null;
  }
}

export type MapKitReverseInfo = {
  state: string;
  city: string;
  district: string;
  road: string;
  houseNumber: string;
  name: string;
  aoi: string;
};

export async function reverseGeocodeViaMacosMapKit(
  wgsLon: number,
  wgsLat: number,
  timeoutMs = 3_200,
): Promise<MapKitReverseInfo | null> {
  if (process.platform !== "darwin" || process.env.BETTERME_DISABLE_MAPKIT_GEO === "1") return null;
  const queryCoord = toGcj02IfChina(wgsLon, wgsLat);
  const raw = await runMapKitGeoHelper(
    ["reverse", String(queryCoord.latitude), String(queryCoord.longitude)],
    timeoutMs,
  );
  if (!raw) return null;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const state = str(raw.state);
  const city = str(raw.city);
  const district = str(raw.district);
  const road = str(raw.road);
  const houseNumber = str(raw.houseNumber);
  const name = str(raw.name);
  const aoi = str(raw.aoi);
  if (!state && !city && !district && !road && !aoi && !name) return null;
  return { state, city, district, road, houseNumber, name, aoi };
}

export type MapKitGeocodeHit = {
  longitude: number;
  latitude: number;
  state: string;
  city: string;
  district: string;
  road: string;
  houseNumber: string;
  name: string;
  aoi: string;
};

export async function geocodeAddressViaMacosMapKit(
  query: string,
  timeoutMs = 3_500,
): Promise<MapKitGeocodeHit | null> {
  const trimmed = query.trim();
  if (!trimmed || process.platform !== "darwin" || process.env.BETTERME_DISABLE_MAPKIT_GEO === "1") {
    return null;
  }
  const raw = await runMapKitGeoHelper(["geocode", trimmed], timeoutMs);
  if (!raw) return null;
  const rawLat = Number(raw.latitude);
  const rawLon = Number(raw.longitude);
  if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) return null;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const countryCode = str(raw.countryCode).toUpperCase();
  const wgs = fromGcj02IfChina(rawLon, rawLat, countryCode);
  return {
    longitude: wgs.longitude,
    latitude: wgs.latitude,
    state: str(raw.state),
    city: str(raw.city),
    district: str(raw.district),
    road: str(raw.road),
    houseNumber: str(raw.houseNumber),
    name: str(raw.name),
    aoi: str(raw.aoi),
  };
}

export type MapKitNearbyPoi = {
  name: string;
  longitude: number;
  latitude: number;
  district: string;
  road: string;
  houseNumber: string;
  title: string;
};

export async function searchNearbyViaMacosMapKit(
  wgsLon: number,
  wgsLat: number,
  radiusMeters: number,
  timeoutMs = 4_200,
  onPartial?: () => void,
): Promise<MapKitNearbyPoi[]> {
  if (process.platform !== "darwin" || process.env.BETTERME_DISABLE_MAPKIT_GEO === "1") return [];
  const queryCoord = toGcj02IfChina(wgsLon, wgsLat);
  const raw = await runMapKitGeoHelper(
    ["nearby", String(queryCoord.latitude), String(queryCoord.longitude), String(Math.round(radiusMeters))],
    timeoutMs,
  );
  if (!raw || !Array.isArray(raw.items)) throw new Error("MapKit unavailable");
  if (raw.partial === true) onPartial?.();
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const out: MapKitNearbyPoi[] = [];
  const seen = new Set<string>();
  for (const entry of raw.items) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const name = str(rec.name);
    const rawLat = Number(rec.latitude);
    const rawLon = Number(rec.longitude);
    if (!name || !Number.isFinite(rawLat) || !Number.isFinite(rawLon)) continue;
    const countryCode = str(rec.countryCode).toUpperCase();
    const wgs = fromGcj02IfChina(rawLon, rawLat, countryCode);
    const key = `${name.toLowerCase()}:${wgs.longitude.toFixed(4)},${wgs.latitude.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      longitude: wgs.longitude,
      latitude: wgs.latitude,
      district: str(rec.district),
      road: str(rec.road),
      houseNumber: str(rec.houseNumber),
      title: str(rec.title),
    });
  }
  return out;
}
