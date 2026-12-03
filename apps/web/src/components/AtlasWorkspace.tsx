import { lazy, memo, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDownUp, Briefcase, Building2, Check, ChevronDown, ChevronUp, Database, Globe2, Home, Loader2, MapPin, Palette, RefreshCw, Search, ShieldCheck, SlidersHorizontal, Sparkles, TrainFront, X } from "lucide-react";
import type { FactBase, LlmConfig, ProjectedResume } from "@better-me/core";
import { extractResumePrefill } from "./atlas/resume-prefill";
import { DEFAULT_TECHNICAL_ALIASES, PublicationFilterSchema, SalaryBandSchema, type AtlasDataset, type JobLocation, type JobQueryInput, type JobQueryResult, type JobSearchItem, type MapBucket, type QueryOptions, type GeocodingResult, type GeocodingCandidate } from "@better-me/opportunities";
import type { OpportunitySeed } from "./OpportunityWorkspace";
import { createAtlasDemo } from "./atlas/demo";
import type { AtlasCamera } from "./atlas/prototypes/types";
import { isMappableOfficeBucket, mapBucketPrecisionLabel } from "./atlas/prototypes/map-performance";
import type { AtlasMapGeometry } from "./atlas/prototypes/map-performance";
import { ATLAS_BASEMAPS } from "./atlas/prototypes/basemaps";
import { buildAtlasJobAction, queryAtlasPage, readAtlasBrowseSnapshot as readAtlasSnapshot, type AtlasJobAction } from "./atlas/client";
import { getDatasetIndex } from "./atlas/dataset-index";
import { useAtlasJobEvidence } from "./atlas/use-atlas-job-evidence";
import type { BaselineProgress } from "../../../job-service/src/dataset-baseline-contract";
import { shouldAutoReconnectAtlas } from "./atlas/connection-recovery";
import { AtlasActivityRail } from "./atlas/AtlasActivityRail";
import { useConfirmOrFallback } from "./ConfirmationDialog";
import { AtlasSettingsDialog } from "./atlas/AtlasSettingsDialog";
import { AtlasSettingsModalBody } from "./atlas/AtlasSettingsModalBody";
import { resumeDiscoveryCriteria } from "../lib/resume-discovery-criteria";
import { createAtlasSearchPlan, planAtlasPlatformSearch } from "./atlas/atlas-search-plan";
import { readPlatformCollectionCapabilities, type PlatformCollectionCapabilities } from "../lib/platform-search-client";
import { AtlasPrimarySearchBar, AtlasRegionFilters } from "./atlas/AtlasPrimarySearchBar";
import { AtlasQuickFilters } from "./atlas/AtlasQuickFilters";
import { AtlasToolbarMenu } from "./atlas/AtlasToolbarMenu";
import { AtlasIllustration } from "./atlas/AtlasIllustration";
import { AtlasJobCardContent } from "./atlas/AtlasJobCardContent";
import type { AtlasViewMode } from "./atlas/AtlasViewControls";
import { AtlasMapToolbar } from "./atlas/AtlasMapToolbar";
import { readOpportunityLibrary } from "../lib/opportunities";
import { projectLocalOpportunities } from "./atlas/local-opportunities";
import { createAtlasSourceClient } from "./atlas/service-client";
import { useAtlasMapReferences } from "./atlas/use-atlas-map-references";
import { clearAtlasConnectionSession, DEFAULT_ATLAS_ENDPOINT, readAtlasConnectionSession, writeAtlasConnectionSession, type AtlasConnectionIdentity, type AtlasDataMode } from "./atlas/connection-session";
import { readAtlasDevAutoConnectSuppressed, requestDevJobIndex, writeAtlasDevAutoConnectSuppressed, type DevJobIndexBootstrap } from "./atlas/dev-index-bootstrap";
import { runAtlasSourceSearch, type AtlasAggregateProgress, type AtlasAggregateSource } from "./atlas/aggregate-search";
import { AtlasSearchProgress } from "./atlas/AtlasSearchProgress";
import { AtlasJobDetailPane } from "./atlas/AtlasJobDetailPane";
import { AtlasEmptyJobList } from "./atlas/AtlasEmptyJobList";
import { useAtlasPaneLayout } from "./atlas/use-atlas-pane-layout";
import { AtlasWorkbench } from "./atlas/AtlasWorkbench";
import { createJobMapFocus, type AtlasMapFocus } from "./atlas/map-focus";
import { frameAdminRegion, frameSearchMap } from "./atlas/map-frame";
import { buildAtlasCityCandidateQuery } from "./atlas/city-candidate-query";
import { useComputedAtlasMetadata } from "./atlas/use-computed-metadata";
import { createAtlasListingPresenter } from "./atlas/presentation";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { matchCardPlatform, type CardCommuteBadge } from "./atlas/card-badges";
import { AtlasClientError } from "./atlas/client-error";
import { PlatformSearchLinks } from "./atlas/PlatformSearchLinks";
import { AtlasLivePlatformQuickSearch } from "./atlas/AtlasLivePlatformQuickSearch";
import type { LivePlatformImportSummary } from "./atlas/live-platform-auto-import";
import { executeOpportunityHarvestChainedPipeline, type ClientPipelineProgress } from "./atlas/harvest-pipeline";
import { AtlasLiveHarvestResults } from "./atlas/AtlasLiveHarvestResults";
import { applyLiveBatchStreamEvent, buildLiveHarvestView, matchesLiveHarvestQuery, mergeLiveHarvestViews, settleLiveHarvestView, type LiveHarvestView } from "./atlas/live-harvest-view";
import { formatLivePlatformNotice } from "./atlas/atlas-live-harvest-notice";
import { AtlasHarvestProgress } from "./atlas/AtlasHarvestProgress";
import { HarvestVisualConsent } from "./atlas/HarvestVisualConsent";
import { sanitizeHarvestDiagnostic } from "./atlas/harvest-issue-presentation";
import { useBackgroundEnrichment } from "./atlas/use-background-enrichment";
import { AtlasBackgroundEnrichmentStatus } from "./atlas/AtlasBackgroundEnrichmentStatus";
import { useHarvestRecovery } from "./atlas/use-harvest-recovery";
import { harvestMarketScope, scopeLiveHarvestCards, selectHarvestIndexJobIds } from "./atlas/harvest-scope";
import { liveCardIdentity } from "./atlas/live-card-identity";
import type { HarvestCheckpoint, HarvestRunInput } from "./atlas/harvest-checkpoint";
import { finiteProgressStat, mergeLiveCommitTotals, toHarvestProgressState, type HarvestProgressState } from "./atlas/harvest-progress-presentation";
import { buildChinaRegionFilter, findChinaProvinceByMapId, getChinaCities, getChinaDistricts, type ChinaRegionSelection } from "./atlas/china-regions";
import { resolveAdminBoundaryHighlight, type AdminBoundaryHighlight } from "./atlas/admin-boundary-service";
import countryCatalog from "../../../../config/geography/countries.json";
import { useUiPreferences } from "../lib/ui-preferences";
import {
  isPerfLiteActive,
  PERF_ATLAS_DOWNGRADE_EVENT,
  PERF_LITE_CHANGED_EVENT,
} from "../lib/perf-remediation";
import { privateStorage } from "../lib/identity";
import { ReviewedCardsCaptureSchema, type ReviewedCardsCapture } from "@better-me/source-adapters/browser-contracts";
import { RecruitmentAccountsPanel } from "./atlas/RecruitmentAccountsPanel";
import { recruitmentProviderForPlatform, type RecruitmentProvider } from "../lib/recruitment-accounts-client";
import "./atlas/atlas.css";
import "./atlas/atlas-harvest-progress.css";
import "./atlas/background-enrichment.css";
import "./atlas/harvest-recovery.css";
import "./atlas/atlas-experience.css";
import "./atlas/atlas-command-center.css";

import { RecoverableModule } from "./atlas/RecoverableModule";
import type { AtlasPrototypeProps } from "./atlas/prototypes/types";
import { AtlasNearbyRadar, type NearbyRadarCenterView } from "./atlas/AtlasNearbyRadar";
import { enrichNearbyCompaniesWithIndex, findNearbyIndexedOfficeBuckets, resolveNearbyOfficeScope, type NearbyIndexedBucket } from "./atlas/nearby-company-radar";
import { haversineDistanceMeters, requestNearbyCompanies, type NearbyCompanyHit, type UserGeolocationFix } from "./atlas/prototypes/user-location";
import "./atlas/atlas-nearby-radar.css";
import "./atlas/atlas-desktop-layout.css";
import "./atlas/atlas-precision.css";
import "./atlas/atlas-spatial-craft.css";
import { AtlasPrecisionStrip, officeGrades, precisionLabels, type Precision } from "./atlas/AtlasPrecisionStrip";
const loadAtlasMap = () => import("./atlas/AtlasMapViewport");
const AtlasMap = memo(function AtlasMap(props: AtlasPrototypeProps) {
  return <RecoverableModule load={loadAtlasMap} componentProps={props} label="地图引擎" resetRevision={props.resetRevision} />;
});
const AtlasResumeDiscovery = lazy(() => import("./atlas/AtlasResumeDiscovery").then(module => ({ default: module.AtlasResumeDiscovery })));
const AtlasSourcesPanel = lazy(() => import("./atlas/AtlasSourcesPanel").then((m) => ({ default: m.AtlasSourcesPanel })));
const AtlasSourceCandidateReview = lazy(() => import("./atlas/AtlasSourceCandidateReview").then((m) => ({ default: m.AtlasSourceCandidateReview })));
const AtlasReviewedCardImport = lazy(() => import("./atlas/AtlasReviewedCardImport").then((m) => ({ default: m.AtlasReviewedCardImport })));
const AtlasReconciliationPanel = lazy(() => import("./atlas/AtlasReconciliationPanel").then((m) => ({ default: m.AtlasReconciliationPanel })));
const AtlasCommuteHousingPanel = lazy(() => import("./atlas/AtlasCommuteHousingPanel").then((m) => ({ default: m.AtlasCommuteHousingPanel })));
import {
  filterDatasetJobIdsByCommute,
  useAtlasCommuteHousing,
  useAtlasCommuteState,
} from "./atlas/use-atlas-commute-housing";

const ZH_COLLATOR = new Intl.Collator("zh");
const EMPTY_STRING_ARRAY: string[] = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();
const IS_HAPPY_DOM_ENV = typeof navigator !== "undefined" && /HappyDOM/i.test(navigator.userAgent ?? "");

let cachedSoftwareWebGl: boolean | null = null;
function detectSoftwareWebGl(): boolean {
  if (cachedSoftwareWebGl !== null) return cachedSoftwareWebGl;
  if (typeof document === "undefined") {
    cachedSoftwareWebGl = false;
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) {
      cachedSoftwareWebGl = false;
      return false;
    }
    const debugExt = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(
      debugExt ? gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    );
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    cachedSoftwareWebGl = /SwiftShader|llvmpipe|Software|Basic Render Driver/i.test(renderer);
    return cachedSoftwareWebGl;
  } catch {
    cachedSoftwareWebGl = false;
    return false;
  }
}

function backgroundHarvestProgress(progress: ClientPipelineProgress): ClientPipelineProgress {
  return { ...progress, stats: { ...progress.stats, enrichmentBackground: 1 },
    ...(progress.stage === "completed" && progress.stats?.enrichmentSkipped === 1
      ? { message: "本轮平台读取与入库处理已结束；地区和企业继续在后台自动补全，岗位列表与地图会随索引更新。" } : {}) };
}

function hasIncompleteLiveHarvest(summary: LivePlatformImportSummary): boolean {
  return (summary.failedQueryTerms ?? 0) > 0 || summary.importFailures.length > 0 || summary.platformCoverage.some((platform) =>
    platform.status === "error"
      || platform.status === "login_required"
      || platform.status === "verification_required"
      || platform.coverage.partial,
  );
}
import {
  countryName,
  FOREIGN_REGION_GROUPS,
  foreignOriginLabel,
  initialColors,
  isForeignOriginFilter,
  MNC_VIEW_OPTIONS,
  PLATFORM_FILTER_OPTIONS,
  resolveControllerJurisdictions,
  SALARY_FILTER_OPTIONS,
  DISTANCE_FILTER_OPTIONS,
  PUBLICATION_FILTER_OPTIONS,
  type AtlasMncView,
} from "./atlas/atlas-filter-presets";
type Props = { resumeIdentity?: string; active?: boolean; resume?: ProjectedResume | null; factBase?: FactBase | null; agentConfig?: LlmConfig; onAskAgentAboutHarvest?: (prompt: string) => void; onOpenJobSearch?: () => void; onSaveOpportunity: (seed: OpportunitySeed) => void; onAnalyze: (item: AtlasJobAction) => void; onOpenOpportunitySources?: () => void; devJobIndex?: (signal: AbortSignal) => Promise<DevJobIndexBootstrap | undefined> };

type AtlasJobCardRowProps = {
  item: JobSearchItem;
  selected: boolean;
  presentListing?: Parameters<typeof AtlasJobCardContent>[0]["presentListing"];
  data?: Parameters<typeof AtlasJobCardContent>[0]["data"];
  hasAnchor: boolean;
  commuteBadge?: CardCommuteBadge;
  keyword: string;
  countryName: (code: string) => string;
  onOpen: (item: JobSearchItem) => void;
  onLocate: (item: JobSearchItem) => void;
};

const ATLAS_VIRTUAL_THRESHOLD = 80;
const ATLAS_VIRTUAL_OVERSCAN = 16;
const ATLAS_VIRTUAL_HYSTERESIS = 8;
const ATLAS_ESTIMATED_ROW_STRIDE = 116;
const ATLAS_LIST_GAP_PX = 8;

const AtlasJobCardRow = memo(function AtlasJobCardRow({
  item,
  selected,
  presentListing,
  data,
  hasAnchor,
  commuteBadge,
  keyword,
  countryName: resolveCountryName,
  onOpen,
  onLocate,
}: AtlasJobCardRowProps) {
  return (
    <div className="atlas-job-card-row">
      <button
        type="button"
        className={`atlas-job-card ${selected ? "selected" : ""}`}
        aria-expanded={selected}
        aria-controls="atlas-job-detail"
        onClick={() => onOpen(item)}
        onDoubleClick={() => { onLocate(item); }}
      >
        <AtlasJobCardContent item={item} presentListing={presentListing} data={data} hasAnchor={hasAnchor} commuteBadge={commuteBadge} keyword={keyword} countryName={resolveCountryName} />
      </button>
      <button type="button" className="atlas-job-locate" aria-label={"在地图定位：" + item.job.title.value} title="在地图定位；未披露坐标时先核对地点" onClick={() => onLocate(item)}><MapPin size={16} aria-hidden="true" /></button>
    </div>
  );
});

const AtlasVirtualizedJobRows = memo(function AtlasVirtualizedJobRows({
  items,
  hibernated = false,
  resultsRef,
  listRef,
  selectedId,
  presentListing,
  data,
  hasAnchor,
  commuteBadges,
  keyword,
  countryName,
  onOpen,
  onLocate,
}: {
  items: readonly JobSearchItem[];
  hibernated?: boolean;
  resultsRef: React.RefObject<HTMLElement | null>;
  listRef: React.RefObject<HTMLDivElement | null>;
  selectedId: string;
  presentListing: AtlasJobCardRowProps["presentListing"];
  data: AtlasJobCardRowProps["data"];
  hasAnchor: boolean;
  commuteBadges: ReadonlyMap<string, AtlasJobCardRowProps["commuteBadge"]>;
  keyword: string;
  countryName: (code: string) => string;
  onOpen: (item: JobSearchItem) => void;
  onLocate: (item: JobSearchItem) => void;
}) {
  const rowStrideRef = useRef(ATLAS_ESTIMATED_ROW_STRIDE);
  const clientHeightRef = useRef(0);
  const listOffsetTopRef = useRef(0);
  const isScrollingRef = useRef(false);
  const rafRef = useRef(0);
  const scrollSettleTimerRef = useRef<number | undefined>(undefined);
  const [viewportState, setViewportState] = useState<{ active: boolean; start: number; end: number }>({
    active: false,
    start: 0,
    end: items.length,
  });

  const refreshGeometry = useCallback(() => {
    const scroller = resultsRef.current;
    const listEl = listRef.current;
    if (!scroller || !listEl) {
      clientHeightRef.current = 0;
      return;
    }
    clientHeightRef.current = scroller.clientHeight;
    listOffsetTopRef.current = Math.max(0, listEl.offsetTop);
    const firstRow = listEl.querySelector<HTMLElement>(".atlas-job-card-row");
    if (firstRow && firstRow.offsetHeight > 40) {
      rowStrideRef.current = firstRow.offsetHeight + ATLAS_LIST_GAP_PX;
    }
  }, [resultsRef, listRef]);

  const computeRange = useCallback(
    (total: number, forceCommit: boolean) => {
      const scroller = resultsRef.current;
      const clientHeight = clientHeightRef.current;
      if (!scroller || clientHeight <= 0 || total <= ATLAS_VIRTUAL_THRESHOLD) {
        setViewportState(prev =>
          !prev.active && prev.start === 0 && prev.end === total
            ? prev
            : { active: false, start: 0, end: total },
        );
        return;
      }

      const stride = rowStrideRef.current;
      const relScrollTop = Math.max(0, scroller.scrollTop - listOffsetTopRef.current);
      const nextStart = Math.max(0, Math.floor(relScrollTop / stride) - ATLAS_VIRTUAL_OVERSCAN);
      const nextEnd = Math.min(
        total,
        Math.max(nextStart + 20, Math.ceil((relScrollTop + clientHeight) / stride) + ATLAS_VIRTUAL_OVERSCAN),
      );

      setViewportState(prev => {
        if (!prev.active || forceCommit) {
          return { active: true, start: nextStart, end: nextEnd };
        }
        const startDelta = Math.abs(nextStart - prev.start);
        const endDelta = Math.abs(nextEnd - prev.end);
        const hitBoundary =
          (nextStart === 0 && prev.start !== 0) || (nextEnd === total && prev.end !== total);
        if (!hitBoundary && startDelta < ATLAS_VIRTUAL_HYSTERESIS && endDelta < ATLAS_VIRTUAL_HYSTERESIS) {
          return prev;
        }
        return { active: true, start: nextStart, end: nextEnd };
      });
    },
    [resultsRef],
  );

  useEffect(() => {
    refreshGeometry();
    computeRange(items.length, true);
  }, [items.length, refreshGeometry, computeRange]);

  useEffect(() => {
    const scroller = resultsRef.current;
    const listEl = listRef.current;
    if (!scroller) return;

    const scheduleScrollUpdate = () => {
      if (rafRef.current) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = 0;
        computeRange(items.length, false);
      });
    };

    const onResize = () => {
      refreshGeometry();
      if (items.length > ATLAS_VIRTUAL_THRESHOLD) {
        scheduleScrollUpdate();
      }
    };

    const onScroll = () => {
      if (!isScrollingRef.current) {
        isScrollingRef.current = true;
        listEl?.classList.add("is-scrolling");
      }
      if (scrollSettleTimerRef.current !== undefined) {
        window.clearTimeout(scrollSettleTimerRef.current);
      }
      scrollSettleTimerRef.current = window.setTimeout(() => {
        scrollSettleTimerRef.current = undefined;
        isScrollingRef.current = false;
        listEl?.classList.remove("is-scrolling");
      }, 180);
      if (items.length > ATLAS_VIRTUAL_THRESHOLD && clientHeightRef.current > 0) {
        scheduleScrollUpdate();
      }
    };

    scroller.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(onResize) : null;
    ro?.observe(scroller);
    const firstRow = listEl?.querySelector<HTMLElement>(".atlas-job-card-row");
    if (firstRow) ro?.observe(firstRow);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      ro?.disconnect();
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (scrollSettleTimerRef.current !== undefined) {
        window.clearTimeout(scrollSettleTimerRef.current);
        scrollSettleTimerRef.current = undefined;
      }
      isScrollingRef.current = false;
      listEl?.classList.remove("is-scrolling");
    };
  }, [items.length, refreshGeometry, computeRange, resultsRef, listRef]);

  const useWindow = viewportState.active && items.length > ATLAS_VIRTUAL_THRESHOLD;
  const progressiveBatchLimit = 12;
  const [renderLimit, setRenderLimit] = useState<number>(() =>
    IS_HAPPY_DOM_ENV || hibernated || items.length <= progressiveBatchLimit ? items.length : progressiveBatchLimit,
  );
  useEffect(() => {
    if (hibernated) {
      setRenderLimit(IS_HAPPY_DOM_ENV ? items.length : progressiveBatchLimit);
      return;
    }
    if (IS_HAPPY_DOM_ENV || useWindow || items.length <= progressiveBatchLimit) {
      setRenderLimit(items.length);
      return;
    }
    if (renderLimit >= items.length) return;
    const timer = window.setTimeout(() => {
      startTransition(() => {
        setRenderLimit(items.length);
      });
    }, 16);
    return () => window.clearTimeout(timer);
  }, [hibernated, useWindow, items.length, renderLimit]);

  useEffect(() => {
    const listEl = listRef.current;
    if (!listEl) return;
    if (useWindow) listEl.dataset.virtualized = "true";
    else delete listEl.dataset.virtualized;
  }, [useWindow, listRef]);

  if (hibernated) {
    return null;
  }

  if (!useWindow) {
    const visibleSlice = renderLimit < items.length ? items.slice(0, renderLimit) : items;
    return (
      <>
        {visibleSlice.map((item) => (
          <AtlasJobCardRow
            key={item.job.id}
            item={item}
            selected={selectedId === item.job.id}
            presentListing={presentListing}
            data={data}
            hasAnchor={hasAnchor}
            commuteBadge={commuteBadges.get(item.job.id)}
            keyword={keyword}
            countryName={countryName}
            onOpen={onOpen}
            onLocate={onLocate}
          />
        ))}
      </>
    );
  }

  const startIdx = Math.min(viewportState.start, items.length);
  const endIdx = Math.max(startIdx, Math.min(viewportState.end, items.length));
  const stride = rowStrideRef.current;
  const topSpacerPx = startIdx > 0 ? Math.max(0, startIdx * stride - ATLAS_LIST_GAP_PX) : 0;
  const bottomSpacerPx =
    endIdx < items.length ? Math.max(0, (items.length - endIdx) * stride - ATLAS_LIST_GAP_PX) : 0;
  const windowedItems = items.slice(startIdx, endIdx);

  return (
    <>
      {topSpacerPx > 0 && (
        <div
          className="atlas-virtual-spacer"
          aria-hidden="true"
          style={{ height: `${topSpacerPx}px`, flexShrink: 0 }}
        />
      )}
      {windowedItems.map((item) => (
        <AtlasJobCardRow
          key={item.job.id}
          item={item}
          selected={selectedId === item.job.id}
          presentListing={presentListing}
          data={data}
          hasAnchor={hasAnchor}
          commuteBadge={commuteBadges.get(item.job.id)}
          keyword={keyword}
          countryName={countryName}
          onOpen={onOpen}
          onLocate={onLocate}
        />
      ))}
      {bottomSpacerPx > 0 && (
        <div
          className="atlas-virtual-spacer"
          aria-hidden="true"
          style={{ height: `${bottomSpacerPx}px`, flexShrink: 0 }}
        />
      )}
    </>
  );
});

export default function AtlasWorkspace({ active = true, resume, factBase, resumeIdentity, agentConfig, onAskAgentAboutHarvest, onOpenJobSearch, onSaveOpportunity, onAnalyze, onOpenOpportunitySources, devJobIndex = (import.meta.env?.DEV === true || readRuntimeConnection()) ? requestDevJobIndex : undefined }: Props) {
  const confirmAction = useConfirmOrFallback();
  const { t, theme, locale } = useUiPreferences();
  const { workspace, layout } = useAtlasPaneLayout(active);
  const [mapAwake, setMapAwake] = useState(IS_HAPPY_DOM_ENV ? active : false);
  const [filtersAwake, setFiltersAwake] = useState(IS_HAPPY_DOM_ENV ? active : false);
  const [rowsAwake, setRowsAwake] = useState(IS_HAPPY_DOM_ENV ? active : false);
  useEffect(() => {
    if (!active) {
      setMapAwake(false);
      setFiltersAwake(false);
      setRowsAwake(false);
      return;
    }
    if (IS_HAPPY_DOM_ENV || typeof window === "undefined") {
      setMapAwake(true);
      setFiltersAwake(true);
      setRowsAwake(true);
      return;
    }
    let timer0: number | undefined;
    let timer1: number | undefined;
    let timer2: number | undefined;
    if (!mapAwake) {
      timer0 = window.setTimeout(() => {
        startTransition(() => {
          setMapAwake(true);
        });
      }, 16);
    }
    if (!filtersAwake) {
      timer1 = window.setTimeout(() => {
        startTransition(() => {
          setFiltersAwake(true);
        });
      }, 44);
    }
    if (!rowsAwake) {
      timer2 = window.setTimeout(() => {
        startTransition(() => {
          setRowsAwake(true);
        });
      }, 76);
    }
    return () => {
      if (timer0 !== undefined) window.clearTimeout(timer0);
      if (timer1 !== undefined) window.clearTimeout(timer1);
      if (timer2 !== undefined) window.clearTimeout(timer2);
    };
  }, [active, mapAwake, filtersAwake, rowsAwake]);
  const effectiveMapAwake = active && mapAwake;
  const effectiveFiltersAwake = active && filtersAwake;
  const effectiveRowsAwake = active && rowsAwake;
  const resultsScrollRef = useRef<HTMLElement>(null);
  const jobListRef = useRef<HTMLDivElement>(null);
  const resumePrefill = useMemo(() => extractResumePrefill(resume, factBase), [resume, factBase]);
  const targetRoleKeyword = resumePrefill.targetRole.trim().toLowerCase();
  const resumeMatchQuery = (resumePrefill.targetRole.trim() || resumePrefill.skills[0]?.trim() || "").trim();
  const resumeSkillChips = resumePrefill.skills.filter(skill => skill.trim().toLowerCase() !== targetRoleKeyword);
  const [prefillNotice, setPrefillNotice] = useState<string | null>(null);
  const prefillTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (prefillTimer.current) clearTimeout(prefillTimer.current);
    };
  }, []);
  const [demo] = useState(createAtlasDemo);
  const [initialConnection] = useState(readAtlasConnectionSession);
  const restoreConnection = useRef(initialConnection?.dataMode === "live");
  const [liveData, setLiveData] = useState<AtlasDataset | null>(null);
  // Read-only previews are deliberately separate from the completed CAS/harvest
  // baseline. Background writes and recovery never receive a partial dataset.
  const [baselinePreview, setBaselinePreview] = useState<{ dataset: AtlasDataset; progress: BaselineProgress; endpoint: string; token: string }>();
  const liveDataRef = useRef(liveData);
  liveDataRef.current = liveData;
  const baselinePreviewRef = useRef(baselinePreview);
  baselinePreviewRef.current = baselinePreview;
  const rawResultRef = useRef<JobQueryResult | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const mapInteractingRef = useRef(false);
  const mapInteractSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredMapIdleTasksRef = useRef(new Map<string, () => void>());
  const flushDeferredQueue = useCallback(() => {
    if (!activeRef.current || mapInteractingRef.current || !deferredMapIdleTasksRef.current.size) return;
    const tasks = [...deferredMapIdleTasksRef.current.values()];
    deferredMapIdleTasksRef.current.clear();
    const runNext = (index: number) => {
      if (index >= tasks.length) return;
      if (!activeRef.current || mapInteractingRef.current) {
        for (let k = index; k < tasks.length; k++) {
          deferredMapIdleTasksRef.current.set(`deferred-resume-${k}`, tasks[k]!);
        }
        return;
      }
      startTransition(() => {
        tasks[index]?.();
      });
      if (index + 1 < tasks.length) {
        setTimeout(() => runNext(index + 1), 48);
      }
    };
    runNext(0);
  }, []);
  const runWhenMapIdle = useCallback((slot: string, task: () => void) => {
    if ((activeRef.current || IS_HAPPY_DOM_ENV) && !mapInteractingRef.current) {
      deferredMapIdleTasksRef.current.delete(slot);
      task();
      return;
    }
    deferredMapIdleTasksRef.current.set(slot, task);
  }, []);
  useEffect(() => {
    if (!active) return;
    if (IS_HAPPY_DOM_ENV || typeof window === "undefined") {
      flushDeferredQueue();
      return;
    }
    const timer = window.setTimeout(() => {
      flushDeferredQueue();
    }, 36);
    return () => window.clearTimeout(timer);
  }, [active, flushDeferredQueue]);
  const publishLiveSnapshot = useCallback((snapshot: AtlasDataset) => {
    runWhenMapIdle("publishLiveSnapshot", () => {
      setLiveData(current => current && current.revision >= snapshot.revision ? current : snapshot);
    });
  }, [runWhenMapIdle]);
  const [liveHarvest, setLiveHarvest] = useState<LiveHarvestView | null>(null);
  const [liveConfirmedJobIds, setLiveConfirmedJobIds] = useState<ReadonlySet<string>>(() => new Set());
  function addLiveConfirmedJobs(ids: readonly string[] | undefined) {
    if (ids?.length) setLiveConfirmedJobIds(previous => ids.every(id => previous.has(id)) ? previous : new Set([...previous, ...ids]));
  }
  const [preferLiveResults, setPreferLiveResults] = useState(true);
  const [liveCommitStats, setLiveCommitStats] = useState<{ totalAdded: number; totalUpdated: number }>();
  const [dataMode, setDataMode] = useState<AtlasDataMode>(initialConnection?.dataMode ?? "local");
  const [localData, setLocalData] = useState<AtlasDataset | null>(null);
  const [localError, setLocalError] = useState("");
  const [localWarnings, setLocalWarnings] = useState(0);
  const [localLoading, setLocalLoading] = useState(false);
  const [publicationNow, setPublicationNow] = useState(() => new Date().toISOString());
  const [localReload, setLocalReload] = useState(0);
  const [discoveryOpen, setDiscoveryOpen] = useState(() =>
    new URLSearchParams(globalThis.location?.search).get("discover") === "official");
  const showingDiscovery = active && discoveryOpen;
  const discoveryCriteria = useMemo(() => showingDiscovery ? resumeDiscoveryCriteria(resume, factBase) : undefined,
    [showingDiscovery, resume, factBase]);
  const [discoveredCompany, setDiscoveredCompany] = useState("");
  function closeDiscovery() { setDiscoveryOpen(false); }
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [reconciliationOpen, setReconciliationOpen] = useState(false);
  const [searchSourceId, setSearchSourceId] = useState("");
  const [collectionChannel, setCollectionChannel] = useState<"configured" | "platforms" | "both">();
  const [platformCapability, setPlatformCapability] = useState<PlatformCollectionCapabilities>();

  const [sourceSearching, setSourceSearching] = useState(false);
  const [harvestStage, setHarvestStage] = useState<HarvestProgressState | null>(null);
  const [harvestCancelled, setHarvestCancelled] = useState(false);
  const [harvestFailed, setHarvestFailed] = useState(false);
  const [harvestImportFailures, setHarvestImportFailures] = useState<LivePlatformImportSummary["importFailures"]>([]);
  const [harvestFailureMessage, setHarvestFailureMessage] = useState<string>();
  const [searchProgress, setSearchProgress] = useState<AtlasAggregateProgress | null>(null);
  const [sourceReview, setSourceReview] = useState<AtlasAggregateSource>();
  const [cardReview, setCardReview] = useState<ReviewedCardsCapture>();
  const [locationReview, setLocationReview] = useState<{ jobId: string; location: JobLocation }>();
  const [officeReview, setOfficeReview] = useState<{ jobId: string; location: JobLocation }>();
  const [detailReviewJobId, setDetailReviewJobId] = useState("");
  const [enrichmentScope, setEnrichmentScope] = useState<string[] | null>(null);
  const liveCardsRegion = useRef<HTMLElement>(null);
  const liveAddressAbort = useRef<AbortController>(null);
  const [liveAddressLoading, setLiveAddressLoading] = useState(false);
  const [liveAddressError, setLiveAddressError] = useState("");
  const [locationChoices, setLocationChoices] = useState<string>();
  const [officeFocusRequest, setOfficeFocusRequest] = useState<{ id: string; jobId: string; locationId: string; snapshot: AtlasDataset; selectionKey: string; endpoint: string; token: string }>();
  const officeFocusAbort = useRef<AbortController | null>(null);
  const officeFocusApplied = useRef<string | undefined>(undefined);
  const recoveredOfficeSelection = useRef<{ data: AtlasDataset; selectionKey: string; jobId: string } | undefined>(undefined);
  function cancelOfficeFocus() { officeFocusAbort.current?.abort(); officeFocusAbort.current = null; setOfficeFocusRequest(undefined); recoveredOfficeSelection.current = undefined; }
  const [searchDepth, setSearchDepth] = useState<"quick" | "standard" | "deep">("standard");
  const [allowVisualFallback, setAllowVisualFallback] = useState(false);
  const [searchConcurrency, setSearchConcurrency] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("better-me:atlas-concurrency");
      return saved ? Number(saved) : 4;
    } catch {
      return 4;
    }
  });
  const [sourceSearchMessage, setSourceSearchMessage] = useState("");
  const [sourceSearchError, setSourceSearchError] = useState("");
  const [sourceErrorDismissed, setSourceErrorDismissed] = useState(false);
  useEffect(() => {
    if (sourceSearchError) setSourceErrorDismissed(false);
  }, [sourceSearchError]);
  const searchAbort = useRef<AbortController | null>(null);
  function cancelSourceSearch() {
    const current = searchAbort.current;
    if (!current) return;
    const cancellingLiveHarvest = Boolean(harvestStage || liveHarvest);
    // Invalidate callbacks before aborting: CDP transports may take time to
    // acknowledge cancellation, but the UI must stop claiming active work now.
    searchAbort.current = null;
    void harvestRecovery.cancel().catch(() => { /* The recovery status reports a failed stop receipt. */ });
    current.abort();
    setSourceSearching(false);
    setHarvestCancelled(true);
    setHarvestFailed(false);
    setLiveHarvest((previous) => settleLiveHarvestView(previous, { outcome: "cancelled" }));
    setSourceSearchMessage(cancellingLiveHarvest
      ? "已发出停止信号，界面不再显示原站读取仍在继续；已收到的岗位保留，未确认请求不计为已覆盖。"
      : "已停止等待。已确认返回的岗位保留；服务端状态未知的请求可能已保存部分数据，请重新读取索引核对。");
  }
  const searchKeys = useRef(new Map<string, string>());
  const [mode, setMode] = useState<"global" | "domestic">("global");
  const [text, setText] = useState("");
  const [country, setCountry] = useState("");
  const [region, setRegion] = useState("");
  const [regionText, setRegionText] = useState("");
  const [chinaSelection, setChinaSelection] = useState<ChinaRegionSelection>({});
  const [adminBoundary, setAdminBoundary] = useState<AdminBoundaryHighlight | null>(null);
  const [origin, setOrigin] = useState("");
  const [ownership, setOwnership] = useState("");
  const [source, setSource] = useState("");
  const [salaryMin, setSalaryMin] = useState("");
  const [salaryMax, setSalaryMax] = useState("");
  const [maxKm, setMaxKm] = useState("");
  const [includeUnclassified, setIncludeUnclassified] = useState(false);
  const [sort, setSort] = useState<"relevance" | "salary" | "distance" | "updated">("relevance");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [originalCurrency, setOriginalCurrency] = useState(false);
  const [platformFilter, setPlatformFilter] = useState("");
  const [salaryFilter, setSalaryFilter] = useState("");
  const [distanceFilter, setDistanceFilter] = useState("");
  const [pubFilter, setPubFilter] = useState("");
  const [filtersCollapsed, setFiltersCollapsed] = useState(true);
  const [aiPenetratedOnly, setAiPenetratedOnly] = useState(false);
  const [aiBannerDismissed, setAiBannerDismissed] = useState(false);
  const [mncView, setMncView] = useState<AtlasMncView>("");
  const [employmentSignalFilter, setEmploymentSignalFilter] = useState<"" | "fte" | "exclude-contractor">("");
  const [hybridOnly, setHybridOnly] = useState(false);
  const [englishEnvOnly, setEnglishEnvOnly] = useState(false);
  const [rndCenterOnly, setRndCenterOnly] = useState(false);

  const handleSelectMncView = useCallback((next: AtlasMncView) => {
    if (mncView === next) {
      setMncView("");
      if (next === "china-mnc" || next === "remote-apac") {
        setOrigin((prev) => (isForeignOriginFilter(prev) ? "" : prev));
      }
      return;
    }
    setMncView(next);
    if (next === "china-mnc") {
      setOwnership("");
      setCountry("");
      setRegion("");
      setRegionText("");
      setOrigin((prev) => (isForeignOriginFilter(prev) ? prev : "FOREIGN_ALL"));
    } else if (next === "remote-apac") {
      setOwnership("");
      setCountry("");
      setRegion("");
      setRegionText("");
      setChinaSelection({});
      setOrigin((prev) => (isForeignOriginFilter(prev) ? prev : "FOREIGN_ALL"));
    } else if (next === "overseas") {
      setChinaSelection({});
      if (mncView === "china-mnc" || mncView === "remote-apac") {
        setOrigin((prev) => (prev === "FOREIGN_ALL" ? "" : prev));
      }
    }
  }, [mncView]);

  const activeFilterPills = useMemo(() => {
    const list: Array<{ key: string; label: string; onClear: () => void }> = [];
    if (aiPenetratedOnly) {
      list.push({
        key: "aiPenetrated",
        label: t("仅看关键词规则命中", "Keyword rule matches only"),
        onClear: () => setAiPenetratedOnly(false),
      });
    }
    if (mncView) {
      const opt = MNC_VIEW_OPTIONS.find((entry) => entry.id === mncView);
      list.push({
        key: "mncView",
        label: `${t("视角", "View")}: ${opt ? t(opt.label, opt.enLabel) : mncView}`,
        onClear: () => handleSelectMncView(mncView),
      });
    }
    const implicitForeignOnly = (mncView === "china-mnc" || mncView === "remote-apac") && origin === "FOREIGN_ALL" && !ownership;
    if ((ownership || origin) && !implicitForeignOnly) {
      let label = "性质: ";
      if (isForeignOriginFilter(origin)) label += foreignOriginLabel(origin, locale);
      else if (ownership === "state") label += "央企/国企";
      else if (ownership === "joint") label += "合资";
      else if (ownership === "private" && origin === "CN") label += "民企";
      else if (ownership === "private") label += "民营 / 私企";
      else if (ownership === "dispersed") label += "分散持股";
      else if (ownership === "unknown") label += "待核实";
      else if (origin) label += countryName(origin);
      else label += ownership;
      list.push({
        key: "ownership",
        label,
        onClear: () => {
          setOwnership("");
          setOrigin(mncView === "china-mnc" || mncView === "remote-apac" ? "FOREIGN_ALL" : "");
        },
      });
    }
    if (employmentSignalFilter) {
      list.push({
        key: "employmentSignal",
        label: employmentSignalFilter === "fte" ? t("仅正编", "FTE only") : t("排除外包", "No contractors"),
        onClear: () => setEmploymentSignalFilter(""),
      });
    }
    if (hybridOnly) {
      list.push({
        key: "hybridOnly",
        label: t("混合办公", "Hybrid"),
        onClear: () => setHybridOnly(false),
      });
    }
    if (englishEnvOnly) {
      list.push({
        key: "englishEnvOnly",
        label: t("英文环境", "English env"),
        onClear: () => setEnglishEnvOnly(false),
      });
    }
    if (rndCenterOnly) {
      list.push({
        key: "rndCenterOnly",
        label: t("研发中心", "R&D center"),
        onClear: () => setRndCenterOnly(false),
      });
    }
    if (platformFilter) {
      const opt = PLATFORM_FILTER_OPTIONS.find(([k]) => k === platformFilter);
      list.push({
        key: "platform",
        label: `平台: ${opt ? opt[1] : platformFilter}`,
        onClear: () => setPlatformFilter(""),
      });
    }
    if (salaryFilter) {
      const opt = SALARY_FILTER_OPTIONS.find(([k]) => k === salaryFilter);
      list.push({
        key: "salary",
        label: `薪资: ${opt ? opt[1] : salaryFilter}`,
        onClear: () => setSalaryFilter(""),
      });
    }
    if (distanceFilter) {
      const opt = DISTANCE_FILTER_OPTIONS.find(([k]) => k === distanceFilter);
      list.push({
        key: "distance",
        label: `距离: ${opt ? opt[1] : distanceFilter}`,
        onClear: () => { setDistanceFilter(""); setMaxKm(""); },
      });
    }
    if (pubFilter) {
      const opt = PUBLICATION_FILTER_OPTIONS.find(([k]) => k === pubFilter);
      list.push({
        key: "pub",
        label: `发布: ${opt ? opt[1] : pubFilter}`,
        onClear: () => setPubFilter(""),
      });
    }
    return list;
  }, [
    aiPenetratedOnly, mncView, handleSelectMncView, ownership, origin, locale,
    employmentSignalFilter, hybridOnly, englishEnvOnly, rndCenterOnly,
    platformFilter, salaryFilter, distanceFilter, pubFilter, t,
  ]);

  const activeFilterCount = activeFilterPills.length;

  function applyKeywordChip(keyword: string) {
    if (text.trim() === keyword.trim()) {
      setText("");
    } else {
      setText(keyword);
      // Keyword chips only filter the existing index.
    }
  }
  const [settings, setSettings] = useState<"connection" | "home" | "colors" | "maps" | null>(null);
  useEffect(() => { if (!active) { setSettings(null); setCollectionOpen(false); } }, [active]);
  const [endpoint, setEndpoint] = useState(initialConnection?.dataMode === "live" ? initialConnection.endpoint : DEFAULT_ATLAS_ENDPOINT);
  const [token, setToken] = useState(initialConnection?.dataMode === "live" ? initialConnection.token : "");
  useEffect(() => { setAllowVisualFallback(false); }, [endpoint, token, active]);
  useEffect(() => { setDetailReviewJobId(""); setEnrichmentScope(null); }, [endpoint, token, dataMode, active]);
  const [connecting, setConnecting] = useState(false);
  const connectionAbort = useRef<AbortController | null>(null);
  const devBootstrapAbort = useRef<AbortController | null>(null);
  const devAutoConnectSuppressed = useRef(readAtlasDevAutoConnectSuppressed());
  const connectedIdentity = useRef<{ endpoint: string; token: string } | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [autoReconnect, setAutoReconnect] = useState(false);
  const reconnectAttempts = useRef(0);
  const [connectionNotice, setConnectionNotice] = useState("");
  const [latitude, setLatitude] = useState(() => {
    try {
      const raw = privateStorage.getItem("better-me:atlas-anchor:v1");
      if (raw) return String(JSON.parse(raw).latitude ?? "");
    } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
    return "";
  });
  const [longitude, setLongitude] = useState(() => {
    try {
      const raw = privateStorage.getItem("better-me:atlas-anchor:v1");
      if (raw) return String(JSON.parse(raw).longitude ?? "");
    } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
    return "";
  });
  const [anchor, setAnchorState] = useState<QueryOptions["anchor"]>(() => {
    try {
      const raw = privateStorage.getItem("better-me:atlas-anchor:v1");
      if (raw) return JSON.parse(raw);
    } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
    return undefined;
  });
  const setAnchor = useCallback((val: QueryOptions["anchor"]) => {
    setAnchorState(val);
    try {
      if (val) privateStorage.setItem("better-me:atlas-anchor:v1", JSON.stringify(val));
      else privateStorage.removeItem("better-me:atlas-anchor:v1");
    } catch { /* Best-effort operation: preserve the surrounding fallback on failure. */ }
  }, []);
  const [homeError, setHomeError] = useState("");
  const [colors, setColors] = useState(initialColors);
  const [colorsMessage, setColorsMessage] = useState("");
  const [rawResult, setResult] = useState<JobQueryResult | null>(null);
  rawResultRef.current = rawResult;
  const [resultGeometry, setResultGeometry] = useState<AtlasMapGeometry>();
  const [resultData, setResultData] = useState<AtlasDataset | null>(null);
  const [resultIdentity, setResultIdentity] = useState<object | null>(null);
  const [listResultIdentity, setListResultIdentity] = useState<object | null>(null);
  const [recheckedSelection, setRecheckedSelection] = useState<{ data: AtlasDataset; identity: object; item: JobSearchItem }>();
  const [queryError, setQueryError] = useState("");
  const [querying, setQuerying] = useState(false);
  const [authHubOpen, setAuthHubOpen] = useState(false);
  const [authHubProvider, setAuthHubProvider] = useState<RecruitmentProvider>();
  const [intervenePlatforms, setIntervenePlatforms] = useState<string[]>([]);
  const embeddedRecruitment = platformCapability?.embedded === true;
  function showRecruitmentAccounts(provider?: RecruitmentProvider) {
    setAuthHubProvider(provider);
    setAuthHubOpen(true);
  }
  function openHarvestLogin() {
    showRecruitmentAccounts(embeddedRecruitment ? intervenePlatforms.map(recruitmentProviderForPlatform).find(Boolean) : undefined);
  }
  const [commandSection, setCommandSection] = useState<"filters" | "platforms" | "status" | null>(null);
  const commandOpen = commandSection !== null;
  const focusCommandSection = useCallback((section: NonNullable<typeof commandSection>) => {
    const target = workspace.current?.querySelector<HTMLElement>(`dialog[open] #atlas-settings-${section}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [workspace]);
  useEffect(() => {
    if (active && commandSection) focusCommandSection(commandSection);
  }, [active, commandSection, focusCommandSection]);
  const [collectionOpen, setCollectionOpen] = useState(false);
  const [readingRevision, setReadingRevision] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  useEffect(() => { setLocationReview(undefined); }, [selectedId, endpoint, token]);
  const [selectedBucketId, setSelectedBucketId] = useState<string>();
  const setBucket = useCallback((value: MapBucket | null) => setSelectedBucketId(value?.id), []);
  const [nearbySelection, setNearbySelection] = useState<{ kind: "company" | "office"; id: string; label: string }>();
  const [mapError, setMapError] = useState("");
  const [rotating, setRotating] = useState(false);
  const [mapPresentation, setMapPresentation] = useState<{ mode: AtlasViewMode; animate: boolean }>({ mode: "spatial", animate: false });
  const [mapKey, setMapKey] = useState(0);
  const [listPage, setListPage] = useState<JobQueryResult | null>(null);
  const [listItems, setListItems] = useState<JobSearchItem[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const paging = useRef<{ key: string; queryId: string; data?: AtlasDataset; options?: QueryOptions }>({ key: "", queryId: "" });
  const [mapZoom, setMapZoom] = useState(1.5);
  const camera = useRef<AtlasCamera | undefined>(undefined);
  const scene = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scene.current;
    if (!el || !active) return;
    let pointerDown = false;
    const flushDeferred = () => {
      mapInteractSettleTimerRef.current = null;
      mapInteractingRef.current = false;
      flushDeferredQueue();
    };
    const armSettle = (ms: number) => {
      mapInteractingRef.current = true;
      if (mapInteractSettleTimerRef.current !== null) clearTimeout(mapInteractSettleTimerRef.current);
      mapInteractSettleTimerRef.current = setTimeout(flushDeferred, ms);
    };
    const onPointerDown = () => {
      pointerDown = true;
      armSettle(4000);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!pointerDown) return;
      if (event.buttons === 0) {
        pointerDown = false;
        armSettle(180);
      }
    };
    const onPointerEnd = () => {
      if (!pointerDown) return;
      pointerDown = false;
      armSettle(180);
    };
    const onWheel = () => {
      armSettle(200);
    };
    const wsEl = workspace.current;
    const onScroll = () => {
      armSettle(400);
    };
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    el.addEventListener("pointermove", onPointerMove, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    wsEl?.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("pointerup", onPointerEnd, { passive: true });
    window.addEventListener("pointercancel", onPointerEnd, { passive: true });
    window.addEventListener("blur", onPointerEnd);
    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("wheel", onWheel);
      wsEl?.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      window.removeEventListener("blur", onPointerEnd);
      if (mapInteractSettleTimerRef.current !== null) {
        clearTimeout(mapInteractSettleTimerRef.current);
        mapInteractSettleTimerRef.current = null;
      }
      flushDeferred();
    };
  }, [active, workspace, flushDeferredQueue]);
  const [basemapId, setBasemapId] = useState("auto");
  const [focus, setFocus] = useState<AtlasMapFocus>();
  const [userLocationFix, setUserLocationFix] = useState<UserGeolocationFix | null>(null);
  const [scannedViewportCenter, setScannedViewportCenter] = useState<{
    longitude: number;
    latitude: number;
    label: string;
    placeLabel?: string;
    road?: string;
    district?: string;
    subdistrict?: string;
  } | null>(null);
  const [nearbyRawCompanies, setNearbyRawCompanies] = useState<NearbyCompanyHit[]>([]);
  const [nearbyLoading, setNearbyLoading] = useState(false);
  const [nearbyError, setNearbyError] = useState("");
  const [nearbyRadiusMeters, setNearbyRadiusMeters] = useState<number>(2_500);
  const [nearbyRadarCollapsed, setNearbyRadarCollapsed] = useState(false);
  const [nearbyRefreshSeq, setNearbyRefreshSeq] = useState(0);
  const [selectedNearbyCompanyId, setSelectedNearbyCompanyId] = useState<string | undefined>(undefined);
  const [focusNearbyCompany, setFocusNearbyCompany] = useState<{ id: string; requestId: string; longitude: number; latitude: number } | undefined>(undefined);
  const [locationSearch, setLocationSearch] = useState<{ jobId: string; locationId: string; result?: GeocodingResult; loading: boolean; error?: string }>();
  const locationAbort = useRef<AbortController | null>(null);
  const selectedCard = useRef<JobSearchItem | undefined>(undefined);
  const mapActivationAbort = useRef<AbortController | null>(null);
  useEffect(() => () => mapActivationAbort.current?.abort(), []);
  const queryAbort = useRef<AbortController | null>(null);
  const preview = baselinePreview?.endpoint === endpoint && baselinePreview.token === token ? baselinePreview : undefined;
  const hasBaselinePreview = Boolean(preview && !liveData);
  const data = dataMode === "demo" ? demo : dataMode === "live" ? liveData ?? preview?.dataset ?? null : localData;
  const connected = Boolean(liveData && connectedIdentity.current?.endpoint === endpoint && connectedIdentity.current.token === token);
  const backgroundEnrichment = useBackgroundEnrichment({
    endpoint, token, enabled: active && connected && dataMode === "live", currentRevision: liveData?.revision,
    onSnapshot: publishLiveSnapshot,
  });
  const harvestRecovery = useHarvestRecovery({
    endpoint, token, enabled: connected && dataMode === "live",
    onResume: async (input, checkpoint, signal) => {
      // This is the saved intent, not a new search. Update the scope guard before
      // restoring filters so their normal user-change effect cannot cancel it.
      liveMarketScope.current = { mode: input.view.mode, country: input.view.country };
      setMode(input.view.mode); setCountry(input.view.country);
      setText(input.keyword); setRegion(input.view.region); setRegionText(input.view.regionText);
      setChinaSelection(input.chinaSelection ?? {}); setSearchDepth(input.depth);
      await searchLivePlatformsOnly({ input, checkpoint, signal });
    },
  });
  const stoppingHarvest = harvestRecovery.state.phase === "stopping";
  const canActOnHarvestRecovery = Boolean(harvestRecovery.state.canResume && !sourceSearching && !stoppingHarvest);
  async function discardHarvestRecovery() {
    const recoveryId = harvestRecovery.state.recoveryId;
    if (!recoveryId || !canActOnHarvestRecovery) return;
    if (await confirmAction("丢弃这轮采集的本地恢复记录？已提交的请求仍可能入库，可通过重新读取索引核对。", {
      title: "丢弃采集恢复记录", confirmLabel: "丢弃恢复记录", danger: true,
    })) await harvestRecovery.discardPrevious(recoveryId);
  }
  const deferMapReferencesCommit = useCallback(
    (commit: () => void) => runWhenMapIdle("mapReferencesCommit", commit),
    [runWhenMapIdle],
  );
  const deferMetadataCommit = useCallback(
    (commit: () => void) => runWhenMapIdle("metadataCommit", commit),
    [runWhenMapIdle],
  );
  const mapReferences = useAtlasMapReferences({
    active,
    dataMode,
    connected,
    endpoint,
    token,
    snapshot: dataMode === "live" ? liveData : null,
    deferCommit: deferMapReferencesCommit,
  });
  const staleMapRefSyncRevision = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!active || dataMode !== "live" || !connected || !liveData || !mapReferences.stale) return;
    if (staleMapRefSyncRevision.current === liveData.revision) return;
    staleMapRefSyncRevision.current = liveData.revision;
    const abort = new AbortController();
    void readAtlasSnapshot(endpoint, token, { signal: abort.signal }).then(snapshot => {
      if (!abort.signal.aborted) publishLiveSnapshot(snapshot);
    }).catch(() => {});
    return () => abort.abort();
  }, [active, dataMode, connected, endpoint, token, liveData, mapReferences.stale, publishLiveSnapshot]);
  const searchableSources = useMemo(
    () => (connected ? liveData?.sources : [])?.filter((entry) => entry.enabled && entry.status === "active" && entry.entityType === "job-posting" && entry.runtime.includes("local-service") && entry.capabilities.includes("list-jobs") && entry.entryUrl) ?? [],
    [connected, liveData?.sources],
  );
  const selectedSearchSources = searchSourceId ? searchableSources.filter((entry) => entry.sourceId === searchSourceId) : searchableSources;
  const platformReady = platformCapability?.batch === "ready";
  const capabilityMessage = (capability?: PlatformCollectionCapabilities) => capability?.batch === "failed" ? "暂时无法读取招聘浏览器能力，请重新打开采集面板重试。"
    : capability?.batch === "not-configured" ? embeddedRecruitment ? "桌面招聘会话不可用，请重开 BetterMe 后重试。" : "未检测到招聘专用 Chrome 或 Edge。"
    : capability?.batch === "unavailable" ? "当前运行环境未提供招聘浏览器采集。"
    : capability ? "" : "正在检查招聘浏览器能力…";
  const platformCapabilityMessage = capabilityMessage(platformCapability);
  const preferredChannel = collectionChannel ?? (platformReady && Boolean(text.trim()) && !searchSourceId
    ? selectedSearchSources.length ? "both" : "platforms" : "configured");
  const effectiveChannel = preferredChannel === "both" && !platformReady ? "configured" : preferredChannel;
  useEffect(() => {
    if (!active || !(commandOpen || authHubOpen || (connected && (collectionOpen || Boolean(readRuntimeConnection()))))) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]);
    void readPlatformCollectionCapabilities(signal).then(result => {
      if (!abort.signal.aborted) setPlatformCapability(result);
    }).catch(() => {
      if (!abort.signal.aborted) setPlatformCapability({ batch: "failed", dedicated: false });
    });
    return () => abort.abort();
  }, [active, connected, collectionOpen, commandOpen, authHubOpen]);
  const reviewSource = sourceReview ? liveData?.sources.find((entry) => entry.sourceId === sourceReview.sourceId) : undefined;
  useEffect(() => { setSourceReview(undefined); setCardReview(undefined); }, [endpoint, token]);
  const emptyIndex = !!data && !data.jobs.length;
  const dataLoading = connecting || (dataMode === "local" && localLoading);
  useEffect(() => {
    if (!active) return;
    setPublicationNow((prev) => {
      const parsed = Date.parse(prev);
      return Number.isFinite(parsed) && Date.now() - parsed < 60_000 ? prev : new Date().toISOString();
    });
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      setPublicationNow(new Date().toISOString());
    }, 60000);
    return () => clearInterval(timer);
  }, [active]);
  const lastProjectedLocalRevisionRef = useRef<number | null>(null);
  useEffect(() => {
    if (!active || dataMode !== "local") return;
    const snapshot = readOpportunityLibrary();
    if (snapshot.error) {
      lastProjectedLocalRevisionRef.current = null;
      setLocalError(snapshot.error);
      setLocalLoading(false);
      return;
    }
    if (
      lastProjectedLocalRevisionRef.current === snapshot.library.revision &&
      localData?.revision === snapshot.library.revision
    ) {
      return;
    }
    const abort = new AbortController();
    setLocalLoading(true); setLocalError("");
    void projectLocalOpportunities(snapshot.library, { signal: abort.signal }).then((projection) => {
      if (!abort.signal.aborted) {
        lastProjectedLocalRevisionRef.current = projection.dataset.revision;
        setLocalData((current) => current?.revision === projection.dataset.revision ? current : projection.dataset);
        setLocalWarnings(projection.warnings.length);
        setLocalLoading(false);
      }
    }, (error: unknown) => { if (!abort.signal.aborted) { setLocalError(error instanceof Error ? error.message : "无法读取当前机会库。"); setLocalLoading(false); } });
    return () => abort.abort();
  }, [active, dataMode, localReload, localData?.revision]);
  const metadataScope = useMemo(() => ({ dataMode, endpoint, token }), [dataMode, endpoint, token]);
  const computedMetadata = useComputedAtlasMetadata(
    data,
    { anchor, now: publicationNow, includeEstimates: true, allowCityEstimate: true, workCountryCodes: country ? [country] : mode === "domestic" ? (chinaSelection.provinceCode && ["HK", "MO", "TW"].includes(chinaSelection.provinceCode) ? [chinaSelection.provinceCode] : countryCatalog.domesticCountryCodes) : [] },
    "",
    metadataScope,
    deferMetadataCommit,
  );
  const coverage = computedMetadata.coverage;
  const resumeMatchActive = Boolean(
    resumeMatchQuery && text.trim().toLowerCase() === resumeMatchQuery.toLowerCase(),
  );
  function toggleResumeMatch() {
    if (!resumeMatchQuery) return;
    if (resumeMatchActive) {
      setText("");
      return;
    }
    setText(resumeMatchQuery);
    setSelectedBucketId(undefined);
    setPrecisionPick(undefined);
    setPrefillNotice(`已按当前简历方向「${resumeMatchQuery}」筛选已收录岗位`);
    if (prefillTimer.current) clearTimeout(prefillTimer.current);
    prefillTimer.current = setTimeout(() => setPrefillNotice(null), 3600);
  }
  function applyResumePrefill() {
    if (!resumePrefill.hasResumeData) return;
    if (resumePrefill.targetRole) {
      setText(resumePrefill.targetRole);
    }
    if (resumePrefill.mode === "domestic" && resumePrefill.chinaSelection.provinceCode) {
      setMode("domestic");
      setChinaSelection(resumePrefill.chinaSelection);
      setCountry("");
      setRegion("");
      setRegionText("");
    } else if (resumePrefill.countryCode) {
      setMode("global");
      setCountry(resumePrefill.countryCode);
      setChinaSelection({});
      setRegion("");
      setRegionText("");
    }
    if (resumePrefill.salaryMinWan && !salaryMin && coverage.salary.supported) {
      setSalaryMin(resumePrefill.salaryMinWan);
    }
    setPrefillNotice(`已参考当前简历自动填入：${resumePrefill.summaryLabel}`);
    if (prefillTimer.current) clearTimeout(prefillTimer.current);
    prefillTimer.current = setTimeout(() => setPrefillNotice(null), 4000);
  }
  const coverageCountriesKey = coverage.country.values.join(",");
  const countries = useMemo(
    () =>
      [...new Set([...countryCatalog.countries, ...(coverageCountriesKey ? coverageCountriesKey.split(",") : [])])].sort(
        (a, b) => ZH_COLLATOR.compare(countryName(a), countryName(b)),
      ),
    [coverageCountriesKey],
  );
  const countryOptions = useMemo(() => countries.map(code => <option key={code} value={code}>{countryName(code)}</option>), [countries]);
  const originsKey = coverage.controller.values.join(",");
  const origins = useMemo(() => (originsKey ? originsKey.split(",") : []), [originsKey]);
  const originOptions = useMemo(() => origins.map(code => <option key={code} value={code}>{countryName(code)}</option>), [origins]);
  // Non-mainland controller jurisdictions for 外企 views & region sub-filters:
  // HK/MO/TW stay consistently grouped as non-mainland (matching 港新台) while CN is mainland domestic control.
  const foreignOrigins = useMemo(
    () => origins.filter((c) => c !== "CN" && c !== "unknown"),
    [origins],
  );
  const foreignFilterMissingControllerEvidence = Boolean(
    (mncView === "china-mnc" || mncView === "remote-apac" || isForeignOriginFilter(origin))
    && (!coverage.controller.supported || foreignOrigins.length === 0),
  );
  const regions = coverage.region.options.filter((entry) => !country || entry.countryCodes.includes(country));
  const chinaFilter = useMemo(() => buildChinaRegionFilter(chinaSelection), [chinaSelection]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    if (mode === "domestic" && chinaSelection.provinceCode) {
      resolveAdminBoundaryHighlight(chinaSelection, theme, controller.signal)
        .then((boundary) => {
          if (!cancelled) setAdminBoundary(boundary);
        })
        .catch(() => {
          if (!cancelled) setAdminBoundary(null);
        });
    } else {
      setAdminBoundary(null);
    }
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [mode, chinaSelection, theme]);

  const chinaCities = useMemo(() => getChinaCities(chinaSelection.provinceCode ?? ""), [chinaSelection.provinceCode]);
  const chinaDistricts = useMemo(
    () => getChinaDistricts(chinaSelection.provinceCode ?? "", chinaSelection.cityCode ?? ""),
    [chinaSelection.provinceCode, chinaSelection.cityCode],
  );
  const mapLevel = mapZoom >= 10 ? "location" : "city";
  const [pageSize, setPageSize] = useState<number>(30);
  function planSearch(companyName?: string) {
    return createAtlasSearchPlan({
      keyword: companyName ?? text,
      companyName,
      configuredCompanies: selectedSearchSources.flatMap(entry => typeof entry.options?.companyName === "string" ? [entry.options.companyName] : []),
      sourceId: searchSourceId || undefined,
      mode, country, region, regionText,
      regionLabel: region ? regions.find(entry => entry.id === region)?.label ?? region : "",
      chinaSelection,
      depth: searchDepth,
    });
  }
  const currentSearchPlan = planSearch();
  const liveSearchRegion = currentSearchPlan.harvestInput.region;
  const liveSearchKeyword = currentSearchPlan.harvestInput.keyword;
  const liveSearchDistrictCode = currentSearchPlan.platform.districtCode;
  const liveHarvestQuery = useMemo(() => {
    return { keyword: liveSearchKeyword, region: liveSearchRegion || undefined,
      ...harvestMarketScope(mode, country),
      ...(mode === "domestic" ? { regionGroups: chinaFilter.workRegionGroups,
        countryCodes: chinaFilter.workCountryCodes.length ? chinaFilter.workCountryCodes : countryCatalog.domesticCountryCodes } : {}),
      ...(liveSearchDistrictCode ? { districtCode: liveSearchDistrictCode } : {}) };
  }, [liveSearchKeyword, liveSearchRegion, liveSearchDistrictCode, mode, country, chinaFilter]);
  const rawLiveCards = liveHarvest?.cards;
  const capturedQuery = liveHarvest?.query;
  const scopedCards = useMemo(() => rawLiveCards && capturedQuery ? scopeLiveHarvestCards(rawLiveCards, capturedQuery) : null, [rawLiveCards, capturedQuery]);
  const scopedLiveHarvest = useMemo(() => liveHarvest && scopedCards ? { ...liveHarvest, cards: scopedCards.matching,
    totalCards: scopedCards.matching.length, scopeSummary: { capturedCards: liveHarvest.cards.length, outside: scopedCards.outside, unknown: scopedCards.unknown } } : null, [liveHarvest, scopedCards]);
  const liveScopeActive = Boolean(preferLiveResults && liveHarvest && matchesLiveHarvestQuery(liveHarvest, liveHarvestQuery));
  const linkableLiveCards = useMemo(() => {
    const conflicts = new Set(harvestImportFailures.flatMap(failure => failure.conflict ? [liveCardIdentity(failure.conflict.url)] : []));
    return (scopedCards?.matching ?? []).filter(entry => !conflicts.has(liveCardIdentity(entry.card.url, entry.provider)));
  }, [scopedCards, harvestImportFailures]);
  const liveIndexJobIds = useMemo(() => {
    if (!data || (liveConfirmedJobIds.size === 0 && linkableLiveCards.length === 0)) return EMPTY_STRING_ARRAY;
    const linkedIds = new Set(selectHarvestIndexJobIds(data, linkableLiveCards));
    return data.jobs.filter(job => liveConfirmedJobIds.has(job.id) || linkedIds.has(job.id)).map(job => job.id);
  }, [data, liveConfirmedJobIds, linkableLiveCards]);
  const indexedLiveUrls = useMemo(() => {
    if (!data || liveIndexJobIds.length === 0 || linkableLiveCards.length === 0) return EMPTY_STRING_SET;
    const ids = new Set(liveIndexJobIds);
    const listingIds = new Set(data.jobs.filter(job => ids.has(job.id)).flatMap(job => job.listingIds));
    const identities = new Set(data.listings.filter(listing => listingIds.has(listing.id) && listing.canonicalUrl).map(listing => liveCardIdentity(listing.canonicalUrl!)));
    return new Set(linkableLiveCards.filter(entry => identities.has(liveCardIdentity(entry.card.url, entry.provider))).map(entry => entry.card.url));
  }, [data, liveIndexJobIds, linkableLiveCards]);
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
  const nearbyScope = useMemo(() => !nearbySelection ? undefined : nearbySelection.kind === "company"
    ? nearbyCompanies.find(company => company.id === nearbySelection.id)?.officeJobs
    : resolveNearbyOfficeScope(data, activeRadarTarget, nearbyRadiusMeters, nearbySelection.id),
  [nearbySelection, nearbyCompanies, data, activeRadarTarget, nearbyRadiusMeters]);
  const commuteState = useAtlasCommuteState();
  const commuteFilterOrigin = useMemo(
    () =>
      commuteState.activeAnchor?.coordinates ??
      (anchor
        ? { latitude: anchor.latitude, longitude: anchor.longitude, coordinateSystem: "WGS84" as const }
        : undefined),
    [commuteState.activeAnchor?.coordinates, anchor],
  );
  const commuteFilteredJobIds = useMemo(() => {
    if (
      commuteState.lens !== "commute" ||
      commuteState.prefs.maxCommuteMinutes === undefined ||
      !commuteFilterOrigin ||
      !data
    ) {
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
      if (!liveScopeActive) {
        base = ids;
      } else {
        const live = new Set(liveIndexJobIds);
        base = ids.filter(id => live.has(id));
      }
    }
    if (!commuteFilteredJobIds) return base;
    if (!base) return commuteFilteredJobIds;
    const allowed = new Set(commuteFilteredJobIds);
    return base.filter(id => allowed.has(id));
  }, [nearbySelection, nearbyScope, liveScopeActive, liveIndexJobIds, commuteFilteredJobIds]);
  const distancePresetKm = distanceFilter.endsWith("km") ? Number(distanceFilter.slice(0, -2)) : undefined;
  const distanceLimit = maxKm
    ? Math.min(Number(maxKm), distancePresetKm ?? Infinity)
    : distancePresetKm;
  const salaryBand = SalaryBandSchema.safeParse(salaryFilter).data;
  const publicationFilter = PublicationFilterSchema.safeParse(pubFilter).data;
  const query = useMemo<JobQueryInput>(() => {
    const effectiveOrigin = (mncView === "china-mnc" || mncView === "remote-apac") && !isForeignOriginFilter(origin)
      ? "FOREIGN_ALL"
      : origin;
    return {
      jobIds: scopedJobIds,
      ...(nearbySelection ? { locationIds: nearbyScope?.locationIds ?? [],
        ...(nearbySelection.kind === "company" ? { statuses: ["open"] } : {}) } : {}),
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
                  : ["__empty_platform__"]
              )
          : [],
      salary: { range: salaryMin || salaryMax ? { min: salaryMin ? Number(salaryMin) * 10000 : undefined, max: salaryMax ? Number(salaryMax) * 10000 : undefined } : undefined, metric: "min", includeEstimates: true, includeUnknown: !salaryMin && !salaryMax },
      distance: anchor ? {
        anchorRef: anchor.ref,
        maxKm: distanceLimit,
        allowCityEstimate: distanceFilter !== "exact",
        includeUnknown: distanceLimit === undefined && distanceFilter !== "exact",
        requireExact: distanceFilter === "exact" || undefined,
      } : undefined,
      sort: { field: sort === "distance" && (liveScopeActive || !anchor) ? "relevance" : sort, direction },
      mapLevel: "location", page: { limit: pageSize },
      // The card view uses the current collection scope and ignores hidden index filters.
      ...(liveScopeActive ? {
        search: undefined, keywordLeadsOnly: undefined, publication: undefined, salaryBand: undefined,
        workModes: [], remoteEligibleRegionGroups: undefined,
        employmentSignals: undefined, workArrangementSignals: undefined, englishSignals: undefined, teamRoleSignals: undefined,
        controllerJurisdictions: [], ownershipKinds: [], sourceIds: [], salary: undefined, distance: undefined,
      } : {}),
    };
  }, [text, mode, mncView, country, region, regionText, chinaFilter, origin, foreignOrigins, ownership, source, platformFilter,
    data?.sources, salaryMin, salaryMax, salaryBand, publicationFilter, anchor, distanceLimit, distanceFilter,
    sort, direction, includeUnclassified, pageSize, liveScopeActive, scopedJobIds, nearbySelection, nearbyScope, aiPenetratedOnly,
    employmentSignalFilter, hybridOnly, englishEnvOnly, rndCenterOnly]);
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
  // Keep a coherent prior projection visible while the same query catches up.
  // A different filter, mode or connection never inherits this stale view.
  const result = data && resultIdentity === queryIdentity ? rawResult : null;
  const displayedData = result ? resultData : data;
  const presentListing = useMemo(() => displayedData ? createAtlasListingPresenter(displayedData, { now: publicationNow }) : undefined, [displayedData, publicationNow]);
  const locatedBuckets = useMemo(() => (result?.mapBuckets ?? []).filter(isMappableOfficeBucket), [result?.mapBuckets]);
  const bucket = selectedBucketId ? locatedBuckets.find(entry => entry.id === selectedBucketId) ?? null : null;
  useEffect(() => {
    if (result && resultData === data && selectedBucketId && !bucket) setSelectedBucketId(undefined);
  }, [result, resultData, data, selectedBucketId, bucket]);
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
    return {
      mappableJobIds: jobIds,
      mappableLocationCount: locationIds.size,
      mappableCoordinateCount: coordinates.size,
    };
  }, [locatedBuckets]);
  const mappableJobCount = mappableJobIds.size;
  const noPreciseLocationJobCount = Math.max(0, (result?.totalJobs ?? 0) - mappableJobCount);
  const cityReferences = useMemo(() => (result?.mapBuckets ?? []).filter(entry => entry.positionBasis === 'city-reference' && Number.isFinite(entry.longitude) && Number.isFinite(entry.latitude)), [result?.mapBuckets]);
  const cityReferenceJobCount = useMemo(() => new Set(cityReferences.flatMap(entry => entry.jobIds)).size, [cityReferences]);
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
  const penetratedCount = penetrationResult?.data === data && penetrationResult?.query === query
    ? penetrationResult.count : 0;
  useEffect(() => {
    if (!data || !query.search?.text) { setPenetrationResult(undefined); return; }
    const abort = new AbortController();
    // Apply the same geographical, salary and publication filters as the map.
    void queryAtlasPage(data, { ...query, keywordLeadsOnly: true, page: { limit: 1 } }, queryOptions, { signal: abort.signal })
      .then(({ page }) => { if (!abort.signal.aborted) setPenetrationResult({ data, query, count: page.totalJobs }); })
      .catch(() => { if (!abort.signal.aborted) setPenetrationResult(undefined); });
    return () => abort.abort();
  }, [data, query, queryOptions]);

  const grades = useMemo(() => officeGrades(locatedBuckets), [locatedBuckets]);
  const [precisionPick, setPrecisionPick] = useState<{ query: typeof queryIdentity; key: string }>();
  const picked = precisionPick?.query === queryIdentity && !bucket && !liveScopeActive ? precisionPick.key : undefined;
  const cityPick = cityReferences.find(entry => entry.id === picked);
  const levelPick = picked && Object.hasOwn(precisionLabels, picked) ? picked as Precision : undefined;
  const pickPrecisionRef = useRef((key: string) => {
    setBucket(null);
    setPreferLiveResults(false);
    setPrecisionPick(picked === key ? undefined : { query: queryIdentity, key });
  });
  pickPrecisionRef.current = (key: string) => {
    setBucket(null);
    setPreferLiveResults(false);
    setPrecisionPick(picked === key ? undefined : { query: queryIdentity, key });
  };
  const pickPrecision = useCallback((key: string) => {
    pickPrecisionRef.current(key);
  }, []);
  const gradeIds = useMemo(() => !levelPick ? undefined : levelPick === 'unresolved' ? displayedData?.jobs.filter(job => !grades.has(job.id)).map(job => job.id) : [...grades].filter(([, grade]) => grade === levelPick).map(([id]) => id), [grades, displayedData, levelPick]);
  const selectedIdsKey = JSON.stringify(bucket?.jobIds ?? cityPick?.jobIds ?? gradeIds ?? null);
  const effectiveSelectedJobIds = useMemo(() => JSON.parse(selectedIdsKey) as string[] | null, [selectedIdsKey]) ?? undefined;
  const listIdentity = useMemo(() => ({ queryIdentity, selectedIdsKey, bucketId: bucket?.id }), [queryIdentity, selectedIdsKey, bucket?.id]);

  const selectionKey = JSON.stringify({ ...query, ...(liveScopeActive ? { jobIds: "current-live-scope" } : {}), mapLevel: "city", sort: undefined, aiPenetratedOnly });
  useEffect(() => { setAiBannerDismissed(false); }, [text]);
  useEffect(() => { mapActivationAbort.current?.abort(); cancelOfficeFocus(); setOfficeReview(undefined); setLocationChoices(undefined); setBucket(null); setSelectedId(""); setFocus(undefined); locationAbort.current?.abort(); locationAbort.current = null; setLocationSearch(undefined); }, [selectionKey, dataMode, setBucket]);
  useEffect(() => { if (!active) { cancelOfficeFocus(); setOfficeReview(undefined); setLocationChoices(undefined); } }, [active]);
  useEffect(() => { cancelOfficeFocus(); }, [endpoint, token]);
  useEffect(() => { setBucket(null); setNearbySelection(undefined); recoveredOfficeSelection.current = undefined; selectedCard.current = undefined; setSelectedId(""); setLocationReview(undefined); setOfficeReview(undefined); setLocationChoices(undefined); setFocus(undefined); locationAbort.current?.abort(); locationAbort.current = null; setLocationSearch(undefined); }, [dataMode, endpoint, token, setBucket]);
  // Version-bound editing proposals must expire, but an unrelated ingestion
  // commit must not close the reading pane. The settled query rechecks selection.
  useEffect(() => { setLocationReview(undefined); setOfficeReview(undefined); setLocationChoices(undefined); locationAbort.current?.abort(); locationAbort.current = null; setLocationSearch(undefined); }, [data]);
  useEffect(() => {
    setFocus(current => current?.positionBasis === "city-reference" ? undefined : current);
    if (selectedCard.current?.mapReferences?.length && recoveredOfficeSelection.current?.data !== data) { selectedCard.current = undefined; setSelectedId(""); setLocationReview(undefined); }
  }, [mapReferences.result, data]);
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
    const abort = new AbortController(); queryAbort.current = abort;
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
      ? `${paging.current.queryId}:${pageIndex * pageSize}` : undefined;
    setQuerying(true); setQueryError("");
    const timer = setTimeout(() => {
      void queryAtlasPage(data, query, queryOptions, { signal: abort.signal, ...(cursor ? { cursor } : { pageIndex }), selectedJobIds: effectiveSelectedJobIds }).then((next) => {
        if (abort.signal.aborted || paging.current.key !== listKey) return;
        const applyQueryPage = () => {
          if (abort.signal.aborted || paging.current.key !== listKey) return;
          paging.current.queryId = next.page.queryId; paging.current.data = data; paging.current.options = queryOptions;
          if (next.pageIndex !== undefined && next.pageIndex !== pageIndex) setPageIndex(next.pageIndex);
          const commitListState = () => {
            if (abort.signal.aborted || paging.current.key !== listKey) return;
            setListResultIdentity(listIdentity);
            setListPage(next.page);
            setListItems(next.page.items);
            setQuerying(false);
          };
          if (
            next.summary.totalJobs > 500 &&
            !IS_HAPPY_DOM_ENV &&
            typeof window !== "undefined"
          ) {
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
      }, (error: unknown) => {
        if (abort.signal.aborted || paging.current.key !== listKey) return;
        const stale = error instanceof Error && error.message.includes("请从第一页");
        if (stale && pageIndex !== 0) { paging.current.queryId = ""; setPageIndex(0); setQuerying(false); return; }
        // A rejected browse snapshot has no new results. Keep the last coherent
        // projection for the same query while the user refreshes the index.
        if (!(error instanceof AtlasClientError && error.code === "stale-snapshot")) {
          setResult(null); setListPage(null); setListItems([]);
        }
        setQuerying(false); setQueryError(error instanceof Error ? error.message : "查询失败");
      });
    }, hasBaselinePreview || !typedChanged ? 0 : 120);
    return () => { abort.abort(); clearTimeout(timer); cancelListFrame(); deferredTasks.delete("queryResult"); };
  }, [data, dataMode, query, queryKey, queryIdentity, listIdentity, queryOptions, selectedIdsKey, pageIndex, pageSize, selectionKey, effectiveSelectedJobIds, aiPenetratedOnly, hasBaselinePreview, runWhenMapIdle, text, regionText, salaryMin, salaryMax, maxKm]);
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
      queryAtlasPage(
        data,
        {
          search: { text: keyword, mode: "fuzzy" },
          market: "domestic",
          includeUnknownLocations: false,
          workCountryCodes: countryCatalog.domesticCountryCodes,
          page: { limit: 1 },
        },
        queryOptions,
        { signal: abort.signal },
      ),
      queryAtlasPage(
        data,
        {
          search: { text: keyword, mode: "fuzzy" },
          market: "global",
          includeUnknownLocations: true,
          workCountryCodes: [],
          page: { limit: 1 },
        },
        queryOptions,
        { signal: abort.signal },
      ),
    ]).then(([domesticRes, globalRes]) => {
      if (cancelled || abort.signal.aborted) return;
      setBroaderCounts({
        domestic: domesticRes.summary.totalJobs,
        global: globalRes.summary.totalJobs,
      });
    }, () => {
      if (!cancelled) setBroaderCounts(null);
    });
    return () => {
      cancelled = true;
      abort.abort();
    };
  }, [querying, data, text, result?.totalJobs, queryOptions]);
  useEffect(() => () => { connectionAbort.current?.abort(); devBootstrapAbort.current?.abort(); searchAbort.current?.abort(); locationAbort.current?.abort(); officeFocusAbort.current?.abort(); }, []);

  const connect = useCallback(async (identity: AtlasConnectionIdentity, remember: boolean) => {
    searchAbort.current?.abort();
    locationAbort.current?.abort(); locationAbort.current = null; setLocationSearch(undefined);
    connectionAbort.current?.abort();
    deferredMapIdleTasksRef.current.delete("baselinePreview");
    deferredMapIdleTasksRef.current.delete("connectSnapshot");
    const abort = new AbortController(); connectionAbort.current = abort;
    setSourcesOpen(false); setReconciliationOpen(false); setSourceReview(undefined); setCardReview(undefined); setLocationReview(undefined);
    setBaselinePreview(current => current?.endpoint === identity.endpoint && current.token === identity.token ? current : undefined);
    setConnecting(true); setConnectionError(""); setConnectionNotice(""); setDataMode("live");
    setAutoReconnect(false);
    const timeout = setTimeout(() => abort.abort(), 120_000);
    let emittedInitialPreview = false;
    let pendingPreview: { dataset: AtlasDataset; progress: BaselineProgress } | undefined;
    let previewThrottleTimer: ReturnType<typeof setTimeout> | undefined;
    const clearPreviewThrottle = () => {
      if (previewThrottleTimer !== undefined) {
        clearTimeout(previewThrottleTimer);
        previewThrottleTimer = undefined;
      }
      pendingPreview = undefined;
    };
    try {
      const snapshot = await readAtlasSnapshot(identity.endpoint, identity.token, { signal: abort.signal,
        onProgress: (dataset, progress) => {
          if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
          if (!emittedInitialPreview) {
            emittedInitialPreview = true;
            runWhenMapIdle("baselinePreview", () => {
              if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
              setBaselinePreview({ dataset, progress, ...identity });
            });
            return;
          }
          pendingPreview = { dataset, progress };
          if (previewThrottleTimer === undefined) {
            previewThrottleTimer = setTimeout(() => {
              previewThrottleTimer = undefined;
              const nextPreview = pendingPreview;
              pendingPreview = undefined;
              if (!nextPreview || connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
              runWhenMapIdle("baselinePreview", () => {
                if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
                startTransition(() => {
                  setBaselinePreview({ ...nextPreview, ...identity });
                });
              });
            }, 520);
          }
        },
      });
      clearPreviewThrottle();
      deferredMapIdleTasksRef.current.delete("baselinePreview");
      if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
      restoreConnection.current = false;
      const sameConnection = connectedIdentity.current?.endpoint === identity.endpoint && connectedIdentity.current?.token === identity.token;
      connectedIdentity.current = identity;
      reconnectAttempts.current = 0;
      if (remember && !writeAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", ...identity })) setConnectionNotice("本次已连接；浏览器未允许保存标签页会话，刷新后需要重新连接。");
      const commitConnectedSnapshot = () => {
        if (connectionAbort.current !== abort || abort.signal.aborted || devAutoConnectSuppressed.current) return;
        setLiveData(current => sameConnection && current && current.revision > snapshot.revision ? current : snapshot);
        setBaselinePreview(undefined);
        setDataMode("live");
        setSelectedId("");
        setSettings(null);
        setSourceSearchMessage("");
        setSourceSearchError("");
      };
      if (!activeRef.current || mapInteractingRef.current) {
        runWhenMapIdle("connectSnapshot", commitConnectedSnapshot);
      } else {
        deferredMapIdleTasksRef.current.delete("connectSnapshot");
        commitConnectedSnapshot();
      }
    } catch (error) {
      clearPreviewThrottle();
      if (connectionAbort.current === abort) {
        restoreConnection.current = false;
        const retry = Boolean(devJobIndex) && shouldAutoReconnectAtlas(error, abort.signal.aborted);
        setAutoReconnect(retry);
        setConnectionError(`${remember ? "" : "未能恢复本机索引连接，仍保留本机索引视图；请重试或检查连接设置。"}${abort.signal.aborted ? "连接超时或已取消。请确认本机岗位服务正在运行。" : error instanceof Error ? error.message : "无法连接本机服务。"}${retry ? " 服务恢复后将自动重连。" : ""}`);
      }
    } finally { clearPreviewThrottle(); clearTimeout(timeout); if (connectionAbort.current === abort) setConnecting(false); }
  }, [devJobIndex, runWhenMapIdle]);
  useEffect(() => {
    if (!active || !restoreConnection.current || initialConnection?.dataMode !== "live") return;
    void connect(initialConnection, false);
    const abort = connectionAbort.current;
    return () => { if (connectionAbort.current === abort) { connectionAbort.current = null; abort?.abort(); setConnecting(false); } };
  }, [active, initialConnection, connect]);
  const bootstrapDevIndex = useCallback(async (signal?: AbortSignal) => {
    if (!devJobIndex || devAutoConnectSuppressed.current || readAtlasDevAutoConnectSuppressed()) return;
    const abort = new AbortController();
    const stop = () => abort.abort();
    signal?.addEventListener("abort", stop, { once: true });
    devBootstrapAbort.current = abort;
    setDataMode("live"); setConnecting(true); setAutoReconnect(false); setConnectionError(""); setConnectionNotice("正在准备本机岗位索引…");
    try {
      const result = await devJobIndex(abort.signal);
      if (abort.signal.aborted || devAutoConnectSuppressed.current) {
        if (!connectedIdentity.current && devBootstrapAbort.current === abort) setConnecting(false);
        return;
      }
      if (!result?.ok) {
        setConnecting(false); setConnectionNotice("");
        const retry = !result || !/令牌|来源|Origin|拒绝|占用/.test(result.error);
        setAutoReconnect(retry);
        setConnectionError(`${result ? result.error : "本地开发服务没有返回岗位索引连接。请确认当前页面由本机开发服务打开。"}${retry ? " 服务恢复后将自动重连。" : ""}`);
        return;
      }
      setEndpoint(result.endpoint); setToken(result.token);
      await connect({ endpoint: result.endpoint, token: result.token }, true);
    } catch (error) {
      if (abort.signal.aborted || devAutoConnectSuppressed.current) {
        if (!connectedIdentity.current && devBootstrapAbort.current === abort) setConnecting(false);
        return;
      }
      setConnecting(false); setConnectionNotice("");
      const retry = error instanceof TypeError;
      setAutoReconnect(retry);
      setConnectionError(`${error instanceof Error && error.message ? error.message : "无法准备本机岗位索引。"}${retry ? " 服务恢复后将自动重连。" : ""}`);
    } finally {
      signal?.removeEventListener("abort", stop);
      if (devBootstrapAbort.current === abort) devBootstrapAbort.current = null;
    }
  }, [connect, devJobIndex]);
  useEffect(() => {
    if (!active || !devJobIndex || !autoReconnect || connecting || devAutoConnectSuppressed.current || readAtlasDevAutoConnectSuppressed()) return;
    const delay = Math.min(3_000 * 2 ** Math.min(reconnectAttempts.current++, 4), 48_000);
    const timer = setTimeout(() => { void bootstrapDevIndex(); }, delay);
    return () => clearTimeout(timer);
  }, [active, autoReconnect, connecting, devJobIndex, bootstrapDevIndex]);
  const devBootstrapMountedAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    devBootstrapMountedAbortRef.current?.abort();
    devBootstrapMountedAbortRef.current = null;
  }, []);
  useEffect(() => {
    // An aborted bootstrap (React StrictMode remount or a cancelled mount) has not cleared its
    // ref yet; treating it as in-flight would leave the page stuck on "正在准备本机岗位索引…".
    const bootstrapInFlight = Boolean(devBootstrapAbort.current && !devBootstrapAbort.current.signal.aborted);
    if (!active || !devJobIndex || initialConnection || connectedIdentity.current || bootstrapInFlight || devAutoConnectSuppressed.current || readAtlasDevAutoConnectSuppressed()) return;
    if (!devBootstrapMountedAbortRef.current || devBootstrapMountedAbortRef.current.signal.aborted) {
      devBootstrapMountedAbortRef.current = new AbortController();
    }
    void bootstrapDevIndex(devBootstrapMountedAbortRef.current.signal);
  }, [active, devJobIndex, initialConnection, bootstrapDevIndex]);
  function cancelConnection() {
    setAutoReconnect(false); reconnectAttempts.current = 0;
    restoreConnection.current = false;
    deferredMapIdleTasksRef.current.delete("baselinePreview");
    deferredMapIdleTasksRef.current.delete("connectSnapshot");
    deferredMapIdleTasksRef.current.delete("publishLiveSnapshot");
    const abort = connectionAbort.current; connectionAbort.current = null; abort?.abort();
    searchAbort.current?.abort(); setConnecting(false); setBaselinePreview(undefined);
    setLiveHarvest(null); setLiveConfirmedJobIds(new Set());
    locationAbort.current?.abort(); locationAbort.current = null; setLocationSearch(undefined);
    setSourcesOpen(false); setReconciliationOpen(false); setSourceReview(undefined); setCardReview(undefined); setLocationReview(undefined);
  }
  function changeConnection(field: "endpoint" | "token", value: string) {
    cancelConnection(); clearAtlasConnectionSession(); connectedIdentity.current = null;
    setLiveData(null); setConnectionError(""); setConnectionNotice("连接资料已更改，请重新连接并读取索引。");
    if (field === "endpoint") setEndpoint(value); else setToken(value);
  }
  function chooseDataMode(next: AtlasDataMode) {
    cancelConnection(); setDataMode(next); setConnectionError(""); setConnectionNotice(""); resetFilters();
    if (next === "live" && connectedIdentity.current) writeAtlasConnectionSession({ schemaVersion: 1, dataMode: next, ...connectedIdentity.current });
    else if (next !== "live") writeAtlasConnectionSession({ schemaVersion: 1, dataMode: next });
    else { clearAtlasConnectionSession(); setSettings("connection"); }
  }
  function disconnect() {
    devAutoConnectSuppressed.current = true; writeAtlasDevAutoConnectSuppressed(); devBootstrapAbort.current?.abort();
    cancelConnection(); clearAtlasConnectionSession(); connectedIdentity.current = null;
    setToken(""); setLiveData(null); setDataMode("local"); setConnectionError(""); setConnectionNotice("已断开本机索引，并清除当前标签页的会话连接。");
  }
  const liveMarketScope = useRef({ mode, country });
  const cancelHarvestRecovery = harvestRecovery.cancel;
  useEffect(() => {
    if (liveMarketScope.current.mode === mode && liveMarketScope.current.country === country) return;
    liveMarketScope.current = { mode, country };
    void cancelHarvestRecovery().catch(() => { /* Its independent status remains actionable. */ });
    searchAbort.current?.abort();
    searchAbort.current = null;
    setLiveHarvest(null);
    setLiveConfirmedJobIds(new Set());
    setLiveCommitStats(undefined);
    setSourceSearching(false);
    setHarvestFailed(false);
    setHarvestCancelled(false);
    setHarvestImportFailures([]);
    setHarvestFailureMessage(undefined);
    setHarvestStage({ stage: "intent-expansion", stageIndex: 1, totalStages: 5, message: "准备本轮实时搜索请求" });
    setSourceSearchMessage("");
    setSourceErrorDismissed(false);
    setSourceSearchError("");
  }, [mode, country, cancelHarvestRecovery]);

  async function searchLivePlatformsOnly(restored?: { input: HarvestRunInput; checkpoint: HarvestCheckpoint; signal: AbortSignal }, selectedProviders?: readonly RecruitmentProvider[]) {
    if (!restored && stoppingHarvest) return;
    if (!restored && !text.trim()) { setSourceSearchMessage("先填写招聘平台检索关键词。"); return; }
    if (!connected) {
      setSettings("connection");
      setSourceSearchMessage("先连接本机来源服务，再执行全网平台实时抓取入库。");
      return;
    }
    if ((restored?.input.keyword ?? text).trim().length > 300) {
      setSourceErrorDismissed(false);
      setSourceSearchError("来源搜索关键词最多 300 个字符。");
      return;
    }
    const visualFallback = !restored?.input.providers && !selectedProviders && allowVisualFallback;
    setAllowVisualFallback(false);
    searchAbort.current?.abort();
    const abort = new AbortController();
    searchAbort.current = abort;
    const savedInput = restored?.input ?? { ...currentSearchPlan.harvestInput, ...(selectedProviders ? { providers: [...selectedProviders] } : {}) };
    setSourceSearching(true);
    if (!restored && !platformReady) {
      setSourceSearchMessage("正在检查招聘浏览器能力…");
      let capability: PlatformCollectionCapabilities;
      try { capability = await readPlatformCollectionCapabilities(AbortSignal.any([abort.signal, AbortSignal.timeout(6000)])); }
      catch { capability = { batch: "failed", dedicated: false }; }
      if (abort.signal.aborted || searchAbort.current !== abort) return;
      setPlatformCapability(capability);
      if (capability.batch !== "ready") {
        setSourceSearchMessage(capabilityMessage(capability));
        setSourceSearching(false);
        return;
      }
    }
    setSourceErrorDismissed(false);
    setSourceSearchError("");
    setNearbySelection(undefined);
    setLiveHarvest(null);
    setLiveConfirmedJobIds(new Set());
    setEnrichmentScope(null);
    setHarvestCancelled(false);
    setHarvestFailed(false);
    setPreferLiveResults(true);
    setHarvestImportFailures([]);
    setHarvestFailureMessage(undefined);
    setLiveCommitStats(undefined);
    setSearchProgress(null);
    setSourceSearchMessage(restored ? "正在核对上次入库回执并继续未完成的平台；已完成的平台不重复读取。" : "正在读取本轮选定的招聘平台并核对可见岗位卡片…");
    setHarvestStage({ stage: "intent-expansion", stageIndex: 1, totalStages: 5, message: "正在连接实时平台并准备本轮搜索…" });
    setSourceReview(undefined);
    setBucket(null);
    const client = createAtlasSourceClient(endpoint, token);
    try {
      const execute = (checkpoint: HarvestCheckpoint, signal: AbortSignal) => executeOpportunityHarvestChainedPipeline(
        {
          client,
          checkpoint,
          keyword: savedInput.keyword,
          companyName: savedInput.companyName,
          visualFallback,
          region: savedInput.region || (savedInput.view.mode === "domestic" ? "中国" : savedInput.view.country ? countryName(savedInput.view.country) : undefined),
          depth: savedInput.depth,
          enrichAfterCommit: false,
          maxPages: savedInput.maxPages,
          providers: savedInput.providers,
          chinaSelection: savedInput.chinaSelection,
          marketScope: harvestMarketScope(savedInput.view.mode, savedInput.view.country),
          initialSnapshot: (dataMode === "live" && liveData) ? liveData : undefined,
          signal,
          onImportFailures: failures => {
            if (searchAbort.current === abort) setHarvestImportFailures(failures);
          },
          onLiveResults: (receipt, query) => {
            if (searchAbort.current === abort && !abort.signal.aborted) {
              setLiveHarvest(previous => mergeLiveHarvestViews(previous, buildLiveHarvestView(receipt, query)));
            }
          },
          onLiveProgress: (event, receipt, query) => {
            if (searchAbort.current === abort && !abort.signal.aborted) {
              setLiveHarvest(previous => applyLiveBatchStreamEvent(previous, receipt, query, event));
            }
          },
          onCardsCommitted: (snapshot, stats, jobIds) => {
            if (searchAbort.current === abort && !abort.signal.aborted) {
              addLiveConfirmedJobs(jobIds);
              publishLiveSnapshot(snapshot);
              setDataMode("live");
              setLiveCommitStats(previous => mergeLiveCommitTotals(previous, stats));
            }
          },
          onSnapshotAvailable: (snapshot) => {
            if (searchAbort.current === abort && !abort.signal.aborted) {
              publishLiveSnapshot(snapshot);
              setDataMode("live");
            }
          },
        },
        (progress) => {
          if (searchAbort.current === abort && !abort.signal.aborted) {
            if (typeof progress.stats?.totalAdded === "number" && typeof progress.stats?.totalUpdated === "number") {
              setLiveCommitStats({ totalAdded: progress.stats.totalAdded, totalUpdated: progress.stats.totalUpdated });
            }
            setHarvestStage(previous => toHarvestProgressState(backgroundHarvestProgress(progress), previous));
            setSourceSearchMessage(`[流水线 ${progress.stageIndex}/5] ${progress.message}`);
          }
        },
      );
      const summary = restored
        ? await execute(restored.checkpoint, AbortSignal.any([abort.signal, restored.signal]))
        : await harvestRecovery.run(savedInput, execute, abort.signal);
      if (!summary) return;
      if (searchAbort.current !== abort || abort.signal.aborted) return;
      setLiveCommitStats({ totalAdded: summary.totalAdded, totalUpdated: summary.totalUpdated });
      addLiveConfirmedJobs(summary.confirmedJobIds);
      setHarvestFailed(hasIncompleteLiveHarvest(summary));
      setIntervenePlatforms([...summary.loginRequiredPlatforms, ...summary.verificationRequiredPlatforms]);
      setHarvestImportFailures(summary.importFailures);
      if (summary.snapshot) {
        publishLiveSnapshot(summary.snapshot);
        setDataMode("live");
      }
      const notice = formatLivePlatformNotice(summary, embeddedRecruitment);
      setSourceSearchMessage(
        notice || "已完成本轮实时检索，暂未发现新卡片。",
      );
    } catch (error) {
      if (searchAbort.current === abort) {
        setHarvestFailed(true);
        setHarvestFailureMessage(error instanceof Error ? error.message : "全网平台实时抓取失败，未返回具体原因。");
        setLiveHarvest((previous) => settleLiveHarvestView(previous, {
          outcome: "error",
          message: error instanceof Error ? error.message : "实时搜索流异常中断",
        }));
        setSourceSearchError(error instanceof Error ? error.message : "全网平台实时抓取失败。");
      }
      if (restored && !restored.signal.aborted) throw error;
    } finally {
      if (searchAbort.current === abort) {
        setSourceSearching(false);
      }
    }
  }

  async function searchSourceJobs(companyName?: string) {
    if (stoppingHarvest) return;
    if (!connected) { setSettings("connection"); setSourceSearchMessage("先连接本机来源服务，再按关键词从已配置来源获取岗位。"); return; }
    const searchPlan = companyName ? planSearch(companyName) : currentSearchPlan;
    const effectiveText = searchPlan.keyword;
    if (effectiveText.length > 300) { setSourceErrorDismissed(false); setSourceSearchError("来源搜索关键词最多 300 个字符。"); return; }
    const visualFallback = allowVisualFallback;
    setAllowVisualFallback(false);
    searchAbort.current?.abort(); const abort = new AbortController(); searchAbort.current = abort;
    setSourceSearching(true); setSourceErrorDismissed(false); setSourceSearchError(""); setSourceSearchMessage(""); setSourceReview(undefined); setBucket(null); setIntervenePlatforms([]); setLiveHarvest(null);
    setPreferLiveResults(true); setNearbySelection(undefined); setLiveCommitStats(undefined); setSearchProgress(null); setHarvestStage(null); setHarvestCancelled(false); setHarvestFailed(false);
    setHarvestImportFailures([]); setHarvestFailureMessage(undefined);
    setLiveConfirmedJobIds(new Set());
    setEnrichmentScope(null);
    const client = createAtlasSourceClient(endpoint, token);
    const requestIdentities = new Map<string, string>();
    let capability = platformCapability;
    if (!capability && collectionChannel !== "configured" && !searchPlan.sourceId && Boolean(searchPlan.harvestInput.keyword)) {
      try { capability = await readPlatformCollectionCapabilities(AbortSignal.any([abort.signal, AbortSignal.timeout(6000)])); }
      catch { capability = { batch: "failed", dedicated: false }; }
      if (abort.signal.aborted || searchAbort.current !== abort) return;
      setPlatformCapability(capability);
    }
    const liveReady = capability?.batch === "ready";
    const channel = collectionChannel ?? (liveReady && searchPlan.harvestInput.keyword && !searchPlan.sourceId
      ? selectedSearchSources.length ? "both" : "platforms" : "configured");
    const configuredSources = channel === "platforms" ? [] : selectedSearchSources;
    const enableLiveCommercialSearch = liveReady && channel !== "configured" && Boolean(searchPlan.harvestInput.keyword);
    // Serialize snapshot refreshes so a slower, older response cannot replace a newer index.
    let refresh: Promise<void> = Promise.resolve();
    let receiptSequence = 0, refreshedThroughReceipt = 0;
    const refreshSourceSnapshot = async () => {
      // A read started after these receipts covers their writes. A later
      // successful read supersedes an earlier failed notification, not vice versa.
      const throughReceipt = receiptSequence;
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), 20000);
      try {
        const snapshot = await client.browseSnapshot({ signal: AbortSignal.any([abort.signal, timeout.signal]) });
        if (abort.signal.aborted || searchAbort.current !== abort) return;
        publishLiveSnapshot(snapshot); setDataMode("live");
        refreshedThroughReceipt = throughReceipt;
      } finally { clearTimeout(timer); }
    };
    if (enableLiveCommercialSearch) {
      setHarvestStage({ stage: "intent-expansion", stageIndex: 1, totalStages: 5, message: "正在连接实时平台并准备本轮搜索…" });
    }
    const liveInput = searchPlan.harvestInput;
    let liveSummary: LivePlatformImportSummary | undefined;
    let liveCommercialError: Error | undefined;
    const liveCommercialPromise: Promise<void> = enableLiveCommercialSearch
      ? harvestRecovery.run(liveInput, (checkpoint, signal) => executeOpportunityHarvestChainedPipeline(
          {
            client,
            checkpoint,
            keyword: liveInput.keyword,
            companyName: liveInput.companyName,
            visualFallback,
            region: liveInput.region,
            depth: liveInput.depth,
            enrichAfterCommit: false,
            maxPages: liveInput.maxPages,
            chinaSelection: liveInput.chinaSelection,
            marketScope: harvestMarketScope(liveInput.view.mode, liveInput.view.country),
            initialSnapshot: (dataMode === "live" && liveData) ? liveData : undefined,
            signal,
            onImportFailures: failures => {
              if (searchAbort.current === abort) setHarvestImportFailures(failures);
            },
            onLiveResults: (receipt, query) => {
              if (searchAbort.current === abort && !abort.signal.aborted) {
                setLiveHarvest(previous => mergeLiveHarvestViews(previous, buildLiveHarvestView(receipt, query)));
              }
            },
            onLiveProgress: (event, receipt, query) => {
              if (searchAbort.current === abort && !abort.signal.aborted) {
                setLiveHarvest(previous => applyLiveBatchStreamEvent(previous, receipt, query, event));
              }
            },
            onCardsCommitted: (snapshot, stats, jobIds) => {
              if (searchAbort.current === abort && !abort.signal.aborted) {
                addLiveConfirmedJobs(jobIds);
                publishLiveSnapshot(snapshot);
                setDataMode("live");
                setLiveCommitStats(previous => mergeLiveCommitTotals(previous, stats));
              }
            },
            onSnapshotAvailable: (snapshot) => {
              if (searchAbort.current === abort && !abort.signal.aborted) {
                publishLiveSnapshot(snapshot);
                setDataMode("live");
              }
            },
          },
          (progress) => {
            if (searchAbort.current === abort && !abort.signal.aborted) {
              if (typeof progress.stats?.totalAdded === "number" && typeof progress.stats?.totalUpdated === "number") {
                setLiveCommitStats({ totalAdded: progress.stats.totalAdded, totalUpdated: progress.stats.totalUpdated });
              }
              setHarvestStage(previous => toHarvestProgressState(backgroundHarvestProgress(progress), previous));
              setSourceSearchMessage(`[全网实时检索 ${progress.stageIndex}/5] ${progress.message}`);
            }
          },
        ), abort.signal)
          .then((summary) => {
            if (!summary || abort.signal.aborted || searchAbort.current !== abort) return;
            liveSummary = summary;
            addLiveConfirmedJobs(summary.confirmedJobIds);
            setHarvestFailed(hasIncompleteLiveHarvest(summary));
            setHarvestImportFailures(summary.importFailures);
            setLiveCommitStats({ totalAdded: summary.totalAdded, totalUpdated: summary.totalUpdated });
            if (summary.snapshot) {
              publishLiveSnapshot(summary.snapshot);
              setDataMode("live");
            }
            if (summary.loginRequiredPlatforms.length > 0 || summary.verificationRequiredPlatforms.length > 0) {
              setIntervenePlatforms([...summary.loginRequiredPlatforms, ...summary.verificationRequiredPlatforms]);
            } else {
              setIntervenePlatforms([]);
            }
            const notice = formatLivePlatformNotice(summary, embeddedRecruitment);
            if (notice) setSourceSearchMessage(notice);
          })
          .catch((error: unknown) => {
            if (abort.signal.aborted || searchAbort.current !== abort) return;
            liveCommercialError = error instanceof Error ? error : new Error("全网平台实时抓取失败。");
            setHarvestFailed(true);
            setHarvestFailureMessage(liveCommercialError.message);
            setLiveHarvest((previous) => settleLiveHarvestView(previous, {
              outcome: "error",
              message: liveCommercialError!.message,
            }));
            setSourceSearchError(liveCommercialError.message);
          })
      : Promise.resolve();

    if (!configuredSources.length) {
      try {
        await liveCommercialPromise;
        if (searchAbort.current !== abort) return;
        if (liveCommercialError) throw liveCommercialError;
        const liveNotice = formatLivePlatformNotice(liveSummary, embeddedRecruitment);
        setSourceSearchMessage(
          liveNotice || (enableLiveCommercialSearch ? "本轮没有收到平台采集回执，尚未确认读取结果。"
            : channel === "platforms" ? capabilityMessage(capability) || "先填写招聘平台检索关键词。"
            : searchPlan.sourceId ? "所选来源当前未启用或不支持岗位采集。"
            : "尚未配置已启用的岗位来源。可在来源管理中添加企业招聘源。"),
        );
      } catch (error) {
        if (searchAbort.current === abort) setSourceSearchError(error instanceof Error ? error.message : "全网平台实时抓取失败。");
      } finally {
        if (searchAbort.current === abort) setSourceSearching(false);
      }
      return;
    }

    try {
      const activeConcurrency = Math.min(Math.max(1, searchConcurrency), configuredSources.length, 16);
      const aggregate = await runAtlasSourceSearch({
        sources: configuredSources, signal: abort.signal, concurrency: activeConcurrency,
        buildRequest: (entry) => {
          const scope = {
            roles: [...searchPlan.scope.roles],
            regions: [...searchPlan.scope.regions],
            ...(searchPlan.scope.countryCodes.length ? { countryCodes: [...searchPlan.scope.countryCodes] } : {}),
            companyNames: [...searchPlan.scope.companyNames],
            ...(searchPlan.scope.regionGroups.length ? { regionGroups: searchPlan.scope.regionGroups.map(group => [...group]) } : {}),
          };
          const request = { scope, maxRecords: Math.min(liveInput.depth === "quick" ? 50 : liveInput.depth === "deep" ? 2000 : 500, entry.refreshPolicy.maxRecords), maxPages: Math.min(liveInput.maxPages, entry.refreshPolicy.maxPages) };
          const identity = JSON.stringify([endpoint, entry.sourceId, request]);
          requestIdentities.set(entry.sourceId, identity);
          let idempotencyKey = searchKeys.current.get(identity);
          if (!idempotencyKey) { idempotencyKey = crypto.randomUUID(); searchKeys.current.set(identity, idempotencyKey); }
          return { request, idempotencyKey };
        },
        sync: async (id, request, options) => {
          const timeout = new AbortController();
          const timer = setTimeout(() => timeout.abort(new Error("该来源等待超过 120 秒，已停止本次等待；可保留回执继续核对。")), 120000);
          try { return await client.sync(id, request, { ...options, signal: AbortSignal.any([abort.signal, timeout.signal]) }); }
          finally { clearTimeout(timer); }
        },
        onProgress: (progress) => { if (searchAbort.current === abort) setSearchProgress(progress); },
        onReceipt: async (receipt, entry) => {
          // Keep the key while the server is still running or the outcome is not confirmed.
          if (receipt.run.status !== "running") { const identity = requestIdentities.get(entry.sourceId); if (identity) searchKeys.current.delete(identity); }
          const confirmedIds = receipt.run.summary?.confirmedJobIds;
          if (searchAbort.current === abort && !abort.signal.aborted && confirmedIds?.length) {
            addLiveConfirmedJobs(confirmedIds);
          }
          receiptSequence++;
          refresh = refresh.catch(() => {}).then(refreshSourceSnapshot);
          await refresh;
        },
      });
      await liveCommercialPromise;
      if (searchAbort.current !== abort) return;
      const receipts = aggregate.sources.filter((entry) => entry.receipt);
      const records = receipts.reduce((n, entry) => n + (entry.receipt?.run.summary?.records ?? 0), 0);
      const added = receipts.reduce((n, entry) => n + (entry.receipt?.run.summary?.added ?? 0), 0);
      const matched = receipts.reduce((n, entry) => n + (entry.receipt?.run.summary?.added ?? 0)
        + (entry.receipt?.run.summary?.changed ?? 0) + (entry.receipt?.run.summary?.unchanged ?? 0), 0);
      const allSourcesCompleted = aggregate.sources.every(entry => entry.status === "completed" && !entry.error);
      const failed = aggregate.sources.filter((entry) => entry.error || entry.status === "failed").length;
      const pendingRequirements = receipts.reduce((n, entry) => n + (entry.receipt?.run.summary?.needsHuman ?? 0), 0);
      const liveNotice = formatLivePlatformNotice(liveSummary, embeddedRecruitment);
      setSourceSearchMessage(`${liveNotice ? `${liveNotice} · ` : ""}${aggregate.cancelled ? "已停止等待" : "本次配置来源读取已结束"} · ${receipts.length}/${aggregate.total} 个来源返回回执，原始返回 ${records} 条，新增入库 ${added} 岗。原始条数不代表匹配岗位数；仅已确认匹配的结果进入索引。${pendingRequirements ? ` 另有 ${pendingRequirements} 条候选要求未读全，尚不能判断是否符合。` : ""}${failed ? ` ${failed} 个来源未成功，请展开逐源状态。` : ""}${aggregate.cancelled ? " 未确认的请求可能已保存部分数据，可重新读取索引核对。" : ""}${allSourcesCompleted && !pendingRequirements && !matched ? " 本次范围内没有已核对匹配的配置来源岗位。" : ""}`);
      let refreshStillFailed = false;
      if (!abort.signal.aborted && refreshedThroughReceipt < receiptSequence) {
        // Recheck once after all source receipts; do not recollect or replay a
        // write just because a display export timed out during ingestion.
        try { await refreshSourceSnapshot(); }
        catch { refreshStillFailed = true; }
      }
      if (searchAbort.current !== abort) return;
      setSourceSearchError([
        liveCommercialError?.message,
        ...aggregate.sources.filter((entry) => entry.error || entry.status === "failed").map((entry) => `${entry.label}：${entry.error?.message ?? entry.receipt?.sourceError?.code ?? "来源读取失败"}`),
        refreshStillFailed ? "部分来源已返回，但索引展示刷新未完成，请点击“重新读取索引”核对。来源回执已保留。" : undefined,
        aggregate.notificationErrors.some(entry => entry.phase === "progress") ? "部分来源进度展示未完整更新；来源回执已保留，请展开逐源状态核对。" : undefined,
      ].filter(Boolean).join("；"));
    } catch (error) {
      if (searchAbort.current === abort) setSourceSearchError(error instanceof Error ? error.message : "聚合来源搜索失败。");
    } finally { if (searchAbort.current === abort) setSourceSearching(false); }
  }
  const matchingPageItems = result && listResultIdentity === listIdentity ? listItems : [];
  const activeLiveHarvest = liveScopeActive && !bucket && !nearbySelection ? scopedLiveHarvest : null;
  const showLiveCardList = Boolean(activeLiveHarvest && !(result?.totalJobs ?? liveIndexJobIds.length));
  const openIndexedLiveCardRef = useRef<(url: string) => void>(() => {});
  const handleOpenIndexedLiveCard = useCallback((url: string) => {
    openIndexedLiveCardRef.current(url);
  }, []);
  const liveCardResults = activeLiveHarvest && <section ref={liveCardsRegion} tabIndex={-1} aria-label="本轮原站卡片">
    <AtlasLiveHarvestResults view={activeLiveHarvest} compactHeading indexedUrls={indexedLiveUrls}
      onOpenIndexedJob={handleOpenIndexedLiveCard} busy={sourceSearching && (!activeLiveHarvest.providers.length || activeLiveHarvest.providers.some(provider => provider.status === "queued" || provider.status === "running"))} />
  </section>;
  const visibleItems = showLiveCardList ? [] : matchingPageItems;
  const showHarvestStatus = Boolean(activeLiveHarvest || canActOnHarvestRecovery
    || harvestRecovery.state.phase === "error" && harvestRecovery.state.message || harvestStage && (harvestStage.stage !== "intent-expansion"
    || sourceSearching || harvestFailed || harvestCancelled || Object.keys(harvestStage.stats ?? {}).length));
  const unlocatedPageItems = matchingPageItems.filter((item) => !mappableJobIds.has(item.job.id));
  const enrichmentBatchJobIds = useMemo(() => {
    if (!enrichmentScope || !liveData) return undefined;
    const ids = new Set<string>(enrichmentScope);
    if (ids.size < 200) {
      for (const item of unlocatedPageItems) {
        ids.add(item.job.id);
        if (ids.size >= 200) break;
      }
    }
    if (ids.size < 200) {
      const locationsById = new Map(liveData.locations.map((loc) => [loc.id, loc]));
      for (const job of liveData.jobs) {
        if (ids.has(job.id) || job.workMode === "remote" || mappableJobIds.has(job.id)) continue;
        const hasPendingLocation = job.locationIds.some((id) => {
          const loc = locationsById.get(id);
          return Boolean(loc && loc.kind !== "remote-region" && loc.evidence.length > 0 && !(loc.coordinates && ["address", "manual"].includes(loc.precision)));
        });
        if (hasPendingLocation) {
          ids.add(job.id);
          if (ids.size >= 200) break;
        }
      }
    }
    return [...ids];
  }, [enrichmentScope, liveData, unlocatedPageItems, mappableJobIds]);
  const showingLiveRun = Boolean(activeLiveHarvest);
  const addressCoverage = showingLiveRun && !sourceSearching && !querying && result && resultData === data
    ? { indexedJobs: result.totalJobs, mappableJobs: mappableJobCount } : undefined;
  const canReviewLiveAddresses = connected && dataMode === "live" && Boolean(addressCoverage && noPreciseLocationJobCount > 0);
  useEffect(() => {
    setLiveAddressError("");
    return () => { liveAddressAbort.current?.abort(); };
  }, [data, queryIdentity, showingLiveRun, sourceSearching, active]);
  function openLiveCards() {
    const region = liveCardsRegion.current;
    if (!region) return;
    const disclosure = region.closest("details");
    if (disclosure) disclosure.open = true;
    region.focus();
  }
  async function beginLiveAddressEnrichment() {
    if (!data || !canReviewLiveAddresses || liveAddressAbort.current) return;
    const abort = new AbortController();
    liveAddressAbort.current = abort;
    setLiveAddressLoading(true);
    setLiveAddressError("");
    try {
      // Use the same filters and snapshot as the map, including candidates beyond the list page.
      const jobIds = liveIndexJobIds.filter(id => !mappableJobIds.has(id));
      const { page } = await queryAtlasPage(data, { ...query, jobIds, page: { limit: 50 } }, queryOptions, { signal: abort.signal });
      if (abort.signal.aborted) return;
      if (!page.items.length) {
        setLiveAddressError("本轮当前范围没有可补全的岗位。");
        return;
      }
      openAddressEnrichment(page.items.map(item => item.job.id));
    } catch {
      if (!abort.signal.aborted) setLiveAddressError("暂时无法读取本轮待补全岗位，请重新读取岗位索引后再试。");
    } finally {
      liveAddressAbort.current = null;
      if (active) setLiveAddressLoading(false);
    }
  }
  function openAddressEnrichment(jobIds: string[]) {
    cancelOfficeFocus();
    setCommandSection(null);
    setDetailReviewJobId("");
    setEnrichmentScope(jobIds);
  }
  function beginAddressEnrichment() {
    if (!connected || dataMode !== "live") return;
    // The review pane can also re-check an existing office. The map footer
    // calls this with missing-address rows; the folded workspace entry keeps
    // the broader review behavior for the current page.
    const candidates = unlocatedPageItems.length ? unlocatedPageItems : matchingPageItems;
    const jobIds = candidates.slice(0, 50).map((item) => item.job.id);
    if (!jobIds.length) {
      setSourceSearchMessage("当前页岗位已有来源坐标，或尚未完成列表读取；没有可补全的岗位。");
      return;
    }
    openAddressEnrichment(jobIds);
  }
  const selected = result && listPage?.totalJobs !== 0 && listResultIdentity === listIdentity ? visibleItems.find((item) => item.job.id === selectedId)
    ?? (recheckedSelection?.data === data && recheckedSelection.identity === listIdentity && recheckedSelection.item.job.id === selectedId ? recheckedSelection.item : undefined)
    ?? (selectedCard.current?.job.id === selectedId && data && getDatasetIndex(data).getJobs().has(selectedId) ? selectedCard.current : undefined) : undefined;
  const selectedEvidence = useAtlasJobEvidence(displayedData ?? data, active ? selected?.job.id : undefined);
  useEffect(() => {
    const request = officeFocusRequest;
    if (!request) return;
    if (!active || !connected || dataMode !== "live" || data !== request.snapshot || selectionKey !== request.selectionKey || endpoint !== request.endpoint || token !== request.token) {
      cancelOfficeFocus(); return;
    }
    // A saved job may be beyond the first page. Recheck it against the same snapshot and
    // current filters; queryAtlasPage intersects this ID with any existing job filter.
    const abort = new AbortController(); officeFocusAbort.current = abort;
    void queryAtlasPage(data, { ...query, page: { limit: 1 } }, queryOptions, { signal: abort.signal, selectedJobIds: [request.jobId] }).then(next => {
      if (abort.signal.aborted) return;
      const item = next.page.items.find(value => value.job.id === request.jobId);
      if (!item) { cancelOfficeFocus(); selectedCard.current = undefined; setSelectedId(""); setFocus(undefined); return; }
      recoveredOfficeSelection.current = { data, selectionKey, jobId: item.job.id };
      selectedCard.current = item; setSelectedId(item.job.id);
      if (officeFocusApplied.current === request.id) return;
      officeFocusApplied.current = request.id;
      const target = createJobMapFocus(item, crypto.randomUUID(), { locationId: request.locationId });
      if (target) { setFocus({ ...target, viewportOffset: [0, 0] }); setRotating(false); }
    }, (error: unknown) => {
      if (!abort.signal.aborted) { cancelOfficeFocus(); setSourceSearchError(error instanceof Error ? error.message : "无法重新核对已保存岗位，请重新读取索引。"); }
    });
    return () => abort.abort();
  }, [officeFocusRequest, active, connected, dataMode, data, selectionKey, endpoint, token, query, queryOptions]);
  useEffect(() => {
    if (!active || !data || resultData !== data || listResultIdentity !== listIdentity || !rawResult || !selectedId || listItems.some(item => item.job.id === selectedId)) return;
    const abort = new AbortController();
    const discard = () => {
      selectedCard.current = undefined; setSelectedId(""); setRecheckedSelection(undefined); setLocationReview(undefined); setOfficeReview(undefined); setLocationChoices(undefined); setFocus(undefined);
      locationAbort.current?.abort(); locationAbort.current = null; setLocationSearch(undefined);
    };
    // An authoritative empty scope already excludes the selected job. Do not
    // retain a revoked fact while scheduling an unnecessary second query.
    if (listPage?.totalJobs === 0 || effectiveSelectedJobIds && !effectiveSelectedJobIds.includes(selectedId)) { discard(); return; }
    const recovered = recoveredOfficeSelection.current;
    if (recovered?.data === data && recovered.selectionKey === selectionKey && recovered.jobId === selectedId) return;
    if (recheckedSelection?.data === data && recheckedSelection.identity === listIdentity && recheckedSelection.item.job.id === selectedId) return;
    // New jobs may push the selected one off this page without removing it from
    // the search. Recheck that single job; page membership is not query membership.
    void queryAtlasPage(data, { ...query, page: { limit: 1 } }, queryOptions, { selectedJobIds: [selectedId], signal: abort.signal }).then(next => {
      if (abort.signal.aborted) return;
      const item = next.page.items.find(value => value.job.id === selectedId);
      if (!item) { discard(); return; }
      selectedCard.current = item; setRecheckedSelection({ data, identity: listIdentity, item });
    }, () => { if (!abort.signal.aborted) discard(); });
    return () => abort.abort();
  }, [active, data, resultData, rawResult, listPage, listResultIdentity, listIdentity, selectedId, listItems, selectionKey, effectiveSelectedJobIds, query, queryOptions, recheckedSelection]);
  function openJob(item: JobSearchItem) {
    setReadingRevision(revision => revision + 1);
    setDetailReviewJobId(""); setEnrichmentScope(null);
    if (selectedId !== item.job.id) { cancelOfficeFocus(); locationAbort.current?.abort(); locationAbort.current = null; setLocationSearch(undefined); setOfficeReview(undefined); setLocationChoices(undefined); }
    selectedCard.current = item; setSelectedId(item.job.id);
  }
  function openIndexedLiveCard(url: string) {
    if (!data || !scopedCards) return;
    const card = scopedCards.matching.find(entry => entry.card.url === url);
    if (!card) return;
    const ids = selectHarvestIndexJobIds(data, [card]);
    mapActivationAbort.current?.abort();
    const abort = new AbortController(); mapActivationAbort.current = abort;
    void queryAtlasPage(data, { ...query, page: { limit: 1 } }, queryOptions, { signal: abort.signal, selectedJobIds: ids }).then(next => {
      if (!abort.signal.aborted && next.page.items[0]) openJob(next.page.items[0]);
    }).catch(() => { if (!abort.signal.aborted) setSourceSearchMessage("关联岗位尚未完成索引核对，请稍后重试；未改写岗位或地址。"); });
  }
  openIndexedLiveCardRef.current = openIndexedLiveCard;
  function activateMapBucketImpl(next: MapBucket) {
    const jobId = locatedBuckets.find(current => current.id === next.id)?.jobIds[0];
    if (!jobId || !data) return;
    // A map bucket can contain a job beyond the current list page. Resolve that
    // one ID against the same query before opening the reading pane, so every
    // source-backed address has a deterministic next action.
    const current = resultData === data ? listItems.find((item) => item.job.id === jobId) : undefined;
    if (current) { openJob(current); return; }
    mapActivationAbort.current?.abort();
    const abort = new AbortController(); mapActivationAbort.current = abort;
    void queryAtlasPage(data, { ...query, page: { limit: 1 } }, queryOptions, { signal: abort.signal, selectedJobIds: [jobId] }).then(({ page }) => {
      if (abort.signal.aborted) return;
      const item = page.items.find((entry) => entry.job.id === jobId);
      if (item) openJob(item);
    }).catch((error: unknown) => {
      if (!abort.signal.aborted) setSourceSearchError(error instanceof Error ? error.message : "无法打开该办公地址对应的岗位。");
    });
  }
  const activateMapBucketRef = useRef(activateMapBucketImpl);
  activateMapBucketRef.current = activateMapBucketImpl;
  const activateMapBucket = useCallback((next: MapBucket) => {
    activateMapBucketRef.current(next);
  }, []);
  function closeJob() { cancelOfficeFocus(); locationAbort.current?.abort(); locationAbort.current = null; setLocationSearch(undefined); setOfficeReview(undefined); setLocationChoices(undefined); setSelectedId(""); setFocus(undefined); }
  function flyToJob(target: AtlasMapFocus) {
    setFocus({ ...target, viewportOffset: [0, 0] }); setRotating(false);
    const element = scene.current;
    const bounds = element?.getBoundingClientRect();
    const scrollport = workspace.current?.getBoundingClientRect();
    const visibleTop = Math.max(0, scrollport?.top ?? 0), visibleLeft = Math.max(0, scrollport?.left ?? 0);
    const visibleBottom = Math.min(window.innerHeight, scrollport?.bottom ?? window.innerHeight);
    const visibleRight = Math.min(window.innerWidth, scrollport?.right ?? window.innerWidth);
    // A desktop map already beside the selected card should not pull the document away from it.
    // The workspace scrollport can clip a map which still intersects the browser viewport.
    const visible = bounds && visibleBottom > visibleTop && visibleRight > visibleLeft
      && bounds.bottom > visibleTop && bounds.top < visibleBottom && bounds.right > visibleLeft && bounds.left < visibleRight;
    if (element && !visible) element.scrollIntoView({ block: "center", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  const handleFocusCommuteCoordinate = useCallback((coord: { longitude: number; latitude: number; label: string }) => {
    setFocus({
      requestId: crypto.randomUUID(),
      longitude: coord.longitude,
      latitude: coord.latitude,
      zoom: 13.8,
      label: coord.label,
      precision: "manual",
      verification: "verified",
      viewportOffset: [0, 0],
    });
    setRotating(false);
  }, []);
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
    data,
    onFocusCoordinate: handleFocusCommuteCoordinate,
  });
  async function locateJob(item: JobSearchItem, locationId?: string) {
    openJob(item);
    const choices = item.job.workMode === "remote" ? [] : item.locations.filter(location => location.kind === "office");
    if (!locationId && choices.length > 1) {
      locationAbort.current?.abort(); setLocationSearch(undefined); setFocus(undefined); setLocationChoices(item.job.id);
      return;
    }
    setLocationChoices(undefined);
    const direct = createJobMapFocus(item, crypto.randomUUID(), { locationId: locationId ?? choices[0]?.id });
    const location = choices.find(entry => !locationId || entry.id === locationId);
    if (direct && (direct.precision === "address" || direct.precision === "manual")) {
      locationAbort.current?.abort(); setLocationSearch(undefined); flyToJob(direct); return;
    }
    if (connected && dataMode === "live" && location?.streetAddress) {
      locationAbort.current?.abort(); setLocationSearch(undefined); setFocus(undefined); setOfficeReview({ jobId: item.job.id, location }); return;
    }
    if (direct) { locationAbort.current?.abort(); setLocationSearch(undefined); flyToJob(direct); return; }
    if (!location) { locationAbort.current?.abort(); setFocus(undefined); setLocationSearch({ jobId: item.job.id, locationId: locationId ?? "", loading: false, error: "该岗位未披露可确认的办公地点，不能将远程资格或未知地点标成办公地址。" }); return; }
    if (!connected) { setLocationSearch({ jobId: item.job.id, locationId: location.id, loading: false, error: "来源只有地点原文。连接本机服务后，可核对具体办公地址或查询离线城市候选；也可以打开 Google 地图核对。" }); return; }
    locationAbort.current?.abort(); const abort = new AbortController(); locationAbort.current = abort;
    setLocationSearch({ jobId: item.job.id, locationId: location.id, loading: true });
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      const result = await createAtlasSourceClient(endpoint, token).geocodeCandidates(buildAtlasCityCandidateQuery(location), { signal: abort.signal });
      if (locationAbort.current !== abort || abort.signal.aborted) return;
      setLocationSearch({ jobId: item.job.id, locationId: location.id, loading: false, result });
    } catch (error) {
      if (locationAbort.current === abort) setLocationSearch({ jobId: item.job.id, locationId: location.id, loading: false, error: abort.signal.aborted ? "城市查询已取消或超时，可重试。" : error instanceof Error ? error.message : "城市候选暂不可用。" });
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
    const input = buildAtlasJobAction(selectedEvidence.data, item);
    if (analyze) onAnalyze(input);
    else onSaveOpportunity({ token: crypto.randomUUID(), title: input.jobTitle, company: input.company, description: input.text, sourceUrl: input.url, sourcePlatform: input.platform, collectedAt: input.observedAt, sourcePublishedAt: input.sourcePublishedAt, sourcePublishedText: input.sourcePublishedText });
  }
  function deriveStreetHintsFromLocation(opts: {
    road?: string;
    district?: string;
    subdistrict?: string;
    streetLabel?: string;
    placeLabel?: string;
  }) {
    const parts = (opts.streetLabel ?? "").split("·").map((s) => s.trim()).filter(Boolean);
    const road = opts.road?.trim()
      || (parts.length > 0 ? parts[parts.length - 1]?.replace(/\s*\d+号.*$/, "").trim() : undefined);
    const district = opts.district?.trim()
      || parts.find((part) => /(?:区|县|旗|新区)$/.test(part));
    const suburb = opts.subdistrict?.trim()
      || parts.find((part) => part !== road && part !== district);
    const cityParts = (opts.placeLabel ?? "").split("·").map((s) => s.trim()).filter(Boolean);
    const rawCity = cityParts[cityParts.length - 1] || cityParts[0];
    const city = rawCity && !/^(?:当前城市|当前定位|未知城市|当前位置)$/.test(rawCity) ? rawCity : undefined;
    return {
      ...(road ? { road } : {}),
      ...(district ? { district } : {}),
      ...(city ? { city } : {}),
      ...(suburb ? { suburb } : {}),
    };
  }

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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by quantized coordinates & radius so reverse-geocoding refinement does not cancel an identical lookup unnecessarily.
  }, [active, nearbyLocationKey]);

  const nearbyIndexedBuckets = useMemo(
    () => findNearbyIndexedOfficeBuckets(locatedBuckets, activeRadarTarget, nearbyRadiusMeters, displayedData ?? data),
    [locatedBuckets, activeRadarTarget, nearbyRadiusMeters, displayedData, data],
  );
  const anchorSyncedToFix = Boolean(
    activeRadarTarget
    && activeRadarTarget.source !== "ip"
    && anchor
    && (haversineDistanceMeters(activeRadarTarget, anchor) ?? 999) < 35,
  );
  const handleUserLocationFixChange = useCallback((nextFix: UserGeolocationFix | null) => {
    setUserLocationFix(nextFix);
    if (nextFix && nextFix.source !== "ip") {
      setScannedViewportCenter(null);
    }
  }, []);
  const handleScanViewportArea = useCallback((target: {
    longitude: number;
    latitude: number;
    placeLabel?: string;
    streetLabel?: string;
    road?: string;
    district?: string;
    subdistrict?: string;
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
  }, []);
  function useUserLocationAsJobAnchor() {
    if (!activeRadarTarget || activeRadarTarget.source === "ip") return;
    setAnchor({
      ref: crypto.randomUUID(),
      latitude: activeRadarTarget.latitude,
      longitude: activeRadarTarget.longitude,
      coordinateSystem: "WGS84",
    });
    setLatitude(String(activeRadarTarget.latitude));
    setLongitude(String(activeRadarTarget.longitude));
    setSort("distance");
    setDirection("asc");
  }
  const handleSelectNearbyCompany = useCallback((company: NearbyCompanyHit | null) => {
    setSelectedNearbyCompanyId(company?.id);
    if (!company) return;
    setBucket(null);
    setFocusNearbyCompany({
      id: company.id,
      requestId: crypto.randomUUID(),
      longitude: company.longitude,
      latitude: company.latitude,
    });
  }, [setBucket]);
  function clearNarrowRoleFiltersForCompany(keyword: string) {
    setMncView("");
    setOrigin("");
    setOwnership("");
    setSource("");
    setSalaryMin("");
    setSalaryMax("");
    setMaxKm("");
    setPlatformFilter("");
    setSalaryFilter("");
    setDistanceFilter("");
    setPubFilter("");
    setEmploymentSignalFilter("");
    setHybridOnly(false);
    setEnglishEnvOnly(false);
    setRndCenterOnly(false);
    setAiPenetratedOnly(false);
    setBucket(null);
    setText(keyword);
  }
  function handleFilterNearbyCompanyJobs(company: NearbyCompanyHit) {
    if (!nearbyCompanies.find(place => place.id === company.id)?.officeJobs?.jobIds.length) return;
    handleSelectNearbyCompany(company);
    setNearbySelection({ kind: "company", id: company.id, label: company.name });
    setPreferLiveResults(false);
    setNearbyRadarCollapsed(true);
    clearNarrowRoleFiltersForCompany("");
  }
  function harvestNearbyCompanyJobs(company: NearbyCompanyHit) {
    setSelectedNearbyCompanyId(company.id);
    setNearbySelection(undefined);
    clearNarrowRoleFiltersForCompany(company.searchKeyword);
    if (connected) {
      void searchSourceJobs(company.searchKeyword);
    } else {
      setCommandSection("platforms");
    }
  }
  function handleSelectIndexedNearbyBucket(entry: NearbyIndexedBucket) {
    if (entry.outsideCurrentFilter) {
      const locationId = entry.bucket.locationIds[0];
      if (!locationId || !resolveNearbyOfficeScope(data, activeRadarTarget, nearbyRadiusMeters, locationId)?.jobIds.length) return;
      setNearbySelection({ kind: "office", id: locationId, label: entry.bucket.label });
      setPreferLiveResults(false);
      clearNarrowRoleFiltersForCompany("");
      setNearbyRadarCollapsed(true);
      setFocusNearbyCompany({
        id: entry.bucket.id,
        requestId: crypto.randomUUID(),
        longitude: entry.bucket.longitude,
        latitude: entry.bucket.latitude,
      });
      return;
    }
    setBucket(entry.bucket);
    void activateMapBucket(entry.bucket);
  }

  function resetCamera() { camera.current = undefined; setFocus(undefined); setMapZoom(mode === "global" ? 1.65 : 3.1); setMapKey((k) => k + 1); setMapError(""); }
  function changeMapMode(next: "global" | "domestic") { camera.current = undefined; setFocus(undefined); setMncView(""); setMode(next); setMapZoom(next === "global" ? 1.65 : 3.1); setMapKey((k) => k + 1); setCountry(""); setRegion(""); setRegionText(""); setMapError(""); }
  function resetFilters() {
    setNearbySelection(undefined); setText(""); setCountry(""); setRegion(""); setRegionText(""); setChinaSelection({}); setAdminBoundary(null);
    setMncView(""); setOrigin(""); setOwnership(""); setSource(""); setSalaryMin(""); setSalaryMax(""); setMaxKm("");
    setIncludeUnclassified(false); setSort("relevance"); setDirection("desc"); setBucket(null);
    setPlatformFilter(""); setSalaryFilter(""); setDistanceFilter(""); setPubFilter("");
    setEmploymentSignalFilter(""); setHybridOnly(false); setEnglishEnvOnly(false); setRndCenterOnly(false);
    setAiPenetratedOnly(false);
  }

  function retryIndexConnection() {
    restoreConnection.current = false;
    if (devJobIndex && !token.trim() && !devAutoConnectSuppressed.current) void bootstrapDevIndex();
    else void connect({ endpoint, token }, true);
  }
  const indexError = dataMode === "live" ? connectionError : dataMode === "local" ? localError : "";
  const indexState = indexError ? "attention" : dataLoading ? "working" : data ? "ready" : "idle";
  const searchFilterCount = activeFilterCount + Number(Boolean(source)) + Number(Boolean(salaryMin || salaryMax))
    + Number(Boolean(maxKm && !distanceFilter)) + Number(Boolean(region))
    + Number(includeUnclassified && mode === "domestic" && !chinaFilter.selectedProvince);
  const settingsTitles = {
    maps: "地图与街道底图",
    connection: t("连接你的本机岗位索引", "Connect your local job index"),
    home: "离家距离 · 私人参照点",
    colors: "企业控股来源配色",
  };

  const openJobRef = useRef(openJob);
  openJobRef.current = openJob;
  const locateJobRef = useRef(locateJob);
  locateJobRef.current = locateJob;
  const handleCardOpen = useCallback((item: JobSearchItem) => {
    openJobRef.current(item);
  }, []);
  const handleCardLocate = useCallback((item: JobSearchItem) => {
    void locateJobRef.current(item);
  }, []);

  const commuteMapCallbacksRef = useRef({
    pickMapCoordinate: commuteHousing.handlePickMapCoordinate,
    selectHousingCandidate: commuteHousing.handleSelectHousingCandidate,
    selectSweetSpotById: commuteHousing.handleSelectSweetSpotById,
  });
  commuteMapCallbacksRef.current = {
    pickMapCoordinate: commuteHousing.handlePickMapCoordinate,
    selectHousingCandidate: commuteHousing.handleSelectHousingCandidate,
    selectSweetSpotById: commuteHousing.handleSelectSweetSpotById,
  };
  const handleMapPickCoordinate = useCallback(
    (picked: Parameters<NonNullable<AtlasPrototypeProps["onPickMapCoordinate"]>>[0]) => {
      commuteMapCallbacksRef.current.pickMapCoordinate(picked);
    },
    [],
  );
  const handleMapSelectHousingCandidate = useCallback((id: string | undefined) => {
    commuteMapCallbacksRef.current.selectHousingCandidate(id);
  }, []);
  const handleMapSelectSweetSpot = useCallback((id: string) => {
    commuteMapCallbacksRef.current.selectSweetSpotById(id);
  }, []);

  const {
    lens: overlayLens,
    isochrones: overlayIsochrones,
    activeRoute: overlayActiveRoute,
    anchors: overlayAnchors,
    activeAnchorId: overlayActiveAnchorId,
    sweetSpots: overlaySweetSpots,
    selectedSweetSpotId: overlaySelectedSweetSpotId,
    housingCandidates: overlayHousingCandidates,
    selectedHousingId: overlaySelectedHousingId,
    pickingMode: overlayPickingMode,
  } = commuteHousing.commuteOverlay;
  const stableCommuteOverlay = useMemo(
    () => ({
      lens: overlayLens,
      isochrones: overlayIsochrones,
      activeRoute: overlayActiveRoute,
      anchors: overlayAnchors,
      activeAnchorId: overlayActiveAnchorId,
      sweetSpots: overlaySweetSpots,
      selectedSweetSpotId: overlaySelectedSweetSpotId,
      housingCandidates: overlayHousingCandidates,
      selectedHousingId: overlaySelectedHousingId,
      pickingMode: overlayPickingMode,
    }),
    [
      overlayLens,
      overlayIsochrones,
      overlayActiveRoute,
      overlayAnchors,
      overlayActiveAnchorId,
      overlaySweetSpots,
      overlaySelectedSweetSpotId,
      overlayHousingCandidates,
      overlaySelectedHousingId,
      overlayPickingMode,
    ],
  );

  const stableCommuteBadgesRef = useRef(new Map<string, CardCommuteBadge>());
  const stableCommuteBadges = useMemo(() => {
    const prev = stableCommuteBadgesRef.current;
    const next = new Map<string, CardCommuteBadge>();
    for (const [jobId, badge] of commuteHousing.commuteBadgesByJobId) {
      const cached = prev.get(jobId);
      if (
        cached
        && cached.state === badge.state
        && cached.label === badge.label
        && cached.tooltip === badge.tooltip
        && cached.minutes === badge.minutes
      ) {
        next.set(jobId, cached);
      } else {
        next.set(jobId, badge);
      }
    }
    stableCommuteBadgesRef.current = next;
    return next;
  }, [commuteHousing.commuteBadgesByJobId]);

  const [perfLite, setPerfLite] = useState(() => isPerfLiteActive());
  useEffect(() => {
    const syncLite = () => {
      const lite = isPerfLiteActive();
      setPerfLite(lite);
      if (lite) {
        setRotating(false);
        setMapPresentation(prev => (prev.mode === "flat" ? prev : { mode: "flat", animate: false }));
      }
    };
    const onAtlasDowngrade = () => {
      setPerfLite(true);
      setRotating(false);
      setMapPresentation({ mode: "flat", animate: false });
    };
    window.addEventListener(PERF_LITE_CHANGED_EVENT, syncLite);
    window.addEventListener(PERF_ATLAS_DOWNGRADE_EVENT, onAtlasDowngrade);
    return () => {
      window.removeEventListener(PERF_LITE_CHANGED_EVENT, syncLite);
      window.removeEventListener(PERF_ATLAS_DOWNGRADE_EVENT, onAtlasDowngrade);
    };
  }, []);

  const softwareWebGl = useMemo(() => (active ? detectSoftwareWebGl() : false), [active]);
  const mapVisual = useMemo(
    () => ({
      viewMode: mapPresentation.mode,
      animateViewChange: mapPresentation.animate && !perfLite,
      autoRotate: rotating && !sourceSearching && !perfLite,
      maxDpr: perfLite || softwareWebGl ? 1 : 1.15,
      pedestal: !perfLite,
      entrance: !perfLite && !softwareWebGl,
      theme,
    }),
    [mapPresentation.animate, mapPresentation.mode, perfLite, rotating, softwareWebGl, sourceSearching, theme],
  );
  const resolvedBasemap = useMemo(
    () => (basemapId === "offline" ? null : basemapId === "auto" ? undefined : ATLAS_BASEMAPS.find((p) => p.id === basemapId)),
    [basemapId],
  );
  const resolvedRadarCenter = useMemo(
    () => (activeRadarTarget && activeRadarTarget.source !== "ip"
      ? { longitude: activeRadarTarget.longitude, latitude: activeRadarTarget.latitude, label: activeRadarTarget.label, origin: activeRadarTarget.origin }
      : undefined),
    [activeRadarTarget],
  );
  const mapZoomRef = useRef(mapZoom);
  mapZoomRef.current = mapZoom;
  const handleMapViewChange = useCallback((view: { zoom: number; center: [number, number]; pitch: number; bearing: number }) => {
    camera.current = view;
    if ((mapZoomRef.current >= 10) !== (view.zoom >= 10)) startTransition(() => setMapZoom(view.zoom));
  }, []);
  const handleMapCountry = useCallback((pick: { id: string; countryCode?: string }) => {
    if (mode === "domestic") {
      const province = findChinaProvinceByMapId(pick.id);
      if (province) setChinaSelection({ provinceCode: province.code });
      else setSourceSearchMessage("该区域尚未纳入当前国内行政目录，请按来源披露地点查询。");
    } else if (pick.countryCode) {
      setCountry(pick.countryCode);
      setRegion("");
      setRegionText("");
    }
  }, [mode]);
  const handleMapError = useCallback((error: Error) => {
    setMapError(error.message);
  }, []);
  const nearbyActionsRef = useRef({ filter: handleFilterNearbyCompanyJobs, harvest: harvestNearbyCompanyJobs });
  nearbyActionsRef.current = { filter: handleFilterNearbyCompanyJobs, harvest: harvestNearbyCompanyJobs };
  const handleHarvestNearbyCompanyJobs = useCallback((company: NearbyCompanyHit) => {
    nearbyActionsRef.current.harvest(company);
  }, []);
  const handleSearchNearbyCompanyJobs = useCallback((company: NearbyCompanyHit) => {
    if (company.officeJobs?.jobIds.length) nearbyActionsRef.current.filter(company);
    else nearbyActionsRef.current.harvest(company);
  }, []);

  const searchSourceJobsRef = useRef(searchSourceJobs);
  searchSourceJobsRef.current = searchSourceJobs;
  const retryIndexConnectionRef = useRef(retryIndexConnection);
  retryIndexConnectionRef.current = retryIndexConnection;
  const handleOpenFilterSettings = useCallback(() => setCommandSection("filters"), []);
  const handleOpenPlatformSettings = useCallback(() => setCommandSection("platforms"), []);
  const handleManageSources = useCallback(() => {
    setCommandSection("platforms");
    setReconciliationOpen(false);
    setSourcesOpen(true);
  }, []);
  const handleDiscoverOfficialJobs = useCallback(() => setDiscoveryOpen(true), []);
  const handleOpenAuthHub = useCallback(() => {
    setAuthHubProvider(undefined);
    setAuthHubOpen(true);
  }, []);
  const handleSearchSourceJobs = useCallback(() => searchSourceJobsRef.current(), []);
  const handleRetryConnection = useCallback(() => retryIndexConnectionRef.current(), []);
  const handleOpenConnectionSettings = useCallback(() => setSettings("connection"), []);
  const handleOpenHomeSettings = useCallback(() => setSettings("home"), []);
  const handleAbortSearch = useCallback(() => searchAbort.current?.abort(), []);
  const handleDismissSourceError = useCallback(() => setSourceErrorDismissed(true), []);
  const collectionRegionLabel = useMemo(
    () => [currentSearchPlan.platform.regionText, currentSearchPlan.district].filter(Boolean).join(" / "),
    [currentSearchPlan.platform.regionText, currentSearchPlan.district],
  );

  return <section ref={workspace} className="atlas-workspace atlas-experience atlas-command-center" data-pane-layout={layout} data-flexible-layout aria-label={t("岗位地图", "Opportunity atlas")}>
    <AtlasPrimarySearchBar
      active={active}
      text={text}
      setText={setText}
      mode={mode}
      chinaFilter={chinaFilter}
      chinaSelection={chinaSelection}
      setChinaSelection={setChinaSelection}
      chinaCities={chinaCities}
      chinaDistricts={chinaDistricts}
      country={country}
      setCountry={setCountry}
      countryOptions={countryOptions}
      setRegion={setRegion}
      regionText={regionText}
      setRegionText={setRegionText}
      sourceSearching={sourceSearching || stoppingHarvest}
      connecting={connecting}
      commandOpen={commandOpen}
      onOpenSettings={handleOpenFilterSettings}
      onOpenPlatformSearch={handleOpenPlatformSettings}
      searchFilterCount={searchFilterCount}
      searchableSources={searchableSources}
      searchSourceId={searchSourceId}
      setSearchSourceId={setSearchSourceId}
      searchAbort={searchAbort}
      searchDepth={searchDepth}
      setSearchDepth={setSearchDepth}
      searchConcurrency={searchConcurrency}
      setSearchConcurrency={setSearchConcurrency}
      collectionOpen={collectionOpen}
      setCollectionOpen={setCollectionOpen}
      allowVisualFallback={allowVisualFallback}
      setAllowVisualFallback={setAllowVisualFallback}
      collectionChannel={effectiveChannel}
      setCollectionChannel={setCollectionChannel}
      platformReady={platformReady}
      platformCapabilityMessage={connected ? platformCapabilityMessage : ""}
      collectionRegion={collectionRegionLabel}
      connected={connected}
      onManageSources={handleManageSources}
      onOpenJobSearch={onOpenJobSearch} onDiscoverOfficialJobs={handleDiscoverOfficialJobs}
      onOpenAuthHub={handleOpenAuthHub}
      onSearchSourceJobs={handleSearchSourceJobs}
      connectionError={connectionError}
      dataMode={dataMode}
      liveData={liveData}
      onRetryConnection={handleRetryConnection}
      onOpenConnectionSettings={handleOpenConnectionSettings}
      preview={preview}
      endpoint={endpoint}
      token={token}
      onConnect={connect}
      connectionNotice={connectionNotice}
      sourceSearchError={sourceSearchError}
      sourceErrorDismissed={sourceErrorDismissed}
      onDismissSourceError={handleDismissSourceError}
      indexError={indexError}
      locale={locale}
      t={t}
    />
    {showingDiscovery && <AtlasSettingsDialog title={t("按简历发现官网岗位", "Discover employer jobs")} onClose={closeDiscovery} closeLabel={t("关闭岗位发现", "Close job discovery")} className="atlas-discovery-dialog">
      {!token.trim() && <button type="button" onClick={retryIndexConnection} disabled={connecting}>{connecting ? t("正在连接…", "Connecting…") : t("连接本机岗位服务", "Connect local job service")}</button>}
      <Suspense fallback={<p role="status">{t("正在打开岗位发现…", "Opening job discovery…")}</p>}>
        <AtlasResumeDiscovery key={resumeIdentity} endpoint={endpoint} token={token}
          {...discoveryCriteria}
          targetRole={text.trim() || discoveryCriteria?.targetRole}
          location={currentSearchPlan.platform.regionText || discoveryCriteria?.location}
          onManageSources={company => { closeDiscovery(); setDiscoveredCompany(company ?? ""); setCommandSection("platforms"); setSourcesOpen(true); }}
          onCollected={retryIndexConnection} />
      </Suspense>
    </AtlasSettingsDialog>}
    {active && settings && <AtlasSettingsDialog title={settingsTitles[settings]} onClose={() => setSettings(null)}>
      <AtlasSettingsModalBody
        settings={settings}
        basemapId={basemapId}
        setBasemapId={setBasemapId}
        setMapError={setMapError}
        endpoint={endpoint}
        token={token}
        connecting={connecting}
        connectionError={connectionError}
        devAutoConnectSuppressed={devAutoConnectSuppressed}
        restoreConnection={restoreConnection}
        onConnect={connect}
        onChangeConnection={changeConnection}
        onDisconnect={disconnect}
        latitude={latitude}
        longitude={longitude}
        setLatitude={setLatitude}
        setLongitude={setLongitude}
        anchor={anchor}
        setAnchor={setAnchor}
        homeError={homeError}
        setHomeError={setHomeError}
        setMaxKm={setMaxKm}
        setDistanceFilter={setDistanceFilter}
        sort={sort}
        setSort={setSort}
        onClose={() => setSettings(null)}
        colors={colors}
        setColors={setColors}
        colorsMessage={colorsMessage}
        setColorsMessage={setColorsMessage}
      />
    </AtlasSettingsDialog>}
    <AtlasSettingsDialog id="atlas-settings-dialog" open={commandOpen && active} title="筛选与数据设置" closeLabel="关闭筛选与设置" className="atlas-workspace-controls" onClose={() => setCommandSection(null)}
      navigation={<nav className="atlas-settings-navigation" aria-label="设置区块">
        <button type="button" aria-controls="atlas-settings-filters" onClick={() => focusCommandSection("filters")}>筛选条件</button>
        <button type="button" aria-controls="atlas-settings-status" onClick={() => focusCommandSection("status")}>运行状态</button>
        <button type="button" aria-controls="atlas-settings-platforms" onClick={() => focusCommandSection("platforms")}>招聘平台与来源</button>
        <button type="button" aria-haspopup="dialog" onClick={() => showRecruitmentAccounts()}>招聘账号</button>
      </nav>}>
    <div className="atlas-command">
    <section id="atlas-settings-filters" className="atlas-settings-section" tabIndex={-1} aria-labelledby="atlas-settings-filters-title">
    <div className={`atlas-data-banner ${dataMode}`} data-state={indexState}>
      <div className="atlas-data-context" role="status">
        <span className="atlas-status-dot" aria-hidden="true" />
        <div className="atlas-data-context-copy">
          <strong>{dataMode === "demo" ? "演示模式 · 非真实招聘" : dataMode === "live" ? "真实来源 · 本机索引" : "真实来源 · 当前机会库"}</strong>
          <span className="atlas-data-meta">{dataMode === "demo" ? "合成样本，不计入真实岗位" : dataLoading ? "正在读取索引…" : indexError ? (data ? "连接异常 · 显示上次已读数据" : "索引尚未读取") : data ? `${data.jobs.length.toLocaleString("zh-CN")} 个来源岗位${dataMode === "live" ? ` · 索引版本 ${data.revision}` : ""}` : "等待连接"}</span>
        </div>
      </div>
      <div className="atlas-data-controls">
        <label className="atlas-data-selector"><span>数据视图</span><select aria-label="岗位数据视图" value={dataMode} onChange={(e) => chooseDataMode(e.target.value as AtlasDataMode)}><option value="local">当前机会库 · 真实来源</option><option value="live">本机采集索引 · 真实来源</option><option value="demo">合成演示 · 仅体验地图</option></select></label>
        <AtlasToolbarMenu className="atlas-banner-tools" label="索引工具">
          {dataMode === "local" && <button type="button" data-close-menu disabled={localLoading} onClick={() => setLocalReload((n) => n + 1)}><RefreshCw size={15} />{localLoading ? "正在读取…" : "重新读取机会库"}</button>}
          {dataMode === "live" && <button type="button" data-close-menu disabled={connecting} onClick={retryIndexConnection}><RefreshCw size={15} />重新读取索引</button>}
          {dataMode === "live" && connected && <button type="button" data-close-menu aria-expanded={reconciliationOpen} onClick={() => { setReconciliationOpen(!reconciliationOpen); setSourcesOpen(false); if (!reconciliationOpen) focusCommandSection("platforms"); }}>重复岗位核对</button>}
          {onOpenOpportunitySources && <button type="button" data-close-menu onClick={onOpenOpportunitySources}>全平台单岗读取（BOSS · 猎聘 · 51 · 领英 · Seek · Indeed · GradConnection）</button>}
        </AtlasToolbarMenu>
        <AtlasToolbarMenu className="atlas-top-actions" label={<><SlidersHorizontal size={15} aria-hidden="true" />地图与连接</>}>
          <button type="button" data-close-menu onClick={() => setSettings("maps")}><Globe2 size={16} />地图服务</button>
          <button type="button" data-close-menu onClick={() => setSettings("home")}><Home size={16} />{anchor ? t("已设置家庭参照点", "Home set") : t("设置离家距离", "Set home distance")}</button>
          <button type="button" data-close-menu onClick={() => setSettings("connection")}><Database size={16} />{t("连接本机服务", "Connect local service")}</button>
        </AtlasToolbarMenu>
      </div>
    </div>
    {localError && dataMode === "local" && <p role="alert" className="atlas-error">{localError}</p>}
    {dataMode === "local" && !!localData?.jobs.length && localWarnings > 0 && <p className="atlas-small">有 {localWarnings} 项来源字段提示：未提供的日期、结构化薪资与坐标保持未知。查看岗位详情核对原文；投递记录和联系人未进入地图数据。</p>}
    <h3 id="atlas-settings-filters-title">筛选条件</h3>
    {commandOpen && <div className="atlas-settings-scope">
      <label>岗位关键词<input aria-label="筛选关键词" value={text} onChange={event => setText(event.target.value)} placeholder="岗位、技能或公司" /></label>
      <AtlasRegionFilters fieldPrefix="设置中的" {...{ mode, chinaSelection, setChinaSelection, chinaCities, chinaDistricts, country, setCountry, countryOptions, setRegion, regionText, setRegionText, t }} />
    </div>}
    {resumePrefill.hasResumeData && (
      <section className="atlas-resume-prefill-bar" aria-label="简历画像与关键词快捷联动">
        <div className="atlas-prefill-main">
          <button
            type="button"
            className="atlas-prefill-btn"
            onClick={applyResumePrefill}
            title="根据当前简历的目标岗位、目标城市与期望薪资一键自动填入"
          >
            <Sparkles size={14} aria-hidden="true" />
            <span>参考当前简历自动填入<strong>（{resumePrefill.summaryLabel}）</strong></span>
          </button>
          {(resumePrefill.targetRole || resumeSkillChips.length > 0) && <div className="atlas-prefill-chips" role="group" aria-label="候选搜索词">
            <span className="atlas-prefill-hint">快捷词</span>
            {resumePrefill.targetRole && (
              <button
                type="button"
                className="atlas-chip-btn"
                aria-pressed={text.trim() === resumePrefill.targetRole.trim()}
                onClick={() => applyKeywordChip(resumePrefill.targetRole)}
                title={`设为搜索关键词：${resumePrefill.targetRole}`}
              >
                {resumePrefill.targetRole}
              </button>
            )}
            {resumeSkillChips.map((skill) => (
              <button
                key={skill}
                type="button"
                className="atlas-chip-btn"
                aria-pressed={text.trim() === skill.trim()}
                onClick={() => applyKeywordChip(skill)}
                title={`设为搜索关键词：${skill}`}
              >
                {skill}
              </button>
            ))}
          </div>}
        </div>
        {prefillNotice && <p className="atlas-prefill-notice" role="status"><Check size={13} aria-hidden="true" />{prefillNotice}</p>}
      </section>
    )}
    {commandOpen && <div className="atlas-filters" role="region" aria-label="更多岗位筛选">
      {mode === "global" && <label>工作地区<select aria-label="筛选工作地区" disabled={!regions.length && !region} value={region} onChange={(e) => { setRegion(e.target.value); setRegionText(""); }}><option value="">全部地区</option>{regions.map((entry) => <option key={entry.id} value={entry.id}>{entry.label} · {entry.jobs} 岗</option>)}</select>{!regions.length && <small>当前没有已收录地区选项；可在上方输入城市，再从来源获取。</small>}</label>}
      <label>企业性质<select aria-label="筛选企业性质" value={ownership} disabled={!coverage.totalJobs} onChange={(e) => setOwnership(e.target.value)}><option value="">全部性质</option>{[["private", "民营 / 私有控股"], ["state", "国有控股"], ["joint", "合资 / 共同控制"], ["dispersed", "分散持股"]].map(([id, label]) => <option key={id} value={id} disabled={!coverage.ownership.values.includes(id!)}>{label}</option>)}<option value="unknown">待核实</option></select>{!coverage.ownership.supported && <small>尚无已核实性质，可查看待核实岗位。</small>}</label>
      <label>控股方国家 / 地区<select value={origin} disabled={!coverage.totalJobs} onChange={(e) => setOrigin(e.target.value)}><option value="">全部来源</option>{foreignOrigins.length > 0 && <option value="FOREIGN_ALL">外企（全部境外控股）</option>}{foreignOrigins.length > 0 && FOREIGN_REGION_GROUPS.map((group) => <option key={group.id} value={group.id}>{group.label}</option>)}{originOptions}<option value="unknown">待核实</option></select>{!coverage.controller.supported && <small>缺控股来源证据，不能按品牌或工作地点猜测。</small>}</label>
      <label>岗位信息源<select aria-label="筛选岗位信息源" disabled={!coverage.source.supported && !source} value={source} onChange={(e) => setSource(e.target.value)}><option value="">全部来源</option>{coverage.source.options.map((entry) => <option key={entry.id} value={entry.id}>{entry.label} · {entry.jobs} 岗</option>)}</select></label>
      <label>最低年薪（万元 CNY）<input type="number" min="0" disabled={!coverage.salary.supported && !salaryMin} value={salaryMin} onChange={(e) => setSalaryMin(e.target.value)} />{!coverage.salary.supported && <small>{coverage.salary.fxBlockedJobs ? "缺有效汇率，当前薪资无法换算。" : "暂无可比较的税前固定年薪。"}</small>}</label>
      <label>最高年薪（万元 CNY）<input type="number" min="0" disabled={!coverage.salary.supported && !salaryMax} value={salaryMax} onChange={(e) => setSalaryMax(e.target.value)} /></label>
      <label>离家不超过（km）<input type="number" min="0" max="40100" disabled={(!coverage.distance.ready && !maxKm)} value={maxKm} onChange={(e) => setMaxKm(e.target.value)} placeholder={!coverage.distance.supported ? "岗位尚无可用坐标" : anchor ? "不限制" : "先设置参照点"} /><small>{!coverage.distance.supported ? "需岗位位置证据；仅有城市原文不能计算距离。" : !anchor ? "先设置家庭参照点。" : `${coverage.distance.jobs} 岗可计算；城市中心会标估算。`}</small></label>
      <button onClick={resetFilters}>清除筛选</button>
      {mode === "domestic" && <label className="atlas-unknown-toggle"><input type="checkbox" checked={includeUnclassified && !chinaFilter.selectedProvince} disabled={Boolean(chinaFilter.selectedProvince)} onChange={(e) => setIncludeUnclassified(e.target.checked)} />{chinaFilter.selectedProvince ? "已选行政范围，只匹配明确披露国家/地区的岗位" : `国内视图包含国家/地区待核实岗位（${coverage.country.missingJobs}）`}</label>}
    </div>}
    </section>
    <section id="atlas-settings-status" className="atlas-settings-section" tabIndex={-1} aria-labelledby="atlas-settings-status-title">
    <h3 id="atlas-settings-status-title">运行状态</h3>
    <AtlasActivityRail
      index={{ state: indexState, value: data?.jobs.length,
        detail: indexError ? "读取异常，可重试连接" : dataLoading ? "正在读取，可先浏览已到达的岗位" : dataMode === "demo" ? "合成样本 · 非真实招聘" : data ? "已收录，可即时筛选" : "连接后自动读取" }}
      collection={{ state: harvestFailed || sourceSearchError ? "attention" : sourceSearching && !harvestCancelled ? "working" : activeLiveHarvest ? "ready" : "idle",
        value: activeLiveHarvest?.totalCards ?? finiteProgressStat(harvestStage?.stats, "cardsFetched"),
        detail: harvestCancelled ? "已停止 · 保留收到的结果" : harvestFailed || sourceSearchError ? "部分未完成 · 查看采集详情" : sourceSearching ? "边采集边入库 · 可继续搜索" : harvestStage?.stage === "completed" ? "本轮已结束 · 覆盖范围见回执" : "按当前关键词与地区采集" }}
      enrichment={{ state: backgroundEnrichment.error || backgroundEnrichment.status?.workerState === "error" || backgroundEnrichment.status?.workerState === "stopped" || (backgroundEnrichment.status?.failed ?? 0) > 0 ? "attention" : backgroundEnrichment.loading || (backgroundEnrichment.status?.pending ?? 0) + (backgroundEnrichment.status?.running ?? 0) > 0 ? "working" : backgroundEnrichment.status ? "ready" : "idle",
        value: backgroundEnrichment.status ? backgroundEnrichment.status.pending + backgroundEnrichment.status.running : undefined,
        detail: backgroundEnrichment.error || backgroundEnrichment.status?.workerState === "error" ? "状态异常 · 任务保留" : backgroundEnrichment.status?.workerState === "stopped" ? "后台已停 · 任务保留" : (backgroundEnrichment.status?.failed ?? 0) > 0 ? "部分任务异常 · 详情见列表" : backgroundEnrichment.status ? "后台自动处理，不阻塞搜索" : "连接后自动跟随入库" }}
      map={{ state: mapError ? "attention" : querying ? "working" : result ? "ready" : "idle", value: result ? mappableJobCount : undefined,
        detail: mapError ? "地图暂不可用 · 列表仍可用" : querying ? "正在更新 · 可继续阅读" : result && !mappableJobCount ? "暂无来源精确坐标" : mapLevel === "location" ? "街道层级 · 来源真实坐标" : "仅展示来源真实坐标" }}
    />
    {intervenePlatforms.length > 0 && (
      <div className="atlas-intervene-banner" role="alert">
        <div className="atlas-intervene-content">
          <strong><AlertTriangle size={14} /> 检测到【{intervenePlatforms.join("、")}】需要登录或安全验证</strong>
          <span>{embeddedRecruitment ? "在招聘账号面板完成对应平台的验证，再继续上次采集。" : "后台采集已暂停，查询已保留。可在 BetterMe 桌面版的「招聘账号」内完成登录或验证后采集，也可手动导入岗位。"}</span>
        </div>
        <div className="atlas-intervene-actions">
          <button type="button" className="btn-intervene-focus" onClick={openHarvestLogin}>
            <ShieldCheck size={13} />
            <span>{embeddedRecruitment ? "处理待验证平台" : "手动导入岗位"}</span>
          </button>
          {embeddedRecruitment && <button type="button" className="btn-intervene-retry" disabled={!canActOnHarvestRecovery} onClick={() => void harvestRecovery.continuePrevious().catch(() => { /* Visible in harvest recovery status. */ })}>
            <RefreshCw size={13} />
            <span>已完成，继续上次采集</span>
          </button>}
        </div>
      </div>
    )}
    </section>
    <section id="atlas-settings-platforms" className="atlas-settings-section" tabIndex={-1} aria-labelledby="atlas-settings-platforms-title">
    <div className="atlas-settings-section-header">
      <h3 id="atlas-settings-platforms-title">招聘平台与来源</h3>
      <button type="button" aria-expanded={sourcesOpen} onClick={() => { setSourcesOpen(!sourcesOpen); setReconciliationOpen(false); setSettings(null); }}>来源工具</button>
    </div>
    {active && reconciliationOpen && connected && dataMode === "live" && liveData && <Suspense fallback={<p role="status">正在打开重复岗位核对…</p>}><AtlasReconciliationPanel endpoint={endpoint} token={token} data={liveData} onClose={() => setReconciliationOpen(false)} onSnapshot={snapshot => {
      searchAbort.current?.abort(); setLiveData(current => current && current.revision > snapshot.revision ? current : snapshot);
      setSourceSearchMessage(`已读取岗位处理记录，索引版本 ${snapshot.revision}。列表与地图会按当前来源组合重新计算。`);
    }} /></Suspense>}
    {sourcesOpen && <Suspense fallback={<p role="status">正在加载来源工具…</p>}><AtlasSourcesPanel initialCompany={discoveredCompany} endpoint={endpoint} token={token} onSnapshot={(snapshot) => { searchAbort.current?.abort(); setLiveData(current => current && current.revision > snapshot.revision ? current : snapshot); setDataMode("live"); }} onClose={() => { setSourcesOpen(false); setDiscoveredCompany(""); }} /></Suspense>}
    <p className="atlas-small">{connected ? `本机配置来源 ${selectedSearchSources.length} 个。` : "连接本机服务后可查询已配置的岗位来源。"}</p>
    {!platformReady && <p className="atlas-small" role="status">{platformCapabilityMessage}</p>}
    {commandOpen && <PlatformSearchLinks inline {...currentSearchPlan.platform} dedicatedBrowserAvailable={platformCapability?.dedicated ?? false} zhaopinBatchAvailable={platformCapability?.zhaopin ?? false} embedded={embeddedRecruitment} onOpenRecruitmentAccounts={showRecruitmentAccounts} onOpenSingleJob={onOpenOpportunitySources} onReviewCard={(card, capturedAt) => onSaveOpportunity({ token: crypto.randomUUID(), title: card.title, description: `[原站搜索列表卡片摘要，非完整 JD；请打开岗位原文核对]\n${card.cardText}`, sourceUrl: card.url, sourcePlatform: card.platform, collectedAt: capturedAt, sourcePublishedText: card.publicationText })} onIndexCard={(card, receipt, provider) => {
      if (!connected) { setSettings("connection"); setSourceSearchMessage("请先连接本机岗位索引，再核对卡片入库。"); return; }
      const parsed = ReviewedCardsCaptureSchema.safeParse({ provider, pageUrl: receipt.url, capturedAt: receipt.capturedAt, cards: [card] });
      if (!parsed.success) { setSourceSearchError("这张卡片的来源或字段证据不足，未加入索引；请打开原岗位核对。"); return; }
      setCardReview(parsed.data);
    }} onIndexCards={(cards, receipt, provider) => {
      if (!connected) { setSettings("connection"); setSourceSearchMessage("请先连接本机岗位索引，再核对卡片入库。"); return; }
      const parsed = ReviewedCardsCaptureSchema.safeParse({ provider, pageUrl: receipt.url, capturedAt: receipt.capturedAt, cards });
      if (!parsed.success) { setSourceSearchError("卡片数据证据不足，未加入索引；请打开原岗位核对。"); return; }
      setCardReview(parsed.data);
    }} />}
    {cardReview && connected && liveData && <Suspense fallback={<p role="status">正在打开卡片核对…</p>}><AtlasReviewedCardImport key={`${cardReview.capturedAt}:${cardReview.cards[0]!.url}`} endpoint={endpoint} token={token} capture={cardReview} revision={liveData.revision} onClose={() => setCardReview(undefined)} onSnapshot={snapshot => {
      searchAbort.current?.abort();
      setLiveData(current => current && current.revision > snapshot.revision ? current : snapshot); setDataMode("live");
    }} /></Suspense>}
    {commandOpen && mode === "domestic" && <p className="atlas-small">按省 → 市 → 区县逐级选择，修改上级会清除下级。大陆三级目录采用 2023 统计区划快照，部分末级为镇街/功能区；港澳台保留地区筛选，下级目录待补充。岗位只披露城市时，选择区县会排除位置不明确的岗位。</p>}
    {commandOpen && connected && selectedSearchSources.length > 0 && <details className="atlas-source-limits"><summary>本次实际读取范围 · {selectedSearchSources.length} 个已配置岗位来源（{Math.min(searchConcurrency, selectedSearchSources.length)} 源并发）</summary><ul>{selectedSearchSources.map((entry) => <li key={entry.sourceId}>{entry.attribution.label}：最多 {Math.min(searchDepth === "quick" ? 50 : searchDepth === "deep" ? 2000 : 500, entry.refreshPolicy.maxRecords)} 条 / {Math.min(searchDepth === "quick" ? 2 : searchDepth === "deep" ? 50 : 20, entry.refreshPolicy.maxPages)} 页{entry.options?.fetchDetails === true && typeof entry.options.maxDetailRequestsPerPage === "number" ? `，每页最多 ${entry.options.maxDetailRequestsPerPage} 个详情` : ""}</li>)}</ul><p>这里只查询已配置的岗位来源（企业官网或公开聚合源）。下方原站浏览器搜索独立执行，不计入官网来源回执。</p><button type="button" onClick={() => setSourcesOpen(true)}>管理与扩展来源</button></details>}
    {mode === "domestic" && chinaFilter.selectedDistrict && <p className="atlas-small">原站搜索链接只应用城市范围；区县条件在已收录岗位的位置原文中复核。尚未披露区县不算命中。</p>}
    <AtlasSearchProgress progress={searchProgress} busy={sourceSearching} onCancel={cancelSourceSearch} onReviewSource={setSourceReview} />
    {sourceReview?.receipt && reviewSource && <Suspense fallback={<p role="status">正在加载来源候选核对…</p>}><AtlasSourceCandidateReview key={`${sourceReview.receipt.run.runId}:${endpoint}`} endpoint={endpoint} token={token} source={reviewSource} request={{ scope: sourceReview.receipt.localFilters, maxRecords: sourceReview.receipt.run.scope.maxRecords }} onClose={() => setSourceReview(undefined)} onReview={onSaveOpportunity} /></Suspense>}
    {!sourceSearching && (showHarvestStatus || searchProgress) && (sourceSearchMessage || sourceSearchError)
      ? <details className="atlas-search-diagnostics">
          <summary role={sourceSearchError ? "alert" : undefined}>{sourceSearchError?.includes("未收到本机服务回执")
            ? "未收到本机服务回执；请求标识已保留，重试会先核对结果 · 查看详情"
            : sourceSearchError ? "本轮有来源未完成，已保留收到的结果 · 查看原始消息" : "本轮来源消息 · 查看详情"}</summary>
          {sourceSearchMessage && <p className="atlas-search-notice">{sourceSearchMessage}</p>}
          {sourceSearchError && <p className="atlas-error">{sourceSearchError}</p>}
        </details>
      : <>{sourceSearchMessage && <p role="status" className="atlas-search-notice">{sourceSearchMessage}</p>}{sourceSearchError && <p role="alert" className="atlas-error">{sourceSearchError}</p>}</>}
    <div className="atlas-coverage" aria-label="当前索引筛选覆盖"><span>当前视图 {coverage.totalJobs} 岗{text.trim() || chinaFilter.selectedProvince || country ? `（命中 ${result?.totalJobs ?? 0} 岗）` : ""}</span><span>国家/地区 {coverage.country.jobs} 岗</span><span>可比较年薪 {coverage.salary.jobs} 岗</span><span>可计算距离 {coverage.distance.jobs} 岗</span><span>已核实企业性质 {coverage.ownership.jobs} 岗</span><span>已定位 {coverage.map.jobs} 岗</span></div>
    {connected && dataMode === "live" && Boolean(data?.jobs.length) && <div className="atlas-enrichment-entry"><span>当前页 {matchingPageItems.length} 条，筛选共 {bucket?.jobCount ?? result?.totalJobs ?? 0} 个岗位（全库 {data?.jobs.length ?? coverage.totalJobs}）。地图只标有来源坐标的岗位。</span><button type="button" disabled={!visibleItems.length} onClick={beginAddressEnrichment}><MapPin size={14} />补全当前页办公地点</button><small>办公地点补全本次最多读取 50 个未定位结果；来源地址和候选坐标都要核对，不自动生成办公坐标。</small></div>}
    {queryError && <p className="atlas-error" role="alert">{queryError}</p>}
    {computedMetadata.error && <p className="atlas-error" role="alert">{computedMetadata.error}</p>}
    {mapReferences.loading && <p className="atlas-small" role="status"><Loader2 size={14} className="animate-spin" /> 正在读取城市分布参考，岗位列表可继续使用… <button type="button" onClick={mapReferences.cancel}>取消地图参考读取</button></p>}
    {mapReferences.error && <p className="atlas-small" role="status">{mapReferences.error} <button type="button" onClick={mapReferences.retry}>重新读取城市参考</button></p>}
    {mapReferences.result && <div className="atlas-small" aria-label="城市参考数据来源">城市分布采用离线地名数据，保留来源岗位地点；不确认办公地址。{mapReferences.result.provenance?.attribution}{mapReferences.result.truncated && ` · 本次只处理 ${mapReferences.result.processedLocations}/${mapReferences.result.totalLocations} 个地点，未处理地点仍待定位。`}{mapReferences.result.warnings.length > 0 && <details><summary>城市参考范围与提示</summary><ul>{mapReferences.result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></details>}</div>}
    </section>
    </div>
    </AtlasSettingsDialog>
    {showHarvestStatus && <AtlasHarvestProgress
      visualConsent={<HarvestVisualConsent checked={allowVisualFallback} onChange={setAllowVisualFallback} />}
      agentConfig={agentConfig}
      active={active}
      onAskAgent={onAskAgentAboutHarvest}
      progress={harvestStage}
      discoveredCards={liveHarvest?.totalCards}
      providers={liveHarvest?.providers}
      importFailures={harvestImportFailures}
      failureMessage={harvestFailureMessage}
      busy={sourceSearching && !harvestCancelled && !harvestFailed && harvestStage?.stage !== "completed"}
      cancelled={harvestCancelled}
      failed={harvestFailed}
      onCancel={sourceSearching && !harvestFailed && harvestStage?.stage !== "completed" ? cancelSourceSearch : undefined}
      onOpenLogin={embeddedRecruitment ? openHarvestLogin : undefined}
      onResume={canActOnHarvestRecovery ? () => void harvestRecovery.continuePrevious().catch(() => { /* The status keeps the actual recovery error visible. */ }) : undefined}
      onDiscardRecovery={canActOnHarvestRecovery && harvestRecovery.state.recoveryId ? () => void discardHarvestRecovery() : undefined}
      recoveryMessage={harvestRecovery.state.message}
      recoveryPhase={harvestRecovery.state.phase}
      addressCoverage={addressCoverage}
      onReviewAddresses={canReviewLiveAddresses && !liveAddressLoading ? () => void beginLiveAddressEnrichment() : undefined}
      onViewLiveCards={activeLiveHarvest?.totalCards ? openLiveCards : undefined}
    />}
    {liveScopeActive && <div className="atlas-address-coverage" aria-label="本轮与地图关联口径" role="status"><div>
      <strong>本轮地区匹配 {scopedLiveHarvest?.totalCards ?? 0} 张平台卡片{result && resultData === data ? ` · 已入库且匹配 ${result.totalJobs} 岗 · 地图覆盖 ${mappableJobCount} 岗` : " · 索引与地图同步中"}</strong>
      <span>{liveAddressLoading ? "正在核对本轮索引范围…" : "地图覆盖本轮已关联索引、符合当前地区且有办公地址证据的岗位。卡片数仅统计招聘平台。"}</span>
      {liveAddressError && <span role="alert">{liveAddressError}</span>}
    </div></div>}
    {!showingLiveRun && dataMode === "live" && connected && result && noPreciseLocationJobCount > 0 && <div className="atlas-address-coverage" aria-label="地图地址覆盖" role="status">
      <div><strong>{mappableCoordinateCount.toLocaleString("zh-CN")} 个坐标点 · {mappableLocationCount.toLocaleString("zh-CN")} 个来源地址 · 覆盖 {mappableJobCount.toLocaleString("zh-CN")} 岗{cityReferences.length > 0 ? ` · 另有 ${cityReferences.length.toLocaleString("zh-CN")} 个城市参考（覆盖 ${cityReferenceJobCount.toLocaleString("zh-CN")} 岗，估算）` : ""}</strong>
        <span>{noPreciseLocationJobCount.toLocaleString("zh-CN")} 个岗位暂无可验证办公地址；城市 / 区域不作为办公地址。{cityReferences.length > 0 ? `已以城市参考圈展示 ${cityReferenceJobCount.toLocaleString("zh-CN")} 岗分布，点击圆圈可按城市筛选。` : ""}</span></div>
      <button type="button" disabled={!unlocatedPageItems.length} onClick={beginAddressEnrichment}><MapPin size={14} />补全当前页办公地点</button>
    </div>}
    <AtlasWorkbench detailKey={readingRevision} mapFocusKey={focus?.requestId} pickingOnMap={Boolean(commuteHousing.pickingMode)} onCloseDetail={() => { closeJob(); setDetailReviewJobId(""); setEnrichmentScope(null); }} active={active} layout={layout} modalSuspended={Boolean(commandOpen || authHubOpen || collectionOpen || settings || showingDiscovery)} hasDetail={Boolean((selected && data) || detailReviewJobId || enrichmentScope)} empty={emptyIndex}
      map={<div className="atlas-map-column"><div className={`atlas-map-card ${theme}`}><details className="atlas-view-fold"><summary>视图 · {mode === 'global' ? '全球' : '国内'} / {mapPresentation.mode === 'flat' ? '2D' : '3D'}</summary><AtlasMapToolbar mode={mode} onModeChange={changeMapMode} viewMode={mapPresentation.mode} onViewChange={(mode, animate) => { setMapPresentation({ mode, animate }); setRotating(false); }} rotating={rotating} onToggleRotation={() => setRotating(!rotating)} onReset={resetCamera} globalLabel={t("全球", "Global")} domesticLabel={t("国内", "China")} /></details><div className="atlas-scene" ref={scene}>{effectiveMapAwake && <Suspense fallback={<div className="atlas-map-loading"><span className="atlas-map-loading-stack" aria-hidden="true"><i /><i /><i /></span><strong>正在准备地图</strong><small>岗位列表可先浏览，地图随后就绪。</small></div>}><AtlasMap resetRevision={mapKey} mode={mode} basemap={resolvedBasemap} buckets={locatedBuckets} cityReferences={cityReferences} onSelectCityReference={pickPrecision} geometry={result ? resultGeometry : undefined} framingKey={selectionKey} bounds={displayFrame?.bounds} boundsMaxZoom={displayFrame?.maxZoom} adminBoundary={adminBoundary} selectedBucketId={bucket?.id} selectedRegionId={mode === "domestic" ? chinaFilter.selectedProvince?.mapId : region || country || undefined} initialView={camera.current} focus={focus} selectedJobId={selectedId} onUserLocationChange={handleUserLocationFixChange} nearbyCompanies={nearbyCompanies} selectedNearbyCompanyId={selectedNearbyCompanyId} radarCenter={resolvedRadarCenter} focusNearbyCompany={focusNearbyCompany} onSelectNearbyCompany={handleSelectNearbyCompany} onHarvestNearbyCompanyJobs={handleHarvestNearbyCompanyJobs} onSearchNearbyCompanyJobs={handleSearchNearbyCompanyJobs} onScanViewportArea={handleScanViewportArea} commuteOverlay={stableCommuteOverlay} onPickMapCoordinate={handleMapPickCoordinate} onSelectHousingCandidate={handleMapSelectHousingCandidate} onSelectSweetSpot={handleMapSelectSweetSpot} visual={mapVisual} onViewChange={handleMapViewChange} onPick={setBucket} onActivateBucket={activateMapBucket} onCountry={handleMapCountry} onError={handleMapError} /></Suspense>}
        {!querying && !sourceSearching && !connecting && !locatedBuckets.length && !cityReferences.length && !nearbyCompanies.length && !(activeRadarTarget && activeRadarTarget.source !== "ip") && (result?.totalJobs ?? 0) > 0 && <div className={`atlas-map-empty-overlay ${theme}`} role="status"><AtlasIllustration kind="discovery" interactive={false} /><strong>暂无可验证办公地址</strong><span>当前 {result?.totalJobs.toLocaleString()} 个匹配岗位暂无可绘制的办公地点。</span>{text.trim() && <button type="button" onClick={() => setText("")}><Search size={13} />扩大到全部关键词结果</button>}{connected && dataMode === "live" && unlocatedPageItems.length > 0 && <button type="button" onClick={beginAddressEnrichment}><MapPin size={13} />补全当前页办公地点</button>}<small>有来源或本人核对的办公坐标后，可点击地图点查看岗位。</small></div>}
      </div>{mapError && <div role="alert" className="atlas-render-error">三维地图暂不可用：{mapError}。岗位列表仍可使用。<button onClick={() => { setMapKey((k) => k + 1); setMapError(""); }}>重试</button></div>}</div>
      <div className="atlas-map-footer"><AtlasPrecisionStrip total={result?.totalJobs} grades={grades} selected={levelPick} onSelect={pickPrecision} />{(mappableLocationCount > 0 || cityReferences.length > 0) ? <small className="atlas-map-coordinate-note" aria-label="地图坐标统计">当前结果含 {mappableCoordinateCount} 个真实坐标，承载 {mappableLocationCount} 个来源地址、{mappableJobCount} 个岗位{cityReferences.length > 0 ? `；另有 ${cityReferences.length} 个城市分布参考，覆盖 ${cityReferenceJobCount} 个岗位（城市估算非办公地址）` : ""}。地图标记按视角聚合，点击可逐个选择。</small> : <small className="atlas-map-coordinate-note" aria-hidden="true">{"\u00a0"}</small>}</div></div>}
      jobs={<aside ref={resultsScrollRef} className={`atlas-results ${showLiveCardList ? "is-live-source-results" : ""}`}>
        <div className="atlas-spatial-lens-bar" role="group" aria-label={t("空间决策模式", "Spatial decision lens")}>
          <button
            type="button"
            className={commuteHousing.lens === "jobs" ? "is-active" : ""}
            aria-pressed={commuteHousing.lens === "jobs"}
            onClick={() => commuteHousing.setLens("jobs")}
          >
            <Briefcase size={13} aria-hidden="true" />
            <span>{t("岗位探索", "Jobs")}</span>
          </button>
          <button
            type="button"
            className={commuteHousing.lens === "commute" ? "is-active" : ""}
            aria-pressed={commuteHousing.lens === "commute"}
            onClick={() => commuteHousing.setLens("commute")}
          >
            <TrainFront size={13} aria-hidden="true" />
            <span>{t("通勤等时圈", "Commute")}</span>
          </button>
          <button
            type="button"
            className={commuteHousing.lens === "housing" ? "is-active" : ""}
            aria-pressed={commuteHousing.lens === "housing"}
            onClick={() => commuteHousing.setLens("housing")}
          >
            <Building2 size={13} aria-hidden="true" />
            <span>{t("租房与黄金圈", "Housing")}</span>
            {commuteHousing.housingCandidates.length > 0 && (
              <b className="atlas-lens-count">{commuteHousing.housingCandidates.length}</b>
            )}
          </button>
        </div>
        {commuteHousing.lens !== "jobs" && (
          <Suspense fallback={<p className="atlas-small" role="status">{t("正在准备通勤与租房空间决策模块…", "Loading commute & housing module…")}</p>}>
            <AtlasCommuteHousingPanel
              lens={commuteHousing.lens}
              onChangeLens={commuteHousing.setLens}
              anchors={commuteHousing.anchors}
              activeAnchor={commuteHousing.activeAnchor}
              onUpsertAnchor={commuteHousing.handleUpsertAnchor}
              onDeleteAnchor={commuteHousing.handleDeleteAnchor}
              onSelectAnchor={commuteHousing.handleSelectAnchor}
              mode={commuteHousing.mode}
              onChangeMode={commuteHousing.setMode}
              departureSlot={commuteHousing.departureSlot}
              onChangeDepartureSlot={commuteHousing.setDepartureSlot}
              maxCommuteMinutes={commuteHousing.maxCommuteMinutes}
              onChangeMaxCommuteMinutes={commuteHousing.setMaxCommuteMinutes}
              showIsochrones={commuteHousing.showIsochrones}
              onToggleIsochrones={commuteHousing.setShowIsochrones}
              sortByCommute={commuteHousing.sortByCommute}
              onToggleSortByCommute={commuteHousing.toggleSortByCommute}
              activeRouteJobTitle={selected?.job.title.value}
              activeRoute={commuteHousing.activeRoute}
              amapConfigured={commuteHousing.amapConfigured}
              mappableJobs={commuteHousing.mappableJobs}
              selectedSweetSpotJobIds={commuteHousing.selectedSweetSpotJobIds}
              onChangeSweetSpotJobIds={commuteHousing.setSelectedSweetSpotJobIds}
              includePartnerInSweetSpot={commuteHousing.includePartnerInSweetSpot}
              onTogglePartnerInSweetSpot={commuteHousing.setIncludePartnerInSweetSpot}
              sweetSpots={commuteHousing.sweetSpots}
              selectedSweetSpotId={commuteHousing.selectedSweetSpotId}
              onSelectSweetSpot={commuteHousing.handleSelectSweetSpot}
              housingCandidates={commuteHousing.housingCandidates}
              selectedHousingId={commuteHousing.selectedHousingId}
              onSelectHousingCandidate={commuteHousing.handleSelectHousingCandidate}
              onUpsertHousingCandidate={commuteHousing.handleUpsertHousingCandidate}
              onDeleteHousingCandidate={commuteHousing.handleDeleteHousingCandidate}
              pickingMode={commuteHousing.pickingMode}
              onRequestMapPick={commuteHousing.setPickingMode}
              lastMapPickedCoord={commuteHousing.lastMapPickedCoord}
              hideLensSwitcher
              scopedL2Quotes={commuteHousing.scopedL2Quotes}
            />
          </Suspense>
        )}
        <div className="atlas-results-heading">
          <div className="atlas-results-heading-left">
            <span className="atlas-eyebrow">YOUR OPPORTUNITY RADAR</span>
            <h2>
              {showLiveCardList ? "原站实时岗位" : bucket?.label ?? nearbySelection?.label ?? (liveScopeActive ? "本轮已入库岗位" : t("探索机会", "Explore opportunities"))}{" "}
              <span>
                {showLiveCardList
                  ? activeLiveHarvest?.totalCards
                  : commuteHousing.lens === "commute" && commuteHousing.maxCommuteMinutes !== undefined && commuteHousing.activeAnchor
                    ? (listPage?.totalJobs ?? 0) <= pageSize
                      ? commuteHousing.displayedVisibleItems.length
                      : listPage?.totalJobs ?? result?.totalJobs ?? "—"
                    : bucket
                      ? bucket.jobCount
                      : cityPick
                        ? cityPick.jobCount
                        : levelPick
                          ? listResultIdentity === listIdentity
                            ? listPage?.totalJobs ?? "—"
                            : "—"
                          : result?.totalJobs ?? "—"}
              </span>
            </h2>
            {!showLiveCardList && result && (
              <p className="atlas-results-map-summary" role="status">
                <MapPin size={12} aria-hidden="true" />
                {mappableCoordinateCount.toLocaleString("zh-CN")} 个坐标点 · {mappableLocationCount.toLocaleString("zh-CN")} 个来源地址 · 覆盖 {mappableJobCount.toLocaleString("zh-CN")} 岗{cityReferences.length > 0 ? ` · ${cityReferences.length.toLocaleString("zh-CN")} 个城市参考（${cityReferenceJobCount.toLocaleString("zh-CN")} 岗）` : ""}
              </p>
            )}
            {(levelPick || cityPick) && <button type="button" className="atlas-city-clear-btn" onClick={() => setPrecisionPick(undefined)}>{cityPick ? `${cityPick.label} · 城市参考` : precisionLabels[levelPick!]} · 清除筛选</button>}
            {bucket && <p className="atlas-selected-location-note" role="status">地图点位 · {mapBucketPrecisionLabel(bucket)} · 招聘来源见下方岗位详情</p>}
          </div>
          <div className="atlas-results-heading-actions">
            {resumePrefill.hasResumeData && resumeMatchQuery && !activeLiveHarvest && (
              <button
                type="button"
                className={`atlas-resume-match-btn ${resumeMatchActive ? "is-active" : ""}`}
                aria-pressed={resumeMatchActive}
                onClick={toggleResumeMatch}
                title={resumeMatchActive ? `点击清除「${resumeMatchQuery}」简历筛选，查看全部岗位` : `按当前简历方向「${resumeMatchQuery}」一键筛选已收录岗位`}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>{resumeMatchActive ? `已匹配 · ${resumeMatchQuery}` : "匹配我的简历"}</span>
                {resumeMatchActive && <X size={12} aria-hidden="true" />}
              </button>
            )}
            {liveHarvest && matchesLiveHarvestQuery(liveHarvest, liveHarvestQuery) && !bucket && (
              <button type="button" className="atlas-city-clear-btn" onClick={() => setPreferLiveResults(!preferLiveResults)}>
                {liveScopeActive ? "查看索引" : "查看实时结果"}
              </button>
            )}
            {nearbySelection && <button type="button" className="atlas-city-clear-btn" onClick={() => setNearbySelection(undefined)}>清除附近办公点筛选</button>}
            {activeLiveHarvest && <button type="button" className="atlas-city-clear-btn" disabled={sourceSearching || stoppingHarvest} onClick={() => void searchLivePlatformsOnly()}>重新实时抓取</button>}
            {querying && <Loader2 size={16} className="animate-spin text-emerald-500" />}
            {bucket && (
              <button
                type="button"
                className="atlas-city-clear-btn"
              aria-label="取消位置选择"
                onClick={() => setBucket(null)}
                title="返回全部位置"
              >
                <X size={13} />
                <span>清除位置</span>
              </button>
            )}
            <button
              type="button"
              hidden={Boolean(activeLiveHarvest)}
              className={`atlas-filter-toggle-btn ${filtersCollapsed ? "is-collapsed" : "is-expanded"}`}
              onClick={() => setFiltersCollapsed((prev) => !prev)}
              aria-expanded={!filtersCollapsed}
              aria-controls="atlas-quick-filters"
              title={filtersCollapsed ? "展开多维筛选条件" : "收起多维筛选条件"}
            >
              <SlidersHorizontal size={13} />
              <span>{filtersCollapsed ? "展开筛选" : "收起筛选"}</span>
              {activeFilterCount > 0 && (
                <span className="atlas-filter-count-badge">{activeFilterCount}</span>
              )}
              {filtersCollapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </button>
          </div>
        </div>

        <AtlasQuickFilters
          active={effectiveFiltersAwake}
          activeFilterCount={activeFilterCount}
          activeFilterPills={activeFilterPills}
          filtersCollapsed={filtersCollapsed}
          hasLiveHarvest={Boolean(activeLiveHarvest)}
          coverage={coverage}
          mncView={mncView}
          ownership={ownership}
          origin={origin}
          foreignOrigins={foreignOrigins}
          colors={colors}
          employmentSignalFilter={employmentSignalFilter}
          hybridOnly={hybridOnly}
          englishEnvOnly={englishEnvOnly}
          rndCenterOnly={rndCenterOnly}
          platformFilter={platformFilter}
          salaryFilter={salaryFilter}
          distanceFilter={distanceFilter}
          pubFilter={pubFilter}
          anchor={anchor}
          latitude={latitude}
          longitude={longitude}
          maxKm={maxKm}
          text={text}
          penetratedCount={penetratedCount}
          aiPenetratedOnly={aiPenetratedOnly}
          result={result}
          onSelectMncView={handleSelectMncView}
          setOwnership={setOwnership}
          setOrigin={setOrigin}
          setEmploymentSignalFilter={setEmploymentSignalFilter}
          setHybridOnly={setHybridOnly}
          setEnglishEnvOnly={setEnglishEnvOnly}
          setRndCenterOnly={setRndCenterOnly}
          setPlatformFilter={setPlatformFilter}
          setSalaryFilter={setSalaryFilter}
          setDistanceFilter={setDistanceFilter}
          setPubFilter={setPubFilter}
          setMaxKm={setMaxKm}
          setAiPenetratedOnly={setAiPenetratedOnly}
          onOpenHomeSettings={handleOpenHomeSettings}
          onResetFilters={resetFilters}
          t={t}
        />
      <AtlasBackgroundEnrichmentStatus state={backgroundEnrichment} />
      {activeRadarTarget && (
        <AtlasNearbyRadar
          radarCenter={{
            longitude: activeRadarTarget.longitude,
            latitude: activeRadarTarget.latitude,
            label: activeRadarTarget.label,
            origin: activeRadarTarget.origin,
            source: activeRadarTarget.source,
          } satisfies NearbyRadarCenterView}
          hasUserFix={Boolean(userLocationFix && userLocationFix.source !== "ip")}
          companies={nearbyCompanies}
          nearbyBuckets={nearbyIndexedBuckets}
          loading={nearbyLoading}
          error={nearbyError}
          radiusMeters={nearbyRadiusMeters}
          collapsed={nearbyRadarCollapsed}
          selectedCompanyId={selectedNearbyCompanyId}
          anchorSyncedToFix={anchorSyncedToFix}
          sortByDistanceActive={sort === "distance" && direction === "asc"}
          connected={connected}
          busyHarvesting={sourceSearching}
          onToggleCollapsed={() => setNearbyRadarCollapsed((prev) => !prev)}
          onChangeRadius={(nextRadius) => setNearbyRadiusMeters(nextRadius)}
          onRefresh={() => setNearbyRefreshSeq((n) => n + 1)}
          onReturnToMyLocation={() => setScannedViewportCenter(null)}
          onUseFixAsJobAnchor={useUserLocationAsJobAnchor}
          onSelectCompany={handleSelectNearbyCompany}
          onFilterCompanyJobs={handleFilterNearbyCompanyJobs}
          onHarvestCompanyJobs={handleHarvestNearbyCompanyJobs}
          onSelectIndexedBucket={handleSelectIndexedNearbyBucket}
        />
      )}
      {!showHarvestStatus && harvestRecovery.state.message && <div className="atlas-harvest-recovery" data-phase={harvestRecovery.state.phase} role={harvestRecovery.state.phase === "error" ? "alert" : "status"}>
        <Database size={14} aria-hidden="true" />
        <span>{sanitizeHarvestDiagnostic(harvestRecovery.state.message)}</span>
        {canActOnHarvestRecovery && <button type="button" onClick={() => void harvestRecovery.continuePrevious().catch(() => { /* The independent status exposes its error. */ })}>继续上次采集</button>}
        {canActOnHarvestRecovery && harvestRecovery.state.recoveryId && <button type="button" onClick={() => void discardHarvestRecovery()}>丢弃恢复记录</button>}
      </div>}
      {result && resultData !== data && <p className="atlas-small atlas-query-refresh" role="status">索引有更新，正在同步当前结果；可以继续阅读。</p>}
      {liveCardResults && (showLiveCardList ? liveCardResults
        : <details className="atlas-source-limits atlas-live-card-fold"><summary>原站卡片 · {activeLiveHarvest?.totalCards} 张</summary>{liveCardResults}</details>)}
      {liveCommitStats && !(showHarvestStatus && harvestStage?.stats?.totalAdded === liveCommitStats.totalAdded && harvestStage?.stats?.totalUpdated === liveCommitStats.totalUpdated) && <p className="atlas-small" role="status">本轮已提交：新增 {liveCommitStats.totalAdded} 岗 · 更新 {liveCommitStats.totalUpdated} 岗。地图仍需来源披露的精确坐标。</p>}
      {text.trim() && !sourceSearching && penetratedCount > 0 && !aiBannerDismissed && (
        <div className="atlas-ai-penetration-banner" role="status">
          <div className="atlas-ai-banner-header">
            <div className="atlas-ai-banner-badge-group">
              <span className="atlas-ai-badge-pill">
                <Sparkles size={11} className="atlas-ai-sparkle-icon" />
                {t("关键词规则线索", "Keyword rule leads")}
              </span>
              <span className="atlas-ai-banner-headline">
                当前筛选内 <strong>{penetratedCount}</strong> 个技术栈匹配的通用标题岗位
              </span>
            </div>
            <button
              type="button"
              className="atlas-ai-banner-close-btn"
              onClick={() => setAiBannerDismissed(true)}
              title="收起此提示（可在上方筛选器恢复）"
              aria-label={t("收起关键词规则提示", "Dismiss keyword rule notice")}
            >
              <X size={13} />
            </button>
          </div>
          <div className="atlas-ai-banner-footer">
            <span className="atlas-ai-banner-desc">
              {t("关键词／别名规则，不是模型分析：", "Keyword and alias rules, not model analysis: ")}<strong>{text.trim()}</strong>{t("。仅看规则线索会隐藏标题直接命中的岗位；请在详情核对原文。", ". This filter hides direct-title matches. Review the source in job details.")}
            </span>
            <div className="atlas-ai-banner-actions">
              <button
                type="button"
                className={`atlas-ai-filter-toggle-btn ${aiPenetratedOnly ? "active" : ""}`}
                onClick={() => setAiPenetratedOnly((prev) => !prev)}
              >
                <Sparkles size={11} className="atlas-ai-sparkle-icon" />
                {aiPenetratedOnly ? t("恢复全部岗位", "Show all jobs") : t(`仅看规则线索 (${penetratedCount})`, `Rule leads only (${penetratedCount})`)}
              </button>
              <button
                type="button"
                className="atlas-compact-refresh-btn"
                onClick={() => void searchLivePlatformsOnly()}
                title="读取原站分页结果并入库；地图仅显示已有真实地址坐标的岗位"
              >
                <RefreshCw size={11} />
                全网重搜
              </button>
            </div>
          </div>
        </div>
      )}
      {text.trim() && !sourceSearching && (penetratedCount === 0 || aiBannerDismissed) && (
        <div className="atlas-local-cache-banner" role="status">
          <div className="atlas-local-cache-info">
            <Globe2 size={15} className="text-emerald-500 shrink-0" />
            <div className="atlas-local-cache-text-col">
              <span>
                本机索引当前命中 <strong>{bucket ? bucket.jobCount : result?.totalJobs ?? (querying ? "—" : 0)}</strong> 岗 / 库内共 {data?.jobs.length ?? 0} 岗；原站本轮采集数量见实时回执。
              </span>
            </div>
          </div>
          <div className="atlas-local-cache-actions">
            {penetratedCount > 0 && aiBannerDismissed && (
              <button
                type="button"
                className="atlas-compact-refresh-btn"
                onClick={() => setAiBannerDismissed(false)}
                title={t("展开关键词规则提示", "Show keyword rule notice")}
              >
                <Sparkles size={11} className="text-indigo-500" />
                {t("规则线索", "Rule leads")} ({penetratedCount})
              </button>
            )}
            <button
              type="button"
              className="atlas-local-cache-btn"
              disabled={sourceSearching || stoppingHarvest}
              onClick={() => void searchLivePlatformsOnly()}
              title="读取原站分页结果并入库；地图仅显示已有真实地址坐标的岗位"
            >
              <RefreshCw size={13} />
              全网重新抓取
            </button>
          </div>
        </div>
      )}
      <details className="atlas-sort-fold"><summary><span>{commuteHousing.sortByCommute ? "真实通勤时长" : sort === "relevance" ? "相关度" : sort === "salary" ? "年薪" : sort === "distance" ? "距离" : "更新"} · {commuteHousing.sortByCommute ? "从短到长" : direction === "desc" ? "降序" : "升序"}</span><ChevronDown size={13} aria-hidden="true" className="atlas-disclosure-chevron" /></summary><div className="atlas-sort"><select aria-label="岗位排序" value={sort} onChange={(e) => { commuteHousing.setSortByCommute(false); setSort(e.target.value as typeof sort); }}><option value="relevance">相关度</option><option value="salary" disabled={!coverage.salary.sortSupported}>人民币税前年薪下限{!coverage.salary.sortSupported ? " · 暂无可比数据" : ""}</option><option value="distance" disabled={!coverage.distance.ready}>离家直线距离{!coverage.distance.supported ? " · 缺岗位坐标" : !anchor ? " · 请设参照点" : ""}</option><option value="updated">最近更新</option></select><button aria-label={direction === "desc" ? "当前降序，切换升序" : "当前升序，切换降序"} onClick={() => { commuteHousing.setSortByCommute(false); setDirection(direction === "desc" ? "asc" : "desc"); }}><ArrowDownUp size={14} />{direction === "desc" ? "降序" : "升序"}</button><label><input type="checkbox" checked={originalCurrency} onChange={(e) => setOriginalCurrency(e.target.checked)} />原币</label><select aria-label="每页条数" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}><option value={30}>每页 30 岗</option><option value={50}>每页 50 岗</option><option value={100}>每页 100 岗</option><option value={200}>每页 200 岗</option></select></div></details><div ref={jobListRef} className="atlas-job-list" aria-busy={querying || sourceSearching}>{(querying || sourceSearching) && !visibleItems.length && <div className="atlas-results-loading" role="status"><span>{sourceSearching ? "正在从真实来源获取岗位…" : "正在匹配岗位…"}</span>{[0, 1, 2].map((n) => <div key={n} className="atlas-skeleton-card" aria-hidden="true"><i /><i /><i /></div>)}</div>}<AtlasVirtualizedJobRows
  items={commuteHousing.displayedVisibleItems}
  hibernated={!effectiveRowsAwake}
  resultsRef={resultsScrollRef}
  listRef={jobListRef}
  selectedId={selectedId}
  presentListing={presentListing}
  data={data}
  hasAnchor={Boolean(anchor)}
  commuteBadges={stableCommuteBadges}
  keyword={text}
  countryName={countryName}
  onOpen={handleCardOpen}
  onLocate={handleCardLocate}
/>{commuteHousing.lens === "commute" && commuteHousing.maxCommuteMinutes !== undefined && commuteHousing.activeAnchor && !querying && !sourceSearching && commuteHousing.displayedVisibleItems.length === 0 && (
  <div className="atlas-commute-empty-filter" role="status">
    <span>当前筛选范围内暂无满足单程 ≤ {commuteHousing.maxCommuteMinutes} 分钟的已核实办公点。</span>
    <button type="button" onClick={() => commuteHousing.setMaxCommuteMinutes(undefined)}>取消时长限制</button>
  </div>
)}{!activeLiveHarvest && !visibleItems.length && !querying && !sourceSearching && !(commuteHousing.lens === "commute" && commuteHousing.maxCommuteMinutes !== undefined && commuteHousing.activeAnchor) && (
  foreignFilterMissingControllerEvidence && !emptyIndex && data ? (
    <div className="atlas-empty atlas-empty-controller-evidence" role="status">
      <strong>{t("暂无已核实外企岗位", "No verified foreign-employer jobs")}</strong>
      <p>{t("缺控股来源证据，不能按品牌或工作地点猜测。", "Missing verified controller evidence; never guessed from brand or office location.")}</p>
      <div className="atlas-empty-actions">
        <button type="button" className="atlas-empty-primary" onClick={resetFilters}>{t("清除筛选", "Clear filters")}</button>
      </div>
    </div>
  ) : (text.trim() || chinaFilter.selectedProvince || regionText.trim() || country) && !emptyIndex && data ? (
    <AtlasLivePlatformQuickSearch
      {...currentSearchPlan.platform}
      embedded={embeddedRecruitment}
      onLiveCaptureNow={(platformReady || !platformCapability) && text.trim() ? embeddedRecruitment && !platformReady ? () => showRecruitmentAccounts() : () => void searchLivePlatformsOnly() : undefined}
      liveCapturing={sourceSearching || stoppingHarvest}
      onOpenAggregator={() => setCommandSection("platforms")}
      onResetFilters={resetFilters}
      broaderMatches={broaderCounts ? {
        domesticCount: broaderCounts.domestic,
        globalCount: broaderCounts.global,
        onExpandDomestic: () => {
          setMode("domestic");
          setChinaSelection({});
          setSalaryMin("");
          setSalaryMax("");
        },
        onExpandGlobal: () => {
          setMode("global");
          setCountry("");
          setRegion("");
          setRegionText("");
          setChinaSelection({});
          setSalaryMin("");
          setSalaryMax("");
        },
      } : undefined}
      resumePrefill={resumePrefill.hasResumeData ? {
        hasResumeData: true,
        summaryLabel: resumePrefill.summaryLabel,
        apply: applyResumePrefill,
      } : undefined}
    />
  ) : (
    <AtlasEmptyJobList
      dataLoading={dataLoading}
      emptyIndex={emptyIndex}
      hasData={Boolean(data)}
      dataMode={dataMode}
      connected={connected}
      hasSearchableSources={searchableSources.length > 0}
      hasResumeData={resumePrefill.hasResumeData}
      resumeSummaryLabel={resumePrefill.summaryLabel}
      onOpenCollection={() => setCollectionOpen(true)}
      onOpenConnectionSettings={() => setSettings("connection")}
      onOpenOpportunitySources={onOpenOpportunitySources}
      onResetFilters={resetFilters}
      onOpenPlatformSearch={() => setCommandSection("platforms")}
      onApplyResumePrefill={applyResumePrefill}
    />
  )
)}{result && (listPage?.totalJobs ?? 0) > pageSize && <nav className="atlas-pager" aria-label="岗位分页"><button type="button" disabled={pageIndex === 0 || querying} onClick={() => setPageIndex((index) => Math.max(0, index - 1))}>上一页</button><span>第 {pageIndex * pageSize + 1}–{pageIndex * pageSize + visibleItems.length} 条，共 {listPage?.totalJobs ?? 0} 条</span><button type="button" disabled={querying || (pageIndex + 1) * pageSize >= (listPage?.totalJobs ?? 0)} onClick={() => setPageIndex((index) => index + 1)}>下一页</button></nav>}</div><details className="atlas-list-note"><summary><span>薪资比较口径</span><ChevronDown size={13} aria-hidden="true" className="atlas-disclosure-chevron" /></summary><p>统一比较税前固定年薪，奖金与股票不混入。未知薪资、缺少有效汇率和未知距离放在排序末尾。{result?.unknownSalaryCount ?? 0} 个岗位薪资暂不可比较。</p></details></aside>}
    detail={
      <AtlasJobDetailPane
        active={active}
        enrichmentScope={enrichmentScope}
        enrichmentBatchJobIds={enrichmentBatchJobIds}
        detailReviewJobId={detailReviewJobId}
        connected={connected}
        dataMode={dataMode}
        liveData={liveData}
        data={data}
        displayedData={displayedData}
        resultData={resultData}
        selected={selected}
        selectedEvidence={selectedEvidence}
        listItems={listItems}
        endpoint={endpoint}
        token={token}
        selectionKey={selectionKey}
        text={text}
        originalCurrency={originalCurrency}
        presentListing={presentListing}
        locationReview={locationReview}
        officeReview={officeReview}
        locationChoices={locationChoices}
        locationSearch={locationSearch}
        countryName={countryName}
        cancelOfficeFocus={cancelOfficeFocus}
        abortSearch={handleAbortSearch}
        setEnrichmentScope={setEnrichmentScope}
        setLiveData={setLiveData}
        setDataMode={setDataMode}
        setDetailReviewJobId={setDetailReviewJobId}
        setSourcesOpen={setSourcesOpen}
        setOfficeFocusRequest={setOfficeFocusRequest}
        setSourceSearchMessage={setSourceSearchMessage}
        setLocationReview={setLocationReview}
        setOfficeReview={setOfficeReview}
        openJob={openJob}
        closeJob={closeJob}
        locateJob={locateJob}
        routeJob={routeJob}
        chooseLocationCandidate={chooseLocationCandidate}
      />
    } />
    <div className="atlas-map-notes">
      <div className="atlas-legend"><div className="atlas-legend-title"><strong>企业控股来源</strong><button onClick={() => setSettings(settings === "colors" ? null : "colors")}><Palette size={14} />配置颜色</button></div><div>{colors.rules.map((r) => <span key={r.id}><i style={{ background: r.color }} />{r.label}</span>)}<span><i style={{ background: colors.defaultColor }} />待核实</span></div></div>
      <details className="atlas-notes-disclosure">
        <summary>位置精度与口径说明</summary>
        <p className="atlas-small" aria-label="地图位置口径">地图按来源坐标绘制地址、街道与本人核对的位置；城市估算不作为办公地址落点。没有足够精度坐标的岗位仍保留在列表中。</p>
        <div className="atlas-precision-legend" aria-label="地图位置精度说明"><strong>位置精度</strong><span><i className="building" />本人核对 · 楼宇 / 入口 / 园区</span><span><i className="street" />街道级来源坐标</span><span><i className="address" />地址级来源坐标</span><small>点位可点选；重叠时可选择具体地址</small></div>
        <p className="atlas-footnote">Natural Earth 概略边界 · OpenFreeMap / OpenStreetMap 街道 · WGS84 · 地图展示来源位置，并区分城市估算与办公地址，远程资格不作为办公地址。国内行政分组用于展示；本地图不用于正式测绘。多地点岗位可有多个标记，统计按岗位去重。</p>
      </details>
    </div>

    {active && authHubOpen && <RecruitmentAccountsPanel
      onClose={() => setAuthHubOpen(false)}
      requested={authHubProvider}
      onImportText={description => onSaveOpportunity({ token: crypto.randomUUID(), description })}
      collectable={planAtlasPlatformSearch(currentSearchPlan.platform).searches.flatMap(({ request }) => {
        const provider = request && recruitmentProviderForPlatform(request.platform);
        return provider && (provider !== "zhaopin" || platformCapability?.zhaopin) ? [provider] : [];
      })}
      blocked={intervenePlatforms.flatMap(platform => {
        const provider = recruitmentProviderForPlatform(platform);
        return provider ? [provider] : [];
      })}
      onContinue={intervenePlatforms.length && canActOnHarvestRecovery ? () => void harvestRecovery.continuePrevious().catch(() => {}) : undefined}
      onCollect={text.trim() && !sourceSearching && !stoppingHarvest ? providers => void searchLivePlatformsOnly(undefined, providers) : undefined}
    />}
  </section>;
}
