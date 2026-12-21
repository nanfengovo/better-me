import type { BuildingLayerVisualMode } from "./mercator-camera-math";
import type { StreetPose } from "./street-lens";

// OpenGL looks into a cube from the inside. Its X/Y/Z axes here point east,
// down and north. This puts the bottom of each horizontal face at street level.
export const CUBE_VIEWS = [
  { bearing: 90, pitch: 90 }, { bearing: -90, pitch: 90 },
  { bearing: 0, pitch: 0 }, { bearing: 0, pitch: 180 },
  { bearing: 0, pitch: 90 }, { bearing: 180, pitch: 90 },
] as const;
// Only refresh the probe on lighting/sky changes. At 512px a typical
// street-facing pane reflects several mullions on the opposite block.
const SLOT = 4;

/** One fixed local reflection capture per stand and light. Each pass uses the
 * real ground, skyline and neighbouring facades, with only sky reflections.
 * Amortise the six directions over the last part of the flight. A look around
 * changes the reflection vector, never the texture. No shared MapLibre state. */
export function streetReflections(gl: WebGL2RenderingContext, facade: WebGLProgram, origin: StreetPose, redraw: () => void, lowPower = false) {
  const size = lowPower ? 256 : 512;
  const sampler = gl.getUniformLocation(facade, "u_district");
  const active = gl.getUniformLocation(facade, "u_has_district");
  const texture = gl.createTexture(), fb = gl.createFramebuffer(), depth = gl.createRenderbuffer();
  gl.useProgram(facade);
  gl.uniform1i(sampler, SLOT);
  let usable = !!(texture && fb && depth);
  let face = 0, light: BuildingLayerVisualMode | undefined;
  const bind = (ready: boolean) => {
    gl.activeTexture(gl.TEXTURE0 + SLOT);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, ready ? texture : null);
    gl.activeTexture(gl.TEXTURE0);
    gl.useProgram(facade);
    gl.uniform1f(active, ready ? 1 : 0);
  };
  if (usable) {
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 1 + Math.log2(size), gl.RGBA8, size, size);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, size, size);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  function update(mode: BuildingLayerVisualMode, camera: StreetPose, render: (view: StreetPose, size: number) => void) {
    if (!usable) return;
    if (mode !== light) {
      face = 0;
      light = mode;
      bind(false);
    }
    const view = CUBE_VIEWS[face];
    if (!view || camera.altitude > 100) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    try {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, texture, 0);
      if (!face && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        usable = false;
        return;
      }
      render({ ...origin, ...view, fov: 90 }, size);
      face++;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    if (face === CUBE_VIEWS.length) {
      bind(true);
      gl.activeTexture(gl.TEXTURE0 + SLOT);
      gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
      gl.activeTexture(gl.TEXTURE0);
    } else redraw();
  }
  function dispose() {
    gl.deleteTexture(texture);
    gl.deleteRenderbuffer(depth);
    gl.deleteFramebuffer(fb);
  }
  return { update, dispose, invalidate() { light = undefined; } };
}
