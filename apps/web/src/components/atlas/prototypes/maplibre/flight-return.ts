import type { MapLayerMode } from "../maplibre-styles";

/** Identity follows the source bytes through transferable copies. Never
 * carry an old style, a replaced tile or a no-store response into a return. */
export type PreviewLease = { readonly until: number };

/** Transfer ownership of the three 768px centre textures (6.75 MiB)
 * instead of starting another rasterization while crossing their scales. */
export function returnTextures(remove: (texture: WebGLTexture) => void) {
  const textures = new Map<PreviewLease, { texture: WebGLTexture; expires: number }>();
  let palette: MapLayerMode | undefined;
  let until = Infinity, timer: ReturnType<typeof setTimeout> | undefined;

  function clear() {
    clearTimeout(timer);
    for (const { texture } of textures.values()) remove(texture);
    textures.clear();
    until = Infinity;
    palette = undefined;
  }

  function check(mode: MapLayerMode) {
    if (palette !== undefined && mode !== palette) clear();
    else if (until !== Infinity && performance.now() >= until) prune();
  }

  function prune() {
    clearTimeout(timer);
    until = Infinity;
    const now = performance.now();
    for (const [key, entry] of textures) {
      if (entry.expires > now) until = Math.min(until, entry.expires);
      else {
        remove(entry.texture);
        textures.delete(key);
      }
    }
    if (textures.size) timer = setTimeout(prune, Math.ceil(until - now));
    else palette = undefined;
  }

  function keep(lease: PreviewLease, texture: WebGLTexture, mode: MapLayerMode) {
    const now = performance.now();
    if (textures.size >= 3 || textures.has(lease) || !(lease.until > now)) return false;
    palette = mode;
    textures.set(lease, { texture, expires: Math.min(lease.until, now + 45_000) });
    prune();
    return true;
  }

  function take(lease: PreviewLease, mode: MapLayerMode) {
    check(mode);
    const texture = textures.get(lease)?.texture;
    if (texture) textures.delete(lease);
    if (!textures.size) clear();
    return texture;
  }

  return { clear, check, keep, take };
}
