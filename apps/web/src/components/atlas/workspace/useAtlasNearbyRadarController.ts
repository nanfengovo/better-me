import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { AtlasDataset, JobQuery, MapBucket, QueryOptions } from "@better-me/opportunities";
import {
  enrichNearbyCompaniesWithIndex,
  findNearbyIndexedOfficeBuckets,
  resolveNearbyOfficeScope,
  type NearbyIndexedBucket,
} from "../nearby-company-radar";
import {
  haversineDistanceMeters,
  requestNearbyCompanyReport,
  type NearbyCompanyHit,
  type UserGeolocationFix,
} from "../prototypes/user-location";
import { deriveStreetHintsFromLocation } from "./AtlasVirtualizedJobRows";

export interface UseAtlasNearbyRadarOptions {
  active: boolean;
  radarScopeKey: object;
  distanceJobCount: number;
  connected: boolean;
  data: AtlasDataset | null;
  displayedData: AtlasDataset | null;
  locatedBuckets: MapBucket[];
  anchor: QueryOptions["anchor"];
  setAnchor: (val: QueryOptions["anchor"]) => void;
  setSort: Dispatch<SetStateAction<JobQuery["sort"]["field"]>>;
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
    active, radarScopeKey, distanceJobCount, connected, data, displayedData, locatedBuckets, anchor, setAnchor,
    setSort, setDirection, setBucket, setPreferLiveResults,
    setCommandSection, clearNarrowRoleFilters, searchSourceJobs, activateMapBucket,
    userLocationFix, setUserLocationFix, setNearbySelection, nearbyRawCompanies,
    setNearbyRawCompanies, nearbyRadiusMeters, setNearbyRadiusMeters,
    scannedViewportCenter, setScannedViewportCenter,
  } = options;

  const [expandedScope, setExpandedScope] = useState<object | null>(null);
  const nearbyRadarCollapsed = expandedScope !== radarScopeKey;
  const setNearbyRadarCollapsed = useCallback<Dispatch<SetStateAction<boolean>>>((next) => {
    setExpandedScope(previous => {
      const collapse = typeof next === "function" ? next(previous !== radarScopeKey) : next;
      return collapse ? null : radarScopeKey;
    });
  }, [radarScopeKey]);
  const [nearbyRefreshSeq, setNearbyRefreshSeq] = useState(0);
  const lastRefresh = useRef(0);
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

  const { longitude, latitude, source, hints } = activeRadarTarget ?? {};
  const { road, district, city, suburb } = hints ?? {};
  const area = useMemo(() => ({
    radarScopeKey, longitude, latitude, source, radius: nearbyRadiusMeters, hints: { road, district, city, suburb },
  }), [radarScopeKey, longitude, latitude, source, nearbyRadiusMeters, road, district, city, suburb]);
  const request = useMemo(() => {
    if (!active || nearbyRadarCollapsed || area.source === "ip" || area.longitude == null || area.latitude == null) return null;
    return { ...area, longitude: area.longitude, latitude: area.latitude, revision: nearbyRefreshSeq };
  }, [active, nearbyRadarCollapsed, area, nearbyRefreshSeq]);
  // Only the receipt for this exact request may expose results, even before effect cleanup.
  const [receipt, setReceipt] = useState<{ request: NonNullable<typeof request>; error: string; warning: string }>();
  const current = request && receipt?.request === request ? receipt : undefined;
  const nearbyLoading = Boolean(request && !current);
  const nearbyCompanies = useMemo(
    () => request ? enrichNearbyCompaniesWithIndex(current ? nearbyRawCompanies : [], data, activeRadarTarget, nearbyRadiusMeters) : [],
    [request, current, nearbyRawCompanies, data, activeRadarTarget, nearbyRadiusMeters],
  );

  useEffect(() => {
    // A collapsed, selected office still scopes the job list until the area changes.
    setNearbyRawCompanies(previous => previous.length ? [] : previous);
    setNearbySelection(undefined);
    setSelectedNearbyCompanyId(undefined);
    setFocusNearbyCompany(undefined);
    setReceipt(undefined);
  }, [area, setNearbyRawCompanies, setNearbySelection]);

  useEffect(() => {
    if (!request) return;
    const abort = new AbortController();
    const refresh = request.revision !== lastRefresh.current;
    lastRefresh.current = request.revision;
    void requestNearbyCompanyReport(
      request.longitude, request.latitude, request.radius, undefined, abort.signal, 9_500, request.hints, refresh,
    ).then(({ companies, coverage }) => {
      if (abort.signal.aborted) return;
      setNearbyRawCompanies(companies);
      setReceipt({
        request,
        error: coverage === "unavailable" ? "公开企业查询失败，仅显示库内办公点。请刷新重试。" : "",
        warning: coverage === "partial" ? "部分公开来源未返回完整数据，可刷新重试。" : "",
      });
    }).catch((reason: unknown) => {
      if (abort.signal.aborted) return;
      setNearbyRawCompanies([]);
      setReceipt({ request, warning: "", error: reason instanceof Error ? reason.message : "周边企业查询失败，请刷新重试。" });
    });
    return () => abort.abort();
  }, [request, setNearbyRawCompanies]);

  const nearbyIndexedBuckets = useMemo(
    () => request && data
      ? findNearbyIndexedOfficeBuckets(displayedData === data ? locatedBuckets : [], activeRadarTarget, nearbyRadiusMeters, data)
      : [],
    [request, locatedBuckets, activeRadarTarget, nearbyRadiusMeters, displayedData, data],
  );
  const anchorSyncedToFix = Boolean(
    activeRadarTarget && activeRadarTarget.source !== "ip" && anchor && (haversineDistanceMeters(activeRadarTarget, anchor) ?? 999) < 35,
  );

  const handleUserLocationFixChange = useCallback((nextFix: UserGeolocationFix | null) => {
    setUserLocationFix(nextFix);
    if (nextFix && nextFix.source !== "ip") setScannedViewportCenter(null);
  }, [setScannedViewportCenter, setUserLocationFix]);

  // Reverse geocoding in the map can finish after this panel, account or area has changed.
  const scanScope = useMemo(() => ({ active, area, nearbyRadarCollapsed }), [active, area, nearbyRadarCollapsed]);
  const currentScanScope = useRef(scanScope);
  currentScanScope.current = scanScope;
  const handleScanViewportArea = useCallback((target: {
    longitude: number; latitude: number; placeLabel?: string; streetLabel?: string; road?: string; district?: string; subdistrict?: string;
  }) => {
    if (!scanScope.active || currentScanScope.current !== scanScope) return;
    setSelectedNearbyCompanyId(undefined);
    setNearbyRadarCollapsed(false);
    setNearbyRefreshSeq(n => n + 1);
    setScannedViewportCenter({
      longitude: target.longitude,
      latitude: target.latitude,
      label: target.streetLabel ?? target.placeLabel ?? `${target.latitude.toFixed(4)}, ${target.longitude.toFixed(4)}`,
      ...(target.placeLabel ? { placeLabel: target.placeLabel } : {}),
      ...(target.road ? { road: target.road } : {}),
      ...(target.district ? { district: target.district } : {}),
      ...(target.subdistrict ? { subdistrict: target.subdistrict } : {}),
    });
  }, [scanScope, setNearbyRadarCollapsed, setScannedViewportCenter]);

  function useUserLocationAsJobAnchor() {
    if (!request || !activeRadarTarget || !(distanceJobCount > 0)) return;
    setAnchor({ ref: crypto.randomUUID(), latitude: activeRadarTarget.latitude, longitude: activeRadarTarget.longitude, coordinateSystem: "WGS84" });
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
    if (!nearbyCompanies.find((place) => place.id === company.id)?.officeJobs?.jobIds.length) return false;
    handleSelectNearbyCompany(company);
    setNearbySelection({ kind: "company", id: company.id, label: company.name });
    setPreferLiveResults(false);
    setNearbyRadarCollapsed(true);
    setBucket(null);
    clearNarrowRoleFilters("");
    return true;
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
    nearbyError: current?.error ?? "",
    nearbyWarning: current?.warning ?? "",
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
