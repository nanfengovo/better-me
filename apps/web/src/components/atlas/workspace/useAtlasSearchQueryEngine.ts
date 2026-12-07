import { startTransition, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import countryCatalog from "../../../../../../config/geography/countries.json";
import {
  DEFAULT_TECHNICAL_ALIASES,
  PublicationFilterSchema,
  SalaryBandSchema,
  type AtlasDataset,
  type JobQueryInput,
  type JobQueryResult,
  type JobSearchItem,
  type MapBucket,
  type QueryOptions,
} from "@better-me/opportunities";
import type { AdminBoundaryHighlight } from "../admin-boundary-service";
import { isForeignOriginFilter, resolveControllerJurisdictions } from "../atlas-filter-presets";
import { matchCardPlatform } from "../card-badges";
import type { buildChinaRegionFilter } from "../china-regions";
import { queryAtlasPage } from "../client";
import { AtlasClientError } from "../client-error";
import type { AtlasDataMode } from "../connection-session";
import { frameAdminRegion, frameSearchMap } from "../map-frame";
import { officeGrades, precisionLabels, type Precision } from "../AtlasPrecisionStrip";
import { createAtlasListingPresenter } from "../presentation";
import { isMappableOfficeBucket, type AtlasMapGeometry } from "../prototypes/map-performance";
import type { UserGeolocationFix } from "../prototypes/user-location";
import { filterDatasetJobIdsByCommute, useAtlasCommuteState } from "../use-atlas-commute-housing";
import type { useAtlasMapReferences } from "../use-atlas-map-references";
import type { useAtlasFilterState } from "./useAtlasFilterState";
import { IS_HAPPY_DOM_ENV } from "./AtlasVirtualizedJobRows";

export interface UseAtlasSearchQueryEngineOptions {
  data: AtlasDataset | null;
  dataMode: AtlasDataMode;
  endpoint: string;
  token: string;
  publicationNow: string;
  hasBaselinePreview: boolean;
  anchor: QueryOptions["anchor"];
  colors: QueryOptions["colorConfig"];
  mapReferences: ReturnType<typeof useAtlasMapReferences>;
  filters: ReturnType<typeof useAtlasFilterState>;
  foreignOrigins: string[];
  liveScopeActive: boolean;
  liveIndexJobIds: string[];
  nearbySelection: { kind: "company" | "office"; id: string; label: string } | undefined;
  nearbyScope: { jobIds: string[]; locationIds: string[] } | undefined;
  selectedBucketId: string | undefined;
  setSelectedBucketId: (id: string | undefined) => void;
  setPreferLiveResults: (val: boolean) => void;
  userLocationFix: UserGeolocationFix | null;
  adminBoundary: AdminBoundaryHighlight | null;
  chinaFilter: ReturnType<typeof buildChinaRegionFilter>;
  activeRef: MutableRefObject<boolean>;
  mapInteractingRef: MutableRefObject<boolean>;
  deferredMapIdleTasksRef: MutableRefObject<Map<string, () => void>>;
  runWhenMapIdle: (slot: string, task: () => void) => void;
}

export function useAtlasSearchQueryEngine(options: UseAtlasSearchQueryEngineOptions) {
  const {
    data,
    dataMode,
    endpoint,
    token,
    publicationNow,
    hasBaselinePreview,
    anchor,
    colors,
    mapReferences,
    filters,
    foreignOrigins,
    liveScopeActive,
    liveIndexJobIds,
    nearbySelection,
    nearbyScope,
    selectedBucketId,
    setSelectedBucketId,
    setPreferLiveResults,
    userLocationFix,
    adminBoundary,
    chinaFilter,
    activeRef,
    mapInteractingRef,
    deferredMapIdleTasksRef,
    runWhenMapIdle,
  } = options;

  const {
    mode, mncView, text, country, region, regionText, origin, ownership, source,
    platformFilter, salaryMin, salaryMax, salaryFilter, distanceFilter, maxKm,
    pubFilter, sort, direction, includeUnclassified, pageSize, aiPenetratedOnly,
    employmentSignalFilter, hybridOnly, englishEnvOnly, rndCenterOnly,
  } = filters;

  const commuteState = useAtlasCommuteState();
  const commuteFilterOrigin = useMemo(
    () =>
      commuteState.activeAnchor?.coordinates ??
      (anchor ? { latitude: anchor.latitude, longitude: anchor.longitude, coordinateSystem: "WGS84" as const } : undefined),
    [commuteState.activeAnchor?.coordinates, anchor],
  );
  const commuteFilteredJobIds = useMemo(() => {
    if (commuteState.lens !== "commute" || commuteState.prefs.maxCommuteMinutes === undefined || !commuteFilterOrigin || !data) {
      return undefined;
    }
    return filterDatasetJobIdsByCommute(
      data,
      commuteFilterOrigin,
      commuteState.prefs.mode,
      commuteState.prefs.departureSlot,
      commuteState.prefs.maxCommuteMinutes,
    );
  }, [
    commuteState.lens,
    commuteState.prefs.maxCommuteMinutes,
    commuteState.prefs.mode,
    commuteState.prefs.departureSlot,
    commuteFilterOrigin,
    data,
  ]);

  const scopedJobIds = useMemo(() => {
    let base: string[] | undefined;
    if (!nearbySelection) {
      base = liveScopeActive ? liveIndexJobIds : undefined;
    } else {
      const ids = nearbyScope?.jobIds ?? [];
      if (!liveScopeActive) base = ids;
      else {
        const live = new Set(liveIndexJobIds);
        base = ids.filter((id) => live.has(id));
      }
    }
    if (!commuteFilteredJobIds) return base;
    if (!base) return commuteFilteredJobIds;
    const allowed = new Set(commuteFilteredJobIds);
    return base.filter((id) => allowed.has(id));
  }, [nearbySelection, nearbyScope, liveScopeActive, liveIndexJobIds, commuteFilteredJobIds]);

  const distancePresetKm = distanceFilter.endsWith("km") ? Number(distanceFilter.slice(0, -2)) : undefined;
  const distanceLimit = maxKm ? Math.min(Number(maxKm), distancePresetKm ?? Infinity) : distancePresetKm;
  const salaryBand = SalaryBandSchema.safeParse(salaryFilter).data;
  const publicationFilter = PublicationFilterSchema.safeParse(pubFilter).data;

  const query = useMemo<JobQueryInput>(() => {
    const effectiveOrigin = (mncView === "china-mnc" || mncView === "remote-apac") && !isForeignOriginFilter(origin)
      ? "FOREIGN_ALL"
      : origin;
    return {
      jobIds: scopedJobIds,
      ...(nearbySelection
        ? { locationIds: nearbyScope?.locationIds ?? [], ...(nearbySelection.kind === "company" ? { statuses: ["open"] } : {}) }
        : {}),
      search: text.trim() ? { text, mode: "fuzzy" } : undefined,
      keywordLeadsOnly: aiPenetratedOnly && text.trim() ? true : undefined,
      salaryBand,
      publication: publicationFilter,
      market: mncView === "china-mnc" ? "domestic" : mncView === "overseas" ? "overseas" : mncView === "remote-apac" ? "global" : mode === "domestic" ? "domestic" : "global",
      includeUnknownLocations: mncView === "china-mnc" || mncView === "overseas" ? false : mncView === "remote-apac" ? true : mode === "global" || includeUnclassified,
      workCountryCodes: mncView === "remote-apac" ? [] : mncView === "overseas" ? (country ? [country] : []) : mode === "domestic" ? chinaFilter.workCountryCodes : mncView === "china-mnc" ? [] : country ? [country] : [],
      workRegionIds: mncView === "china-mnc" || mncView === "remote-apac" || mode === "domestic" ? [] : region ? [region] : [],
      workRegionText: mncView === "china-mnc" || mncView === "remote-apac" || mode === "domestic" ? undefined : regionText.trim() || undefined,
      workRegionGroups: mncView === "remote-apac" || mncView === "overseas" ? undefined : mode === "domestic" ? chinaFilter.workRegionGroups : undefined,
      workModes: mncView === "remote-apac" ? ["remote"] : [],
      remoteEligibleRegionGroups: mncView === "remote-apac" ? ["china-apac"] : undefined,
      employmentSignals: employmentSignalFilter ? [employmentSignalFilter] : undefined,
      workArrangementSignals: hybridOnly ? ["hybrid"] : undefined,
      englishSignals: englishEnvOnly ? ["working-env"] : undefined,
      teamRoleSignals: rndCenterOnly ? ["rnd-center"] : undefined,
      controllerJurisdictions: resolveControllerJurisdictions(effectiveOrigin, foreignOrigins),
      ownershipKinds: ownership ? [ownership as "state" | "private" | "unknown" | "joint" | "dispersed"] : [],
      sourceIds: source
        ? [source]
        : platformFilter
          ? (data?.sources ?? [])
              .filter((s) => matchCardPlatform({ sources: [{ sourceId: s.sourceId, label: s.attribution?.label ?? s.name ?? s.sourceId, listingId: "" }] }, platformFilter))
              .map((s) => s.sourceId)
              .concat(
                (data?.sources ?? []).some((s) => matchCardPlatform({ sources: [{ sourceId: s.sourceId, label: s.attribution?.label ?? s.name ?? s.sourceId, listingId: "" }] }, platformFilter))
                  ? []
                  : ["__empty_platform__"],
              )
          : [],
      salary: {
        range: salaryMin || salaryMax ? { min: salaryMin ? Number(salaryMin) * 10000 : undefined, max: salaryMax ? Number(salaryMax) * 10000 : undefined } : undefined,
        metric: "min",
        includeEstimates: true,
        includeUnknown: !salaryMin && !salaryMax,
      },
      distance: anchor
        ? {
            anchorRef: anchor.ref,
            maxKm: distanceLimit,
            allowCityEstimate: distanceFilter !== "exact",
            includeUnknown: distanceLimit === undefined && distanceFilter !== "exact",
            requireExact: distanceFilter === "exact" || undefined,
          }
        : undefined,
      sort: { field: sort === "distance" && (liveScopeActive || !anchor) ? "relevance" : sort, direction },
      mapLevel: "location",
      page: { limit: pageSize },
      ...(liveScopeActive
        ? {
            search: undefined, keywordLeadsOnly: undefined, publication: undefined, salaryBand: undefined,
            workModes: [], remoteEligibleRegionGroups: undefined,
            employmentSignals: undefined, workArrangementSignals: undefined, englishSignals: undefined, teamRoleSignals: undefined,
            controllerJurisdictions: [], ownershipKinds: [], sourceIds: [], salary: undefined, distance: undefined,
          }
        : {}),
    };
  }, [
    text, mode, mncView, country, region, regionText, chinaFilter, origin, foreignOrigins, ownership, source, platformFilter,
    data?.sources, salaryMin, salaryMax, salaryBand, publicationFilter, anchor, distanceLimit, distanceFilter,
    sort, direction, includeUnclassified, pageSize, liveScopeActive, scopedJobIds, nearbySelection, nearbyScope, aiPenetratedOnly,
    employmentSignalFilter, hybridOnly, englishEnvOnly, rndCenterOnly,
  ]);

  const publicationClock = query.publication ? publicationNow : undefined;
  const generation = useMemo(() => ({ data, query, now: publicationClock ?? new Date().toISOString() }), [data, query, publicationClock]);
  const queryOptions = useMemo<QueryOptions>(() => ({
    now: generation.now,
    colorConfig: colors,
    anchor,
    domesticCountryCodes: countryCatalog.domesticCountryCodes,
    aliases: DEFAULT_TECHNICAL_ALIASES,
    ...(mapReferences.result ? { mapReferences: mapReferences.result } : {}),
  }), [generation, colors, anchor, mapReferences.result]);

  const queryKey = JSON.stringify(query);
  const queryIdentity = useMemo(() => ({ queryKey, dataMode, endpoint, token }), [queryKey, dataMode, endpoint, token]);

  const [rawResult, setResult] = useState<JobQueryResult | null>(null);
  const [resultGeometry, setResultGeometry] = useState<AtlasMapGeometry>();
  const [resultData, setResultData] = useState<AtlasDataset | null>(null);
  const [resultIdentity, setResultIdentity] = useState<object | null>(null);
  const [listResultIdentity, setListResultIdentity] = useState<object | null>(null);
  const [queryError, setQueryError] = useState("");
  const [querying, setQuerying] = useState(false);
  const [listPage, setListPage] = useState<JobQueryResult | null>(null);
  const [listItems, setListItems] = useState<JobSearchItem[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const paging = useRef<{ key: string; queryId: string; data?: AtlasDataset; options?: QueryOptions }>({ key: "", queryId: "" });
  const queryAbort = useRef<AbortController | null>(null);

  const result = data && resultIdentity === queryIdentity ? rawResult : null;
  const displayedData = result ? resultData : data;
  const presentListing = useMemo(
    () => (displayedData ? createAtlasListingPresenter(displayedData, { now: publicationNow }) : undefined),
    [displayedData, publicationNow],
  );
  const locatedBuckets = useMemo(() => (result?.mapBuckets ?? []).filter(isMappableOfficeBucket), [result?.mapBuckets]);
  const bucket: MapBucket | null = selectedBucketId ? locatedBuckets.find((entry) => entry.id === selectedBucketId) ?? null : null;
  useEffect(() => {
    if (result && resultData === data && selectedBucketId && !bucket) setSelectedBucketId(undefined);
  }, [result, resultData, data, selectedBucketId, bucket, setSelectedBucketId]);

  const { mappableJobIds, mappableLocationCount, mappableCoordinateCount } = useMemo(() => {
    const jobIds = new Set<string>();
    const locationIds = new Set<string>();
    const coordinates = new Set<string>();
    for (let i = 0; i < locatedBuckets.length; i++) {
      const entry = locatedBuckets[i]!;
      coordinates.add(`${entry.longitude},${entry.latitude}`);
      for (let j = 0; j < entry.jobIds.length; j++) jobIds.add(entry.jobIds[j]!);
      for (let j = 0; j < entry.locationIds.length; j++) locationIds.add(entry.locationIds[j]!);
    }
    return { mappableJobIds: jobIds, mappableLocationCount: locationIds.size, mappableCoordinateCount: coordinates.size };
  }, [locatedBuckets]);
  const mappableJobCount = mappableJobIds.size;
  const noPreciseLocationJobCount = Math.max(0, (result?.totalJobs ?? 0) - mappableJobCount);
  const cityReferences = useMemo(
    () => (result?.mapBuckets ?? []).filter((entry) => entry.positionBasis === "city-reference" && Number.isFinite(entry.longitude) && Number.isFinite(entry.latitude)),
    [result?.mapBuckets],
  );
  const cityReferenceJobCount = useMemo(() => new Set(cityReferences.flatMap((entry) => entry.jobIds)).size, [cityReferences]);
  const mapFrame = useMemo(() => frameSearchMap(locatedBuckets.length ? locatedBuckets : cityReferences), [locatedBuckets, cityReferences]);
  const prevDisplayFrameRef = useRef<{ bounds: [number, number, number, number]; maxZoom?: number } | null>(null);
  const prevDisplayFrameScopeRef = useRef("");
  const displayFrameScope = `${mode}|${dataMode}`;
  const inFlightQuery = Boolean(data && resultIdentity !== queryIdentity && !queryError);
  const displayFrame = useMemo(() => {
    const raw = adminBoundary?.bounds
      ? { bounds: adminBoundary.bounds, maxZoom: adminBoundary.boundsMaxZoom ?? 11 }
      : mapFrame
        ? mapFrame
        : userLocationFix && userLocationFix.source !== "ip"
          ? null
          : mode === "domestic"
            ? frameAdminRegion(chinaFilter.selectedProvince?.mapId)
            : null;
    if (!raw) {
      if (inFlightQuery && prevDisplayFrameRef.current && prevDisplayFrameScopeRef.current === displayFrameScope) {
        return prevDisplayFrameRef.current;
      }
      prevDisplayFrameRef.current = null;
      prevDisplayFrameScopeRef.current = displayFrameScope;
      return null;
    }
    const prev = prevDisplayFrameRef.current;
    if (
      prev &&
      prev.maxZoom === raw.maxZoom &&
      prev.bounds[0] === raw.bounds[0] &&
      prev.bounds[1] === raw.bounds[1] &&
      prev.bounds[2] === raw.bounds[2] &&
      prev.bounds[3] === raw.bounds[3]
    ) {
      prevDisplayFrameScopeRef.current = displayFrameScope;
      return prev;
    }
    const next = { bounds: [raw.bounds[0], raw.bounds[1], raw.bounds[2], raw.bounds[3]] as [number, number, number, number], maxZoom: raw.maxZoom };
    prevDisplayFrameRef.current = next;
    prevDisplayFrameScopeRef.current = displayFrameScope;
    return next;
  }, [adminBoundary, mapFrame, mode, chinaFilter.selectedProvince?.mapId, userLocationFix, inFlightQuery, displayFrameScope]);

  const [penetrationResult, setPenetrationResult] = useState<{ data: AtlasDataset; query: JobQueryInput; count: number }>();
  const penetratedCount = penetrationResult?.data === data && penetrationResult?.query === query ? penetrationResult.count : 0;
  useEffect(() => {
    if (!data || !query.search?.text) { setPenetrationResult(undefined); return; }
    const abort = new AbortController();
    void queryAtlasPage(data, { ...query, keywordLeadsOnly: true, page: { limit: 1 } }, queryOptions, { signal: abort.signal })
      .then(({ page }) => { if (!abort.signal.aborted) setPenetrationResult({ data, query, count: page.totalJobs }); })
      .catch(() => { if (!abort.signal.aborted) setPenetrationResult(undefined); });
    return () => abort.abort();
  }, [data, query, queryOptions]);

  const grades = useMemo(() => officeGrades(locatedBuckets), [locatedBuckets]);
  const [precisionPick, setPrecisionPick] = useState<{ query: typeof queryIdentity; key: string }>();
  const picked = precisionPick?.query === queryIdentity && !bucket && !liveScopeActive ? precisionPick.key : undefined;
  const cityPick = cityReferences.find((entry) => entry.id === picked);
  const levelPick = picked && Object.hasOwn(precisionLabels, picked) ? (picked as Precision) : undefined;
  const pickPrecisionRef = useRef((key: string) => {
    setSelectedBucketId(undefined);
    setPreferLiveResults(false);
    setPrecisionPick(picked === key ? undefined : { query: queryIdentity, key });
  });
  pickPrecisionRef.current = (key: string) => {
    setSelectedBucketId(undefined);
    setPreferLiveResults(false);
    setPrecisionPick(picked === key ? undefined : { query: queryIdentity, key });
  };
  const pickPrecision = useCallback((key: string) => pickPrecisionRef.current(key), []);
  const gradeIds = useMemo(
    () => (!levelPick ? undefined : levelPick === "unresolved" ? displayedData?.jobs.filter((job) => !grades.has(job.id)).map((job) => job.id) : [...grades].filter(([, grade]) => grade === levelPick).map(([id]) => id)),
    [grades, displayedData, levelPick],
  );
  const selectedIdsKey = JSON.stringify(bucket?.jobIds ?? cityPick?.jobIds ?? gradeIds ?? null);
  const effectiveSelectedJobIds = useMemo(() => JSON.parse(selectedIdsKey) as string[] | null, [selectedIdsKey]) ?? undefined;
  const listIdentity = useMemo(() => ({ queryIdentity, selectedIdsKey, bucketId: bucket?.id }), [queryIdentity, selectedIdsKey, bucket?.id]);
  const selectionKey = JSON.stringify({ ...query, ...(liveScopeActive ? { jobIds: "current-live-scope" } : {}), mapLevel: "city", sort: undefined, aiPenetratedOnly });

  const prevTypedInputsRef = useRef({ text, regionText, salaryMin, salaryMax, maxKm });
  useEffect(() => {
    const typedChanged =
      prevTypedInputsRef.current.text !== text ||
      prevTypedInputsRef.current.regionText !== regionText ||
      prevTypedInputsRef.current.salaryMin !== salaryMin ||
      prevTypedInputsRef.current.salaryMax !== salaryMax ||
      prevTypedInputsRef.current.maxKm !== maxKm;
    prevTypedInputsRef.current = { text, regionText, salaryMin, salaryMax, maxKm };
    const deferredTasks = deferredMapIdleTasksRef.current;
    queryAbort.current?.abort();
    const abort = new AbortController();
    queryAbort.current = abort;
    let listFrame = 0;
    const cancelListFrame = () => {
      if (listFrame && typeof window !== "undefined") {
        window.clearTimeout(listFrame);
        listFrame = 0;
      }
    };
    const listKey = `${queryKey}|${listIdentity.bucketId ?? ""}|${selectedIdsKey}|${aiPenetratedOnly ? "penetrated" : "all"}|${dataMode}`;
    if (paging.current.key !== listKey) {
      paging.current = { key: listKey, queryId: "" };
      if (pageIndex !== 0) { setPageIndex(0); setQuerying(false); return; }
    }
    if (!data) { setResult(null); setListPage(null); setListItems([]); setQuerying(false); return; }
    const cursor = pageIndex > 0 && paging.current.queryId && paging.current.data === data && paging.current.options === queryOptions
      ? `${paging.current.queryId}:${pageIndex * pageSize}`
      : undefined;
    setQuerying(true);
    setQueryError("");
    const timer = setTimeout(() => {
      void queryAtlasPage(data, query, queryOptions, { signal: abort.signal, ...(cursor ? { cursor } : { pageIndex }), selectedJobIds: effectiveSelectedJobIds }).then(
        (next) => {
          if (abort.signal.aborted || paging.current.key !== listKey) return;
          const applyQueryPage = () => {
            if (abort.signal.aborted || paging.current.key !== listKey) return;
            paging.current.queryId = next.page.queryId;
            paging.current.data = data;
            paging.current.options = queryOptions;
            if (next.pageIndex !== undefined && next.pageIndex !== pageIndex) setPageIndex(next.pageIndex);
            const commitListState = () => {
              if (abort.signal.aborted || paging.current.key !== listKey) return;
              setListResultIdentity(listIdentity);
              setListPage(next.page);
              setListItems(next.page.items);
              setQuerying(false);
            };
            if (next.summary.totalJobs > 500 && !IS_HAPPY_DOM_ENV && typeof window !== "undefined") {
              startTransition(() => {
                setResultIdentity(queryIdentity);
                setResultData(data);
                setResult(next.summary);
                setResultGeometry(next.geometry);
              });
              cancelListFrame();
              listFrame = window.setTimeout(() => {
                listFrame = 0;
                startTransition(commitListState);
              }, 20);
            } else {
              setResultIdentity(queryIdentity);
              setListResultIdentity(listIdentity);
              setResultData(data);
              setResult(next.summary);
              setResultGeometry(next.geometry);
              setListPage(next.page);
              setListItems(next.page.items);
              setQuerying(false);
            }
          };
          if (mapInteractingRef.current || (!activeRef.current && !IS_HAPPY_DOM_ENV)) {
            setQuerying(false);
            runWhenMapIdle("queryResult", applyQueryPage);
          } else {
            deferredTasks.delete("queryResult");
            applyQueryPage();
          }
        },
        (error: unknown) => {
          if (abort.signal.aborted || paging.current.key !== listKey) return;
          const stale = error instanceof Error && error.message.includes("请从第一页");
          if (stale && pageIndex !== 0) { paging.current.queryId = ""; setPageIndex(0); setQuerying(false); return; }
          if (!(error instanceof AtlasClientError && error.code === "stale-snapshot")) {
            setResult(null);
            setListPage(null);
            setListItems([]);
          }
          setQuerying(false);
          setQueryError(error instanceof Error ? error.message : "查询失败");
        },
      );
    }, hasBaselinePreview || !typedChanged ? 0 : 120);
    return () => {
      abort.abort();
      clearTimeout(timer);
      cancelListFrame();
      deferredTasks.delete("queryResult");
    };
  }, [
    data, dataMode, query, queryKey, queryIdentity, listIdentity, queryOptions, selectedIdsKey,
    pageIndex, pageSize, selectionKey, effectiveSelectedJobIds, aiPenetratedOnly, hasBaselinePreview,
    runWhenMapIdle, text, regionText, salaryMin, salaryMax, maxKm, activeRef, deferredMapIdleTasksRef, mapInteractingRef,
  ]);

  const [broaderCounts, setBroaderCounts] = useState<{ domestic: number; global: number } | null>(null);
  useEffect(() => {
    const keyword = text.trim();
    if (querying || !data || !keyword || (result?.totalJobs ?? 0) > 0) {
      setBroaderCounts(null);
      return;
    }
    let cancelled = false;
    const abort = new AbortController();
    void Promise.all([
      queryAtlasPage(data, { search: { text: keyword, mode: "fuzzy" }, market: "domestic", includeUnknownLocations: false, workCountryCodes: countryCatalog.domesticCountryCodes, page: { limit: 1 } }, queryOptions, { signal: abort.signal }),
      queryAtlasPage(data, { search: { text: keyword, mode: "fuzzy" }, market: "global", includeUnknownLocations: true, workCountryCodes: [], page: { limit: 1 } }, queryOptions, { signal: abort.signal }),
    ]).then(([domesticRes, globalRes]) => {
      if (!cancelled && !abort.signal.aborted) {
        setBroaderCounts({ domestic: domesticRes.summary.totalJobs, global: globalRes.summary.totalJobs });
      }
    }, () => { if (!cancelled) setBroaderCounts(null); });
    return () => { cancelled = true; abort.abort(); };
  }, [querying, data, text, result?.totalJobs, queryOptions]);

  return {
    commuteState,
    query,
    queryOptions,
    queryIdentity,
    rawResult,
    result,
    resultGeometry,
    resultData,
    displayedData,
    presentListing,
    locatedBuckets,
    bucket,
    mappableJobIds,
    mappableJobCount,
    mappableLocationCount,
    mappableCoordinateCount,
    noPreciseLocationJobCount,
    cityReferences,
    cityReferenceJobCount,
    displayFrame,
    penetratedCount,
    grades,
    precisionPick,
    setPrecisionPick,
    cityPick,
    levelPick,
    pickPrecision,
    effectiveSelectedJobIds,
    listIdentity,
    listResultIdentity,
    listPage,
    listItems,
    pageIndex,
    setPageIndex,
    querying,
    queryError,
    selectionKey,
    broaderCounts,
  };
}
