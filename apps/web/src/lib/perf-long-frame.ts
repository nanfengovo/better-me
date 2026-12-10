interface FrameScript extends PerformanceEntry {
  sourceURL?: string;
  sourceFunctionName?: string;
  sourceCharPosition?: number;
}

interface LongFrameEntry extends PerformanceEntry {
  blockingDuration: number;
  renderStart: number;
  styleAndLayoutStart: number;
  scripts?: readonly FrameScript[];
}

export interface PerfLongFrame {
  startTime: number;
  durationMs: number;
  blockingMs: number;
  renderStartMs: number | null;
  styleAndLayoutStartMs: number | null;
  script?: {
    durationMs: number;
    path?: string;
    dependency?: string;
    functionName?: string;
    charPosition?: number;
  };
}

function frameTimestamp(value: number): number | null {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function projectScript(script: FrameScript, origin: string | undefined): NonNullable<PerfLongFrame["script"]> {
  const durationMs = Math.round(script.duration);
  if (!script.sourceURL || !origin) return { durationMs };
  try {
    const url = new URL(script.sourceURL, origin);
    if (url.origin !== origin) return { durationMs };
    const appPath = /^\/(assets|src)\//.test(url.pathname) ? url.pathname.slice(0, 180) : undefined;
    // Vite can serve its dependency cache beneath an absolute path. Keep just the dependency filename.
    const dependency = /^\/(?:node_modules\/\.vite|@fs\/.+)\/deps\/([\w@.-]+\.js)$/.exec(url.pathname)?.[1];
    if (!appPath && !dependency) return { durationMs };
    const functionName = script.sourceFunctionName;
    const charPosition = script.sourceCharPosition;
    return {
      durationMs,
      ...(appPath ? { path: appPath } : { dependency }),
      ...(functionName && /^[\w$.<> ]{1,80}$/.test(functionName) ? { functionName } : {}),
      ...(typeof charPosition === "number" && Number.isSafeInteger(charPosition) && charPosition >= 0 ? { charPosition } : {}),
    };
  } catch {
    return { durationMs };
  }
}

export function projectPerfLongFrame(entry: PerformanceEntry, origin: string | undefined): PerfLongFrame | null {
  const frame = entry as LongFrameEntry;
  if (!Number.isFinite(frame.blockingDuration) || (frame.duration < 100 && frame.blockingDuration < 50)) return null;
  let longestScript: FrameScript | undefined;
  for (const script of frame.scripts ?? []) {
    if (Number.isFinite(script.duration) && (!longestScript || script.duration > longestScript.duration)) {
      longestScript = script;
    }
  }
  return {
    startTime: Math.round(frame.startTime),
    durationMs: Math.round(frame.duration),
    blockingMs: Math.round(frame.blockingDuration),
    renderStartMs: frameTimestamp(frame.renderStart),
    styleAndLayoutStartMs: frameTimestamp(frame.styleAndLayoutStart),
    ...(longestScript ? { script: projectScript(longestScript, origin) } : {}),
  };
}
