/**
 * Optional foreground supervisor for macOS/Linux deployments without Docker Compose.
 * Run: node apps/web/server/runtime-supervisor.mjs
 * Use a persistent BETTER_ME_DATA_DIR, and do not start a second runtime for it.
 * The existing runtime health watchdog exits the child after repeated failures;
 * this process then restarts the same entry with its original ports and data.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";

const APP_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ENTRY = fileURLToPath(new URL("./runtime-server.ts", import.meta.url));
const log = message => console.error("[runtime-supervisor] " + message);

/** Optional arguments are for isolated subprocess tests, never remote input or CLI flags. */
export async function superviseRuntime({
  args = ["--import", "tsx", ENTRY],
  cwd = APP_ROOT,
  env = process.env,
  initialDelayMs = 1_000,
  maxDelayMs = 30_000,
  stableAfterMs = 30_000,
  shutdownGraceMs = 27_000,
} = {}) {
  if (process.platform === "win32") throw new Error("The runtime supervisor requires POSIX signals. Use Docker Compose or a platform service manager on Windows.");
  const inheritedEnv = { ...env };
  const abort = new AbortController();
  let child;
  let forceStopTimer;
  let retryDelay = initialDelayMs;

  function stop(signal) {
    if (abort.signal.aborted) return;
    abort.abort(); // Cancel any restart, even when the child has already exited.
    const active = child;
    if (!active || active.exitCode !== null || active.signalCode !== null) return;
    active.kill(signal);
    forceStopTimer = setTimeout(() => {
      if (active.exitCode !== null || active.signalCode !== null) return;
      log("Shutdown grace period expired; terminating runtime child.");
      active.kill("SIGKILL");
    }, shutdownGraceMs);
  }

  const interrupt = () => stop("SIGINT");
  const terminate = () => stop("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    while (!abort.signal.aborted) {
      const startedAt = performance.now();
      // Separate the child from the foreground terminal's signal group on POSIX:
      // Ctrl-C reaches the supervisor once, then the child once, allowing a drain.
      const active = spawn(process.execPath, args, {
        cwd, env: inheritedEnv, stdio: ["ignore", "inherit", "inherit"], detached: true,
      });
      child = active;
      let spawnError;
      active.on("error", error => { spawnError = error.code ?? error.name; });
      const { code, signal } = await new Promise(resolve => {
        active.once("close", (code, signal) => resolve({ code, signal }));
      });
      child = undefined;
      clearTimeout(forceStopTimer);
      if (abort.signal.aborted) break;

      if (performance.now() - startedAt >= stableAfterMs) retryDelay = initialDelayMs;
      const reason = spawnError ?? signal ?? ("exit " + code);
      log("Runtime child stopped (" + reason + "); retrying in " + retryDelay + "ms.");
      try { await delay(retryDelay, undefined, { signal: abort.signal }); }
      catch (error) { if (!abort.signal.aborted) throw error; }
      retryDelay = Math.min(retryDelay * 2, maxDelayMs);
    }
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    clearTimeout(forceStopTimer);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 2) {
    log("Usage: node apps/web/server/runtime-supervisor.mjs (configure runtime via environment).");
    process.exitCode = 2;
  } else {
    await superviseRuntime();
  }
}
