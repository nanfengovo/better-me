import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkSceneDistribution } from "../atlas-scene-distribution.mjs";
import { ATLAS_GEO_PUBLIC_FILES, checkAtlasDistribution } from "../check-atlas-distribution.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const prototypes = path.join(repo, "apps/web/src/components/atlas/prototypes");
const models = ["Canopy", "CivicCenter", "EmpireState", "JinMao", "KK100", "OrientalPearl",
  "PingAn", "PlaneTree", "ShanghaiTower", "SpringBamboo", "StreetLamp", "WorldFinancialCenter", "Bench"];
const textures = ["district-heights", "branch", "landmark-gallery", "roof-services", "sky-daylight", "sky-evening", "orbital-surface", "orbital-atmosphere", "orbital-east", "orbital-atlantic"];
const shipped = (name, ext) => name + "-C3k9Ok07." + ext;
const sourceFile = name => path.join(prototypes, name.endsWith(".glb") ? "buildings3d/landmarks"
  : name.startsWith("orbital-") ? "maplibre" : "buildings3d", name);

async function fixture(t, base = "/") {
  const dir = await mkdtemp(path.join(os.tmpdir(), "atlas-dist-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const assets = path.join(dir, "assets");
  const legal = path.join(dir, "legal", "geography");
  const geo = path.join(repo, "apps/web/src/components/atlas/geo");
  await Promise.all([mkdir(path.join(assets, "chunks"), { recursive: true }), mkdir(legal, { recursive: true })]);
  await Promise.all(ATLAS_GEO_PUBLIC_FILES.map(name => copyFile(path.join(geo, name), path.join(legal, name))));
  await writeFile(path.join(legal, "index.html"), ATLAS_GEO_PUBLIC_FILES.map(name => `<a href="${name}">${name}</a>`).join("\n"));
  for (const { file } of JSON.parse(await readFile(path.join(geo, "manifest.json"), "utf8")).assets) {
    await copyFile(path.join(geo, file), path.join(assets, shipped(path.parse(file).name, "geojson")));
  }
  const mapWorker = shipped("maplibre-gl-worker", "mjs");
  await copyFile(path.join(repo, "apps/web/node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs"), path.join(assets, mapWorker));
  for (const name of models) {
    await copyFile(path.join(prototypes, "buildings3d/landmarks", name + ".glb"), path.join(assets, shipped(name, "glb")));
  }
  for (const name of textures) {
    await copyFile(path.join(prototypes, name.startsWith("orbital-") ? "maplibre" : "buildings3d", name + ".webp"),
      path.join(assets, shipped(name, "webp")));
  }

  const assetURL = (name, nested = false) => base === "./"
    ? `""+new URL("${nested ? "../" : ""}${name}",import.meta.url).href`
    : JSON.stringify(base + "assets/" + name);
  const renderer = path.join(assets, "atlas-view-a.js");
  const loader = path.join(assets, "chunks/L20f0r42.mjs");
  const bindings = path.join(assets, "chunks/Q8nA90d2.mjs");
  const worker = path.join(assets, "W0rk9A02.mjs");
  await writeFile(path.join(dir, "index.html"), `<script type="module" crossorigin src="${base}assets/atlas-view-a.js"></script>`);
  await writeFile(renderer, `export const mapWorker=new URL(${assetURL(mapWorker)},import.meta.url);
export function start(){return new Worker(new URL(${assetURL(path.basename(worker))},import.meta.url),{type:"module"})}
export const textures=[${textures.map(name => `new URL(${assetURL(shipped(name,"webp"))},import.meta.url)`).join(",")}];`);
  await writeFile(worker, 'import{load as l}from"./chunks/L20f0r42.mjs";self.onmessage=async e=>{const c=await l(e.data);self.postMessage(c,[c.solidVertices.buffer,c.shadowVertices.buffer,c.aoVertices.buffer])};');
  await writeFile(bindings, `var ${models.map((name,i) => `p${i}=${assetURL(shipped(name,"glb"), true)}`).join(",")};export{${models.map((_,i)=>`p${i} as a${i}`).join(",")}};`);
  const imports = models.map((_,i) => `a${i} as v${i}`).join(",");
  const mapping = models.map((name,i) => `${JSON.stringify("./landmarks/" + name + ".glb")}:v${i}`).join(",");
  await writeFile(loader, `import{${imports}}from"./Q8nA90d2.mjs";
export async function load(t){const u=new URL(Object.assign({${mapping}})[\`./landmarks/\${t}.glb\`],import.meta.url);return fetch(u)}`);
  return { dir, assets, renderer, worker, loader, bindings, mapWorker };
}

for (const base of ["/", "/myassets/nested/", "./"]) {
  test(`checks the Vite renderer, split worker aliases and geography under ${base}`, async t => {
    const f = await fixture(t, base);
    const result = await checkAtlasDistribution(f.dir);
    assert.equal(result.result, "passed");
    assert.equal(result.maplibreWorker, f.mapWorker);
    assert.equal(result.geographyPublicFiles, ATLAS_GEO_PUBLIC_FILES.length + 1);
    assert.deepEqual(result.sceneAssets, { buildingWorkers: ["assets/W0rk9A02.mjs"], models: 13, textures: 10 });
  });
}

test("rejects physically absent or truncated scene assets and an altered byte of an otherwise intact WebP", async t => {
  const f = await fixture(t);
  const lamp = path.join(f.assets, shipped("StreetLamp", "glb"));
  const original = await readFile(lamp);
  await rm(lamp);
  await assert.rejects(checkAtlasDistribution(f.dir), { code: "ENOENT", path: lamp });
  await writeFile(lamp, original.subarray(0, 32));
  await assert.rejects(checkAtlasDistribution(f.dir), /Changed Atlas asset: StreetLamp.glb/);
  await writeFile(lamp, original);
  const atmosphere = path.join(f.assets, shipped("orbital-atmosphere", "webp"));
  const changed = await readFile(atmosphere);
  changed[changed.length - 1] ^= 1;
  await writeFile(atmosphere, changed);
  await assert.rejects(checkAtlasDistribution(f.dir), /Changed Atlas asset: orbital-atmosphere.webp/);
});

test("rejects incorrect model aliases and detached dynamic tables while all files remain present", async t => {
  const f = await fixture(t, "./");
  const original = await readFile(f.loader, "utf8");
  await writeFile(f.loader, original.replace('"./landmarks/Canopy.glb":v0', '"./landmarks/Canopy.glb":v1'));
  await assert.rejects(checkAtlasDistribution(f.dir), /Changed Atlas asset: Canopy.glb/);
  await writeFile(f.loader, original.replace(/landmarks\/(?=\$)/, "detached/"));
  await assert.rejects(checkAtlasDistribution(f.dir), /Building worker has no dynamic URL/);
});

test("requires renderer references even when the assets and original code survive in orphaned files or comments", async t => {
  const f = await fixture(t, "./");
  const renderer = await readFile(f.renderer, "utf8");
  await writeFile(path.join(f.assets, "unused.js"), renderer);
  await writeFile(f.renderer, renderer.replace(shipped("orbital-surface", "webp"), shipped("orbital-atmosphere", "webp")));
  await assert.rejects(checkAtlasDistribution(f.dir), /Renderer does not reference orbital-surface.webp/);
  await writeFile(f.renderer, renderer.replace("new Worker(", "console.info("));
  await assert.rejects(checkAtlasDistribution(f.dir), /Renderer does not start the architectural worker/);
  await writeFile(f.renderer, "/*" + renderer + "*/\nconst unused=" + JSON.stringify(renderer));
  await assert.rejects(checkAtlasDistribution(f.dir), /Renderer does not reference/);
});

test("rejects a truncated GLB or WebP even when the source copy has the same truncation", async t => {
  const f = await fixture(t);
  const html = await readFile(path.join(f.dir, "index.html"), "utf8");
  for (const [stem, extension] of [["StreetLamp", "glb"], ["orbital-surface", "webp"]]) {
    const built = path.join(f.assets, shipped(stem, extension));
    const full = await readFile(built);
    const truncated = full.subarray(0, full.length - 1);
    const name = stem + "." + extension;
    await writeFile(built, truncated);
    await assert.rejects(checkSceneDistribution(html, file => readFile(path.join(f.dir, file)),
      file => file === name ? truncated : readFile(sourceFile(file))), /Incomplete Atlas asset container/);
    await writeFile(built, full);
  }
});

test("reaches lazy renderer assets inside template substitutions after minified regular expressions", async t => {
  const f = await fixture(t);
  const body = await readFile(f.renderer, "utf8");
  const galleryPath = "/assets/" + shipped("landmark-gallery", "webp");
  const url = 'new URL("' + galleryPath + '",import.meta.url)';
  assert.ok(body.includes(url));
  await writeFile(f.renderer, 'const separators=/["\']+/g;export const open=()=>import("./lazy-map.js")');
  const lazy = body.replace(url, '`url("${' + url + '.href}")`');
  const target = path.join(f.assets, "lazy-map.js");
  await writeFile(target, lazy);
  assert.equal((await checkAtlasDistribution(f.dir)).result, "passed");
  await writeFile(target, body.replace(url, "`" + url + "`"));
  await assert.rejects(checkAtlasDistribution(f.dir), /Renderer does not reference landmark-gallery.webp/);
});

test("rejects a reachable module with a truncated function even if all its URLs remain", async t => {
  const f = await fixture(t);
  await writeFile(f.renderer, "\nexport function unfinished(", { flag: "a" });
  await assert.rejects(checkAtlasDistribution(f.dir), /Invalid JavaScript.*atlas-view-a\.js/);
});

test("function-local names cannot replace a Vite module's exported GLB binding", async t => {
  const f = await fixture(t);
  await writeFile(f.bindings, `export function second(){const p0="/assets/${shipped("KK100", "glb")}";return p0}`, { flag: "a" });
  assert.equal((await checkAtlasDistribution(f.dir)).result, "passed");
});

test("accepts a worker destructuring the transferred buffers but still requires all three fields", async t => {
  const f = await fixture(t);
  const code = 'import{load}from"./chunks/L20f0r42.mjs";self.onmessage=async e=>{const c=await load(e.data);'
    + 'const {solidVertices:s,shadowVertices,aoVertices}=c;self.postMessage(c,[s.buffer,shadowVertices.buffer,aoVertices.buffer])}';
  await writeFile(f.worker, code);
  assert.equal((await checkAtlasDistribution(f.dir)).result, "passed");
  await writeFile(f.worker, code.replaceAll("aoVertices", "otherVertices"));
  await assert.rejects(checkAtlasDistribution(f.dir), /Renderer does not start the architectural worker/);
});

test("resolves an inlined worker table within its IIFE instead of the wrapper module", async t => {
  const f = await fixture(t);
  const worker = await readFile(f.worker, "utf8");
  const loader = await readFile(f.loader, "utf8");
  const declarations = models.map((name, i) => 'v' + i + '="/assets/' + shipped(name, "glb") + '"').join(",");
  const body = worker.slice(worker.indexOf("self.onmessage"));
  const load = loader.slice(loader.indexOf("async function load")).replace("import.meta.url", "self.location.href");
  const wrap = vars => `var v0="/assets/${shipped("Bench", "glb")}";(function(){var ${vars};${load};${body}})();`;
  await writeFile(f.worker, wrap(declarations));
  assert.equal((await checkAtlasDistribution(f.dir)).result, "passed");
  await writeFile(f.worker, wrap(declarations.replace("Canopy-", "Bench-")));
  await assert.rejects(checkAtlasDistribution(f.dir), /Changed Atlas asset: Canopy.glb/);
});

test("reports the model name when its exported URL can no longer be resolved", async t => {
  const f = await fixture(t);
  const source = await readFile(f.bindings, "utf8");
  const missing = source.replace('p0="/assets/' + shipped("Canopy", "glb") + '"', 'p0=undefined');
  assert.notEqual(source, missing);
  await writeFile(f.bindings, missing);
  await assert.rejects(checkAtlasDistribution(f.dir), /Unresolved Vite model binding: Canopy.glb/);
});
