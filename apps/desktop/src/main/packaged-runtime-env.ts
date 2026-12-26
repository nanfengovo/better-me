import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import path from "node:path";

const STRIPPED_RUNTIME_ENV_RE =
  /^(?:NODE_OPTIONS|NODE_PATH|NODE_CHANNEL_FD|NODE_CHANNEL_SERIALIZATION_MODE|ESBUILD_BINARY_PATH|TSX_TSCONFIG_PATH|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_.*)$/i;

export function sanitizePackagedRuntimeEnv(sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const environment = { ...sourceEnv };
  for (const key of Object.keys(environment)) {
    if (STRIPPED_RUNTIME_ENV_RE.test(key)) delete environment[key];
  }
  return environment;
}

// Electron resolves unpacked modules through virtual app.asar paths. The OS
// cannot spawn those paths. esbuild reads its override at module evaluation,
// including in its sync worker, so set it before the runtime imports the Host.
export function packagedRuntimeEnv(
  sourceEnv: NodeJS.ProcessEnv,
  resourcesPath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): NodeJS.ProcessEnv {
  if (!path.isAbsolute(resourcesPath) || !["darwin", "linux", "win32"].includes(platform)
    || !["arm64", "x64"].includes(arch)) throw new Error("Unsupported packaged runtime target");
  const binary = path.join(realpathSync.native(resourcesPath), "app.asar.unpacked", "node_modules", "@esbuild",
    platform + "-" + arch, platform === "win32" ? "esbuild.exe" : "bin/esbuild");
  if (!lstatSync(binary).isFile() || path.relative(binary, realpathSync.native(binary)) !== "") {
    throw new Error("Expected an unpacked esbuild executable inside the application");
  }
  accessSync(binary, constants.X_OK);
  const environment = sanitizePackagedRuntimeEnv(sourceEnv);
  environment.ESBUILD_BINARY_PATH = binary;
  return environment;
}
