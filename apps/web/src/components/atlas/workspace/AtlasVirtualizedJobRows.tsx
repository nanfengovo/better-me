import { memo, startTransition, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { MapPin } from "lucide-react";
import type { JobSearchItem } from "@better-me/opportunities";
import { AtlasJobContext, AtlasSavedAction } from "../AtlasCareerBridge";
import { AtlasJobCardContent } from "../AtlasJobCardContent";
import type { CardCommuteBadge } from "../card-badges";
import type { ClientPipelineProgress } from "../harvest-pipeline";
import type { LivePlatformImportSummary } from "../live-platform-auto-import";

export const ZH_COLLATOR = new Intl.Collator("zh");
export const EMPTY_STRING_ARRAY: string[] = [];
export const EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();
export const IS_HAPPY_DOM_ENV = typeof navigator !== "undefined" && /HappyDOM/i.test(navigator.userAgent ?? "");

let cachedSoftwareWebGl: boolean | null = null;
export function detectSoftwareWebGl(): boolean {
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

export function backgroundHarvestProgress(progress: ClientPipelineProgress): ClientPipelineProgress {
  return {
    ...progress,
    stats: { ...progress.stats, enrichmentBackground: 1 },
    ...(progress.stage === "completed" && progress.stats?.enrichmentSkipped === 1
      ? { message: "本轮平台读取与入库处理已结束；地区和企业继续在后台自动补全，岗位列表与地图会随索引更新。" }
      : {}),
  };
}

export function hasIncompleteLiveHarvest(summary: LivePlatformImportSummary): boolean {
  return (summary.failedQueryTerms ?? 0) > 0 || summary.importFailures.length > 0 || summary.platformCoverage.some((platform) =>
    platform.status === "error"
      || platform.status === "login_required"
      || platform.status === "verification_required"
      || platform.coverage.partial,
  );
}

export function deriveStreetHintsFromLocation(opts: {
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

export type AtlasJobCardRowProps = {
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
        <AtlasJobContext item={item} />
      </button>
      <AtlasSavedAction item={item} compact />
      <button type="button" className="atlas-job-locate" aria-label={"在地图定位：" + item.job.title.value} title="在地图定位；未披露坐标时先核对地点" onClick={() => onLocate(item)}><MapPin size={16} aria-hidden="true" /></button>
    </div>
  );
});

export const AtlasVirtualizedJobRows = memo(function AtlasVirtualizedJobRows({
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
  resultsRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLDivElement | null>;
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
        setViewportState((prev) =>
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

      setViewportState((prev) => {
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
    // A previous empty result can leave renderLimit at zero until the effect runs.
    // Paint the first batch together with its pager when new results arrive.
    const batchLimit = Math.max(progressiveBatchLimit, renderLimit);
    const visibleSlice = items.length > batchLimit ? items.slice(0, batchLimit) : items;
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
        <div className="atlas-virtual-spacer" aria-hidden="true" style={{ height: `${topSpacerPx}px`, flexShrink: 0 }} />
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
        <div className="atlas-virtual-spacer" aria-hidden="true" style={{ height: `${bottomSpacerPx}px`, flexShrink: 0 }} />
      )}
    </>
  );
});
