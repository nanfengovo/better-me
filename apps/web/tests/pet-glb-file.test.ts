import assert from "node:assert/strict";
import test from "node:test";
import { inspectPetGlb, MAX_PET_GLB_BYTES, PetGlbFileError, validateLocalPetGlb } from "../src/lib/pet-glb-file";

function makeGlb(metadata: object) {
  const json = JSON.stringify(metadata);
  const padded = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4));
  const bytes = new ArrayBuffer(20 + padded.byteLength);
  const header = new DataView(bytes);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, bytes.byteLength, true);
  header.setUint32(12, padded.byteLength, true);
  header.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(bytes).set(padded, 20);
  return bytes;
}

const mesh = { asset: { version: "2.0" }, meshes: [{ primitives: [] }] };

test("the picker and renderer share the self-contained GLB format check", async () => {
  const bytes = makeGlb({ ...mesh, buffers: [{ byteLength: 4 }], images: [{ bufferView: 1 }] });
  await assert.doesNotReject(validateLocalPetGlb(new Blob([bytes])));
  assert.deepEqual(inspectPetGlb(bytes).extensionsRequired, []);
});

test("model files cannot turn embedded image and buffer declarations into network or file reads", async () => {
  for (const uri of ["textures/diffuse.png", "https://example.invalid/texture.png", "file:///tmp/texture.png", "blob:secret"]) {
    const bytes = makeGlb({ ...mesh, images: [{ uri }] });
    await assert.rejects(validateLocalPetGlb(new Blob([bytes])), { code: "external-resources" });
    assert.throws(() => inspectPetGlb(bytes), { code: "external-resources" });
  }
  await assert.doesNotReject(validateLocalPetGlb(new Blob([makeGlb({ ...mesh, buffers: [{ uri: "data:application/octet-stream;base64,AAA=" }] })])));
});

test("mislabeled, oversized, and truncated or malformed GLB files report specific errors", async () => {
  await assert.rejects(validateLocalPetGlb(new Blob([new Uint8Array([0, 1, 2, 3])])), { code: "format" });
  await assert.rejects(validateLocalPetGlb(new Blob([makeGlb({ asset: { version: "2.0" } })])), { code: "format" });
  assert.throws(() => inspectPetGlb(makeGlb(mesh).slice(0, 26)), PetGlbFileError);

  const megabyte = new Blob([new ArrayBuffer(1024 * 1024)]);
  const oversized = new Blob(Array.from({ length: 1 + MAX_PET_GLB_BYTES / megabyte.size }, () => megabyte));
  await assert.rejects(validateLocalPetGlb(oversized), { code: "size" });
});
