import type { App } from "electron";
import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync as nodeExistsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { MirrorPermissionState, UsbIosDevice } from "@better-me/agent-host/src/device-mirror/index.js";

export interface ExecFileOutput {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ParsedHelperStatus {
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

export interface HelperBinaryManagerDeps {
  app: Pick<App, "getPath" | "getAppPath"> & { isPackaged?: boolean };
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  existsSync?: (p: string) => boolean;
  readFile?: (p: string) => Promise<string>;
  execFile?: (file: string, args: readonly string[], timeoutMs: number) => Promise<ExecFileOutput>;
  precompiledBinaryCandidates?: readonly string[];
  swiftSourceCandidates?: readonly string[];
}

export function buildSanitizedMacEnv(): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: os.homedir(),
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
  };
}

export function defaultExecFile(file: string, args: readonly string[], timeoutMs: number): Promise<ExecFileOutput> {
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

export function resolveDefaultPrecompiledHelperCandidates(options: {
  dirname?: string;
  resourcesPath?: string;
  appPath?: string;
}): string[] {
  const candidates: string[] = [];
  if (options.resourcesPath) {
    candidates.push(
      path.join(options.resourcesPath, "app.asar.unpacked", "dist/native/iphone-mirror-helper"),
      path.join(options.resourcesPath, "dist/native/iphone-mirror-helper"),
    );
  }
  if (options.appPath) {
    candidates.push(path.join(options.appPath, "dist/native/iphone-mirror-helper"));
  }
  if (options.dirname) {
    candidates.push(
      path.resolve(options.dirname, "../native/iphone-mirror-helper"),
      path.resolve(options.dirname, "../../dist/native/iphone-mirror-helper"),
    );
  }
  return [...new Set(candidates)];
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

export function parseHelperStatusJson(stdout: string): ParsedHelperStatus | null {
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

export function createHelperBinaryManager(deps: HelperBinaryManagerDeps) {
  const platform = deps.platform ?? process.platform;
  const existsSync = deps.existsSync ?? nodeExistsSync;
  const readFile = deps.readFile ?? ((p: string) => fs.readFile(p, "utf8"));
  const execFile = deps.execFile ?? defaultExecFile;
  const isPackaged = deps.isPackaged ?? Boolean(deps.app.isPackaged);

  let compiledBinaryPath: string | null = null;
  let compilePromise: Promise<{ binaryPath: string | null; error?: string }> | null = null;
  let lastHelperError: string | undefined;

  const resolveAppPath = (): string | undefined => {
    try {
      return deps.app.getAppPath() || undefined;
    } catch {
      return undefined;
    }
  };

  const resolvePrecompiledCandidates = (): string[] => {
    if (deps.precompiledBinaryCandidates) return [...deps.precompiledBinaryCandidates];
    // When callers explicitly supply virtual swiftSourceCandidates without precompiledBinaryCandidates
    // (e.g., unit tests exercising dev swiftc fallback), do not pick up a stray host dist binary.
    if (deps.swiftSourceCandidates) return [];
    return resolveDefaultPrecompiledHelperCandidates({
      dirname: typeof __dirname === "string" ? __dirname : undefined,
      resourcesPath: typeof process.resourcesPath === "string" ? process.resourcesPath : undefined,
      appPath: resolveAppPath(),
    });
  };

  const resolveSwiftCandidates = (): string[] => {
    if (deps.swiftSourceCandidates) return [...deps.swiftSourceCandidates];
    return resolveDefaultSwiftCandidates({
      dirname: typeof __dirname === "string" ? __dirname : undefined,
      resourcesPath: typeof process.resourcesPath === "string" ? process.resourcesPath : undefined,
      appPath: resolveAppPath(),
    });
  };

  const ensureCompiledHelper = async (): Promise<{ binaryPath: string | null; error?: string }> => {
    if (platform !== "darwin") {
      return { binaryPath: null, error: "macOS only" };
    }
    if (compiledBinaryPath && existsSync(compiledBinaryPath)) {
      return { binaryPath: compiledBinaryPath };
    }
    if (compilePromise) return compilePromise;

    compilePromise = (async () => {
      // 1. Prefer build-time precompiled helper binary (stable path inside app bundle, zero runtime swiftc).
      for (const candidate of resolvePrecompiledCandidates()) {
        if (existsSync(candidate)) {
          compiledBinaryPath = candidate;
          lastHelperError = undefined;
          return { binaryPath: candidate };
        }
      }

      // 2. Packaged builds must not invoke /usr/bin/swiftc on end-user machines.
      if (isPackaged && !deps.swiftSourceCandidates) {
        lastHelperError = "Precompiled native Swift helper binary not found in packaged app.";
        return { binaryPath: null, error: lastHelperError };
      }

      // 3. Unpackaged dev fallback: compile into a stable canonicalBin path so macOS TCC permissions persist.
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

      const canonicalBin = path.join(cacheDir, "iphone-mirror-helper");
      const hashFile = path.join(cacheDir, "iphone-mirror-helper.sha256");

      let currentHash: string;
      try {
        currentHash = (await fs.readFile(hashFile, "utf8")).trim();
      } catch {
        currentHash = "";
      }

      if (existsSync(canonicalBin) && currentHash === hash) {
        compiledBinaryPath = canonicalBin;
        lastHelperError = undefined;
        return { binaryPath: canonicalBin };
      }

      const tmpSwift = path.join(cacheDir, `iphone-mirror-helper-${hash}-${process.pid}.swift`);
      const tmpBin = path.join(cacheDir, `iphone-mirror-helper-${hash}-${process.pid}.tmp`);
      const tmpHash = path.join(cacheDir, `iphone-mirror-helper-${hash}-${process.pid}.sha256.tmp`);

      try {
        await fs.writeFile(tmpSwift, swiftSource, { encoding: "utf8", mode: 0o600 });
        const res = await execFile("/usr/bin/swiftc", ["-O", tmpSwift, "-o", tmpBin], 25_000);
        if (res.code !== 0 || !existsSync(tmpBin)) {
          lastHelperError = (res.stderr || res.stdout || "swiftc failed").trim().slice(0, 400);
          return { binaryPath: null, error: lastHelperError };
        }
        await fs.chmod(tmpBin, 0o700);
        // Atomically replace canonicalBin only when binary hash changed; always return & spawn canonicalBin.
        await fs.rename(tmpBin, canonicalBin);
        await fs.writeFile(tmpHash, `${hash}\n`, { encoding: "utf8", mode: 0o600 });
        await fs.rename(tmpHash, hashFile);
        compiledBinaryPath = canonicalBin;
        lastHelperError = undefined;
        return { binaryPath: canonicalBin };
      } catch (error) {
        lastHelperError = error instanceof Error ? error.message : "Failed to compile native helper.";
        return { binaryPath: null, error: lastHelperError };
      } finally {
        await fs.rm(tmpSwift, { force: true }).catch(() => {});
        await fs.rm(tmpBin, { force: true }).catch(() => {});
        await fs.rm(tmpHash, { force: true }).catch(() => {});
      }
    })().finally(() => {
      compilePromise = null;
    });

    return compilePromise;
  };

  return {
    ensureCompiledHelper,
    ensureHelperBinary: ensureCompiledHelper,
    getLastError: () => lastHelperError,
  };
}
