import type { createBuildingGlState } from "./building-gl-resources";
import { ARCHITECTURAL_LIGHT_PRESETS, type ArchitecturalChunkData, type BuildingLayerVisualMode } from "./mercator-camera-math";

type Vector = readonly [number, number, number];

/** Shared by the projected map camera and the street-level lens. */
export function renderFacades(
  gl: WebGL2RenderingContext, glState: ReturnType<typeof createBuildingGlState>,
  chunk: ArchitecturalChunkData, localMvp: Float32Array, camPos: Vector,
  visualMode: BuildingLayerVisualMode, sunDir: Vector, heightScale: number, officeSeed: number, terrain: boolean,
) {
  const uniforms = glState.uniforms;
  if (!glState.buildingProgram || !glState.solidVao || !uniforms) return;
  const preset = ARCHITECTURAL_LIGHT_PRESETS[visualMode];
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(true);
  gl.depthFunc(gl.LEQUAL);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  gl.useProgram(glState.buildingProgram);
  glState.atmosphere?.bindFacade(visualMode);
  gl.uniformMatrix4fv(uniforms.bldgMvp, false, localMvp);
  gl.uniform1f(uniforms.bldgHeightScale, heightScale);
  const sunMap = glState.sunMap;
  const visibility = sunMap && !terrain ? sunMap.strength(chunk, visualMode, heightScale) : 0;
  if (sunMap && visibility > 0) sunMap.bindFacade(visibility);
  else gl.uniform3f(uniforms.bldgSunFilter, 0, 0, 0);
  gl.uniform1f(uniforms.bldgInvMercPerM, 1 / chunk.mercPerMeter);
  gl.uniform3f(uniforms.bldgCamPosM, camPos[0], camPos[1], camPos[2]);
  gl.uniform3f(uniforms.bldgSunDir, sunDir[0], sunDir[1], sunDir[2]);
  gl.uniform3f(uniforms.bldgSunColor, preset.sunColor[0], preset.sunColor[1], preset.sunColor[2]);
  gl.uniform1f(uniforms.bldgSunIntensity, preset.sunIntensity);
  gl.uniform3f(uniforms.bldgSkyZenith, preset.skyZenithColor[0], preset.skyZenithColor[1], preset.skyZenithColor[2]);
  gl.uniform3f(uniforms.bldgSkyHorizon, preset.skyHorizonColor[0], preset.skyHorizonColor[1], preset.skyHorizonColor[2]);
  gl.uniform3f(uniforms.bldgGroundBounce, preset.groundBounceColor[0], preset.groundBounceColor[1], preset.groundBounceColor[2]);
  gl.uniform3f(uniforms.bldgFogColor, preset.fogColor[0], preset.fogColor[1], preset.fogColor[2]);
  gl.uniform1f(uniforms.bldgNightEmissive, preset.nightEmissive);
  gl.uniform1f(uniforms.bldgGlassBoost, preset.glassBoost);
  gl.uniform1f(uniforms.bldgOpacity, preset.opacity);
  gl.uniform1f(uniforms.bldgOfficeSeed, officeSeed);
  gl.uniform1f(uniforms.bldgIsStreetMode, visualMode === "dark" ? 0.0 : visualMode === "satellite" ? 0.68 : 1.0);

  gl.bindVertexArray(glState.solidVao);
  // The office tint uses the same ground geometry as the facade. Bias only
  // the depth test so its walls do not shimmer as the camera moves.
  gl.enable(gl.POLYGON_OFFSET_FILL);
  gl.polygonOffset(1, 1);
  try {
    gl.drawArrays(gl.TRIANGLES, 0, chunk.solidVertexCount);
  } finally {
    gl.polygonOffset(0, 0);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindVertexArray(null);
    glState.atmosphere?.unbind();
    if (visibility > 0) gl.bindTexture(gl.TEXTURE_2D, null);
  }
}
