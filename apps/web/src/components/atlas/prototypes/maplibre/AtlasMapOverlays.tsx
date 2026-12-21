import { useEffect, useRef } from "react";
import { CITY_DETAIL_ZOOM } from "../../city-distribution";
import type { ReactNode, CSSProperties, Dispatch, FormEvent, MutableRefObject, RefObject, SetStateAction } from "react";
import { ChevronDown, Compass, LoaderCircle, LocateFixed, MapPinned, Moon, Satellite, Sun, Sunset, X } from "lucide-react";
import { formatAtlasAddress, splitAtlasAddressDisplay } from "../../address-format";
import { mapBucketGrade } from "../../map-frame";
import { fitOfficeZoom, officeFrame, type OfficeVolume } from "./building-depth";
import type { activeMapFocus } from "../../map-focus";
import { mapFocusCompactPrecisionLabel, mapFocusPrecisionLabel } from "../../map-focus";
import { errorStyle, type AtlasPrototypeProps } from "../types";
import { mapBucketPrecisionLabel } from "../map-performance";
import { ZOOM_PRESET_SPECS, type MapLayerMode } from "../maplibre-styles";
import {
  distanceToMapFocusMeters,
  formatDistanceLabel,
  formatFixPrecisionLabel,
  haversineDistanceMeters,
  type NearbyCompanyHit,
  type StreetSearchHit,
  type UserLocationState,
} from "../user-location";
import type { BasemapStatus } from "./local-overview";
import type { MapBucketItem, MapHoverCardState, MapHoverNearbyCardState, MapPickMenuState } from "./wheel-and-picking";
import "./skyline-controls.css";

export interface AtlasMapOverlaysProps {
  props: AtlasPrototypeProps;
  latest: MutableRefObject<AtlasPrototypeProps>;
  mode: "global" | "domestic";
  light: boolean;
  surfaceLight: boolean;
  flatViewMode: boolean;
  supportsRealImagery: boolean;
  layerMode: MapLayerMode;
  evening: boolean;
  switchLayerMode: (mode: MapLayerMode, atSunset?: boolean) => void;
  locations: MapBucketItem[];
  cityCount: number;
  visibleLocations: MapBucketItem[];
  locationBrowserOpen: boolean;
  setLocationBrowserOpen: Dispatch<SetStateAction<boolean>>;
  locationSearch: string;
  setLocationSearch: Dispatch<SetStateAction<string>>;
  locationCursor: number;
  setLocationCursor: Dispatch<SetStateAction<number>>;
  locationTriggerRef: RefObject<HTMLButtonElement | null>;
  locationSearchRef: RefObject<HTMLInputElement | null>;
  locationListRef: RefObject<HTMLDivElement | null>;
  focusLocationOption: (index: number) => void;
  chooseLocation: (bucket: MapBucketItem) => void;
  hoverCard: MapHoverCardState | null;
  hoverNearbyCard: MapHoverNearbyCardState | null;
  pickMenu: MapPickMenuState | null;
  setPickMenu: Dispatch<SetStateAction<MapPickMenuState | null>>;
  firstPickRef: RefObject<HTMLButtonElement | null>;
  visibleFocus: ReturnType<typeof activeMapFocus>;
  tour?: { notice: ReactNode; ready: boolean; close: () => void; frame: () => void };
  officeVolume: OfficeVolume | null;
  enterStreet: () => void;
  basemapWarning: BasemapStatus;
  retryBasemap: () => void;
  failure: string | null;
  userLocation: UserLocationState;
  ipRefineNoticeDismissed: boolean;
  setIpRefineNoticeDismissed: Dispatch<SetStateAction<boolean>>;
  streetQuery: string;
  setStreetQuery: Dispatch<SetStateAction<string>>;
  streetCandidates: StreetSearchHit[];
  setStreetCandidates: Dispatch<SetStateAction<StreetSearchHit[]>>;
  streetSearching: boolean;
  streetSearchedEmpty: boolean;
  setStreetSearchedEmpty: Dispatch<SetStateAction<boolean>>;
  handleStreetSearchSubmit: (event: FormEvent<HTMLFormElement>) => void;
  selectStreetCandidate: (hit: StreetSearchHit) => void;
  resetStreetSearchUi: () => void;
  enterManualPickMode: () => void;
  cancelManualPickMode: () => void;
  retryPrecisionLocate: () => void;
  handleLocateUser: () => void;
  clearUserLocation: () => void;
  viewportScanCenter: { longitude: number; latitude: number; zoom: number } | null;
  scanningViewportArea: boolean;
  handleScanViewportArea: () => Promise<void>;
  minSliderZoom: number;
  maxSliderZoom: number;
  initialTelemetry: { tier: string; hint: string; clamped: number; progress: number; presetIndex: number };
  currentZoom: number;
  currentPitch: number;
  zoomHudElRef: RefObject<HTMLDivElement | null>;
  zoomTierRef: RefObject<HTMLElement | null>;
  zoomValueRef: RefObject<HTMLElement | null>;
  zoomDetailRef: RefObject<HTMLSpanElement | null>;
  bindOverviewCenter: (node: HTMLDivElement | null) => void;
  zoomPitchBtnRef: RefObject<HTMLButtonElement | null>;
  zoomSliderRef: RefObject<HTMLInputElement | null>;
  zoomPresetsRef: RefObject<HTMLDivElement | null>;
  togglePitch: (mode?: "skyline", office?: OfficeVolume | null) => void;
  nudgeZoom: (delta: number) => void;
  scrubZoom: (nextZoom: number) => void;
  flyToZoomPreset: (targetZoom: number, targetPitch: number, visibleFocus: { longitude: number; latitude: number } | undefined) => void;
}

export function AtlasMapOverlays(p: AtlasMapOverlaysProps) {
  const {
    props,
    latest,
    mode,
    light,
    surfaceLight,
    flatViewMode,
    supportsRealImagery,
    layerMode,
    evening,
    switchLayerMode,
    locations,
    cityCount,
    visibleLocations,
    locationBrowserOpen,
    setLocationBrowserOpen,
    locationSearch,
    setLocationSearch,
    locationCursor,
    setLocationCursor,
    locationTriggerRef,
    locationSearchRef,
    locationListRef,
    focusLocationOption,
    chooseLocation,
    hoverCard,
    hoverNearbyCard,
    pickMenu,
    setPickMenu,
    firstPickRef,
    visibleFocus,
    officeVolume,
    tour,
    enterStreet,
    basemapWarning,
    retryBasemap,
    failure,
    userLocation,
    ipRefineNoticeDismissed,
    setIpRefineNoticeDismissed,
    streetQuery,
    setStreetQuery,
    streetCandidates,
    setStreetCandidates,
    streetSearching,
    streetSearchedEmpty,
    setStreetSearchedEmpty,
    handleStreetSearchSubmit,
    selectStreetCandidate,
    resetStreetSearchUi,
    enterManualPickMode,
    cancelManualPickMode,
    retryPrecisionLocate,
    handleLocateUser,
    clearUserLocation,
    viewportScanCenter,
    scanningViewportArea,
    handleScanViewportArea,
    minSliderZoom,
    maxSliderZoom,
    initialTelemetry,
    currentZoom,
    currentPitch,
    zoomHudElRef,
    zoomTierRef,
    zoomValueRef,
    zoomDetailRef,
    zoomPitchBtnRef,
    zoomSliderRef,
    zoomPresetsRef,
    togglePitch,
    nudgeZoom,
    scrubZoom,
    flyToZoomPreset,
  } = p;

  const renderStreetSearchAssist = (cityHint?: string) => (
    <>
      <form className="atlas-street-search-form" onSubmit={handleStreetSearchSubmit}>
        <input
          type="search"
          className="atlas-street-search-input"
          value={streetQuery}
          onChange={(event) => {
            setStreetQuery(event.target.value);
            if (!event.target.value.trim()) {
              setStreetCandidates([]);
              setStreetSearchedEmpty(false);
            }
          }}
          placeholder={cityHint ? `搜${cityHint}街道 / 小区 / 地铁站…` : "输入街道 / 路名 / 地标精准定位…"}
          aria-label="输入街道或地标精准定位"
        />
        <button
          type="submit"
          className="atlas-geolocate-action atlas-street-search-submit"
          disabled={streetSearching || !streetQuery.trim()}
        >
          {streetSearching ? "搜索中…" : "定到街道"}
        </button>
      </form>
      {streetCandidates.length > 0 && (
        <div className="atlas-street-search-results" role="listbox" aria-label="街道定位候选">
          {streetCandidates.map((hit) => (
            <button
              key={hit.id}
              type="button"
              role="option"
              aria-selected={false}
              className="atlas-street-candidate-btn"
              onClick={() => selectStreetCandidate(hit)}
            >
              <strong>{hit.streetLabel}</strong>
              <span>{hit.label}</span>
            </button>
          ))}
        </div>
      )}
      {streetSearchedEmpty && streetCandidates.length === 0 && (
        <div className="atlas-street-search-empty">未匹配到街道，可补充路名或用「地图点选」</div>
      )}
    </>
  );

  const selectedCompany: NearbyCompanyHit | undefined = !tour && props.selectedNearbyCompanyId
    ? props.nearbyCompanies?.find((item) => item.id === props.selectedNearbyCompanyId)
    : undefined;

  const locationLabel = !cityCount ? "办公地址" : cityCount === locations.length ? "城市参考" : "地图地点";
  const locationPrecision = (bucket: MapBucketItem) => mapBucketGrade(bucket) === "city" ? "城市参考 · 非办公地址" : mapBucketPrecisionLabel(bucket);
  const pickingCity = pickMenu && mapBucketGrade(pickMenu.candidates[0]!) === "city";
  const streetWarning = layerMode === "satellite" && basemapWarning !== "offline";
  const warningText = basemapWarning === "partial" ? "部分街区未加载"
    : basemapWarning === "failed" ? (streetWarning ? "街区图层未加载" : "底图未加载")
    : basemapWarning === "loading" ? (streetWarning ? "街区图层加载中" : "底图加载中")
    : "本地概览";
  const cityFocus = visibleFocus?.precision === "city" || visibleFocus?.positionBasis === "city-reference";
  const selectedPlaceId = props.selectedBucketId ?? props.selectedCityId;
  const candidate = selectedPlaceId ? locations.find(location => location.id === selectedPlaceId)
    : locations.length === 1 ? locations[0] : undefined;
  // Unlocated jobs remain in the list. A lone plotted place may belong to a different job.
  const place = props.selectedJobId && !candidate?.jobIds?.includes(props.selectedJobId) ? undefined : candidate;
  // A city's filter can outlive a subsequent explicit job location.
  const anchor = tour && officeVolume ? officeVolume : visibleFocus ?? place;
  const precision = tour ? "building" : visibleFocus ? (cityFocus ? "city" : visibleFocus.precision) : place && mapBucketGrade(place);
  const cityOnly = !tour && !visibleFocus && cityCount > 0 && cityCount === locations.length;
  const atCity = precision === "city";
  function allowsPreset(key: typeof ZOOM_PRESET_SPECS[number]["key"]) {
    if (key === "overview") return true;
    if (!anchor) {
      if (props.selectedJobId) return false;
      return props.onReturnToDistribution ? key === "city" && locations.length > 0 : true;
    }
    if (precision === "city") return key === "city";
    if (precision === "street") return key !== "building";
    return precision === "address" || precision === "building" || precision === "manual";
  }
  const pendingPreset = useRef<typeof ZOOM_PRESET_SPECS[number] | null>(null);
  useEffect(() => { if (!locationBrowserOpen) pendingPreset.current = null; }, [locationBrowserOpen]);
  function visit(preset: typeof ZOOM_PRESET_SPECS[number]) {
    if (!allowsPreset(preset.key)) return;
    if (preset.key === "overview" && tour) tour.close();
    if (props.onReturnToDistribution && preset.key === "overview") {
      props.onReturnToDistribution();
      return;
    }
    if (!anchor && locations.length && preset.key !== "overview") {
      pendingPreset.current = preset;
      setLocationBrowserOpen(true);
      return;
    }
    flyToZoomPreset(mode === "domestic" ? preset.domesticZoom : preset.globalZoom, preset.pitch, preset.key === "overview" && tour ? undefined : anchor);
  }
  function chooseFromList(candidate: MapBucketItem) {
    tour?.close();
    const preset = pendingPreset.current;
    pendingPreset.current = null;
    if (preset) {
      flyToZoomPreset(mode === "domestic" ? preset.domesticZoom : preset.globalZoom, preset.pitch, candidate);
      if (mapBucketGrade(candidate) !== "city") {
        setLocationBrowserOpen(false);
        setLocationSearch("");
        return;
      }
    }
    chooseLocation(candidate);
  }
  const activeGeoLabel = userLocation.phase === "locating"
    ? "定位中…"
    : userLocation.phase === "picking"
      ? "点选地图中…"
      : userLocation.phase === "active"
        ? (() => {
            const dist = distanceToMapFocusMeters(userLocation.fix, visibleFocus);
            const acc = userLocation.fix.source === "ip" ? "城市级" : "已定位";
            return dist !== null ? `我的位置 · 距此 ${formatDistanceLabel(dist)}` : `我的位置 · ${acc}`;
          })()
        : "我的定位";

  return (
    <>
      {locations.length > 0 && (
        <>
          <button
            ref={locationTriggerRef}
            type="button"
            className={`atlas-map-location-trigger${surfaceLight ? " light" : ""}`}
            aria-expanded={locationBrowserOpen}
            aria-controls="atlas-map-location-browser"
            aria-label={`查看可点${locationLabel}，共 ${locations.length} 个地点`}
            title={cityCount ? "搜索城市参考或办公地址" : "搜索办公地址"}
            onClick={() => setLocationBrowserOpen((open) => !open)}
          >
            <MapPinned aria-hidden="true" size={15} strokeWidth={1.8} />
            <span>{locationLabel}</span>
            <strong>{locations.length}</strong>
          </button>
          {locationBrowserOpen && (
            <div id="atlas-map-location-browser" className={`atlas-map-location-browser${surfaceLight ? " light" : ""}`} role="dialog" aria-label={`选择可点${locationLabel}`}
              onWheel={event => event.stopPropagation()}
              onKeyDown={event => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                setLocationBrowserOpen(false);
              }}>
              <div className="atlas-map-location-heading">
                <div>
                  <strong>{locationLabel}</strong>
                  <small>{visibleLocations.length} / {locations.length} 个地点</small>
                </div>
                <button type="button" aria-label={`关闭${locationLabel}列表`} onClick={() => setLocationBrowserOpen(false)}><X aria-hidden="true" size={15} /></button>
              </div>
              <label className="atlas-map-location-search">
                <span>筛选地点</span>
                <input
                  ref={locationSearchRef}
                  value={locationSearch}
                  onChange={(event) => { setLocationSearch(event.target.value); setLocationCursor(0); }}
                  placeholder={cityCount ? "输入城市或地址" : "输入街道、楼宇或园区"}
                  aria-label={`筛选${locationLabel}`}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown" && visibleLocations.length > 0) { event.preventDefault(); focusLocationOption(0); }
                  }}
                />
              </label>
              <div ref={locationListRef} className="atlas-map-location-list" role="listbox" aria-label={`${locationLabel}列表`} aria-activedescendant={visibleLocations[locationCursor] ? `atlas-map-location-${locationCursor}` : undefined}>
                {visibleLocations.length > 0 ? visibleLocations.map((candidate, index) => {
                  const addrParts = mapBucketGrade(candidate) === "city" ? { primary: candidate.label, secondary: undefined } : splitAtlasAddressDisplay(candidate.label);
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      role="option"
                      aria-selected={candidate.id === (props.selectedCityId ?? props.selectedBucketId)}
                      id={`atlas-map-location-${index}`}
                      data-location-index={index}
                      className={candidate.id === (props.selectedCityId ?? props.selectedBucketId) ? "is-selected" : ""}
                      title={candidate.label}
                      aria-label={`${candidate.label}，${candidate.jobCount.toLocaleString()} 个岗位，${locationPrecision(candidate)}`}
                      onFocus={() => setLocationCursor(index)}
                      onClick={() => chooseFromList(candidate)}
                      onKeyDown={(event) => {
                        if (event.key === "ArrowDown") { event.preventDefault(); focusLocationOption(index + 1); }
                        else if (event.key === "ArrowUp") { event.preventDefault(); focusLocationOption(index - 1); }
                        else if (event.key === "Home") { event.preventDefault(); focusLocationOption(0); }
                        else if (event.key === "End") { event.preventDefault(); focusLocationOption(visibleLocations.length - 1); }
                      }}
                    >
                      <span className="atlas-map-location-main"><strong>{addrParts.primary}</strong><small>{candidate.jobCount.toLocaleString()} 个岗位</small></span>
                      {addrParts.secondary && <span className="atlas-map-location-sub">{addrParts.secondary}</span>}
                      <span className="atlas-map-location-precision">{locationPrecision(candidate)}</span>
                    </button>
                  );
                }) : <p className="atlas-map-location-empty">没有匹配的地点。</p>}
              </div>
              <p className="atlas-map-location-note">{cityCount ? "城市参考只用于筛选岗位，不代表办公地址。" : "地址来自招聘来源或本机记录。"}</p>
            </div>
          )}
        </>
      )}
      {hoverCard && !pickMenu && (() => {
        const hoverAddr = hoverCard.stack ? null : splitAtlasAddressDisplay(hoverCard.bucket.label);
        return (
          <div className={`atlas-map-hover-card${light ? " light" : ""}`} style={{ left: hoverCard.left, top: hoverCard.top }}>
            {hoverCard.stack ? (
              <><strong>{hoverCard.stack.locationCount.toLocaleString()} 个来源地址共用此坐标</strong><span>{hoverCard.stack.jobCount.toLocaleString()} 个岗位 · 点击展开逐个选择</span></>
            ) : (
              <><strong>{hoverAddr!.primary}</strong>{hoverAddr!.secondary && <span className="atlas-hover-subaddr">{hoverAddr!.secondary}</span>}<span>{hoverCard.bucket.jobCount.toLocaleString()} 个岗位 · {mapBucketPrecisionLabel(hoverCard.bucket)}</span></>
            )}
          </div>
        );
      })()}
      {!tour && hoverNearbyCard && !hoverCard && !pickMenu && (
        <div className={`atlas-map-hover-card is-nearby-company${light ? " light" : ""}`} style={{ left: hoverNearbyCard.left, top: hoverNearbyCard.top }}>
          <strong>
            <i className="atlas-nearby-dot" style={{ background: hoverNearbyCard.company.ownershipColor }} aria-hidden="true" />
            {hoverNearbyCard.company.name}
          </strong>
          {hoverNearbyCard.company.streetAddress && <span className="atlas-hover-subaddr">{hoverNearbyCard.company.streetAddress}</span>}
          <span>
            {hoverNearbyCard.company.ownershipLabel} · 距定位 {formatDistanceLabel(hoverNearbyCard.company.distanceMeters)}
            {hoverNearbyCard.company.officeJobs?.jobIds.length ? ` · 此处 ${hoverNearbyCard.company.officeJobs.jobIds.length} 岗在招` : " · 招聘待核实"}
          </span>
        </div>
      )}
      {selectedCompany && (
        <div className={`atlas-nearby-selected-card${light ? " light" : ""}${props.adminBoundary ? " has-admin-boundary" : ""}`} role="dialog" aria-label={`周边企业 ${selectedCompany.name}`}>
          <div className="atlas-nearby-selected-head">
            <div className="atlas-nearby-selected-title">
              <span className="atlas-nearby-dot" style={{ background: selectedCompany.ownershipColor }} aria-hidden="true" />
              <strong>{selectedCompany.name}</strong>
            </div>
            <button type="button" className="atlas-nearby-selected-close" aria-label="关闭企业卡片" onClick={() => latest.current.onSelectNearbyCompany?.(null)}>
              <X size={12} aria-hidden="true" />
            </button>
          </div>
          <div className="atlas-nearby-selected-meta">
            <span>{selectedCompany.ownershipLabel}</span>
            <span>距中心 {formatDistanceLabel(selectedCompany.distanceMeters)}</span>
            {selectedCompany.streetAddress && <span>{selectedCompany.streetAddress}</span>}
            <span>{selectedCompany.sourceTag === "street-web" ? "街道公开信息 · 全工种可查" : "地图企业 · 非限软件岗"}</span>
          </div>
          {selectedCompany.ownershipReason && <p className="atlas-nearby-selected-reason">{selectedCompany.ownershipReason}</p>}
          <div className="atlas-nearby-selected-actions">
            <button type="button" className="atlas-nearby-primary-action" onClick={() => latest.current.onSearchNearbyCompanyJobs?.(selectedCompany)}>
              {selectedCompany.officeJobs?.jobIds.length ? `查看此处 ${selectedCompany.officeJobs.jobIds.length} 个在招岗` : `搜索「${selectedCompany.searchKeyword}」的岗位`}
            </button>
            {Boolean(selectedCompany.officeJobs?.jobIds.length) && latest.current.onHarvestNearbyCompanyJobs && (
              <button type="button" className="atlas-nearby-secondary-action" onClick={() => latest.current.onHarvestNearbyCompanyJobs?.(selectedCompany)}>
                搜索该公司其他岗位
              </button>
            )}
          </div>
        </div>
      )}
      {pickMenu && (
        <div className={`atlas-map-pick-menu${surfaceLight ? " light" : ""}`} data-cities={pickingCity} role="dialog" aria-label={pickingCity ? "选择城市参考" : "选择附近地点"}
          style={{ left: pickMenu.left, top: pickMenu.top }} onWheel={(event) => event.stopPropagation()}
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setPickMenu(null); } }}>
          <div className="atlas-map-pick-menu-heading">
            <div>
              <strong>{pickingCity ? `按城市查看岗位 · ${pickMenu.candidates.length}` : `附近有 ${pickMenu.candidates.length} 个地点`}</strong>
              {!pickingCity && <small>选择要查看的岗位位置</small>}
            </div>
            <button type="button" aria-label="关闭地点选择" onClick={() => setPickMenu(null)}><X aria-hidden="true" size={14} /></button>
          </div>
          <div className="atlas-map-pick-menu-list">
            {pickMenu.candidates.map((candidate, index) => (
              <button key={candidate.id} ref={index === 0 ? firstPickRef : undefined} type="button" title={candidate.label} aria-label={`${candidate.label}，${candidate.jobCount.toLocaleString()} 个岗位，${locationPrecision(candidate)}`} onClick={() => chooseLocation(candidate)}>
                <span className="atlas-map-pick-main"><strong>{candidate.label}</strong><small>{candidate.jobCount.toLocaleString()} 个岗位</small></span>
                {!pickingCity && <span className="atlas-map-pick-precision">{locationPrecision(candidate)}</span>}
              </button>
            ))}
          </div>
          <p>{pickingCity ? "城市参考不代表办公地址。" : "本机记录未经招聘方或企业认证。"}</p>
        </div>
      )}
      {(tour || props.adminBoundary || visibleFocus || basemapWarning) && (
        <div className="atlas-map-notices">
          {tour?.notice}
          {!tour && props.adminBoundary && (
            <div
              className={`atlas-admin-boundary-badge${surfaceLight ? " light" : ""}`}
              role="status"
              aria-live="polite"
              style={{
                maxWidth: "100%",
                display: "inline-flex", alignItems: "center", gap: 7, padding: "var(--atlas-boundary-padding, 5px 12px)",
                borderRadius: "var(--atlas-boundary-radius, 9999px)", fontSize: "var(--atlas-boundary-font-size, 12px)", fontWeight: 600, letterSpacing: "0.02em",
                background: "var(--workspace-surface)", color: "var(--workspace-text)", border: `1.5px solid ${props.adminBoundary.color}`,
                boxShadow: `0 4px 14px rgba(0, 0, 0, 0.24), 0 0 10px ${props.adminBoundary.glowColor}33`, pointerEvents: "none",
              }}
            >
              <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: props.adminBoundary.color, boxShadow: `0 0 8px ${props.adminBoundary.glowColor}` }} />
              <span>{props.adminBoundary.levelLabel}：{props.adminBoundary.name}</span>
            </div>
          )}
          {visibleFocus && (() => {
            const focusSubject = visibleFocus.label ? formatAtlasAddress(visibleFocus.label).conciseLabel || visibleFocus.label : "";
            const focusPlace = visibleFocus.locationLabel ? formatAtlasAddress(visibleFocus.locationLabel).conciseLabel : "";
            const placeSegment = focusPlace && focusPlace !== focusSubject ? ` · ${focusPlace}` : "";
            const summary = focusSubject ? focusSubject + placeSegment : focusPlace;
            return <details key={visibleFocus.requestId} className="atlas-focus-card" onKeyDown={event => {
              if (event.key !== "Escape" || !event.currentTarget.open) return;
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus({ preventScroll: true });
            }}>
              <summary>
                <span className={`atlas-focus-status${surfaceLight ? " light" : ""}${basemapWarning ? " has-warning" : ""}`} role="status" aria-live="polite">
                  <strong>{cityFocus ? "查看城市" : "已定位"}{summary && ` · ${summary}`}</strong>
                  <span className="atlas-focus-separator"> · </span>
                  <span>{mapFocusCompactPrecisionLabel(visibleFocus)}</span>
                </span>
                <ChevronDown size={14} aria-hidden="true" />
              </summary>
              <div className="atlas-focus-description">
                {visibleFocus.label && <strong>{visibleFocus.label}</strong>}
                {visibleFocus.locationLabel && visibleFocus.locationLabel !== visibleFocus.label && <span>{visibleFocus.locationLabel}</span>}
                <span>{mapFocusPrecisionLabel(visibleFocus)}</span>
              </div>
            </details>;
          })()}
          {basemapWarning && (
            <div className="atlas-map-basemap-warning" role="status"
              title={streetWarning ? "卫星影像与街区图层分别加载，部分道路或楼宇可能暂时缺失。" : "本地概览仅供参考，虚线表示经纬网。在线街道与楼宇可能暂时缺失。"}
              style={{ display: "flex", alignItems: "center", gap: 6, maxWidth: "100%",
                color: "var(--workspace-warning)", background: "var(--workspace-warning-soft)",
                border: "1px solid var(--workspace-warning-border)", borderRadius: 8, padding: "2px 8px", font: "500 12px/1.5 system-ui" }}>
              <div className="atlas-map-status-copy" ref={p.bindOverviewCenter}>
                <svg aria-hidden="true" viewBox="0 0 48 48" className="atlas-map-locator">
                  <path fill="currentColor" fillOpacity=".12" fillRule="evenodd" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
                  <circle r="3.2" fill="currentColor" stroke="var(--journey-paper, white)" strokeWidth="1.5" />
                </svg>
                <span>{warningText}</span>
                <span aria-live="off" title="视野中心 · 本地概略位置" className="atlas-map-center-label" />
              </div>
              {basemapWarning !== "offline" && <button type="button" aria-label={streetWarning ? "重试加载街区图层" : "重试加载在线底图"} onClick={retryBasemap}
                style={{ minHeight: 28, color: "inherit", whiteSpace: "nowrap", padding: "0 3px", font: "inherit", fontWeight: 700, background: "none", border: 0, cursor: "pointer", textDecoration: "underline" }}>重试</button>}
            </div>
          )}
        </div>
      )}
      {props.commuteOverlay?.pickingMode && (
        <div
          className={`atlas-user-location-notice is-picking atlas-commute-picking-banner${surfaceLight ? " light" : ""}`}
          role="status"
          aria-live="polite"
          style={{
            position: "absolute", top: 14, left: "50%", transform: "translateX(-50%)", zIndex: 8, pointerEvents: "none",
            padding: "6px 14px", borderRadius: 9999, fontSize: 12, fontWeight: 600,
            background: "var(--workspace-accent-soft)", color: "var(--workspace-accent)",
            border: "1px solid var(--workspace-border-strong)",
            boxShadow: "0 8px 22px rgba(0, 0, 0, 0.28)", whiteSpace: "nowrap",
          }}
        >
          <span>点击地图标注「{props.commuteOverlay.pickingMode.label}」坐标</span>
        </div>
      )}
      <div className={`atlas-map-geolocate-bar${supportsRealImagery ? " has-layer-switcher" : ""}${surfaceLight ? " light" : ""}`} role="group" aria-label="当前位置定位">
        {userLocation.phase === "active" && userLocation.fix.source === "ip" && !ipRefineNoticeDismissed && (
          <div className="atlas-user-location-notice is-approximate" role="status" aria-live="polite">
            <div className="atlas-user-location-header">
              <div className="atlas-user-location-copy">
                <span className="atlas-user-location-summary">{userLocation.fix.placeLabel ?? "当前城市"}网络定位（城市级），可微调位置</span>
                {(userLocation.fix.coreLocationStatus === "denied" || userLocation.fix.coreLocationStatus === "not_determined_timeout") && (
                  <span className="atlas-user-location-hint">
                    {userLocation.fix.coreLocationStatus === "denied" ? "系统定位未授权，可授信后精准重试或搜街道" : "系统定位等待授权超时，可直接搜街道或点选"}
                  </span>
                )}
              </div>
              <div className="atlas-user-location-actions">
                <button type="button" className="atlas-geolocate-action atlas-geolocate-pick-btn" onClick={enterManualPickMode}>地图点选</button>
                <button type="button" className="atlas-geolocate-action atlas-geolocate-retry-btn" onClick={retryPrecisionLocate}>精准重试</button>
                <button type="button" className="atlas-geolocate-dismiss" aria-label="关闭网络定位提示" onClick={() => { resetStreetSearchUi(); setIpRefineNoticeDismissed(true); }}>
                  <X size={11} aria-hidden="true" />
                </button>
              </div>
            </div>
            {renderStreetSearchAssist(userLocation.fix.placeLabel)}
          </div>
        )}
        {userLocation.phase === "error" && (
          <div className="atlas-user-location-notice" role="status" aria-live="polite">
            <div className="atlas-user-location-header">
              <span className="atlas-user-location-summary">{userLocation.message}</span>
              <div className="atlas-user-location-actions">
                <button type="button" className="atlas-geolocate-action atlas-geolocate-pick-btn" onClick={enterManualPickMode}>地图点选</button>
                {userLocation.code !== "unsupported" && (
                  <button type="button" className="atlas-geolocate-action atlas-geolocate-retry-btn" onClick={handleLocateUser}>重试</button>
                )}
                <button type="button" className="atlas-geolocate-dismiss" aria-label="关闭定位提示" onClick={clearUserLocation}>
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            </div>
            {renderStreetSearchAssist()}
          </div>
        )}
        {userLocation.phase === "picking" && (
          <div className="atlas-user-location-notice is-picking" role="status" aria-live="polite">
            <span>请在地图上点击你的当前位置（Esc 取消）</span>
            <button type="button" className="atlas-geolocate-action" onClick={cancelManualPickMode}>取消</button>
          </div>
        )}
        <div className="atlas-map-geolocate-pill-row">
          {props.onScanViewportArea && userLocation.phase !== "picking" && viewportScanCenter && viewportScanCenter.zoom >= 10.8 && (
            !props.radarCenter
            || (haversineDistanceMeters(viewportScanCenter, props.radarCenter) ?? 999) > (viewportScanCenter.zoom >= 14 ? 260 : 600)
          ) && (
            <button
              type="button"
              className="atlas-map-scan-area-btn"
              disabled={scanningViewportArea}
              onClick={() => void handleScanViewportArea()}
              title="扫描当前地图视野中心周围 2.5km 的全部企业与园区（不限岗位类型）"
            >
              {scanningViewportArea ? <LoaderCircle size={12} className="atlas-spin" aria-hidden="true" /> : <Compass size={12} aria-hidden="true" />}
              <span>{scanningViewportArea ? "探测中…" : "扫此区域企业"}</span>
            </button>
          )}
          <div className="atlas-map-geolocate-pill">
            <button
              type="button"
              className={`atlas-map-geolocate-btn${userLocation.phase === "active" ? " is-active" : userLocation.phase === "locating" || userLocation.phase === "picking" ? " is-locating" : ""}`}
              aria-pressed={userLocation.phase === "active" || userLocation.phase === "picking"}
              aria-label={userLocation.phase === "active"
                ? `居中到我的当前位置（${formatFixPrecisionLabel(userLocation.fix)}）`
                : userLocation.phase === "locating"
                  ? "正在获取当前位置"
                  : userLocation.phase === "picking"
                    ? "正在地图上点选我的位置，点击取消"
                    : "显示并居中我的当前位置"}
              title={userLocation.phase === "picking"
                ? "点击取消地图点选"
                : userLocation.phase === "active"
                  ? `${activeGeoLabel}（点击重新居中）`
                  : "使用浏览器真实定位或地图点选显示我的当前位置"}
              onClick={handleLocateUser}
            >
              {userLocation.phase === "locating" ? <LoaderCircle size={13} className="atlas-spin" aria-hidden="true" /> : <LocateFixed size={13} aria-hidden="true" />}
              <span className="atlas-geolocate-label">{activeGeoLabel}</span>
            </button>
            {userLocation.phase === "active" && (
              <button type="button" className="atlas-map-geolocate-clear" aria-label="隐藏我的当前定位" title="隐藏当前定位" onClick={clearUserLocation}>
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
      {supportsRealImagery && (
        <div className={`atlas-map-layer-switcher${surfaceLight ? " light" : ""}`} role="group" aria-label="底图视觉图层">
          <button type="button" className={layerMode === "satellite" ? "is-active" : ""} aria-pressed={layerMode === "satellite"} onClick={() => switchLayerMode("satellite")}>
            <Satellite size={12} aria-hidden="true" />卫星实景
          </button>
          <button type="button" className={layerMode === "street" && !evening ? "is-active" : ""} aria-pressed={layerMode === "street" && !evening} onClick={() => switchLayerMode("street")}>
            <Sun size={12} aria-hidden="true" />高清街区
          </button>
          {!flatViewMode && <button type="button" className={`atlas-sunset${evening ? " is-active" : ""}`}
            aria-pressed={evening} title="切换街区夕照光线" onClick={() => switchLayerMode("street", !evening)}>
            <Sunset size={13} aria-hidden="true" />夕照
          </button>}
          <button type="button" className={layerMode === "dark" ? "is-active" : ""} aria-pressed={layerMode === "dark"} onClick={() => switchLayerMode("dark")}>
            <Moon size={12} aria-hidden="true" />深色雷达
          </button>
        </div>
      )}
      <div ref={zoomHudElRef} data-detail={currentZoom >= CITY_DETAIL_ZOOM} data-orbit={mode === "global" && !flatViewMode && currentZoom < 4.5} className={`atlas-map-zoom-hud${surfaceLight ? " light" : ""}`} role="group" aria-label="缩放尺度与快捷视野">
        {(cityOnly || atCity) && props.onReturnToDistribution && <button type="button" className="atlas-back-distribution" onClick={props.onReturnToDistribution}>{cityOnly ? "暂无办公点 · 返回城市分布" : "返回城市分布"}</button>}
        <div className="atlas-zoom-hud-row">
          <span className="atlas-zoom-telemetry" aria-live="polite">
            <strong ref={zoomTierRef}>{mode === "domestic" && initialTelemetry.tier === "全球" ? "全国" : initialTelemetry.tier}</strong>
            <small ref={zoomValueRef}>z{currentZoom.toFixed(1)}</small>
            <span ref={zoomDetailRef} className="atlas-zoom-detail">{initialTelemetry.hint}</span>
          </span>
          {officeVolume && !flatViewMode && (
            <button type="button" className="atlas-zoom-pitch-btn atlas-fit-building" title={tour ? "按地标模型高度调整取景" : "坐标落在高亮轮廓内，楼高取自地图数据，可能为估算值"}
              onClick={() => {
                if (tour) { tour.frame(); return; }
                const viewport = zoomHudElRef.current?.parentElement;
                flyToZoomPreset(fitOfficeZoom(officeVolume, viewport?.clientWidth || 320, viewport?.clientHeight || 480), 49, officeFrame(officeVolume));
              }}>
              看整栋 · 约 {Math.round(officeVolume.height)} 米
            </button>
          )}
          {officeVolume && !flatViewMode && layerMode !== "satellite" && (
            <button type="button" className="atlas-zoom-pitch-btn atlas-enter-street"
              disabled={tour && !tour.ready}
              title={tour && !tour.ready ? "需要近距离查看已加载的地标，可先点看整栋" : "从附近街道环顾楼宇"} aria-label="进入街头视角" onClick={enterStreet}>街头</button>
          )}
          {!flatViewMode && (
            <button type="button" data-atlas-camera="skyline" className="atlas-zoom-pitch-btn atlas-skyline-toggle"
              aria-label="天际线视角" aria-pressed={false} title="在当前地图中心观看天际线"
              onClick={() => togglePitch("skyline", officeVolume)}>天际线</button>
          )}
          <button
            ref={zoomPitchBtnRef}
            type="button"
            className={`atlas-zoom-pitch-btn${!flatViewMode && currentPitch > 12 ? " is-tilted" : ""}`}
            disabled={flatViewMode}
            aria-pressed={!flatViewMode && currentPitch > 12}
            title={flatViewMode ? "当前为平面视角" : "切换斜视与俯视"}
            onClick={() => togglePitch()}
          >
            {flatViewMode ? "平面" : currentPitch > 12 ? "斜视" : "俯视"}
          </button>
        </div>
        <div className="atlas-zoom-hud-row">
          <div className="atlas-zoom-scrubber" aria-label="连续缩放调节">
            <button type="button" className="atlas-zoom-step" aria-label="缩小地图" onClick={() => nudgeZoom(-1)}>−</button>
            <input
              ref={zoomSliderRef}
              type="range"
              className="atlas-zoom-slider"
              min={minSliderZoom}
              max={maxSliderZoom}
              step={0.01}
              defaultValue={initialTelemetry.clamped}
              aria-label="连续缩放级别"
              style={{ "--zoom-progress": `${initialTelemetry.progress}%` } as CSSProperties}
              onChange={(event) => scrubZoom(Number(event.target.value))}
            />
            <button type="button" className="atlas-zoom-step" aria-label="放大地图" onClick={() => nudgeZoom(1)}>+</button>
          </div>
          <div ref={zoomPresetsRef} className="atlas-zoom-presets">
            {ZOOM_PRESET_SPECS.map((preset, index) => (
              <button
                key={preset.key}
                type="button"
                className={initialTelemetry.presetIndex === index ? "is-active" : ""}
                aria-pressed={initialTelemetry.presetIndex === index}
                hidden={!allowsPreset(preset.key)}
                onClick={() => visit(preset)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {failure && <div role="alert" style={errorStyle}>{failure}</div>}
    </>
  );
}
