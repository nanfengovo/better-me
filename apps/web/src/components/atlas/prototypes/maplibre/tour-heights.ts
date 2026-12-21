import { type DistrictHeights, HEIGHT_WINDOWS } from "../buildings3d/district-heights";

let atlas: Promise<DistrictHeights[]> | undefined;
async function readHeights() {
  const response = await fetch(new URL("../buildings3d/district-heights.webp", import.meta.url));
  if (!response.ok) throw Error("Missing district raster");
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none" });
  const size = 512;
  try {
    if (bitmap.width !== size * 2 || bitmap.height !== size * 2) throw Error("Unexpected district extent");
    const image = document.createElement("canvas");
    image.width = image.height = size * 2;
    const context = image.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error("2D canvas unavailable");
    context.drawImage(bitmap, 0, 0);
    return HEIGHT_WINDOWS.map((_, index) => {
      const data = context.getImageData((index % 2) * size, (index >> 1) * size, size, size).data;
      const metres = new Uint8Array(size * size);
      for (let i = 0; i < metres.length; i++) metres[i] = data[4 * i]!;
      return { index, metres };
    });
  } finally { bitmap.close(); }
}

// Local asset only. A missing decoder leaves the original building heights intact.
export async function tourHeights(index: number) {
  if (index < 0 || typeof createImageBitmap !== "function") return;
  try { return (await (atlas ??= readHeights()))[index]; }
  catch { atlas = undefined; }
}
