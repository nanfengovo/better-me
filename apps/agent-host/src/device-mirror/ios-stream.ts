import { execFile as nodeExecFile, spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync as nodeExistsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDarwinScreenCaptureKitSupported } from "./darwin-usb-probe.js";
import {
  STREAM_FLAG_LOSSLESS_PNG,
  type MirrorClientControlMessage,
  type MirrorWsConnection,
} from "./ws-server.js";

export { isDarwinScreenCaptureKitSupported };

export interface IosHelperExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface IosStreamEngineDeps {
  execPath?: string;
  platform?: NodeJS.Platform;
  osRelease?: string;
  existsSync?: (target: string) => boolean;
  readFile?: (target: string) => Promise<string>;
  cacheDir?: string;
  swiftSourceCandidates?: readonly string[];
  execFile?: (file: string, args: readonly string[], options: { timeoutMs: number }) => Promise<IosHelperExecResult>;
  spawnProcess?: (file: string, args: readonly string[]) => ChildProcess;
}

export interface IosHelperWindowStatus {
  pid: number;
  windowId: number;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isOnscreen?: boolean;
}

export interface IosHelperFullStatus {
  iphoneMirroringAppInstalled: boolean;
  iphoneMirroringRunning: boolean;
  iphoneMirroringWindowFound: boolean;
  quickTimeInstalled: boolean;
  usbIosDevices: Array<{ name: string; serialSuffix?: string; productId?: string }>;
  permissions: {
    screenRecording: "granted" | "denied" | "unknown";
    accessibility: "granted" | "denied" | "unknown";
  };
  window: IosHelperWindowStatus | null;
}

export interface IosStreamSessionHandle {
  close: () => void;
}

function buildSanitizedMacEnv(): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: os.homedir(),
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
  };
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  { timeoutMs }: { timeoutMs: number },
): Promise<IosHelperExecResult> {
  return new Promise((resolve) => {
    nodeExecFile(
      file,
      [...args],
      {
        timeout: Math.min(Math.max(200, timeoutMs), 30_000),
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

// The packaged Agent Host uses ELECTRON_RUN_AS_NODE, where resourcesPath
// can be absent. Both capture and OCR must use the same shipped executable.
export function resolvePackagedMirrorHelper(execPath = process.execPath): string | null {
  if (!path.posix.isAbsolute(execPath) || !/\/Contents\/MacOS\/BetterMe(?: QA| Dev)?$/u.test(execPath)) return null;
  return path.posix.resolve(path.posix.dirname(execPath), "../Resources/app.asar.unpacked/dist/native/iphone-mirror-helper");
}

export function resolveAgentHostSwiftCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.BETTERME_IPHONE_MIRROR_SWIFT && path.isAbsolute(process.env.BETTERME_IPHONE_MIRROR_SWIFT)) {
    candidates.push(process.env.BETTERME_IPHONE_MIRROR_SWIFT);
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === "string" && resourcesPath) {
    candidates.push(
      path.join(resourcesPath, "app.asar.unpacked", "src/native/iphone-mirror-helper.swift"),
      path.join(resourcesPath, "src/native/iphone-mirror-helper.swift"),
    );
  }
  try {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(
      // From apps/agent-host/src/device-mirror -> apps/desktop/src/native/iphone-mirror-helper.swift
      path.resolve(moduleDir, "../../../desktop/src/native/iphone-mirror-helper.swift"),
      // From apps/desktop/dist/runtime -> apps/desktop/src/native/iphone-mirror-helper.swift
      path.resolve(moduleDir, "../../src/native/iphone-mirror-helper.swift"),
      path.resolve(moduleDir, "../src/native/iphone-mirror-helper.swift"),
    );
  } catch {
    // Ignore import.meta resolution failures.
  }
  candidates.push(
    path.resolve(process.cwd(), "apps/desktop/src/native/iphone-mirror-helper.swift"),
    path.resolve(process.cwd(), "../desktop/src/native/iphone-mirror-helper.swift"),
    path.resolve(process.cwd(), "src/native/iphone-mirror-helper.swift"),
  );
  return [...new Set(candidates)];
}

export function parseSwiftStreamBinaryPackets(
  chunk: Buffer,
  carry: Buffer,
  onPacket: (packet: { type: number; flags: number; ptsMs: number; payload: Buffer }) => void,
): Buffer {
  let buf = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
  while (buf.length >= 12) {
    const type = buf[0]!;
    const flags = buf[1]!;
    const ptsMs = buf.readUInt32BE(2);
    const length = buf.readUInt32BE(6);
    if (length > 16 * 1024 * 1024) {
      // Corrupted stream frame guard
      return Buffer.alloc(0);
    }
    if (buf.length < 12 + length) break;
    const payload = buf.subarray(12, 12 + length);
    buf = buf.subarray(12 + length);
    onPacket({ type, flags, ptsMs, payload });
  }
  return buf.length > 0 ? Buffer.from(buf) : Buffer.alloc(0);
}

export function parseIosHelperStatusOutput(stdout: string): IosHelperFullStatus | null {
  if (!stdout.trim()) return null;
  try {
    const data = JSON.parse(stdout) as Record<string, unknown>;
    const perms = (data.permissions ?? {}) as Record<string, unknown>;
    const normPerm = (v: unknown): "granted" | "denied" | "unknown" =>
      v === "granted" || v === "denied" || v === "unknown" ? v : "unknown";

    const usb: Array<{ name: string; serialSuffix?: string; productId?: string }> = [];
    if (Array.isArray(data.usbIosDevices)) {
      for (const item of data.usbIosDevices) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.name === "string" && rec.name.trim()) {
          usb.push({
            name: rec.name.trim(),
            ...(typeof rec.serialSuffix === "string" && rec.serialSuffix
              ? { serialSuffix: rec.serialSuffix.replace(/[^A-Za-z0-9]/g, "").slice(-4) }
              : {}),
            ...(typeof rec.productId === "string" && rec.productId ? { productId: rec.productId } : {}),
          });
        }
      }
    }

    let parsedWindow: IosHelperWindowStatus | null = null;
    if (data.window && typeof data.window === "object") {
      const w = data.window as Record<string, unknown>;
      if (
        typeof w.windowId === "number" &&
        typeof w.width === "number" &&
        typeof w.height === "number" &&
        Number.isFinite(w.width) &&
        Number.isFinite(w.height)
      ) {
        parsedWindow = {
          pid: typeof w.pid === "number" ? w.pid : 0,
          windowId: w.windowId,
          title: typeof w.title === "string" ? w.title : "iPhone镜像",
          // Preserve negative multi-monitor coordinates cleanly!
          x: typeof w.x === "number" && Number.isFinite(w.x) ? w.x : 0,
          y: typeof w.y === "number" && Number.isFinite(w.y) ? w.y : 0,
          width: w.width,
          height: w.height,
          ...(typeof w.isOnscreen === "boolean" ? { isOnscreen: w.isOnscreen } : {}),
        };
      }
    }

    return {
      iphoneMirroringAppInstalled: Boolean(data.iphoneMirroringAppInstalled),
      iphoneMirroringRunning: Boolean(data.iphoneMirroringRunning),
      iphoneMirroringWindowFound: Boolean(data.iphoneMirroringWindowFound),
      quickTimeInstalled: Boolean(data.quickTimeInstalled),
      usbIosDevices: usb,
      permissions: {
        screenRecording: normPerm(perms.screenRecording),
        accessibility: normPerm(perms.accessibility),
      },
      window: parsedWindow,
    };
  } catch {
    return null;
  }
}

export interface IosLivePngFrame {
  png: Buffer;
  width: number;
  height: number;
  capturedAt: number;
  windowId?: number;
  frameId?: number;
  streamGeneration?: number;
}

export interface IosMirrorAnchorRect {
  screenX: number;
  screenY: number;
  width: number;
  height: number;
}

function extractPngDimensions(buf: Buffer): { width: number; height: number } | null {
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

export function createIosStreamEngine(deps: IosStreamEngineDeps = {}) {
  const platform = deps.platform ?? process.platform;
  const osRelease = deps.osRelease ?? os.release();
  const existsSync = deps.existsSync ?? nodeExistsSync;
  const readFile = deps.readFile ?? ((target: string) => fs.readFile(target, "utf8"));
  const execFile = deps.execFile ?? defaultExecFile;
  const spawnProcess =
    deps.spawnProcess ??
    ((file: string, args: readonly string[]) =>
      nodeSpawn(file, [...args], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: buildSanitizedMacEnv(),
      }));

  const defaultCacheRoot =
    deps.cacheDir ??
    path.join(os.homedir(), "Library", "Application Support", "BetterMe", "native-helper");

  const packagedHelper = resolvePackagedMirrorHelper(deps.execPath);
  let compiledBinaryPath: string | null = null;
  let compilePromise: Promise<{ binaryPath: string | null; error?: string }> | null = null;
  let activeStreamChild: ChildProcess | null = null;
  let activeStreamDims: { width: number; height: number } = { width: 588, height: 1298 };
  let latestPngFrame: IosLivePngFrame | null = null;
  let latestAnchorRect: IosMirrorAnchorRect | null = null;
  let streamGeneration = 0;
  let activeWindowId: number | undefined;
  let nextSnapshotId = 0;
  const snapshots = new Map<number, {
    requestedAt: number;
    finish: (frame: IosLivePngFrame | null) => void;
  }>();

  function setActiveStream(child: ChildProcess | null) {
    const previous = activeStreamChild;
    if (previous && previous !== child) {
      try { previous.stdin?.end(); } catch { /* ignore */ }
      try {
        if (previous.exitCode === null && previous.signalCode === null) {
          previous.kill("SIGTERM");
        }
      } catch { /* ignore */ }
    }
    for (const pending of snapshots.values()) pending.finish(null);
    latestPngFrame = null;
    activeWindowId = undefined;
    activeStreamChild = child;
    streamGeneration++;
  }

  const getLatestIosFramePng = async (options?: {
    fresh?: boolean;
    timeoutMs?: number;
  }): Promise<IosLivePngFrame | null> => {
    const proc = activeStreamChild;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return null;
    if (!options?.fresh && latestPngFrame && Date.now() - latestPngFrame.capturedAt <= 15_000) {
      return latestPngFrame;
    }
    const input = proc.stdin;
    if (!input?.writable || input.destroyed || !activeWindowId) return null;
    const timeoutMs = Math.min(Math.max(50, options?.timeoutMs ?? 600), 5000);
    const requestId = nextSnapshotId = (nextSnapshotId % 0xffffffff) + 1;
    return new Promise((resolve) => {
      const finish = (frame: IosLivePngFrame | null) => {
        if (!snapshots.delete(requestId)) return;
        clearTimeout(timer);
        resolve(frame);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      snapshots.set(requestId, { requestedAt: Date.now(), finish });
      try {
        input.write("SNAP " + requestId + "\n", error => { if (error) finish(null); });
      } catch {
        finish(null);
      }
    });
  };

  // Only a correlated helper reply can satisfy an observation. Preview PNGs,
  // including delayed sharpening packets, have no proof of capture time.
  function acceptSnapshot(requestId: number, payload: Buffer) {
    const pending = snapshots.get(requestId);
    if (!pending || payload.length < 16) return;
    const capturedAt = Number(payload.readBigUInt64BE(0));
    const windowId = payload.readUInt32BE(8);
    const frameId = payload.readUInt32BE(12);
    const png = payload.subarray(16);
    const dims = extractPngDimensions(png);
    if (!dims || !frameId || windowId !== activeWindowId ||
        capturedAt < pending.requestedAt || capturedAt > Date.now() + 5) {
      pending.finish(null);
      return;
    }
    pending.finish({ png: Buffer.from(png), ...dims, capturedAt, frameId, windowId, streamGeneration });
  }

  const findSwiftSourcePath = (): string | null => {
    const candidates = deps.swiftSourceCandidates ?? resolveAgentHostSwiftCandidates();
    for (const candidate of candidates) {
      if (candidate && existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  };

  const hasScreenCaptureKitSupport = (): boolean => {
    if (!isDarwinScreenCaptureKitSupported(platform, osRelease)) return false;
    if (packagedHelper) return existsSync(packagedHelper);
    if (compiledBinaryPath && existsSync(compiledBinaryPath)) return true;
    return findSwiftSourcePath() !== null && existsSync("/usr/bin/swiftc");
  };

  const isHelperBinaryReady = (): boolean => {
    const binary = packagedHelper ?? compiledBinaryPath;
    return Boolean(binary && existsSync(binary));
  };

  const ensureHelperBinary = async (): Promise<{ binaryPath: string | null; error?: string }> => {
    if (platform !== "darwin") {
      return { binaryPath: null, error: "macOS only" };
    }
    if (packagedHelper) {
      return existsSync(packagedHelper)
        ? { binaryPath: packagedHelper }
        : { binaryPath: null, error: "应用内缺少 iPhone 镜像组件，请重新安装 BetterMe。" };
    }
    if (compiledBinaryPath && existsSync(compiledBinaryPath)) {
      return { binaryPath: compiledBinaryPath };
    }
    if (compilePromise) return compilePromise;

    compilePromise = (async () => {
      let swiftSource: string | null = null;
      const candidates = deps.swiftSourceCandidates ?? resolveAgentHostSwiftCandidates();
      for (const candidate of candidates) {
        try {
          swiftSource = await readFile(candidate);
          if (swiftSource.trim().length > 0) break;
        } catch {
          // Continue searching candidate paths.
        }
      }
      if (!swiftSource) {
        return { binaryPath: null, error: "Native Swift helper source not found." };
      }

      const hash = createHash("sha256").update(swiftSource).digest("hex").slice(0, 16);
      let cacheDir = defaultCacheRoot;
      try {
        await fs.mkdir(cacheDir, { recursive: true, mode: 0o700 });
      } catch {
        cacheDir = path.join(os.tmpdir(), "betterme-native-helper");
        await fs.mkdir(cacheDir, { recursive: true, mode: 0o700 });
      }

      const hashedBin = path.join(cacheDir, `iphone-mirror-helper-${hash}`);
      const canonicalBin = path.join(cacheDir, "iphone-mirror-helper");

      if (existsSync(hashedBin)) {
        compiledBinaryPath = hashedBin;
        await fs
          .copyFile(hashedBin, canonicalBin)
          .then(() => fs.chmod(canonicalBin, 0o700))
          .catch(() => {});
        return { binaryPath: hashedBin };
      }

      const uniqueTag = `${process.pid}-${Date.now()}`;
      const tmpSwift = path.join(cacheDir, `iphone-mirror-helper-${hash}-${uniqueTag}.swift`);
      const tmpBin = path.join(cacheDir, `iphone-mirror-helper-${hash}-${uniqueTag}.tmp`);

      try {
        await fs.writeFile(tmpSwift, swiftSource, { encoding: "utf8", mode: 0o600 });
        const res = await execFile("/usr/bin/swiftc", ["-O", tmpSwift, "-o", tmpBin], { timeoutMs: 28_000 });
        if (res.code !== 0 || !existsSync(tmpBin)) {
          const errText = (res.stderr || res.stdout || "swiftc compilation failed").trim().slice(0, 400);
          return { binaryPath: null, error: errText };
        }
        await fs.chmod(tmpBin, 0o700);
        await fs.rename(tmpBin, hashedBin);
        await fs
          .copyFile(hashedBin, canonicalBin)
          .then(() => fs.chmod(canonicalBin, 0o700))
          .catch(() => {});
        compiledBinaryPath = hashedBin;
        return { binaryPath: hashedBin };
      } catch (err) {
        return {
          binaryPath: null,
          error: err instanceof Error ? err.message : "Failed to compile Swift helper.",
        };
      } finally {
        await fs.rm(tmpSwift, { force: true }).catch(() => {});
        await fs.rm(tmpBin, { force: true }).catch(() => {});
      }
    })().finally(() => {
      compilePromise = null;
    });

    return compilePromise;
  };

  const queryHelperStatus = async (): Promise<IosHelperFullStatus | null> => {
    if (platform !== "darwin") return null;
    const helper = await ensureHelperBinary();
    if (!helper.binaryPath) return null;
    const res = await execFile(helper.binaryPath, ["status"], { timeoutMs: 5000 });
    if (res.code !== 0) return null;
    return parseIosHelperStatusOutput(res.stdout);
  };

  const buildHideBehindArgs = (options?: { parkX?: number; parkY?: number }): string[] => {
    if (
      options &&
      typeof options.parkX === "number" &&
      Number.isFinite(options.parkX) &&
      typeof options.parkY === "number" &&
      Number.isFinite(options.parkY)
    ) {
      return [
        "hide-behind",
        "--park-x",
        String(Math.round(options.parkX)),
        "--park-y",
        String(Math.round(options.parkY)),
      ];
    }
    return ["hide-behind"];
  };

  const hideNativeWindow = async (options?: {
    parkX?: number;
    parkY?: number;
  }): Promise<{
    ok: boolean;
    activatedApp?: string | null;
    error?: string;
  }> => {
    if (platform !== "darwin") {
      return { ok: false, error: "macOS only" };
    }
    const helper = await ensureHelperBinary();
    if (!helper.binaryPath) {
      return { ok: false, error: helper.error ?? "Native Swift helper unavailable" };
    }
    const res = await execFile(helper.binaryPath, buildHideBehindArgs(options), { timeoutMs: 3500 });
    if (res.code !== 0) {
      return { ok: false, error: res.stderr.trim() || "Failed to hide native window behind host app" };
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
  };

  const showNativeWindow = async (): Promise<{
    ok: boolean;
    error?: string;
  }> => {
    if (platform !== "darwin") {
      return { ok: false, error: "macOS only" };
    }
    const helper = await ensureHelperBinary();
    if (!helper.binaryPath) {
      return { ok: false, error: helper.error ?? "Native Swift helper unavailable" };
    }
    const res = await execFile(helper.binaryPath, ["show-native"], { timeoutMs: 3500 });
    if (res.code !== 0) {
      return { ok: false, error: res.stderr.trim() || "Failed to show native mirror window" };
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
  };

  const startSession = async (
    conn: MirrorWsConnection,
    params: { fps?: number; maxDim?: number },
  ): Promise<IosStreamSessionHandle> => {
    const fps = Math.min(Math.max(params.fps ?? 60, 15), 60);
    const maxDim = Math.min(Math.max(params.maxDim ?? 2160, 360), 2560);

    let closed = false;
    let streamChild: ChildProcess | null = null;
    let controlChild: ChildProcess | null = null;
    let controlStdoutBuf = "";
    type ControlAckResult = { ok: boolean; error?: string };
    let nextControlId = 1;
    let inFlightControl: {
      id: number;
      resolvers: Array<(res: ControlAckResult) => void>;
      timer: ReturnType<typeof setTimeout>;
    } | null = null;
    const queuedControls: Array<{
      msg: MirrorClientControlMessage;
      resolvers: Array<(res: ControlAckResult) => void>;
    }> = [];

    const flushControlQueue = (errorCode: string) => {
      if (inFlightControl) {
        const active = inFlightControl;
        inFlightControl = null;
        clearTimeout(active.timer);
        for (const resolve of active.resolvers) {
          resolve({ ok: false, error: errorCode });
        }
      }
      while (queuedControls.length > 0) {
        const item = queuedControls.shift()!;
        for (const resolve of item.resolvers) {
          resolve({ ok: false, error: errorCode });
        }
      }
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      flushControlQueue("session_closed");

      if (streamChild) {
        const proc = streamChild;
        streamChild = null;
        if (activeStreamChild === proc) {
          setActiveStream(null);
        } else {
          try {
            proc.stdin?.end();
          } catch {
            // Ignore pipe error.
          }
          try {
            if (proc.exitCode === null && proc.signalCode === null) {
              proc.kill("SIGTERM");
            }
          } catch {
            // Ignore kill error.
          }
        }
      }

      if (controlChild) {
        const proc = controlChild;
        controlChild = null;
        try {
          proc.stdin?.end();
        } catch {
          // Ignore pipe error.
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

    conn.onClose(cleanup);

    conn.sendJson({
      type: "status",
      state: "connecting",
      message: "正在初始化 macOS ScreenCaptureKit 高帧率镜像引擎…",
    });

    if (!isDarwinScreenCaptureKitSupported(platform, osRelease)) {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "unsupported_platform",
        message: "iOS Continuity 直连镜像需要 macOS 13.0 及以上系统。",
      });
      conn.close(1008, "unsupported_platform");
      return { close: cleanup };
    }

    const helperInfo = await ensureHelperBinary();
    if (closed || conn.closed) {
      cleanup();
      return { close: cleanup };
    }
    if (!helperInfo.binaryPath) {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "helper_compile_failed",
        message: helperInfo.error ?? "Swift 原生采集组件编译失败。",
      });
      conn.close(1011, "helper_compile_failed");
      return { close: cleanup };
    }

    const binaryPath = helperInfo.binaryPath;

    // Ensure iPhone Mirroring.app window is awake if not yet open
    const preStatusRes = await execFile(binaryPath, ["status"], { timeoutMs: 2500 });
    const preStatus = preStatusRes.code === 0 ? parseIosHelperStatusOutput(preStatusRes.stdout) : null;
    if (closed || conn.closed) {
      cleanup();
      return { close: cleanup };
    }

    if (preStatus && preStatus.permissions.screenRecording === "denied") {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "screen_recording_denied",
        message: "尚未授予「屏幕录制」权限，请在系统设置中授权后重试。",
      });
      conn.close(1008, "screen_recording_denied");
      return { close: cleanup };
    }

    if (!preStatus?.iphoneMirroringWindowFound && preStatus?.iphoneMirroringAppInstalled !== false) {
      await execFile(binaryPath, ["launch"], { timeoutMs: 4500 });
      if (closed || conn.closed) {
        cleanup();
        return { close: cleanup };
      }
    }

    // Park before capture starts, including when the first frame never arrives.
    await hideNativeWindow().catch(() => {});
    if (closed || conn.closed) {
      cleanup();
      return { close: cleanup };
    }

    const ensureControlDaemon = (): ChildProcess | null => {
      if (closed) return null;
      if (controlChild && controlChild.exitCode === null && controlChild.signalCode === null) {
        return controlChild;
      }
      const daemon = spawnProcess(binaryPath, ["control-daemon", "--single-window"]);
      daemon.stderr?.resume();
      controlChild = daemon;
      controlStdoutBuf = "";

      daemon.stdout?.setEncoding("utf8");
      daemon.stdout?.on("data", (chunk: string) => {
        controlStdoutBuf += chunk;
        let nl = controlStdoutBuf.indexOf("\n");
        while (nl >= 0) {
          const line = controlStdoutBuf.slice(0, nl).trim();
          controlStdoutBuf = controlStdoutBuf.slice(nl + 1);
          nl = controlStdoutBuf.indexOf("\n");
          if (!line) continue;
          let parsed: { id?: unknown; ok?: unknown; error?: unknown } | null;
          try {
            parsed = JSON.parse(line) as { id?: unknown; ok?: unknown; error?: unknown };
          } catch {
            parsed = null;
          }
          const active = inFlightControl;
          if (!active) continue;
          if (parsed && typeof parsed.id === "number" && parsed.id !== active.id) {
            continue;
          }
          inFlightControl = null;
          clearTimeout(active.timer);
          const result: ControlAckResult = parsed
            ? { ok: Boolean(parsed.ok), ...(typeof parsed.error === "string" ? { error: parsed.error } : {}) }
            : { ok: false, error: "invalid_daemon_response" };
          for (const resolve of active.resolvers) {
            resolve(result);
          }
          pumpControlQueue();
        }
      });

      daemon.on("exit", () => {
        if (controlChild === daemon) {
          controlChild = null;
          flushControlQueue("control_daemon_exited");
        }
      });
      daemon.on("error", () => {
        if (controlChild === daemon) {
          controlChild = null;
          flushControlQueue("control_daemon_error");
        }
      });

      return daemon;
    };

    const pumpControlQueue = (): void => {
      if (closed || inFlightControl || queuedControls.length === 0) return;
      const daemon = ensureControlDaemon();
      if (!daemon || !daemon.stdin || daemon.stdin.destroyed) {
        flushControlQueue("control_daemon_unavailable");
        return;
      }
      const next = queuedControls.shift()!;
      const id = nextControlId++;
      const entry = {
        id,
        resolvers: next.resolvers,
        timer: setTimeout(() => {
          if (inFlightControl === entry) {
            inFlightControl = null;
            for (const resolve of entry.resolvers) {
              resolve({ ok: false, error: "control_timeout" });
            }
            pumpControlQueue();
          }
        }, 1500),
      };
      inFlightControl = entry;
      try {
        daemon.stdin.write(JSON.stringify({ ...next.msg, background: true, id }) + "\n");
      } catch {
        if (inFlightControl === entry) {
          inFlightControl = null;
          clearTimeout(entry.timer);
        }
        for (const resolve of entry.resolvers) {
          resolve({ ok: false, error: "control_write_failed" });
        }
        pumpControlQueue();
      }
    };

    const sendToControlDaemon = (msg: MirrorClientControlMessage): Promise<ControlAckResult> => {
      const daemon = ensureControlDaemon();
      if (!daemon || !daemon.stdin || daemon.stdin.destroyed) {
        return Promise.resolve({ ok: false, error: "control_daemon_unavailable" });
      }

      // Coalesce high-frequency move/wheel/anchor updates while a command is currently executing in Swift
      // so pointer drags and trackpad scrolls track 1:1 with zero FIFO queue lag!
      if (inFlightControl) {
        if (msg.type === "pointerMove") {
          for (let i = queuedControls.length - 1; i >= 0; i -= 1) {
            const candidate = queuedControls[i]!;
            if (candidate.msg.type === "pointerMove") {
              candidate.msg = msg;
              return new Promise((resolve) => {
                candidate.resolvers.push(resolve);
              });
            }
            if (
              candidate.msg.type === "pointerDown" ||
              candidate.msg.type === "pointerUp" ||
              candidate.msg.type === "action"
            ) {
              break;
            }
          }
        } else if (msg.type === "wheel") {
          const last = queuedControls.at(-1);
          if (last && last.msg.type === "wheel") {
            const sumX = Math.max(-480, Math.min(480, last.msg.deltaX + msg.deltaX));
            const sumY = Math.max(-480, Math.min(480, last.msg.deltaY + msg.deltaY));
            last.msg = {
              ...msg,
              deltaX: sumX,
              deltaY: sumY,
            };
            return new Promise((resolve) => {
              last.resolvers.push(resolve);
            });
          }
        } else if (msg.type === "syncAnchor") {
          const existingAnchor = queuedControls.find((item) => item.msg.type === "syncAnchor");
          if (existingAnchor) {
            existingAnchor.msg = msg;
            return new Promise((resolve) => {
              existingAnchor.resolvers.push(resolve);
            });
          }
        } else if (msg.type === "pointerUp") {
          // Drop any unsent trailing pointerMove immediately before pointerUp so finger release is instant!
          for (let i = queuedControls.length - 1; i >= 0; i -= 1) {
            const item = queuedControls[i]!;
            if (item.msg.type === "pointerMove") {
              queuedControls.splice(i, 1);
              for (const resolve of item.resolvers) {
                resolve({ ok: true });
              }
            } else if (item.msg.type === "pointerDown") {
              break;
            }
          }
        }
      }

      if (
        queuedControls.length >= 32 &&
        (msg.type === "pointerMove" || msg.type === "wheel" || msg.type === "syncAnchor")
      ) {
        return Promise.resolve({ ok: false, error: "throttled" });
      }

      return new Promise((resolve) => {
        queuedControls.push({ msg, resolvers: [resolve] });
        pumpControlQueue();
      });
    };

    conn.onControlMessage((msg) => {
      if (msg.type === "ping") return;
      // Older renderers can still request dual-window mode.
      if (msg.type === "setSingleWindow" && !msg.enabled) return;
      if (msg.type === "syncAnchor") {
        if (
          Number.isFinite(msg.screenX) &&
          Number.isFinite(msg.screenY) &&
          Number.isFinite(msg.width) &&
          Number.isFinite(msg.height) &&
          msg.width > 0 &&
          msg.height > 0
        ) {
          latestAnchorRect = {
            screenX: msg.screenX,
            screenY: msg.screenY,
            width: msg.width,
            height: msg.height,
          };
        } else {
          latestAnchorRect = null;
        }
      }
      return sendToControlDaemon(msg).then((res) => {
        if (conn.closed) return;
        if (msg.type === "syncAnchor" || msg.type === "setSingleWindow") {
          if (res.ok) {
            conn.sendJson({ type: "control-ack", ok: true });
          }
          return;
        }
        if (msg.type !== "pointerMove" && msg.type !== "wheel") {
          conn.sendJson({
            type: "control-ack",
            ok: res.ok,
            ...(res.error ? { error: res.error } : {}),
          });
        } else if (!res.ok && res.error !== "throttled") {
          conn.sendJson({
            type: "control-ack",
            ok: false,
            ...(res.error ? { error: res.error } : {}),
          });
        }
      });
    });

    const child = spawnProcess(binaryPath, [
      "stream-ios",
      "--fps",
      String(fps),
      "--max-dim",
      String(maxDim),
    ]);
    child.stderr?.resume();
    streamChild = child;
    setActiveStream(child);

    let packetCarry: Buffer = Buffer.alloc(0);
    let lastErrorSent = false;

    child.stdout?.on("data", (chunk: Buffer) => {
      if (closed || conn.closed) return;
      packetCarry = parseSwiftStreamBinaryPackets(chunk, packetCarry, (pkt) => {
        if (pkt.type === 1) {
          try {
            const meta = JSON.parse(pkt.payload.toString("utf8")) as Record<string, unknown>;
            const permsRaw = (meta.permissions ?? {}) as Record<string, unknown>;
            const normPerm = (v: unknown): "granted" | "denied" | "unknown" =>
              v === "granted" || v === "denied" || v === "unknown" ? v : "unknown";
            const accessibility = normPerm(permsRaw.accessibility);
            const screenRecording = normPerm(permsRaw.screenRecording);
            if (accessibility === "granted") {
              ensureControlDaemon();
            }
            const metaWidth = typeof meta.width === "number" ? meta.width : 588;
            const metaHeight = typeof meta.height === "number" ? meta.height : 1298;
            if (activeStreamChild === child) {
              activeStreamDims = { width: metaWidth, height: metaHeight };
              activeWindowId = typeof meta.windowId === "number" ? meta.windowId : undefined;
            }
            conn.sendJson({
              type: "meta",
              deviceType: "ios-continuity",
              deviceName: typeof meta.deviceName === "string" && meta.deviceName ? meta.deviceName : "iPhone 镜像",
              width: metaWidth,
              height: metaHeight,
              ...(typeof meta.windowWidth === "number" && Number.isFinite(meta.windowWidth) && meta.windowWidth > 0
                ? { windowWidth: meta.windowWidth }
                : {}),
              ...(typeof meta.windowHeight === "number" && Number.isFinite(meta.windowHeight) && meta.windowHeight > 0
                ? { windowHeight: meta.windowHeight }
                : {}),
              codec: "h264",
              fps: typeof meta.fps === "number" ? meta.fps : fps,
              remoteControlSupported: accessibility === "granted",
              permissions: {
                screenRecording,
                accessibility,
              },
            });
          } catch {
            // Ignore malformed meta packet.
          }
        } else if (pkt.type === 4) {
          if (activeStreamChild === child) acceptSnapshot(pkt.ptsMs, pkt.payload);
        } else if (pkt.type === 2) {
          if (activeStreamChild === child && (pkt.flags & STREAM_FLAG_LOSSLESS_PNG) !== 0 && pkt.payload.length > 0) {
            const dims = extractPngDimensions(pkt.payload) ?? activeStreamDims;
            latestPngFrame = { png: Buffer.from(pkt.payload), ...dims, capturedAt: Date.now() };
          }
          conn.sendVideoFrame(pkt.flags, pkt.ptsMs, pkt.payload);
        } else if (pkt.type === 3) {
          try {
            const st = JSON.parse(pkt.payload.toString("utf8")) as Record<string, unknown>;
            const state = st.state;
            if (
              state === "connecting" ||
              state === "streaming" ||
              state === "reconnecting" ||
              state === "ended" ||
              state === "error"
            ) {
              if (state === "error") lastErrorSent = true;
              conn.sendJson({
                type: "status",
                state,
                ...(typeof st.message === "string" ? { message: st.message } : {}),
                ...(typeof st.errorCode === "string" ? { errorCode: st.errorCode } : {}),
              });
            }
          } catch {
            // Ignore malformed status packet.
          }
        }
      });
    });

    child.on("exit", (code) => {
      if (closed || conn.closed) return;
      if (!lastErrorSent) {
        conn.sendJson({
          type: "status",
          state: code === 0 ? "ended" : "error",
          ...(code !== 0
            ? {
                errorCode: "ios_stream_exited",
                message: "macOS iPhone 镜像窗口已关闭或采集流已结束。",
              }
            : {}),
        });
      }
      cleanup();
      conn.close(1000, "stream_ended");
    });

    child.on("error", (err) => {
      if (closed || conn.closed) return;
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "ios_stream_spawn_error",
        message: err.message,
      });
      cleanup();
      conn.close(1011, "spawn_error");
    });

    return { close: cleanup };
  };

  const getLatestIosAnchorRect = (): IosMirrorAnchorRect | null =>
    latestAnchorRect ? { ...latestAnchorRect } : null;

  return {
    hasScreenCaptureKitSupport,
    isHelperBinaryReady,
    ensureHelperBinary,
    queryHelperStatus,
    hideNativeWindow,
    showNativeWindow,
    getLatestIosFramePng,
    getLatestIosAnchorRect,
    startSession,
  };
}
