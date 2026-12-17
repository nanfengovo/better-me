/// <reference types="vite/client" />

import type { AgentCompanionCommand, AgentCompanionSnapshot } from "./lib/agent-companion-bridge";

export type MirrorDeviceType = "ios-continuity" | "android-scrcpy";

export type MirrorActionKind = "home" | "back" | "switcher" | "spotlight";

export interface IosStreamEngineStatus {
  screenCaptureKitAvailable: boolean;
  helperBinaryReady: boolean;
  windowBounds?: { width: number; height: number } | null;
}

export interface AndroidMirrorDevice {
  serial: string;
  state: string;
  model?: string;
  product?: string;
  transport: "usb" | "wifi";
}

export interface AndroidMirrorStatus {
  adbInstalled: boolean;
  scrcpyInstalled: boolean;
  scrcpyVersion: string | null;
  scrcpyServerPath: string | null;
  devices: AndroidMirrorDevice[];
}

export interface HostDeviceMirrorStatus {
  platform: string;
  iphoneMirroringAppInstalled: boolean;
  iphoneMirroringRunning: boolean;
  iphoneMirroringWindowFound: boolean;
  iphoneMirroringBundleId: "com.apple.ScreenContinuity";
  quickTimeInstalled: boolean;
  usbIosDevices: Array<{ name: string; serialSuffix?: string; productId?: string }>;
  permissions: {
    screenRecording: "granted" | "denied" | "unknown";
    accessibility: "granted" | "denied" | "unknown";
  };
  iosStreamEngine?: IosStreamEngineStatus;
  android?: AndroidMirrorStatus;
  checkedAt: number;
}

export interface DesktopCaptureWindowSource {
  id: string;
  name: string;
  isIphoneMirroring: boolean;
  isQuickTime: boolean;
}

export interface MirrorCropInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type MirrorControlEvent =
  | { type: "pointerDown"; nx: number; ny: number; button?: "left" | "right"; crop?: MirrorCropInsets }
  | { type: "pointerMove"; nx: number; ny: number; buttons?: number; crop?: MirrorCropInsets }
  | { type: "pointerUp"; nx: number; ny: number; button?: "left" | "right"; crop?: MirrorCropInsets }
  | { type: "wheel"; nx: number; ny: number; deltaX: number; deltaY: number; crop?: MirrorCropInsets }
  | {
      type: "key";
      key: string;
      code?: string;
      text?: string;
      meta?: boolean;
      ctrl?: boolean;
      alt?: boolean;
      shift?: boolean;
    }
  | { type: "text"; text: string }
  | { type: "action"; action: MirrorActionKind };

export interface DesktopIphoneMirrorApi {
  getStatus: () => Promise<
    HostDeviceMirrorStatus & {
      helperReady: boolean;
      helperError?: string;
      remoteControlActive: boolean;
      matchedSourceId: string | null;
      sources: DesktopCaptureWindowSource[];
    }
  >;
  launchMirroringApp: (target?: "iphone-mirroring" | "quicktime") => Promise<{
    ok: boolean;
    matchedSourceId: string | null;
    error?: string;
  }>;
  listCaptureWindows: () => Promise<DesktopCaptureWindowSource[]>;
  armDisplayCapture: (sourceId: string) => Promise<boolean>;
  armUsbVideoCapture: () => Promise<boolean>;
  disarmCapture: () => void;
  openPrivacySettings: (pane: "screen-recording" | "accessibility") => Promise<{ ok: boolean; error?: string }>;
  setRemoteControl: (enabled: boolean) => Promise<{ ok: boolean; active: boolean; error?: string }>;
  sendControlEvent: (event: MirrorControlEvent) => Promise<{ ok: boolean; error?: string }>;
}

export interface GitWorktreeOrigin {
  taskId: string;
  revision: number;
  attempt: number;
  sourceHash?: string;
}

export interface DesktopBridgeApi {
  isElectron: true;
  platform: string;
  versions: {
    node: string;
    chrome: string;
    electron: string;
  };
  getAgentHostInfo?: () => Promise<{ endpoint: string; token: string; port: number }>;
  toggleStarPrompterHud?: () => Promise<void>;
  syncAgentCompanion?: (snapshot: AgentCompanionSnapshot | null) => Promise<boolean>;
  onAgentCompanionCommand?: (callback: (command: AgentCompanionCommand) => void) => () => void;
  syncStarPrompterHud?: (payload: unknown) => Promise<boolean>;
  notifyJobWatch?: () => Promise<void>;
  onJobWatchNotice?: (callback: () => void) => () => void;
  authorizeIdentity?: (url: string) => Promise<"login" | "link" | "manage" | "failed" | "cancelled">;
  openExternal?: (url: string) => Promise<void>;
  createGitWorktree?: (commit: string, note: string, origin?: GitWorktreeOrigin) => Promise<
    { status: "created"; directory: string; commit: string } | { status: "cancelled" } | { status: "error"; message: string }
  >;
  exportPdf?: (suggestedFilename?: string) => Promise<{
    ok: boolean;
    cancelled?: boolean;
    filePath?: string;
    error?: string;
    preflight?: { hasFontResources: boolean; linkCount: number; warning?: string };
  }>;
  armInventoryMicrophone?: () => Promise<boolean>;
  disarmInventoryMicrophone?: () => void;
  onThemeChange?: (callback: (theme: "dark" | "light") => void) => () => void;
  iphoneMirror?: DesktopIphoneMirrorApi;
}

declare global {
  interface Window {
    desktopApi?: DesktopBridgeApi;
    __BETTER_ME_DESKTOP__?: boolean;
  }
}

declare module "mammoth" {
  export interface MammothResult {
    value: string;
    messages: Array<{ type: string; message: string }>;
  }
  export function extractRawText(input: { arrayBuffer: ArrayBuffer }): Promise<MammothResult>;
  export function convertToHtml(input: { arrayBuffer: ArrayBuffer }): Promise<MammothResult>;
}
