import { landmarkForPolygon } from "./city-landmarks";
import type { StreetProp } from "./street-planting";
import type { BuildingFeatureInput } from "./mercator-camera-math";

export type StaticPart = {
  positions: Float32Array;
  normals: Float32Array;
  meters: Float32Array;
  indices: Uint16Array | Uint32Array;
  role: number;
  color: [number, number, number];
};
export type StaticModels = Map<string, StaticPart[]>;

interface Accessor { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }
interface StaticScene {
  nodes: { mesh: number }[];
  meshes: { primitives: Array<{ mode?: number; attributes: Record<string, number>; indices: number; material: number }> }[];
  materials: { name: string; pbrMetallicRoughness: { baseColorFactor: number[] } }[];
  accessors: Accessor[];
  bufferViews: Array<{ buffer: number; byteLength: number; byteOffset?: number; byteStride?: number }>;
}
const roles: Record<string, number> = { Glass: 2, Metal: 3, Stone: 4, Roof: 5, Light: 6, Leaf: 7, Wood: 8, Foliage: 9 };
const invalid = () => new Error("Invalid bundled Atlas mesh");

/**
 * Zero-copy views of our own static Blender GLBs. One identity node, no skeletal
 * animation, textures, compression, external URLs or scene traversal. The worker
 * can merge them with the street mesh without bringing a second renderer along.
 * Cross-checked against Three's GLTFLoader by the asset tests.
 */
export function readStaticMesh(buffer: ArrayBuffer): StaticPart[] {
  const header = new DataView(buffer);
  const word = (offset: number) => header.getUint32(offset, true);
  if (buffer.byteLength > 1_048_576 || word(0) !== 0x46546c67 || word(4) !== 2 ||
    word(8) !== buffer.byteLength || word(16) !== 0x4e4f534a) throw invalid();
  const bin = 28 + word(12);
  if (word(bin - 4) !== 0x004e4942 || bin + word(bin - 8) !== buffer.byteLength) throw invalid();
  const scene = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, word(12)))) as StaticScene;
  if (scene.meshes.length !== 1 || scene.nodes.length !== 1 || scene.nodes[0]?.mesh !== 0 ||
    Object.keys(scene.nodes[0]).some(k => k !== "name" && k !== "mesh")) throw invalid();

  function view(index: number | undefined, type: string, size: number) {
    const a = index === undefined ? null : scene.accessors[index];
    if (!a || a.type !== type || a.count <= 0 || !Number.isSafeInteger(a.count)) throw invalid();
    const v = scene.bufferViews[a.bufferView];
    const offset = a.byteOffset ?? 0;
    const bytes = a.componentType === 5123 ? 2 : 4;
    if (!v || v.buffer !== 0 || v.byteStride || offset < 0 || (v.byteOffset ?? 0) < 0 ||
      offset + a.count * size * bytes > v.byteLength) throw invalid();
    return { start: bin + (v.byteOffset ?? 0) + offset, count: a.count * size, component: a.componentType };
  }
  function floats(index: number | undefined, size: number) {
    const data = view(index, "VEC" + size, size);
    if (data.component !== 5126) throw invalid();
    const values = new Float32Array(buffer, data.start, data.count);
    if (!values.every(Number.isFinite)) throw invalid();
    return values;
  }

  let count = 0;
  const pieces = scene.meshes[0]!.primitives.map(part => {
    const mat = scene.materials[part.material]!;
    const role = roles[mat.name.split(" ")[0]!];
    const [r, g, b] = mat.pbrMetallicRoughness.baseColorFactor;
    if (!role || ![r, g, b].every(Number.isFinite) || (part.mode ?? 4) !== 4) throw invalid();
    const positions = floats(part.attributes.POSITION, 3);
    const normals = floats(part.attributes.NORMAL, 3);
    const meters = floats(part.attributes.TEXCOORD_0, 2);
    const item = view(part.indices, "SCALAR", 1);
    if (item.component !== 5123 && item.component !== 5125) throw invalid();
    const Index = item.component === 5123 ? Uint16Array : Uint32Array;
    const indices = new Index(buffer, item.start, item.count);
    count += indices.length;
    if (positions.length !== normals.length || positions.length * 2 !== meters.length * 3 ||
      indices.length % 3 || !indices.every(i => i * 3 < positions.length) || count > 30_000) throw invalid();
    return { positions, normals, meters, indices, role, color: [r!, g!, b!] } satisfies StaticPart;
  });
  if (!pieces.length) throw invalid();
  return pieces;
}

const cache = new Map<string, Promise<StaticPart[]>>();
async function load(name: string) {
  const url = new URL(`./landmarks/${name}.glb`, import.meta.url);
  const response = await fetch(url, { signal: AbortSignal.timeout(6_000) });
  if (!response.ok) throw invalid();
  return readStaticMesh(await response.arrayBuffer());
}

export async function loadVisibleModels(features: readonly BuildingFeatureInput[], greenery: boolean, street?: readonly StreetProp[]): Promise<StaticModels> {
  const names = new Set<string>();
  for (const feature of features) {
    const geometry = feature.geometry;
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const polygon of polygons) {
      const asset = landmarkForPolygon(feature.id, polygon[0]);
      if (asset) names.add(asset.name);
    }
  }
  if (greenery) names.add("Canopy");
  if (street && greenery) names.add("PlaneTree");
  for (const prop of street ?? []) names.add(prop.model);
  const ready: StaticModels = new Map();
  await Promise.all([...names].map(async name => {
    try {
      if (!cache.has(name)) cache.set(name, load(name));
      ready.set(name, await cache.get(name)!);
    } catch {
      // A missing/invalid GLB must never remove the underlying vector building.
      cache.delete(name);
    }
  }));
  return ready;
}
