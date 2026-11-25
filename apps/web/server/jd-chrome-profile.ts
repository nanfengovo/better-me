import os from "node:os";
import { readlink } from "node:fs/promises";
import { join } from "node:path";

/** Inspect Chromium's POSIX profile ownership without deleting or opening profile data. */
export async function chromiumProfileOccupancy(profile: string): Promise<"clear" | "occupied" | "unknown"> {
  if (process.platform === "win32") return "unknown";
  let lock: string;
  try { lock = await readlink(join(profile, "SingletonLock")); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "clear" : "unknown"; }
  const [, host, processId] = lock.match(/^(.+)-(\d+)$/) ?? [];
  if (!host || host !== os.hostname()) return "unknown";
  const pid = Number(processId);
  if (!Number.isSafeInteger(pid) || pid < 1) return "unknown";
  try { process.kill(pid, 0); return "occupied"; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH" ? "clear" : "unknown"; }
}
