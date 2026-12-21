import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import type { Plugin } from "vite";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);
type CachedAtlasAsset = { bytes: Uint8Array; etag: string; contentType: string; gzip?: Promise<Buffer>; br?: Promise<Buffer> };

export const ATLAS_PUBLIC_GEOGRAPHY_FILES = [
  "world-countries-110m.geojson", "china-provinces-10m.geojson", "world-land-dots.geojson",
  "manifest.json", "dots-manifest.json", "NOTICE.md", "NATURAL-EARTH-LICENSE.md",
  "README.md", "RENDERER-NOTES.md", "build-assets.py", "build-dots.py", "requirements-build.txt",
] as const;
const prefix = "legal/geography/";
const directory = fileURLToPath(new URL("../src/components/atlas/geo/", import.meta.url));
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const index = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BetterMe · 地图来源与许可</title><style>body{max-width:54rem;margin:3rem auto;padding:0 1.5rem;font:1rem/1.8 system-ui;color:#26352e}a{color:#185a43}code{overflow-wrap:anywhere}</style>
<h1>BetterMe 地图来源与许可</h1><p>Made with Natural Earth。此目录保留固定版本的概略边界、派生装饰点阵、原始许可、来源声明、SHA-256清单与可复现构建脚本。地理轮廓与装饰点不是岗位、公司或家庭地址的事实来源。</p>
<ul>${ATLAS_PUBLIC_GEOGRAPHY_FILES.map((file) => `<li><a href="${file}">${file}</a></li>`).join("")}</ul>
<p>Natural Earth 上游数据为公有领域。国内范围保留当前上游子集，缺少完整南海岛屿及相关线层，不是官方完整标准地图。详见 NOTICE 与 manifest。</p>
<p>在线街道详情由独立配置的地图服务提供，其瓦片、字体和图标不在本目录离线分发。默认服务 <a href="https://openfreemap.org/">OpenFreeMap</a> 需要保留 OpenMapTiles / OpenStreetMap 署名；<a href="https://openfreemap.org/tos/">服务条款</a>另行适用。可选 OpenStreetMap 标准瓦片遵循其<a href="https://operations.osmfoundation.org/policies/tiles/">瓦片使用政策</a>。服务覆盖和岗位位置精度分别记录，放大地图不提升城市估算坐标的证据精度。</p>
<h2>地球影像与光照</h2>
<p>地球表面及东亚、北美东部两处区域底图取自 NASA Earth Observatory 的 Blue Marble Next Generation 2004 年 8 月<a href="https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/">陆地底图</a>和<a href="https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/">地形与海底地貌</a>。夜间灯光来自 NASA Earth Observatory 的 <a href="https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/">Black Marble 2016</a>。云层透明度由 NASA Scientific Visualization Studio 的 <a href="https://svs.gsfc.nasa.gov/30763/">Blue Marble 2015</a> 合成图估算，使用 Suomi NPP VIIRS 数据，制作人员为 Amy Moran、Jesse Allen。影像经裁色、缩放和合成处理，光照与云量用于场景表现，不反映实时天气。</p>
<p>上海、深圳的地标漫游在部分没有单体楼高标注的建筑组上使用 Wanben Wu 的 <a href="https://doi.org/10.5281/zenodo.7923866">CNBH-10 m</a>（2020 年估算，2023 年 4 月版，<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>）。本地副本裁切了四个街区，经重投影、取整后采样楼体轮廓内的中位数。数值只影响漫游显示，不作为实测楼高、岗位地址或通勤依据。</p>
<p>天空与玻璃反射使用 Poly Haven 的 <a href="https://polyhaven.com/a/kloppenheim_06_puresky">Kloppenheim 06 (Pure Sky)</a>（Greg Zaal、Jarod Guest）和 <a href="https://polyhaven.com/a/evening_road_01_puresky">Evening Road 01 (Pure Sky)</a>（Sergej Majboroda、Jarod Guest）。两张环境图均按 <a href="https://polyhaven.com/license">CC0</a> 发布。</p>
<h2>街区与建筑</h2>
<p>在线矢量街区使用 <a href="https://openfreemap.org/">OpenFreeMap</a> 和 <a href="https://openmaptiles.org/">OpenMapTiles</a>。地标部件标识和地理锚点依据 © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap 贡献者</a>的数据核对，适用 <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL</a>。建筑轮廓和高程可能存在缺漏或估算。地标模型、树木、玻璃、立面、街灯和阴影为建模表现。街头视角使用已加载地图数据选取观察点，不提供现场照片或通行保证。地标漫游仅供浏览，不写入岗位、路线或地址。</p>
<p><a href="https://github.com/nanfengovo/better-me">项目源码与完整文档</a></p></html>\n`;

/** Exact public allowlist; never walks a workspace, private directory or runtime index. */
export async function collectAtlasPublicGeography(): Promise<ReadonlyMap<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>(await Promise.all(ATLAS_PUBLIC_GEOGRAPHY_FILES.map(async (file) => [file, await readFile(new URL(file, new URL("../src/components/atlas/geo/", import.meta.url)))] as const)));
  const manifest = JSON.parse(Buffer.from(files.get("manifest.json")!).toString("utf8"));
  const dots = JSON.parse(Buffer.from(files.get("dots-manifest.json")!).toString("utf8"));
  if (manifest.schemaVersion !== 1 || dots.schemaVersion !== 1 || !Array.isArray(manifest.assets)) throw new Error("Invalid geography distribution manifest.");
  for (const asset of [...manifest.assets, dots]) {
    const bytes = files.get(asset.file);
    if (!bytes || bytes.byteLength !== asset.bytes || sha256(bytes) !== asset.sha256) throw new Error(`Geography distribution hash mismatch: ${asset.file}`);
  }
  if (sha256(files.get("NATURAL-EARTH-LICENSE.md")!) !== manifest.upstream?.sources?.license?.sha256
    || sha256(files.get("build-assets.py")!) !== manifest.build?.scriptSha256
    || sha256(files.get("world-countries-110m.geojson")!) !== dots.sourceSha256) throw new Error("Geography distribution provenance mismatch.");
  files.set("index.html", Buffer.from(index));
  return files;
}

/** Shared build/dev distribution for root-path Docker and Pages subpath builds. */
export function atlasAssetsPlugin(): Plugin {
  return {
    name: "better-me-atlas-public-assets",
    async generateBundle() {
      for (const [filename, source] of await collectAtlasPublicGeography()) this.emitFile({ type: "asset", fileName: `${prefix}${filename}`, source });
    },
    configureServer(server) {
      let cached: Promise<Map<string, CachedAtlasAsset>> | undefined;
      const loadCached = () => cached ??= collectAtlasPublicGeography().then((files) => {
        const out = new Map<string, CachedAtlasAsset>();
        for (const [name, bytes] of files) {
          out.set(name, {
            bytes,
            etag: `"${sha256(bytes).slice(0, 16)}"`,
            contentType: name.endsWith(".html") ? "text/html; charset=utf-8" : name.endsWith(".geojson") ? "application/geo+json" : name.endsWith(".json") ? "application/json" : "text/plain; charset=utf-8",
          });
        }
        return out;
      });
      server.watcher.add(directory);
      server.watcher.on("change", (file) => { if (file.startsWith(directory)) cached = undefined; });
      server.middlewares.use(async (request, response, next) => {
        const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
        const base = server.config.base.endsWith("/") ? server.config.base : `${server.config.base}/`;
        const route = `${base}${prefix}`;
        if (!pathname.startsWith(route)) return next();
        const filename = pathname.slice(route.length) || "index.html";
        if (!["GET", "HEAD"].includes(request.method ?? "GET")) { response.statusCode = 405; response.end(); return; }
        try {
          const entry = (await loadCached()).get(filename);
          if (!entry) { response.statusCode = 404; response.end("Not found"); return; }
          response.setHeader("Content-Type", entry.contentType);
          response.setHeader("Cache-Control", "public, max-age=60, must-revalidate");
          response.setHeader("ETag", entry.etag);
          response.setHeader("Vary", "Accept-Encoding");
          response.setHeader("X-Content-Type-Options", "nosniff");
          const ifNoneMatch = request.headers["if-none-match"];
          if (ifNoneMatch && ifNoneMatch.split(",").some((tag) => {
            const trimmed = tag.trim();
            return trimmed === "*" || trimmed === entry.etag || trimmed === `W/${entry.etag}`;
          })) {
            response.statusCode = 304;
            response.end();
            return;
          }
          let body: Uint8Array = entry.bytes;
          if (entry.bytes.byteLength >= 1024) {
            const acceptEncoding = String(request.headers["accept-encoding"] ?? "").toLowerCase();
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
