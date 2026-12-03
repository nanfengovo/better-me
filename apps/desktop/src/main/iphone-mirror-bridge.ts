import type {
  App,
  BrowserWindow,
  DesktopCapturer,
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
} from "electron";
import { execFile as nodeExecFile, spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync as nodeExistsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isDarwinScreenCaptureKitSupported,
  parseSystemProfilerUsbIosDevices,
  type HostDeviceMirrorStatus,
  type MirrorLaunchTarget,
  type MirrorPermissionState,
  type MirrorPrivacyPane,
  type UsbIosDevice,
} from "@better-me/agent-host/src/device-mirror/index.js";

export type { HostDeviceMirrorStatus, MirrorLaunchTarget, MirrorPermissionState, MirrorPrivacyPane, UsbIosDevice };

export interface MirrorPermitFrame {
  window: boolean;
  mainFrame: boolean;
  url?: string;
  origin?: string;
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

export interface DesktopIphoneMirrorStatus extends HostDeviceMirrorStatus {
  helperReady: boolean;
  helperError?: string;
  remoteControlActive: boolean;
  matchedSourceId: string | null;
  sources: DesktopCaptureWindowSource[];
}

const VALID_WINDOW_SOURCE_ID_RE = /^window:[\w:-]{1,64}$/;
const IPHONE_MIRRORING_APP_PATH = "/System/Applications/iPhone Mirroring.app";
const QUICKTIME_APP_PATH = "/System/Applications/QuickTime Player.app";
const IPHONE_MIRRORING_BUNDLE_ID = "com.apple.ScreenContinuity" as const;

const PRIVACY_URLS: Record<MirrorPrivacyPane, string> = {
  "screen-recording": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};

/**
 * Transient, one-shot loopback mainFrame permit for zero-picker window capture
 * and USB iOS video capture. Mirrors InventoryMicPermit's security invariants.
 */
export class PhoneMirrorPermit {
  private displayUntil = 0;
  private armedSourceId: string | null = null;
  private usbVideoUntil = 0;

  constructor(
    private readonly workspace: string,
    private readonly now: () => number = Date.now,
  ) {}

  private trusted(frame: MirrorPermitFrame): boolean {
    try {
      const site = new URL(this.workspace);
      const url = new URL(frame.url ?? "");
      return (
        frame.window &&
        frame.mainFrame &&
        (site.protocol === "http:" || site.protocol === "https:") &&
        (site.hostname === "127.0.0.1" || site.hostname === "[::1]" || site.hostname === "localhost") &&
        url.origin === site.origin &&
        frame.origin === site.origin &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }

  armDisplayCapture(frame: MirrorPermitFrame, sourceId: string): boolean {
    if (typeof sourceId !== "string" || !VALID_WINDOW_SOURCE_ID_RE.test(sourceId)) {
      return false;
    }
    if (!this.trusted(frame)) return false;
    this.armedSourceId = sourceId;
    this.displayUntil = this.now() + 15_000;
    return true;
  }

  consumeDisplayCapture(frame: MirrorPermitFrame): string | null {
    const active = this.displayUntil > this.now() && this.armedSourceId !== null && this.trusted(frame);
    const sourceId = active ? this.armedSourceId : null;
    if (active || this.displayUntil <= this.now()) {
      this.displayUntil = 0;
      this.armedSourceId = null;
    }
    return sourceId;
  }

  armUsbVideoCapture(frame: MirrorPermitFrame): boolean {
    if (!this.trusted(frame)) return false;
    this.usbVideoUntil = this.now() + 15_000;
    return true;
  }

  allowVideoCapture(frame: MirrorPermitFrame, types: readonly string[]): boolean {
    return (
      this.usbVideoUntil > this.now() &&
      this.trusted(frame) &&
      types.length === 1 &&
      types[0] === "video"
    );
  }

  requestVideoCapture(frame: MirrorPermitFrame, types: readonly string[]): boolean {
    if (!this.allowVideoCapture(frame, types)) return false;
    this.usbVideoUntil = 0;
    return true;
  }

  disarmAll(): void {
    this.displayUntil = 0;
    this.armedSourceId = null;
    this.usbVideoUntil = 0;
  }
}

export function resolveDefaultSwiftCandidates(options: {
  dirname?: string;
  resourcesPath?: string;
  appPath?: string;
}): string[] {
  const candidates: string[] = [];
  if (options.resourcesPath) {
    candidates.push(
      path.join(options.resourcesPath, "app.asar.unpacked", "src/native/iphone-mirror-helper.swift"),
      path.join(options.resourcesPath, "src/native/iphone-mirror-helper.swift"),
    );
  }
  if (options.appPath) {
    candidates.push(path.join(options.appPath, "src/native/iphone-mirror-helper.swift"));
  }
  if (options.dirname) {
    candidates.push(
      path.resolve(options.dirname, "../../src/native/iphone-mirror-helper.swift"),
      path.resolve(options.dirname, "../native/iphone-mirror-helper.swift"),
    );
  }
  return [...new Set(candidates)];
}

const windowPermits = new WeakMap<BrowserWindow, PhoneMirrorPermit>();

export function getWindowPhoneMirrorPermit(win: BrowserWindow | null | undefined): PhoneMirrorPermit | undefined {
  return win ? windowPermits.get(win) : undefined;
}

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

export function installIphoneMirrorWindowSession(
  win: BrowserWindow,
  workspaceUrl: string,
  deps: {
    desktopCapturer: Pick<DesktopCapturer, "getSources">;
    now?: () => number;
    onDisarmOrClose?: () => void;
  },
): PhoneMirrorPermit {
  const permit = new PhoneMirrorPermit(workspaceUrl, deps.now);
  windowPermits.set(win, permit);

  const wc = win.webContents;
  wc.on("did-start-navigation", () => {
    permit.disarmAll();
    deps.onDisarmOrClose?.();
  });
  win.on("blur", () => {
    permit.disarmAll();
  });
  win.on("closed", () => {
    permit.disarmAll();
    deps.onDisarmOrClose?.();
  });

  wc.session.setDisplayMediaRequestHandler((request, callback) => {
    const safeDeny = () => {
      try {
        callback(null);
      } catch {
        // Frame may have been destroyed before callback ran.
      }
    };

    if (!request.videoRequested || win.isDestroyed()) {
      safeDeny();
      return;
    }

    const reqFrame = request.frame;
    const frameInfo: MirrorPermitFrame = {
      window: !win.isDestroyed() && Boolean(reqFrame) && reqFrame === wc.mainFrame,
      mainFrame: Boolean(reqFrame) && reqFrame === wc.mainFrame,
      url: reqFrame?.url,
      origin: (request.securityOrigin || reqFrame?.origin || "").replace(/\/$/, ""),
    };

    const targetSourceId = permit.consumeDisplayCapture(frameInfo);
    if (!targetSourceId) {
      safeDeny();
      return;
    }

    void deps.desktopCapturer
      .getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        if (win.isDestroyed()) {
          safeDeny();
          return;
        }
        const matched = sources.find((source) => source.id === targetSourceId);
        if (!matched) {
          safeDeny();
          return;
        }
        try {
          callback({ video: matched });
        } catch {
          // Frame destroyed before stream attach completed.
        }
      })
      .catch(() => {
        safeDeny();
      });
  });

  return permit;
}

export interface ExecFileOutput {
  code: number;
  stdout: string;
  stderr: string;
}

export interface IphoneMirrorControllerDeps {
  app: Pick<App, "getPath" | "getAppPath">;
  desktopCapturer: Pick<DesktopCapturer, "getSources">;
  getWindow: () => BrowserWindow | null;
  platform?: NodeJS.Platform;
  existsSync?: (p: string) => boolean;
  readFile?: (p: string) => Promise<string>;
  execFile?: (file: string, args: readonly string[], timeoutMs: number) => Promise<ExecFileOutput>;
  spawnDaemon?: (binaryPath: string, args: readonly string[]) => ChildProcess;
  swiftSourceCandidates?: readonly string[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function buildSanitizedMacEnv(): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: os.homedir(),
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
  };
}

function defaultExecFile(file: string, args: readonly string[], timeoutMs: number): Promise<ExecFileOutput> {
  return new Promise((resolve) => {
    nodeExecFile(
      file,
      [...args],
      {
        timeout: Math.min(Math.max(200, timeoutMs), 25_000),
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: buildSanitizedMacEnv(),
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
          return;
        }
        const rawCode = (error as NodeJS.ErrnoException & { code?: number | string }).code;
        resolve({
          code: typeof rawCode === "number" ? rawCode : 1,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? error.message ?? ""),
        });
      },
    );
  });
}

interface ParsedHelperStatus {
  iphoneMirroringAppInstalled: boolean;
  iphoneMirroringRunning: boolean;
  iphoneMirroringWindowFound: boolean;
  quickTimeInstalled: boolean;
  usbIosDevices: UsbIosDevice[];
  permissions: {
    screenRecording: MirrorPermissionState;
    accessibility: MirrorPermissionState;
  };
  windowId: number | null;
  windowBounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
}

function parseHelperStatusJson(stdout: string): ParsedHelperStatus | null {
  try {
    const raw = JSON.parse(stdout) as Record<string, unknown>;
    const perms = (raw.permissions ?? {}) as Record<string, unknown>;
    const win = (raw.window ?? null) as Record<string, unknown> | null;
    const normPerm = (v: unknown): MirrorPermissionState =>
      v === "granted" || v === "denied" || v === "unknown" ? v : "unknown";
    const usb: UsbIosDevice[] = [];
    if (Array.isArray(raw.usbIosDevices)) {
      for (const item of raw.usbIosDevices) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.name === "string" && rec.name.trim()) {
          usb.push({
            name: rec.name.trim(),
            ...(typeof rec.serialSuffix === "string" && rec.serialSuffix ? { serialSuffix: rec.serialSuffix.slice(-4) } : {}),
          });
        }
      }
    }
    let windowBounds: ParsedHelperStatus["windowBounds"] = null;
    if (
      win &&
      typeof win.width === "number" &&
      typeof win.height === "number" &&
      Number.isFinite(win.width) &&
      Number.isFinite(win.height) &&
      win.height > win.width * 1.35
    ) {
      // Preserve negative multi-monitor coordinates cleanly (never clamp x/y to >= 0).
      windowBounds = {
        x: typeof win.x === "number" && Number.isFinite(win.x) ? win.x : 0,
        y: typeof win.y === "number" && Number.isFinite(win.y) ? win.y : 0,
        width: win.width,
        height: win.height,
      };
    }
    return {
      iphoneMirroringAppInstalled: Boolean(raw.iphoneMirroringAppInstalled),
      iphoneMirroringRunning: Boolean(raw.iphoneMirroringRunning),
      iphoneMirroringWindowFound: Boolean(raw.iphoneMirroringWindowFound && (windowBounds !== null || win === null)),
      quickTimeInstalled: Boolean(raw.quickTimeInstalled),
      usbIosDevices: usb,
      permissions: {
        screenRecording: normPerm(perms.screenRecording),
        accessibility: normPerm(perms.accessibility),
      },
      windowId: win && typeof win.windowId === "number" && windowBounds !== null ? win.windowId : null,
      windowBounds,
    };
  } catch {
    return null;
  }
}

export function createIphoneMirrorController(deps: IphoneMirrorControllerDeps) {
  const platform = deps.platform ?? process.platform;
  const existsSync = deps.existsSync ?? nodeExistsSync;
  const readFile = deps.readFile ?? ((p: string) => fs.readFile(p, "utf8"));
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

  let compiledBinaryPath: string | null = null;
  let compilePromise: Promise<{ binaryPath: string | null; error?: string }> | null = null;
  let lastHelperError: string | undefined;
  let lastHelperWindowId: number | null = null;

  let cachedUsbDevices: UsbIosDevice[] = [];
  let usbCacheUntil = 0;
  let usbProbeInflight: Promise<UsbIosDevice[]> | null = null;

  let daemonProcess: ChildProcess | null = null;
  let daemonStdoutBuffer = "";
  let remoteControlActive = false;
  const pendingDaemonRequests: Array<{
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

  const stopRemoteControl = () => {
    remoteControlActive = false;
    const proc = daemonProcess;
    daemonProcess = null;
    daemonStdoutBuffer = "";
    flushPendingDaemonRequests("remote_control_stopped");
    if (proc) {
      try {
        proc.stdin?.end();
      } catch {
        // Ignore pipe close errors.
      }
      try {
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill("SIGTERM");
        }
      } catch {
        // Ignore kill errors.
      }
    }
  };

  const resolveSwiftCandidates = (): string[] => {
    if (deps.swiftSourceCandidates) return [...deps.swiftSourceCandidates];
    let appPath: string | undefined;
    try {
      appPath = deps.app.getAppPath() || undefined;
    } catch {
      appPath = undefined;
    }
    return resolveDefaultSwiftCandidates({
      dirname: typeof __dirname === "string" ? __dirname : undefined,
      resourcesPath: typeof process.resourcesPath === "string" ? process.resourcesPath : undefined,
      appPath,
    });
  };

  const ensureHelperBinary = async (): Promise<{ binaryPath: string | null; error?: string }> => {
    if (platform !== "darwin") {
      return { binaryPath: null, error: "macOS only" };
    }
    if (compiledBinaryPath && existsSync(compiledBinaryPath)) {
      return { binaryPath: compiledBinaryPath };
    }
    if (compilePromise) return compilePromise;

    compilePromise = (async () => {
      let swiftSource: string | null = null;
      for (const candidate of resolveSwiftCandidates()) {
        try {
          swiftSource = await readFile(candidate);
          if (swiftSource.trim().length > 0) break;
        } catch {
          // Try next candidate path.
        }
      }
      if (!swiftSource) {
        lastHelperError = "Native Swift helper source not found.";
        return { binaryPath: null, error: lastHelperError };
      }

      const hash = createHash("sha256").update(swiftSource).digest("hex").slice(0, 16);
      const cacheDir = path.join(deps.app.getPath("userData"), "native-helper");
      await fs.mkdir(cacheDir, { recursive: true, mode: 0o700 });

      const hashedBin = path.join(cacheDir, `iphone-mirror-helper-${hash}`);
      const canonicalBin = path.join(cacheDir, "iphone-mirror-helper");

      if (existsSync(hashedBin)) {
        compiledBinaryPath = hashedBin;
        lastHelperError = undefined;
        await fs.copyFile(hashedBin, canonicalBin).then(() => fs.chmod(canonicalBin, 0o700)).catch(() => {});
        return { binaryPath: hashedBin };
      }

      const tmpSwift = path.join(cacheDir, `iphone-mirror-helper-${hash}-${process.pid}.swift`);
      const tmpBin = path.join(cacheDir, `iphone-mirror-helper-${hash}-${process.pid}.tmp`);

      try {
        await fs.writeFile(tmpSwift, swiftSource, { encoding: "utf8", mode: 0o600 });
        const res = await execFile("/usr/bin/swiftc", ["-O", tmpSwift, "-o", tmpBin], 25_000);
        if (res.code !== 0 || !existsSync(tmpBin)) {
          lastHelperError = (res.stderr || res.stdout || "swiftc failed").trim().slice(0, 400);
          return { binaryPath: null, error: lastHelperError };
        }
        await fs.chmod(tmpBin, 0o700);
        await fs.rename(tmpBin, hashedBin);
        await fs.copyFile(hashedBin, canonicalBin).then(() => fs.chmod(canonicalBin, 0o700)).catch(() => {});
        compiledBinaryPath = hashedBin;
        lastHelperError = undefined;
        return { binaryPath: hashedBin };
      } catch (error) {
        lastHelperError = error instanceof Error ? error.message : "Failed to compile native helper.";
        return { binaryPath: null, error: lastHelperError };
      } finally {
        await fs.rm(tmpSwift, { force: true }).catch(() => {});
        await fs.rm(tmpBin, { force: true }).catch(() => {});
      }
    })().finally(() => {
      compilePromise = null;
    });

    return compilePromise;
  };

  const probeUsbProfilerCached = async (): Promise<UsbIosDevice[]> => {
    if (platform !== "darwin") return [];
    if (now() < usbCacheUntil) return cachedUsbDevices.map((d) => ({ ...d }));
    if (usbProbeInflight) {
      const shared = await usbProbeInflight;
      return shared.map((d) => ({ ...d }));
    }
    usbProbeInflight = (async () => {
      const res = await execFile("system_profiler", ["SPUSBDataType", "-json"], 2400).catch(() => ({
        code: 1,
        stdout: "",
        stderr: "",
      }));
      const parsed = res.code === 0 ? parseSystemProfilerUsbIosDevices(res.stdout) : [];
      cachedUsbDevices = parsed;
      usbCacheUntil = now() + 5000;
      return parsed;
    })().finally(() => {
      usbProbeInflight = null;
    });
    const resolved = await usbProbeInflight;
    return resolved.map((d) => ({ ...d }));
  };

  const listCaptureWindows = async (helperWindowId?: number | null): Promise<DesktopCaptureWindowSource[]> => {
    const win = deps.getWindow();
    let excludeSourceId: string | undefined;
    try {
      if (win && !win.isDestroyed() && typeof win.getMediaSourceId === "function") {
        excludeSourceId = win.getMediaSourceId();
      }
    } catch {
      excludeSourceId = undefined;
    }

    try {
      const rawSources = await deps.desktopCapturer.getSources({
        types: ["window"],
        thumbnailSize: { width: 0, height: 0 },
      });
      return sortAndClassifyCaptureWindows(rawSources, {
        excludeSourceId,
        helperWindowId: helperWindowId ?? lastHelperWindowId,
      });
    } catch {
      return [];
    }
  };

  const getStatus = async (): Promise<DesktopIphoneMirrorStatus> => {
    if (platform !== "darwin") {
      return {
        platform,
        iphoneMirroringAppInstalled: false,
        iphoneMirroringRunning: false,
        iphoneMirroringWindowFound: false,
        iphoneMirroringBundleId: IPHONE_MIRRORING_BUNDLE_ID,
        quickTimeInstalled: false,
        usbIosDevices: [],
        permissions: { screenRecording: "unknown", accessibility: "unknown" },
        iosStreamEngine: {
          screenCaptureKitAvailable: false,
          helperBinaryReady: false,
          windowBounds: null,
        },
        android: {
          adbInstalled: false,
          scrcpyInstalled: false,
          scrcpyVersion: null,
          scrcpyServerPath: null,
          devices: [],
        },
        checkedAt: now(),
        helperReady: false,
        helperError: "macOS only",
        remoteControlActive: false,
        matchedSourceId: null,
        sources: [],
      };
    }

    const [helperInfo, usbProfilerDevices] = await Promise.all([
      ensureHelperBinary(),
      probeUsbProfilerCached(),
    ]);

    let parsedHelper: ParsedHelperStatus | null = null;
    if (helperInfo.binaryPath) {
      const statusRes = await execFile(helperInfo.binaryPath, ["status"], 5000);
      if (statusRes.code === 0) {
        parsedHelper = parseHelperStatusJson(statusRes.stdout);
        if (parsedHelper) {
          lastHelperWindowId = parsedHelper.windowId;
        }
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
        const exists = mergedUsb.some(
          (item) =>
            (dev.serialSuffix && item.serialSuffix === dev.serialSuffix) || item.name === dev.name,
        );
        if (!exists) mergedUsb.push(dev);
      }
    }

    const appInstalled = parsedHelper
      ? parsedHelper.iphoneMirroringAppInstalled
      : existsSync(IPHONE_MIRRORING_APP_PATH);
    const qtInstalled = parsedHelper
      ? parsedHelper.quickTimeInstalled
      : existsSync(QUICKTIME_APP_PATH);

    return {
      platform,
      iphoneMirroringAppInstalled: appInstalled,
      iphoneMirroringRunning: parsedHelper ? parsedHelper.iphoneMirroringRunning : runningFallback || Boolean(matchedSource),
      iphoneMirroringWindowFound: parsedHelper ? parsedHelper.iphoneMirroringWindowFound : Boolean(matchedSource),
      iphoneMirroringBundleId: IPHONE_MIRRORING_BUNDLE_ID,
      quickTimeInstalled: qtInstalled,
      usbIosDevices: mergedUsb,
      permissions: parsedHelper?.permissions ?? {
        screenRecording: "unknown",
        accessibility: "unknown",
      },
      iosStreamEngine: {
        screenCaptureKitAvailable:
          isDarwinScreenCaptureKitSupported(platform) && Boolean(helperInfo.binaryPath),
        helperBinaryReady: Boolean(helperInfo.binaryPath && parsedHelper),
        windowBounds: parsedHelper?.windowBounds
          ? { width: parsedHelper.windowBounds.width, height: parsedHelper.windowBounds.height }
          : null,
      },
      android: {
        adbInstalled: false,
        scrcpyInstalled: false,
        scrcpyVersion: null,
        scrcpyServerPath: null,
        devices: [],
      },
      checkedAt: now(),
      helperReady: Boolean(helperInfo.binaryPath && parsedHelper),
      ...(helperInfo.error || lastHelperError ? { helperError: helperInfo.error ?? lastHelperError } : {}),
      remoteControlActive: Boolean(remoteControlActive && daemonProcess && daemonProcess.exitCode === null),
      matchedSourceId: matchedSource?.id ?? null,
      sources,
    };
  };

  const launchMirroringApp = async (
    target: MirrorLaunchTarget = "iphone-mirroring",
  ): Promise<{ ok: boolean; matchedSourceId: string | null; error?: string }> => {
    if (target !== "iphone-mirroring" && target !== "quicktime") {
      return { ok: false, matchedSourceId: null, error: "invalid_launch_target" };
    }
    if (platform !== "darwin") {
      return { ok: false, matchedSourceId: null, error: "macOS only" };
    }

    if (target === "quicktime") {
      if (!existsSync(QUICKTIME_APP_PATH)) {
        return { ok: false, matchedSourceId: null, error: "QuickTime Player is not installed." };
      }
      const res = await execFile("open", ["-a", "QuickTime Player"], 2500);
      if (res.code !== 0) {
        return { ok: false, matchedSourceId: null, error: res.stderr.trim() || "Failed to launch QuickTime Player." };
      }
      for (let i = 0; i < 6; i += 1) {
        await sleep(150);
        const sources = await listCaptureWindows();
        const qt = sources.find((s) => s.isQuickTime);
        if (qt) return { ok: true, matchedSourceId: qt.id };
      }
      const sources = await listCaptureWindows();
      return { ok: true, matchedSourceId: sources.find((s) => s.isQuickTime)?.id ?? null };
    }

    if (!existsSync(IPHONE_MIRRORING_APP_PATH)) {
      return { ok: false, matchedSourceId: null, error: "iPhone Mirroring.app is not installed on this Mac." };
    }

    const helperInfo = await ensureHelperBinary();
    if (helperInfo.binaryPath) {
      const launchRes = await execFile(helperInfo.binaryPath, ["launch"], 4000);
      if (launchRes.code === 0) {
        const parsed = parseHelperStatusJson(launchRes.stdout);
        if (parsed) lastHelperWindowId = parsed.windowId;
      }
    } else {
      const openRes = await execFile("open", ["-b", IPHONE_MIRRORING_BUNDLE_ID], 2500);
      if (openRes.code !== 0) {
        return { ok: false, matchedSourceId: null, error: openRes.stderr.trim() || "Failed to launch iPhone Mirroring." };
      }
      await sleep(450);
    }

    const sources = await listCaptureWindows(lastHelperWindowId);
    const matched = sources.find((s) => s.isIphoneMirroring) ?? null;
    return {
      ok: true,
      matchedSourceId: matched?.id ?? null,
    };
  };

  const openPrivacySettings = async (
    pane: MirrorPrivacyPane,
  ): Promise<{ ok: boolean; error?: string }> => {
    if (pane !== "screen-recording" && pane !== "accessibility") {
      return { ok: false, error: "invalid_privacy_pane" };
    }
    if (platform !== "darwin") {
      return { ok: false, error: "macOS only" };
    }

    const helperInfo = await ensureHelperBinary();
    if (helperInfo.binaryPath) {
      const res = await execFile(helperInfo.binaryPath, ["request-permission", pane], 3000);
      if (res.code === 0) return { ok: true };
    }

    const res = await execFile("open", [PRIVACY_URLS[pane]], 2500);
    if (res.code !== 0) {
      return { ok: false, error: res.stderr.trim() || "Failed to open System Settings." };
    }
    return { ok: true };
  };

  const sendRawDaemonCommand = (
    payload: Record<string, unknown>,
    timeoutMs = 1500,
  ): Promise<{ ok: boolean; error?: string; pong?: boolean }> => {
    const proc = daemonProcess;
    if (!proc || !proc.stdin || proc.stdin.destroyed || proc.exitCode !== null || proc.signalCode !== null) {
      return Promise.resolve({ ok: false, error: "daemon_not_running" });
    }
    if (pendingDaemonRequests.length >= 64 && payload.type === "pointerMove") {
      return Promise.resolve({ ok: false, error: "throttled" });
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = pendingDaemonRequests.findIndex((entry) => entry.timer === timer);
        if (idx >= 0) pendingDaemonRequests.splice(idx, 1);
        resolve({ ok: false, error: "daemon_timeout" });
      }, timeoutMs);

      pendingDaemonRequests.push({ resolve, timer });
      try {
        proc.stdin!.write(JSON.stringify(payload) + "\n");
      } catch {
        const idx = pendingDaemonRequests.findIndex((entry) => entry.timer === timer);
        if (idx >= 0) pendingDaemonRequests.splice(idx, 1);
        clearTimeout(timer);
        resolve({ ok: false, error: "daemon_write_failed" });
      }
    });
  };

  const ensureDaemonStarted = async (binaryPath: string): Promise<{ ok: boolean; error?: string }> => {
    if (daemonProcess && daemonProcess.exitCode === null && daemonProcess.signalCode === null) {
      const ping = await sendRawDaemonCommand({ type: "ping" }, 1200);
      if (ping.ok && ping.pong) return { ok: true };
      stopRemoteControl();
    }

    const child = spawnDaemon(binaryPath, ["control-daemon"]);
    daemonProcess = child;
    daemonStdoutBuffer = "";

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      daemonStdoutBuffer += chunk;
      let newlineIdx = daemonStdoutBuffer.indexOf("\n");
      while (newlineIdx >= 0) {
        const line = daemonStdoutBuffer.slice(0, newlineIdx).trim();
        daemonStdoutBuffer = daemonStdoutBuffer.slice(newlineIdx + 1);
        newlineIdx = daemonStdoutBuffer.indexOf("\n");
        if (!line) continue;
        const pending = pendingDaemonRequests.shift();
        if (!pending) continue;
        clearTimeout(pending.timer);
        try {
          const parsed = JSON.parse(line) as { ok?: unknown; error?: unknown; pong?: unknown };
          pending.resolve({
            ok: Boolean(parsed.ok),
            ...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
            ...(typeof parsed.pong === "boolean" ? { pong: parsed.pong } : {}),
          });
        } catch {
          pending.resolve({ ok: false, error: "invalid_daemon_response" });
        }
      }
    });

    child.on("error", () => {
      if (daemonProcess === child) {
        daemonProcess = null;
        remoteControlActive = false;
        flushPendingDaemonRequests("daemon_process_error");
      }
    });

    child.on("exit", () => {
      if (daemonProcess === child) {
        daemonProcess = null;
        remoteControlActive = false;
        flushPendingDaemonRequests("daemon_exited");
      }
    });

    const ping = await sendRawDaemonCommand({ type: "ping" }, 2000);
    if (!ping.ok || !ping.pong) {
      stopRemoteControl();
      return { ok: false, error: ping.error ?? "daemon_handshake_failed" };
    }
    return { ok: true };
  };

  const setRemoteControl = async (
    enabled: boolean,
  ): Promise<{ ok: boolean; active: boolean; error?: string }> => {
    if (typeof enabled !== "boolean") {
      return { ok: false, active: false, error: "invalid_argument" };
    }
    if (!enabled) {
      stopRemoteControl();
      return { ok: true, active: false };
    }
    if (platform !== "darwin") {
      return { ok: false, active: false, error: "macOS only" };
    }

    const helperInfo = await ensureHelperBinary();
    if (!helperInfo.binaryPath) {
      return { ok: false, active: false, error: helperInfo.error ?? "helper_unavailable" };
    }

    const statusRes = await execFile(helperInfo.binaryPath, ["status"], 2500);
    const parsed = statusRes.code === 0 ? parseHelperStatusJson(statusRes.stdout) : null;
    if (parsed && parsed.permissions.accessibility !== "granted") {
      stopRemoteControl();
      return { ok: false, active: false, error: "accessibility_denied" };
    }

    const started = await ensureDaemonStarted(helperInfo.binaryPath);
    if (!started.ok) {
      return { ok: false, active: false, error: started.error ?? "daemon_start_failed" };
    }

    remoteControlActive = true;
    return { ok: true, active: true };
  };

  const sendControlEvent = async (
    rawEvent: unknown,
  ): Promise<{ ok: boolean; error?: string }> => {
    const validated = validateMirrorControlEvent(rawEvent);
    if (!validated) {
      return { ok: false, error: "invalid_control_event" };
    }
    if (!remoteControlActive || !daemonProcess || daemonProcess.exitCode !== null) {
      return { ok: false, error: "remote_control_inactive" };
    }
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

export function registerIphoneMirrorIpc(options: {
  app: Pick<App, "getPath" | "getAppPath">;
  ipcMain: Pick<IpcMain, "handle" | "on">;
  desktopCapturer: Pick<DesktopCapturer, "getSources">;
  getWindow: () => BrowserWindow | null;
}) {
  const controller = createIphoneMirrorController({
    app: options.app,
    desktopCapturer: options.desktopCapturer,
    getWindow: options.getWindow,
  });

  const frameFromEvent = (win: BrowserWindow, event: IpcMainInvokeEvent | IpcMainEvent): MirrorPermitFrame => {
    const wc = win.webContents;
    const f = event.senderFrame;
    return {
      window: event.sender === wc,
      mainFrame: Boolean(f) && f === wc.mainFrame,
      url: f?.url,
      origin: f?.origin,
    };
  };

  const requireTrustedWindow = (event: IpcMainInvokeEvent): BrowserWindow => {
    const win = options.getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error("Untrusted iPhone mirror IPC request.");
    }
    return win;
  };

  options.ipcMain.handle("iphone-mirror:get-status", async (event) => {
    requireTrustedWindow(event);
    return controller.getStatus();
  });

  options.ipcMain.handle("iphone-mirror:launch", async (event, target?: unknown) => {
    requireTrustedWindow(event);
    const resolvedTarget: MirrorLaunchTarget =
      target === "quicktime" ? "quicktime" : "iphone-mirroring";
    if (target !== undefined && target !== "iphone-mirroring" && target !== "quicktime") {
      return { ok: false, matchedSourceId: null, error: "invalid_launch_target" };
    }
    return controller.launchMirroringApp(resolvedTarget);
  });

  options.ipcMain.handle("iphone-mirror:list-windows", async (event) => {
    requireTrustedWindow(event);
    return controller.listCaptureWindows();
  });

  options.ipcMain.handle("iphone-mirror:arm-display-capture", async (event, sourceId: unknown) => {
    const win = requireTrustedWindow(event);
    if (typeof sourceId !== "string") return false;
    const permit = getWindowPhoneMirrorPermit(win);
    if (!permit) return false;
    return permit.armDisplayCapture(frameFromEvent(win, event), sourceId);
  });

  options.ipcMain.handle("iphone-mirror:arm-usb-video-capture", async (event) => {
    const win = requireTrustedWindow(event);
    const permit = getWindowPhoneMirrorPermit(win);
    if (!permit) return false;
    return permit.armUsbVideoCapture(frameFromEvent(win, event));
  });

  options.ipcMain.on("iphone-mirror:disarm-capture", (event) => {
    const win = options.getWindow();
    if (!win || win.isDestroyed()) return;
    if (event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) {
      getWindowPhoneMirrorPermit(win)?.disarmAll();
    }
  });

  options.ipcMain.handle("iphone-mirror:open-privacy", async (event, pane: unknown) => {
    requireTrustedWindow(event);
    if (pane !== "screen-recording" && pane !== "accessibility") {
      return { ok: false, error: "invalid_privacy_pane" };
    }
    return controller.openPrivacySettings(pane);
  });

  options.ipcMain.handle("iphone-mirror:set-remote-control", async (event, enabled: unknown) => {
    requireTrustedWindow(event);
    return controller.setRemoteControl(Boolean(enabled));
  });

  options.ipcMain.handle("iphone-mirror:send-control-event", async (event, controlEvent: unknown) => {
    requireTrustedWindow(event);
    return controller.sendControlEvent(controlEvent);
  });

  return controller;
}
