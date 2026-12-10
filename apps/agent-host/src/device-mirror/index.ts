import { execFile as nodeExecFile, type ChildProcess } from "node:child_process";
import { existsSync as nodeExistsSync } from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  createAndroidScrcpyEngine,
  encodeScrcpyControlMessage,
  floatToScrcpyI16FixedPoint,
  isValidAdbWifiAddress,
  parseAdbDevicesOutput,
  parseScrcpyVersionOutput,
  ScrcpyVideoStreamDemuxer,
  STRICT_ADB_WIFI_ADDRESS_RE,
  type AndroidDeviceInfo,
  type AndroidMirrorStatus,
} from "./android-scrcpy.js";
import {
  createIosStreamEngine,
  isDarwinScreenCaptureKitSupported,
  parseIosHelperStatusOutput,
  parseSwiftStreamBinaryPackets,
  resolveAgentHostSwiftCandidates,
  type IosLivePngFrame,
  type IosMirrorAnchorRect,
} from "./ios-stream.js";
import {
  attachDeviceMirrorWsServer,
  createMirrorWsConnection,
  encodeWsFrame,
  isLoopbackAddress,
  parseMirrorClientControlMessage,
  STREAM_FLAG_CONFIG,
  STREAM_FLAG_KEYFRAME,
  STREAM_FLAG_LOSSLESS_PNG,
  StreamTicketStore,
  type MirrorClientControlMessage,
  type MirrorServerTextMessage,
  type MirrorStreamDeviceType,
  type MirrorWsConnection,
  type StreamTicketRecord,
  type StreamTicketRequest,
} from "./ws-server.js";

export {
  attachDeviceMirrorWsServer,
  createAndroidScrcpyEngine,
  createIosStreamEngine,
  createMirrorWsConnection,
  encodeScrcpyControlMessage,
  encodeWsFrame,
  floatToScrcpyI16FixedPoint,
  isDarwinScreenCaptureKitSupported,
  isLoopbackAddress,
  isValidAdbWifiAddress,
  parseAdbDevicesOutput,
  parseIosHelperStatusOutput,
  parseMirrorClientControlMessage,
  parseScrcpyVersionOutput,
  parseSwiftStreamBinaryPackets,
  resolveAgentHostSwiftCandidates,
  ScrcpyVideoStreamDemuxer,
  STREAM_FLAG_CONFIG,
  STREAM_FLAG_KEYFRAME,
  STREAM_FLAG_LOSSLESS_PNG,
  StreamTicketStore,
  STRICT_ADB_WIFI_ADDRESS_RE,
  type AndroidDeviceInfo,
  type AndroidMirrorStatus,
  type IosLivePngFrame,
  type IosMirrorAnchorRect,
  type MirrorClientControlMessage,
  type MirrorServerTextMessage,
  type MirrorStreamDeviceType,
  type MirrorWsConnection,
  type StreamTicketRecord,
  type StreamTicketRequest,
};

export type MirrorPermissionState = "granted" | "denied" | "unknown";
export type MirrorLaunchTarget = "iphone-mirroring" | "quicktime";
export type MirrorPrivacyPane = "screen-recording" | "accessibility";

export interface UsbIosDevice {
  name: string;
  serialSuffix?: string;
  productId?: string;
}

export interface IosStreamEngineStatus {
  screenCaptureKitAvailable: boolean;
  helperBinaryReady: boolean;
  windowBounds?: { width: number; height: number } | null;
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
    screenRecording: MirrorPermissionState;
    accessibility: MirrorPermissionState;
  };
  iosStreamEngine: IosStreamEngineStatus;
  android: AndroidMirrorStatus;
  checkedAt: number;
}

export interface ExecFileResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type ExecFileRunner = (
  file: string,
  args: readonly string[],
  options: { timeoutMs: number },
) => Promise<ExecFileResult>;

export interface DeviceMirrorServiceDeps {
  platform?: NodeJS.Platform;
  osRelease?: string;
  existsSync?: (targetPath: string) => boolean;
  realpathSync?: (targetPath: string) => string;
  readFile?: (targetPath: string) => Promise<string>;
  execFile?: ExecFileRunner;
  spawnProcess?: (file: string, args: readonly string[]) => ChildProcess;
  connectTcp?: (port: number, host: string) => net.Socket;
  allocateLocalPort?: () => Promise<number>;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  usbCacheTtlMs?: number;
  launchSettleMs?: number;
  helperBinaryCandidates?: readonly string[];
  swiftSourceCandidates?: readonly string[];
  helperCacheDir?: string;
}

export interface DeviceMirrorService {
  getStatus(options?: { bypassUsbCache?: boolean }): Promise<HostDeviceMirrorStatus>;
  launch(target: MirrorLaunchTarget): Promise<{
    ok: boolean;
    launched: MirrorLaunchTarget;
    error?: string;
    status: HostDeviceMirrorStatus;
  }>;
  openPrivacy(pane: MirrorPrivacyPane): Promise<{
    ok: boolean;
    pane: MirrorPrivacyPane;
    error?: string;
  }>;
  hideNativeWindow(options?: { parkX?: number; parkY?: number }): Promise<{
    ok: boolean;
    activatedApp?: string | null;
    error?: string;
  }>;
  showNativeWindow(): Promise<{
    ok: boolean;
    error?: string;
  }>;
  getLatestIosFramePng?(options?: {
    fresh?: boolean;
    timeoutMs?: number;
  }): Promise<IosLivePngFrame | null>;
  getIosAnchorRect?(): IosMirrorAnchorRect | null;
  connectAndroid(address: string): Promise<{
    ok: boolean;
    output: string;
    error?: string;
    status: HostDeviceMirrorStatus;
  }>;
  startStreamSession(
    conn: MirrorWsConnection,
    ticket: StreamTicketRecord,
  ): Promise<{ close: () => void }>;
}

const IPHONE_MIRRORING_APP_PATH = "/System/Applications/iPhone Mirroring.app";
const QUICKTIME_APP_PATH = "/System/Applications/QuickTime Player.app";
const IPHONE_MIRRORING_BUNDLE_ID = "com.apple.ScreenContinuity" as const;

const PRIVACY_URLS: Record<MirrorPrivacyPane, string> = {
  "screen-recording": "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};

function buildSanitizedMacEnv(): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: os.homedir(),
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
  };
}

const defaultExecFile: ExecFileRunner = (file, args, { timeoutMs }) =>
  new Promise((resolve) => {
    nodeExecFile(
      file,
      [...args],
      {
        timeout: Math.min(Math.max(100, timeoutMs), 28_000),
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
        const exitCode = typeof rawCode === "number" ? rawCode : 1;
        resolve({ code: exitCode, stdout: String(stdout ?? ""), stderr: String(stderr ?? error.message ?? "") });
      },
    );
  });

function maskSerialSuffix(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/[^A-Za-z0-9]/g, "");
  if (cleaned.length < 4) return undefined;
  return cleaned.slice(-4);
}

function normalizeProductId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const match = raw.trim().match(/0x[0-9a-fA-F]+/);
  return match ? match[0].toLowerCase() : undefined;
}

function isAppleIosUsbNode(node: Record<string, unknown>): boolean {
  const rawName = typeof node._name === "string" ? node._name.trim() : "";
  if (!rawName || !/\b(?:iPhone|iPad)\b/i.test(rawName)) {
    return false;
  }
  const vendor = typeof node.vendor_id === "string" ? node.vendor_id : "";
  const manufacturer = typeof node.manufacturer === "string" ? node.manufacturer : "";
  const productId = normalizeProductId(node.product_id) ?? "";

  if (vendor || manufacturer) {
    return /0x05ac|apple_vendor_id|apple/i.test(vendor) || /apple/i.test(manufacturer);
  }
  return /^0x12[0-9a-f]{2}$/i.test(productId);
}

export function parseSystemProfilerUsbIosDevices(stdout: string): UsbIosDevice[] {
  if (!stdout.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rootItems = (parsed as { SPUSBDataType?: unknown }).SPUSBDataType;
  if (!Array.isArray(rootItems)) return [];

  const found: UsbIosDevice[] = [];
  const seen = new Set<string>();

  const walk = (items: unknown[], depth: number): void => {
    if (depth > 16) return;
    for (const entry of items) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (isAppleIosUsbNode(record)) {
        const name = String(record._name).trim();
        const rawSerial = typeof record.serial_num === "string" ? record.serial_num.trim() : "";
        const serialSuffix = maskSerialSuffix(rawSerial);
        const productId = normalizeProductId(record.product_id);
        const dedupeKey = rawSerial
          ? `serial:${rawSerial}`
          : `device:${name}:${productId ?? ""}`;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          const device: UsbIosDevice = { name };
          if (serialSuffix) device.serialSuffix = serialSuffix;
          if (productId) device.productId = productId;
          found.push(device);
        }
      }
      if (Array.isArray(record._items)) {
        walk(record._items, depth + 1);
      }
    }
  };

  walk(rootItems, 0);
  return found;
}

function normalizePermissionState(value: unknown): MirrorPermissionState {
  return value === "granted" || value === "denied" || value === "unknown" ? value : "unknown";
}

function defaultHelperCandidates(): string[] {
  const home = os.homedir();
  const candidates: string[] = [];
  if (process.env.BETTERME_IPHONE_MIRROR_HELPER && path.isAbsolute(process.env.BETTERME_IPHONE_MIRROR_HELPER)) {
    candidates.push(process.env.BETTERME_IPHONE_MIRROR_HELPER);
  }
  candidates.push(
    path.join(home, "Library", "Application Support", "BetterMe", "native-helper", "iphone-mirror-helper"),
    path.join(home, "Library", "Application Support", "better-me-desktop", "native-helper", "iphone-mirror-helper"),
    path.join(home, "Library", "Application Support", "@better-me/desktop", "native-helper", "iphone-mirror-helper"),
  );
  return candidates;
}

const EMPTY_ANDROID_STATUS: AndroidMirrorStatus = {
  adbInstalled: false,
  scrcpyInstalled: false,
  scrcpyVersion: null,
  scrcpyServerPath: null,
  devices: [],
};

export function createDeviceMirrorService(deps: DeviceMirrorServiceDeps = {}): DeviceMirrorService {
  const platform = deps.platform ?? process.platform;
  const osRelease = deps.osRelease ?? os.release();
  // When execFile is mocked in unit tests without existsSync, avoid leaking host disk binaries.
  const existsSync = deps.existsSync ?? (deps.execFile ? () => false : nodeExistsSync);
  const execFile = deps.execFile ?? defaultExecFile;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const usbCacheTtlMs = deps.usbCacheTtlMs ?? 2500;
  const launchSettleMs = deps.launchSettleMs ?? 350;
  const helperCandidates = deps.helperBinaryCandidates ?? defaultHelperCandidates();
  const allowAutoCompileSwift =
    deps.swiftSourceCandidates !== undefined || deps.helperBinaryCandidates === undefined;

  const iosEngine = createIosStreamEngine({
    platform,
    osRelease,
    existsSync,
    ...(deps.readFile ? { readFile: deps.readFile } : {}),
    ...(deps.helperCacheDir ? { cacheDir: deps.helperCacheDir } : {}),
    ...(deps.swiftSourceCandidates ? { swiftSourceCandidates: deps.swiftSourceCandidates } : {}),
    ...(deps.execFile ? { execFile: deps.execFile } : {}),
    ...(deps.spawnProcess ? { spawnProcess: deps.spawnProcess } : {}),
  });

  const androidEngine = createAndroidScrcpyEngine({
    existsSync,
    ...(deps.realpathSync ? { realpathSync: deps.realpathSync } : {}),
    ...(deps.execFile ? { execFile: deps.execFile } : {}),
    ...(deps.spawnProcess ? { spawnProcess: deps.spawnProcess } : {}),
    ...(deps.connectTcp ? { connectTcp: deps.connectTcp } : {}),
    ...(deps.allocateLocalPort ? { allocateLocalPort: deps.allocateLocalPort } : {}),
    env: deps.env ?? (deps.execFile && !deps.env ? { PATH: "" } : process.env),
  });

  let cachedUsbDevices: UsbIosDevice[] = [];
  let usbCacheExpiresAt = 0;
  let inflightUsbProbe: Promise<UsbIosDevice[]> | null = null;

  const probeUsbDevices = async (bypassCache = false): Promise<UsbIosDevice[]> => {
    const currentNow = now();
    if (!bypassCache && currentNow < usbCacheExpiresAt) {
      return cachedUsbDevices.map((d) => ({ ...d }));
    }
    if (inflightUsbProbe) {
      const shared = await inflightUsbProbe;
      return shared.map((d) => ({ ...d }));
    }
    inflightUsbProbe = (async () => {
      try {
        const res = await execFile("system_profiler", ["SPUSBDataType", "-json"], { timeoutMs: 2400 });
        if (res.code === 0 && res.stdout) {
          const parsed = parseSystemProfilerUsbIosDevices(res.stdout);
          cachedUsbDevices = parsed;
          usbCacheExpiresAt = now() + usbCacheTtlMs;
          return parsed;
        }
      } catch {
        // Ignore system_profiler failure and fall back cleanly.
      }
      cachedUsbDevices = [];
      usbCacheExpiresAt = now() + usbCacheTtlMs;
      return [];
    })().finally(() => {
      inflightUsbProbe = null;
    });

    const devices = await inflightUsbProbe;
    return devices.map((d) => ({ ...d }));
  };

  const tryReadSwiftHelperStatus = async (): Promise<{
    iphoneMirroringRunning?: boolean;
    iphoneMirroringWindowFound?: boolean;
    permissions?: { screenRecording: MirrorPermissionState; accessibility: MirrorPermissionState };
    usbIosDevices?: UsbIosDevice[];
    windowBounds?: { width: number; height: number } | null;
    helperBinaryReady: boolean;
  } | null> => {
    if (allowAutoCompileSwift && iosEngine.hasScreenCaptureKitSupport()) {
      const compiledStatus = await iosEngine.queryHelperStatus();
      if (compiledStatus) {
        return {
          iphoneMirroringRunning: compiledStatus.iphoneMirroringRunning,
          iphoneMirroringWindowFound: compiledStatus.iphoneMirroringWindowFound,
          permissions: compiledStatus.permissions,
          usbIosDevices: compiledStatus.usbIosDevices,
          windowBounds: compiledStatus.window
            ? { width: compiledStatus.window.width, height: compiledStatus.window.height }
            : null,
          helperBinaryReady: true,
        };
      }
    }

    for (const candidate of helperCandidates) {
      if (!candidate || !path.isAbsolute(candidate) || !existsSync(candidate)) continue;
      try {
        const res = await execFile(candidate, ["status"], { timeoutMs: 2000 });
        if (res.code !== 0 || !res.stdout.trim()) continue;
        const parsed = parseIosHelperStatusOutput(res.stdout);
        if (!parsed) continue;
        return {
          iphoneMirroringRunning: parsed.iphoneMirroringRunning,
          iphoneMirroringWindowFound: parsed.iphoneMirroringWindowFound,
          permissions: {
            screenRecording: normalizePermissionState(parsed.permissions.screenRecording),
            accessibility: normalizePermissionState(parsed.permissions.accessibility),
          },
          usbIosDevices: parsed.usbIosDevices,
          windowBounds: parsed.window ? { width: parsed.window.width, height: parsed.window.height } : null,
          helperBinaryReady: true,
        };
      } catch {
        // Fall back to standard CLI checks if cached helper is incompatible or unreadable.
      }
    }
    return null;
  };

  const getStatus = async (options?: { bypassUsbCache?: boolean }): Promise<HostDeviceMirrorStatus> => {
    if (platform !== "darwin") {
      const androidStatus =
        deps.execFile && !deps.existsSync && !deps.env
          ? { ...EMPTY_ANDROID_STATUS, devices: [] }
          : await androidEngine.getStatus();
      return {
        platform,
        iphoneMirroringAppInstalled: false,
        iphoneMirroringRunning: false,
        iphoneMirroringWindowFound: false,
        iphoneMirroringBundleId: IPHONE_MIRRORING_BUNDLE_ID,
        quickTimeInstalled: false,
        usbIosDevices: [],
        permissions: {
          screenRecording: "unknown",
          accessibility: "unknown",
        },
        iosStreamEngine: {
          screenCaptureKitAvailable: false,
          helperBinaryReady: false,
          windowBounds: null,
        },
        android: androidStatus,
        checkedAt: now(),
      };
    }

    const iphoneMirroringAppInstalled = existsSync(IPHONE_MIRRORING_APP_PATH);
    const quickTimeInstalled = existsSync(QUICKTIME_APP_PATH);

    const [usbDevices, helperStatus, pgrepRes, androidStatus] = await Promise.all([
      probeUsbDevices(options?.bypassUsbCache === true),
      tryReadSwiftHelperStatus(),
      execFile("pgrep", ["-x", "iPhone Mirroring"], { timeoutMs: 1500 }).catch(() => ({
        code: 1,
        stdout: "",
        stderr: "",
      })),
      androidEngine.getStatus(),
    ]);

    const pgrepRunning = pgrepRes.code === 0 && pgrepRes.stdout.trim().length > 0;
    const iphoneMirroringRunning = Boolean(helperStatus?.iphoneMirroringRunning) || pgrepRunning;
    const iphoneMirroringWindowFound = Boolean(helperStatus?.iphoneMirroringWindowFound);

    const mergedUsb = [...usbDevices];
    if (helperStatus?.usbIosDevices?.length) {
      for (const dev of helperStatus.usbIosDevices) {
        const already = mergedUsb.some(
          (existing) =>
            (dev.serialSuffix && existing.serialSuffix === dev.serialSuffix) ||
            existing.name === dev.name,
        );
        if (!already) mergedUsb.push(dev);
      }
    }

    const helperBinaryReady = Boolean(helperStatus?.helperBinaryReady || iosEngine.isHelperBinaryReady());
    const screenCaptureKitAvailable =
      isDarwinScreenCaptureKitSupported(platform, osRelease) &&
      (helperBinaryReady || iosEngine.hasScreenCaptureKitSupport());

    return {
      platform,
      iphoneMirroringAppInstalled,
      iphoneMirroringRunning,
      iphoneMirroringWindowFound,
      iphoneMirroringBundleId: IPHONE_MIRRORING_BUNDLE_ID,
      quickTimeInstalled,
      usbIosDevices: mergedUsb,
      permissions: helperStatus?.permissions ?? {
        screenRecording: "unknown",
        accessibility: "unknown",
      },
      iosStreamEngine: {
        screenCaptureKitAvailable,
        helperBinaryReady,
        windowBounds: helperStatus?.windowBounds ?? null,
      },
      android: androidStatus,
      checkedAt: now(),
    };
  };

  const launch: DeviceMirrorService["launch"] = async (target) => {
    if (platform !== "darwin") {
      return {
        ok: false,
        launched: target,
        error: "macOS only",
        status: await getStatus(),
      };
    }

    const args =
      target === "iphone-mirroring"
        ? ["-g", "-b", IPHONE_MIRRORING_BUNDLE_ID]
        : ["-a", "QuickTime Player"];

    const res = await execFile("open", args, { timeoutMs: 2500 });
    if (res.code !== 0) {
      return {
        ok: false,
        launched: target,
        error: res.stderr.trim() || `Failed to launch ${target}`,
        status: await getStatus(),
      };
    }

    await sleep(launchSettleMs);
    const status = await getStatus();
    return {
      ok: true,
      launched: target,
      status,
    };
  };

  const openPrivacy: DeviceMirrorService["openPrivacy"] = async (pane) => {
    if (platform !== "darwin") {
      return {
        ok: false,
        pane,
        error: "macOS only",
      };
    }
    const url = PRIVACY_URLS[pane];
    const res = await execFile("open", [url], { timeoutMs: 2500 });
    if (res.code !== 0) {
      return {
        ok: false,
        pane,
        error: res.stderr.trim() || "Failed to open System Settings",
      };
    }
    return { ok: true, pane };
  };

  const hideNativeWindow: DeviceMirrorService["hideNativeWindow"] = async (options) => {
    if (platform !== "darwin") {
      return {
        ok: false,
        error: "macOS only",
      };
    }

    if (allowAutoCompileSwift && iosEngine.hasScreenCaptureKitSupport()) {
      return iosEngine.hideNativeWindow(options);
    }

    const args =
      options &&
      typeof options.parkX === "number" &&
      Number.isFinite(options.parkX) &&
      typeof options.parkY === "number" &&
      Number.isFinite(options.parkY)
        ? [
            "hide-behind",
            "--park-x",
            String(Math.round(options.parkX)),
            "--park-y",
            String(Math.round(options.parkY)),
          ]
        : ["hide-behind"];

    for (const candidate of helperCandidates) {
      if (!candidate || !path.isAbsolute(candidate) || !existsSync(candidate)) continue;
      const res = await execFile(candidate, args, { timeoutMs: 3500 });
      if (res.code !== 0 || !res.stdout.trim()) {
        return {
          ok: false,
          error: res.stderr.trim() || "Failed to hide native window behind host app",
        };
      }
      try {
        const parsed = JSON.parse(res.stdout.trim()) as {
          ok?: unknown;
          activatedApp?: unknown;
          error?: unknown;
        };
        return {
          ok: Boolean(parsed.ok),
          ...(typeof parsed.activatedApp === "string" && parsed.activatedApp
            ? { activatedApp: parsed.activatedApp }
            : {}),
          ...(typeof parsed.error === "string" && parsed.error ? { error: parsed.error } : {}),
        };
      } catch {
        return { ok: false, error: "Invalid helper hide-behind response" };
      }
    }

    return { ok: false, error: "Native Swift helper unavailable" };
  };

  const showNativeWindow: DeviceMirrorService["showNativeWindow"] = async () => {
    if (platform !== "darwin") {
      return {
        ok: false,
        error: "macOS only",
      };
    }

    if (allowAutoCompileSwift && iosEngine.hasScreenCaptureKitSupport()) {
      return iosEngine.showNativeWindow();
    }

    for (const candidate of helperCandidates) {
      if (!candidate || !path.isAbsolute(candidate) || !existsSync(candidate)) continue;
      const res = await execFile(candidate, ["show-native"], { timeoutMs: 3500 });
      if (res.code !== 0 || !res.stdout.trim()) {
        return {
          ok: false,
          error: res.stderr.trim() || "Failed to show native mirror window",
        };
      }
      try {
        const parsed = JSON.parse(res.stdout.trim()) as {
          ok?: unknown;
          error?: unknown;
        };
        return {
          ok: Boolean(parsed.ok),
          ...(typeof parsed.error === "string" && parsed.error ? { error: parsed.error } : {}),
        };
      } catch {
        return { ok: false, error: "Invalid helper show-native response" };
      }
    }

    return { ok: false, error: "Native Swift helper unavailable" };
  };

  const connectAndroid: DeviceMirrorService["connectAndroid"] = async (address) => {
    const res = await androidEngine.connectWifi(address);
    const status = await getStatus();
    return {
      ok: res.ok,
      output: res.output,
      ...(res.error ? { error: res.error } : {}),
      status,
    };
  };

  const startStreamSession: DeviceMirrorService["startStreamSession"] = async (conn, ticket) => {
    if (ticket.deviceType === "ios-continuity") {
      return iosEngine.startSession(conn, {
        fps: ticket.fps,
        maxDim: ticket.maxDim,
      });
    }
    return androidEngine.startSession(conn, {
      serial: ticket.serial,
      fps: ticket.fps,
      maxDim: ticket.maxDim,
    });
  };

  return {
    getStatus,
    launch,
    openPrivacy,
    hideNativeWindow,
    showNativeWindow,
    getLatestIosFramePng: (options) => iosEngine.getLatestIosFramePng(options),
    getIosAnchorRect: () => iosEngine.getLatestIosAnchorRect(),
    connectAndroid,
    startStreamSession,
  };
}

export const deviceMirrorService = createDeviceMirrorService();
