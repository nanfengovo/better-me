import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, createBrotliCompress, createGzip, gzip, gzipSync } from "node:zlib";
import { COMPACT_BROWSE_ACCEPT, createToolRegistry, type TrustedToolContext } from "@better-me/opportunities";
import type { JobRuntimeHealth, SerializedToolResult } from "./application-runtime-protocol.js";
import { OwnerIdSchema, actorScopeForOwner } from "./repository-schema.js";
import {
  createRuntimeTelemetryCollector,
  mergeExternalSqliteStats,
  normalizeJobServiceRoute,
  runWithSqliteRequestTiming,
} from "./telemetry.js";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);
const COMPRESS_MIN_BYTES = 1024;
const BROWSE_VIEW_MARKER_TEXT = ',"value":{"protocol":"better-me/atlas-browse-v1","kind":"view","snapshot":"';
const BROWSE_VIEW_MARKER = Buffer.from(BROWSE_VIEW_MARKER_TEXT);
const BROWSE_CACHE_LIMIT = 4;
const BROWSE_BROTLI_PREFIX_LEN = 192;
const BROWSE_BROTLI_MAX_PREFIX_BYTES = 190;

// 190 bytes of distinct 2-byte pairs over byte values impossible in UTF-8 JSON (0x00..0x1f, 0xc0, 0xc1, 0xf5..0xff)
// followed by two ASCII spaces (0x20, 0x20), ensuring zero internal LZ77 backreferences (preserving RFC 7932's
// initial 4-distance ring buffer [16, 15, 11, 4]) and exact pos=192 + literal context (0x20, 0x20) at suffix start.
const BROWSE_BROTLI_DUMMY_PREFIX: Buffer = (() => {
  const nonJsonBytes = [
    ...Array.from({ length: 32 }, (_, i) => i),
    0xc0, 0xc1, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff,
  ];
  const buf = Buffer.alloc(BROWSE_BROTLI_PREFIX_LEN);
  let offset = 0;
  outer: for (let i = 0; i < nonJsonBytes.length; i++) {
    for (let j = i + 1; j < nonJsonBytes.length; j++) {
      if (offset + 2 <= BROWSE_BROTLI_MAX_PREFIX_BYTES) {
        buf[offset++] = nonJsonBytes[i]!;
        buf[offset++] = nonJsonBytes[j]!;
      } else {
        break outer;
      }
    }
  }
  buf[190] = 0x20;
  buf[191] = 0x20;
  return buf;
})();

function compressBrowseBrotliSuffix(suffixBuf: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const compressor = createBrotliCompress({
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
        [zlibConstants.BROTLI_PARAM_LGWIN]: 24,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: BROWSE_BROTLI_PREFIX_LEN + suffixBuf.byteLength,
      },
    });
    let afterPrefixFlush = false;
    const suffixChunks: Buffer[] = [];
    compressor.on("data", (chunk: Buffer) => {
      if (afterPrefixFlush) suffixChunks.push(chunk);
    });
    compressor.on("error", reject);
    compressor.on("end", () => resolve(Buffer.concat(suffixChunks)));
    compressor.write(BROWSE_BROTLI_DUMMY_PREFIX);
    compressor.flush(zlibConstants.BROTLI_OPERATION_FLUSH, () => {
      afterPrefixFlush = true;
      compressor.end(suffixBuf);
    });
  });
}

function encodePaddedBrotliPrefix192(prefixBuf: Buffer): Buffer {
  // RFC 7932 Section 9.1 & 9.2: WBITS=24 (0b1111, 4 bits) | ISLAST=0 (1 bit) | MNIBBLES=00 (2 bits, 4 nibbles)
  // | MLEN-1=191 (16 bits) | ISUNCOMPRESSED=1 (1 bit) = 24 bits (3 exact bytes) + 192 raw bytes.
  const header24 = 0x0f | ((BROWSE_BROTLI_PREFIX_LEN - 1) << 7) | (1 << 23);
  const out = Buffer.allocUnsafe(3 + BROWSE_BROTLI_PREFIX_LEN);
  out[0] = header24 & 0xff;
  out[1] = (header24 >>> 8) & 0xff;
  out[2] = (header24 >>> 16) & 0xff;
  prefixBuf.copy(out, 3);
  out.fill(0x20, 3 + prefixBuf.byteLength, 3 + BROWSE_BROTLI_PREFIX_LEN);
  return out;
}

type BrowseCompressionCaches = {
  br: Map<string, Promise<Buffer>>;
  gzip: Map<string, Promise<Buffer>>;
};

type Registry = Pick<ReturnType<typeof createToolRegistry>, "execute"> & {
  /** The isolated runtime has already validated and serialized this response. */
  executeSerialized?: (
    tool: string,
    input: unknown,
    context: TrustedToolContext,
    options?: { knownBrowseSnapshots?: readonly string[] },
  ) => Promise<Omit<SerializedToolResult, "json"> & { json: string | Uint8Array }>;
  executeSerializedBytes?: (
    tool: string,
    input: unknown,
    context: TrustedToolContext,
    options?: { knownBrowseSnapshots?: readonly string[] },
  ) => Promise<Omit<SerializedToolResult, "json"> & { json: Uint8Array }>;
};
export interface JobHttpOptions {
  registry: Registry;
  health?: () => JobRuntimeHealth;
  token: string;
  allowedOrigins: readonly string[];
  host?: "127.0.0.1" | "::1";
  port?: number;
  maxRequestBytes?: number;
  trustProxySecret?: string;
}

const ROUTES: Array<{ method: string; path: RegExp; tool: string; key?: string }> = [
  { method: "POST", path: /^\/api\/v1\/atlas\/browse$/, tool: "jobs.browse" },
  { method: "POST", path: /^\/api\/v1\/atlas\/query$/, tool: "jobs.browse-query" },
  { method: "POST", path: /^\/api\/v1\/atlas\/penetration$/, tool: "jobs.browse-penetration" },
  { method: "POST", path: /^\/api\/v1\/atlas\/detail$/, tool: "jobs.browse-detail" },
  { method: "GET", path: /^\/api\/v1\/enrichment\/status$/, tool: "enrichment.status" },
  { method: "POST", path: /^\/api\/v1\/jobs\/address-enrichment\/plan$/, tool: "jobs.plan-address-enrichment" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reconciliation\/candidates$/, tool: "jobs.list-merge-candidates" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reconciliation\/preview$/, tool: "jobs.preview-merge" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reconciliation\/preview-revoke$/, tool: "jobs.preview-revoke-merge" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reconciliation\/merge$/, tool: "jobs.merge" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reconciliation\/reject$/, tool: "jobs.reject-merge" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reconciliation\/history$/, tool: "jobs.list-merge-decisions" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reconciliation\/revoke$/, tool: "jobs.revoke-merge" },
  { method: "POST", path: /^\/api\/v1\/jobs\/search$/, tool: "jobs.search" },
  { method: "POST", path: /^\/api\/v1\/jobs\/discover-official$/, tool: "jobs.discover-official" },
  { method: "POST", path: /^\/api\/v1\/jobs\/watch\/start$/, tool: "jobs.watch-start" },
  { method: "POST", path: /^\/api\/v1\/jobs\/watch\/status$/, tool: "jobs.watch-status" },
  { method: "POST", path: /^\/api\/v1\/jobs\/watch\/enable$/, tool: "jobs.watch-enable" },
  { method: "POST", path: /^\/api\/v1\/jobs\/watch\/ack$/, tool: "jobs.watch-ack" },
  { method: "POST", path: /^\/api\/v1\/jobs\/watch\/import$/, tool: "jobs.watch-import" },
  { method: "POST", path: /^\/api\/v1\/jobs\/discover-official\/import$/, tool: "jobs.import-discovered-official" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reviewed-cards\/preview$/, tool: "jobs.preview-reviewed-cards" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reviewed-cards\/import$/, tool: "jobs.import-reviewed-cards" },
  { method: "POST", path: /^\/api\/v1\/jobs\/reviewed-cards\/receipt$/, tool: "jobs.lookup-reviewed-cards-receipt" },
  { method: "POST", path: /^\/api\/v1\/jobs\/phone-cards\/preview$/, tool: "jobs.preview-phone-cards" },
  { method: "POST", path: /^\/api\/v1\/jobs\/phone-cards\/import$/, tool: "jobs.import-phone-cards" },
  { method: "POST", path: /^\/api\/v1\/jobs\/phone-cards\/receipt$/, tool: "jobs.lookup-phone-cards-receipt" },
  { method: "POST", path: /^\/api\/v1\/jobs\/detail-locations\/preview$/, tool: "jobs.preview-detail-locations" },
  { method: "POST", path: /^\/api\/v1\/jobs\/detail-locations\/import$/, tool: "jobs.import-detail-locations" },
  { method: "POST", path: /^\/api\/v1\/locations\/geocode-candidates$/, tool: "locations.geocode-candidates" },
  { method: "POST", path: /^\/api\/v1\/locations\/office-address\/candidates$/, tool: "locations.office-address-candidates" },
  { method: "POST", path: /^\/api\/v1\/locations\/office-address\/preview$/, tool: "locations.preview-office-confirmation" },
  { method: "POST", path: /^\/api\/v1\/locations\/office-address\/confirmations$/, tool: "locations.confirm-office-address" },
  { method: "POST", path: /^\/api\/v1\/locations\/office-address\/revoke$/, tool: "locations.revoke-office-address" },
  { method: "POST", path: /^\/api\/v1\/locations\/map-references$/, tool: "locations.map-references" },
  { method: "POST", path: /^\/api\/v1\/locations\/confirmations\/preview$/, tool: "locations.preview-confirmation" },
  { method: "POST", path: /^\/api\/v1\/locations\/confirmations$/, tool: "locations.confirm" },
  { method: "POST", path: /^\/api\/v1\/locations\/confirmations\/revoke$/, tool: "locations.revoke-confirmation" },
  { method: "GET", path: /^\/api\/v1\/jobs\/([^/]+)$/, tool: "jobs.read-detail", key: "jobId" },
  { method: "GET", path: /^\/api\/v1\/sources$/, tool: "sources.list" },
  { method: "POST", path: /^\/api\/v1\/sources$/, tool: "sources.register" },
  { method: "POST", path: /^\/api\/v1\/sources\/discover$/, tool: "sources.discover" },
  { method: "POST", path: /^\/api\/v1\/companies\/discover-careers$/, tool: "companies.discover-careers" },
  { method: "GET", path: /^\/api\/v1\/companies\/employer-signals$/, tool: "companies.employer-signal-capabilities" },
  { method: "POST", path: /^\/api\/v1\/companies\/employer-signals$/, tool: "companies.employer-signals" },
  { method: "GET", path: /^\/api\/v1\/companies\/discovery-capabilities$/, tool: "companies.discovery-capabilities" },
  { method: "POST", path: /^\/api\/v1\/companies\/controllers\/preview$/, tool: "companies.preview-controller-override" },
  { method: "POST", path: /^\/api\/v1\/companies\/controllers\/confirm$/, tool: "companies.confirm-controller-override" },
  { method: "POST", path: /^\/api\/v1\/companies\/controllers\/revoke$/, tool: "companies.revoke-controller-override" },
  { method: "POST", path: /^\/api\/v1\/compensations\/audit\/preview$/, tool: "compensations.preview-audit" },
  { method: "POST", path: /^\/api\/v1\/compensations\/audit\/confirm$/, tool: "compensations.confirm-audit" },
  { method: "POST", path: /^\/api\/v1\/compensations\/audit\/revoke$/, tool: "compensations.revoke-audit" },
  { method: "POST", path: /^\/api\/v1\/sources\/inspect$/, tool: "sources.inspect" },
  { method: "POST", path: /^\/api\/v1\/sources\/propose$/, tool: "sources.propose" },
  { method: "POST", path: /^\/api\/v1\/sources\/([^/]+)\/preview$/, tool: "sources.preview", key: "sourceId" },
  { method: "POST", path: /^\/api\/v1\/sources\/([^/]+)\/sync$/, tool: "sources.sync", key: "sourceId" },
  { method: "GET", path: /^\/api\/v1\/runs$/, tool: "runs.list" },
  { method: "GET", path: /^\/api\/v1\/runs\/([^/]+)$/, tool: "runs.read", key: "runId" },
  { method: "POST", path: /^\/api\/v1\/runs\/([^/]+)\/cancel$/, tool: "runs.cancel", key: "runId" },
  { method: "POST", path: /^\/api\/v1\/dataset\/import$/, tool: "jobs.import-public" },
  { method: "GET", path: /^\/api\/v1\/dataset\/export$/, tool: "jobs.export-public" },
  { method: "POST", path: /^\/api\/v1\/dataset\/sync$/, tool: "jobs.sync-public" },
  { method: "POST", path: /^\/api\/v1\/dataset\/sync-page$/, tool: "jobs.sync-pages" },
  { method: "POST", path: /^\/api\/v1\/dataset\/baseline$/, tool: "jobs.baseline-page" },
  { method: "POST", path: /^\/api\/v1\/dataset\/baseline\/close$/, tool: "jobs.baseline-close" },
  { method: "GET", path: /^\/api\/v1\/leads$/, tool: "leads.list" },
];
/** Full public-index snapshots need more room than ordinary tools; writes retain their tighter limit. */
export function toolResponseBudgetBytes(tool: string): number {
  return (tool === "jobs.sync-public" || tool === "jobs.export-public" ? 96 : 64) * 1024 * 1024;
}
function negotiateEncoding(header: string | string[] | undefined): "br" | "gzip" | null {
  if (!header) return null;
  const weights = new Map<string, number>();
  for (const raw of (Array.isArray(header) ? header.join(",") : header).toLowerCase().split(",")) {
    const [name, ...params] = raw.trim().split(/\s*;\s*/);
    if (!name || !["br", "gzip", "*", "identity"].includes(name)) continue;
    const q = params.length ? /^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(params.join(";")) : undefined;
    weights.set(name, params.length ? Number(q?.[1] ?? 0) : 1);
  }
  const br = weights.get("br") ?? weights.get("*") ?? 0;
  const gzip = weights.get("gzip") ?? weights.get("*") ?? 0;
  if (Math.max(br, gzip) <= 0 || (weights.get("identity") ?? 0) > Math.max(br, gzip)) return null;
  return br >= gzip ? "br" : "gzip";
}

// A full export can be tens of MB. Keep only one bounded slice waiting on
// zlib/socket backpressure instead of materializing a second whole response.
const STREAM_THRESHOLD = 1024 * 1024;
function* responseSlices(raw: Buffer) {
  const size = 256 * 1024;
  for (let offset = 0; offset < raw.length; offset += size) yield raw.subarray(offset, offset + size);
}

async function sendPayload(
  request: IncomingMessage,
  response: ServerResponse,
  status: number,
  payload: string | Uint8Array,
  browseCaches?: BrowseCompressionCaches,
): Promise<void> {
  if (response.destroyed || response.writableEnded) return;
  const headers: Record<string, string | number> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  const acceptEncoding = request.headers["accept-encoding"];
  const negotiated = negotiateEncoding(acceptEncoding);
  // Multi-stream Brotli (RFC 7932 WBITS=24 byte-aligned uncompressed prefix + cached suffix) & multi-member Gzip cache
  // for large immutable browse views: compress the 40MB+ value suffix once per snapshot ID with zero warm concat/CPU.
  if (browseCaches && negotiated) {
    const isString = typeof payload === "string";
    const roughLen = isString ? payload.length : payload.byteLength;
    if (roughLen >= COMPRESS_MIN_BYTES) {
      let markerIndex: number;
      let snapshotId = "";
      if (isString) {
        const head = payload.slice(0, 256);
        markerIndex = head.indexOf(BROWSE_VIEW_MARKER_TEXT);
        if (markerIndex > 0) {
          const snapStart = markerIndex + BROWSE_VIEW_MARKER_TEXT.length;
          const snapEnd = snapStart + 32;
          if (snapEnd < head.length && head.charCodeAt(snapEnd) === 34) {
            snapshotId = head.slice(snapStart, snapEnd);
          }
        }
      } else {
        const rawView = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
        const head = rawView.subarray(0, Math.min(256, rawView.byteLength));
        markerIndex = head.indexOf(BROWSE_VIEW_MARKER);
        if (markerIndex > 0) {
          const snapStart = markerIndex + BROWSE_VIEW_MARKER.byteLength;
          const snapEnd = snapStart + 32;
          if (snapEnd < head.byteLength && head[snapEnd] === 34) {
            snapshotId = head.subarray(snapStart, snapEnd).toString("ascii");
          }
        }
      }
      if (markerIndex > 0 && /^[a-f0-9]{32}$/.test(snapshotId)) {
        const prefixBuf = isString
          ? Buffer.from(payload.slice(0, markerIndex), "utf8")
          : Buffer.from(payload.buffer, payload.byteOffset, markerIndex);
        if (negotiated === "br" && prefixBuf.byteLength <= BROWSE_BROTLI_MAX_PREFIX_BYTES) {
          let suffixPromise = browseCaches.br.get(snapshotId);
          if (!suffixPromise) {
            const suffixBuf = isString
              ? Buffer.from(payload.slice(markerIndex), "utf8")
              : Buffer.from(payload.buffer, payload.byteOffset + markerIndex, payload.byteLength - markerIndex);
            suffixPromise = compressBrowseBrotliSuffix(suffixBuf).catch((error) => {
              browseCaches.br.delete(snapshotId);
              throw error;
            });
            browseCaches.br.set(snapshotId, suffixPromise);
            while (browseCaches.br.size > BROWSE_CACHE_LIMIT) {
              browseCaches.br.delete(browseCaches.br.keys().next().value!);
            }
          }
          const prefixBr = encodePaddedBrotliPrefix192(prefixBuf);
          const suffixBr = await suffixPromise;
          if (response.destroyed || response.writableEnded) return;
          headers["content-encoding"] = "br";
          headers["content-length"] = prefixBr.byteLength + suffixBr.byteLength;
          response.writeHead(status, headers);
          response.write(prefixBr);
          response.end(suffixBr);
          return;
        }
        if (negotiated === "gzip") {
          let suffixPromise = browseCaches.gzip.get(snapshotId);
          if (!suffixPromise) {
            const suffixBuf = isString
              ? Buffer.from(payload.slice(markerIndex), "utf8")
              : Buffer.from(payload.buffer, payload.byteOffset + markerIndex, payload.byteLength - markerIndex);
            suffixPromise = gzipAsync(suffixBuf, { level: 4 }).catch((error) => {
              browseCaches.gzip.delete(snapshotId);
              throw error;
            });
            browseCaches.gzip.set(snapshotId, suffixPromise);
            while (browseCaches.gzip.size > BROWSE_CACHE_LIMIT) {
              browseCaches.gzip.delete(browseCaches.gzip.keys().next().value!);
            }
          }
          const prefixGz = gzipSync(prefixBuf, { level: 1 });
          const suffixGz = await suffixPromise;
          if (response.destroyed || response.writableEnded) return;
          headers["content-encoding"] = "gzip";
          headers["content-length"] = prefixGz.byteLength + suffixGz.byteLength;
          response.writeHead(status, headers);
          response.write(prefixGz);
          response.end(suffixGz);
          return;
        }
      }
    }
  }
  const raw = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  if (raw.byteLength >= STREAM_THRESHOLD) {
    if (negotiated) headers["content-encoding"] = negotiated;
    else headers["content-length"] = raw.byteLength;
    response.writeHead(status, headers);
    if (!negotiated) await pipeline(responseSlices(raw), response);
    else {
      const compressor = negotiated === "gzip" ? createGzip({ level: 3 }) : createBrotliCompress({
        params: {
          [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
          [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
        },
      });
      await pipeline(responseSlices(raw), compressor, response);
    }
    return;
  }
  if (raw.byteLength >= COMPRESS_MIN_BYTES && negotiated) {
    const compressed = negotiated === "br"
      ? await brotliAsync(raw, {
          params: {
            [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
            [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
          },
        })
      : await gzipAsync(raw, { level: 3 });
    if (response.destroyed || response.writableEnded) return;
    if (compressed.byteLength < raw.byteLength) {
      headers["content-encoding"] = negotiated;
      headers["content-length"] = compressed.byteLength;
      response.writeHead(status, headers);
      response.end(compressed);
      return;
    }
  }
  headers["content-length"] = raw.byteLength;
  response.writeHead(status, headers);
  response.end(raw);
}
function send(response: ServerResponse, status: number, value: unknown): void {
  if (response.destroyed || response.writableEnded) return;
  const raw = Buffer.from(JSON.stringify(value), "utf8");
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-length": raw.byteLength,
  });
  response.end(raw);
}
function sameToken(header: string | undefined, token: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
function loopback(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
function sameOwnerSignature(header: string | string[] | undefined, ownerId: string, secret: string): boolean {
  if (typeof header !== "string") return false;
  const normalized = header.startsWith("sha256=") ? header.slice(7) : header;
  if (!/^[a-f0-9]{64}$/i.test(normalized)) return false;
  const expected = createHmac("sha256", secret).update(ownerId).digest();
  const actual = Buffer.from(normalized.toLowerCase(), "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
async function readBody(request: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const length = request.headers["content-length"];
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw new Error("too-large");
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of request) {
    const value = Buffer.from(chunk);
    received += value.byteLength;
    if (received > maxBytes) throw new Error("too-large");
    chunks.push(value);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid-json");
  return value as Record<string, unknown>;
}

/** Dedicated loopback API. No browser profiles, shell commands, private resume data or URL proxy. */
export function createJobHttpServer(options: JobHttpOptions) {
  if (!/^[A-Za-z0-9_-]{32,200}$/.test(options.token)) throw new Error("A strong local service token is required.");
  const origins = new Set(options.allowedOrigins.map((origin) => {
    const parsed = new URL(origin);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin || parsed.username || parsed.password) throw new Error("Invalid configured UI origin.");
    return origin;
  }));
  const token = options.token;
  const maxBytes = options.maxRequestBytes ?? 64 * 1024 * 1024;
  const browseCaches: BrowseCompressionCaches = {
    br: new Map<string, Promise<Buffer>>(),
    gzip: new Map<string, Promise<Buffer>>(),
  };
  const telemetry = createRuntimeTelemetryCollector("job-service");
  const server = createServer((request, response) => runWithSqliteRequestTiming(async () => {
    let routeLabel = `${(request.method ?? "GET").toUpperCase()} /invalid`;
    telemetry.instrumentResponse(response, () => routeLabel);
    // Host and peer checks protect the local API against DNS rebinding as well as CORS bypass.
    const listening = server.address();
    const port = listening && typeof listening === "object" ? listening.port : options.port;
    const hosts = new Set([`127.0.0.1:${port}`, `[::1]:${port}`]);
    if (!loopback(request.socket.remoteAddress) || !hosts.has(request.headers.host ?? "")) return send(response, 403, { error: "local-origin-required" });
    const origin = request.headers.origin;
    if (origin !== undefined && !origins.has(origin)) return send(response, 403, { error: "origin-not-allowed" });
    if (origin !== undefined) {
      response.setHeader("access-control-allow-origin", origin);
      response.setHeader("vary", "Origin, Accept-Encoding");
    } else {
      response.setHeader("vary", "Accept-Encoding");
    }
    if (request.url?.startsWith("/") && !request.url.startsWith("//")) {
      try {
        const parsedPath = new URL(request.url, "http://127.0.0.1").pathname;
        routeLabel = normalizeJobServiceRoute(request.method, parsedPath);
      } catch { /* retain fallback label */ }
    }
    if (request.method === "OPTIONS") {
      if (!origin || !["GET", "POST"].includes(request.headers["access-control-request-method"] ?? "")) return send(response, 403, { error: "invalid-preflight" });
      const names = (request.headers["access-control-request-headers"] ?? "").toLowerCase().split(",").map((name) => name.trim()).filter(Boolean);
      if (names.some((name) => !["authorization", "content-type", "idempotency-key", "x-request-id", "x-betterme-owner", "x-betterme-owner-signature"].includes(name))) return send(response, 403, { error: "invalid-preflight" });
      response.setHeader("access-control-allow-methods", "GET, POST");
      response.setHeader("access-control-allow-headers", "Authorization, Content-Type, Idempotency-Key, X-Request-Id, X-BetterMe-Owner, X-BetterMe-Owner-Signature");
      response.setHeader("access-control-max-age", "600");
      return send(response, 200, { ok: true });
    }
    if (!sameToken(request.headers.authorization, token)) return send(response, 401, { error: "unauthorized" });
    if (!request.url?.startsWith("/") || request.url.startsWith("//")) return send(response, 400, { error: "invalid-request" });
    let url: URL;
    try { url = new URL(request.url, "http://127.0.0.1"); }
    catch { return send(response, 400, { error: "invalid-request" }); }
    if (url.search) return send(response, 400, { error: "query-parameters-not-supported" });
    routeLabel = normalizeJobServiceRoute(request.method, url.pathname);
    if (request.method === "GET" && ["/healthz", "/api/v1/jobs/health"].includes(url.pathname)) {
      const health = options.health?.() ?? { status: "ok" };
      return send(response, health.status === "ok" ? 200 : 503, { ...health, mode: "local-job-service", apiVersion: 1 });
    }
    if (request.method === "GET" && url.pathname === "/api/v1/perf") {
      return sendPayload(request, response, 200, JSON.stringify(telemetry.snapshot()));
    }
    const route = ROUTES.find((candidate) => candidate.method === request.method && candidate.path.test(url.pathname));
    if (!route) {
      routeLabel = `${(request.method ?? "GET").toUpperCase()} /unmatched`;
      return send(response, 404, { error: "route-not-found" });
    }
    const cancellation = new AbortController();
    request.once("aborted", () => cancellation.abort());
    response.once("close", () => { if (!response.writableEnded) cancellation.abort(); });
    try {
      let input: Record<string, unknown> = {};
      if (request.method === "POST") {
        if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers["content-type"] ?? "")) return send(response, 415, { error: "json-required" });
        input = await readBody(request, route.tool === "companies.employer-signals" ? Math.min(maxBytes, 2048) : maxBytes);
      }
      if (route.tool === "jobs.browse-query" && request.headers.accept === COMPACT_BROWSE_ACCEPT) {
        input.compact = true;
      }
      if (route.key) {
        const identifier = decodeURIComponent(route.path.exec(url.pathname)![1]!);
        if (Object.hasOwn(input, route.key) && input[route.key] !== identifier) return send(response, 400, { error: "conflicting-route-identifier" });
        input[route.key] = identifier;
      }
      const rawRequestId = request.headers["x-request-id"];
      const requestId = typeof rawRequestId === "string" && /^[A-Za-z0-9._:-]{1,150}$/.test(rawRequestId) ? rawRequestId : randomUUID();
      const rawOwner = request.headers["x-betterme-owner"];
      let actorScope = "local-owner";
      if (rawOwner !== undefined) {
        if (typeof rawOwner !== "string") return send(response, 400, { error: "invalid-owner-header" });
        const parsedOwner = OwnerIdSchema.safeParse(rawOwner);
        if (!parsedOwner.success) return send(response, 400, { error: "invalid-owner-header" });
        const proxySecret = options.trustProxySecret ?? process.env["JOB_SERVICE_TRUST_PROXY_SECRET"];
        if (proxySecret && proxySecret.length > 0) {
          if (!sameOwnerSignature(request.headers["x-betterme-owner-signature"], parsedOwner.data, proxySecret)) {
            return send(response, 403, { error: "invalid-owner-signature" });
          }
        } else if (!loopback(request.socket.remoteAddress)) {
          return send(response, 403, { error: "untrusted-owner-header" });
        }
        actorScope = actorScopeForOwner(parsedOwner.data);
      }
      const key = request.headers["idempotency-key"];
      const context: TrustedToolContext = {
        requestId, signal: cancellation.signal, actorScope,
        allowedEffects: ["read-index", "external-read", "local-write"],
        budget: route.tool === "companies.employer-signals"
          ? { requests: 8, bytes: 3 * 1024 * 1024, timeoutMs: 15_000 }
          : { requests: route.tool === "jobs.discover-official" ? 144 : 80, bytes: toolResponseBudgetBytes(route.tool), timeoutMs: 120_000 },
        ...(typeof key === "string" ? { idempotencyKey: key } : {}),
      };
      const negotiatedBrowse = route.tool === "jobs.browse" ? negotiateEncoding(request.headers["accept-encoding"]) : null;
      // Pin the promises advertised to this worker until its reply. A hit
      // returns only an envelope prefix. Concurrent revisions may evict the
      // shared entry while the request is still waiting for its read lane.
      const advertised = negotiatedBrowse && browseCaches[negotiatedBrowse].size
        ? new Map(browseCaches[negotiatedBrowse]) : undefined;
      const knownOpts = advertised ? { knownBrowseSnapshots: [...advertised.keys()] } : undefined;
      const serialized = options.registry.executeSerializedBytes
        ? await options.registry.executeSerializedBytes(route.tool, input, context, knownOpts)
        : options.registry.executeSerialized
          ? await options.registry.executeSerialized(route.tool, input, context, knownOpts)
          : undefined;
      if (serialized) {
        mergeExternalSqliteStats(serialized.dbMs, serialized.slowQueries);
      }
      if (serialized?.ok && serialized.browseViewHit && negotiatedBrowse) {
        const hit = serialized.browseViewHit;
        const prefixBuf = Buffer.from(hit.prefix.buffer, hit.prefix.byteOffset, hit.prefix.byteLength);
        if (negotiatedBrowse === "br" && prefixBuf.byteLength <= BROWSE_BROTLI_MAX_PREFIX_BYTES) {
          const suffixPromise = advertised?.get(hit.snapshotId);
          if (suffixPromise) {
            const prefixBr = encodePaddedBrotliPrefix192(prefixBuf);
            const suffixBr = await suffixPromise;
            if (!response.destroyed && !response.writableEnded) {
              response.writeHead(200, {
                "content-type": "application/json; charset=utf-8",
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
                "content-encoding": "br",
                "content-length": prefixBr.byteLength + suffixBr.byteLength,
              });
              response.write(prefixBr);
              response.end(suffixBr);
            }
            return;
          }
        } else if (negotiatedBrowse === "gzip") {
          const suffixPromise = advertised?.get(hit.snapshotId);
          if (suffixPromise) {
            const prefixGz = gzipSync(prefixBuf, { level: 1 });
            const suffixGz = await suffixPromise;
            if (!response.destroyed && !response.writableEnded) {
              response.writeHead(200, {
                "content-type": "application/json; charset=utf-8",
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
                "content-encoding": "gzip",
                "content-length": prefixGz.byteLength + suffixGz.byteLength,
              });
              response.write(prefixGz);
              response.end(suffixGz);
            }
            return;
          }
        }
        throw new Error("invalid-browse-cache-reply");
      }
      const result = serialized ? undefined : await options.registry.execute(route.tool, input, context);
      const ok = serialized?.ok ?? result!.ok;
      const code = serialized?.errorCode ?? (result && !result.ok ? result.error.code : undefined);
      const status = serialized?.temporarilyUnavailable ? 503 : ok ? 200 : code === "invalid-input" || code === "invalid-context" ? 400 : code === "not-authorized" ? 403 : code === "stale-version" || code === "idempotency-conflict" ? 409 : code === "timeout" ? 504 : code === "dns-error" ? 502 : code === "rate-limited" ? 429 : 422;
      if (serialized) {
        await sendPayload(request, response, status, serialized.json, route.tool === "jobs.browse" && ok ? browseCaches : undefined);
      } else {
        await sendPayload(request, response, status, JSON.stringify(result), route.tool === "jobs.browse" && ok ? browseCaches : undefined);
      }
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      send(response, error instanceof Error && error.message === "too-large" ? 413 : 400, { error: "invalid-request" });
    }
  }));
  server.once("close", () => telemetry.close());
  server.requestTimeout = 130_000;
  server.headersTimeout = 15_000;
  server.maxHeadersCount = 40;
  return {
    server,
    telemetry,
    async listen(): Promise<{ url: string; port: number }> {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(options.port ?? 5178, options.host ?? "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Local service listener did not initialize.");
      return { url: `http://${options.host === "::1" ? "[::1]" : "127.0.0.1"}:${address.port}`, port: address.port };
    },
    async close(): Promise<void> {
      telemetry.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}
