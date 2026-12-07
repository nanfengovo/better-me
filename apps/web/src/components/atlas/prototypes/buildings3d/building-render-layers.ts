import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibreMap } from "maplibre-gl";
import {
  ARCHITECTURAL_LIGHT_PRESETS,
  composeLocalMvpFloat32,
  extractCameraLocalPositionMeters,
  type ArchitecturalChunkData,
  type BuildingLayerVisualMode,
} from "./mercator-camera-math";
import type { createBuildingGlState } from "./building-gl-resources";

export const CUSTOM_BUILDING_SHADOW_LAYER_ID = "basemap:building:ground-shadows";
export const CUSTOM_BUILDING_SCENE_LAYER_ID = "basemap:building:architectural";

export interface BuildingRenderLayersInput {
  map: MapLibreMap;
  glState: ReturnType<typeof createBuildingGlState>;
  isDisposed: () => boolean;
  isFlat: () => boolean;
  getVisualMode: () => BuildingLayerVisualMode;
  getChunk: () => ArchitecturalChunkData | null;
  getCachedClientWidth: () => number;
  refreshCanvasClientWidth: () => void;
  isMapInteracting: () => boolean;
  notifyCustomActive: () => void;
  getCachedSunDir: (mode: BuildingLayerVisualMode) => [number, number, number];
  getCachedShadowProj: (mode: BuildingLayerVisualMode, mercPerMeter: number) => [number, number];
}

export function createBuildingRenderLayers(input: BuildingRenderLayersInput): {
  shadowLayer: CustomLayerInterface;
  architecturalLayer: CustomLayerInterface;
} {
  const {
    map,
    glState,
    isDisposed,
    isFlat,
    getVisualMode,
    getChunk,
    getCachedClientWidth,
    refreshCanvasClientWidth,
    isMapInteracting,
    notifyCustomActive,
    getCachedSunDir,
    getCachedShadowProj,
  } = input;

  const localMvp64 = new Float64Array(16);
  const localMvp32 = new Float32Array(16);
  const invScratch64 = new Float64Array(16);
  const camPosScratch: [number, number, number] = [0, -280, 420];

  const zoomHeightScale = () => {
    const z = map.getZoom?.() ?? 0;
    if (z <= 13.0) return 0;
    const t = Math.max(0, Math.min(1, (z - 13.0) / 0.85));
    return t * t * (3 - 2 * t);
  };

  const computeLocalProjection = (chunk: ArchitecturalChunkData, renderOpts: CustomRenderMethodInput): Float32Array | null => {
    if (!renderOpts.defaultProjectionData?.mainMatrix) return null;
    const rawMatrix = renderOpts.defaultProjectionData.projectionTransition > 0.001
      ? renderOpts.defaultProjectionData.fallbackMatrix
      : renderOpts.defaultProjectionData.mainMatrix;
    return composeLocalMvpFloat32(rawMatrix, chunk.originX, chunk.originY, chunk.mercPerMeter, localMvp64, localMvp32);
  };

  const shadowLayer: CustomLayerInterface = {
    id: CUSTOM_BUILDING_SHADOW_LAYER_ID,
    type: "custom",
    renderingMode: "2d",
    onAdd(_m, gl) {
      refreshCanvasClientWidth();
      glState.ensurePrograms(gl);
      notifyCustomActive();
    },
    onRemove(_m, gl) {
      glState.bindContext(gl);
      glState.disposeGlResources();
    },
    prerender(gl, renderOpts) {
      if (isDisposed() || isFlat()) return;
      if (!glState.ensurePrograms(gl)) {
        notifyCustomActive();
        return;
      }
      const chunk = getChunk();
      if (glState.uploadChunkIfNeeded(gl, chunk)) {
        notifyCustomActive();
      }
      if (isMapInteracting()) {
        glState.shadowBufferFresh = false;
        glState.lastShadowRenderKey = "";
        return;
      }
      const heightScale = zoomHeightScale();
      if (!chunk || !glState.chunkUploaded || heightScale <= 0.005 || (!chunk.shadowVertexCount && !chunk.aoVertexCount)) {
        glState.shadowBufferFresh = false;
        glState.lastShadowRenderKey = "";
        return;
      }
      if (typeof renderOpts?.defaultProjectionData?.projectionTransition === "number" && renderOpts.defaultProjectionData.projectionTransition > 0.15) {
        glState.shadowBufferFresh = false;
        glState.lastShadowRenderKey = "";
        return;
      }

      const localMvp = computeLocalProjection(chunk, renderOpts);
      if (!localMvp) return;
      const targetShadowW = Math.max(2, Math.round(gl.drawingBufferWidth * 0.5));
      const targetShadowH = Math.max(2, Math.round(gl.drawingBufferHeight * 0.5));
      const terrainActive = Boolean((map as unknown as { getTerrain?: () => unknown }).getTerrain?.());
      if (!glState.ensureShadowFbo(gl, targetShadowW, targetShadowH, terrainActive)) return;

      const visualMode = getVisualMode();
      const fboW = glState.fboWidth;
      const fboH = glState.fboHeight;
      const nextShadowKey = `${chunk.signature}|${visualMode}|${fboW}x${fboH}|${heightScale.toFixed(4)}|${localMvp[0]!.toFixed(5)},${localMvp[1]!.toFixed(5)},${localMvp[3]!.toFixed(5)},${localMvp[4]!.toFixed(5)},${localMvp[5]!.toFixed(5)},${localMvp[7]!.toFixed(5)},${localMvp[12]!.toFixed(5)},${localMvp[13]!.toFixed(5)},${localMvp[14]!.toFixed(5)},${localMvp[15]!.toFixed(5)}`;
      if (glState.shadowBufferFresh && nextShadowKey === glState.lastShadowRenderKey) {
        return;
      }

      const prevFbo = terrainActive ? (gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null) : null;
      const restoreW = gl.drawingBufferWidth;
      const restoreH = gl.drawingBufferHeight;
      const projPerM = getCachedShadowProj(visualMode, chunk.mercPerMeter);

      gl.bindFramebuffer(gl.FRAMEBUFFER, glState.shadowFbo);
      gl.viewport(0, 0, fboW, fboH);
      gl.colorMask(true, true, true, true);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      gl.stencilMask(0xff);
      gl.clearColor(0, 0, 0, 0);
      gl.clearStencil(0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

      const uniforms = glState.uniforms;
      if (chunk.shadowVertexCount > 0 && glState.shadowCasterProgram && uniforms) {
        gl.colorMask(true, false, false, false);
        gl.disable(gl.BLEND);
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.EQUAL, 0, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
        gl.useProgram(glState.shadowCasterProgram);
        gl.uniformMatrix4fv(uniforms.casterMvp, false, localMvp);
        gl.uniform2f(uniforms.casterProjPerM, projPerM[0], projPerM[1]);
        gl.uniform1f(uniforms.casterHeightScale, heightScale);
        gl.bindVertexArray(glState.shadowVao);
        gl.drawArrays(gl.TRIANGLES, 0, chunk.shadowVertexCount);
        gl.disable(gl.STENCIL_TEST);
      }

      if (chunk.aoVertexCount > 0 && glState.aoProgram && uniforms) {
        gl.colorMask(false, true, false, false);
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.MAX);
        gl.useProgram(glState.aoProgram);
        gl.uniformMatrix4fv(uniforms.aoMvp, false, localMvp);
        gl.bindVertexArray(glState.aoVao);
        gl.drawArrays(gl.TRIANGLES, 0, chunk.aoVertexCount);
        gl.blendEquation(gl.FUNC_ADD);
      }

      gl.colorMask(true, true, true, true);
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
      gl.viewport(0, 0, restoreW, restoreH);
      glState.shadowBufferFresh = true;
      glState.lastShadowRenderKey = nextShadowKey;
    },
    render(gl, renderOpts) {
      const uniforms = glState.uniforms;
      const chunk = getChunk();
      if (
        isDisposed() || isFlat() || !glState.programsReady || !chunk || !glState.chunkUploaded ||
        !glState.shadowCompositeProgram || !glState.shadowTex || !uniforms || !glState.shadowBufferFresh || isMapInteracting()
      ) {
        return;
      }
      const heightScale = zoomHeightScale();
      if (heightScale <= 0.005) return;
      if (typeof renderOpts?.defaultProjectionData?.projectionTransition === "number" && renderOpts.defaultProjectionData.projectionTransition > 0.15) return;

      const visualMode = getVisualMode();
      const preset = ARCHITECTURAL_LIGHT_PRESETS[visualMode];
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      gl.useProgram(glState.shadowCompositeProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, glState.shadowTex);
      gl.uniform1i(uniforms.compShadowTex, 0);
      const clientW = getCachedClientWidth();
      const dprScale = Math.max(1, gl.drawingBufferWidth / Math.max(1, clientW || gl.drawingBufferWidth));
      gl.uniform2f(uniforms.compTexelSize, (dprScale * 0.65) / Math.max(1, glState.fboWidth), (dprScale * 0.65) / Math.max(1, glState.fboHeight));
      gl.uniform3f(uniforms.compShadowColor, preset.shadowColor[0], preset.shadowColor[1], preset.shadowColor[2]);
      gl.uniform1f(uniforms.compDirShadowAlpha, preset.dirShadowAlpha * heightScale);
      gl.uniform1f(uniforms.compAoAlpha, preset.contactAoAlpha * Math.min(1, heightScale * 1.15));
      gl.uniform1f(uniforms.compFadeOpacity, preset.opacity);
      gl.bindVertexArray(glState.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
      gl.bindTexture(gl.TEXTURE_2D, null);
    },
  };

  const architecturalLayer: CustomLayerInterface = {
    id: CUSTOM_BUILDING_SCENE_LAYER_ID,
    type: "custom",
    renderingMode: "3d",
    render(gl, renderOpts) {
      if (isDisposed() || isFlat()) return;
      if (!glState.ensurePrograms(gl)) {
        notifyCustomActive();
        return;
      }
      const chunk = getChunk();
      if (glState.uploadChunkIfNeeded(gl, chunk)) {
        notifyCustomActive();
      }
      const heightScale = zoomHeightScale();
      const uniforms = glState.uniforms;
      if (!chunk || !glState.chunkUploaded || !glState.buildingProgram || !uniforms || chunk.solidVertexCount === 0 || heightScale <= 0.005) return;
      if (typeof renderOpts?.defaultProjectionData?.projectionTransition === "number" && renderOpts.defaultProjectionData.projectionTransition > 0.15) return;

      const localMvp = computeLocalProjection(chunk, renderOpts);
      if (!localMvp) return;
      notifyCustomActive();

      const visualMode = getVisualMode();
      const preset = ARCHITECTURAL_LIGHT_PRESETS[visualMode];
      const sunDir = getCachedSunDir(visualMode);
      const camPos = extractCameraLocalPositionMeters(localMvp64, chunk.mercPerMeter, invScratch64, camPosScratch);

      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      gl.useProgram(glState.buildingProgram);
      gl.uniformMatrix4fv(uniforms.bldgMvp, false, localMvp);
      gl.uniform1f(uniforms.bldgHeightScale, heightScale);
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
      gl.uniform1f(uniforms.bldgIsStreetMode, visualMode === "street" ? 1.0 : visualMode === "satellite" ? 0.68 : 0.0);
      gl.uniform1f(uniforms.bldgMotionLod, isMapInteracting() ? 1.0 : 0.0);

      gl.bindVertexArray(glState.solidVao);
      gl.drawArrays(gl.TRIANGLES, 0, chunk.solidVertexCount);
      gl.bindVertexArray(null);
    },
  };

  return { shadowLayer, architecturalLayer };
}
