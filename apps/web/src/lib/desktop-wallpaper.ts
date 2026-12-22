import { ownerDatabase, privateKey } from "./identity";

export type WallpaperFit = "cover" | "contain" | "none";
export type WallpaperMediaKind = "image" | "video";

export interface LocalWallpaper {
  blob: Blob;
  name: string;
  width: number;
  height: number;
  fit: WallpaperFit;
  enabled: boolean;
  mediaKind?: WallpaperMediaKind;
}

export const WALLPAPER_MAX_BYTES = 50 * 1024 * 1024;
export const WALLPAPER_VIDEO_MAX_BYTES = 150 * 1024 * 1024;

export const WALLPAPER_LIVE_PLAY_KEY = "betterme.desktop.wallpaper.livePlay";
export const WALLPAPER_LIVE_CHANGED_EVENT = "betterme:wallpaper-live-changed";
export const WALLPAPER_VIDEO_RATE_KEY = "betterme.desktop.wallpaper.videoRate";
export const WALLPAPER_VIDEO_RATE_CHANGED_EVENT = "betterme:wallpaper-video-rate-changed";
export const WALLPAPER_CUSTOM_VIDEO_DEFAULT_RATE = 1;
export const WALLPAPER_VIDEO_RATE_PRESETS = [0.5, 0.72, 1, 1.25] as const;

export function clampWallpaperVideoRate(
  rate: number,
  fallback = WALLPAPER_CUSTOM_VIDEO_DEFAULT_RATE,
): number {
  if (!Number.isFinite(rate)) return fallback;
  const clamped = Math.min(2, Math.max(0.25, rate));
  return Math.round(clamped * 100) / 100;
}

export function readWallpaperVideoRate(fallback = WALLPAPER_CUSTOM_VIDEO_DEFAULT_RATE): number {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage?.getItem(privateKey(WALLPAPER_VIDEO_RATE_KEY));
    if (raw === null || raw === undefined || raw.trim() === "") return fallback;
    return clampWallpaperVideoRate(Number(raw), fallback);
  } catch {
    return fallback;
  }
}

export function writeWallpaperVideoRate(rate: number): void {
  const normalized = clampWallpaperVideoRate(rate);
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(privateKey(WALLPAPER_VIDEO_RATE_KEY), String(normalized));
  } catch {
    /* Storage restrictions must never interrupt desktop interactions. */
  }
  const EventCtor = window.CustomEvent ?? CustomEvent;
  window.dispatchEvent(new EventCtor(WALLPAPER_VIDEO_RATE_CHANGED_EVENT, { detail: normalized }));
}

const SUPPORTED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const SUPPORTED_VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);

export function detectWallpaperMediaKind(file: Blob): WallpaperMediaKind | null {
  if (SUPPORTED_IMAGE_TYPES.has(file.type)) return "image";
  if (SUPPORTED_VIDEO_TYPES.has(file.type)) return "video";
  if (!file.type && "name" in file && typeof (file as { name?: unknown }).name === "string") {
    const fileName = (file as { name: string }).name;
    if (/\.(?:mp4|webm|mov)$/i.test(fileName)) return "video";
    if (/\.(?:jpe?g|png|webp|avif)$/i.test(fileName)) return "image";
  }
  return null;
}

export function readWallpaperLivePlay(fallback = true): boolean {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage?.getItem(privateKey(WALLPAPER_LIVE_PLAY_KEY));
    if (raw === "true") return true;
    if (raw === "false") return false;
    return fallback;
  } catch {
    return fallback;
  }
}

export function writeWallpaperLivePlay(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(privateKey(WALLPAPER_LIVE_PLAY_KEY), enabled ? "true" : "false");
  } catch {
    /* Storage restrictions must never interrupt desktop interactions. */
  }
  const EventCtor = window.CustomEvent ?? CustomEvent;
  window.dispatchEvent(new EventCtor(WALLPAPER_LIVE_CHANGED_EVENT, { detail: enabled }));
}

export function validateWallpaperFile(file: Blob) {
  const kind = detectWallpaperMediaKind(file);
  if (!kind) {
    throw new Error("请选择 JPG、PNG、WebP、AVIF 图片或 MP4、WebM、MOV 动态视频。");
  }
  if (kind === "video") {
    if (!file.size) throw new Error("动态视频不能为空。");
    if (file.size > WALLPAPER_VIDEO_MAX_BYTES) throw new Error("动态视频不能超过 150 MB。");
    return;
  }
  if (!file.size || file.size > WALLPAPER_MAX_BYTES) {
    throw new Error("图片不能为空，且不能超过 50 MB。");
  }
}

export async function prepareWallpaper(file: File): Promise<LocalWallpaper> {
  validateWallpaperFile(file);
  const kind = detectWallpaperMediaKind(file) ?? "image";
  const url = URL.createObjectURL(file);
  try {
    if (kind === "video") {
      const { width, height } = await new Promise<{ width: number; height: number }>((resolve, reject) => {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.muted = true;
        video.playsInline = true;
        let settled = false;
        const cleanup = () => {
          clearTimeout(timer);
          video.onloadedmetadata = null;
          video.onerror = null;
          video.removeAttribute("src");
          try {
            video.load();
          } catch {
            /* Ignore media reset errors in non-browser DOM environments. */
          }
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error("读取动态视频元数据超时，请选择完整且浏览器支持的 MP4、WebM 或 MOV 视频。"));
        }, 8000);
        video.onloadedmetadata = () => {
          if (settled) return;
          settled = true;
          const naturalWidth = video.videoWidth || 1920;
          const naturalHeight = video.videoHeight || 1080;
          cleanup();
          resolve({ width: naturalWidth, height: naturalHeight });
        };
        video.onerror = () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error("无法解码动态视频，请选择完整且浏览器支持的 MP4、WebM 或 MOV 视频。"));
        };
        try {
          video.src = url;
        } catch (cause) {
          if (!settled) {
            settled = true;
            cleanup();
            reject(
              cause instanceof Error
                ? cause
                : new Error("无法解码动态视频，请选择完整且浏览器支持的 MP4、WebM 或 MOV 视频。"),
            );
          }
        }
      });
      if (!width || !height || width > 16384 || height > 16384 || width * height > 64000000) {
        throw new Error("视频尺寸过大，请使用不超过 16384 边长、6400 万像素的动态视频。");
      }
      return {
        blob: file,
        name: file.name,
        width,
        height,
        fit: "cover",
        enabled: true,
        mediaKind: "video",
      };
    }

    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = url;
    try {
      await image.decode();
    } catch {
      throw new Error("无法解码图片，请选择完整且浏览器支持的图片。");
    }
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height || width > 16384 || height > 16384 || width * height > 64000000) {
      throw new Error("图片尺寸过大，请使用不超过 16384 边长、6400 万像素的图片。");
    }
    return { blob: file, name: file.name, width, height, fit: "cover", enabled: true, mediaKind: "image" };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function openDatabase(dbName = ownerDatabase("betterme-desktop-wallpaper")): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("wallpaper");
    request.onerror = () => reject(new Error("无法打开本地图片存储。请检查浏览器隐私设置。"));
    request.onblocked = () => reject(new Error("图片存储暂被其他标签页占用，请关闭其他页面后重试。"));
    request.onsuccess = () => resolve(request.result);
  });
}

export async function readWallpaper(): Promise<LocalWallpaper | null> {
  const storeKey = privateKey("current");
  const db = await openDatabase();
  try {
    return await new Promise<LocalWallpaper | null>((resolve, reject) => {
      const tx = db.transaction("wallpaper", "readonly");
      const request = tx.objectStore("wallpaper").get(storeKey);
      tx.oncomplete = () => resolve(request.result ?? null);
      tx.onabort = () => reject(new Error("读取本地壁纸失败，请重试。"));
    });
  } finally {
    db.close();
  }
}

export async function writeWallpaper(value: LocalWallpaper | null): Promise<void> {
  const storeKey = privateKey("current");
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("wallpaper", "readwrite");
      if (value) tx.objectStore("wallpaper").put(value, storeKey);
      else tx.objectStore("wallpaper").delete(storeKey);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error("保存失败，可能是浏览器空间不足。原壁纸保持不变。"));
    });
  } finally {
    db.close();
  }
}
