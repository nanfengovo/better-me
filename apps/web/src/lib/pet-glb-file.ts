export const MAX_PET_GLB_BYTES = 80 * 1024 * 1024;
const MAX_GLB_JSON_BYTES = 8 * 1024 * 1024;
const GLB_HEADER_BYTES = 20;

export class PetGlbFileError extends Error {
  constructor(readonly code: "format" | "size" | "external-resources") {
    super(`pet_glb_${code}`);
    this.name = "PetGlbFileError";
  }
}

function jsonChunkSize(header: ArrayBuffer, fileSize: number) {
  if (fileSize > MAX_PET_GLB_BYTES) throw new PetGlbFileError("size");
  if (header.byteLength < GLB_HEADER_BYTES) throw new PetGlbFileError("format");
  const view = new DataView(header);
  const length = view.getUint32(12, true);
  if (
    view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2
    || view.getUint32(8, true) !== fileSize || view.getUint32(16, true) !== 0x4e4f534a
    || !length || length % 4 !== 0 || length > MAX_GLB_JSON_BYTES || GLB_HEADER_BYTES + length > fileSize
  ) throw new PetGlbFileError("format");
  return length;
}

function parseGlbMetadata(json: Uint8Array) {
  let metadata: unknown;
  try { metadata = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json)); }
  catch { throw new PetGlbFileError("format"); }
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) throw new PetGlbFileError("format");
  const document = metadata as Record<string, unknown>;
  if (!Array.isArray(document.meshes) || !document.meshes.length) throw new PetGlbFileError("format");
  for (const resource of [document.buffers, document.images]) {
    if (resource === undefined) continue;
    if (!Array.isArray(resource)) throw new PetGlbFileError("format");
    for (const entry of resource) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new PetGlbFileError("format");
      if ("uri" in entry && (
        typeof entry.uri !== "string"
        || !/^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:jpeg|png|webp|avif|ktx2));base64,/i.test(entry.uri)
      )) throw new PetGlbFileError("external-resources");
    }
  }
  return { extensionsRequired: Array.isArray(document.extensionsRequired) ? document.extensionsRequired : [] };
}

/** Read the GLB header and embedded resource declarations before storing a local file. */
export async function validateLocalPetGlb(file: Blob) {
  const header = await file.slice(0, GLB_HEADER_BYTES).arrayBuffer();
  const length = jsonChunkSize(header, file.size);
  parseGlbMetadata(new Uint8Array(await file.slice(GLB_HEADER_BYTES, GLB_HEADER_BYTES + length).arrayBuffer()));
}

export function inspectPetGlb(bytes: ArrayBuffer) {
  const length = jsonChunkSize(bytes, bytes.byteLength);
  return parseGlbMetadata(new Uint8Array(bytes, GLB_HEADER_BYTES, length));
}
