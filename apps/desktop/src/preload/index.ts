import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { AgentCompanionCommand, AgentCompanionSnapshot } from "../main/agent-companion-contract.js";

export interface UsbIosDevice {
  name: string;
  serialSuffix?: string;
  productId?: string;
}

export interface HostDeviceMirrorStatus {
  platform: string;
  iphoneMirroringAppInstalled: boolean;
  iphoneMirroringRunning: boolean;
  iphoneMirroringWindowFound: boolean;
  iphoneMirroringBundleId: "com.apple.ScreenContinuity";
  quickTimeInstalled: boolean;
  usbIosDevices: UsbIosDevice[];
  permissions: {
    screenRecording: "granted" | "denied" | "unknown";
    accessibility: "granted" | "denied" | "unknown";
  };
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
  | { type: "key"; key: string; code?: string; text?: string; meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean }
  | { type: "text"; text: string }
  | { type: "action"; action: "home" | "back" | "switcher" | "spotlight" };

export interface DesktopIphoneMirrorApi {
  getStatus: () => Promise<HostDeviceMirrorStatus & {
    helperReady: boolean;
    helperError?: string;
    remoteControlActive: boolean;
    matchedSourceId: string | null;
    sources: DesktopCaptureWindowSource[];
  }>;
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

export interface DesktopApi {
  isElectron: true;
  platform: string;
  versions: {
    node: string;
    chrome: string;
    electron: string;
  };
  getAgentHostInfo: () => Promise<{ endpoint: string; token: string; port: number }>;
  toggleStarPrompterHud: () => Promise<void>;
  syncStarPrompterHud: (payload: unknown) => Promise<boolean>;
  syncAgentCompanion: (snapshot: AgentCompanionSnapshot | null) => Promise<boolean>;
  onAgentCompanionCommand: (callback: (command: AgentCompanionCommand) => void) => () => void;
  notifyJobWatch: () => Promise<void>;
  onJobWatchNotice: (callback: () => void) => () => void;
  authorizeIdentity: (url: string) => Promise<"login" | "link" | "manage" | "failed" | "cancelled">;
  openExternal: (url: string) => Promise<void>;
  createGitWorktree: (commit: string, note: string, origin?: unknown) => Promise<unknown>;
  exportPdf: (suggestedFilename?: string) => Promise<{
    ok: boolean;
    cancelled?: boolean;
    filePath?: string;
    error?: string;
    preflight?: { hasFontResources: boolean; linkCount: number; warning?: string };
  }>;
  armInventoryMicrophone:()=>Promise<boolean>;
  disarmInventoryMicrophone:()=>void;
  onThemeChange: (callback: (theme: "dark" | "light") => void) => () => void;
  iphoneMirror: DesktopIphoneMirrorApi;
}

const desktopApi: DesktopApi = {
  isElectron: true,
  platform: process.platform,
  versions: {
    node: process.versions.node,
    chrome: process.versions.chrome,
    electron: process.versions.electron,
  },
  getAgentHostInfo: () => ipcRenderer.invoke("desktop:get-agent-info"),
  toggleStarPrompterHud: () => ipcRenderer.invoke("desktop:toggle-hud"),
  syncStarPrompterHud: (payload: unknown) => ipcRenderer.invoke("desktop:sync-hud", payload),
  syncAgentCompanion: snapshot => ipcRenderer.invoke("desktop:sync-agent-companion", snapshot),
  onAgentCompanionCommand: callback => {
    const listener = (_event: IpcRendererEvent, command: AgentCompanionCommand) => callback(command);
    ipcRenderer.on("desktop:agent-companion-command", listener);
    return () => ipcRenderer.removeListener("desktop:agent-companion-command", listener);
  },
  notifyJobWatch: () => ipcRenderer.invoke("desktop:notify-job-watch"),
  onJobWatchNotice: callback => { const listener = () => callback(); ipcRenderer.on("desktop:open-job-watch", listener); return () => ipcRenderer.removeListener("desktop:open-job-watch", listener); },
  authorizeIdentity: url => ipcRenderer.invoke("desktop:authorize-identity", url),
  openExternal: (url: string) => ipcRenderer.invoke("desktop:open-external", url),
  createGitWorktree: (commit, note, origin) => ipcRenderer.invoke("desktop:create-git-worktree", commit, note, origin),
  exportPdf: (suggestedFilename?: string) => ipcRenderer.invoke("desktop:export-pdf", suggestedFilename),
  armInventoryMicrophone:()=>ipcRenderer.invoke("inventory:arm-microphone"),
  disarmInventoryMicrophone:()=>ipcRenderer.send("inventory:disarm-microphone"),
  onThemeChange: (callback: (theme: "dark" | "light") => void) => {
    const listener = (_: IpcRendererEvent, theme: "dark" | "light") => callback(theme);
    ipcRenderer.on("desktop:theme-changed", listener);
    return () => ipcRenderer.removeListener("desktop:theme-changed", listener);
  },
  iphoneMirror: {
    getStatus: () => ipcRenderer.invoke("iphone-mirror:get-status"),
    launchMirroringApp: (target) => ipcRenderer.invoke("iphone-mirror:launch", target),
    listCaptureWindows: () => ipcRenderer.invoke("iphone-mirror:list-windows"),
    armDisplayCapture: (sourceId) => ipcRenderer.invoke("iphone-mirror:arm-display-capture", sourceId),
    armUsbVideoCapture: () => ipcRenderer.invoke("iphone-mirror:arm-usb-video-capture"),
    disarmCapture: () => ipcRenderer.send("iphone-mirror:disarm-capture"),
    openPrivacySettings: (pane) => ipcRenderer.invoke("iphone-mirror:open-privacy", pane),
    setRemoteControl: (enabled) => ipcRenderer.invoke("iphone-mirror:set-remote-control", enabled),
    sendControlEvent: (event) => ipcRenderer.invoke("iphone-mirror:send-control-event", event),
  },
};

// Expose via contextBridge safely
contextBridge.exposeInMainWorld("desktopApi", desktopApi);
contextBridge.exposeInMainWorld("__BETTER_ME_DESKTOP__", true);
