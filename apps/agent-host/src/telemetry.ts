import { AsyncLocalStorage } from "node:async_hooks";
import type { OutgoingHttpHeaders, ServerResponse } from "node:http";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import type { StatementSync } from "node:sqlite";

export const SLOW_SQLITE_THRESHOLD_MS = 20;
const MAX_ROUTES = 64;
const ROUTE_RING_SIZE = 200;
const SLOW_QUERY_RING_SIZE = 50;
/** `monitorEventLoopDelay` samples include the timer resolution itself; report only the lag beyond it. */
const EVENT_LOOP_RESOLUTION_MS = 20;
/** Event-loop stats describe the latest minute instead of an all-time max that never recovers. */
const EVENT_LOOP_WINDOW_MS = 60_000;
const EVENT_LOOP_MIN_WINDOW_SAMPLES = 50;

type EventLoopStats = RuntimePerfSnapshot["eventLoop"];
const EMPTY_EVENT_LOOP: EventLoopStats = { minMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };

function eventLoopLagMs(nanoseconds: number): number {
  return round2(Math.max(0, nanoseconds / 1e6 - EVENT_LOOP_RESOLUTION_MS));
}

export interface RouteTelemetryStat {
  route: string;
  count: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  avgBytes: number;
  errors: number;
}

export interface SqliteSlowQueryEntry {
  label: string;
  durationMs: number;
  timestamp: string;
}

export interface RuntimePerfSnapshot {
  service: "agent-host" | "job-service";
  timestamp: string;
  uptimeSec: number;
  memory: {
    rssMB: number;
    heapUsedMB: number;
    heapTotalMB: number;
    externalMB: number;
  };
  eventLoop: {
    minMs: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
  };
  routes: RouteTelemetryStat[];
  sqliteSlowQueries: SqliteSlowQueryEntry[];
}

type SqliteRequestContext = {
  dbMs: number;
};

const sqliteAsyncContext = new AsyncLocalStorage<SqliteRequestContext>();
const slowQueryListeners = new Set<(entry: SqliteSlowQueryEntry) => void>();
const instrumentedStatements = new WeakSet<object>();

function round2(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

function compactSqlLabel(sql: string): string {
  return sql.replace(/\s+/g, " ").trim().slice(0, 140);
}

export function runWithSqliteRequestTiming<T>(work: () => T): T {
  return sqliteAsyncContext.run({ dbMs: 0 }, work);
}

export function currentSqliteRequestDbMs(): number {
  return sqliteAsyncContext.getStore()?.dbMs ?? 0;
}

export function recordSqliteQuery(label: string, durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  const store = sqliteAsyncContext.getStore();
  if (store) store.dbMs += durationMs;
  if (durationMs > SLOW_SQLITE_THRESHOLD_MS) {
    const entry: SqliteSlowQueryEntry = {
      label: compactSqlLabel(label),
      durationMs: round2(durationMs),
      timestamp: new Date().toISOString(),
    };
    for (const listener of slowQueryListeners) listener(entry);
  }
}

export function timeSqliteQuery<T>(label: string, work: () => T): T {
  const start = performance.now();
  try {
    return work();
  } finally {
    recordSqliteQuery(label, performance.now() - start);
  }
}

export function instrumentSqliteStatement(statement: StatementSync, sql: string): StatementSync {
  if (instrumentedStatements.has(statement)) return statement;
  instrumentedStatements.add(statement);
  const label = compactSqlLabel(sql);
  try {
    const origGet = statement.get.bind(statement);
    const origAll = statement.all.bind(statement);
    const origRun = statement.run.bind(statement);
    Object.defineProperties(statement, {
      get: {
        configurable: true,
        writable: true,
        value: (...args: Parameters<StatementSync["get"]>) => timeSqliteQuery(label, () => origGet(...args)),
      },
      all: {
        configurable: true,
        writable: true,
        value: (...args: Parameters<StatementSync["all"]>) => timeSqliteQuery(label, () => origAll(...args)),
      },
      run: {
        configurable: true,
        writable: true,
        value: (...args: Parameters<StatementSync["run"]>) => timeSqliteQuery(label, () => origRun(...args)),
      },
    });
  } catch {
    // Fallback if a synthetic mock freezes statement methods.
  }
  return statement;
}

type RouteBucket = {
  route: string;
  durations: Float64Array;
  writeIndex: number;
  filled: number;
  count: number;
  maxMs: number;
  totalBytes: number;
  errors: number;
};

function percentileSorted(sorted: Float64Array, p: number): number {
  const len = sorted.length;
  if (len === 0) return 0;
  const idx = Math.min(len - 1, Math.max(0, Math.ceil((p / 100) * len) - 1));
  return round2(sorted[idx] ?? 0);
}

function appendExposeHeader(existing: number | string | string[] | undefined, headerName: string): string {
  if (existing === undefined) return headerName;
  const text = Array.isArray(existing) ? existing.join(", ") : String(existing);
  const parts = text.split(",").map((item) => item.trim()).filter(Boolean);
  if (parts.some((item) => item.toLowerCase() === headerName.toLowerCase())) return parts.join(", ");
  parts.push(headerName);
  return parts.join(", ");
}

function chunkByteLength(chunk: unknown, encoding?: BufferEncoding): number {
  if (!chunk) return 0;
  if (Buffer.isBuffer(chunk)) return chunk.byteLength;
  if (chunk instanceof Uint8Array) return chunk.byteLength;
  if (typeof chunk === "string") return Buffer.byteLength(chunk, encoding ?? "utf8");
  return 0;
}

export function normalizeAgentHostRoute(method: string | undefined, pathname: string): string {
  const m = (method ?? "GET").toUpperCase();
  const normalized = pathname
    .replace(/\/(ct_[a-f0-9]{32})(?=\/|$)/g, "/:taskId")
    .replace(/\/(img_[a-f0-9]{32})(?=\/|$)/g, "/:imageId")
    .replace(/\/(out_[a-f0-9]{32})(?=\/|$)/g, "/:outputId")
    .replace(/\/(fact_[a-f0-9]{24})(?=\/|$)/g, "/:factId")
    .replace(/\/(tool_[a-f0-9]{32})(?=\/|$)/g, "/:toolId")
    .replace(/^\/api\/v1\/agent\/recovery\/([a-f0-9]{32})\/(documents|sessions)\/([^/]+)$/, "/api/v1/agent/recovery/:archiveId/$2/:itemId")
    .replace(/^\/api\/v1\/agent\/runs\/([^/]+)(\/events|\/cancel)?$/, "/api/v1/agent/runs/:runId$2")
    .replace(/^\/api\/v1\/agent\/jd-match\/state\/([^/]+)$/, "/api/v1/agent/jd-match/state/:threadId")
    .replace(/^\/api\/v1\/agent\/workflows\/career\/state\/([^/]+)$/, "/api/v1/agent/workflows/career/state/:threadId")
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, "/:uuid")
    .replace(/\/[0-9a-f]{24,64}(?=\/|$)/gi, "/:id");
  return `${m} ${normalized}`;
}

export function createRuntimeTelemetryCollector(service: "agent-host" | "job-service") {
  const histogram = monitorEventLoopDelay({ resolution: EVENT_LOOP_RESOLUTION_MS });
  histogram.enable();
  let closed = false;
  let eventLoopWindowStartedAt = performance.now();
  let previousEventLoopWindow: EventLoopStats | undefined;

  const readEventLoopHistogram = (): EventLoopStats | undefined => {
    if (!(histogram.count > 0 && Number.isFinite(histogram.min) && histogram.min <= histogram.max)) return undefined;
    return {
      minMs: eventLoopLagMs(histogram.min),
      p50Ms: eventLoopLagMs(histogram.percentile(50)),
      p95Ms: eventLoopLagMs(histogram.percentile(95)),
      p99Ms: eventLoopLagMs(histogram.percentile(99)),
      maxMs: eventLoopLagMs(histogram.max),
    };
  };

  const readEventLoop = (): EventLoopStats => {
    const now = performance.now();
    if (now - eventLoopWindowStartedAt >= EVENT_LOOP_WINDOW_MS) {
      previousEventLoopWindow = readEventLoopHistogram() ?? previousEventLoopWindow;
      histogram.reset();
      eventLoopWindowStartedAt = now;
    }
    const current = readEventLoopHistogram();
    if (current && (histogram.count >= EVENT_LOOP_MIN_WINDOW_SAMPLES || !previousEventLoopWindow)) return current;
    return previousEventLoopWindow ?? current ?? EMPTY_EVENT_LOOP;
  };

  const routeMap = new Map<string, RouteBucket>();
  const slowQueries: SqliteSlowQueryEntry[] = [];

  const pushSlowQuery = (entry: SqliteSlowQueryEntry) => {
    if (slowQueries.length >= SLOW_QUERY_RING_SIZE) {
      slowQueries.shift();
    }
    slowQueries.push(entry);
  };
  slowQueryListeners.add(pushSlowQuery);

  function recordRoute(route: string, durationMs: number, bytes: number, isError: boolean): void {
    const dur = Math.max(0, durationMs);
    let bucket = routeMap.get(route);
    if (!bucket) {
      if (routeMap.size >= MAX_ROUTES) {
        const oldestKey = routeMap.keys().next().value;
        if (oldestKey !== undefined) routeMap.delete(oldestKey);
      }
      bucket = {
        route,
        durations: new Float64Array(ROUTE_RING_SIZE),
        writeIndex: 0,
        filled: 0,
        count: 0,
        maxMs: 0,
        totalBytes: 0,
        errors: 0,
      };
      routeMap.set(route, bucket);
    } else {
      routeMap.delete(route);
      routeMap.set(route, bucket);
    }
    bucket.durations[bucket.writeIndex] = dur;
    bucket.writeIndex = (bucket.writeIndex + 1) % ROUTE_RING_SIZE;
    if (bucket.filled < ROUTE_RING_SIZE) bucket.filled++;
    bucket.count++;
    if (dur > bucket.maxMs) bucket.maxMs = dur;
    bucket.totalBytes += Math.max(0, bytes);
    if (isError) bucket.errors++;
  }

  function instrumentResponse(res: ServerResponse, resolveRoute: () => string): void {
    const startMs = performance.now();
    let bytesWritten = 0;
    let timingApplied = false;

    const buildServerTiming = (): string => {
      const appMs = round2(Math.max(0, performance.now() - startMs));
      const dbMs = round2(currentSqliteRequestDbMs());
      return dbMs > 0 ? `app;dur=${appMs}, db;dur=${dbMs}` : `app;dur=${appMs}`;
    };

    const applyHeadersBeforeFlush = () => {
      if (timingApplied || res.headersSent) return;
      timingApplied = true;
      if (typeof res.setHeader === "function") {
        res.setHeader("Server-Timing", buildServerTiming());
        const prevExpose = typeof res.getHeader === "function" ? res.getHeader("Access-Control-Expose-Headers") : undefined;
        res.setHeader("Access-Control-Expose-Headers", appendExposeHeader(prevExpose, "Server-Timing"));
      }
    };

    if (typeof res.writeHead === "function") {
      const origWriteHead = res.writeHead.bind(res);
      res.writeHead = ((statusCode: number, statusMessageOrHeaders?: string | OutgoingHttpHeaders | OutgoingHttpHeaders[], maybeHeaders?: OutgoingHttpHeaders | OutgoingHttpHeaders[]) => {
        if (!timingApplied && !res.headersSent) {
          timingApplied = true;
          const serverTiming = buildServerTiming();
          const rawHeaders = typeof statusMessageOrHeaders === "object" && statusMessageOrHeaders !== null
            ? statusMessageOrHeaders
            : maybeHeaders;
          const prevExpose = typeof res.getHeader === "function" ? res.getHeader("Access-Control-Expose-Headers") : undefined;
          if (rawHeaders && !Array.isArray(rawHeaders)) {
            const lowerKeys = Object.keys(rawHeaders);
            const timingKey = lowerKeys.find((k) => k.toLowerCase() === "server-timing");
            if (!timingKey) {
              rawHeaders["server-timing"] = serverTiming;
            }
            const exposeKey = lowerKeys.find((k) => k.toLowerCase() === "access-control-expose-headers");
            if (exposeKey) {
              rawHeaders[exposeKey] = appendExposeHeader(rawHeaders[exposeKey] as string | string[] | number | undefined, "Server-Timing");
            } else {
              rawHeaders["access-control-expose-headers"] = appendExposeHeader(prevExpose, "Server-Timing");
            }
          } else if (typeof res.setHeader === "function") {
            res.setHeader("Server-Timing", serverTiming);
            res.setHeader("Access-Control-Expose-Headers", appendExposeHeader(prevExpose, "Server-Timing"));
          }
        }
        return origWriteHead(statusCode, statusMessageOrHeaders as never, maybeHeaders as never);
      }) as typeof res.writeHead;
    }

    if (typeof res.write === "function") {
      const origWrite = res.write.bind(res);
      res.write = ((chunk: unknown, encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void), cb?: (error: Error | null | undefined) => void) => {
        applyHeadersBeforeFlush();
        bytesWritten += chunkByteLength(chunk, typeof encodingOrCb === "string" ? encodingOrCb : undefined);
        return origWrite(chunk as never, encodingOrCb as never, cb as never);
      }) as typeof res.write;
    }

    if (typeof res.end === "function") {
      const origEnd = res.end.bind(res);
      res.end = ((chunk?: unknown, encodingOrCb?: BufferEncoding | (() => void), cb?: () => void) => {
        applyHeadersBeforeFlush();
        if (typeof chunk !== "function") {
          bytesWritten += chunkByteLength(chunk, typeof encodingOrCb === "string" ? encodingOrCb : undefined);
        }
        return origEnd(chunk as never, encodingOrCb as never, cb as never);
      }) as typeof res.end;
    }

    if (typeof res.once === "function") {
      res.once("finish", () => {
        const durMs = Math.max(0, performance.now() - startMs);
        recordRoute(resolveRoute(), durMs, bytesWritten, res.statusCode >= 500);
      });
    }
  }

  function snapshot(): RuntimePerfSnapshot {
    const mem = process.memoryUsage();
    const eventLoop = readEventLoop();

    const routes: RouteTelemetryStat[] = [];
    for (const bucket of routeMap.values()) {
      const sample = bucket.durations.slice(0, bucket.filled);
      sample.sort();
      routes.push({
        route: bucket.route,
        count: bucket.count,
        p50Ms: percentileSorted(sample, 50),
        p95Ms: percentileSorted(sample, 95),
        p99Ms: percentileSorted(sample, 99),
        maxMs: round2(bucket.maxMs),
        avgBytes: bucket.count > 0 ? Math.round(bucket.totalBytes / bucket.count) : 0,
        errors: bucket.errors,
      });
    }
    routes.sort((a, b) => b.p95Ms - a.p95Ms || b.count - a.count);

    return {
      service,
      timestamp: new Date().toISOString(),
      uptimeSec: round2(process.uptime()),
      memory: {
        rssMB: round2(mem.rss / (1024 * 1024)),
        heapUsedMB: round2(mem.heapUsed / (1024 * 1024)),
        heapTotalMB: round2(mem.heapTotal / (1024 * 1024)),
        externalMB: round2(mem.external / (1024 * 1024)),
      },
      eventLoop,
      routes,
      sqliteSlowQueries: [...slowQueries],
    };
  }

  function close(): void {
    if (closed) return;
    closed = true;
    slowQueryListeners.delete(pushSlowQuery);
    try {
      histogram.disable();
    } catch {
      // Already disabled.
    }
  }

  return {
    recordRoute,
    recordSlowQuery: pushSlowQuery,
    instrumentResponse,
    snapshot,
    close,
  };
}
