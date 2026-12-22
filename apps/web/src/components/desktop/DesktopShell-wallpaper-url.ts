import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  WALLPAPER_CUSTOM_VIDEO_DEFAULT_RATE,
  WALLPAPER_LIVE_CHANGED_EVENT,
  WALLPAPER_LIVE_PLAY_KEY,
  WALLPAPER_VIDEO_RATE_CHANGED_EVENT,
  WALLPAPER_VIDEO_RATE_KEY,
  readWallpaperLivePlay,
  readWallpaperVideoRate,
} from "../../lib/desktop-wallpaper";
import { resolveSavedWallpaper } from "../../lib/preset-wallpapers";
import { publicAssetUrl } from "../../lib/public-assets";
import { desktopEventElement } from "./DesktopShell-microapps-shortcuts";

export const WALLPAPER_VIDEO_PLAYBACK_RATE = 0.72;

export function applySlowAerialRate(
  video: HTMLVideoElement | null,
  rate: number = WALLPAPER_VIDEO_PLAYBACK_RATE,
): void {
  if (!video) return;
  try {
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
  } catch {
    /* synthetic DOM */
  }
}

export function resolveDesktopWallpaperSources({
  wallpaper,
  wallpaperBlur,
  theme,
  customEnabled,
  customUrl,
  customMediaKind,
}: {
  wallpaper: string;
  wallpaperBlur: number;
  theme: "light" | "dark";
  customEnabled?: boolean;
  customUrl?: string;
  customMediaKind?: string;
}) {
  const filterParts: string[] = [];
  if (wallpaper === "midnight") filterParts.push("brightness(.58) saturate(.8)");
  if (wallpaper === "warm") filterParts.push("hue-rotate(155deg) saturate(.65)");
  if (wallpaperBlur > 0) filterParts.push(`blur(${wallpaperBlur}px)`);
  const computedWallpaperFilter = filterParts.length > 0 ? filterParts.join(" ") : undefined;

  const rawWallpaper = wallpaper.trim();
  const isBlockedWallpaperScheme = /^(?:https?:|\/\/)/i.test(rawWallpaper) || rawWallpaper.includes("\\");
  const presetCandidate =
    ["aurora", "midnight", "warm", "sequoia-dynamic"].includes(rawWallpaper) ||
    !rawWallpaper ||
    isBlockedWallpaperScheme
      ? undefined
      : resolveSavedWallpaper(rawWallpaper.startsWith("/") ? rawWallpaper : `/wallpapers/${rawWallpaper}.jpg`);

  const presetSource = (() => {
    if (!presetCandidate || !presetCandidate.startsWith("/wallpapers/") || presetCandidate.includes("..")) {
      return undefined;
    }
    try {
      const parsed = new URL(presetCandidate, "http://local.invalid");
      if (parsed.origin !== "http://local.invalid" || !parsed.pathname.startsWith("/wallpapers/")) {
        return undefined;
      }
      return publicAssetUrl(presetCandidate);
    } catch {
      return undefined;
    }
  })();

  const rawCustomUrl = customEnabled ? customUrl : undefined;
  const customSource =
    rawCustomUrl &&
    /^(?:blob:|data:(?:image\/(?:png|jpeg|jpg|webp|gif|avif)|video\/(?:mp4|webm|quicktime));)/i.test(rawCustomUrl)
      ? rawCustomUrl
      : undefined;
  const isCustomVideo = Boolean(customSource && customMediaKind === "video");
  const isDynamicSequoiaVideo =
    !customSource && (!rawWallpaper || rawWallpaper === "aurora" || rawWallpaper === "sequoia-dynamic");
  const isPresetMp4Video = Boolean(!customSource && presetSource && presetCandidate?.endsWith(".mp4"));

  const activeVideoUrl = isCustomVideo
    ? customSource
    : isDynamicSequoiaVideo
      ? theme === "dark"
        ? publicAssetUrl("/wallpapers/sequoia-night-aerial.mp4")
        : publicAssetUrl("/wallpapers/sequoia-sunrise-aerial.mp4")
      : isPresetMp4Video && presetSource
        ? presetSource
        : undefined;

  const activePosterUrl = isDynamicSequoiaVideo
    ? theme === "dark"
      ? publicAssetUrl("/wallpapers/sequoia-night-aerial.jpg")
      : publicAssetUrl("/wallpapers/sequoia-sunrise-aerial.jpg")
    : isPresetMp4Video && presetCandidate
      ? publicAssetUrl(presetCandidate.replace(/\.mp4$/, ".jpg"))
      : undefined;

  const wallpaperSource = activeVideoUrl ? undefined : customSource || presetSource;
  const scenicDefaultUrl =
    activePosterUrl ??
    (theme === "dark"
      ? publicAssetUrl("/wallpapers/sequoia-twilight.jpg")
      : publicAssetUrl("/wallpapers/sequoia-sunrise.jpg"));
  const isSequoiaScenic =
    !customSource &&
    (!rawWallpaper ||
      rawWallpaper === "aurora" ||
      rawWallpaper === "sequoia-dynamic" ||
      rawWallpaper.includes("sequoia-sunrise") ||
      rawWallpaper.includes("sequoia-twilight"));
  const sequoiaMode: "sunrise" | "twilight" = rawWallpaper.includes("sequoia-twilight")
    ? "twilight"
    : rawWallpaper.includes("sequoia-sunrise")
      ? "sunrise"
      : theme === "dark"
        ? "twilight"
        : "sunrise";

  return {
    computedWallpaperFilter,
    rawWallpaper,
    isBlockedWallpaperScheme,
    customSource,
    isCustomVideo,
    activeVideoUrl,
    activePosterUrl,
    wallpaperSource,
    scenicDefaultUrl,
    isSequoiaScenic,
    sequoiaMode,
  };
}

export function useDesktopWallpaperPlayback({
  shellRef,
  videoRef,
  activeVideoUrl,
  isCustomVideo,
  isWallpaperOccluded,
  reduceMotion,
  effectiveBackdropUrl,
}: {
  shellRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  activeVideoUrl?: string;
  isCustomVideo: boolean;
  isWallpaperOccluded: boolean;
  reduceMotion: boolean;
  effectiveBackdropUrl?: string;
}) {
  const scrollPausedVideoRef = useRef(false);
  const scrollVideoTimerRef = useRef<number | undefined>(undefined);
  const [wallpaperLivePlay, setWallpaperLivePlay] = useState(() => readWallpaperLivePlay(true));
  const [customVideoRate, setCustomVideoRate] = useState(() =>
    readWallpaperVideoRate(WALLPAPER_CUSTOM_VIDEO_DEFAULT_RATE),
  );
  const [videoReadyState, setVideoReadyState] = useState<{ url: string; ready: boolean }>({ url: "", ready: false });
  const [videoErrorUrl, setVideoErrorUrl] = useState<string | null>(null);
  const [wallpaperRevealedOnce, setWallpaperRevealedOnce] = useState(() => !isWallpaperOccluded);

  const targetPlaybackRate = isCustomVideo ? customVideoRate : WALLPAPER_VIDEO_PLAYBACK_RATE;
  const playbackRateRef = useRef(targetPlaybackRate);
  playbackRateRef.current = targetPlaybackRate;

  useEffect(() => {
    if (!isWallpaperOccluded && !wallpaperRevealedOnce) setWallpaperRevealedOnce(true);
  }, [isWallpaperOccluded, wallpaperRevealedOnce]);

  useEffect(() => {
    const syncLivePlay = () => setWallpaperLivePlay(readWallpaperLivePlay(true));
    const syncVideoRate = () => setCustomVideoRate(readWallpaperVideoRate(WALLPAPER_CUSTOM_VIDEO_DEFAULT_RATE));
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === WALLPAPER_LIVE_PLAY_KEY || event.key.endsWith(WALLPAPER_LIVE_PLAY_KEY)) {
        syncLivePlay();
      }
      if (!event.key || event.key === WALLPAPER_VIDEO_RATE_KEY || event.key.endsWith(WALLPAPER_VIDEO_RATE_KEY)) {
        syncVideoRate();
      }
    };
    window.addEventListener(WALLPAPER_LIVE_CHANGED_EVENT, syncLivePlay);
    window.addEventListener(WALLPAPER_VIDEO_RATE_CHANGED_EVENT, syncVideoRate);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(WALLPAPER_LIVE_CHANGED_EVENT, syncLivePlay);
      window.removeEventListener(WALLPAPER_VIDEO_RATE_CHANGED_EVENT, syncVideoRate);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const attachWallpaperMedia = !isWallpaperOccluded || wallpaperRevealedOnce;
  const isVideoErrored = Boolean(activeVideoUrl && videoErrorUrl === activeVideoUrl);
  const hasActiveVideo = Boolean(activeVideoUrl && !isVideoErrored);
  const isVideoReady = Boolean(hasActiveVideo && videoReadyState.ready && videoReadyState.url === activeVideoUrl);

  const markVideoReady = useCallback(() => {
    if (!activeVideoUrl) return;
    applySlowAerialRate(videoRef.current, playbackRateRef.current);
    setVideoReadyState({ url: activeVideoUrl, ready: true });
  }, [activeVideoUrl, videoRef]);

  useEffect(() => {
    setVideoReadyState((prev) => (prev.url === activeVideoUrl ? prev : { url: activeVideoUrl ?? "", ready: false }));
    setVideoErrorUrl((prev) => (prev && prev !== activeVideoUrl ? null : prev));
  }, [activeVideoUrl]);

  const canPlayRef = useRef(false);
  const syncCanPlay = (canPlay: boolean) => {
    canPlayRef.current = canPlay;
  };

  useEffect(() => {
    const shellEl = shellRef.current;
    if (!shellEl) return;
    const agentLayout = shellEl.closest<HTMLElement>(".agent-layout");
    const clearScrollState = () => {
      delete shellEl.dataset.scrolling;
      if (agentLayout) delete agentLayout.dataset.workspaceScrolling;
    };
    const clearScrollTimer = () => {
      if (scrollVideoTimerRef.current !== undefined) {
        window.clearTimeout(scrollVideoTimerRef.current);
        scrollVideoTimerRef.current = undefined;
      }
    };
    const onScrollCapture = (event: Event) => {
      const target = desktopEventElement(event.target);
      if (!target || !target.closest(".os-window-content")) return;
      if (shellEl.dataset.scrolling !== "true") {
        shellEl.dataset.scrolling = "true";
        if (agentLayout) agentLayout.dataset.workspaceScrolling = "true";
      }
      const video = videoRef.current;
      if (video && canPlayRef.current && !video.paused) {
        scrollPausedVideoRef.current = true;
        try {
          video.pause?.();
        } catch { /* synthetic DOM */ }
      }
      clearScrollTimer();
      scrollVideoTimerRef.current = window.setTimeout(() => {
        scrollVideoTimerRef.current = undefined;
        clearScrollState();
        if (!scrollPausedVideoRef.current) return;
        scrollPausedVideoRef.current = false;
        const currentVideo = videoRef.current;
        if (currentVideo && canPlayRef.current && !(typeof document !== "undefined" && document.hidden)) {
          applySlowAerialRate(currentVideo, playbackRateRef.current);
          try {
            void Promise.resolve(currentVideo.play?.()).then(() => applySlowAerialRate(currentVideo, playbackRateRef.current)).catch(() => {});
          } catch { /* synthetic DOM */ }
        }
      }, 240);
    };
    shellEl.addEventListener("scroll", onScrollCapture, { capture: true, passive: true });
    return () => {
      shellEl.removeEventListener("scroll", onScrollCapture, { capture: true });
      clearScrollTimer();
      clearScrollState();
      scrollPausedVideoRef.current = false;
    };
  }, [shellRef, videoRef]);

  const canPlayNow = Boolean(hasActiveVideo && wallpaperLivePlay && !reduceMotion && !isWallpaperOccluded);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeVideoUrl || isVideoErrored) return;
    if (!canPlayRef.current) {
      if (scrollVideoTimerRef.current !== undefined) {
        window.clearTimeout(scrollVideoTimerRef.current);
        scrollVideoTimerRef.current = undefined;
      }
      scrollPausedVideoRef.current = false;
    }
    if (attachWallpaperMedia) {
      try {
        video.defaultMuted = true;
        video.muted = true;
        video.playsInline = true;
        applySlowAerialRate(video, playbackRateRef.current);
        if (video.readyState >= 2 || (isCustomVideo && !canPlayRef.current && video.readyState >= 1)) {
          setVideoReadyState({ url: activeVideoUrl, ready: true });
        }
      } catch { /* synthetic DOM */ }
    }
    const syncPlayback = () => {
      const target = videoRef.current;
      if (!target) return;
      if (attachWallpaperMedia) applySlowAerialRate(target, playbackRateRef.current);
      const hidden = typeof document !== "undefined" && document.hidden;
      if (!attachWallpaperMedia || !canPlayRef.current || hidden || scrollPausedVideoRef.current) {
        try { target.pause?.(); } catch { /* synthetic DOM */ }
      } else {
        try { void Promise.resolve(target.play?.()).then(() => applySlowAerialRate(target, playbackRateRef.current)).catch(() => {}); } catch { /* synthetic DOM */ }
      }
    };
    syncPlayback();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", syncPlayback);
      return () => document.removeEventListener("visibilitychange", syncPlayback);
    }
    return undefined;
  }, [activeVideoUrl, attachWallpaperMedia, canPlayNow, isCustomVideo, isVideoErrored, targetPlaybackRate, videoRef]);

  const prevBackdropRef = useRef<string | undefined>(effectiveBackdropUrl);
  const [fadeBackdrop, setFadeBackdrop] = useState<{ url: string; key: number } | null>(null);
  useEffect(() => {
    const prev = prevBackdropRef.current;
    prevBackdropRef.current = effectiveBackdropUrl;
    if (reduceMotion) { setFadeBackdrop(null); return; }
    if (!prev || !effectiveBackdropUrl || prev === effectiveBackdropUrl) return;
    const key = Date.now();
    setFadeBackdrop({ url: prev, key });
    const timer = setTimeout(() => setFadeBackdrop((cur) => (cur?.key === key ? null : cur)), 440);
    return () => clearTimeout(timer);
  }, [effectiveBackdropUrl, reduceMotion]);

  return {
    wallpaperLivePlay,
    targetPlaybackRate,
    attachWallpaperMedia,
    isVideoErrored,
    hasActiveVideo,
    isVideoReady,
    fadeBackdrop,
    markVideoReady,
    setVideoErrorUrl,
    syncCanPlay,
  };
}
