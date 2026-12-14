import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import type { Plugin } from "vite";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);
const COMPRESSIBLE_CESIUM_EXTS = new Set([".js", ".css", ".json", ".wasm", ".svg", ".xml", ".md", ".txt"]);
type CachedCesiumAsset = { bytes: Uint8Array; etag: string; contentType: string; compressible: boolean; gzip?: Promise<Buffer>; br?: Promise<Buffer> };

const require = createRequire(import.meta.url);
const packageDirectory = path.dirname(require.resolve("cesium/package.json"));
const buildDirectory = path.join(packageDirectory, "Build/Cesium");
const publicDirectories = ["Workers", "Assets", "ThirdParty", "Widgets"] as const;
export function cesiumContentType(file: string) {
  const extension = path.extname(file).toLowerCase();
  return ({ ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".xml": "application/xml" } as Record<string, string>)[extension] ?? "application/octet-stream";
}
export async function collectCesiumAssets() {
  const files = new Map<string, Uint8Array>();
  async function visit(relative: string) {
    for (const entry of await readdir(path.join(buildDirectory, relative), { withFileTypes: true })) {
      const name = `${relative}/${entry.name}`;
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) files.set(name, await readFile(path.join(buildDirectory, name)));
    }
  }
  await Promise.all(publicDirectories.map(visit));
  for (const file of ["LICENSE.md", "CHANGES.md", "ThirdParty.json", "ThirdParty.extra.json"]) files.set(file, await readFile(path.join(packageDirectory, file)));
  return files;
}
function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((tag) => {
    const trimmed = tag.trim();
    return trimmed === "*" || trimmed === etag || trimmed === `W/${etag}`;
  });
}
/** Cesium's ES modules retain the SDK's opt-in debug assertions. Honor only
 * paired SDK release markers. Leave unfamiliar/malformed input unchanged. */
export function cesiumReleaseSource(code: string, id: string): string | undefined {
  if (!code.includes("//>>includeStart") ||
    !/\/node_modules\/@cesium\/(?:core|engine)\/Source\/.*\.js$/.test(id.replaceAll("\\", "/"))) return;
  const marker = /^[ \t]*\/\/>>include(Start\((?:'debug'|"debug"), pragmas\.debug\)|End\((?:'debug'|"debug")\));?[ \t]*\r?$/gm;
  const kept: string[] = [];
  let start = 0, depth = 0;
  for (const match of code.matchAll(marker)) {
    if (match[1]!.startsWith("Start")) {
      if (!depth) kept.push(code.slice(start, match.index));
      depth++;
    } else {
      if (!depth) return;
      depth--;
      if (!depth) start = match.index + match[0].length;
    }
  }
  if (depth || !start) return;
  kept.push(code.slice(start));
  return kept.join("");
}

/** Exact SDK-owned static files, identical in dev/build/subpath deployments; not a proxy. */
export function cesiumAssetsPlugin(): Plugin {
  let release = false;
  let files: Promise<Map<string, Uint8Array>> | undefined;
  let servedCache: Promise<Map<string, CachedCesiumAsset>> | undefined;
  const assets = () => files ??= collectCesiumAssets();
  const servedAssets = () => servedCache ??= assets().then((map) => {
    const out = new Map<string, CachedCesiumAsset>();
    for (const [name, bytes] of map) {
      const ext = path.extname(name).toLowerCase();
      const etag = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}"`;
      out.set(name, { bytes, etag, contentType: cesiumContentType(name), compressible: bytes.byteLength >= 1024 && COMPRESSIBLE_CESIUM_EXTS.has(ext) });
    }
    return out;
  });
  return {
    name: "better-me-cesium-assets",
    configResolved(config) { release = config.command === "build" && config.isProduction; },
    transform(code, id) {
      if (!release) return;
      const source = cesiumReleaseSource(code, id);
      return source === undefined ? undefined : { code: source, map: null };
    },
    config(config) { return { define: { CESIUM_BASE_URL: JSON.stringify(`${(config.base ?? "/").replace(/\/?$/, "/")}cesium/`) } }; },
    async generateBundle() { for (const [fileName, source] of await assets()) this.emitFile({ type: "asset", fileName: `cesium/${fileName}`, source }); },
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const prefix = `${server.config.base.replace(/\/?$/, "/")}cesium/`;
        const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
        if (!pathname.startsWith(prefix)) return next();
        if (!["GET", "HEAD"].includes(request.method ?? "GET")) { response.statusCode = 405; response.end(); return; }
        let relative: string;
        try { relative = decodeURIComponent(pathname.slice(prefix.length)); } catch { response.statusCode = 400; response.end(); return; }
        try {
          const entry = (await servedAssets()).get(relative);
          if (!entry) { response.statusCode = 404; response.end("Not found"); return; }
          response.setHeader("Content-Type", entry.contentType);
          response.setHeader("X-Content-Type-Options", "nosniff");
          response.setHeader("ETag", entry.etag);
          response.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
          response.setHeader("Vary", "Accept-Encoding");
          if (etagMatches(request.headers["if-none-match"], entry.etag)) {
            response.statusCode = 304;
            response.end();
            return;
          }
          const acceptEncoding = String(request.headers["accept-encoding"] ?? "").toLowerCase();
          let body: Uint8Array = entry.bytes;
          if (entry.compressible) {
            if (/\bbr\b/.test(acceptEncoding)) {
              const compressed = await (entry.br ??= brotliAsync(entry.bytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }));
              if (compressed.byteLength < entry.bytes.byteLength) {
                response.setHeader("Content-Encoding", "br");
                body = compressed;
              }
            } else if (/\bgzip\b/.test(acceptEncoding)) {
              const compressed = await (entry.gzip ??= gzipAsync(entry.bytes, { level: 5 }));
              if (compressed.byteLength < entry.bytes.byteLength) {
                response.setHeader("Content-Encoding", "gzip");
                body = compressed;
              }
            }
          }
          response.setHeader("Content-Length", String(body.byteLength));
          response.end(request.method === "HEAD" ? undefined : body);
        } catch (error) { next(error); }
      });
    },
  };
}
