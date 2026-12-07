import {
  MIN_EXPOSED_HEIGHT_M,
  type ArchitecturalChunkData,
  type BuildingFeatureInput,
} from "./mercator-camera-math";
import {
  BUILDING_FRAG,
  BUILDING_VERT,
  CONTACT_AO_FRAG,
  CONTACT_AO_VERT,
  SHADOW_CASTER_FRAG,
  SHADOW_CASTER_VERT,
  SHADOW_COMPOSITE_FRAG,
  SHADOW_COMPOSITE_VERT,
  linkProgram,
} from "./building-shaders";

function isRingOutsideBounds(
  ring: readonly number[][] | undefined,
  minLng: number,
  minLat: number,
  maxLng: number,
  maxLat: number,
): boolean {
  if (!ring || ring.length === 0) return true;
  let rMinLng = Infinity;
  let rMaxLng = -Infinity;
  let rMinLat = Infinity;
  let rMaxLat = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const pt = ring[i];
    if (!pt || pt.length < 2) continue;
    const lng = pt[0]!;
    const lat = pt[1]!;
    if (lng < rMinLng) rMinLng = lng;
    if (lng > rMaxLng) rMaxLng = lng;
    if (lat < rMinLat) rMinLat = lat;
    if (lat > rMaxLat) rMaxLat = lat;
  }
  return rMaxLng < minLng || rMinLng > maxLng || rMaxLat < minLat || rMinLat > maxLat;
}

function isGeometryOutsideBounds(
  geom: BuildingFeatureInput["geometry"],
  bounds: readonly [minLng: number, minLat: number, maxLng: number, maxLat: number],
): boolean {
  const [minLng, minLat, maxLng, maxLat] = bounds;
  if (geom.type === "Polygon") {
    return isRingOutsideBounds(geom.coordinates[0], minLng, minLat, maxLng, maxLat);
  }
  for (let i = 0; i < geom.coordinates.length; i++) {
    if (!isRingOutsideBounds(geom.coordinates[i]?.[0], minLng, minLat, maxLng, maxLat)) {
      return false;
    }
  }
  return true;
}

/** Extract compact structuredClone-safe building payloads + O(N) fingerprint to skip redundant rebuilds. */
export function extractSerializableBuildings(
  rawFeatures: readonly BuildingFeatureInput[],
  originLng: number,
  originLat: number,
  maxBuildings: number,
  cullBounds?: readonly [minLng: number, minLat: number, maxLng: number, maxLat: number],
): { features: BuildingFeatureInput[]; fingerprint: string } {
  const features: BuildingFeatureInput[] = [];
  let hash = 2166136261;
  const mix = (n: number) => {
    hash ^= n | 0;
    hash = Math.imul(hash, 16777619);
  };
  for (let i = 0; i < rawFeatures.length; i++) {
    const raw = rawFeatures[i];
    if (!raw) continue;
    const props = raw.properties;
    if (props && (props.hide_3d === true || props.hide_3d === "true" || props.hide_3d === 1)) continue;
    const hRaw = props?.render_height ?? props?.height;
    const h = typeof hRaw === "number" ? hRaw : typeof hRaw === "string" ? Number(hRaw) : 0;
    if (!Number.isFinite(h) || h < MIN_EXPOSED_HEIGHT_M) continue;
    const geom = raw.geometry;
    if (!geom || (geom.type !== "Polygon" && geom.type !== "MultiPolygon")) continue;
    if (cullBounds && isGeometryOutsideBounds(geom, cullBounds)) continue;
    const minHRaw = props?.render_min_height ?? props?.min_height;
    const minH = typeof minHRaw === "number" ? minHRaw : typeof minHRaw === "string" ? Number(minHRaw) : 0;
    const colour = typeof props?.colour === "string" ? props.colour : typeof props?.color === "string" ? props.color : undefined;
    const firstRing = geom.type === "Polygon" ? geom.coordinates[0] : geom.coordinates[0]?.[0];
    const p0 = firstRing?.[0];
    if (p0 && p0.length >= 2) {
      mix(Math.round(p0[0]! * 1e4));
      mix(Math.round(p0[1]! * 1e4));
    }
    mix(Math.round(h * 10));
    features.push({
      ...(raw.id !== undefined ? { id: raw.id } : {}),
      geometry: geom.type === "Polygon"
        ? { type: "Polygon", coordinates: geom.coordinates }
        : { type: "MultiPolygon", coordinates: geom.coordinates },
      properties: {
        render_height: h,
        ...(Number.isFinite(minH) && minH > 0 ? { render_min_height: minH } : {}),
        ...(colour ? { colour } : {}),
      },
    });
  }
  const bucketLng = Math.round(originLng * 40);
  const bucketLat = Math.round(originLat * 40);
  return {
    features,
    fingerprint: `${features.length}:${maxBuildings}:${bucketLng}:${bucketLat}:${hash >>> 0}`,
  };
}

export interface BuildingUniformLocations {
  casterMvp: WebGLUniformLocation | null;
  casterProjPerM: WebGLUniformLocation | null;
  casterHeightScale: WebGLUniformLocation | null;
  aoMvp: WebGLUniformLocation | null;
  compShadowTex: WebGLUniformLocation | null;
  compTexelSize: WebGLUniformLocation | null;
  compShadowColor: WebGLUniformLocation | null;
  compDirShadowAlpha: WebGLUniformLocation | null;
  compAoAlpha: WebGLUniformLocation | null;
  compFadeOpacity: WebGLUniformLocation | null;
  bldgMvp: WebGLUniformLocation | null;
  bldgHeightScale: WebGLUniformLocation | null;
  bldgInvMercPerM: WebGLUniformLocation | null;
  bldgCamPosM: WebGLUniformLocation | null;
  bldgSunDir: WebGLUniformLocation | null;
  bldgSunColor: WebGLUniformLocation | null;
  bldgSunIntensity: WebGLUniformLocation | null;
  bldgSkyZenith: WebGLUniformLocation | null;
  bldgSkyHorizon: WebGLUniformLocation | null;
  bldgGroundBounce: WebGLUniformLocation | null;
  bldgFogColor: WebGLUniformLocation | null;
  bldgNightEmissive: WebGLUniformLocation | null;
  bldgGlassBoost: WebGLUniformLocation | null;
  bldgOpacity: WebGLUniformLocation | null;
  bldgIsStreetMode: WebGLUniformLocation | null;
  bldgMotionLod: WebGLUniformLocation | null;
}

export function isWebGlContextLost(gl: WebGL2RenderingContext | null): boolean {
  if (!gl) return false;
  const maybe = gl as unknown as { isContextLost?: () => boolean };
  return typeof maybe.isContextLost === "function" ? Boolean(maybe.isContextLost()) : false;
}

export function createBuildingGlState() {
  let glRef: WebGL2RenderingContext | null = null;
  let programsReady = false;
  let programsFailed = false;
  let chunkUploaded = false;

  let shadowCasterProgram: WebGLProgram | null = null;
  let aoProgram: WebGLProgram | null = null;
  let shadowCompositeProgram: WebGLProgram | null = null;
  let buildingProgram: WebGLProgram | null = null;
  let uniforms: BuildingUniformLocations | null = null;

  let shadowBuffer: WebGLBuffer | null = null;
  let shadowVao: WebGLVertexArrayObject | null = null;
  let aoBuffer: WebGLBuffer | null = null;
  let aoVao: WebGLVertexArrayObject | null = null;
  let solidBuffer: WebGLBuffer | null = null;
  let solidVao: WebGLVertexArrayObject | null = null;
  let emptyVao: WebGLVertexArrayObject | null = null;

  let shadowFbo: WebGLFramebuffer | null = null;
  let shadowTex: WebGLTexture | null = null;
  let shadowDepthStencil: WebGLRenderbuffer | null = null;
  let fboWidth = 0;
  let fboHeight = 0;
  let shadowBufferFresh = false;
  let lastShadowRenderKey = "";

  const clearRefsOnly = () => {
    shadowCasterProgram = aoProgram = shadowCompositeProgram = buildingProgram = null;
    uniforms = null;
    shadowBuffer = aoBuffer = solidBuffer = null;
    shadowVao = aoVao = solidVao = emptyVao = null;
    shadowTex = null;
    shadowDepthStencil = null;
    shadowFbo = null;
    fboWidth = fboHeight = 0;
    shadowBufferFresh = false;
    lastShadowRenderKey = "";
    programsReady = false;
    chunkUploaded = false;
  };

  /**
   * Drops invalidated GPU handles after a WebGL context loss/restore without calling
   * `gl.delete*` on dead handles, allowing programs and vertex buffers to rebuild cleanly.
   */
  const resetLostContext = (nextGl: WebGL2RenderingContext | null = null) => {
    clearRefsOnly();
    programsFailed = false;
    glRef = nextGl;
  };

  const disposeGlResources = () => {
    const gl = glRef;
    if (!gl || isWebGlContextLost(gl)) {
      clearRefsOnly();
      return;
    }
    if (shadowCasterProgram) gl.deleteProgram(shadowCasterProgram);
    if (aoProgram) gl.deleteProgram(aoProgram);
    if (shadowCompositeProgram) gl.deleteProgram(shadowCompositeProgram);
    if (buildingProgram) gl.deleteProgram(buildingProgram);
    if (shadowBuffer) gl.deleteBuffer(shadowBuffer);
    if (aoBuffer) gl.deleteBuffer(aoBuffer);
    if (solidBuffer) gl.deleteBuffer(solidBuffer);
    if (shadowVao) gl.deleteVertexArray(shadowVao);
    if (aoVao) gl.deleteVertexArray(aoVao);
    if (solidVao) gl.deleteVertexArray(solidVao);
    if (emptyVao) gl.deleteVertexArray(emptyVao);
    if (shadowTex) gl.deleteTexture(shadowTex);
    if (shadowDepthStencil) gl.deleteRenderbuffer(shadowDepthStencil);
    if (shadowFbo) gl.deleteFramebuffer(shadowFbo);
    clearRefsOnly();
  };

  const bindContext = (gl: WebGL2RenderingContext) => {
    if (glRef && gl !== glRef) {
      resetLostContext(gl);
    } else {
      glRef = gl;
    }
  };

  const ensurePrograms = (gl: WebGL2RenderingContext): boolean => {
    bindContext(gl);
    if (isWebGlContextLost(gl)) {
      clearRefsOnly();
      return false;
    }
    if (programsReady || programsFailed) return programsReady;
    shadowCasterProgram = linkProgram(gl, SHADOW_CASTER_VERT, SHADOW_CASTER_FRAG);
    aoProgram = linkProgram(gl, CONTACT_AO_VERT, CONTACT_AO_FRAG);
    shadowCompositeProgram = linkProgram(gl, SHADOW_COMPOSITE_VERT, SHADOW_COMPOSITE_FRAG);
    buildingProgram = linkProgram(gl, BUILDING_VERT, BUILDING_FRAG);
    if (!shadowCasterProgram || !aoProgram || !shadowCompositeProgram || !buildingProgram) {
      if (!isWebGlContextLost(gl)) {
        programsFailed = true;
      }
      disposeGlResources();
      return false;
    }

    uniforms = {
      casterMvp: gl.getUniformLocation(shadowCasterProgram, "u_local_mvp"),
      casterProjPerM: gl.getUniformLocation(shadowCasterProgram, "u_shadow_proj_per_m"),
      casterHeightScale: gl.getUniformLocation(shadowCasterProgram, "u_height_scale"),
      aoMvp: gl.getUniformLocation(aoProgram, "u_local_mvp"),
      compShadowTex: gl.getUniformLocation(shadowCompositeProgram, "u_shadow_tex"),
      compTexelSize: gl.getUniformLocation(shadowCompositeProgram, "u_texel_size"),
      compShadowColor: gl.getUniformLocation(shadowCompositeProgram, "u_shadow_color"),
      compDirShadowAlpha: gl.getUniformLocation(shadowCompositeProgram, "u_dir_shadow_alpha"),
      compAoAlpha: gl.getUniformLocation(shadowCompositeProgram, "u_ao_alpha"),
      compFadeOpacity: gl.getUniformLocation(shadowCompositeProgram, "u_fade_opacity"),
      bldgMvp: gl.getUniformLocation(buildingProgram, "u_local_mvp"),
      bldgHeightScale: gl.getUniformLocation(buildingProgram, "u_height_scale"),
      bldgInvMercPerM: gl.getUniformLocation(buildingProgram, "u_inv_merc_per_meter"),
      bldgCamPosM: gl.getUniformLocation(buildingProgram, "u_camera_pos_m"),
      bldgSunDir: gl.getUniformLocation(buildingProgram, "u_sun_dir"),
      bldgSunColor: gl.getUniformLocation(buildingProgram, "u_sun_color"),
      bldgSunIntensity: gl.getUniformLocation(buildingProgram, "u_sun_intensity"),
      bldgSkyZenith: gl.getUniformLocation(buildingProgram, "u_sky_zenith"),
      bldgSkyHorizon: gl.getUniformLocation(buildingProgram, "u_sky_horizon"),
      bldgGroundBounce: gl.getUniformLocation(buildingProgram, "u_ground_bounce"),
      bldgFogColor: gl.getUniformLocation(buildingProgram, "u_fog_color"),
      bldgNightEmissive: gl.getUniformLocation(buildingProgram, "u_night_emissive"),
      bldgGlassBoost: gl.getUniformLocation(buildingProgram, "u_glass_boost"),
      bldgOpacity: gl.getUniformLocation(buildingProgram, "u_opacity"),
      bldgIsStreetMode: gl.getUniformLocation(buildingProgram, "u_is_street_mode"),
      bldgMotionLod: gl.getUniformLocation(buildingProgram, "u_motion_lod"),
    };

    shadowBuffer = gl.createBuffer();
    shadowVao = gl.createVertexArray();
    gl.bindVertexArray(shadowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, shadowBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);

    aoBuffer = gl.createBuffer();
    aoVao = gl.createVertexArray();
    gl.bindVertexArray(aoVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, aoBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);

    solidBuffer = gl.createBuffer();
    solidVao = gl.createVertexArray();
    gl.bindVertexArray(solidVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, solidBuffer);
    const stride = 14 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 6 * 4);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 10 * 4);

    emptyVao = gl.createVertexArray();
    gl.bindVertexArray(null);
    programsReady = true;
    return true;
  };

  const ensureShadowFbo = (gl: WebGL2RenderingContext, width: number, height: number, terrainActive: boolean): boolean => {
    const safeW = Math.max(2, width);
    const safeH = Math.max(2, height);
    if (shadowFbo && fboWidth === safeW && fboHeight === safeH) return true;

    if (!shadowFbo) shadowFbo = gl.createFramebuffer();
    if (!shadowTex) shadowTex = gl.createTexture();
    if (!shadowDepthStencil) shadowDepthStencil = gl.createRenderbuffer();

    gl.bindTexture(gl.TEXTURE_2D, shadowTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, safeW, safeH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindRenderbuffer(gl.RENDERBUFFER, shadowDepthStencil);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, safeW, safeH);

    const prevFbo = terrainActive ? (gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null) : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, shadowTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, shadowDepthStencil);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);

    if (status !== gl.FRAMEBUFFER_COMPLETE) return false;
    fboWidth = safeW;
    fboHeight = safeH;
    shadowBufferFresh = false;
    lastShadowRenderKey = "";
    return true;
  };

  const uploadChunkIfNeeded = (gl: WebGL2RenderingContext, chunk: ArchitecturalChunkData | null): boolean => {
    if (!chunk || chunkUploaded || !programsReady) return false;
    gl.bindBuffer(gl.ARRAY_BUFFER, solidBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, chunk.solidVertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, shadowBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, chunk.shadowVertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, aoBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, chunk.aoVertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    chunkUploaded = true;
    shadowBufferFresh = false;
    lastShadowRenderKey = "";
    return true;
  };

  return {
    get glRef() { return glRef; },
    get programsReady() { return programsReady; },
    get programsFailed() { return programsFailed; },
    get chunkUploaded() { return chunkUploaded; },
    set chunkUploaded(v: boolean) { chunkUploaded = v; },
    get shadowCasterProgram() { return shadowCasterProgram; },
    get aoProgram() { return aoProgram; },
    get shadowCompositeProgram() { return shadowCompositeProgram; },
    get buildingProgram() { return buildingProgram; },
    get uniforms() { return uniforms; },
    get shadowVao() { return shadowVao; },
    get aoVao() { return aoVao; },
    get solidVao() { return solidVao; },
    get emptyVao() { return emptyVao; },
    get shadowFbo() { return shadowFbo; },
    get shadowTex() { return shadowTex; },
    get fboWidth() { return fboWidth; },
    get fboHeight() { return fboHeight; },
    get shadowBufferFresh() { return shadowBufferFresh; },
    set shadowBufferFresh(v: boolean) { shadowBufferFresh = v; },
    get lastShadowRenderKey() { return lastShadowRenderKey; },
    set lastShadowRenderKey(v: string) { lastShadowRenderKey = v; },
    bindContext,
    resetLostContext,
    disposeGlResources,
    ensurePrograms,
    ensureShadowFbo,
    uploadChunkIfNeeded,
  };
}
