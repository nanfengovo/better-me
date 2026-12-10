import type { PhoneResumeStack } from "../../lib/phone-resume-stack";
import { privateStorage } from "../../lib/identity";
import type {
  MirrorConnectionKind,
  MirrorDeviceType,
  MirrorStreamMetaMessage,
  UnifiedMirrorEnvironmentStatus,
} from "../../services/iphone-mirror-client";
import type { DesktopPage } from "./desktop-app-registry";

export const IPHONE_SCREENSHOT_EVENT = "betterme:iphone-screenshot";
export const IPHONE_TOGGLE_REMOTE_EVENT = "betterme:iphone-toggle-remote";

const PREFERRED_MODE_STORAGE_KEY = "betterme.phoneMirror.preferredDevice";
const SCALE_PRESET_STORAGE_KEY = "betterme.phoneMirror.scalePreset";
const SINGLE_WINDOW_STORAGE_KEY = "betterme.phoneMirror.singleWindow";

export interface MirrorScreenAnchor {
  screenX: number;
  screenY: number;
  width: number;
  height: number;
}

export interface ViewportScreenOffset {
  dx: number;
  dy: number;
}

export type StandbyTab = "ios" | "android" | "usb";
export type LiveTransport = "none" | "ws" | "media";
export type MirrorScalePreset = "compact" | "standard" | "large";

export const SCALE_FACTORS: Record<MirrorScalePreset, number> = {
  compact: 0.86,
  standard: 1,
  large: 1.15,
};

export const SCALE_ORDER: readonly MirrorScalePreset[] = ["compact", "standard", "large"];

export interface IPhoneMirrorWindowProps {
  open: boolean;
  genieCloaked?: boolean;
  resumeStack?: PhoneResumeStack;
  suggestedRole?: string;
  remoteControlActive?: boolean;
  onToggleRemoteControl?: () => void;
  onSetRemoteControl?: (active: boolean) => void;
  onClose: () => void;
  onShow?: () => void;
  onMinimize?: (rect: DOMRect, options?: { element?: HTMLElement | null; shiftKey?: boolean }) => void;
  onNavigate: (page: DesktopPage) => void;
}

export function normalizeMirrorWheelDelta(
  deltaX: number,
  deltaY: number,
  deltaMode = 0,
): { deltaX: number; deltaY: number } {
  const multiplier = deltaMode === 1 ? 24 : deltaMode === 2 ? 240 : 1;
  const dx = Number.isFinite(deltaX) ? Math.round(deltaX * multiplier) : 0;
  const dy = Number.isFinite(deltaY) ? Math.round(deltaY * multiplier) : 0;
  return { deltaX: dx, deltaY: dy };
}

export function isMirrorDocumentVisible(): boolean {
  if (typeof document === "undefined") return true;
  return typeof document.visibilityState !== "string" || document.visibilityState === "visible";
}

export function computeMirrorScreenAnchor(
  el: HTMLElement | null,
  viewportOffset?: ViewportScreenOffset | null,
): MirrorScreenAnchor | null {
  if (!el || typeof window === "undefined") return null;
  const rect = el.getBoundingClientRect();
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 100 || rect.height < 100) {
    return null;
  }
  let screenX: number;
  let screenY: number;
  if (viewportOffset && Number.isFinite(viewportOffset.dx) && Number.isFinite(viewportOffset.dy)) {
    screenX = Math.round(viewportOffset.dx + rect.left);
    screenY = Math.round(viewportOffset.dy + rect.top);
  } else {
    const innerW = Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
    const outerW = Number.isFinite(window.outerWidth) && window.outerWidth > 0 ? window.outerWidth : innerW;
    if (Math.max(0, outerW - innerW) > 80) {
      return null;
    }
    const winX = Number.isFinite(window.screenX) ? window.screenX : 0;
    const winY = Number.isFinite(window.screenY) ? window.screenY : 0;
    const innerH = Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
    const outerH = Number.isFinite(window.outerHeight) && window.outerHeight > 0 ? window.outerHeight : innerH;
    const chromeTop = Math.max(0, Math.min(180, outerH - innerH));
    screenX = Math.round(winX + rect.left);
    screenY = Math.round(winY + chromeTop + rect.top);
  }
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);
  if (
    screenX < -16000 ||
    screenX > 16000 ||
    screenY < -16000 ||
    screenY > 16000 ||
    width < 100 ||
    width > 3000 ||
    height < 100 ||
    height > 3000
  ) {
    return null;
  }
  return { screenX, screenY, width, height };
}

export function readStoredPreferredDevice(): MirrorDeviceType | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = privateStorage.getItem(PREFERRED_MODE_STORAGE_KEY);
    if (raw === "ios-continuity" || raw === "android-scrcpy") return raw;
    return null;
  } catch {
    return null;
  }
}

export function writeStoredPreferredDevice(deviceType: MirrorDeviceType): void {
  if (typeof window === "undefined") return;
  try {
    privateStorage.setItem(PREFERRED_MODE_STORAGE_KEY, deviceType);
  } catch {
    /* Ignore storage quota / sandbox errors */
  }
}

export function readStoredScalePreset(): MirrorScalePreset {
  if (typeof window === "undefined") return "standard";
  try {
    const raw = privateStorage.getItem(SCALE_PRESET_STORAGE_KEY);
    if (raw === "compact" || raw === "standard" || raw === "large") return raw;
    return "standard";
  } catch {
    return "standard";
  }
}

export function writeStoredScalePreset(preset: MirrorScalePreset): void {
  if (typeof window === "undefined") return;
  try {
    privateStorage.setItem(SCALE_PRESET_STORAGE_KEY, preset);
  } catch {
    /* Ignore storage errors */
  }
}

export function readStoredSingleWindowMode(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = privateStorage.getItem(SINGLE_WINDOW_STORAGE_KEY);
    if (raw === "false" || raw === "0") return false;
    return true;
  } catch {
    return true;
  }
}

export function writeStoredSingleWindowMode(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    privateStorage.setItem(SINGLE_WINDOW_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    /* Ignore storage errors */
  }
}

export function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  } catch {
    /* Ignore track teardown errors in synthetic DOMs */
  }
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function describeMediaError(
  err: unknown,
  t: (zh: string, en: string) => string,
): { cancelled: boolean; message: string } {
  const name = err instanceof Error ? err.name : "";
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (name === "AbortError") {
    return { cancelled: true, message: "" };
  }
  if (name === "NotAllowedError" || /permission|denied|not allowed/i.test(raw)) {
    if (/transient activation/i.test(raw)) {
      return {
        cancelled: false,
        message: t(
          "浏览器要求直接点击触发窗口选择，请再次点击。",
          "Browser requires a direct click gesture to pick a window. Please click again.",
        ),
      };
    }
    return {
      cancelled: false,
      message: t(
        "未获得窗口或摄像头采集授权，请检查系统屏幕录制权限。",
        "Screen or camera capture was cancelled or denied. Check System Settings permissions.",
      ),
    };
  }
  if (name === "NotFoundError" || /requested device not found/i.test(raw)) {
    return {
      cancelled: false,
      message: t("未找到所选 USB 视频设备，请检查数据线并刷新。", "Selected USB video device was not found."),
    };
  }
  return {
    cancelled: false,
    message: raw || t("无法建立真机画面连接，请重试。", "Unable to start live device mirror stream."),
  };
}

export function computeMirrorBoxDimensions({
  scalePreset,
  isWsLive,
  isConnected,
  connectionKind,
  frameDims,
  videoDims,
  streamMeta,
  envWindowBounds,
}: {
  scalePreset: MirrorScalePreset;
  isWsLive: boolean;
  isConnected: boolean;
  connectionKind: MirrorConnectionKind;
  frameDims: { width: number; height: number };
  videoDims: { width: number; height: number };
  streamMeta: MirrorStreamMetaMessage | null;
  envWindowBounds?: { width: number; height: number } | null;
}): { width: number; height: number; landscape: boolean } {
  const scale = SCALE_FACTORS[scalePreset];
  const sourceW = isWsLive ? frameDims.width || streamMeta?.width || 0 : videoDims.width;
  const sourceH = isWsLive ? frameDims.height || streamMeta?.height || 0 : videoDims.height;

  if (isWsLive && connectionKind === "ws-ios") {
    const metaWinW =
      typeof streamMeta?.windowWidth === "number" && streamMeta.windowWidth > 0 ? streamMeta.windowWidth : 0;
    const metaWinH =
      typeof streamMeta?.windowHeight === "number" && streamMeta.windowHeight > 0 ? streamMeta.windowHeight : 0;

    let logicalW = 0;
    let logicalH = 0;

    if (metaWinW > 0 && metaWinH > 0) {
      const frameRotated = sourceW > 0 && sourceH > 0 && (sourceW > sourceH) !== (metaWinW > metaWinH);
      logicalW = Math.round(frameRotated ? metaWinH : metaWinW);
      logicalH = Math.round(frameRotated ? metaWinW : metaWinH);
    } else if (sourceW > 0 && sourceH > 0) {
      const dpr =
        typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
          ? window.devicePixelRatio
          : 1;
      logicalW = Math.round(sourceW / dpr);
      logicalH = Math.round(sourceH / dpr);
    } else if (envWindowBounds && envWindowBounds.width > 0 && envWindowBounds.height > 0) {
      logicalW = Math.round(envWindowBounds.width);
      logicalH = Math.round(envWindowBounds.height);
    }

    if (logicalW > 0 && logicalH > 0) {
      return {
        width: Math.round(logicalW * scale),
        height: Math.round(logicalH * scale),
        landscape: logicalW > logicalH * 1.05,
      };
    }
  }

  if (isConnected && sourceW > 0 && sourceH > 0) {
    if (sourceW > sourceH * 1.05) {
      const h = Math.round(294 * scale);
      const w = clamp(Math.round(h * (sourceW / sourceH)), 440, 680);
      return { width: w, height: h, landscape: true };
    }
    const w = Math.round(294 * scale);
    const h = clamp(Math.round(w * (sourceH / sourceW)), 460, 740);
    return { width: w, height: h, landscape: false };
  }

  return {
    width: Math.round(294 * scale),
    height: Math.round(640 * scale),
    landscape: false,
  };
}

export function resolveMirrorHeaderTitle({
  isWsLive,
  isMediaLive,
  connectionKind,
  streamMeta,
  standbyTab,
  t,
}: {
  isWsLive: boolean;
  isMediaLive: boolean;
  connectionKind: MirrorConnectionKind;
  streamMeta: MirrorStreamMetaMessage | null;
  standbyTab: StandbyTab;
  t: (zh: string, en: string) => string;
}): string {
  if (isWsLive) {
    if (connectionKind === "ws-android") {
      const model = streamMeta?.deviceName?.trim();
      return model ? `Android · ${model}` : "Android 镜像";
    }
    return streamMeta?.deviceName?.trim() || t("iPhone 镜像", "iPhone Mirroring");
  }
  if (isMediaLive) {
    return connectionKind === "usb-video"
      ? t("USB 实时画面", "USB Live")
      : t("iPhone 镜像", "iPhone Mirroring");
  }
  if (standbyTab === "android") return t("Android 镜像", "Android Mirror");
  if (standbyTab === "usb") return t("USB 画面", "USB Video");
  return t("iPhone 镜像", "iPhone Mirroring");
}

export function resolveMirrorIosStatusLine({
  connectingTarget,
  envStatus,
  isMac,
  probing,
  t,
}: {
  connectingTarget: string | null;
  envStatus: UnifiedMirrorEnvironmentStatus;
  isMac: boolean;
  probing: boolean;
  t: (zh: string, en: string) => string;
}): string {
  if (connectingTarget === "ios-continuity" || connectingTarget === "ios-electron") {
    return t("正在建立 60fps 硬件解码通道…", "Connecting 60fps hardware stream…");
  }
  if (envStatus.iphoneMirroringWindowFound) {
    return t("系统「iPhone 镜像」运行中", "macOS iPhone Mirroring Ready");
  }
  if (envStatus.iphoneMirroringRunning) {
    return t("系统「iPhone 镜像」运行中 · 点击连接", "iPhone Mirroring Running · Connect");
  }
  if (envStatus.iphoneMirroringAppInstalled) {
    return t("点击一键唤起并连接", "Click to launch & mirror");
  }
  if (!isMac) {
    return t("无线 Continuity 需 macOS，可切换 Android 或 USB", "Continuity requires macOS; try Android or USB");
  }
  if (probing) {
    return t("正在检测本机镜像状态…", "Checking device status…");
  }
  return t("点击一键唤起并连接", "Click to connect iPhone Mirroring");
}
