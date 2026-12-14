import type { App, BrowserWindow, DesktopCapturer } from "electron";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { existsSync as nodeExistsSync } from "node:fs";
import {
  isDarwinScreenCaptureKitSupported,
  parseSystemProfilerUsbIosDevices,
  type HostDeviceMirrorStatus,
  type MirrorLaunchTarget,
  type MirrorPrivacyPane,
  type UsbIosDevice,
} from "@better-me/agent-host/src/device-mirror/darwin-usb-probe.js";
import {
  buildSanitizedMacEnv,
  createHelperBinaryManager,
  defaultExecFile,
  parseHelperStatusJson,
  type ExecFileOutput,
  type ParsedHelperStatus,
} from "./iphone-mirror-binary.js";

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

export interface DesktopIphoneMirrorStatus extends HostDeviceMirrorStatus {
  helperReady: boolean;
  helperError?: string;
  remoteControlActive: boolean;
  matchedSourceId: string | null;
  sources: DesktopCaptureWindowSource[];
}

export interface IphoneMirrorControllerDeps {
  app: Pick<App, "getPath" | "getAppPath"> & { isPackaged?: boolean };
  desktopCapturer: Pick<DesktopCapturer, "getSources">;
  getWindow: () => BrowserWindow | null;
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  existsSync?: (p: string) => boolean;
  readFile?: (p: string) => Promise<string>;
  execFile?: (file: string, args: readonly string[], timeoutMs: number) => Promise<ExecFileOutput>;
  spawnDaemon?: (binaryPath: string, args: readonly string[]) => ChildProcess;
  precompiledBinaryCandidates?: readonly string[];
  swiftSourceCandidates?: readonly string[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const IPHONE_MIRRORING_APP_PATH = "/System/Applications/iPhone Mirroring.app";
const QUICKTIME_APP_PATH = "/System/Applications/QuickTime Player.app";
const IPHONE_MIRRORING_BUNDLE_ID = "com.apple.ScreenContinuity" as const;

const PRIVACY_URLS: Record<MirrorPrivacyPane, string> = {
  "screen-recording": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};

export function sortAndClassifyCaptureWindows(
  rawSources: ReadonlyArray<{ id: string; name: string }>,
  options?: { excludeSourceId?: string; helperWindowId?: number | null },
): DesktopCaptureWindowSource[] {
  const excludeId = options?.excludeSourceId;
  const helperPrefix =
    typeof options?.helperWindowId === "number" && options.helperWindowId > 0
      ? `window:${options.helperWindowId}:`
      : null;

  const items: Array<DesktopCaptureWindowSource & { exactHelperMatch: boolean; originalIndex: number }> = [];

  for (let i = 0; i < rawSources.length; i += 1) {
    const raw = rawSources[i]!;
    if (!raw || typeof raw.id !== "string" || raw.id === excludeId) continue;
    const trimmedName = typeof raw.name === "string" ? raw.name.trim() : "";
    const exactHelperMatch = Boolean(helperPrefix && raw.id.startsWith(helperPrefix));
    if (!trimmedName && !exactHelperMatch) continue;
    if (/BetterMe/i.test(trimmedName) && !exactHelperMatch) continue;

    const isOnboarding = /欢迎使用|welcome/i.test(trimmedName);
    const isIphoneMirroring =
      !isOnboarding &&
      (exactHelperMatch || /iphone\s*(?:mirroring|镜像)/i.test(trimmedName));
    const isQuickTime =
      !isIphoneMirroring && !isOnboarding && /QuickTime Player|QuickTime\s*播放器/i.test(trimmedName);

    items.push({
      id: raw.id,
      name: trimmedName || "iPhone Mirroring",
      isIphoneMirroring,
      isQuickTime,
      exactHelperMatch,
      originalIndex: i,
    });
  }

  items.sort((a, b) => {
    const rank = (entry: typeof a): number => {
      if (entry.exactHelperMatch) return 0;
      if (entry.isIphoneMirroring) return 1;
      if (entry.isQuickTime) return 2;
      return 3;
    };
    const diff = rank(a) - rank(b);
    return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
  });

  return items.map(({ id, name, isIphoneMirroring, isQuickTime }) => ({
    id,
    name,
    isIphoneMirroring,
    isQuickTime,
  }));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function sanitizeCrop(raw: unknown): MirrorCropInsets | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const c = raw as Record<string, unknown>;
  if (!isFiniteNumber(c.top) || !isFiniteNumber(c.bottom) || !isFiniteNumber(c.left) || !isFiniteNumber(c.right)) {
    return undefined;
  }
  const clamp = (v: number) => Math.min(Math.max(v, 0), 0.45);
  return {
    top: clamp(c.top),
    bottom: clamp(c.bottom),
    left: clamp(c.left),
    right: clamp(c.right),
  };
}

export function validateMirrorControlEvent(input: unknown): MirrorControlEvent | null {
  if (!input || typeof input !== "object") return null;
  const e = input as Record<string, unknown>;
  const type = e.type;

  if (type === "pointerDown" || type === "pointerUp") {
    if (!isFiniteNumber(e.nx) || !isFiniteNumber(e.ny)) return null;
    const button = e.button === "right" ? "right" : e.button === "left" || e.button === undefined ? "left" : null;
    if (!button) return null;
    const crop = sanitizeCrop(e.crop);
    return {
      type,
      nx: Math.min(Math.max(e.nx, 0), 1),
      ny: Math.min(Math.max(e.ny, 0), 1),
      button,
      ...(crop ? { crop } : {}),
    };
  }

  if (type === "pointerMove") {
    if (!isFiniteNumber(e.nx) || !isFiniteNumber(e.ny)) return null;
    const buttons = e.buttons === undefined ? undefined : isFiniteNumber(e.buttons) ? Math.max(0, Math.trunc(e.buttons)) : null;
    if (buttons === null) return null;
    const crop = sanitizeCrop(e.crop);
    return {
      type: "pointerMove",
      nx: Math.min(Math.max(e.nx, 0), 1),
      ny: Math.min(Math.max(e.ny, 0), 1),
      ...(buttons !== undefined ? { buttons } : {}),
      ...(crop ? { crop } : {}),
    };
  }

  if (type === "wheel") {
    if (!isFiniteNumber(e.nx) || !isFiniteNumber(e.ny) || !isFiniteNumber(e.deltaX) || !isFiniteNumber(e.deltaY)) {
      return null;
    }
    const crop = sanitizeCrop(e.crop);
    return {
      type: "wheel",
      nx: Math.min(Math.max(e.nx, 0), 1),
      ny: Math.min(Math.max(e.ny, 0), 1),
      deltaX: Math.min(Math.max(e.deltaX, -2000), 2000),
      deltaY: Math.min(Math.max(e.deltaY, -2000), 2000),
      ...(crop ? { crop } : {}),
    };
  }

  if (type === "key") {
    if (typeof e.key !== "string" || e.key.length === 0 || e.key.length > 64) return null;
    if (e.code !== undefined && (typeof e.code !== "string" || e.code.length > 64)) return null;
    if (e.text !== undefined && (typeof e.text !== "string" || e.text.length > 64)) return null;
    return {
      type: "key",
      key: e.key,
      ...(typeof e.code === "string" ? { code: e.code } : {}),
      ...(typeof e.text === "string" ? { text: e.text } : {}),
      ...(typeof e.meta === "boolean" ? { meta: e.meta } : {}),
      ...(typeof e.ctrl === "boolean" ? { ctrl: e.ctrl } : {}),
      ...(typeof e.alt === "boolean" ? { alt: e.alt } : {}),
      ...(typeof e.shift === "boolean" ? { shift: e.shift } : {}),
    };
  }

  if (type === "text") {
    if (typeof e.text !== "string" || e.text.length === 0 || e.text.length > 4096) return null;
    return { type: "text", text: e.text };
  }

  if (type === "action") {
    if (
      e.action !== "home" &&
      e.action !== "back" &&
      e.action !== "switcher" &&
      e.action !== "spotlight"
    ) {
      return null;
    }
    return { type: "action", action: e.action };
  }

  return null;
}

export function createIphoneMirrorController(deps: IphoneMirrorControllerDeps) {
  const platform = deps.platform ?? process.platform;
  const existsSync = deps.existsSync ?? nodeExistsSync;
  const execFile = deps.execFile ?? defaultExecFile;
  const spawnDaemon =
    deps.spawnDaemon ??
    ((binaryPath: string, args: readonly string[]) =>
      nodeSpawn(binaryPath, [...args], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: buildSanitizedMacEnv(),
      }));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const binaryManager = createHelperBinaryManager(deps);
  let lastHelperWindowId: number | null = null;
  let cachedUsbDevices: UsbIosDevice[] = [];
  let usbCacheUntil = 0;
  let usbProbeInflight: Promise<UsbIosDevice[]> | null = null;

  let daemonProcess: ChildProcess | null = null;
  type ControlResult = { ok: boolean; active: boolean; error?: string };
  let controlGeneration = 0;
  let enableInflight: Promise<ControlResult> | null = null;
  const stopped = { ok: false, active: false, error: "remote_control_stopped" };
  let daemonStdoutBuffer = "";
  let remoteControlActive = false;
  let nextRequestId = 1;
  const pendingDaemonRequests: Array<{
    id: number;
    resolve: (res: { ok: boolean; error?: string; pong?: boolean }) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  const flushPendingDaemonRequests = (errorMsg: string) => {
    while (pendingDaemonRequests.length > 0) {
      const next = pendingDaemonRequests.shift()!;
      clearTimeout(next.timer);
      next.resolve({ ok: false, error: errorMsg });
    }
  };

  const disposeDaemon = () => {
    remoteControlActive = false;
    const proc = daemonProcess;
    daemonProcess = null;
    daemonStdoutBuffer = "";
    flushPendingDaemonRequests("remote_control_stopped");
    if (proc) {
      try { proc.stdin?.end(); } catch { /* ignore */ }
      try {
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill("SIGTERM");
          const forceKill = setTimeout(() => {
            try {
              if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
            } catch { /* ignore */ }
          }, 1500);
          forceKill.unref?.();
        }
      } catch { /* ignore */ }
    }
  };

  const stopRemoteControl = () => {
    // Invalidate outstanding helper checks and handshakes before touching the child.
    controlGeneration++;
    enableInflight = null;
    disposeDaemon();
  };

  const probeUsbProfilerCached = async (): Promise<UsbIosDevice[]> => {
    if (platform !== "darwin") return [];
    if (now() < usbCacheUntil) return cachedUsbDevices.map((d) => ({ ...d }));
    if (usbProbeInflight) return (await usbProbeInflight).map((d) => ({ ...d }));
    usbProbeInflight = (async () => {
      const res = await execFile("system_profiler", ["SPUSBDataType", "-json"], 2400).catch(() => ({
        code: 1, stdout: "", stderr: "",
      }));
      const parsed = res.code === 0 ? parseSystemProfilerUsbIosDevices(res.stdout) : [];
      cachedUsbDevices = parsed;
      usbCacheUntil = now() + 5000;
      return parsed;
    })().finally(() => { usbProbeInflight = null; });
    return (await usbProbeInflight).map((d) => ({ ...d }));
  };

  const listCaptureWindows = async (helperWindowId?: number | null): Promise<DesktopCaptureWindowSource[]> => {
    const win = deps.getWindow();
    let excludeSourceId: string | undefined;
    try {
      if (win && !win.isDestroyed() && typeof win.getMediaSourceId === "function") {
        excludeSourceId = win.getMediaSourceId();
      }
    } catch { excludeSourceId = undefined; }
    try {
      const rawSources = await deps.desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } });
      return sortAndClassifyCaptureWindows(rawSources, { excludeSourceId, helperWindowId: helperWindowId ?? lastHelperWindowId });
    } catch { return []; }
  };

  const getStatus = async (): Promise<DesktopIphoneMirrorStatus> => {
    if (platform !== "darwin") {
      return {
        platform, iphoneMirroringAppInstalled: false, iphoneMirroringRunning: false, iphoneMirroringWindowFound: false,
        iphoneMirroringBundleId: IPHONE_MIRRORING_BUNDLE_ID, quickTimeInstalled: false, usbIosDevices: [],
        permissions: { screenRecording: "unknown", accessibility: "unknown" },
        iosStreamEngine: { screenCaptureKitAvailable: false, helperBinaryReady: false, windowBounds: null },
        android: { adbInstalled: false, scrcpyInstalled: false, scrcpyVersion: null, scrcpyServerPath: null, devices: [] },
        checkedAt: now(), helperReady: false, helperError: "macOS only", remoteControlActive: false, matchedSourceId: null, sources: [],
      };
    }

    const [helperInfo, usbProfilerDevices] = await Promise.all([binaryManager.ensureCompiledHelper(), probeUsbProfilerCached()]);
    let parsedHelper: ParsedHelperStatus | null = null;
    if (helperInfo.binaryPath) {
      const statusRes = await execFile(helperInfo.binaryPath, ["status"], 5000);
      if (statusRes.code === 0) {
        parsedHelper = parseHelperStatusJson(statusRes.stdout);
        if (parsedHelper) lastHelperWindowId = parsedHelper.windowId;
      }
    }

    const sources = await listCaptureWindows(parsedHelper?.windowId ?? lastHelperWindowId);
    const matchedSource = sources.find((s) => s.isIphoneMirroring) ?? null;
    let runningFallback = false;
    if (!parsedHelper) {
      const pgrep = await execFile("pgrep", ["-x", "iPhone Mirroring"], 1500);
      runningFallback = pgrep.code === 0 && pgrep.stdout.trim().length > 0;
    }

    const mergedUsb = [...usbProfilerDevices];
    if (parsedHelper?.usbIosDevices.length) {
      for (const dev of parsedHelper.usbIosDevices) {
        const exists = mergedUsb.some((item) => (dev.serialSuffix && item.serialSuffix === dev.serialSuffix) || item.name === dev.name);
        if (!exists) mergedUsb.push(dev);
      }
    }

    const helperError = helperInfo.error ?? binaryManager.getLastError();
    return {
      platform,
      iphoneMirroringAppInstalled: parsedHelper ? parsedHelper.iphoneMirroringAppInstalled : existsSync(IPHONE_MIRRORING_APP_PATH),
      iphoneMirroringRunning: parsedHelper ? parsedHelper.iphoneMirroringRunning : runningFallback || Boolean(matchedSource),
      iphoneMirroringWindowFound: parsedHelper ? parsedHelper.iphoneMirroringWindowFound : Boolean(matchedSource),
      iphoneMirroringBundleId: IPHONE_MIRRORING_BUNDLE_ID,
      quickTimeInstalled: parsedHelper ? parsedHelper.quickTimeInstalled : existsSync(QUICKTIME_APP_PATH),
      usbIosDevices: mergedUsb,
      permissions: parsedHelper?.permissions ?? { screenRecording: "unknown", accessibility: "unknown" },
      iosStreamEngine: {
        screenCaptureKitAvailable: isDarwinScreenCaptureKitSupported(platform) && Boolean(helperInfo.binaryPath),
        helperBinaryReady: Boolean(helperInfo.binaryPath && parsedHelper),
        windowBounds: parsedHelper?.windowBounds ? { width: parsedHelper.windowBounds.width, height: parsedHelper.windowBounds.height } : null,
      },
      android: { adbInstalled: false, scrcpyInstalled: false, scrcpyVersion: null, scrcpyServerPath: null, devices: [] },
      checkedAt: now(),
      helperReady: Boolean(helperInfo.binaryPath && parsedHelper),
      ...(helperError ? { helperError } : {}),
      remoteControlActive: Boolean(remoteControlActive && daemonProcess && daemonProcess.exitCode === null),
      matchedSourceId: matchedSource?.id ?? null,
      sources,
    };
  };

  const launchMirroringApp = async (target: MirrorLaunchTarget = "iphone-mirroring"): Promise<{ ok: boolean; matchedSourceId: string | null; error?: string }> => {
    if (target !== "iphone-mirroring" && target !== "quicktime") return { ok: false, matchedSourceId: null, error: "invalid_launch_target" };
    if (platform !== "darwin") return { ok: false, matchedSourceId: null, error: "macOS only" };

    if (target === "quicktime") {
      if (!existsSync(QUICKTIME_APP_PATH)) return { ok: false, matchedSourceId: null, error: "QuickTime Player is not installed." };
      const res = await execFile("open", ["-a", "QuickTime Player"], 2500);
      if (res.code !== 0) return { ok: false, matchedSourceId: null, error: res.stderr.trim() || "Failed to launch QuickTime Player." };
      for (let i = 0; i < 6; i += 1) {
        await sleep(150);
        const qt = (await listCaptureWindows()).find((s) => s.isQuickTime);
        if (qt) return { ok: true, matchedSourceId: qt.id };
      }
      return { ok: true, matchedSourceId: (await listCaptureWindows()).find((s) => s.isQuickTime)?.id ?? null };
    }

    if (!existsSync(IPHONE_MIRRORING_APP_PATH)) return { ok: false, matchedSourceId: null, error: "iPhone Mirroring.app is not installed on this Mac." };
    const helperInfo = await binaryManager.ensureCompiledHelper();
    if (helperInfo.binaryPath) {
      const launchRes = await execFile(helperInfo.binaryPath, ["launch"], 4000);
      if (launchRes.code === 0) {
        const parsed = parseHelperStatusJson(launchRes.stdout);
        if (parsed) lastHelperWindowId = parsed.windowId;
      }
    } else {
      const openRes = await execFile("open", ["-g", "-b", IPHONE_MIRRORING_BUNDLE_ID], 2500);
      if (openRes.code !== 0) return { ok: false, matchedSourceId: null, error: openRes.stderr.trim() || "Failed to launch iPhone Mirroring." };
      await sleep(450);
    }

    const matched = (await listCaptureWindows(lastHelperWindowId)).find((s) => s.isIphoneMirroring) ?? null;
    return { ok: true, matchedSourceId: matched?.id ?? null };
  };

  const openPrivacySettings = async (pane: MirrorPrivacyPane): Promise<{ ok: boolean; error?: string }> => {
    if (pane !== "screen-recording" && pane !== "accessibility") return { ok: false, error: "invalid_privacy_pane" };
    if (platform !== "darwin") return { ok: false, error: "macOS only" };
    const helperInfo = await binaryManager.ensureCompiledHelper();
    if (helperInfo.binaryPath) {
      const res = await execFile(helperInfo.binaryPath, ["request-permission", pane], 3000);
      if (res.code === 0) return { ok: true };
    }
    const res = await execFile("open", [PRIVACY_URLS[pane]], 2500);
    return res.code === 0 ? { ok: true } : { ok: false, error: res.stderr.trim() || "Failed to open System Settings." };
  };

  const sendRawDaemonCommand = (payload: Record<string, unknown>, timeoutMs = 1500): Promise<{ ok: boolean; error?: string; pong?: boolean }> => {
    const proc = daemonProcess;
    if (!proc || !proc.stdin || proc.stdin.destroyed || proc.exitCode !== null || proc.signalCode !== null) {
      return Promise.resolve({ ok: false, error: "daemon_not_running" });
    }
    if (pendingDaemonRequests.length >= 64 && payload.type === "pointerMove") {
      return Promise.resolve({ ok: false, error: "throttled" });
    }
    const id = nextRequestId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = pendingDaemonRequests.findIndex((entry) => entry.id === id);
        if (idx >= 0) pendingDaemonRequests.splice(idx, 1);
        resolve({ ok: false, error: "daemon_timeout" });
      }, timeoutMs);
      pendingDaemonRequests.push({ id, resolve, timer });
      try {
        proc.stdin!.write(JSON.stringify({ ...payload, id }) + "\n");
      } catch {
        const idx = pendingDaemonRequests.findIndex((entry) => entry.id === id);
        if (idx >= 0) pendingDaemonRequests.splice(idx, 1);
        clearTimeout(timer);
        resolve({ ok: false, error: "daemon_write_failed" });
      }
    });
  };

  const ensureDaemonStarted = async (binaryPath: string, generation: number): Promise<{ ok: boolean; error?: string }> => {
    if (daemonProcess && daemonProcess.exitCode === null && daemonProcess.signalCode === null) {
      const ping = await sendRawDaemonCommand({ type: "ping" }, 1200);
      if (generation !== controlGeneration) return stopped;
      if (ping.ok && ping.pong) return { ok: true };
      disposeDaemon();
    }
    if (generation !== controlGeneration) return stopped;
    const child = spawnDaemon(binaryPath, ["control-daemon", "--single-window"]);
    child.stderr?.resume();
    daemonProcess = child;
    daemonStdoutBuffer = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (child !== daemonProcess) return;
      daemonStdoutBuffer += chunk;
      let newlineIdx = daemonStdoutBuffer.indexOf("\n");
      while (newlineIdx >= 0) {
        const line = daemonStdoutBuffer.slice(0, newlineIdx).trim();
        daemonStdoutBuffer = daemonStdoutBuffer.slice(newlineIdx + 1);
        newlineIdx = daemonStdoutBuffer.indexOf("\n");
        if (!line) continue;
        let parsed: { id?: unknown; ok?: unknown; error?: unknown; pong?: unknown } | null = null;
        try {
          parsed = JSON.parse(line) as { id?: unknown; ok?: unknown; error?: unknown; pong?: unknown };
        } catch {
          parsed = null;
        }
        let pending: (typeof pendingDaemonRequests)[number] | undefined;
        if (parsed && typeof parsed.id === "number") {
          const idx = pendingDaemonRequests.findIndex((item) => item.id === parsed.id);
          if (idx < 0) continue;
          pending = pendingDaemonRequests.splice(idx, 1)[0];
        } else {
          pending = pendingDaemonRequests.shift();
        }
        if (!pending) continue;
        clearTimeout(pending.timer);
        pending.resolve(
          parsed
            ? {
                ok: Boolean(parsed.ok),
                ...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
                ...(typeof parsed.pong === "boolean" ? { pong: parsed.pong } : {}),
              }
            : { ok: false, error: "invalid_daemon_response" },
        );
      }
    });
    child.on("error", () => {
      if (daemonProcess === child) { daemonProcess = null; remoteControlActive = false; flushPendingDaemonRequests("daemon_process_error"); }
    });
    child.on("exit", () => {
      if (daemonProcess === child) { daemonProcess = null; remoteControlActive = false; flushPendingDaemonRequests("daemon_exited"); }
    });
    const ping = await sendRawDaemonCommand({ type: "ping" }, 2000);
    if (generation !== controlGeneration || child !== daemonProcess) return stopped;
    if (!ping.ok || !ping.pong) {
      disposeDaemon();
      return { ok: false, error: ping.error ?? "daemon_handshake_failed" };
    }
    return { ok: true };
  };

  const enableRemoteControl = async (generation: number): Promise<ControlResult> => {
    const helperInfo = await binaryManager.ensureCompiledHelper();
    if (generation !== controlGeneration) return stopped;
    if (!helperInfo.binaryPath) {
      stopRemoteControl();
      return { ok: false, active: false, error: helperInfo.error ?? "helper_unavailable" };
    }
    const statusRes = await execFile(helperInfo.binaryPath, ["status"], 2500).catch(() => null);
    if (generation !== controlGeneration) return stopped;
    // A daemon ping confirms process health only. Require a current permission check even on re-enable.
    const parsed = statusRes?.code === 0 ? parseHelperStatusJson(statusRes.stdout) : null;
    if (parsed?.permissions.accessibility !== "granted") {
      stopRemoteControl();
      return { ok: false, active: false, error: parsed ? "accessibility_denied" : "helper_unavailable" };
    }
    const started = await ensureDaemonStarted(helperInfo.binaryPath, generation);
    if (generation !== controlGeneration) return stopped;
    if (!started.ok) return { ok: false, active: false, error: started.error ?? "daemon_start_failed" };
    if (!daemonProcess) return stopped;
    remoteControlActive = true;
    return { ok: true, active: true };
  };

  const setRemoteControl = async (enabled: boolean): Promise<ControlResult> => {
    if (typeof enabled !== "boolean") return { ok: false, active: false, error: "invalid_argument" };
    if (!enabled) { stopRemoteControl(); return { ok: true, active: false }; }
    if (platform !== "darwin") return { ok: false, active: false, error: "macOS only" };
    if (enableInflight) return enableInflight;
    const generation = ++controlGeneration;
    enableInflight = enableRemoteControl(generation).finally(() => {
      if (generation === controlGeneration) enableInflight = null;
    });
    return enableInflight;
  };

  const sendControlEvent = async (rawEvent: unknown): Promise<{ ok: boolean; error?: string }> => {
    const validated = validateMirrorControlEvent(rawEvent);
    if (!validated) return { ok: false, error: "invalid_control_event" };
    if (!remoteControlActive || !daemonProcess || daemonProcess.exitCode !== null) return { ok: false, error: "remote_control_inactive" };
    const res = await sendRawDaemonCommand(validated as unknown as Record<string, unknown>, 1500);
    return { ok: res.ok, ...(res.error ? { error: res.error } : {}) };
  };

  return {
    getStatus,
    launchMirroringApp,
    listCaptureWindows: () => listCaptureWindows(),
    openPrivacySettings,
    setRemoteControl,
    sendControlEvent,
    stopRemoteControl,
  };
}
