import { atlasSourceScope, intersectAtlasScopes } from "../atlas-journey";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import countryCatalog from "../../../../../../config/geography/countries.json";
import chinaNames from "../../../../../../config/geography/china-administrative/text-aliases.json";
import {
  DEFAULT_TECHNICAL_ALIASES,
  normalizeGeographicName,
  standaloneDistrictScopeTerms,
  queryJobPage,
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
import type { buildChinaRegionFilter } from "../china-regions";
import { queryAtlasPage, type AtlasPageResult } from "../client";
import { emptyComputeSnapshot } from "../compute-protocol";
import { AtlasClientError } from "../client-error";
import type { AtlasDataMode } from "../connection-session";
import { frameAdminRegion, frameSearchMap } from "../map-frame";
import { officeGrades, precisionLabels, type Precision } from "../AtlasPrecisionStrip";
import { createAtlasListingPresenter } from "../presentation";
import { buildAtlasMapCoverage, mapScopeLabels, type MapScope } from "../atlas-map-coverage";
import { type AtlasMapGeometry } from "../prototypes/map-performance";
import type { UserGeolocationFix } from "../prototypes/user-location";
import { filterDatasetCommuteLocations, useAtlasCommuteState } from "../use-atlas-commute-housing";
import type { useAtlasMapReferences } from "../use-atlas-map-references";
import { customTerms, type useAtlasFilterState } from "./useAtlasFilterState";
import { IS_HAPPY_DOM_ENV } from "./AtlasVirtualizedJobRows";

// Global input accepts free text. Expand only whole city names with independently
// usable aliases. Parent-dependent names (e.g. Suzhou) need the domestic hierarchy.
const cityAliases = new Map<string, string[]>();
for (const { name, aliases } of [...chinaNames.provinces, ...chinaNames.cities]) {
  if (!name.endsWith("市")) continue;
  const short = name.slice(0, -1);
  const ambiguous = chinaNames.provinces.some(entry => entry.name !== name && entry.name.startsWith(short));
  const terms = [name, ...(!ambiguous ? [short] : []), ...aliases];
  for (const term of terms) cityAliases.set(normalizeGeographicName(term), terms);
}
const literalCities = new Set(chinaNames.cities.flatMap(city => city.parentRequiredAliases.map(normalizeGeographicName)));

function containsCityTerm(value: string, term: string) {
  if (!/[a-z]/u.test(term)) return value.includes(term);
  // Hangzhou cannot be matched in Changzhou. Do not interpret user input as a pattern.
  for (let i = value.indexOf(term); i >= 0; i = value.indexOf(term, i + 1)) {
    if (!/[a-z]/u.test(value[i - 1] ?? "") && !/[a-z]/u.test(value[i + term.length] ?? "")) return true;
  }
  return false;
}

function cityScope(locations: AtlasDataset["locations"], text: string, administrativeTerms?: string[], includeDisclosedDistricts = false) {
  const literal = normalizeGeographicName(text);
  const aliases = administrativeTerms ?? cityAliases.get(literal);
  if (!aliases && !literalCities.has(literal)) return undefined;
  const terms = aliases?.map(normalizeGeographicName) ?? [literal];
  const unstructuredTerms = administrativeTerms ? terms : [literal];
  return locations.filter(location => {
    // A road in Nanjing named after Shanghai cannot override the disclosed city.
    const city = location.city && normalizeGeographicName(location.city);
    if (city) return terms.some(term => containsCityTerm(city, term));
    // Keep an exact, unambiguous district available to the shared domestic
    // harvest filter. It still checks conflicting places and source ownership.
    if (includeDisclosedDistricts && location.raw) {
      const district = standaloneDistrictScopeTerms(normalizeGeographicName(location.raw));
      if (district?.some(term => terms.includes(term))) return true;
    }
    // Preserve literal searches in unstructured text. The shared query still
    // checks source ownership, multi-office strings and user-confirmed facts.
    return [location.regionId, location.region, location.district, location.raw].some(value => {
      if (!value) return false;
      const field = normalizeGeographicName(value);
      return unstructuredTerms.some(term => containsCityTerm(field, term));
    });
  }).map(location => location.id);
}

function literalFilter(include: string, exclude: string) {
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
  const wanted = customTerms(include).map(normalize);
  const blocked = customTerms(exclude).map(normalize);
  if (!wanted.length && !blocked.length) return undefined;
  return (values: string | readonly string[]) => {
    const fields = typeof values === "string" ? [normalize(values)] : values.map(normalize);
    const contains = (term: string) => fields.some(value => value.includes(term));
    return (!wanted.length || wanted.some(contains)) && !blocked.some(contains);
  };
}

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
  personalJobIds?: string[];
  focusJobIds?: string[];
  nearbySelection: { kind: "company" | "office"; id: string; label: string } | undefined;
  nearbyScope: { jobIds: string[]; locationIds: string[] } | undefined;
  selectedBucketId: string | undefined;
  setSelectedBucketId: (id: string | undefined) => void;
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
    personalJobIds,
    focusJobIds,
    nearbySelection,
    nearbyScope,
    selectedBucketId,
    setSelectedBucketId,
    userLocationFix,
    adminBoundary,
    chinaFilter,
    activeRef,
    mapInteractingRef,
    deferredMapIdleTasksRef,
    runWhenMapIdle,
  } = options;

  const {
    mode: marketMode, mncView, text, country, region, regionText, origin, ownership, source,
    platformFilter, salaryMin, salaryMax, salaryFilter, distanceFilter, maxKm,
    pubFilter, sort: requestedSort, direction, includeUnclassified, pageSize, aiPenetratedOnly,
    employmentSignalFilter, hybridOnly, englishEnvOnly, rndCenterOnly, weekendsOff, littleTravel,
  } = filters;

  const serviceScope = useMemo(() => ({ dataMode, endpoint, token }), [dataMode, endpoint, token]);
  const [legacySortScope, setLegacySortScope] = useState<typeof serviceScope>();
  const compatibleSort = requestedSort === "companies" && legacySortScope === serviceScope;
  const sort = compatibleSort ? "updated" : requestedSort;
  const retryCompanySort = useCallback(() => setLegacySortScope(undefined), []);

  const mode = focusJobIds ? "global" : marketMode;
  const commuteState = useAtlasCommuteState();
  const commuteFilterOrigin = useMemo(
    () =>
      commuteState.activeAnchor?.coordinates ??
      (anchor ? { latitude: anchor.latitude, longitude: anchor.longitude, coordinateSystem: "WGS84" as const } : undefined),
    [commuteState.activeAnchor?.coordinates, anchor],
  );
  const commuteLocationIds = useMemo(() => {
    if (commuteState.lens !== "commute" || commuteState.prefs.maxCommuteMinutes === undefined || !commuteFilterOrigin || !data) {
      return undefined;
    }
    return filterDatasetCommuteLocations(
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

  const { titleInclude, titleExclude, companyInclude, companyExclude, searchMode, workModes, employmentTypes, statuses } = filters.customConditions;
  // Browse snapshots include public names and titles across every page. Keep
  // company aliases separate so an exclusion in any one of them wins.
  const acceptedCompanies = useMemo(() => {
    const matches = literalFilter(companyInclude, companyExclude);
    if (!matches || !data?.companies) return undefined;
    return new Set(data.companies.filter(company => matches(company.names)).map(company => company.id));
  }, [companyInclude, companyExclude, data?.companies]);
  const customJobIds = useMemo(() => {
    const matches = literalFilter(titleInclude, titleExclude);
    if ((!matches && !acceptedCompanies) || !data?.jobs) return undefined;
    return data.jobs.filter(job => (!acceptedCompanies || acceptedCompanies.has(job.companyId))
      && (!matches || matches(job.title.value))).map(job => job.id);
  }, [titleInclude, titleExclude, acceptedCompanies, data?.jobs]);

  const scopedJobIds = useMemo(() => intersectAtlasScopes(
    liveScopeActive ? liveIndexJobIds : undefined,
    nearbySelection ? nearbyScope?.jobIds ?? [] : undefined,
    personalJobIds,
    customJobIds,
  ), [nearbySelection, nearbyScope, liveScopeActive, liveIndexJobIds, personalJobIds, customJobIds]);

  const distancePresetKm = distanceFilter.endsWith("km") ? Number(distanceFilter.slice(0, -2)) : undefined;
  const cityText = mode === "global" ? regionText.trim() : "";
  const cityLocations = useMemo(() => {
    if (!data?.locations) return undefined;
    if (cityText) return cityScope(data.locations, cityText);
    if (mode !== "domestic") return undefined;
    const { selectedProvince, selectedCity, workRegionGroups } = chinaFilter;
    const cityTerms = selectedProvince?.name.endsWith("市") ? workRegionGroups[0]
      : selectedCity && !selectedCity.isGrouping ? workRegionGroups[1] : undefined;
    return cityTerms ? cityScope(data.locations, "", cityTerms, liveScopeActive) : undefined;
  }, [mode, cityText, chinaFilter, data?.locations, liveScopeActive]);
  const distanceLimit = maxKm ? Math.min(Number(maxKm), distancePresetKm ?? Infinity) : distancePresetKm;
  const salaryBand = SalaryBandSchema.safeParse(salaryFilter).data;
  const publicationFilter = PublicationFilterSchema.safeParse(pubFilter).data;

  const query = useMemo<JobQueryInput>(() => {
    // A temporary return from the library must not reset the market or cancel a running harvest.
    if (focusJobIds) return {
      jobIds: focusJobIds, statuses: ["open", "unknown", "closed"],
      market: "global", includeUnknownLocations: true, page: { limit: pageSize }, mapLevel: "location",
    };
    const sourceIds = atlasSourceScope(data?.sources ?? [], source, platformFilter);
    const foreignView = mncView === "china-mnc" || mncView === "remote-apac";
    const conflictingOrigin = foreignView && !isForeignOriginFilter(origin);
    const remoteOnly = mncView === "remote-apac";
    const openOnly = nearbySelection?.kind === "company";
    const conflictingWorkMode = remoteOnly && workModes.length > 0 && !workModes.includes("remote");
    const conflictingStatus = openOnly && statuses.length > 0 && !statuses.includes("open");
    const domestic = mode === "domestic";
    const aliases = cityText && cityAliases.get(normalizeGeographicName(cityText));
    return {
      jobIds: sourceIds?.length === 0 || conflictingOrigin || conflictingWorkMode || conflictingStatus ? [] : scopedJobIds,
      commuteLocationIds,
      locationIds: intersectAtlasScopes(nearbySelection ? nearbyScope?.locationIds ?? [] : undefined, cityLocations),
      statuses: openOnly ? ["open"] : statuses.length ? statuses : undefined,
      employmentTypes,
      search: text.trim() ? { text, mode: searchMode } : undefined,
      keywordLeadsOnly: aiPenetratedOnly && text.trim() ? true : undefined,
      salaryBand,
      publication: publicationFilter,
      market: mncView === "china-mnc" ? "domestic" : mncView === "overseas" ? "overseas" : mncView === "remote-apac" ? "global" : mode === "domestic" ? "domestic" : "global",
      includeUnknownLocations: mncView === "china-mnc" || mncView === "overseas" ? false : mncView === "remote-apac" ? true : mode === "global" || includeUnclassified,
      // Market, work location, controller and remote eligibility are distinct constraints.
      workCountryCodes: domestic ? chinaFilter.workCountryCodes : country ? [country] : [],
      workRegionIds: !domestic && region ? [region] : [],
      workRegionText: aliases ? undefined : cityText || undefined,
      workRegionGroups: domestic ? chinaFilter.workRegionGroups : aliases ? [aliases] : undefined,
      workModes: remoteOnly ? ["remote"] : workModes,
      remoteEligibleRegionGroups: remoteOnly ? ["china-apac"] : undefined,
      workingConditions: weekendsOff || littleTravel
        ? [...(weekendsOff ? ["weekends-off" as const] : []), ...(littleTravel ? ["little-travel" as const] : [])]
        : undefined,
      employmentSignals: employmentSignalFilter ? [employmentSignalFilter] : undefined,
      workArrangementSignals: hybridOnly ? ["hybrid"] : undefined,
      englishSignals: englishEnvOnly ? ["working-env"] : undefined,
      teamRoleSignals: rndCenterOnly ? ["rnd-center"] : undefined,
      controllerJurisdictions: resolveControllerJurisdictions(origin, foreignOrigins),
      ownershipKinds: ownership ? [ownership as "state" | "private" | "unknown" | "joint" | "dispersed"] : [],
      sourceIds,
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
            allowCityEstimate: false,
            includeUnknown: distanceLimit === undefined && distanceFilter !== "exact",
            requireExact: distanceFilter === "exact" || undefined,
          }
        : undefined,
      sort: { field: sort === "distance" && !anchor ? "relevance" : sort, direction },
      mapLevel: "location",
      page: { limit: pageSize },
      // Platform cards stay available as a receipt. The map and paged results
      // apply the same criteria to the confirmed subset and to the full index.
      ...(liveScopeActive && mode === "domestic" ? { disclosedChinaScope: true } : {}),
    };
  }, [
    text, mode, mncView, country, region, cityText, cityLocations, commuteLocationIds, chinaFilter, origin, foreignOrigins, ownership, source, platformFilter,
    data?.sources, salaryMin, salaryMax, salaryBand, publicationFilter, anchor, distanceLimit, distanceFilter,
    sort, direction, includeUnclassified, pageSize, liveScopeActive, scopedJobIds, focusJobIds, nearbySelection, nearbyScope, aiPenetratedOnly,
    employmentSignalFilter, hybridOnly, englishEnvOnly, rndCenterOnly, weekendsOff, littleTravel, searchMode, workModes, statuses, employmentTypes,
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
  const noLiveJobs = liveScopeActive && query.jobIds?.length === 0;
  const mapKey = JSON.stringify({ ...query, sort: undefined, page: undefined });
  const queryIdentity = useMemo(() => ({ queryKey, serviceScope, mapKey }), [queryKey, serviceScope, mapKey]);

  const [rawResult, setResult] = useState<JobQueryResult | null>(null);
  const [resultGeometry, setResultGeometry] = useState<AtlasMapGeometry>();
  const [resultData, setResultData] = useState<AtlasDataset | null>(null);
  const [resultIdentity, setResultIdentity] = useState<typeof queryIdentity | null>(null);
  const [listResultIdentity, setListResultIdentity] = useState<object | null>(null);
  const [queryError, setQueryError] = useState("");
  const [retryRevision, setRetryRevision] = useState(0);
  const retryQuery = useCallback(() => setRetryRevision(previous => previous + 1), []);
  const [querying, setQuerying] = useState(false);
  const [listPage, setListPage] = useState<JobQueryResult | null>(null);
  const [listItems, setListItems] = useState<JobSearchItem[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const paging = useRef<{ key: string; queryId: string; data?: AtlasDataset; options?: QueryOptions }>({ key: "", queryId: "" });
  const queryAbort = useRef<AbortController | null>(null);

  const result = data && resultIdentity === queryIdentity ? rawResult : null;
  // Sort-only retries must not clear a map pick and silently broaden the query.
  const sameMap = resultIdentity?.serviceScope === serviceScope && resultIdentity.mapKey === mapKey && resultData === data;
  const mapResult = sameMap ? rawResult : result;
  const displayedData = result ? resultData : data;
  const presentListing = useMemo(
    () => (displayedData ? createAtlasListingPresenter(displayedData, { now: publicationNow }) : undefined),
    [displayedData, publicationNow],
  );
  const {
    locatedBuckets, mappableJobIds, mappableCoordinateCount, mappableLocationCount, mappableJobCount,
    noPreciseLocationJobCount, cityReferences, cityReferenceJobCount, cityOnlyJobIds, unmappedJobCount, geometryUnchanged,
  } = useMemo(() => buildAtlasMapCoverage(displayedData, mapResult), [displayedData, mapResult]);
  const bucket: MapBucket | null = selectedBucketId ? locatedBuckets.find((entry) => entry.id === selectedBucketId) ?? null : null;
  useEffect(() => {
    if (result && resultData === data && selectedBucketId && !bucket) setSelectedBucketId(undefined);
  }, [result, resultData, data, selectedBucketId, bucket, setSelectedBucketId]);

  const mapFrame = useMemo(() => frameSearchMap([...locatedBuckets, ...cityReferences]), [locatedBuckets, cityReferences]);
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

  // Older services may return a full page without the count. Wait for the
  // debounced primary result before issuing a compatibility read.
  const [legacyLeads, setLegacyLeads] = useState<{ options: QueryOptions; count: number }>();
  const leadBasis = data && resultData === data && query.search?.text && !noLiveJobs ? result : null;
  const leadCount = query.keywordLeadsOnly ? leadBasis?.totalJobs : leadBasis?.keywordLeadCount;
  // queryOptions is recreated on dataset, filter, clock, or map changes,
  // but remains stable across pages and map selections.
  const legacyCount = legacyLeads?.options === queryOptions ? legacyLeads.count : undefined;
  const penetratedCount = leadCount ?? legacyCount ?? 0;
  useEffect(() => {
    if (!data || !leadBasis || leadCount !== undefined || legacyCount !== undefined || querying || queryError) return;
    const abort = new AbortController();
    void queryAtlasPage(data, { ...query, keywordLeadsOnly: true, page: { limit: 1 } }, queryOptions, { signal: abort.signal })
      .then(({ page }) => { if (!abort.signal.aborted) setLegacyLeads({ options: queryOptions, count: page.totalJobs }); })
      .catch(() => { /* The primary page remains usable without optional leads. */ });
    return () => abort.abort();
  }, [data, query, queryOptions, leadBasis, leadCount, legacyCount, querying, queryError]);

  const grades = useMemo(() => officeGrades(locatedBuckets), [locatedBuckets]);
  // Sorting and paging change presentation, not the selected area or precision.
  const selectionKey = JSON.stringify({ ...query, ...(liveScopeActive ? { jobIds: "current-live-scope" } : {}),
    sort: undefined, page: undefined, distance: distanceLimit !== undefined || distanceFilter === "exact" ? query.distance : undefined, aiPenetratedOnly });
  const pickScope = useMemo(() => ({ selectionKey, dataMode, endpoint, token }), [selectionKey, dataMode, endpoint, token]);
  const [precisionPick, setPrecisionPick] = useState<{ scope: typeof pickScope; key: string }>();
  const picked = precisionPick?.scope === pickScope && !bucket ? precisionPick.key : undefined;
  const cityPick = cityReferences.find(entry => entry.id === picked);
  const levelPick = picked && (Object.hasOwn(precisionLabels, picked) || Object.hasOwn(mapScopeLabels, picked))
    ? (picked as Precision | MapScope) : undefined;
  useEffect(() => {
    if (selectedBucketId || (result && resultData === data && picked && !levelPick && !cityPick)) setPrecisionPick(undefined);
  }, [selectedBucketId, result, resultData, data, picked, levelPick, cityPick]);
  const pickPrecision = useCallback((key: string) => {
    setSelectedBucketId(undefined);
    setPrecisionPick(current => !bucket && current?.scope === pickScope && current.key === key ? undefined : { scope: pickScope, key });
  }, [setSelectedBucketId, pickScope, bucket]);
  const gradeIds = useMemo(() => {
    if (!levelPick) return undefined;
    if (levelPick === "located") return [...mappableJobIds];
    if (levelPick === "cityOnly") return [...cityOnlyJobIds];
    if (levelPick === "unresolved" || levelPick === "unmapped") {
      return displayedData?.jobs.filter(job => !mappableJobIds.has(job.id) && (levelPick === "unresolved" || !cityOnlyJobIds.has(job.id))).map(job => job.id);
    }
    return [...grades].filter(([, grade]) => grade === levelPick).map(([id]) => id);
  }, [grades, displayedData, levelPick, mappableJobIds, cityOnlyJobIds]);
  const selectedIdsKey = JSON.stringify(bucket?.jobIds ?? cityPick?.jobIds ?? gradeIds ?? null);
  const effectiveSelectedJobIds = useMemo(() => JSON.parse(selectedIdsKey) as string[] | null, [selectedIdsKey]) ?? undefined;
  const selectedLocationsKey = JSON.stringify(bucket?.locationIds ?? cityPick?.locationIds ?? null);
  const selectedLocationIds = useMemo(() => JSON.parse(selectedLocationsKey) as string[] | null, [selectedLocationsKey]) ?? undefined;
  const listIdentity = useMemo(() => ({ queryIdentity, selectedIdsKey, selectedLocationsKey, bucketId: bucket?.id }),
    [queryIdentity, selectedIdsKey, selectedLocationsKey, bucket?.id]);
  const currentList = listResultIdentity === listIdentity && resultData === data ? listPage : null;
  const distanceJobCount = currentList
    ? anchor && query.distance ? currentList.totalJobs - currentList.unknownDistanceCount
      : currentList.officeCoverage?.distanceJobs ?? (effectiveSelectedJobIds
        ? effectiveSelectedJobIds.filter(id => mappableJobIds.has(id)).length : mappableJobCount)
    : 0;
  const { setSort, setDirection } = filters;
  useEffect(() => {
    if (focusJobIds || querying || sort !== "distance" || !currentList || queryError) return;
    if (!anchor || !distanceJobCount) {
      setSort("relevance");
      setDirection("desc");
    }
  }, [anchor, currentList, focusJobIds, distanceJobCount, querying, queryError, setSort, setDirection, sort]);

  const customText = JSON.stringify([titleInclude, titleExclude, companyInclude, companyExclude]);
  const prevTypedInputsRef = useRef({ text, regionText, salaryMin, salaryMax, maxKm, customText });
  useEffect(() => {
    const typedChanged =
      prevTypedInputsRef.current.text !== text ||
      prevTypedInputsRef.current.customText !== customText ||
      prevTypedInputsRef.current.regionText !== regionText ||
      prevTypedInputsRef.current.salaryMin !== salaryMin ||
      prevTypedInputsRef.current.salaryMax !== salaryMax ||
      prevTypedInputsRef.current.maxKm !== maxKm;
    prevTypedInputsRef.current = { text, regionText, salaryMin, salaryMax, maxKm, customText };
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
    const listKey = `${queryKey}|${listIdentity.bucketId ?? ""}|${selectedIdsKey}|${selectedLocationsKey}|${aiPenetratedOnly ? "penetrated" : "all"}|${dataMode}`;
    if (paging.current.key !== listKey) {
      paging.current = { key: listKey, queryId: "" };
      if (pageIndex !== 0) { setPageIndex(0); setQuerying(false); return; }
    }
    if (!data) { setQueryError(""); setResult(null); setListPage(null); setListItems([]); setQuerying(false); return; }
    const cursor = pageIndex > 0 && paging.current.queryId && paging.current.data === data && paging.current.options === queryOptions
      ? `${paging.current.queryId}:${pageIndex * pageSize}`
      : undefined;
    setQuerying(true);
    setQueryError("");
    const timer = setTimeout(() => {
      // An explicitly empty run cannot match historical jobs. Use the same
      // query semantics locally, without waiting on the full index or worker.
      const page: Promise<AtlasPageResult> = noLiveJobs
        ? queryJobPage(emptyComputeSnapshot({ schemaVersion: data.schemaVersion, revision: data.revision }),
          query, { ...queryOptions, mapReferences: undefined }, { signal: abort.signal, pageIndex: 0 })
        : queryAtlasPage(data, query, queryOptions, { signal: abort.signal, ...(cursor ? { cursor } : { pageIndex }), selectedJobIds: effectiveSelectedJobIds, selectedLocationIds });
      void page.then(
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
          if (error instanceof AtlasClientError && error.code === "query-rejected" && sort === "companies") {
            // Retry just once with a supported sort. The scope resets on a service
            // switch, and the user can retry the original sort without a reload.
            setLegacySortScope(serviceScope);
            return;
          }
          const stale = error instanceof Error && error.message.includes("请从第一页");
          if (stale && pageIndex !== 0) { paging.current.queryId = ""; setPageIndex(0); setQuerying(false); return; }
          if (!(error instanceof AtlasClientError && error.code === "stale-snapshot")) {
            // A failed page must not erase the buckets which define the
            // selection, otherwise the next render silently queries a new scope.
            setListResultIdentity(null);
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
    data, dataMode, query, queryKey, queryIdentity, listIdentity, queryOptions, selectedIdsKey, serviceScope, sort,
    pageIndex, pageSize, selectionKey, effectiveSelectedJobIds, selectedLocationsKey, selectedLocationIds, retryRevision,
    aiPenetratedOnly, hasBaselinePreview, noLiveJobs,
    runWhenMapIdle, text, regionText, salaryMin, salaryMax, maxKm, customText, activeRef, deferredMapIdleTasksRef, mapInteractingRef,
  ]);

  const [suggestions, setSuggestions] = useState<{
    basis: JobQueryResult;
    counts: { domestic: number; global: number };
  }>();
  const broaderCounts = suggestions && suggestions.basis === result && resultData === data && !querying && !queryError
    ? suggestions.counts : null;
  useEffect(() => {
    const hasArea = !!(query.workCountryCodes?.length || query.workRegionIds?.length || query.workRegionText || query.workRegionGroups?.length);
    const offerDomestic = hasArea && mncView !== "remote-apac" && mncView !== "overseas";
    const offerGlobal = (hasArea || mode === "domestic") && mncView !== "china-mnc" && mncView !== "overseas";
    if (querying || queryError || !data || data !== resultData || !result || result.totalJobs > 0 || focusJobIds || noLiveJobs
      || (!offerDomestic && !offerGlobal)) {
      setSuggestions(undefined);
      return;
    }
    const abort = new AbortController();
    // Match expandWorkRegion: remove administrative filters and the city guard,
    // retaining all other constraints, including the nearby office selection.
    const count = async (market: "domestic" | "global") => {
      const expanded: JobQueryInput = {
        ...query, market, page: { limit: 1 },
        includeUnknownLocations: market === "global" || (mncView !== "china-mnc" && includeUnclassified),
        workCountryCodes: [], workRegionIds: [], workRegionText: undefined, workRegionGroups: undefined,
        locationIds: nearbySelection ? nearbyScope?.locationIds ?? [] : undefined,
        disclosedChinaScope: liveScopeActive && market === "domestic" ? true : undefined,
      };
      return (await queryAtlasPage(data, expanded, queryOptions, { signal: abort.signal })).summary.totalJobs;
    };
    void Promise.all([
      offerDomestic ? count("domestic") : 0,
      offerGlobal ? count("global") : 0,
    ]).then(([domestic, global]) => {
      if (!abort.signal.aborted) setSuggestions({ basis: result, counts: { domestic, global } });
    }, () => { if (!abort.signal.aborted) setSuggestions(undefined); });
    return () => abort.abort();
  }, [querying, queryError, data, resultData, result, query, queryOptions, focusJobIds, mode, mncView,
    includeUnclassified, liveScopeActive, nearbySelection, nearbyScope, noLiveJobs]);

  return {
    commuteState,
    query,
    queryOptions,
    queryIdentity,
    rawResult,
    result,
    resultGeometry: geometryUnchanged ? resultGeometry : undefined,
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
    cityOnlyJobCount: cityOnlyJobIds.size,
    unmappedJobCount,
    distanceJobCount,
    displayFrame,
    penetratedCount,
    grades,
    precisionPick,
    setPrecisionPick,
    cityPick,
    levelPick,
    pickPrecision,
    effectiveSelectedJobIds,
    selectedLocationIds,
    listIdentity,
    listResultIdentity,
    listPage,
    listItems,
    pageIndex,
    setPageIndex,
    querying,
    queryError,
    retryQuery,
    compatibleSort,
    retryCompanySort,
    selectionKey,
    broaderCounts,
  };
}
