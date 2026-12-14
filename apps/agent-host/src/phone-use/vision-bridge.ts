import { execFile as nodeExecFile, spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync as nodeExistsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createIosStreamEngine } from "../device-mirror/index.js";
import { detectHumanGateFromBlocks, segmentCardsFallback } from "./platform-parsers.js";
import type {
  PhoneHumanGate,
  PhoneOcrBlock,
  PhonePlatform,
  PhoneSegmentedCard,
} from "./types.js";

export interface VisionExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface VisionHealthResult {
  appleVisionAvailable: boolean;
  opencvAvailable: boolean;
  opencvVersion?: string;
}

export interface VisionSnapshotResult {
  ok: boolean;
  width: number;
  height: number;
  sha256: string;
  path: string;
  error?: string;
}

export interface VisionOcrResult {
  ok: boolean;
  engine: string;
  elapsedMs: number;
  width: number;
  height: number;
  sha256: string;
  imagePath?: string;
  blocks: PhoneOcrBlock[];
  error?: string;
}

export interface VisionStabilityResult {
  ok: boolean;
  stable: boolean;
  diffScore: number;
  changedRatio: number;
}

export interface VisionScrollDeltaResult {
  ok: boolean;
  deltaYNorm: number;
  confidence: number;
  reachedBottom: boolean;
  diffScore: number;
}

export interface VisionSegmentCardsResult {
  ok: boolean;
  platform: PhonePlatform;
  cardCount: number;
  cards: PhoneSegmentedCard[];
  humanGate: PhoneHumanGate | null;
  somPngBase64?: string;
}

export interface VisionBridgeDeps {
  platform?: NodeJS.Platform;
  tempDir?: string;
  maxTempFiles?: number;
  existsSync?: (target: string) => boolean;
  ensureHelperBinary?: () => Promise<{ binaryPath: string | null; error?: string }>;
  execFile?: (
    file: string,
    args: readonly string[],
    options: { timeoutMs: number },
  ) => Promise<VisionExecResult>;
  runPythonJson?: (
    pythonBin: string,
    scriptPath: string,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
  pythonBinary?: string;
  opencvScriptCandidates?: readonly string[];
  now?: () => number;
}

export interface VisionVlmCandidate {
  id: number;
  label?: string;
  row?: number;
  col?: number;
  bbox: [number, number, number, number];
  center: [number, number];
  satMean?: number;
  tealRatio?: number;
  blueRatio?: number;
  orangeRatio?: number;
}

export interface VisionPrepareVlmFrameResult {
  ok: boolean;
  mimeType: string;
  width: number;
  height: number;
  imageBase64: string;
  candidates: VisionVlmCandidate[];
  error?: string;
}

export interface VisionBridge {
  checkHealth(): Promise<VisionHealthResult>;
  allocateTempPngPath(prefix?: string): Promise<string>;
  pruneTempFrames(): Promise<void>;
  ensureHelperBinary(): Promise<{ binaryPath: string | null; error?: string }>;
  snapshotIos(outPath?: string, windowId?: number): Promise<VisionSnapshotResult>;
  visionOcr(options: {
    windowId?: number;
    imagePath?: string;
    outImagePath?: string;
    fast?: boolean;
  }): Promise<VisionOcrResult>;
  checkStability(
    prevPath: string,
    currPath: string,
    options?: { topCrop?: number; bottomCrop?: number },
  ): Promise<VisionStabilityResult>;
  checkScrollDelta(
    prevPath: string,
    currPath: string,
    options?: { topCrop?: number; bottomCrop?: number },
  ): Promise<VisionScrollDeltaResult>;
  segmentCards(params: {
    imagePath?: string;
    platform: PhonePlatform;
    blocks: readonly PhoneOcrBlock[];
    renderSom?: boolean;
  }): Promise<VisionSegmentCardsResult>;
  prepareVlmFrame?(params: {
    imagePath: string;
    mode: "home_icons" | "stuck_screen";
    candidates?: ReadonlyArray<{
      id: number;
      label?: string;
      bbox?: [number, number, number, number];
      center?: [number, number];
    }>;
  }): Promise<VisionPrepareVlmFrameResult>;
  close?: () => Promise<void> | void;
  dispose(): Promise<void>;
}

function buildSanitizedEnv(): NodeJS.ProcessEnv {
  return {
    PATH: "/opt/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: os.homedir(),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
  };
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  { timeoutMs }: { timeoutMs: number },
): Promise<VisionExecResult> {
  return new Promise((resolve) => {
    nodeExecFile(
      file,
      [...args],
      {
        timeout: Math.min(Math.max(200, timeoutMs), 25_000),
        maxBuffer: 12 * 1024 * 1024,
        windowsHide: true,
        env: buildSanitizedEnv(),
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

function defaultRunPythonJson(
  pythonBin: string,
  scriptPath: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = nodeSpawn(pythonBin, [scriptPath], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: buildSanitizedEnv(),
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill error.
      }
      finish(124);
    }, Math.min(Math.max(300, timeoutMs), 15_000));

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < 16 * 1024 * 1024) stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 64 * 1024) stderr += chunk;
    });
    child.on("error", (err) => {
      stderr += err.message;
      finish(1);
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });

    try {
      child.stdin.end(JSON.stringify(payload) + "\n");
    } catch {
      finish(1);
    }
  });
}

function resolveOpencvScriptCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.BETTERME_VISION_OPENCV_SCRIPT && path.isAbsolute(process.env.BETTERME_VISION_OPENCV_SCRIPT)) {
    candidates.push(process.env.BETTERME_VISION_OPENCV_SCRIPT);
  }
  try {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(
      path.resolve(moduleDir, "../device-mirror/vision-opencv.py"),
      path.resolve(moduleDir, "../../src/device-mirror/vision-opencv.py"),
    );
  } catch {
    // Ignore import.meta resolution failures.
  }
  candidates.push(
    path.resolve(process.cwd(), "apps/agent-host/src/device-mirror/vision-opencv.py"),
    path.resolve(process.cwd(), "src/device-mirror/vision-opencv.py"),
  );
  return [...new Set(candidates)];
}

function resolvePythonBinary(existsSync: (target: string) => boolean, explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.BETTERME_OPENCV_PYTHON) return process.env.BETTERME_OPENCV_PYTHON;
  if (existsSync("/opt/miniconda3/bin/python3")) return "/opt/miniconda3/bin/python3";
  return "python3";
}

function parseOcrBlocks(raw: unknown, width: number, height: number): PhoneOcrBlock[] {
  if (!Array.isArray(raw)) return [];
  const blocks: PhoneOcrBlock[] = [];
  const safeW = width > 0 ? width : 1;
  const safeH = height > 0 ? height : 1;

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === "string" ? rec.text.trim() : "";
    if (!text) continue;
    const bboxRaw = Array.isArray(rec.bbox) ? rec.bbox : null;
    if (!bboxRaw || bboxRaw.length < 4) continue;
    let x0 = Number(bboxRaw[0]);
    let y0 = Number(bboxRaw[1]);
    let x1 = Number(bboxRaw[2]);
    let y1 = Number(bboxRaw[3]);
    if (![x0, y0, x1, y1].every(Number.isFinite)) continue;
    // Normalize pixel coordinates if greater than 1.5
    if (x1 > 1.5 || y1 > 1.5) {
      x0 /= safeW;
      x1 /= safeW;
      y0 /= safeH;
      y1 /= safeH;
    }
    const centerRaw = Array.isArray(rec.center) ? rec.center : null;
    let cx = centerRaw && centerRaw.length >= 2 && Number.isFinite(Number(centerRaw[0]))
      ? Number(centerRaw[0])
      : (x0 + x1) / 2;
    let cy = centerRaw && centerRaw.length >= 2 && Number.isFinite(Number(centerRaw[1]))
      ? Number(centerRaw[1])
      : (y0 + y1) / 2;
    if (cx > 1.5 || cy > 1.5) {
      cx /= safeW;
      cy /= safeH;
    }
    blocks.push({
      id: typeof rec.id === "number" && Number.isFinite(rec.id) ? rec.id : i + 1,
      text,
      confidence:
        typeof rec.confidence === "number" && Number.isFinite(rec.confidence)
          ? rec.confidence
          : 0.9,
      bbox: [x0, y0, x1, y1],
      center: [cx, cy],
    });
  }
  return blocks;
}

async function fileSha256(filePath: string): Promise<string | null> {
  try {
    const buf = await fs.readFile(filePath);
    return createHash("sha256").update(buf).digest("hex");
  } catch {
    return null;
  }
}

const DAEMON_IDLE_TIMEOUT_MS = 90_000;
const OCR_DAEMON_REQUEST_TIMEOUT_MS = 12_000;
const OPENCV_DAEMON_REQUEST_TIMEOUT_MS = 8_000;

interface NdjsonDaemonClient {
  readonly command: string;
  readonly argsKey: string;
  request(
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown> | null>;
  close(): void;
}

function createNdjsonDaemonClient(options: {
  command: string;
  args: readonly string[];
  idPrefix: string;
  idleMs?: number;
}): NdjsonDaemonClient {
  const { command, args, idPrefix } = options;
  const idleMs = options.idleMs ?? DAEMON_IDLE_TIMEOUT_MS;
  const argsKey = args.join("\0");

  let child: ChildProcess | null = null;
  let stdoutBuf = "";
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;
  let closed = false;

  const pending = new Map<
    string,
    {
      resolve: (outcome: { res: Record<string, unknown> | null; exitedUnexpectedly: boolean }) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const flushPending = (exitedUnexpectedly: boolean) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.resolve({ res: null, exitedUnexpectedly });
    }
  };

  const stopChild = (exitedUnexpectedly = false) => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    flushPending(exitedUnexpectedly);
    if (child) {
      const proc = child;
      child = null;
      stdoutBuf = "";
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

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      stopChild(false);
    }, idleMs);
    idleTimer.unref?.();
  };

  const ensureChild = (): ChildProcess | null => {
    if (closed) return null;
    if (
      child &&
      child.exitCode === null &&
      child.signalCode === null &&
      child.stdin &&
      !child.stdin.destroyed
    ) {
      return child;
    }

    const daemon = nodeSpawn(command, [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: buildSanitizedEnv(),
    });
    child = daemon;
    stdoutBuf = "";

    daemon.stdout?.setEncoding("utf8");
    daemon.stdout?.on("data", (chunk: string) => {
      stdoutBuf += chunk;
      let nl = stdoutBuf.indexOf("\n");
      while (nl >= 0) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        nl = stdoutBuf.indexOf("\n");
        if (!line) continue;
        let parsed: Record<string, unknown>;
        try {
          const raw = JSON.parse(line);
          if (!raw || typeof raw !== "object") continue;
          parsed = raw as Record<string, unknown>;
        } catch {
          continue;
        }
        const rawId =
          parsed.id !== undefined && parsed.id !== null ? String(parsed.id) : null;
        let matchedId: string | null = rawId && pending.has(rawId) ? rawId : null;
        if (!matchedId && rawId === null && typeof parsed.ok === "boolean" && pending.size === 1) {
          matchedId = pending.keys().next().value ?? null;
        }
        if (!matchedId) continue;
        const entry = pending.get(matchedId);
        if (!entry) continue;
        pending.delete(matchedId);
        clearTimeout(entry.timer);
        entry.resolve({ res: parsed, exitedUnexpectedly: false });
      }
    });

    // Drain stderr to prevent backpressure stalls
    daemon.stderr?.on("data", () => {});

    daemon.on("exit", () => {
      if (child === daemon) {
        child = null;
        stdoutBuf = "";
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        flushPending(true);
      }
    });

    daemon.on("error", () => {
      if (child === daemon) {
        child = null;
        stdoutBuf = "";
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        flushPending(true);
      }
    });

    return daemon;
  };

  const sendOnce = (
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<{ res: Record<string, unknown> | null; exitedUnexpectedly: boolean }> => {
    const daemon = ensureChild();
    if (!daemon?.stdin || daemon.stdin.destroyed) {
      return Promise.resolve({ res: null, exitedUnexpectedly: false });
    }
    resetIdleTimer();
    const id = `${idPrefix}-${++seq}`;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pending.delete(id)) {
          resolve({ res: null, exitedUnexpectedly: false });
        }
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      try {
        daemon.stdin!.write(JSON.stringify({ ...payload, id }) + "\n");
      } catch {
        if (pending.delete(id)) {
          clearTimeout(timer);
          resolve({ res: null, exitedUnexpectedly: true });
        }
      }
    });
  };

  const request = async (
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown> | null> => {
    if (closed) return null;
    const first = await sendOnce(payload, timeoutMs);
    if (first.res !== null) return first.res;
    if (first.exitedUnexpectedly && !closed) {
      const retry = await sendOnce(payload, timeoutMs);
      return retry.res;
    }
    return null;
  };

  return {
    command,
    argsKey,
    request,
    close() {
      closed = true;
      stopChild(false);
    },
  };
}

export function createVisionBridge(deps: VisionBridgeDeps = {}): VisionBridge {
  const platform = deps.platform ?? process.platform;
  const existsSync = deps.existsSync ?? nodeExistsSync;
  const useOcrDaemon = !deps.execFile;
  const useOpencvDaemon = !deps.runPythonJson;
  const execFile = deps.execFile ?? defaultExecFile;
  const runPythonJson = deps.runPythonJson ?? defaultRunPythonJson;
  const now = deps.now ?? Date.now;
  const maxTempFiles = Math.max(4, deps.maxTempFiles ?? 20);
  const tempDir =
    deps.tempDir ?? path.join(os.tmpdir(), `betterme-phone-use-${process.pid}`);

  const defaultIosEngine = deps.ensureHelperBinary
    ? null
    : createIosStreamEngine({ platform, existsSync, execFile });
  const ensureHelperBinary =
    deps.ensureHelperBinary ?? (() => defaultIosEngine!.ensureHelperBinary());

  const scriptCandidates = deps.opencvScriptCandidates ?? resolveOpencvScriptCandidates();
  const pythonBin = resolvePythonBinary(existsSync, deps.pythonBinary);

  let frameCounter = 0;
  const trackedTempFiles: string[] = [];
  let cachedOpencvHealth: {
    expiresAt: number;
    available: boolean;
    version?: string;
  } | null = null;
  let ocrDaemonClient: NdjsonDaemonClient | null = null;
  let opencvDaemonClient: NdjsonDaemonClient | null = null;

  const stopDaemons = (): void => {
    if (ocrDaemonClient) {
      ocrDaemonClient.close();
      ocrDaemonClient = null;
    }
    if (opencvDaemonClient) {
      opencvDaemonClient.close();
      opencvDaemonClient = null;
    }
  };

  const getOcrDaemon = (binaryPath: string): NdjsonDaemonClient => {
    if (ocrDaemonClient && ocrDaemonClient.command === binaryPath) {
      return ocrDaemonClient;
    }
    ocrDaemonClient?.close();
    ocrDaemonClient = createNdjsonDaemonClient({
      command: binaryPath,
      args: ["ocr-daemon"],
      idPrefix: "ocr",
      idleMs: DAEMON_IDLE_TIMEOUT_MS,
    });
    return ocrDaemonClient;
  };

  const getOpencvDaemon = (scriptPath: string): NdjsonDaemonClient => {
    const args = [scriptPath, "--daemon"];
    const argsKey = args.join("\0");
    if (
      opencvDaemonClient &&
      opencvDaemonClient.command === pythonBin &&
      opencvDaemonClient.argsKey === argsKey
    ) {
      return opencvDaemonClient;
    }
    opencvDaemonClient?.close();
    opencvDaemonClient = createNdjsonDaemonClient({
      command: pythonBin,
      args,
      idPrefix: "cv",
      idleMs: DAEMON_IDLE_TIMEOUT_MS,
    });
    return opencvDaemonClient;
  };

  const findOpencvScriptPath = (): string | null => {
    for (const candidate of scriptCandidates) {
      if (candidate && existsSync(candidate)) return candidate;
    }
    return null;
  };

  const ensureTempDir = async (): Promise<string> => {
    await fs.mkdir(tempDir, { recursive: true, mode: 0o700 });
    return tempDir;
  };

  const pruneTempFrames = async (): Promise<void> => {
    while (trackedTempFiles.length > maxTempFiles) {
      const oldest = trackedTempFiles.shift();
      if (oldest) {
        await fs.rm(oldest, { force: true }).catch(() => {});
      }
    }
    try {
      const entries = await fs.readdir(tempDir);
      const pngs = entries.filter((name) => name.endsWith(".png")).sort();
      if (pngs.length > maxTempFiles) {
        const toRemove = pngs.slice(0, pngs.length - maxTempFiles);
        await Promise.all(
          toRemove.map((name) => fs.rm(path.join(tempDir, name), { force: true }).catch(() => {})),
        );
      }
    } catch {
      // Ignore missing tempDir.
    }
  };

  const allocateTempPngPath = async (prefix = "frame"): Promise<string> => {
    const dir = await ensureTempDir();
    frameCounter += 1;
    const filename = `${prefix}-${String(now())}-${String(frameCounter).padStart(5, "0")}.png`;
    const target = path.join(dir, filename);
    trackedTempFiles.push(target);
    if (trackedTempFiles.length > maxTempFiles) {
      await pruneTempFrames();
    }
    return target;
  };

  const invokeOpencv = async (
    payload: Record<string, unknown>,
    timeoutMs = 5000,
  ): Promise<Record<string, unknown> | null> => {
    const scriptPath = findOpencvScriptPath();
    if (!scriptPath) return null;

    if (useOpencvDaemon) {
      try {
        const daemon = getOpencvDaemon(scriptPath);
        const op = typeof payload.op === "string" ? payload.op : payload.cmd;
        const daemonRes = await daemon.request(
          {
            ...payload,
            ...(typeof op === "string" ? { op } : {}),
          },
          Math.max(timeoutMs, OPENCV_DAEMON_REQUEST_TIMEOUT_MS),
        );
        if (daemonRes && typeof daemonRes.ok === "boolean") {
          return daemonRes;
        }
      } catch {
        // Fall through to one-shot Python invocation.
      }
    }

    try {
      const res = await runPythonJson(pythonBin, scriptPath, payload, timeoutMs);
      if (res.code !== 0 || !res.stdout.trim()) return null;
      const line = res.stdout.trim().split(/\r?\n/).at(-1) ?? "";
      const parsed = JSON.parse(line) as Record<string, unknown>;
      return parsed;
    } catch {
      return null;
    }
  };

  const checkHealth = async (): Promise<VisionHealthResult> => {
    let appleVisionAvailable = false;
    if (platform === "darwin") {
      const helper = await ensureHelperBinary();
      appleVisionAvailable = Boolean(helper.binaryPath);
    }

    const currentNow = now();
    if (cachedOpencvHealth && currentNow < cachedOpencvHealth.expiresAt) {
      return {
        appleVisionAvailable,
        opencvAvailable: cachedOpencvHealth.available,
        ...(cachedOpencvHealth.version ? { opencvVersion: cachedOpencvHealth.version } : {}),
      };
    }

    const pyHealth = await invokeOpencv({ cmd: "health" }, 3000);
    const opencvAvailable = Boolean(pyHealth?.ok);
    const opencvVersion =
      typeof pyHealth?.opencvVersion === "string" && pyHealth.opencvVersion
        ? pyHealth.opencvVersion
        : undefined;

    cachedOpencvHealth = {
      expiresAt: currentNow + (opencvAvailable ? 30_000 : 5_000),
      available: opencvAvailable,
      ...(opencvVersion ? { version: opencvVersion } : {}),
    };

    return {
      appleVisionAvailable,
      opencvAvailable,
      ...(opencvVersion ? { opencvVersion } : {}),
    };
  };

  const snapshotIos = async (outPath?: string, windowId?: number): Promise<VisionSnapshotResult> => {
    if (platform !== "darwin") {
      return { ok: false, width: 0, height: 0, sha256: "", path: "", error: "macOS only" };
    }
    const helper = await ensureHelperBinary();
    if (!helper.binaryPath) {
      return {
        ok: false,
        width: 0,
        height: 0,
        sha256: "",
        path: "",
        error: helper.error ?? "helper_unavailable",
      };
    }
    const targetPath = outPath ?? (await allocateTempPngPath("ios-snap"));
    const res = await execFile(helper.binaryPath, ["snapshot", "--out", targetPath, ...(windowId ? ["--window-id", String(windowId)] : [])], {
      timeoutMs: 6000,
    });
    if (res.code !== 0 || !res.stdout.trim()) {
      try {
        const errJson = JSON.parse(res.stdout.trim()) as { error?: unknown };
        if (typeof errJson.error === "string") {
          return { ok: false, width: 0, height: 0, sha256: "", path: "", error: errJson.error };
        }
      } catch {
        // Fall through.
      }
      return {
        ok: false,
        width: 0,
        height: 0,
        sha256: "",
        path: "",
        error: (res.stderr || "snapshot_failed").trim(),
      };
    }
    try {
      const parsed = JSON.parse(res.stdout.trim()) as Record<string, unknown>;
      if (!parsed.ok) {
        return {
          ok: false,
          width: 0,
          height: 0,
          sha256: "",
          path: "",
          error: typeof parsed.error === "string" ? parsed.error : "snapshot_failed",
        };
      }
      return {
        ok: true,
        width: typeof parsed.width === "number" ? parsed.width : 588,
        height: typeof parsed.height === "number" ? parsed.height : 1298,
        sha256: typeof parsed.sha256 === "string" ? parsed.sha256 : "",
        path: typeof parsed.path === "string" ? parsed.path : targetPath,
      };
    } catch {
      return { ok: false, width: 0, height: 0, sha256: "", path: "", error: "invalid_snapshot_json" };
    }
  };

  const parseVisionOcrPayload = (
    parsed: Record<string, unknown>,
    options: { imagePath?: string; outImagePath?: string },
    elapsedFallback: number,
  ): VisionOcrResult => {
    if (!parsed.ok) {
      return {
        ok: false,
        engine: typeof parsed.engine === "string" ? parsed.engine : "apple-vision",
        elapsedMs: typeof parsed.elapsedMs === "number" ? parsed.elapsedMs : elapsedFallback,
        width: 0,
        height: 0,
        sha256: "",
        blocks: [],
        error: typeof parsed.error === "string" ? parsed.error : "vision_ocr_failed",
      };
    }
    const width = typeof parsed.width === "number" ? parsed.width : 588;
    const height = typeof parsed.height === "number" ? parsed.height : 1298;
    const imagePath =
      typeof parsed.imagePath === "string"
        ? parsed.imagePath
        : options.outImagePath ?? options.imagePath;
    return {
      ok: true,
      engine: typeof parsed.engine === "string" ? parsed.engine : "apple-vision",
      elapsedMs: typeof parsed.elapsedMs === "number" ? parsed.elapsedMs : elapsedFallback,
      width,
      height,
      sha256: typeof parsed.sha256 === "string" ? parsed.sha256 : "",
      ...(imagePath ? { imagePath } : {}),
      blocks: parseOcrBlocks(parsed.blocks, width, height),
    };
  };

  const visionOcr: VisionBridge["visionOcr"] = async (options) => {
    const startedAt = now();
    if (platform !== "darwin") {
      return {
        ok: false,
        engine: "none",
        elapsedMs: 0,
        width: 0,
        height: 0,
        sha256: "",
        blocks: [],
        error: "macOS only",
      };
    }
    const helper = await ensureHelperBinary();
    if (!helper.binaryPath) {
      return {
        ok: false,
        engine: "none",
        elapsedMs: 0,
        width: 0,
        height: 0,
        sha256: "",
        blocks: [],
        error: helper.error ?? "helper_unavailable",
      };
    }

    // Intentionally ignore `options.fast` (kept for backward compatibility):
    // Apple Vision VNRecognizeTextRequest.recognitionLevel = .fast drops zh-Hans CJK characters on macOS.
    void options.fast;

    // Warm resident Apple Vision `ocr-daemon` when using the real local binary (skipped when deps.execFile is mocked)
    if (useOcrDaemon) {
      try {
        const daemon = getOcrDaemon(helper.binaryPath);
        const daemonRes = await daemon.request(
          {
            ...(options.imagePath ? { input: options.imagePath } : {}),
            ...(options.outImagePath ? { out: options.outImagePath } : {}),
            ...(options.windowId ? { windowId: options.windowId } : {}),
          },
          OCR_DAEMON_REQUEST_TIMEOUT_MS,
        );
        if (daemonRes && daemonRes.ok === true) {
          const elapsedFallback = Math.max(1, now() - startedAt);
          return parseVisionOcrPayload(daemonRes, options, elapsedFallback);
        }
      } catch {
        // Fall back seamlessly to one-shot vision-ocr below.
      }
    }

    const args: string[] = ["vision-ocr"];
    if (options.windowId) args.push("--window-id", String(options.windowId));
    if (options.imagePath) {
      args.push("--image", options.imagePath);
    }
    if (options.outImagePath) {
      args.push("--out-image", options.outImagePath);
    }

    const res = await execFile(helper.binaryPath, args, { timeoutMs: 10_000 });
    const elapsedFallback = Math.max(1, now() - startedAt);
    if (!res.stdout.trim()) {
      return {
        ok: false,
        engine: "apple-vision",
        elapsedMs: elapsedFallback,
        width: 0,
        height: 0,
        sha256: "",
        blocks: [],
        error: (res.stderr || "vision_ocr_failed").trim(),
      };
    }

    try {
      const parsed = JSON.parse(res.stdout.trim()) as Record<string, unknown>;
      return parseVisionOcrPayload(parsed, options, elapsedFallback);
    } catch {
      return {
        ok: false,
        engine: "apple-vision",
        elapsedMs: elapsedFallback,
        width: 0,
        height: 0,
        sha256: "",
        blocks: [],
        error: "invalid_vision_ocr_json",
      };
    }
  };

  const checkStability: VisionBridge["checkStability"] = async (prevPath, currPath, options) => {
    const pyRes = await invokeOpencv(
      {
        cmd: "stability",
        prevPath,
        currPath,
        topCrop: options?.topCrop ?? 0.12,
        bottomCrop: options?.bottomCrop ?? 0.1,
      },
      4000,
    );
    if (pyRes?.ok) {
      return {
        ok: true,
        stable: Boolean(pyRes.stable),
        diffScore: typeof pyRes.diffScore === "number" ? pyRes.diffScore : 0,
        changedRatio: typeof pyRes.changedRatio === "number" ? pyRes.changedRatio : 0,
      };
    }

    // Pure-TS SHA-256 fallback when Python/OpenCV is unavailable
    const [h1, h2] = await Promise.all([fileSha256(prevPath), fileSha256(currPath)]);
    const same = Boolean(h1 && h2 && h1 === h2);
    return {
      ok: true,
      stable: same,
      diffScore: same ? 0 : 0.15,
      changedRatio: same ? 0 : 0.15,
    };
  };

  const checkScrollDelta: VisionBridge["checkScrollDelta"] = async (
    prevPath,
    currPath,
    options,
  ) => {
    const pyRes = await invokeOpencv(
      {
        cmd: "scroll-delta",
        prevPath,
        currPath,
        topCrop: options?.topCrop ?? 0.14,
        bottomCrop: options?.bottomCrop ?? 0.12,
      },
      4500,
    );
    if (pyRes?.ok) {
      return {
        ok: true,
        deltaYNorm: typeof pyRes.deltaYNorm === "number" ? pyRes.deltaYNorm : 0,
        confidence: typeof pyRes.confidence === "number" ? pyRes.confidence : 0,
        reachedBottom: Boolean(pyRes.reachedBottom),
        diffScore: typeof pyRes.diffScore === "number" ? pyRes.diffScore : 0,
      };
    }

    const [h1, h2] = await Promise.all([fileSha256(prevPath), fileSha256(currPath)]);
    const unchanged = Boolean(h1 && h2 && h1 === h2);
    return {
      ok: true,
      deltaYNorm: unchanged ? 0 : 0.35,
      confidence: 0.6,
      reachedBottom: unchanged,
      diffScore: unchanged ? 0 : 0.25,
    };
  };

  const segmentCards: VisionBridge["segmentCards"] = async ({
    imagePath,
    platform: targetPlatform,
    blocks,
    renderSom = false,
  }) => {
    const tsGate = detectHumanGateFromBlocks(blocks);

    if (imagePath && existsSync(imagePath)) {
      const pyRes = await invokeOpencv(
        {
          cmd: "segment-cards",
          imagePath,
          platform: targetPlatform,
          blocks,
          renderSom,
        },
        6000,
      );
      if (pyRes?.ok) {
        let pyGate: PhoneHumanGate | null = null;
        if (pyRes.humanGate && typeof pyRes.humanGate === "object") {
          const g = pyRes.humanGate as Record<string, unknown>;
          const reason = g.reason;
          if (
            reason === "captcha" ||
            reason === "login" ||
            reason === "risk_control" ||
            reason === "device_locked" ||
            reason === "confirm_action"
          ) {
            pyGate = {
              reason,
              matchedText: typeof g.matchedText === "string" ? g.matchedText : reason,
              confidence: typeof g.confidence === "number" ? g.confidence : 0.92,
            };
          }
        }

        const parsedCards: PhoneSegmentedCard[] = [];
        if (Array.isArray(pyRes.cards)) {
          for (let i = 0; i < pyRes.cards.length; i += 1) {
            const rawCard = pyRes.cards[i];
            if (!rawCard || typeof rawCard !== "object") continue;
            const rec = rawCard as Record<string, unknown>;
            const bboxArr = Array.isArray(rec.bbox) && rec.bbox.length >= 4
              ? ([
                  Number(rec.bbox[0]),
                  Number(rec.bbox[1]),
                  Number(rec.bbox[2]),
                  Number(rec.bbox[3]),
                ] as [number, number, number, number])
              : ([0.04, 0.18, 0.96, 0.36] as [number, number, number, number]);
            const tapArr = Array.isArray(rec.tapCenter) && rec.tapCenter.length >= 2
              ? ([Number(rec.tapCenter[0]), Number(rec.tapCenter[1])] as [number, number])
              : ([(bboxArr[0] + bboxArr[2]) * 0.4, bboxArr[1] + (bboxArr[3] - bboxArr[1]) * 0.3] as [
                  number,
                  number,
                ]);
            const ocrLines = Array.isArray(rec.ocrLines)
              ? rec.ocrLines.filter((l): l is string => typeof l === "string" && l.trim().length > 0)
              : [];
            const cardBlocks = parseOcrBlocks(rec.blocks, 1, 1);
            parsedCards.push({
              index: typeof rec.index === "number" ? rec.index : i,
              bbox: bboxArr,
              tapCenter: tapArr,
              ocrLines,
              blocks: cardBlocks,
            });
          }
        }

        const fallbackCards =
          parsedCards.length > 0 ? parsedCards : segmentCardsFallback(targetPlatform, blocks);

        return {
          ok: true,
          platform: targetPlatform,
          cardCount: fallbackCards.length,
          cards: fallbackCards,
          humanGate: pyGate ?? tsGate,
          ...(typeof pyRes.somPngBase64 === "string" && pyRes.somPngBase64
            ? { somPngBase64: pyRes.somPngBase64 }
            : {}),
        };
      }
    }

    const fallbackCards = segmentCardsFallback(targetPlatform, blocks);
    return {
      ok: true,
      platform: targetPlatform,
      cardCount: fallbackCards.length,
      cards: fallbackCards,
      humanGate: tsGate,
    };
  };

  const prepareVlmFrame: NonNullable<VisionBridge["prepareVlmFrame"]> = async ({
    imagePath,
    mode,
    candidates,
  }) => {
    if (!imagePath || !existsSync(imagePath)) {
      return {
        ok: false,
        mimeType: "image/png",
        width: 0,
        height: 0,
        imageBase64: "",
        candidates: [],
        error: "image_not_found",
      };
    }

    const pyRes = await invokeOpencv(
      {
        cmd: "prepare-vlm-frame",
        imagePath,
        mode,
        ...(candidates ? { candidates } : {}),
      },
      5000,
    );

    if (pyRes?.ok && typeof pyRes.imageBase64 === "string" && pyRes.imageBase64.length > 0) {
      const parsedCandidates: VisionVlmCandidate[] = [];
      if (Array.isArray(pyRes.candidates)) {
        for (const raw of pyRes.candidates) {
          if (!raw || typeof raw !== "object") continue;
          const rec = raw as Record<string, unknown>;
          const bbox = Array.isArray(rec.bbox) && rec.bbox.length >= 4
            ? ([
                Number(rec.bbox[0]),
                Number(rec.bbox[1]),
                Number(rec.bbox[2]),
                Number(rec.bbox[3]),
              ] as [number, number, number, number])
            : ([0.1, 0.1, 0.2, 0.2] as [number, number, number, number]);
          const center = Array.isArray(rec.center) && rec.center.length >= 2
            ? ([Number(rec.center[0]), Number(rec.center[1])] as [number, number])
            : ([(bbox[0] + bbox[2]) * 0.5, (bbox[1] + bbox[3]) * 0.5] as [number, number]);
          parsedCandidates.push({
            id: typeof rec.id === "number" ? rec.id : parsedCandidates.length + 1,
            ...(typeof rec.label === "string" ? { label: rec.label } : {}),
            ...(typeof rec.row === "number" ? { row: rec.row } : {}),
            ...(typeof rec.col === "number" ? { col: rec.col } : {}),
            bbox,
            center,
            ...(typeof rec.satMean === "number" ? { satMean: rec.satMean } : {}),
            ...(typeof rec.tealRatio === "number" ? { tealRatio: rec.tealRatio } : {}),
            ...(typeof rec.blueRatio === "number" ? { blueRatio: rec.blueRatio } : {}),
            ...(typeof rec.orangeRatio === "number" ? { orangeRatio: rec.orangeRatio } : {}),
          });
        }
      }
      return {
        ok: true,
        mimeType: typeof pyRes.mimeType === "string" ? pyRes.mimeType : "image/jpeg",
        width: typeof pyRes.width === "number" ? pyRes.width : 480,
        height: typeof pyRes.height === "number" ? pyRes.height : 1040,
        imageBase64: pyRes.imageBase64,
        candidates: parsedCandidates,
      };
    }

    // Pure-TS fallback: read raw PNG file as base64
    try {
      const buf = await fs.readFile(imagePath);
      const fallbackCandidates: VisionVlmCandidate[] = (candidates ?? []).map((c, idx) => {
        const bbox: [number, number, number, number] = c.bbox ?? [
          Math.max(0, (c.center?.[0] ?? 0.5) - 0.05),
          Math.max(0, (c.center?.[1] ?? 0.5) - 0.025),
          Math.min(1, (c.center?.[0] ?? 0.5) + 0.05),
          Math.min(1, (c.center?.[1] ?? 0.5) + 0.025),
        ];
        const center: [number, number] = c.center ?? [
          (bbox[0] + bbox[2]) * 0.5,
          (bbox[1] + bbox[3]) * 0.5,
        ];
        return {
          id: c.id || idx + 1,
          ...(c.label ? { label: c.label } : {}),
          bbox,
          center,
        };
      });
      return {
        ok: true,
        mimeType: "image/png",
        width: 588,
        height: 1298,
        imageBase64: buf.toString("base64"),
        candidates: fallbackCandidates,
      };
    } catch {
      return {
        ok: false,
        mimeType: "image/png",
        width: 0,
        height: 0,
        imageBase64: "",
        candidates: [],
        error: "read_image_failed",
      };
    }
  };

  const close = async (): Promise<void> => {
    stopDaemons();
  };

  const dispose = async (): Promise<void> => {
    stopDaemons();
    trackedTempFiles.length = 0;
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  };

  return {
    checkHealth,
    allocateTempPngPath,
    pruneTempFrames,
    ensureHelperBinary,
    snapshotIos,
    visionOcr,
    checkStability,
    checkScrollDelta,
    segmentCards,
    prepareVlmFrame,
    close,
    dispose,
  };
}
