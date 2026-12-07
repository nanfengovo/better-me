import { execFile as nodeExecFile, spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync as nodeExistsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  deviceMirrorService as defaultDeviceMirrorService,
  type DeviceMirrorService,
} from "../device-mirror/index.js";
import {
  detectHumanGateFromBlocks,
  isForbiddenWriteActionText,
  parsePhoneJobCards,
} from "./platform-parsers.js";
import { classifyScreenState } from "./navigator.js";
import type { PhoneVisionAdvisor } from "./vision-advisor.js";
import { createVisionBridge, type VisionBridge } from "./vision-bridge.js";
import type {
  PhoneActionResult,
  PhoneDeviceType,
  PhoneDiscoveredApp,
  PhoneKeyOptions,
  PhoneObserveOptions,
  PhoneObserveResult,
  PhoneOcrBlock,
  PhonePlatform,
  PhoneSwipeOptions,
  PhoneTapOptions,
  PhoneTypeOptions,
  PhoneUseStatus,
} from "./types.js";

const SAFE_ADB_SERIAL_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
const SAFE_ANDROID_PACKAGE_RE = /^[a-zA-Z0-9._]+$/;

export interface AdbBinaryExecResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

export interface PhoneDriverDeps {
  deviceMirrorService?: DeviceMirrorService;
  visionBridge?: VisionBridge;
  visionAdvisor?: Pick<PhoneVisionAdvisor, "checkHealth">;
  existsSync?: (target: string) => boolean;
  spawnProcess?: (file: string, args: readonly string[]) => ChildProcess;
  execAdbBinary?: (
    adbPath: string,
    args: readonly string[],
    timeoutMs: number,
  ) => Promise<AdbBinaryExecResult>;
  now?: () => Date;
  daemonIdleMs?: number;
}

export interface PhoneDriver {
  getStatus(): Promise<PhoneUseStatus>;
  snapshotOnly(options?: {
    deviceType?: PhoneDeviceType;
    serial?: string;
  }): Promise<{ ok: boolean; imagePath?: string; sha256?: string; error?: string }>;
  observe(options?: PhoneObserveOptions): Promise<PhoneObserveResult>;
  tap(options: PhoneTapOptions): Promise<PhoneActionResult>;
  tapByText(
    targetText: string,
    options?: {
      index?: number;
      deviceType?: PhoneDeviceType;
      serial?: string;
      allowWriteAction?: boolean;
    },
  ): Promise<PhoneActionResult>;
  swipe(options: PhoneSwipeOptions): Promise<PhoneActionResult>;
  type(options: PhoneTypeOptions): Promise<PhoneActionResult>;
  key(options: PhoneKeyOptions): Promise<PhoneActionResult>;
  listAndroidPackages?(serial?: string): Promise<Set<string>>;
  getAndroidForegroundPackage?(serial?: string): Promise<string | null>;
  launchAndroidPackage?(pkg: string, serial?: string): Promise<PhoneActionResult>;
  updateDiscoveryCache?(
    apps: readonly PhoneDiscoveredApp[],
    activePlatform: PhonePlatform | null,
    checkedAt?: string,
  ): void;
  close(): Promise<void>;
}

function buildMacEnv(): NodeJS.ProcessEnv {
  return {
    PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: os.homedir(),
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
  };
}

function defaultExecAdbBinary(
  adbPath: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<AdbBinaryExecResult> {
  return new Promise((resolve) => {
    nodeExecFile(
      adbPath,
      [...args],
      {
        encoding: "buffer",
        timeout: Math.min(Math.max(300, timeoutMs), 20_000),
        maxBuffer: 24 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...buildMacEnv(),
          PATH: `${path.join(os.homedir(), "Library/Android/sdk/platform-tools")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
        },
      },
      (error, stdout, stderr) => {
        const outBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? "");
        const errStr = Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr ?? "");
        if (!error) {
          resolve({ code: 0, stdout: outBuf, stderr: errStr });
          return;
        }
        const rawCode = (error as NodeJS.ErrnoException & { code?: number | string }).code;
        resolve({
          code: typeof rawCode === "number" ? rawCode : 1,
          stdout: outBuf,
          stderr: errStr || error.message,
        });
      },
    );
  });
}

function resolveAdbExecutable(existsSync: (target: string) => boolean): string {
  const candidates = [
    "/opt/homebrew/bin/adb",
    "/usr/local/bin/adb",
    path.join(os.homedir(), "Library/Android/sdk/platform-tools/adb"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return "adb";
}

export function parsePngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (
    buf.length < 24 ||
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  ) {
    return null;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width <= 0 || height <= 0 || width > 16384 || height > 16384) return null;
  return { width, height };
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

export function parseAndroidUiAutomatorXml(
  xml: string,
  screenWidth: number,
  screenHeight: number,
  startId = 1000,
): PhoneOcrBlock[] {
  if (!xml.includes("<node")) return [];
  const safeW = Math.max(1, screenWidth);
  const safeH = Math.max(1, screenHeight);
  const blocks: PhoneOcrBlock[] = [];
  const nodeRe = /<node\b([^>]+?)\/?>/g;
  let match: RegExpExecArray | null;
  let nextId = startId;

  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1]!;
    const textMatch = attrs.match(/\btext="([^"]*)"/);
    const descMatch = attrs.match(/\bcontent-desc="([^"]*)"/);
    const boundsMatch = attrs.match(/\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!boundsMatch) continue;

    const rawLabel = decodeXmlEntities(textMatch?.[1] || descMatch?.[1] || "");
    if (!rawLabel) continue;

    const px0 = Number.parseInt(boundsMatch[1]!, 10);
    const py0 = Number.parseInt(boundsMatch[2]!, 10);
    const px1 = Number.parseInt(boundsMatch[3]!, 10);
    const py1 = Number.parseInt(boundsMatch[4]!, 10);
    if (px1 <= px0 || py1 <= py0) continue;

    const x0 = Math.max(0, Math.min(1, px0 / safeW));
    const y0 = Math.max(0, Math.min(1, py0 / safeH));
    const x1 = Math.max(0, Math.min(1, px1 / safeW));
    const y1 = Math.max(0, Math.min(1, py1 / safeH));

    blocks.push({
      id: nextId++,
      text: rawLabel,
      confidence: 0.99,
      bbox: [x0, y0, x1, y1],
      center: [(x0 + x1) / 2, (y0 + y1) / 2],
    });
  }
  return blocks;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

export function createPhoneDriver(deps: PhoneDriverDeps = {}): PhoneDriver {
  const mirror = deps.deviceMirrorService ?? defaultDeviceMirrorService;
  const existsSync = deps.existsSync ?? nodeExistsSync;
  const vision = deps.visionBridge ?? createVisionBridge({ existsSync });
  const execAdbBinary = deps.execAdbBinary ?? defaultExecAdbBinary;
  const now = deps.now ?? (() => new Date());
  const daemonIdleMs = deps.daemonIdleMs ?? 60_000;

  const spawnProcess =
    deps.spawnProcess ??
    ((file: string, args: readonly string[]) =>
      nodeSpawn(file, [...args], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: buildMacEnv(),
      }));

  let controlChild: ChildProcess | null = null;
  let controlStdoutBuf = "";
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSyncedAnchorKey: string | null = null;
  let closed = false;
  let nextControlId = 1;
  const pendingDaemonQueue: Array<{
    id: number;
    resolve: (res: { ok: boolean; error?: string }) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  // Recent observed screen dimensions + blocks for coordinate conversion and safety checks
  let lastAndroidDimensions: { width: number; height: number } = { width: 1080, height: 2400 };
  let lastObservedBlocks: { atMs: number; blocks: PhoneOcrBlock[] } | null = null;
  let discoveredAppsCache: {
    apps: PhoneDiscoveredApp[];
    activePlatform: PhonePlatform | null;
    lastDiscoveryAt: string;
  } | null = null;

  const flushDaemonQueue = (errorCode: string) => {
    while (pendingDaemonQueue.length > 0) {
      const item = pendingDaemonQueue.shift()!;
      clearTimeout(item.timer);
      item.resolve({ ok: false, error: errorCode });
    }
  };

  const stopControlDaemon = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    lastSyncedAnchorKey = null;
    flushDaemonQueue("control_daemon_closed");
    if (controlChild) {
      const proc = controlChild;
      controlChild = null;
      try {
        proc.stdin?.end();
      } catch {
        // Ignore pipe close error.
      }
      try {
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill("SIGTERM");
        }
      } catch {
        // Ignore kill error.
      }
    }
  };

  const resetDaemonIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      stopControlDaemon();
    }, daemonIdleMs);
    idleTimer.unref?.();
  };

  const writeControlPayload = (
    daemon: ChildProcess,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!daemon.stdin || daemon.stdin.destroyed) {
      return Promise.resolve({ ok: false, error: "control_daemon_unavailable" });
    }
    const id = nextControlId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = pendingDaemonQueue.findIndex((p) => p.id === id);
        if (idx >= 0) pendingDaemonQueue.splice(idx, 1);
        resolve({ ok: false, error: "control_timeout" });
      }, timeoutMs);
      pendingDaemonQueue.push({ id, resolve, timer });
      try {
        daemon.stdin!.write(JSON.stringify({ ...payload, id }) + "\n");
      } catch {
        const idx = pendingDaemonQueue.findIndex((p) => p.id === id);
        if (idx >= 0) pendingDaemonQueue.splice(idx, 1);
        clearTimeout(timer);
        resolve({ ok: false, error: "control_write_failed" });
      }
    });
  };

  const sendIosControlCommand = async (
    payload: Record<string, unknown>,
    timeoutMs = 3500,
  ): Promise<{ ok: boolean; error?: string }> => {
    if (closed) return { ok: false, error: "driver_closed" };
    const helper = await vision.ensureHelperBinary();
    if (!helper.binaryPath) {
      return { ok: false, error: helper.error ?? "helper_unavailable" };
    }

    if (!controlChild || controlChild.exitCode !== null || controlChild.signalCode !== null) {
      const daemon = spawnProcess(helper.binaryPath, ["control-daemon", "--single-window"]);
      controlChild = daemon;
      controlStdoutBuf = "";
      lastSyncedAnchorKey = null;

      daemon.stdout?.setEncoding("utf8");
      daemon.stdout?.on("data", (chunk: string) => {
        controlStdoutBuf += chunk;
        let nl = controlStdoutBuf.indexOf("\n");
        while (nl >= 0) {
          const line = controlStdoutBuf.slice(0, nl).trim();
          controlStdoutBuf = controlStdoutBuf.slice(nl + 1);
          nl = controlStdoutBuf.indexOf("\n");
          if (!line) continue;
          let parsed: { id?: unknown; ok?: unknown; error?: unknown } | null = null;
          try {
            parsed = JSON.parse(line) as { id?: unknown; ok?: unknown; error?: unknown };
          } catch {
            parsed = null;
          }
          let pending: (typeof pendingDaemonQueue)[number] | undefined;
          if (parsed && typeof parsed.id === "number") {
            const idx = pendingDaemonQueue.findIndex((item) => item.id === parsed.id);
            if (idx < 0) continue;
            pending = pendingDaemonQueue.splice(idx, 1)[0];
          } else {
            pending = pendingDaemonQueue.shift();
          }
          if (!pending) continue;
          clearTimeout(pending.timer);
          pending.resolve(
            parsed
              ? { ok: Boolean(parsed.ok), ...(typeof parsed.error === "string" ? { error: parsed.error } : {}) }
              : { ok: false, error: "invalid_daemon_response" },
          );
        }
      });

      daemon.on("exit", () => {
        if (controlChild === daemon) {
          controlChild = null;
          lastSyncedAnchorKey = null;
          flushDaemonQueue("control_daemon_exited");
        }
      });
      daemon.on("error", () => {
        if (controlChild === daemon) {
          controlChild = null;
          lastSyncedAnchorKey = null;
          flushDaemonQueue("control_daemon_error");
        }
      });
    }

    resetDaemonIdleTimer();
    const daemon = controlChild;
    if (!daemon?.stdin || daemon.stdin.destroyed) {
      return { ok: false, error: "control_daemon_unavailable" };
    }

    const needsAnchorSync =
      payload.type === "tap" ||
      payload.type === "swipe" ||
      (payload.type === "action" && payload.action === "back");

    if (needsAnchorSync) {
      const anchor = (
        mirror as {
          getIosAnchorRect?: () => {
            screenX: number;
            screenY: number;
            width: number;
            height: number;
          } | null;
        }
      ).getIosAnchorRect?.();

      if (
        anchor &&
        Number.isFinite(anchor.screenX) &&
        Number.isFinite(anchor.screenY) &&
        Number.isFinite(anchor.width) &&
        Number.isFinite(anchor.height) &&
        anchor.width > 0 &&
        anchor.height > 0
      ) {
        const anchorKey = `${anchor.screenX}:${anchor.screenY}:${anchor.width}:${anchor.height}`;
        if (anchorKey !== lastSyncedAnchorKey) {
          const anchorRes = await writeControlPayload(
            daemon,
            {
              type: "anchor",
              screenX: anchor.screenX,
              screenY: anchor.screenY,
              width: anchor.width,
              height: anchor.height,
            },
            2500,
          );
          if (anchorRes.ok) {
            lastSyncedAnchorKey = anchorKey;
          }
        }
      }
    }

    return writeControlPayload(daemon, payload, timeoutMs);
  };

  const resolveActiveTarget = async (
    explicitDeviceType?: PhoneDeviceType,
    explicitSerial?: string,
  ): Promise<{
    deviceType: PhoneDeviceType | null;
    serial?: string;
    mirrorStatus: Awaited<ReturnType<DeviceMirrorService["getStatus"]>>;
  }> => {
    const mirrorStatus = await mirror.getStatus();
    const readyAndroid = mirrorStatus.android.devices.filter((d) => d.state === "device");

    if (explicitDeviceType === "ios-continuity") {
      return { deviceType: "ios-continuity", mirrorStatus };
    }
    if (explicitDeviceType === "android-scrcpy") {
      const serial =
        explicitSerial && SAFE_ADB_SERIAL_RE.test(explicitSerial) && !explicitSerial.startsWith("-")
          ? explicitSerial
          : readyAndroid[0]?.serial;
      return {
        deviceType: "android-scrcpy",
        ...(serial ? { serial } : {}),
        mirrorStatus,
      };
    }

    if (mirrorStatus.iphoneMirroringWindowFound) {
      return { deviceType: "ios-continuity", mirrorStatus };
    }
    if (readyAndroid.length > 0) {
      const chosen =
        (explicitSerial ? readyAndroid.find((d) => d.serial === explicitSerial) : undefined) ??
        readyAndroid[0]!;
      return { deviceType: "android-scrcpy", serial: chosen.serial, mirrorStatus };
    }
    if (mirrorStatus.iphoneMirroringRunning) {
      return { deviceType: "ios-continuity", mirrorStatus };
    }
    return { deviceType: null, mirrorStatus };
  };

  const adbArgs = (serial: string | undefined, rest: readonly string[]): string[] => {
    if (serial && SAFE_ADB_SERIAL_RE.test(serial) && !serial.startsWith("-")) {
      return ["-s", serial, ...rest];
    }
    return [...rest];
  };

  const getStatus = async (): Promise<PhoneUseStatus> => {
    const [{ deviceType, mirrorStatus }, health, vlmHealth] = await Promise.all([
      resolveActiveTarget(),
      vision.checkHealth(),
      deps.visionAdvisor ? deps.visionAdvisor.checkHealth() : Promise.resolve(null),
    ]);

    const ready =
      deviceType === "ios-continuity"
        ? mirrorStatus.iphoneMirroringWindowFound &&
          mirrorStatus.permissions.screenRecording !== "denied" &&
          health.appleVisionAvailable
        : deviceType === "android-scrcpy"
          ? mirrorStatus.android.devices.some((d) => d.state === "device")
          : false;

    return {
      ok: true,
      platform: mirrorStatus.platform,
      activeDeviceType: deviceType,
      appleVisionAvailable: health.appleVisionAvailable,
      opencvAvailable: health.opencvAvailable,
      ...(health.opencvVersion ? { opencvVersion: health.opencvVersion } : {}),
      ...(vlmHealth
        ? {
            visionModelAvailable: vlmHealth.available,
            ...(vlmHealth.modelName ? { visionModelName: vlmHealth.modelName } : {}),
          }
        : {}),
      ready,
      permissions: mirrorStatus.permissions,
      iosWindowFound: mirrorStatus.iphoneMirroringWindowFound,
      androidDevices: mirrorStatus.android.devices.map((d) => ({
        serial: d.serial,
        state: d.state,
        ...(d.model ? { model: d.model } : {}),
        transport: d.transport,
      })),
      ...(discoveredAppsCache
        ? {
            discoveredApps: discoveredAppsCache.apps.map((a) => ({
              ...a,
              ...(a.iconCenter ? { iconCenter: [a.iconCenter[0], a.iconCenter[1]] as [number, number] } : {}),
            })),
            activePlatform: discoveredAppsCache.activePlatform,
            lastDiscoveryAt: discoveredAppsCache.lastDiscoveryAt,
          }
        : {}),
    };
  };

  const snapshotOnly: PhoneDriver["snapshotOnly"] = async (options) => {
    const { deviceType, serial } = await resolveActiveTarget(options?.deviceType, options?.serial);
    if (!deviceType) {
      return { ok: false, error: "no_active_phone_device" };
    }
    if (deviceType === "ios-continuity") {
      // Reuse active SCStream lossless PNG frame first so SCScreenshotManager never disconnects stream-ios!
      const liveFrame = await mirror.getLatestIosFramePng?.({ fresh: true, timeoutMs: 600 });
      if (liveFrame && liveFrame.png.length > 0) {
        const imgPath = await vision.allocateTempPngPath("ios-live-snap");
        await fs.writeFile(imgPath, liveFrame.png, { mode: 0o600 });
        const sha256 = createHash("sha256").update(liveFrame.png).digest("hex");
        return { ok: true, imagePath: imgPath, sha256 };
      }
      const snap = await vision.snapshotIos();
      if (!snap.ok) return { ok: false, error: snap.error ?? "ios_snapshot_failed" };
      return { ok: true, imagePath: snap.path, sha256: snap.sha256 };
    }

    const adbPath = resolveAdbExecutable(existsSync);
    const cap = await execAdbBinary(adbPath, adbArgs(serial, ["exec-out", "screencap", "-p"]), 8000);
    if (cap.code !== 0 || cap.stdout.length < 24) {
      return { ok: false, error: cap.stderr.trim() || "android_screencap_failed" };
    }
    const imgPath = await vision.allocateTempPngPath("android-snap");
    await fs.writeFile(imgPath, cap.stdout, { mode: 0o600 });
    const sha256 = createHash("sha256").update(cap.stdout).digest("hex");
    const dims = parsePngDimensions(cap.stdout);
    if (dims) lastAndroidDimensions = dims;
    return { ok: true, imagePath: imgPath, sha256 };
  };

  const observe = async (options: PhoneObserveOptions = {}): Promise<PhoneObserveResult> => {
    const startedMs = now().getTime();
    const { deviceType, serial } = await resolveActiveTarget(options.deviceType, options.serial);
    if (!deviceType) {
      return {
        ok: false,
        error: "no_active_phone_device",
        elapsedMs: 0,
        width: 0,
        height: 0,
        sha256: "",
        ocrEngine: "none",
        blocks: [],
        cards: [],
        humanGate: null,
      };
    }

    let width: number;
    let height: number;
    let sha256: string;
    let imagePath: string | undefined;
    let ocrEngine: string;
    let blocks: PhoneOcrBlock[] = [];

    if (deviceType === "ios-continuity") {
      // Prefer active SCStream's lossless PNG frame ("SNAP\n") so we NEVER invoke a competing SCScreenshotManager on the same window!
      const liveFrame = await mirror.getLatestIosFramePng?.({ fresh: true, timeoutMs: 600 });
      if (liveFrame && liveFrame.png.length > 0) {
        const tmpPngPath = await vision.allocateTempPngPath("ios-live");
        await fs.writeFile(tmpPngPath, liveFrame.png, { mode: 0o600 });
        const liveSha256 = createHash("sha256").update(liveFrame.png).digest("hex");
        const ocrRes = await vision.visionOcr({
          imagePath: tmpPngPath,
          fast: options.fast === true,
        });
        if (!ocrRes.ok) {
          return {
            ok: false,
            deviceType,
            error: ocrRes.error ?? "vision_ocr_failed",
            elapsedMs: ocrRes.elapsedMs,
            width: 0,
            height: 0,
            sha256: "",
            ocrEngine: ocrRes.engine,
            blocks: [],
            cards: [],
            humanGate: null,
          };
        }
        width = ocrRes.width || liveFrame.width;
        height = ocrRes.height || liveFrame.height;
        sha256 = ocrRes.sha256 || liveSha256;
        imagePath = tmpPngPath;
        ocrEngine = ocrRes.engine;
        blocks = ocrRes.blocks;
      } else {
        const outImagePath = await vision.allocateTempPngPath("ios-ocr");
        const ocrRes = await vision.visionOcr({
          outImagePath,
          fast: options.fast === true,
        });
        if (!ocrRes.ok) {
          return {
            ok: false,
            deviceType,
            error: ocrRes.error ?? "vision_ocr_failed",
            elapsedMs: ocrRes.elapsedMs,
            width: 0,
            height: 0,
            sha256: "",
            ocrEngine: ocrRes.engine,
            blocks: [],
            cards: [],
            humanGate: null,
          };
        }
        width = ocrRes.width;
        height = ocrRes.height;
        sha256 = ocrRes.sha256;
        imagePath = ocrRes.imagePath ?? outImagePath;
        ocrEngine = ocrRes.engine;
        blocks = ocrRes.blocks;
      }
    } else {
      const adbPath = resolveAdbExecutable(existsSync);
      const [capRes, dumpRes] = await Promise.all([
        execAdbBinary(adbPath, adbArgs(serial, ["exec-out", "screencap", "-p"]), 8000),
        execAdbBinary(
          adbPath,
          adbArgs(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"]),
          5000,
        ).catch(() => ({ code: 1, stdout: Buffer.alloc(0), stderr: "" })),
      ]);

      if (capRes.code !== 0 || capRes.stdout.length < 24) {
        return {
          ok: false,
          deviceType,
          error: capRes.stderr.trim() || "android_screencap_failed",
          elapsedMs: Math.max(1, now().getTime() - startedMs),
          width: 0,
          height: 0,
          sha256: "",
          ocrEngine: "none",
          blocks: [],
          cards: [],
          humanGate: null,
        };
      }

      const dims = parsePngDimensions(capRes.stdout) ?? lastAndroidDimensions;
      width = dims.width;
      height = dims.height;
      lastAndroidDimensions = dims;
      sha256 = createHash("sha256").update(capRes.stdout).digest("hex");
      imagePath = await vision.allocateTempPngPath("android-ocr");
      await fs.writeFile(imagePath, capRes.stdout, { mode: 0o600 });

      const ocrRes = await vision.visionOcr({
        imagePath,
        fast: options.fast === true,
      });
      if (ocrRes.ok && ocrRes.blocks.length > 0) {
        ocrEngine = `${ocrRes.engine}+uiautomator`;
        blocks = [...ocrRes.blocks];
      } else {
        ocrEngine = "uiautomator";
      }

      if (dumpRes.code === 0 && dumpRes.stdout.length > 0) {
        const xmlBlocks = parseAndroidUiAutomatorXml(
          dumpRes.stdout.toString("utf8"),
          width,
          height,
          blocks.length + 1,
        );
        // Merge non-overlapping XML text nodes when OCR missed any UI text
        for (const xb of xmlBlocks) {
          const duplicate = blocks.some(
            (eb) =>
              eb.text === xb.text &&
              Math.abs(eb.center[0] - xb.center[0]) < 0.08 &&
              Math.abs(eb.center[1] - xb.center[1]) < 0.03,
          );
          if (!duplicate) blocks.push(xb);
        }
      }
    }

    const capturedAt = now().toISOString();
    lastObservedBlocks = { atMs: now().getTime(), blocks };

    if (options.platform) {
      const preCls = classifyScreenState(blocks, options.platform, 0);
      const blockedForCards =
        preCls.state === "home_screen" ||
        preCls.state === "spotlight_search" ||
        preCls.state === "device_locked" ||
        preCls.state === "human_gate" ||
        preCls.state === "target_app_wrong_tab" ||
        preCls.state === "target_app_search_input" ||
        preCls.state === "target_app_job_detail" ||
        (preCls.detectedPlatform !== null && preCls.detectedPlatform !== options.platform);

      if (blockedForCards) {
        const elapsedMs = Math.max(1, now().getTime() - startedMs);
        return {
          ok: true,
          deviceType,
          elapsedMs,
          width,
          height,
          sha256,
          ...(imagePath ? { imagePath } : {}),
          ocrEngine,
          blocks,
          segmentedCards: [],
          cards: [],
          humanGate: preCls.humanGate ?? detectHumanGateFromBlocks(blocks),
          screenState: preCls.state,
          detectedPlatform: preCls.detectedPlatform,
        };
      }

      const segRes = await vision.segmentCards({
        imagePath,
        platform: options.platform,
        blocks,
        renderSom: options.renderSom === true,
      });
      const cards = segRes.humanGate
        ? []
        : parsePhoneJobCards(options.platform, segRes.cards, blocks, sha256, capturedAt);
      const classification = classifyScreenState(blocks, options.platform, cards.length);
      const elapsedMs = Math.max(1, now().getTime() - startedMs);
      return {
        ok: true,
        deviceType,
        elapsedMs,
        width,
        height,
        sha256,
        ...(imagePath ? { imagePath } : {}),
        ocrEngine,
        blocks,
        segmentedCards: segRes.cards,
        cards,
        humanGate: segRes.humanGate,
        ...(segRes.somPngBase64 ? { somPngBase64: segRes.somPngBase64 } : {}),
        screenState: classification.state,
        detectedPlatform: classification.detectedPlatform,
      };
    }

    const humanGate = detectHumanGateFromBlocks(blocks);
    const classification = classifyScreenState(blocks);
    const elapsedMs = Math.max(1, now().getTime() - startedMs);
    return {
      ok: true,
      deviceType,
      elapsedMs,
      width,
      height,
      sha256,
      ...(imagePath ? { imagePath } : {}),
      ocrEngine,
      blocks,
      cards: [],
      humanGate,
      screenState: classification.state,
      detectedPlatform: classification.detectedPlatform,
    };
  };

  const executeRawCoordinateTap = async (
    nx: number,
    ny: number,
    deviceTypeHint?: PhoneDeviceType,
    serialHint?: string,
  ): Promise<PhoneActionResult> => {
    const cx = clamp01(nx);
    const cy = clamp01(ny);
    const { deviceType, serial } = await resolveActiveTarget(deviceTypeHint, serialHint);
    if (!deviceType) return { ok: false, error: "no_active_phone_device" };

    if (deviceType === "ios-continuity") {
      return sendIosControlCommand({ type: "tap", nx: cx, ny: cy, button: "left" });
    }

    const adbPath = resolveAdbExecutable(existsSync);
    const px = Math.round(cx * lastAndroidDimensions.width);
    const py = Math.round(cy * lastAndroidDimensions.height);
    const res = await execAdbBinary(
      adbPath,
      adbArgs(serial, ["shell", "input", "tap", String(px), String(py)]),
      4000,
    );
    return res.code === 0
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "android_tap_failed" };
  };

  const tapByText: PhoneDriver["tapByText"] = async (targetText, options) => {
    const cleanedTarget = targetText.trim();
    if (!cleanedTarget) {
      return { ok: false, error: "empty_target_text" };
    }

    if (!options?.allowWriteAction) {
      const check = isForbiddenWriteActionText(cleanedTarget);
      if (check.blocked) {
        return {
          ok: false,
          blockedBySafety: true,
          reason: "confirm_action",
          error: `Blocked write action target: ${check.matched}`,
        };
      }
    }

    const obs = await observe({
      deviceType: options?.deviceType,
      serial: options?.serial,
      fast: true,
    });
    if (!obs.ok) {
      return { ok: false, error: obs.error ?? "observe_failed" };
    }

    const lowerTarget = cleanedTarget.toLowerCase();
    const exactMatches = obs.blocks.filter((b) => b.text.trim().toLowerCase() === lowerTarget);
    const substrMatches =
      exactMatches.length > 0
        ? exactMatches
        : obs.blocks.filter((b) => b.text.toLowerCase().includes(lowerTarget));

    const matchIndex = Math.max(0, options?.index ?? 0);
    const chosen = substrMatches[matchIndex];
    if (!chosen) {
      return { ok: false, error: "target_text_not_found" };
    }

    if (!options?.allowWriteAction) {
      const matchedSafety = isForbiddenWriteActionText(chosen.text);
      if (matchedSafety.blocked) {
        return {
          ok: false,
          blockedBySafety: true,
          reason: "confirm_action",
          matchedBlock: chosen,
          error: `Blocked write action button: ${matchedSafety.matched}`,
        };
      }
    }

    const tapRes = await executeRawCoordinateTap(
      chosen.center[0],
      chosen.center[1],
      obs.deviceType ?? options?.deviceType,
      options?.serial,
    );
    return {
      ...tapRes,
      matchedBlock: chosen,
    };
  };

  const tap: PhoneDriver["tap"] = async (options) => {
    if (typeof options.targetText === "string" && options.targetText.trim().length > 0) {
      return tapByText(options.targetText, {
        index: options.index,
        deviceType: options.deviceType,
        serial: options.serial,
        allowWriteAction: options.allowWriteAction,
      });
    }
    if (typeof options.x !== "number" || typeof options.y !== "number") {
      return { ok: false, error: "coordinates_or_target_text_required" };
    }

    // Safety guard: if coordinate lands inside a recently observed forbidden CTA block, refuse tap
    if (
      !options.allowWriteAction &&
      lastObservedBlocks &&
      now().getTime() - lastObservedBlocks.atMs <= 12_000
    ) {
      const hitForbidden = lastObservedBlocks.blocks.find(
        (b) =>
          options.x! >= b.bbox[0] - 0.01 &&
          options.x! <= b.bbox[2] + 0.01 &&
          options.y! >= b.bbox[1] - 0.01 &&
          options.y! <= b.bbox[3] + 0.01 &&
          isForbiddenWriteActionText(b.text).blocked,
      );
      if (hitForbidden) {
        return {
          ok: false,
          blockedBySafety: true,
          reason: "confirm_action",
          matchedBlock: hitForbidden,
          error: "Blocked coordinate tap over write-action button",
        };
      }
    }

    return executeRawCoordinateTap(options.x, options.y, options.deviceType, options.serial);
  };

  const swipe: PhoneDriver["swipe"] = async (options) => {
    const fromX = clamp01(options.from[0]);
    const fromY = clamp01(options.from[1]);
    const toX = clamp01(options.to[0]);
    const toY = clamp01(options.to[1]);
    const durationMs = Math.min(1200, Math.max(120, Math.round(options.durationMs ?? 320)));

    const { deviceType, serial } = await resolveActiveTarget(options.deviceType, options.serial);
    if (!deviceType) return { ok: false, error: "no_active_phone_device" };

    if (deviceType === "ios-continuity") {
      return sendIosControlCommand(
        { type: "swipe", fromX, fromY, toX, toY, durationMs },
        durationMs + 3500,
      );
    }

    const adbPath = resolveAdbExecutable(existsSync);
    const x1 = Math.round(fromX * lastAndroidDimensions.width);
    const y1 = Math.round(fromY * lastAndroidDimensions.height);
    const x2 = Math.round(toX * lastAndroidDimensions.width);
    const y2 = Math.round(toY * lastAndroidDimensions.height);
    const res = await execAdbBinary(
      adbPath,
      adbArgs(serial, [
        "shell",
        "input",
        "swipe",
        String(x1),
        String(y1),
        String(x2),
        String(y2),
        String(durationMs),
      ]),
      durationMs + 4000,
    );
    return res.code === 0
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "android_swipe_failed" };
  };

  const type: PhoneDriver["type"] = async (options) => {
    const text = options.text;
    if (!text) return { ok: false, error: "empty_text" };
    if (!isForbiddenWriteActionText(text).blocked) {
      // Allowed search/filter text input
    }
    const { deviceType, serial } = await resolveActiveTarget(options.deviceType, options.serial);
    if (!deviceType) return { ok: false, error: "no_active_phone_device" };

    if (deviceType === "ios-continuity") {
      const textRes = await sendIosControlCommand({
        type: "text",
        text,
        ...(options.mode ? { mode: options.mode } : {}),
      });
      if (!textRes.ok) return textRes;
      if (options.submit) {
        return sendIosControlCommand({ type: "key", key: "Enter", activate: true });
      }
      return { ok: true };
    }

    const adbPath = resolveAdbExecutable(existsSync);
    const isAsciiSafe = /^[\x20-\x7e]+$/.test(text);
    if (isAsciiSafe) {
      const escaped = text.replace(/ /g, "%s").replace(/(["'`$\\;&|<>()*?!])/g, "\\$1");
      const res = await execAdbBinary(
        adbPath,
        adbArgs(serial, ["shell", "input", "text", escaped]),
        5000,
      );
      if (res.code !== 0) {
        return { ok: false, error: res.stderr.trim() || "android_type_failed" };
      }
    } else {
      // Unicode / CJK input via Android 10+ clipboard service + KEYCODE_PASTE (279)
      const clipRes = await execAdbBinary(
        adbPath,
        adbArgs(serial, ["shell", "cmd", "clipboard", "set-text", text]),
        4000,
      );
      if (clipRes.code !== 0) {
        return { ok: false, error: clipRes.stderr.trim() || "android_clipboard_failed" };
      }
      const pasteRes = await execAdbBinary(
        adbPath,
        adbArgs(serial, ["shell", "input", "keyevent", "279"]),
        4000,
      );
      if (pasteRes.code !== 0) {
        return { ok: false, error: pasteRes.stderr.trim() || "android_paste_failed" };
      }
    }

    if (options.submit) {
      await execAdbBinary(adbPath, adbArgs(serial, ["shell", "input", "keyevent", "66"]), 3000);
    }
    return { ok: true };
  };

  const key: PhoneDriver["key"] = async (options) => {
    const { deviceType, serial } = await resolveActiveTarget(options.deviceType, options.serial);
    if (!deviceType) return { ok: false, error: "no_active_phone_device" };

    if (deviceType === "ios-continuity") {
      if (options.key === "enter") {
        return sendIosControlCommand({ type: "key", key: "Enter", activate: true });
      }
      if (options.key === "escape") {
        return sendIosControlCommand({ type: "key", key: "Escape", activate: true });
      }
      if (options.key === "clear") {
        return sendIosControlCommand({ type: "action", action: "clear", activate: true });
      }
      return sendIosControlCommand({ type: "action", action: options.key, activate: true });
    }

    const adbPath = resolveAdbExecutable(existsSync);
    if (options.key === "clear") {
      await execAdbBinary(
        adbPath,
        adbArgs(serial, ["shell", "input", "keycombination", "113", "29"]),
        3000,
      );
      const delRes = await execAdbBinary(
        adbPath,
        adbArgs(serial, ["shell", "input", "keyevent", "67"]),
        3000,
      );
      return delRes.code === 0
        ? { ok: true }
        : { ok: false, error: delRes.stderr.trim() || "android_clear_failed" };
    }

    const keycodeMap: Record<Exclude<PhoneKeyOptions["key"], "clear">, string> = {
      home: "3",
      back: "4",
      switcher: "187",
      enter: "66",
      spotlight: "84",
      escape: "111",
    };
    const res = await execAdbBinary(
      adbPath,
      adbArgs(serial, ["shell", "input", "keyevent", keycodeMap[options.key]]),
      4000,
    );
    return res.code === 0
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "android_key_failed" };
  };

  const listAndroidPackages = async (serialHint?: string): Promise<Set<string>> => {
    const { serial } = await resolveActiveTarget("android-scrcpy", serialHint);
    const adbPath = resolveAdbExecutable(existsSync);
    const res = await execAdbBinary(
      adbPath,
      adbArgs(serial, ["shell", "pm", "list", "packages"]),
      5000,
    );
    const packages = new Set<string>();
    if (res.code !== 0) return packages;
    for (const line of res.stdout.toString("utf8").split(/\r?\n/)) {
      const m = line.trim().match(/^package:([a-zA-Z0-9._]+)$/);
      if (m?.[1]) packages.add(m[1]);
    }
    return packages;
  };

  const getAndroidForegroundPackage = async (serialHint?: string): Promise<string | null> => {
    const { serial } = await resolveActiveTarget("android-scrcpy", serialHint);
    const adbPath = resolveAdbExecutable(existsSync);
    const res = await execAdbBinary(
      adbPath,
      adbArgs(serial, ["shell", "dumpsys", "activity", "activities"]),
      5000,
    );
    if (res.code !== 0) return null;
    const output = res.stdout.toString("utf8");
    const match = output.match(
      /(?:topResumedActivity|mResumedActivity|ResumedActivity)\s*[:=][^\n]*?\s([a-zA-Z0-9._]+)\/[^\s}]+/,
    );
    return match?.[1] ?? null;
  };

  const launchAndroidPackage = async (
    pkg: string,
    serialHint?: string,
  ): Promise<PhoneActionResult> => {
    if (!SAFE_ANDROID_PACKAGE_RE.test(pkg)) {
      return { ok: false, error: "invalid_android_package" };
    }
    const { serial } = await resolveActiveTarget("android-scrcpy", serialHint);
    const adbPath = resolveAdbExecutable(existsSync);
    const res = await execAdbBinary(
      adbPath,
      adbArgs(serial, [
        "shell",
        "monkey",
        "-p",
        pkg,
        "-c",
        "android.intent.category.LAUNCHER",
        "1",
      ]),
      6000,
    );
    return res.code === 0
      ? { ok: true }
      : { ok: false, error: res.stderr.trim() || "android_launch_failed" };
  };

  const updateDiscoveryCache = (
    apps: readonly PhoneDiscoveredApp[],
    activePlatform: PhonePlatform | null,
    checkedAt?: string,
  ): void => {
    discoveredAppsCache = {
      apps: apps.map((a) => ({
        ...a,
        ...(a.iconCenter ? { iconCenter: [a.iconCenter[0], a.iconCenter[1]] as [number, number] } : {}),
      })),
      activePlatform,
      lastDiscoveryAt: checkedAt ?? now().toISOString(),
    };
  };

  const close = async (): Promise<void> => {
    closed = true;
    stopControlDaemon();
    await vision.close?.();
    await vision.dispose();
  };

  return {
    getStatus,
    snapshotOnly,
    observe,
    tap,
    tapByText,
    swipe,
    type,
    key,
    listAndroidPackages,
    getAndroidForegroundPackage,
    launchAndroidPackage,
    updateDiscoveryCache,
    close,
  };
}
