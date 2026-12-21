import { captureOfficeScope, needsOfficeLookup, type OfficeScope } from "../office-scope";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import type {
  AtlasDataset,
  GeocodingCandidate,
  GeocodingResult,
  JobLocation,
  JobQuery,
  JobQueryInput,
  JobQueryResult,
  JobSearchItem,
  MapBucket,
  QueryOptions,
} from "@better-me/opportunities";
import type { OpportunitySeed } from "../../OpportunityWorkspace";
import { buildAtlasCityCandidateQuery } from "../city-candidate-query";
import { buildAtlasJobAction, queryAtlasPage, type AtlasJobAction } from "../client";
import type { AtlasDataMode } from "../connection-session";
import { getDatasetIndex } from "../dataset-index";
import { localOpportunityId } from "../local-opportunities";
import { selectHarvestIndexJobIds } from "../harvest-scope";

type ScopedLiveCardItem = Parameters<typeof selectHarvestIndexJobIds>[1][number];
import { createJobMapFocus, type AtlasMapFocus } from "../map-focus";
import type { NearbyCompanyHit, UserGeolocationFix } from "../prototypes/user-location";
import { createAtlasSourceClient } from "../service-client";
import { useAtlasCommuteHousing, type useAtlasCommuteState } from "../use-atlas-commute-housing";
import { intersectAtlasScopes, resolveAtlasReading } from "../atlas-journey";
import { useAtlasJobEvidence } from "../use-atlas-job-evidence";
import type { useAtlasMapReferences } from "../use-atlas-map-references";
import { useAtlasNearbyRadarController } from "./useAtlasNearbyRadarController";

export interface UseAtlasSelectionAndRadarOptions {
  active: boolean;
  locale: "zh" | "en";
  connected: boolean;
  dataMode: AtlasDataMode;
  endpoint: string;
  token: string;
  liveData: AtlasDataset | null;
  data: AtlasDataset | null;
  displayedData: AtlasDataset | null;
  resultData: AtlasDataset | null;
  rawResult: JobQueryResult | null;
  result: JobQueryResult | null;
  listPage: JobQueryResult | null;
  listItems: JobSearchItem[];
  listIdentity: object;
  listResultIdentity: object | null;
  selectionKey: string;
  effectiveSelectedJobIds: string[] | undefined;
  selectedLocationIds: string[] | undefined;
  query: JobQueryInput;
  queryOptions: QueryOptions;
  queryIdentity: object;
  locatedBuckets: MapBucket[];
  mappableJobIds: ReadonlySet<string>;
  mappableJobCount: number;
  noPreciseLocationJobCount: number;
  liveIndexJobIds: string[];
  scopedMatchingCards: ScopedLiveCardItem[] | undefined;
  showingLiveRun: boolean;
  sourceSearching: boolean;
  querying: boolean;
  showLiveCardList: boolean;
  focusing: boolean;
  distanceJobCount: number;
  radarSession: object;
  radarAnchor: QueryOptions["anchor"];
  setRadarAnchor: (value: QueryOptions["anchor"]) => void;
  anchor: QueryOptions["anchor"];
  setAnchor: (val: QueryOptions["anchor"]) => void;
  setLatitude: Dispatch<SetStateAction<string>>;
  setLongitude: Dispatch<SetStateAction<string>>;
  setSort: Dispatch<SetStateAction<JobQuery["sort"]["field"]>>;
  setDirection: Dispatch<SetStateAction<"asc" | "desc">>;
  setRotating: Dispatch<SetStateAction<boolean>>;
  setBucket: (bucket: MapBucket | null) => void;
  setPreferLiveResults: Dispatch<SetStateAction<boolean>>;
  setCommandSection: Dispatch<SetStateAction<"filters" | "platforms" | "status" | null>>;
  setSourceSearchMessage: Dispatch<SetStateAction<string>>;
  setSourceSearchError: Dispatch<SetStateAction<string>>;
  clearNarrowRoleFilters: (keyword: string) => void;
  searchSourceJobs: (companyName?: string) => Promise<void>;
  onSaveOpportunity: (seed: OpportunitySeed & { opportunityId?: string }) => void;
  onAnalyze: (item: AtlasJobAction) => void;
  commuteState: ReturnType<typeof useAtlasCommuteState>;
  mapReferences: ReturnType<typeof useAtlasMapReferences>;
  locationAbort: MutableRefObject<AbortController | null>;
  sceneRef: RefObject<HTMLDivElement | null>;
  workspaceRef: RefObject<HTMLElement | null>;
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

export function useAtlasSelectionAndRadar(options: UseAtlasSelectionAndRadarOptions) {
  const {
    active, locale, connected, dataMode, endpoint, token, liveData, data, displayedData,
    resultData, rawResult, result, listPage, listItems, listIdentity, listResultIdentity,
    selectionKey, effectiveSelectedJobIds, selectedLocationIds, query, queryOptions, queryIdentity, locatedBuckets,
    mappableJobCount, noPreciseLocationJobCount, liveIndexJobIds, scopedMatchingCards,
    showingLiveRun, sourceSearching, querying, showLiveCardList, anchor, setAnchor, setLatitude,
    setLongitude, setSort, setDirection, setRotating, setBucket, setPreferLiveResults,
    setCommandSection, setSourceSearchMessage, setSourceSearchError, clearNarrowRoleFilters,
    searchSourceJobs, onSaveOpportunity, onAnalyze, commuteState, mapReferences, locationAbort,
    sceneRef, workspaceRef, userLocationFix, setUserLocationFix, nearbySelection, setNearbySelection,
    nearbyRawCompanies, setNearbyRawCompanies, nearbyRadiusMeters, setNearbyRadiusMeters,
    scannedViewportCenter, setScannedViewportCenter,
  } = options;

  const [readingRevision, setReadingRevision] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  const [recheckedSelection, setRecheckedSelection] = useState<{ data: AtlasDataset; identity: object; item: JobSearchItem }>();
  const [locationReview, setLocationReview] = useState<{ jobId: string; location: JobLocation }>();
  const [officeReview, setOfficeReview] = useState<{ jobId: string; location: JobLocation }>();
  const [detailReviewJobId, setDetailReviewJobId] = useState("");
  const [enrichmentScope, setEnrichmentScope] = useState<OfficeScope | null>(null);
  const [locationChoices, setLocationChoices] = useState<string>();
  const [locationSearch, setLocationSearch] = useState<{ jobId: string; locationId: string; result?: GeocodingResult; loading: boolean; error?: string }>();
  const [focus, setFocus] = useState<AtlasMapFocus>();
  const [officeFocusRequest, setOfficeFocusRequest] = useState<{ id: string; jobId: string; locationId: string; snapshot: AtlasDataset; selectionKey: string; endpoint: string; token: string }>();
  const officeFocusAbort = useRef<AbortController | null>(null);
  const officeFocusApplied = useRef<string | undefined>(undefined);
  const recoveredOfficeSelection = useRef<{ data: AtlasDataset; selectionKey: string; jobId: string } | undefined>(undefined);
  const selectedCard = useRef<JobSearchItem | undefined>(undefined);
  const selectedCardLocations = useRef<string | undefined>(undefined);
  const locationSelectionKey = JSON.stringify(selectedLocationIds ?? null);
  const mapActivationAbort = useRef<{ controller: AbortController; bucketJobId?: string } | null>(null);
  const liveAddressAbort = useRef<AbortController | null>(null);
  const [liveAddressLoading, setLiveAddressLoading] = useState(false);
  const [liveAddressError, setLiveAddressError] = useState("");

  const cancelOfficeFocus = useCallback(() => {
    officeFocusAbort.current?.abort();
    officeFocusAbort.current = null;
    setOfficeFocusRequest(undefined);
    recoveredOfficeSelection.current = undefined;
  }, []);

  const cancelMapActivation = useCallback(() => {
    mapActivationAbort.current?.controller.abort();
    mapActivationAbort.current = null;
  }, []);
  useLayoutEffect(() => cancelMapActivation, [active, connected, endpoint, token, dataMode, data, selectionKey, queryIdentity, cancelMapActivation]);
  useLayoutEffect(() => {
    // Picking a point also narrows the list to that bucket in the same click.
    const pending = mapActivationAbort.current;
    if (!pending) return;
    if (!pending.bucketJobId || !effectiveSelectedJobIds?.includes(pending.bucketJobId)) cancelMapActivation();
  }, [listIdentity, effectiveSelectedJobIds, cancelMapActivation]);

  useEffect(() => () => {
    officeFocusAbort.current?.abort();
    locationAbort.current?.abort();
  }, [locationAbort]);

  useEffect(() => { setDetailReviewJobId(""); setEnrichmentScope(null); }, [endpoint, token, dataMode, active, connected, selectionKey, listIdentity]);
  useEffect(() => { setLocationReview(undefined); }, [selectedId, endpoint, token]);
  useEffect(() => {
    cancelOfficeFocus();
    setOfficeReview(undefined);
    setLocationChoices(undefined);
    setBucket(null);
    setSelectedId("");
    setFocus(undefined);
    locationAbort.current?.abort();
    locationAbort.current = null;
    setLocationSearch(undefined);
  }, [selectionKey, dataMode, setBucket, cancelOfficeFocus, locationAbort]);
  useEffect(() => { if (!active) { cancelOfficeFocus(); setOfficeReview(undefined); setLocationChoices(undefined); } }, [active, cancelOfficeFocus]);
  useEffect(() => { cancelOfficeFocus(); }, [endpoint, token, cancelOfficeFocus]);
  useEffect(() => {
    setBucket(null);
    setNearbySelection(undefined);
    recoveredOfficeSelection.current = undefined;
    selectedCard.current = undefined;
    setSelectedId("");
    setLocationReview(undefined);
    setOfficeReview(undefined);
    setLocationChoices(undefined);
    setFocus(undefined);
    locationAbort.current?.abort();
    locationAbort.current = null;
    setLocationSearch(undefined);
  }, [dataMode, endpoint, token, setBucket, setNearbySelection, locationAbort]);
  useEffect(() => {
    setLocationReview(undefined);
    setOfficeReview(undefined);
    setLocationChoices(undefined);
    locationAbort.current?.abort();
    locationAbort.current = null;
    setLocationSearch(undefined);
  }, [data, locationAbort]);
  useEffect(() => {
    setFocus((current) => (current?.positionBasis === "city-reference" ? undefined : current));
    // City references are disposable. Keep the job ID and recheck it against the
    // current result when returning from the Agent or refreshing a projection.
    if (selectedCard.current?.mapReferences?.length && recoveredOfficeSelection.current?.data !== data) {
      selectedCard.current = undefined;
      setRecheckedSelection(undefined);
      setLocationReview(undefined);
    }
  }, [mapReferences.result, data]);

  const matchingPageItems = result && listResultIdentity === listIdentity ? listItems : [];
  const visibleItems = showLiveCardList ? [] : matchingPageItems;
  const unlocatedPageItems = matchingPageItems.filter((item) => item.job.workMode !== "remote" && item.locations.some(needsOfficeLookup));

  // Only the captured page or the filtered harvest may enter a continuous batch.
  const enrichmentBatchJobIds = enrichmentScope?.map(row => row.jobId);
  const currentLiveResult = active && connected && dataMode === "live" && data !== null && data === liveData && resultData === data;
  const addressCoverage = showingLiveRun && !sourceSearching && !querying && result && resultData === data
    ? { indexedJobs: result.totalJobs, mappableJobs: mappableJobCount }
    : undefined;
  const partialOfficeCoverage = useMemo(() => {
    if (!currentLiveResult || !showingLiveRun || !data) return false;
    const index = getDatasetIndex(data);
    const jobs = index.getJobs(), locations = index.getLocations();
    return liveIndexJobIds.some(id => {
      const job = jobs.get(id);
      return job && job.workMode !== "remote" && job.locationIds.length > 1 && job.locationIds.some(locationId => {
        const location = locations.get(locationId);
        return location && needsOfficeLookup(location);
      });
    });
  }, [currentLiveResult, showingLiveRun, data, liveIndexJobIds]);
  const canReviewLiveAddresses = currentLiveResult && Boolean(addressCoverage && (noPreciseLocationJobCount > 0 || unlocatedPageItems.length || partialOfficeCoverage));
  useLayoutEffect(() => {
    setLiveAddressError("");
    setLiveAddressLoading(false);
    return () => {
      liveAddressAbort.current?.abort();
      liveAddressAbort.current = null;
    };
  }, [data, listIdentity, queryIdentity, showingLiveRun, sourceSearching, currentLiveResult]);

  function openAddressEnrichment(targets: OfficeScope) {
    cancelMapActivation();
    cancelOfficeFocus();
    setCommandSection(null);
    setDetailReviewJobId("");
    setEnrichmentScope(targets.slice(0, 200));
  }
  async function beginLiveAddressEnrichment() {
    if (!data || !canReviewLiveAddresses || liveAddressAbort.current) return;
    const jobIds = intersectAtlasScopes(liveIndexJobIds, query.jobIds, effectiveSelectedJobIds);
    if (!jobIds?.length) {
      setLiveAddressError("本轮当前范围没有可补全的岗位。");
      return;
    }
    cancelMapActivation();
    const abort = new AbortController();
    liveAddressAbort.current = abort;
    setLiveAddressLoading(true);
    setLiveAddressError("");
    try {
      const locationIds = intersectAtlasScopes(query.locationIds, selectedLocationIds, data.locations.filter(needsOfficeLookup).map(l => l.id));
      const { page } = await queryAtlasPage(data, { ...query, jobIds, locationIds, page: { limit: 200 } }, queryOptions, { signal: abort.signal });
      if (abort.signal.aborted || liveAddressAbort.current !== abort) return;
      const requested = new Set(jobIds);
      const eligible = captureOfficeScope(page.items.filter(item => requested.has(item.job.id)), false);
      if (!eligible.length) {
        setLiveAddressError("本轮当前范围没有可补全的岗位。");
        return;
      }
      openAddressEnrichment(eligible);
    } catch {
      if (!abort.signal.aborted) setLiveAddressError("暂时无法读取本轮待补全岗位，请重新读取岗位索引后再试。");
    } finally {
      if (liveAddressAbort.current === abort) {
        liveAddressAbort.current = null;
        setLiveAddressLoading(false);
      }
    }
  }
  function openPageAddressReview(includeLocated: boolean) {
    if (!currentLiveResult) return;
    liveAddressAbort.current?.abort();
    const candidates = includeLocated ? matchingPageItems.filter(item => item.job.workMode !== "remote") : unlocatedPageItems;
    const jobIds = intersectAtlasScopes(candidates.map(item => item.job.id), query.jobIds, effectiveSelectedJobIds, showingLiveRun ? liveIndexJobIds : undefined) ?? [];
    const requested = new Set(jobIds);
    const targets = captureOfficeScope(candidates.filter(item => requested.has(item.job.id)), includeLocated);
    if (!targets.length) {
      setSourceSearchMessage("当前页岗位已有来源坐标，或尚未完成列表读取；没有可补全的岗位。");
      return;
    }
    openAddressEnrichment(targets);
  }
  const beginAddressEnrichment = () => openPageAddressReview(false);
  const beginAddressReview = () => openPageAddressReview(true);

  const selectedRow = result && listPage?.totalJobs !== 0 && listResultIdentity === listIdentity
    ? visibleItems.find((item) => item.job.id === selectedId)
      ?? (recheckedSelection?.data === data && recheckedSelection.identity === listIdentity && recheckedSelection.item.job.id === selectedId ? recheckedSelection.item : undefined)
      ?? (selectedCardLocations.current === locationSelectionKey && selectedCard.current?.job.id === selectedId && data && getDatasetIndex(data).getJobs().has(selectedId) ? selectedCard.current : undefined)
    : undefined;
  const evidence = useAtlasJobEvidence(displayedData ?? data, active ? selectedRow?.job.id : undefined);
  const reading = selectedRow && evidence.detailData && !evidence.loading && !evidence.error
    ? resolveAtlasReading(selectedRow, evidence.detailData) : undefined;
  const selected = reading ?? selectedRow;
  const selectedEvidence = selectedRow && !evidence.loading && !evidence.error && (!reading || resultData !== data)
    ? { ...evidence, error: "岗位信息已更新，请等待同步完成后重新核对。" } : evidence;

  useEffect(() => {
    const request = officeFocusRequest;
    if (!request) return;
    if (!active || !connected || dataMode !== "live" || data !== request.snapshot || selectionKey !== request.selectionKey || endpoint !== request.endpoint || token !== request.token) {
      cancelOfficeFocus();
      return;
    }
    const abort = new AbortController();
    officeFocusAbort.current = abort;
    void queryAtlasPage(data, { ...query, page: { limit: 1 } }, queryOptions, { signal: abort.signal, selectedJobIds: [request.jobId], selectedLocationIds }).then(
      (next) => {
        if (abort.signal.aborted) return;
        const item = next.page.items.find((value) => value.job.id === request.jobId);
        if (!item) { cancelOfficeFocus(); selectedCard.current = undefined; setSelectedId(""); setFocus(undefined); return; }
        recoveredOfficeSelection.current = { data, selectionKey, jobId: item.job.id };
        selectedCardLocations.current = locationSelectionKey;
        selectedCard.current = item;
        setSelectedId(item.job.id);
        if (officeFocusApplied.current === request.id) return;
        officeFocusApplied.current = request.id;
        const target = createJobMapFocus(item, crypto.randomUUID(), { locationId: request.locationId });
        if (target) { setFocus({ ...target, viewportOffset: [0, 0] }); setRotating(false); }
      },
      (error: unknown) => {
        if (!abort.signal.aborted) { cancelOfficeFocus(); setSourceSearchError(error instanceof Error ? error.message : "无法重新核对已保存岗位，请重新读取索引。"); }
      },
    );
    return () => abort.abort();
  }, [officeFocusRequest, active, connected, dataMode, data, selectionKey, endpoint, token, query, queryOptions, selectedLocationIds, locationSelectionKey, cancelOfficeFocus, setRotating, setSourceSearchError]);

  useEffect(() => {
    if (!active || !data || resultData !== data || listResultIdentity !== listIdentity || !rawResult || !selectedId || listItems.some((item) => item.job.id === selectedId)) return;
    const abort = new AbortController();
    const discard = () => {
      selectedCard.current = undefined;
      setSelectedId("");
      setRecheckedSelection(undefined);
      setLocationReview(undefined);
      setOfficeReview(undefined);
      setLocationChoices(undefined);
      setFocus(undefined);
      locationAbort.current?.abort();
      locationAbort.current = null;
      setLocationSearch(undefined);
    };
    if (listPage?.totalJobs === 0 || (effectiveSelectedJobIds && !effectiveSelectedJobIds.includes(selectedId))) { discard(); return; }
    const recovered = recoveredOfficeSelection.current;
    if (recovered?.data === data && recovered.selectionKey === selectionKey && recovered.jobId === selectedId && selectedCardLocations.current === locationSelectionKey) return;
    if (recheckedSelection?.data === data && recheckedSelection.identity === listIdentity && recheckedSelection.item.job.id === selectedId) return;
    void queryAtlasPage(data, { ...query, page: { limit: 1 } }, queryOptions, { selectedJobIds: [selectedId], selectedLocationIds, signal: abort.signal }).then(
      (next) => {
        if (abort.signal.aborted) return;
        const item = next.page.items.find((value) => value.job.id === selectedId);
        if (!item) { discard(); return; }
        selectedCardLocations.current = locationSelectionKey;
        selectedCard.current = item;
        setRecheckedSelection({ data, identity: listIdentity, item });
      },
      () => { if (!abort.signal.aborted) discard(); },
    );
    return () => abort.abort();
  }, [active, data, resultData, rawResult, listPage, listResultIdentity, listIdentity, selectedId, listItems, selectionKey, effectiveSelectedJobIds, selectedLocationIds, locationSelectionKey, query, queryOptions, recheckedSelection, locationAbort]);

  function openJob(item: JobSearchItem) {
    cancelMapActivation();
    liveAddressAbort.current?.abort();
    setReadingRevision((revision) => revision + 1);
    setDetailReviewJobId("");
    setEnrichmentScope(null);
    if (selectedId !== item.job.id) {
      cancelOfficeFocus();
      locationAbort.current?.abort();
      locationAbort.current = null;
      setLocationSearch(undefined);
      setOfficeReview(undefined);
      setLocationChoices(undefined);
    }
    selectedCardLocations.current = locationSelectionKey;
    selectedCard.current = item;
    setSelectedId(item.job.id);
  }
  function activateOffPage(ids: string[], source: "map" | "card", locations = selectedLocationIds) {
    if (!active || !data || !ids.length) return;
    cancelOfficeFocus();
    liveAddressAbort.current?.abort();
    const controller = new AbortController();
    mapActivationAbort.current = { controller, bucketJobId: source === "map" ? ids[0] : undefined };
    const isCurrent = () => !controller.signal.aborted && mapActivationAbort.current?.controller === controller;
    void queryAtlasPage(data, { ...query, page: { limit: 1 } }, queryOptions, { signal: controller.signal, selectedJobIds: ids, selectedLocationIds: locations })
      .then(({ page }) => {
        if (!isCurrent()) return;
        const item = page.items.find(entry => ids.includes(entry.job.id));
        mapActivationAbort.current = null;
        if (item) {
          openJob(item);
          selectedCardLocations.current = JSON.stringify(locations ?? null);
        }
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
        mapActivationAbort.current = null;
        if (source === "card") setSourceSearchMessage("关联岗位尚未完成索引核对，请稍后重试；未改写岗位或地址。");
        else setSourceSearchError(error instanceof Error ? error.message : "无法打开该办公地址对应的岗位。");
      });
  }
  function openIndexedLiveCard(url: string) {
    cancelMapActivation();
    if (!active || !connected || dataMode !== "live" || !data || data !== liveData) return;
    const card = scopedMatchingCards?.find(entry => entry.card.url === url);
    if (card) activateOffPage(selectHarvestIndexJobIds(data, [card]), "card");
  }
  function activateMapBucketImpl(next: MapBucket) {
    cancelMapActivation();
    const target = locatedBuckets.find((current) => current.id === next.id);
    const jobId = target?.jobIds[0];
    if (!active || !jobId || !data || !target) return;
    const current = resultData === data ? listItems.find(item => item.job.id === jobId
      && item.locations.length && item.locations.every(location => target.locationIds.includes(location.id))) : undefined;
    if (current) {
      openJob(current);
      selectedCardLocations.current = JSON.stringify(target.locationIds);
    } else activateOffPage([jobId], "map", target.locationIds);
  }
  const activateMapBucketRef = useRef(activateMapBucketImpl);
  activateMapBucketRef.current = activateMapBucketImpl;
  const activateMapBucket = useCallback((next: MapBucket) => activateMapBucketRef.current(next), []);
  function closeJob() {
    cancelMapActivation();
    liveAddressAbort.current?.abort();
    cancelOfficeFocus();
    locationAbort.current?.abort();
    locationAbort.current = null;
    setLocationSearch(undefined);
    setOfficeReview(undefined);
    setLocationChoices(undefined);
    setSelectedId("");
    setFocus(undefined);
  }
  function flyToJob(target: AtlasMapFocus) {
    setFocus({ ...target, viewportOffset: [0, 0] });
    setRotating(false);
    const element = sceneRef.current;
    const bounds = element?.getBoundingClientRect();
    const scrollport = workspaceRef.current?.getBoundingClientRect();
    const visibleTop = Math.max(0, scrollport?.top ?? 0);
    const visibleLeft = Math.max(0, scrollport?.left ?? 0);
    const visibleBottom = Math.min(window.innerHeight, scrollport?.bottom ?? window.innerHeight);
    const visibleRight = Math.min(window.innerWidth, scrollport?.right ?? window.innerWidth);
    const visible = bounds && visibleBottom > visibleTop && visibleRight > visibleLeft
      && bounds.bottom > visibleTop && bounds.top < visibleBottom && bounds.right > visibleLeft && bounds.left < visibleRight;
    if (element && !visible) {
      element.scrollIntoView({ block: "center", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }
  }

  function handleFocusCommuteCoordinate(target: AtlasMapFocus, job?: JobSearchItem) {
    if (job) {
      openJob(job);
      cancelOfficeFocus();
      locationAbort.current?.abort();
      locationAbort.current = null;
      setLocationSearch(undefined);
      setLocationChoices(undefined);
      setOfficeReview(undefined);
      flyToJob(target);
      return;
    }
    setFocus({ ...target, requestId: crypto.randomUUID(), viewportOffset: [0, 0] });
    setRotating(false);
  }

  const commuteHousing = useAtlasCommuteHousing({
    state: commuteState,
    active,
    locale,
    anchor,
    setAnchor,
    setLatitude,
    setLongitude,
    visibleItems,
    selectedJob: selected,
    focusedOffice: focus?.jobId === selected?.job.id ? focus : undefined,
    data,
    onFocusCoordinate: handleFocusCommuteCoordinate,
  });

  async function locateJob(item: JobSearchItem, locationId?: string) {
    openJob(item);
    const choices = item.job.workMode === "remote" ? [] : item.locations.filter((location) => location.kind === "office");
    if (!locationId && choices.length > 1) {
      locationAbort.current?.abort();
      setLocationSearch(undefined);
      setFocus(undefined);
      setLocationChoices(item.job.id);
      return;
    }
    setLocationChoices(undefined);
    const direct = createJobMapFocus(item, crypto.randomUUID(), { locationId: locationId ?? choices[0]?.id });
    const location = choices.find((entry) => !locationId || entry.id === locationId);
    if (direct && (direct.precision === "address" || direct.precision === "manual")) {
      locationAbort.current?.abort();
      setLocationSearch(undefined);
      flyToJob(direct);
      return;
    }
    if (currentLiveResult && location?.streetAddress) {
      locationAbort.current?.abort();
      setLocationSearch(undefined);
      setFocus(undefined);
      setOfficeReview({ jobId: item.job.id, location });
      return;
    }
    if (direct) { locationAbort.current?.abort(); setLocationSearch(undefined); flyToJob(direct); return; }
    if (!location) {
      locationAbort.current?.abort();
      setFocus(undefined);
      setLocationSearch({ jobId: item.job.id, locationId: locationId ?? "", loading: false, error: "该岗位未披露可确认的办公地点，不能将远程资格或未知地点标成办公地址。" });
      return;
    }
    if (!currentLiveResult) {
      setLocationSearch({ jobId: item.job.id, locationId: location.id, loading: false, error: "来源只有地点原文。可打开原文核对，或切换到已连接的岗位索引查询城市候选。" });
      return;
    }
    locationAbort.current?.abort();
    const abort = new AbortController();
    locationAbort.current = abort;
    setLocationSearch({ jobId: item.job.id, locationId: location.id, loading: true });
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      const geocoded = await createAtlasSourceClient(endpoint, token).geocodeCandidates(buildAtlasCityCandidateQuery(location), { signal: abort.signal });
      if (locationAbort.current !== abort || abort.signal.aborted) return;
      setLocationSearch({ jobId: item.job.id, locationId: location.id, loading: false, result: geocoded });
    } catch (error) {
      if (locationAbort.current === abort) {
        setLocationSearch({ jobId: item.job.id, locationId: location.id, loading: false, error: abort.signal.aborted ? "城市查询已取消或超时，可重试。" : error instanceof Error ? error.message : "城市候选暂不可用。" });
      }
    } finally { clearTimeout(timer); }
  }
  function chooseLocationCandidate(candidate: GeocodingCandidate) {
    if (!selected || locationSearch?.jobId !== selected.job.id || !locationSearch.result?.candidates.some((entry) => entry.id === candidate.id)) return;
    const target = createJobMapFocus(selected, crypto.randomUUID(), { locationId: locationSearch.locationId, cityCandidate: { locationId: locationSearch.locationId, candidate } });
    if (target) flyToJob(target);
  }
  function routeJob(item: JobSearchItem, analyze: boolean) {
    if (dataMode === "demo") return;
    if (!data || resultData !== data || !getDatasetIndex(data).getJobs().has(item.job.id)) return;
    if (selectedEvidence.loading || selectedEvidence.error || !selectedEvidence.data) return;
    if (!reading || reading.job.id !== item.job.id) return;
    const input = buildAtlasJobAction(selectedEvidence.detailData ?? selectedEvidence.data, reading);
    const opportunityId = dataMode === "local" ? localOpportunityId(data, item.job.id) : undefined;
    if (dataMode === "local" && !opportunityId) {
      setSourceSearchError("本机岗位来源已变化，请重新读取机会库。");
      return;
    }
    if (analyze) onAnalyze({ ...input, opportunityId });
    else onSaveOpportunity({
      token: crypto.randomUUID(), title: input.jobTitle, company: input.company, description: input.text,
      sourceUrl: input.url, sourcePlatform: input.platform, collectedAt: input.observedAt,
      sourcePublishedAt: input.sourcePublishedAt, sourcePublishedText: input.sourcePublishedText,
      ...(opportunityId ? { opportunityId } : { sourceJobId: input.sourceJobId }),
    });
  }

  const radar = useAtlasNearbyRadarController({
    active: active && !options.focusing && !showLiveCardList, radarScopeKey: options.radarSession,
    distanceJobCount: options.distanceJobCount, connected, data, displayedData, locatedBuckets,
    anchor: options.radarAnchor, setAnchor: options.setRadarAnchor, setSort, setDirection, setBucket, setPreferLiveResults,
    setCommandSection, clearNarrowRoleFilters, searchSourceJobs, activateMapBucket,
    userLocationFix, setUserLocationFix, nearbySelection, setNearbySelection,
    nearbyRawCompanies, setNearbyRawCompanies, nearbyRadiusMeters, setNearbyRadiusMeters,
    scannedViewportCenter, setScannedViewportCenter,
  });

  return {
    readingRevision, selectedId, setSelectedId, selected, selectedEvidence,
    matchingPageItems, visibleItems, unlocatedPageItems,
    locationReview, setLocationReview, officeReview, setOfficeReview,
    detailReviewJobId, setDetailReviewJobId, enrichmentScope, setEnrichmentScope,
    enrichmentBatchJobIds, locationChoices, locationSearch, setLocationSearch,
    focus, setFocus, officeFocusRequest, setOfficeFocusRequest, cancelOfficeFocus,
    addressCoverage, canReviewLiveAddresses, liveAddressLoading, liveAddressError,
    beginLiveAddressEnrichment, beginAddressEnrichment, beginAddressReview,
    openJob, closeJob, locateJob, chooseLocationCandidate, routeJob,
    activateMapBucket, openIndexedLiveCard, commuteHousing,
    ...radar,
  };
}
