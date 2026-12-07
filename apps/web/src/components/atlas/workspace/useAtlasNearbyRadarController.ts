import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import type { AtlasDataset, MapBucket, QueryOptions } from "@better-me/opportunities";
import {
  enrichNearbyCompaniesWithIndex,
  findNearbyIndexedOfficeBuckets,
  resolveNearbyOfficeScope,
  type NearbyIndexedBucket,
} from "../nearby-company-radar";
import {
  haversineDistanceMeters,
  requestNearbyCompanies,
  type NearbyCompanyHit,
  type UserGeolocationFix,
} from "../prototypes/user-location";
import { deriveStreetHintsFromLocation } from "./AtlasVirtualizedJobRows";

export interface UseAtlasNearbyRadarOptions {
  active: boolean;
  connected: boolean;
  data: AtlasDataset | null;
  displayedData: AtlasDataset | null;
  locatedBuckets: MapBucket[];
  anchor: QueryOptions["anchor"];
  setAnchor: (val: QueryOptions["anchor"]) => void;
  setLatitude: Dispatch<SetStateAction<string>>;
  setLongitude: Dispatch<SetStateAction<string>>;
  setSort: Dispatch<SetStateAction<"relevance" | "salary" | "distance" | "updated">>;
  setDirection: Dispatch<SetStateAction<"asc" | "desc">>;
  setBucket: (bucket: MapBucket | null) => void;
  setPreferLiveResults: Dispatch<SetStateAction<boolean>>;
  setCommandSection: Dispatch<SetStateAction<"filters" | "platforms" | "status" | null>>;
  clearNarrowRoleFilters: (keyword: string) => void;
  searchSourceJobs: (companyName?: string) => Promise<void>;
  activateMapBucket: (bucket: MapBucket) => void;
  userLocationFix: UserGeolocationFix | null;
  setUserLocationFix: Dispatch<SetStateAction<UserGeolocationFix | null>>;
  nearbySelection: { kind: "company" | "office"; id: string; label: string } | undefined;
  setNearbySelection: Dispatch<SetStateAction<{ kind: "company" | "office"; id: string; label: string } | undefined>>;
  nearbyRawCompanies: NearbyCompanyHit[];
  setNearbyRawCompanies: Dispatch<SetStateAction<NearbyCompanyHit[]>>;
  nearbyRadiusMeters: number;
  setNearbyRadiusMeters: Dispatch<SetStateAction<number>>;
  scannedViewportCenter: {
    longitude: number;
    latitude: number;
    label: string;
    placeLabel?: string;
    road?: string;
    district?: string;
    subdistrict?: string;
  } | null;
  setScannedViewportCenter: Dispatch<SetStateAction<{
    longitude: number;
    latitude: number;
    label: string;
    placeLabel?: string;
    road?: string;
    district?: string;
    subdistrict?: string;
  } | null>>;
}

export function useAtlasNearbyRadarController(options: UseAtlasNearbyRadarOptions) {
  const {
    active, connected, data, displayedData, locatedBuckets, anchor, setAnchor,
    setLatitude, setLongitude, setSort, setDirection, setBucket, setPreferLiveResults,
    setCommandSection, clearNarrowRoleFilters, searchSourceJobs, activateMapBucket,
    userLocationFix, setUserLocationFix, setNearbySelection, nearbyRawCompanies,
    setNearbyRawCompanies, nearbyRadiusMeters, setNearbyRadiusMeters,
    scannedViewportCenter, setScannedViewportCenter,
  } = options;

  const [nearbyLoading, setNearbyLoading] = useState(false);
  const [nearbyError, setNearbyError] = useState("");
  const [nearbyRadarCollapsed, setNearbyRadarCollapsed] = useState(false);
  const [nearbyRefreshSeq, setNearbyRefreshSeq] = useState(0);
  const [selectedNearbyCompanyId, setSelectedNearbyCompanyId] = useState<string | undefined>(undefined);
  const [focusNearbyCompany, setFocusNearbyCompany] = useState<{ id: string; requestId: string; longitude: number; latitude: number } | undefined>(undefined);

  const activeRadarTarget = useMemo(() => {
    if (scannedViewportCenter) {
      return {
        longitude: scannedViewportCenter.longitude,
        latitude: scannedViewportCenter.latitude,
        label: scannedViewportCenter.label,
        origin: "map-viewport" as const,
        source: "viewport" as const,
        hints: deriveStreetHintsFromLocation(scannedViewportCenter),
      };
    }
    if (userLocationFix) {
      return {
        longitude: userLocationFix.longitude,
        latitude: userLocationFix.latitude,
        label: userLocationFix.streetLabel ?? userLocationFix.placeLabel ?? "当前定位",
        origin: "user-location" as const,
        source: userLocationFix.source,
        hints: deriveStreetHintsFromLocation(userLocationFix),
      };
    }
    return null;
  }, [scannedViewportCenter, userLocationFix]);

  const nearbyCompanies = useMemo(
    () => enrichNearbyCompaniesWithIndex(nearbyRawCompanies, data, activeRadarTarget, nearbyRadiusMeters),
    [nearbyRawCompanies, data, activeRadarTarget, nearbyRadiusMeters],
  );
  const nearbyLocationKey = activeRadarTarget && activeRadarTarget.source !== "ip"
    ? `${activeRadarTarget.longitude.toFixed(4)},${activeRadarTarget.latitude.toFixed(4)},${nearbyRadiusMeters},${nearbyRefreshSeq}`
    : "";

  useEffect(() => {
    if (!active || !nearbyLocationKey || !activeRadarTarget || activeRadarTarget.source === "ip") {
      setNearbyLoading(false);
      setNearbyError("");
      if (!activeRadarTarget || activeRadarTarget.source === "ip") {
        setNearbyRawCompanies([]);
        setSelectedNearbyCompanyId(undefined);
      }
      return;
    }
    const abort = new AbortController();
    setNearbyLoading(true);
    setNearbyError("");
    void requestNearbyCompanies(
      activeRadarTarget.longitude,
      activeRadarTarget.latitude,
      nearbyRadiusMeters,
      undefined,
      abort.signal,
      9_500,
      activeRadarTarget.hints,
    ).then((hits) => {
      if (abort.signal.aborted) return;
      setNearbyLoading(false);
      setNearbyRawCompanies(hits);
    }).catch(() => {
      if (abort.signal.aborted) return;
      setNearbyLoading(false);
      setNearbyError("周边企业探测暂不可用，可点击右上角刷新重试。");
    });
    return () => abort.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- quantized coordinates & radius
  }, [active, nearbyLocationKey]);

  const nearbyIndexedBuckets = useMemo(
    () => findNearbyIndexedOfficeBuckets(locatedBuckets, activeRadarTarget, nearbyRadiusMeters, displayedData ?? data),
    [locatedBuckets, activeRadarTarget, nearbyRadiusMeters, displayedData, data],
  );
  const anchorSyncedToFix = Boolean(
    activeRadarTarget && activeRadarTarget.source !== "ip" && anchor && (haversineDistanceMeters(activeRadarTarget, anchor) ?? 999) < 35,
  );

  const handleUserLocationFixChange = useCallback((nextFix: UserGeolocationFix | null) => {
    setUserLocationFix(nextFix);
    if (nextFix && nextFix.source !== "ip") setScannedViewportCenter(null);
  }, [setScannedViewportCenter, setUserLocationFix]);

  const handleScanViewportArea = useCallback((target: {
    longitude: number; latitude: number; placeLabel?: string; streetLabel?: string; road?: string; district?: string; subdistrict?: string;
  }) => {
    setSelectedNearbyCompanyId(undefined);
    setNearbyRadarCollapsed(false);
    setScannedViewportCenter({
      longitude: target.longitude,
      latitude: target.latitude,
      label: target.streetLabel ?? target.placeLabel ?? `${target.latitude.toFixed(4)}, ${target.longitude.toFixed(4)}`,
      ...(target.placeLabel ? { placeLabel: target.placeLabel } : {}),
      ...(target.road ? { road: target.road } : {}),
      ...(target.district ? { district: target.district } : {}),
      ...(target.subdistrict ? { subdistrict: target.subdistrict } : {}),
    });
  }, [setScannedViewportCenter]);

  function useUserLocationAsJobAnchor() {
    if (!activeRadarTarget || activeRadarTarget.source === "ip") return;
    setAnchor({ ref: crypto.randomUUID(), latitude: activeRadarTarget.latitude, longitude: activeRadarTarget.longitude, coordinateSystem: "WGS84" });
    setLatitude(String(activeRadarTarget.latitude));
    setLongitude(String(activeRadarTarget.longitude));
    setSort("distance");
    setDirection("asc");
  }

  const handleSelectNearbyCompany = useCallback((company: NearbyCompanyHit | null) => {
    setSelectedNearbyCompanyId(company?.id);
    if (!company) return;
    setBucket(null);
    setFocusNearbyCompany({ id: company.id, requestId: crypto.randomUUID(), longitude: company.longitude, latitude: company.latitude });
  }, [setBucket]);

  function handleFilterNearbyCompanyJobs(company: NearbyCompanyHit) {
    if (!nearbyCompanies.find((place) => place.id === company.id)?.officeJobs?.jobIds.length) return;
    handleSelectNearbyCompany(company);
    setNearbySelection({ kind: "company", id: company.id, label: company.name });
    setPreferLiveResults(false);
    setNearbyRadarCollapsed(true);
    setBucket(null);
    clearNarrowRoleFilters("");
  }

  function harvestNearbyCompanyJobs(company: NearbyCompanyHit) {
    setSelectedNearbyCompanyId(company.id);
    setNearbySelection(undefined);
    setBucket(null);
    clearNarrowRoleFilters(company.searchKeyword);
    if (connected) void searchSourceJobs(company.searchKeyword);
    else setCommandSection("platforms");
  }

  function handleSelectIndexedNearbyBucket(entry: NearbyIndexedBucket) {
    if (entry.outsideCurrentFilter) {
      const locationId = entry.bucket.locationIds[0];
      if (!locationId || !resolveNearbyOfficeScope(data, activeRadarTarget, nearbyRadiusMeters, locationId)?.jobIds.length) return;
      setNearbySelection({ kind: "office", id: locationId, label: entry.bucket.label });
      setPreferLiveResults(false);
      setBucket(null);
      clearNarrowRoleFilters("");
      setNearbyRadarCollapsed(true);
      setFocusNearbyCompany({ id: entry.bucket.id, requestId: crypto.randomUUID(), longitude: entry.bucket.longitude, latitude: entry.bucket.latitude });
      return;
    }
    setBucket(entry.bucket);
    activateMapBucket(entry.bucket);
  }

  return {
    activeRadarTarget,
    nearbyCompanies,
    nearbyIndexedBuckets,
    nearbyLoading,
    nearbyError,
    nearbyRadarCollapsed,
    setNearbyRadarCollapsed,
    setNearbyRefreshSeq,
    selectedNearbyCompanyId,
    focusNearbyCompany,
    anchorSyncedToFix,
    handleUserLocationFixChange,
    handleScanViewportArea,
    useUserLocationAsJobAnchor,
    handleSelectNearbyCompany,
    handleFilterNearbyCompanyJobs,
    harvestNearbyCompanyJobs,
    handleSelectIndexedNearbyBucket,
    setNearbyRadiusMeters,
  };
}
