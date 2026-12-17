import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  MAX_DAILY_COMMUTE_STRAIGHT_KM,
  buildCommuteIsochroneGeoJson,
  computeHousingSweetSpots,
  estimateCoordinateCommuteL1,
  evaluateJobCommute,
  haversineKm,
  normalizeCompensation,
  type AtlasDataset,
  type CommuteDestinationInput,
  type CommuteMode,
  type CommuteRouteQuote,
  type DepartureSlot,
  type HousingCandidate,
  type JobCommuteSummary,
  type JobLocation,
  type JobSearchItem,
  type PersonalAnchor,
  type QueryOptions,
  type SweetSpotTarget,
  type SweetSpotZone,
  type Wgs84Coordinate,
} from "@better-me/opportunities";
import { captureIdentityLease, currentPrincipal } from "../../lib/identity";
import { formatCardCommute, type CardCommuteBadge } from "./card-badges";
import { getDatasetIndex } from "./dataset-index";
import {
  clearCommuteHousingClientCache,
  fetchCommuteRoutesBatch,
  loadActiveAnchorId,
  loadAnchors,
  loadCommutePrefs,
  loadHousingShortlist,
  saveActiveAnchorId,
  saveAnchors,
  saveCommutePrefs,
  saveHousingShortlist,
  type CommutePrefs,
} from "./commute-housing-storage";
import type { AtlasCommuteHousingOverlay, AtlasMapLens } from "./prototypes/types";

export type MappableJobSummary = {
  jobId: string;
  title: string;
  companyName: string;
  annualGrossCny?: number;
  workMode?: "remote" | "hybrid" | "onsite" | "unknown";
  locationId: string;
  locationLabel: string;
  coordinates: Wgs84Coordinate;
};

function usableCommuteOfficeLocation(location: JobLocation): location is JobLocation & { coordinates: Wgs84Coordinate } {
  if (location.kind !== "office" || location.verification === "conflicting" || !location.coordinates || location.coordinates.coordinateSystem !== "WGS84") {
    return false;
  }
  const { latitude, longitude } = location.coordinates;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return false;
  }
  if (location.officeResolution) return true;
  return location.precision === "address" || location.precision === "manual" || location.precision === "street";
}

function normalizeJobWorkMode(
  mode: JobSearchItem["job"]["workMode"] | undefined,
): "remote" | "hybrid" | "onsite" | "unknown" {
  if (mode === "on-site") return "onsite";
  if (mode === "hybrid" || mode === "remote") return mode;
  return "unknown";
}

const EMPTY_MAPPABLE_JOBS: MappableJobSummary[] = [];

export function filterDatasetJobIdsByCommute(
  data: AtlasDataset,
  origin: Wgs84Coordinate,
  mode: CommuteMode,
  departureSlot: DepartureSlot,
  maxMinutes: number,
): string[] {
  const locById = getDatasetIndex(data).getLocations();
  const matched: string[] = [];
  for (const job of data.jobs) {
    if (job.status === "closed") continue;
    if (job.workMode === "remote") {
      matched.push(job.id);
      continue;
    }
    const locations = job.locationIds
      .map((id) => locById.get(id))
      .filter((loc): loc is JobLocation => Boolean(loc));
    if (locations.length > 0 && locations.every((loc) => loc.kind === "remote-region")) {
      matched.push(job.id);
      continue;
    }
    for (const loc of locations) {
      if (!usableCommuteOfficeLocation(loc)) continue;
      const straightKm = haversineKm(origin, loc.coordinates);
      if (straightKm === undefined || straightKm > MAX_DAILY_COMMUTE_STRAIGHT_KM) continue;
      const quote = estimateCoordinateCommuteL1(origin, loc.coordinates, loc.id, mode, { departureSlot });
      if (Math.round(quote.durationMinutes) <= maxMinutes) {
        matched.push(job.id);
        break;
      }
    }
  }
  return matched;
}

function subscribeCommuteOwner(notify: () => void): () => void {
  let live = true;
  let currentSignal: AbortSignal | undefined;
  const onAbort = () => {
    if (!live) return;
    bind();
    notify();
    queueMicrotask(() => {
      if (live) {
        bind();
        notify();
      }
    });
  };
  const bind = () => {
    if (!live) return;
    const { signal } = captureIdentityLease();
    if (signal === currentSignal) return;
    currentSignal?.removeEventListener("abort", onAbort);
    currentSignal = signal;
    if (signal.aborted) {
      queueMicrotask(() => {
        if (live) {
          bind();
          notify();
        }
      });
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  };
  bind();
  return () => {
    live = false;
    currentSignal?.removeEventListener("abort", onAbort);
  };
}

function getCommuteOwnerSnapshot(): string {
  return currentPrincipal()?.id ?? "__anon__";
}

function anchorIdentityKey(anchor: QueryOptions["anchor"] | undefined): string | undefined {
  if (!anchor) return undefined;
  return `${anchor.ref}@${anchor.latitude.toFixed(6)},${anchor.longitude.toFixed(6)}`;
}

export function useAtlasCommuteState() {
  const ownerScope = useSyncExternalStore(subscribeCommuteOwner, getCommuteOwnerSnapshot, getCommuteOwnerSnapshot);
  const [lens, setLensState] = useState<AtlasMapLens>("jobs");
  const [anchors, setAnchors] = useState<PersonalAnchor[]>(() => loadAnchors());
  const [activeAnchorId, setActiveAnchorId] = useState<string | undefined>(() => loadActiveAnchorId(loadAnchors()));
  const [prefs, setPrefs] = useState<CommutePrefs>(() => loadCommutePrefs());

  const reloadForOwner = useCallback(() => {
    const nextAnchors = loadAnchors();
    const nextActiveId = loadActiveAnchorId(nextAnchors);
    const nextPrefs = loadCommutePrefs();
    setAnchors(nextAnchors);
    setActiveAnchorId(nextActiveId);
    setPrefs(nextPrefs);
    return { nextAnchors, nextActiveId, nextPrefs };
  }, []);

  const prevOwnerRef = useRef(ownerScope);
  useEffect(() => {
    if (prevOwnerRef.current === ownerScope) return;
    prevOwnerRef.current = ownerScope;
    clearCommuteHousingClientCache();
    reloadForOwner();
  }, [ownerScope, reloadForOwner]);

  const activeAnchor = useMemo(
    () => anchors.find((entry) => entry.id === activeAnchorId) ?? anchors[0],
    [anchors, activeAnchorId],
  );

  const updatePrefs = useCallback((patch: Partial<CommutePrefs>) => {
    setPrefs((prev) => {
      const merged: CommutePrefs = { ...prev, ...patch };
      if ("maxCommuteMinutes" in patch && patch.maxCommuteMinutes === undefined) {
        delete merged.maxCommuteMinutes;
      }
      return saveCommutePrefs(merged);
    });
  }, []);

  return {
    ownerScope,
    lens,
    setLensState,
    anchors,
    setAnchors,
    activeAnchorId,
    setActiveAnchorId,
    activeAnchor,
    prefs,
    updatePrefs,
    reloadForOwner,
  };
}

export type AtlasCommuteState = ReturnType<typeof useAtlasCommuteState>;

export type UseAtlasCommuteHousingOptions = {
  state: AtlasCommuteState;
  active: boolean;
  locale: "zh" | "en";
  anchor: QueryOptions["anchor"];
  setAnchor: (val: QueryOptions["anchor"]) => void;
  setLatitude: (val: string) => void;
  setLongitude: (val: string) => void;
  visibleItems: readonly JobSearchItem[];
  selectedJob: JobSearchItem | undefined;
  data: AtlasDataset | null;
  onFocusCoordinate: (coord: { longitude: number; latitude: number; label: string }) => void;
};

export function useAtlasCommuteHousing({
  state,
  active,
  locale,
  anchor,
  setAnchor,
  setLatitude,
  setLongitude,
  visibleItems,
  selectedJob,
  data,
  onFocusCoordinate,
}: UseAtlasCommuteHousingOptions) {
  const {
    ownerScope,
    lens,
    setLensState,
    anchors,
    setAnchors,
    activeAnchorId,
    setActiveAnchorId,
    activeAnchor,
    prefs,
    updatePrefs,
    reloadForOwner,
  } = state;
  const [sortByCommute, setSortByCommute] = useState(false);
  const [housingCandidates, setHousingCandidates] = useState<HousingCandidate[]>(() => loadHousingShortlist());
  const [selectedHousingId, setSelectedHousingId] = useState<string | undefined>(undefined);
  const [selectedSweetSpotId, setSelectedSweetSpotId] = useState<string | undefined>(undefined);
  const [pickingMode, setPickingMode] = useState<{ kind: "anchor" | "housing"; label: string } | null>(null);
  const [lastMapPickedCoord, setLastMapPickedCoord] = useState<{
    requestSeq: number;
    pickId?: string;
    kind?: "anchor" | "housing";
    isEnrichment?: boolean;
    longitude: number;
    latitude: number;
    streetLabel?: string;
    cityLabel?: string;
    district?: string;
  } | null>(null);
  const pickSeqRef = useRef(0);

  const [l2QuotesMap, setL2QuotesMap] = useState<ReadonlyMap<string, CommuteRouteQuote>>(() => new Map());
  const [amapConfigured, setAmapConfigured] = useState<boolean | undefined>(undefined);

  const setLens = useCallback((next: AtlasMapLens) => {
    setLensState(next);
    setPickingMode(null);
  }, [setLensState]);

  useEffect(() => {
    if (!pickingMode || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setPickingMode(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [pickingMode]);

  useEffect(() => {
    if (!active || lens === "jobs" || amapConfigured !== undefined || typeof fetch !== "function") return;
    const abort = new AbortController();
    void fetch("/api/network/amap-key", { signal: abort.signal })
      .then((res) => (res.ok ? (res.json() as Promise<{ configured?: boolean }>) : null))
      .then((payload) => {
        if (!abort.signal.aborted && payload && typeof payload.configured === "boolean") {
          setAmapConfigured(payload.configured);
        }
      })
      .catch(() => {
        // Ignore offline/unavailable key status checks.
      });
    return () => abort.abort();
  }, [active, lens, amapConfigured]);

  // Sync external legacy anchor changes (e.g. from Home modal or Nearby Radar "按距此排序") into multi-anchor list
  const syncingInternalRef = useRef(false);
  const prevHousingOwnerRef = useRef(ownerScope);
  const staleForeignAnchorKeyRef = useRef<string | undefined>(undefined);

  const applyActiveAnchorToWorkspace = useCallback(
    (nextActive: PersonalAnchor | undefined) => {
      syncingInternalRef.current = true;
      if (nextActive) {
        setAnchor({
          ref: nextActive.id,
          latitude: nextActive.coordinates.latitude,
          longitude: nextActive.coordinates.longitude,
          coordinateSystem: "WGS84",
        });
        setLatitude(String(nextActive.coordinates.latitude));
        setLongitude(String(nextActive.coordinates.longitude));
      } else {
        setAnchor(undefined);
        setLatitude("");
        setLongitude("");
      }
    },
    [setAnchor, setLatitude, setLongitude],
  );

  useEffect(() => {
    if (prevHousingOwnerRef.current === ownerScope) return;
    prevHousingOwnerRef.current = ownerScope;
    clearCommuteHousingClientCache();
    const { nextAnchors, nextActiveId } = reloadForOwner();
    const nextActive = nextAnchors.find((entry) => entry.id === nextActiveId) ?? nextAnchors[0];
    const currentKey = anchorIdentityKey(anchor);
    const nextKey = nextActive
      ? `${nextActive.id}@${nextActive.coordinates.latitude.toFixed(6)},${nextActive.coordinates.longitude.toFixed(6)}`
      : undefined;
    staleForeignAnchorKeyRef.current = currentKey && currentKey !== nextKey ? currentKey : undefined;
    setHousingCandidates(loadHousingShortlist());
    setSelectedHousingId(undefined);
    setSelectedSweetSpotId(undefined);
    setPickingMode(null);
    setLastMapPickedCoord(null);
    setL2QuotesMap(new Map());
    applyActiveAnchorToWorkspace(nextActive);
  }, [anchor, applyActiveAnchorToWorkspace, ownerScope, reloadForOwner]);

  useEffect(() => {
    if (prevHousingOwnerRef.current !== ownerScope) return;
    if (syncingInternalRef.current) {
      syncingInternalRef.current = false;
      return;
    }
    const currentKey = anchorIdentityKey(anchor);
    if (staleForeignAnchorKeyRef.current) {
      if (currentKey === staleForeignAnchorKeyRef.current) {
        return;
      }
      staleForeignAnchorKeyRef.current = undefined;
    }
    if (!anchor) return;
    if (anchors.some((entry) => entry.id === anchor.ref)) {
      if (activeAnchorId !== anchor.ref) {
        setActiveAnchorId(anchor.ref);
        saveActiveAnchorId(anchor.ref);
      }
      return;
    }
    const synced: PersonalAnchor = {
      id: anchor.ref,
      label: anchors.some((a) => a.kind === "home") ? "地图参照点" : "我的住处",
      kind: anchors.some((a) => a.kind === "home") ? "custom" : "home",
      coordinates: {
        latitude: anchor.latitude,
        longitude: anchor.longitude,
        coordinateSystem: "WGS84",
      },
      updatedAt: new Date().toISOString(),
    };
    const next = saveAnchors([synced, ...anchors]);
    setAnchors(next);
    setActiveAnchorId(synced.id);
    saveActiveAnchorId(synced.id);
  }, [anchor, anchors, activeAnchorId, ownerScope, setAnchors, setActiveAnchorId]);

  const handleUpsertAnchor = useCallback(
    (candidate: PersonalAnchor, makeActive = true) => {
      setAnchors((prev) => {
        const filtered = prev.filter((item) => item.id !== candidate.id);
        const next = saveAnchors([candidate, ...filtered]);
        const targetActive = makeActive ? candidate : next.find((a) => a.id === activeAnchorId) ?? next[0];
        const nextId = targetActive?.id;
        setActiveAnchorId(nextId);
        saveActiveAnchorId(nextId);
        applyActiveAnchorToWorkspace(targetActive);
        return next;
      });
    },
    [activeAnchorId, applyActiveAnchorToWorkspace, setAnchors, setActiveAnchorId],
  );

  const handleDeleteAnchor = useCallback(
    (id: string) => {
      setAnchors((prev) => {
        const next = saveAnchors(prev.filter((item) => item.id !== id));
        const nextActive = next.find((a) => a.id === activeAnchorId) ?? next[0];
        setActiveAnchorId(nextActive?.id);
        saveActiveAnchorId(nextActive?.id);
        applyActiveAnchorToWorkspace(nextActive);
        return next;
      });
    },
    [activeAnchorId, applyActiveAnchorToWorkspace, setAnchors, setActiveAnchorId],
  );

  const handleSelectAnchor = useCallback(
    (id: string) => {
      const target = anchors.find((item) => item.id === id);
      if (!target) return;
      setActiveAnchorId(id);
      saveActiveAnchorId(id);
      applyActiveAnchorToWorkspace(target);
      onFocusCoordinate({
        longitude: target.coordinates.longitude,
        latitude: target.coordinates.latitude,
        label: target.label,
      });
    },
    [anchors, applyActiveAnchorToWorkspace, onFocusCoordinate, setActiveAnchorId],
  );

  const handleUpsertHousingCandidate = useCallback((candidate: HousingCandidate) => {
    setHousingCandidates((prev) => {
      const existingIdx = prev.findIndex((item) => item.id === candidate.id);
      const nextList =
        existingIdx >= 0
          ? prev.map((item, idx) => (idx === existingIdx ? candidate : item))
          : [candidate, ...prev];
      return saveHousingShortlist(nextList);
    });
    setSelectedHousingId(candidate.id);
  }, []);

  const handleDeleteHousingCandidate = useCallback((id: string) => {
    setHousingCandidates((prev) => saveHousingShortlist(prev.filter((item) => item.id !== id)));
    setSelectedHousingId((prev) => (prev === id ? undefined : prev));
  }, []);

  const handleSelectHousingCandidate = useCallback(
    (id: string | undefined) => {
      setSelectedHousingId(id);
      if (!id) return;
      const item = housingCandidates.find((c) => c.id === id);
      if (item?.coordinates) {
        onFocusCoordinate({
          longitude: item.coordinates.longitude,
          latitude: item.coordinates.latitude,
          label: `${item.communityName} · ¥${item.monthlyRentCny}/月`,
        });
      }
    },
    [housingCandidates, onFocusCoordinate],
  );

  const handlePickMapCoordinate = useCallback(
    (picked: {
      longitude: number;
      latitude: number;
      pickId?: string;
      kind?: "anchor" | "housing";
      isEnrichment?: boolean;
      streetLabel?: string;
      cityLabel?: string;
      district?: string;
    }) => {
      pickSeqRef.current += 1;
      setLastMapPickedCoord({
        requestSeq: pickSeqRef.current,
        ...picked,
      });
      if (!picked.isEnrichment) {
        setPickingMode(null);
      }
    },
    [],
  );

  // Scoped L2 quotes map for current anchor + mode + departureSlot
  const scopedL2Quotes = useMemo(() => {
    const out = new Map<string, CommuteRouteQuote>();
    if (!activeAnchor) return out;
    const prefix = `${activeAnchor.id}|${prefs.mode}|${prefs.departureSlot}|`;
    for (const [key, quote] of l2QuotesMap) {
      if (key.startsWith(prefix)) {
        out.set(key.slice(prefix.length), quote);
      }
    }
    return out;
  }, [activeAnchor, prefs.mode, prefs.departureSlot, l2QuotesMap]);

  // Fetch L2 exact routes on demand for selected job + top visible jobs when Commute lens is active
  useEffect(() => {
    if (!active || !activeAnchor || (lens !== "commute" && !(selectedJob && sortByCommute))) return;
    const prefix = `${activeAnchor.id}|${prefs.mode}|${prefs.departureSlot}|`;
    const candidateItems = [
      ...(selectedJob ? [selectedJob] : []),
      ...visibleItems.slice(0, 12),
    ];
    const destinations: CommuteDestinationInput[] = [];
    const seenLocIds = new Set<string>();
    for (const item of candidateItems) {
      for (const loc of item.locations) {
        if (seenLocIds.has(loc.id) || !usableCommuteOfficeLocation(loc)) continue;
        if (l2QuotesMap.has(`${prefix}${loc.id}`)) continue;
        const straightKm = haversineKm(activeAnchor.coordinates, loc.coordinates);
        if (straightKm === undefined || straightKm > MAX_DAILY_COMMUTE_STRAIGHT_KM) continue;
        seenLocIds.add(loc.id);
        destinations.push({
          id: loc.id,
          coordinates: {
            latitude: loc.coordinates.latitude,
            longitude: loc.coordinates.longitude,
            coordinateSystem: "WGS84",
          },
          precision: loc.officeResolution
            ? "address"
            : loc.precision === "street"
              ? "street"
              : "address",
          ...(loc.city ? { cityHint: loc.city } : {}),
        });
        if (destinations.length >= 15) break;
      }
      if (destinations.length >= 15) break;
    }
    if (destinations.length === 0) return;

    const abort = new AbortController();
    const timer = setTimeout(() => {
      void fetchCommuteRoutesBatch(
        {
          origin: activeAnchor.coordinates,
          ...(activeAnchor.city ? { originCityHint: activeAnchor.city } : {}),
          destinations,
          mode: prefs.mode,
          departureSlot: prefs.departureSlot,
          forceRefresh: false,
        },
        { signal: abort.signal },
      ).then((res) => {
        if (!res || abort.signal.aborted) return;
        setAmapConfigured(res.amapAvailable && !res.amapInvalidKey);
        if (res.quotes.length > 0) {
          setL2QuotesMap((prev) => {
            const next = new Map(prev);
            for (const quote of res.quotes) {
              next.set(`${prefix}${quote.destinationId}`, quote);
            }
            return next;
          });
        }
      });
    }, 180);

    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [active, activeAnchor, lens, sortByCommute, selectedJob, visibleItems, prefs.mode, prefs.departureSlot, l2QuotesMap]);

  const commuteActive = lens === "commute" || sortByCommute || prefs.maxCommuteMinutes !== undefined;

  const commuteByJobId = useMemo(() => {
    const map = new Map<string, JobCommuteSummary>();
    if (!activeAnchor || (!commuteActive && !selectedJob)) return map;
    const pool = selectedJob && !visibleItems.some((i) => i.job.id === selectedJob.job.id)
      ? [...visibleItems, selectedJob]
      : visibleItems;
    for (const item of pool) {
      map.set(
        item.job.id,
        evaluateJobCommute(activeAnchor.coordinates, item.locations, prefs.mode, {
          departureSlot: prefs.departureSlot,
          l2QuotesByLocationId: scopedL2Quotes,
          workMode: normalizeJobWorkMode(item.job.workMode),
        }),
      );
    }
    return map;
  }, [activeAnchor, commuteActive, selectedJob, visibleItems, prefs.mode, prefs.departureSlot, scopedL2Quotes]);

  const commuteBadgesByJobId = useMemo(() => {
    const map = new Map<string, CardCommuteBadge>();
    if (!commuteActive || !activeAnchor) return map;
    for (const [jobId, summary] of commuteByJobId) {
      const badge = formatCardCommute(summary, prefs.mode, locale);
      if (badge) map.set(jobId, badge);
    }
    return map;
  }, [commuteActive, activeAnchor, commuteByJobId, prefs.mode, locale]);

  const displayedVisibleItems = useMemo(() => {
    if (!activeAnchor || (!sortByCommute && (lens !== "commute" || prefs.maxCommuteMinutes === undefined))) {
      return visibleItems;
    }
    let filtered = [...visibleItems];
    if (lens === "commute" && prefs.maxCommuteMinutes !== undefined) {
      const limit = prefs.maxCommuteMinutes;
      filtered = filtered.filter((item) => {
        const summary = commuteByJobId.get(item.job.id);
        if (!summary) return false;
        if (summary.status === "remote") return true;
        return summary.status === "available" && Math.round(summary.quote.durationMinutes) <= limit;
      });
    }
    if (sortByCommute) {
      filtered.sort((a, b) => {
        const sa = commuteByJobId.get(a.job.id);
        const sb = commuteByJobId.get(b.job.id);
        const rankMinutes = (s: JobCommuteSummary | undefined): number => {
          if (!s) return 999_999;
          if (s.status === "remote") return 0;
          if (s.status === "available") return s.quote.durationMinutes;
          return 999_999;
        };
        return rankMinutes(sa) - rankMinutes(sb);
      });
    }
    return filtered;
  }, [activeAnchor, sortByCommute, lens, prefs.maxCommuteMinutes, visibleItems, commuteByJobId]);

  const activeRoute = useMemo<CommuteRouteQuote | null>(() => {
    if (!selectedJob || !activeAnchor || lens === "jobs") return null;
    const summary = commuteByJobId.get(selectedJob.job.id);
    return summary?.status === "available" ? summary.quote : null;
  }, [selectedJob, activeAnchor, lens, commuteByJobId]);

  const isochrones = useMemo(() => {
    if (lens !== "commute" || !prefs.showIsochrones || !activeAnchor) return null;
    return buildCommuteIsochroneGeoJson(activeAnchor.coordinates, prefs.mode, [15, 30, 45, 60], prefs.departureSlot);
  }, [lens, prefs.showIsochrones, activeAnchor, prefs.mode, prefs.departureSlot]);

  const mappableJobs = useMemo<MappableJobSummary[]>(() => {
    if (lens !== "housing") return EMPTY_MAPPABLE_JOBS;
    const out: MappableJobSummary[] = [];
    const seen = new Set<string>();
    for (const item of visibleItems) {
      if (seen.has(item.job.id)) continue;
      const office = item.locations.find(usableCommuteOfficeLocation);
      if (!office) continue;
      seen.add(item.job.id);
      const annual = item.salary?.cnyAnnual?.min ?? item.salary?.cnyAnnual?.max;
      out.push({
        jobId: item.job.id,
        title: item.job.title.value,
        companyName: item.company.names[0] ?? "企业",
        ...(annual !== undefined ? { annualGrossCny: annual } : {}),
        workMode: normalizeJobWorkMode(item.job.workMode),
        locationId: office.id,
        locationLabel: office.officeResolution?.formattedAddress ?? office.streetAddress ?? office.raw,
        coordinates: office.coordinates,
      });
      if (out.length >= 30) return out;
    }
    if (data && out.length < 24) {
      const idx = getDatasetIndex(data);
      const locById = idx.getLocations();
      const compById = idx.getCompanies();
      const salaryById = idx.getCompensations();
      for (const job of data.jobs) {
        if (seen.has(job.id) || job.status === "closed") continue;
        const office = job.locationIds
          .map((id) => locById.get(id))
          .find((l): l is JobLocation & { coordinates: Wgs84Coordinate } => Boolean(l && usableCommuteOfficeLocation(l)));
        if (!office) continue;
        seen.add(job.id);
        const company = compById.get(job.companyId);
        let annual: number | undefined;
        for (const compId of job.compensationIds) {
          const record = salaryById.get(compId);
          if (!record) continue;
          const normalized = normalizeCompensation(record, { allowMonthlyEstimate: true });
          const candidate = normalized.cnyAnnual?.min ?? normalized.cnyAnnual?.max;
          if (candidate !== undefined) {
            annual = candidate;
            break;
          }
        }
        out.push({
          jobId: job.id,
          title: job.title.value,
          companyName: company?.names[0] ?? "企业",
          ...(annual !== undefined ? { annualGrossCny: annual } : {}),
          workMode: normalizeJobWorkMode(job.workMode),
          locationId: office.id,
          locationLabel: office.officeResolution?.formattedAddress ?? office.streetAddress ?? office.raw,
          coordinates: office.coordinates,
        });
        if (out.length >= 30) break;
      }
    }
    return out;
  }, [lens, visibleItems, data]);

  const effectiveSweetSpotIds = useMemo(() => {
    const validSet = new Set(mappableJobs.map((j) => j.jobId));
    const filtered = prefs.sweetSpotTargetJobIds.filter((id) => validSet.has(id));
    if (filtered.length > 0) return filtered;
    if (prefs.sweetSpotCustomized) return [];
    return mappableJobs.slice(0, 3).map((j) => j.jobId);
  }, [mappableJobs, prefs.sweetSpotTargetJobIds, prefs.sweetSpotCustomized]);

  const sweetSpots = useMemo<SweetSpotZone[]>(() => {
    if (lens !== "housing") return [];
    const jobById = new Map(mappableJobs.map((j) => [j.jobId, j]));
    const targets: SweetSpotTarget[] = [];
    for (const id of effectiveSweetSpotIds) {
      const job = jobById.get(id);
      if (!job) continue;
      targets.push({
        id: job.jobId,
        label: job.title,
        companyName: job.companyName,
        coordinates: job.coordinates,
        weight: 1,
        weeklyOnsiteDays: job.workMode === "hybrid" ? 3 : 5,
      });
    }
    if (prefs.sweetSpotIncludePartner) {
      const partner = anchors.find((a) => a.kind === "partner-work");
      if (partner) {
        targets.push({
          id: `partner-${partner.id}`,
          label: partner.label,
          coordinates: partner.coordinates,
          weight: 1.15,
          weeklyOnsiteDays: 5,
        });
      }
    }
    if (targets.length === 0) return [];
    return computeHousingSweetSpots(targets, {
      mode: prefs.mode,
      departureSlot: prefs.departureSlot,
      maxMinutesLimit: prefs.maxCommuteMinutes ?? 45,
      topK: 5,
    });
  }, [lens, mappableJobs, effectiveSweetSpotIds, prefs.sweetSpotIncludePartner, prefs.mode, prefs.departureSlot, prefs.maxCommuteMinutes, anchors]);

  const handleSelectSweetSpot = useCallback(
    (zone: SweetSpotZone | null) => {
      setSelectedSweetSpotId(zone?.id);
      if (zone) {
        onFocusCoordinate({
          longitude: zone.coordinates.longitude,
          latitude: zone.coordinates.latitude,
          label: zone.name,
        });
      }
    },
    [onFocusCoordinate],
  );

  const handleSelectSweetSpotById = useCallback(
    (id: string) => {
      const found = sweetSpots.find((z) => z.id === id) ?? null;
      handleSelectSweetSpot(found);
    },
    [sweetSpots, handleSelectSweetSpot],
  );

  const commuteOverlay = useMemo<AtlasCommuteHousingOverlay>(
    () => ({
      lens,
      isochrones,
      activeRoute,
      anchors: lens === "jobs" ? undefined : anchors,
      activeAnchorId: activeAnchor?.id,
      sweetSpots: lens === "housing" ? sweetSpots : undefined,
      selectedSweetSpotId,
      housingCandidates: lens === "housing" ? housingCandidates : undefined,
      selectedHousingId,
      pickingMode,
    }),
    [
      lens,
      isochrones,
      activeRoute,
      anchors,
      activeAnchor?.id,
      sweetSpots,
      selectedSweetSpotId,
      housingCandidates,
      selectedHousingId,
      pickingMode,
    ],
  );

  const setMode = useCallback((mode: CommuteMode) => updatePrefs({ mode }), [updatePrefs]);
  const setDepartureSlot = useCallback((departureSlot: DepartureSlot) => updatePrefs({ departureSlot }), [updatePrefs]);
  const setMaxCommuteMinutes = useCallback((maxCommuteMinutes: number | undefined) => updatePrefs({ maxCommuteMinutes }), [updatePrefs]);
  const setShowIsochrones = useCallback((showIsochrones: boolean) => updatePrefs({ showIsochrones }), [updatePrefs]);
  const toggleSortByCommute = useCallback(() => setSortByCommute((prev) => !prev), []);
  const setSelectedSweetSpotJobIds = useCallback(
    (sweetSpotTargetJobIds: string[]) => updatePrefs({ sweetSpotTargetJobIds, sweetSpotCustomized: true }),
    [updatePrefs],
  );
  const setIncludePartnerInSweetSpot = useCallback(
    (sweetSpotIncludePartner: boolean) => updatePrefs({ sweetSpotIncludePartner }),
    [updatePrefs],
  );

  return {
    lens,
    setLens,
    anchors,
    activeAnchor,
    handleUpsertAnchor,
    handleDeleteAnchor,
    handleSelectAnchor,
    mode: prefs.mode,
    setMode,
    departureSlot: prefs.departureSlot,
    setDepartureSlot,
    maxCommuteMinutes: prefs.maxCommuteMinutes,
    setMaxCommuteMinutes,
    showIsochrones: prefs.showIsochrones,
    setShowIsochrones,
    sortByCommute,
    setSortByCommute,
    toggleSortByCommute,
    activeRoute,
    scopedL2Quotes,
    amapConfigured,
    mappableJobs,
    selectedSweetSpotJobIds: effectiveSweetSpotIds,
    setSelectedSweetSpotJobIds,
    includePartnerInSweetSpot: prefs.sweetSpotIncludePartner,
    setIncludePartnerInSweetSpot,
    sweetSpots,
    selectedSweetSpotId,
    handleSelectSweetSpot,
    handleSelectSweetSpotById,
    housingCandidates,
    selectedHousingId,
    handleSelectHousingCandidate,
    handleUpsertHousingCandidate,
    handleDeleteHousingCandidate,
    pickingMode,
    setPickingMode,
    lastMapPickedCoord,
    handlePickMapCoordinate,
    commuteBadgesByJobId,
    displayedVisibleItems,
    commuteOverlay,
  };
}
