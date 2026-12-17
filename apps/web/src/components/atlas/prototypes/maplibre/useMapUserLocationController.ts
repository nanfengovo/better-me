import { useCallback, useEffect, useRef, useState, type Dispatch, type FormEvent, type MutableRefObject, type SetStateAction } from "react";
import { Marker, type GeoJSONSource, type Map } from "maplibre-gl";
import { activeMapFocus } from "../../map-focus";
import type { MapLayerMode } from "../maplibre-styles";
import type { AtlasPrototypeProps } from "../types";
import {
  buildUserLocationGeoJson,
  createUserLocationMarker,
  describeGeolocationError,
  distanceToMapFocusMeters,
  haversineDistanceMeters,
  isValidLngLat,
  normalizeGeolocationPosition,
  requestBrowserGeolocation,
  requestNetworkFallbackGeolocation,
  requestReverseGeocode,
  requestSearchLocation,
  UNSUPPORTED_GEOLOCATION_MESSAGE,
  type StreetSearchHit,
  type UserGeolocationFix,
  type UserLocationState,
} from "../user-location";
import type { MapHoverCardState, MapPickMenuState } from "./wheel-and-picking";

export interface UseMapUserLocationOptions {
  light: boolean;
  supportsRealImagery: boolean;
  basemapMaxZoom: number | undefined;
  commutePickingMode: NonNullable<AtlasPrototypeProps["commuteOverlay"]>["pickingMode"];
  latest: MutableRefObject<AtlasPrototypeProps>;
  mapInstanceRef: MutableRefObject<Map | null>;
  mapLoadedRef: MutableRefObject<boolean>;
  layerModeRef: MutableRefObject<MapLayerMode>;
  setPickMenu: Dispatch<SetStateAction<MapPickMenuState | null>>;
  setHoverCard: Dispatch<SetStateAction<MapHoverCardState | null>>;
}

export function useMapUserLocationController(options: UseMapUserLocationOptions) {
  const {
    light,
    supportsRealImagery,
    basemapMaxZoom,
    commutePickingMode,
    latest,
    mapInstanceRef,
    mapLoadedRef,
    layerModeRef,
    setPickMenu,
    setHoverCard,
  } = options;

  const [userLocation, setUserLocation] = useState<UserLocationState>({ phase: "idle" });
  const [ipRefineNoticeDismissed, setIpRefineNoticeDismissed] = useState(false);
  const [streetQuery, setStreetQuery] = useState("");
  const [streetCandidates, setStreetCandidates] = useState<StreetSearchHit[]>([]);
  const [streetSearching, setStreetSearching] = useState(false);
  const [streetSearchedEmpty, setStreetSearchedEmpty] = useState(false);
  const [viewportScanCenter, setViewportScanCenter] = useState<{ longitude: number; latitude: number; zoom: number } | null>(null);
  const viewportScanCenterRef = useRef(viewportScanCenter);
  viewportScanCenterRef.current = viewportScanCenter;
  const [scanningViewportArea, setScanningViewportArea] = useState(false);
  const viewportScanAbortRef = useRef<AbortController | null>(null);
  const scanTarget = latest.current.onScanViewportArea;
  useEffect(() => () => {
    viewportScanAbortRef.current?.abort();
  }, [scanTarget]);

  const userFixRef = useRef<UserGeolocationFix | null>(null);
  const userLocationMarkerRef = useRef<Marker | null>(null);
  const geoWatchIdRef = useRef<number | null>(null);
  const watchGeneration = useRef(0);
  const geoCancelRef = useRef<(() => void) | null>(null);
  const revGeocodeSeqRef = useRef(0);
  const revGeocodeAbortRef = useRef<AbortController | null>(null);
  const revGeocodeInFlightRef = useRef<{ longitude: number; latitude: number } | null>(null);
  const lastRevGeocodeRef = useRef<{ longitude: number; latitude: number; streetLabel: string; cityLabel: string } | null>(null);
  const streetSearchSeqRef = useRef(0);
  const streetSearchAbortRef = useRef<AbortController | null>(null);
  const pickUserLocationRef = useRef(false);
  const flyOnNextFixRef = useRef(false);

  const syncUserLocationOnMap = (
    ownedMap: Map | null,
    fix: UserGeolocationFix | null,
    targetFocus: ReturnType<typeof activeMapFocus>,
  ) => {
    if (!ownedMap) return;
    try {
      const geoSource = ownedMap.getSource?.("user-location") as GeoJSONSource | undefined;
      geoSource?.setData(buildUserLocationGeoJson(fix) as Parameters<GeoJSONSource["setData"]>[0]);
    } catch { /* Ignore before map style ready */ }
    userLocationMarkerRef.current?.remove();
    userLocationMarkerRef.current = null;
    if (!fix) return;
    const isLightSurface = supportsRealImagery ? layerModeRef.current === "street" : light;
    const distanceMeters = distanceToMapFocusMeters(fix, targetFocus);
    userLocationMarkerRef.current = new Marker({
      element: createUserLocationMarker(document, fix, isLightSurface, distanceMeters),
      anchor: "center",
      pitchAlignment: "viewport",
      rotationAlignment: "viewport",
    })
      .setLngLat([fix.longitude, fix.latitude])
      .addTo(ownedMap);
  };

  const flyToUserLocation = (ownedMap: Map, fix: UserGeolocationFix) => {
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const maxZoom = basemapMaxZoom ?? 22;
    const minTargetZoom = fix.source === "ip" ? 11.8 : 16.0;
    const targetZoom = Math.min(maxZoom, Math.max(ownedMap.getZoom?.() ?? 0, minTargetZoom));
    const isFlat = latest.current.visual?.viewMode === "flat";
    ownedMap.stop();
    ownedMap.flyTo({
      center: [fix.longitude, fix.latitude],
      zoom: targetZoom,
      pitch: isFlat ? 0 : 42,
      curve: 1.35,
      duration: reduced ? 0 : 850,
    });
  };

  const cancelStreetAssist = () => {
    viewportScanAbortRef.current?.abort();
    revGeocodeSeqRef.current += 1;
    revGeocodeAbortRef.current?.abort();
    revGeocodeAbortRef.current = null;
    revGeocodeInFlightRef.current = null;
    streetSearchSeqRef.current += 1;
    streetSearchAbortRef.current?.abort();
    streetSearchAbortRef.current = null;
  };

  const resetStreetSearchUi = () => {
    streetSearchSeqRef.current += 1;
    streetSearchAbortRef.current?.abort();
    streetSearchAbortRef.current = null;
    setStreetSearching(false);
    setStreetCandidates([]);
    setStreetSearchedEmpty(false);
  };

  const stopGeolocationTracking = () => {
    watchGeneration.current += 1;
    geoCancelRef.current?.();
    geoCancelRef.current = null;
    const watchId = geoWatchIdRef.current;
    geoWatchIdRef.current = null;
    if (watchId !== null && typeof navigator !== "undefined" && navigator.geolocation?.clearWatch) {
      navigator.geolocation.clearWatch(watchId);
    }
  };

  const applyUserLocationFix = (fix: UserGeolocationFix, flyToFix: boolean) => {
    const preciseSource = fix.source !== "ip";
    const cachedStreet =
      preciseSource && !fix.streetLabel && lastRevGeocodeRef.current
        ? (haversineDistanceMeters(lastRevGeocodeRef.current, fix) ?? 999) < 25
          ? lastRevGeocodeRef.current
          : null
        : null;
    const effectiveFix: UserGeolocationFix = cachedStreet
      ? {
          ...fix,
          streetLabel: cachedStreet.streetLabel,
          ...(cachedStreet.cityLabel && !fix.placeLabel ? { placeLabel: cachedStreet.cityLabel } : {}),
        }
      : fix;

    const prev = userFixRef.current;
    userFixRef.current = effectiveFix;
    if (effectiveFix.source && effectiveFix.source !== "ip") {
      resetStreetSearchUi();
      setStreetQuery("");
    }
    const movedMeters = prev ? (haversineDistanceMeters(prev, effectiveFix) ?? 999) : 999;
    const sourceChanged = prev?.source !== effectiveFix.source;
    const labelChanged = prev?.streetLabel !== effectiveFix.streetLabel || prev?.placeLabel !== effectiveFix.placeLabel;
    if (!prev || sourceChanged || labelChanged || Math.round(prev.accuracyMeters) !== Math.round(effectiveFix.accuracyMeters) || movedMeters >= 8 || flyToFix) {
      setUserLocation({ phase: "active", fix: effectiveFix });
      latest.current.onUserLocationChange?.(effectiveFix);
    }
    const ownedMap = mapInstanceRef.current;
    if (ownedMap && mapLoadedRef.current) {
      syncUserLocationOnMap(ownedMap, effectiveFix, activeMapFocus(latest.current.focus, latest.current.selectedJobId));
      if (flyToFix || flyOnNextFixRef.current) {
        flyOnNextFixRef.current = false;
        flyToUserLocation(ownedMap, effectiveFix);
      }
    }

    const needsReverseGeocode =
      (effectiveFix.source === undefined || effectiveFix.source === "browser" || effectiveFix.source === "manual" || effectiveFix.source === "macos")
      && !effectiveFix.streetLabel;
    if (needsReverseGeocode) {
      const inFlight = revGeocodeInFlightRef.current;
      const inFlightDist = inFlight ? (haversineDistanceMeters(inFlight, effectiveFix) ?? 999) : 999;
      if (!inFlight || inFlightDist >= 25) {
        revGeocodeSeqRef.current += 1;
        const seq = revGeocodeSeqRef.current;
        revGeocodeAbortRef.current?.abort();
        const controller = new AbortController();
        revGeocodeAbortRef.current = controller;
        revGeocodeInFlightRef.current = { longitude: effectiveFix.longitude, latitude: effectiveFix.latitude };
        void requestReverseGeocode(effectiveFix.longitude, effectiveFix.latitude, undefined, controller.signal).then((resolved) => {
          if (controller.signal.aborted || seq !== revGeocodeSeqRef.current) return;
          revGeocodeAbortRef.current = null;
          revGeocodeInFlightRef.current = null;
          if (!resolved?.streetLabel) return;
          lastRevGeocodeRef.current = {
            longitude: effectiveFix.longitude,
            latitude: effectiveFix.latitude,
            streetLabel: resolved.streetLabel,
            cityLabel: resolved.cityLabel,
          };
          const current = userFixRef.current;
          if (!current || current.source === "ip" || current.source === "search") return;
          const drift = haversineDistanceMeters(current, effectiveFix) ?? 999;
          if (drift > 35) return;
          applyUserLocationFixRef.current(
            {
              ...current,
              streetLabel: resolved.streetLabel,
              ...(resolved.cityLabel && !current.placeLabel ? { placeLabel: resolved.cityLabel } : {}),
              ...(resolved.district ? { district: resolved.district } : {}),
              ...(resolved.subdistrict ? { subdistrict: resolved.subdistrict } : {}),
              ...(resolved.road ? { road: resolved.road } : {}),
            },
            false,
          );
        });
      }
    }
  };

  const beginBrowserWatch = (geo: Geolocation) => {
    if (geoWatchIdRef.current !== null || typeof geo.watchPosition !== "function") return;
    const generation = ++watchGeneration.current;
    const watchId = geo.watchPosition(
      (position) => {
        if (watchGeneration.current !== generation) return;
        const fix = normalizeGeolocationPosition(position);
        if (fix && userFixRef.current?.source !== "manual") {
          applyUserLocationFix(fix, false);
        }
      },
      (error) => {
        if (error.code === 1 && watchGeneration.current === generation) {
          clearUserLocation();
          setUserLocation({ phase: "error", ...describeGeolocationError(error) });
        }
      },
      { enableHighAccuracy: false, timeout: 20_000, maximumAge: 60_000 },
    );
    if (watchGeneration.current === generation) geoWatchIdRef.current = watchId;
    else geo.clearWatch?.(watchId);
  };

  const runNetworkFallback = (
    code: "unsupported" | "unavailable" | "timeout",
    message: string,
    flyToFix: boolean,
  ) => {
    stopGeolocationTracking();
    pickUserLocationRef.current = false;
    if (flyToFix) flyOnNextFixRef.current = true;
    const controller = new AbortController();
    geoCancelRef.current = () => controller.abort();
    void requestNetworkFallbackGeolocation({ authorize: true, signal: controller.signal }).then((fallbackFix) => {
      if (controller.signal.aborted) return;
      geoCancelRef.current = null;
      if (fallbackFix) {
        if (fallbackFix.source === "ip") {
          setIpRefineNoticeDismissed(false);
        } else {
          resetStreetSearchUi();
          setStreetQuery("");
        }
        applyUserLocationFixRef.current(fallbackFix, flyToFix);
        return;
      }
      flyOnNextFixRef.current = false;
      if (!userFixRef.current) {
        setUserLocation({ phase: "error", code, message });
      } else {
        setUserLocation({ phase: "active", fix: userFixRef.current });
      }
    });
  };

  const startGeolocationWatch = (flyToFix: boolean, interactive = true) => {
    const geo = typeof navigator !== "undefined" ? navigator.geolocation : undefined;
    if (!geo) {
      if (interactive) runNetworkFallback("unsupported", UNSUPPORTED_GEOLOCATION_MESSAGE, flyToFix);
      return;
    }
    pickUserLocationRef.current = false;
    geoCancelRef.current?.();
    if (flyToFix) flyOnNextFixRef.current = true;
    geoCancelRef.current = requestBrowserGeolocation(
      geo,
      (fix) => {
        geoCancelRef.current = null;
        applyUserLocationFix(fix, flyToFix);
        beginBrowserWatch(geo);
      },
      (error) => {
        geoCancelRef.current = null;
        if (error.code === 1) {
          clearUserLocation();
          if (interactive) setUserLocation({ phase: "error", ...describeGeolocationError(error) });
          return;
        }
        stopGeolocationTracking();
        const described = describeGeolocationError(error);
        if (interactive && (!userFixRef.current || userFixRef.current.source === "ip") && (described.code === "unavailable" || described.code === "timeout")) {
          runNetworkFallback(described.code, described.message, flyToFix);
          return;
        }
        flyOnNextFixRef.current = false;
        if (interactive && (error.code === 1 || !userFixRef.current)) {
          setUserLocation({ phase: "error", ...described });
        } else if (!interactive && !userFixRef.current) {
          setUserLocation({ phase: "idle" });
        } else if (userFixRef.current) {
          setUserLocation({ phase: "active", fix: userFixRef.current });
        }
      },
    );
  };

  const syncUserLocationRef = useRef(syncUserLocationOnMap);
  syncUserLocationRef.current = syncUserLocationOnMap;
  const startGeolocationWatchRef = useRef(startGeolocationWatch);
  startGeolocationWatchRef.current = startGeolocationWatch;
  const applyUserLocationFixRef = useRef(applyUserLocationFix);
  applyUserLocationFixRef.current = applyUserLocationFix;

  const cancelManualPickMode = useCallback(() => {
    pickUserLocationRef.current = false;
    const canvas = mapInstanceRef.current?.getCanvas?.();
    if (canvas) canvas.style.cursor = latest.current.commuteOverlay?.pickingMode ? "crosshair" : "grab";
    setUserLocation(userFixRef.current ? { phase: "active", fix: userFixRef.current } : { phase: "idle" });
  }, [latest, mapInstanceRef]);

  const enterManualPickMode = () => {
    stopGeolocationTracking();
    cancelStreetAssist();
    resetStreetSearchUi();
    flyOnNextFixRef.current = false;
    pickUserLocationRef.current = true;
    setPickMenu(null);
    setHoverCard(null);
    const canvas = mapInstanceRef.current?.getCanvas?.();
    if (canvas) canvas.style.cursor = "crosshair";
    setUserLocation({ phase: "picking" });
  };

  const retryPrecisionLocate = () => {
    resetStreetSearchUi();
    setIpRefineNoticeDismissed(false);
    setUserLocation({ phase: "locating" });
    startGeolocationWatch(true, true);
  };

  const handleStreetSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = streetQuery.trim();
    if (!query) return;
    streetSearchSeqRef.current += 1;
    const seq = streetSearchSeqRef.current;
    streetSearchAbortRef.current?.abort();
    const controller = new AbortController();
    streetSearchAbortRef.current = controller;
    setStreetSearching(true);
    setStreetSearchedEmpty(false);
    const cityHint = userFixRef.current?.placeLabel;
    void requestSearchLocation(query, cityHint, undefined, controller.signal).then((hits) => {
      if (controller.signal.aborted || seq !== streetSearchSeqRef.current) return;
      streetSearchAbortRef.current = null;
      setStreetSearching(false);
      setStreetCandidates(hits);
      setStreetSearchedEmpty(hits.length === 0);
    });
  };

  const selectStreetCandidate = (hit: StreetSearchHit) => {
    stopGeolocationTracking();
    cancelStreetAssist();
    pickUserLocationRef.current = false;
    lastRevGeocodeRef.current = {
      longitude: hit.longitude,
      latitude: hit.latitude,
      streetLabel: hit.streetLabel,
      cityLabel: hit.cityLabel,
    };
    resetStreetSearchUi();
    setStreetQuery("");
    setIpRefineNoticeDismissed(true);
    applyUserLocationFix(
      {
        longitude: hit.longitude,
        latitude: hit.latitude,
        accuracyMeters: 80,
        heading: null,
        speedMps: null,
        timestamp: Date.now(),
        source: "search",
        ...(hit.cityLabel ? { placeLabel: hit.cityLabel } : {}),
        streetLabel: hit.streetLabel,
      },
      true,
    );
  };

  const handleLocateUser = () => {
    if (userLocation.phase === "picking") {
      cancelManualPickMode();
      return;
    }
    const geo = typeof navigator !== "undefined" ? navigator.geolocation : undefined;
    const ownedMap = mapInstanceRef.current;
    if (userFixRef.current) {
      if (ownedMap) flyToUserLocation(ownedMap, userFixRef.current);
      setUserLocation({ phase: "active", fix: userFixRef.current });
      if (geo && userFixRef.current.source !== "manual" && userFixRef.current.source !== "search") {
        startGeolocationWatch(false, false);
      }
      return;
    }
    setUserLocation({ phase: "locating" });
    startGeolocationWatch(true, true);
  };

  const clearUserLocation = () => {
    stopGeolocationTracking();
    cancelStreetAssist();
    resetStreetSearchUi();
    setStreetQuery("");
    lastRevGeocodeRef.current = null;
    pickUserLocationRef.current = false;
    flyOnNextFixRef.current = false;
    userFixRef.current = null;
    const canvas = mapInstanceRef.current?.getCanvas?.();
    if (canvas) canvas.style.cursor = "";
    syncUserLocationOnMap(mapInstanceRef.current, null, undefined);
    setUserLocation({ phase: "idle" });
    latest.current.onUserLocationChange?.(null);
  };

  const handleScanViewportArea = async () => {
    if (!scanTarget || latest.current.onScanViewportArea !== scanTarget) return;
    const ownedMap = mapInstanceRef.current;
    const rawCenter = ownedMap?.getCenter?.();
    const lng = rawCenter && isValidLngLat(rawCenter.lng, rawCenter.lat)
      ? Number(rawCenter.lng.toFixed(6))
      : viewportScanCenter?.longitude;
    const lat = rawCenter && isValidLngLat(rawCenter.lng, rawCenter.lat)
      ? Number(rawCenter.lat.toFixed(6))
      : viewportScanCenter?.latitude;
    if (lng === undefined || lat === undefined || !isValidLngLat(lng, lat)) return;
    viewportScanAbortRef.current?.abort();
    const controller = new AbortController();
    viewportScanAbortRef.current = controller;
    setScanningViewportArea(true);
    try {
      const resolved = await requestReverseGeocode(lng, lat, undefined, controller.signal, 2_500).catch(() => null);
      if (controller.signal.aborted || mapInstanceRef.current !== ownedMap || latest.current.onScanViewportArea !== scanTarget) return;
      scanTarget({
        longitude: lng,
        latitude: lat,
        ...(resolved?.cityLabel ? { placeLabel: resolved.cityLabel } : {}),
        ...(resolved?.streetLabel ? { streetLabel: resolved.streetLabel } : {}),
        ...(resolved?.road ? { road: resolved.road } : {}),
        ...(resolved?.district ? { district: resolved.district } : {}),
        ...(resolved?.subdistrict ? { subdistrict: resolved.subdistrict } : {}),
      });
    } finally {
      if (viewportScanAbortRef.current === controller) {
        viewportScanAbortRef.current = null;
        setScanningViewportArea(false);
      }
    }
  };

  const syncViewportScanCenter = (ownedMap: Map) => {
    if (!latest.current.onScanViewportArea) return;
    const nextZoom = ownedMap.getZoom();
    const center = ownedMap.getCenter();
    if (nextZoom < 10.8 || !isValidLngLat(center.lng, center.lat)) {
      if (viewportScanCenterRef.current !== null) setViewportScanCenter(null);
      return;
    }
    const nextLng = Number(center.lng.toFixed(4));
    const nextLat = Number(center.lat.toFixed(4));
    const nextZ = Number(nextZoom.toFixed(1));
    const prev = viewportScanCenterRef.current;
    if (prev && Math.abs(prev.longitude - nextLng) < 0.002 && Math.abs(prev.latitude - nextLat) < 0.002 && Math.abs(prev.zoom - nextZ) < 0.8) {
      return;
    }
    setViewportScanCenter({ longitude: nextLng, latitude: nextLat, zoom: nextZ });
  };

  const maybeStartGrantedGeolocation = (isStopped: () => boolean) => {
    try {
      const geoApi = typeof navigator !== "undefined" ? navigator.geolocation : undefined;
      const permApi = typeof navigator !== "undefined" ? navigator.permissions : undefined;
      if (geoApi && permApi?.query && geoWatchIdRef.current === null) {
        void permApi.query({ name: "geolocation" as PermissionName }).then((perm) => {
          if (!isStopped() && perm.state === "granted" && geoWatchIdRef.current === null && !geoCancelRef.current) {
            startGeolocationWatchRef.current(false, false);
          }
        }).catch(() => {});
      }
    } catch { /* Ignore unsupported permissions API */ }
  };

  useEffect(() => {
    if (commutePickingMode && pickUserLocationRef.current) {
      cancelManualPickMode();
    }
  }, [commutePickingMode, cancelManualPickMode]);

  useEffect(() => {
    if (userLocation.phase !== "picking" || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelManualPickMode();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [userLocation.phase, cancelManualPickMode]);

  return {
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
    viewportScanCenter,
    scanningViewportArea,
    userFixRef,
    userLocationMarkerRef,
    pickUserLocationRef,
    syncUserLocationRef,
    applyUserLocationFixRef,
    syncUserLocationOnMap,
    cancelManualPickMode,
    enterManualPickMode,
    retryPrecisionLocate,
    handleStreetSearchSubmit,
    selectStreetCandidate,
    handleLocateUser,
    clearUserLocation,
    handleScanViewportArea,
    syncViewportScanCenter,
    maybeStartGrantedGeolocation,
    stopGeolocationTracking,
    cancelStreetAssist,
    resetStreetSearchUi,
  };
}
