import {
  ACESFilmicToneMapping, AnimationMixer, Box3, DirectionalLight, Group, HemisphereLight, LoopOnce, LoopRepeat,
  Material, Mesh, PerspectiveCamera, Scene, SkinnedMesh, Texture, Vector3, WebGLRenderer, LoadingManager,
  type AnimationAction, type AnimationClip, type Object3D,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { inspectPetGlb, MAX_PET_GLB_BYTES, PetGlbFileError } from "./pet-glb-file";

export type PetModelPhase = "idle" | "working" | "attention" | "happy";
export type PetModelClipNames = Partial<Record<PetModelPhase | "pose", string>>;
export type PetModelFailure = "format" | "compression" | "graphics";

export class PetModelRenderError extends Error {
  constructor(readonly code: PetModelFailure) {
    super(`pet_model_${code}`);
    this.name = "PetModelRenderError";
  }
}

type Playback = { phase: PetModelPhase; pose: boolean; reduced: boolean; clipNames?: PetModelClipNames };

export interface PetModelController {
  hasPose: (clipNames?: PetModelClipNames) => boolean;
  setPlayback: (state: Playback) => void;
  setVisible: (visible: boolean) => void;
  turn: (yaw: number, pitch?: number) => void;
  reset: () => void;
  dispose: () => void;
}

let sharedRenderer: WebGLRenderer | undefined;
let releaseTimer: number | undefined;
let currentRendererOwner: (() => void) | undefined;

function acquireRenderer(host: HTMLElement, onDisplaced: () => void) {
  currentRendererOwner?.();
  window.clearTimeout(releaseTimer);
  try {
    sharedRenderer ??= new WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
  } catch { throw new PetModelRenderError("graphics"); }
  const renderer = sharedRenderer;
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;
  renderer.domElement.setAttribute("aria-hidden", "true");
  host.append(renderer.domElement);
  currentRendererOwner = onDisplaced;

  return {
    renderer,
    release(discard = false) {
      if (currentRendererOwner !== onDisplaced) return;
      currentRendererOwner = undefined;
      renderer.domElement.remove();
      // Reusing the same canvas covers stage ↔ studio transitions. Drop its GPU context after inactivity.
      const retireRenderer = () => {
        if (currentRendererOwner || sharedRenderer !== renderer) return;
        sharedRenderer = undefined;
        renderer.dispose();
        renderer.forceContextLoss();
      };
      if (discard) retireRenderer();
      else releaseTimer = window.setTimeout(retireRenderer, 20_000);
    },
  };
}

function releaseScenes(scenes: readonly Object3D[]) {
  const geometries = new Set<Mesh["geometry"]>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const skeletons = new Set<SkinnedMesh["skeleton"]>();
  for (const scene of scenes) scene.traverse(object => {
    if (!(object instanceof Mesh)) return;
    geometries.add(object.geometry);
    if (object instanceof SkinnedMesh) skeletons.add(object.skeleton);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof Texture) textures.add(value);
    }
    material.dispose();
  }
  const bitmaps = new Set<ImageBitmap>();
  for (const texture of textures) {
    const source: unknown = texture.source.data;
    if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) bitmaps.add(source);
    texture.dispose();
  }
  for (const bitmap of bitmaps) bitmap.close();
}

async function loadModel(src: string, signal: AbortSignal) {
  const url = new URL(src, window.location.href);
  if (
    url.protocol !== "blob:"
    && (!["http:", "https:"].includes(url.protocol) || url.origin !== window.location.origin || url.username || url.password)
  ) throw new PetModelRenderError("format");
  const response = await fetch(url.href, { signal, redirect: "error", credentials: "same-origin" });
  if (!response.ok || Number(response.headers.get("content-length")) > MAX_PET_GLB_BYTES) throw new PetModelRenderError("format");
  const bytes = await response.arrayBuffer();
  const { extensionsRequired } = inspectPetGlb(bytes);
  if (extensionsRequired.some(name => name === "KHR_draco_mesh_compression" || name === "EXT_meshopt_compression" || name === "KHR_texture_basisu")) {
    throw new PetModelRenderError("compression");
  }
  const manager = new LoadingManager();
  manager.setURLModifier(url => {
    if (/^(?:blob:|data:)/i.test(url)) return url;
    throw new PetGlbFileError("external-resources");
  });
  const model = await new GLTFLoader(manager).parseAsync(bytes, "");
  if (signal.aborted) {
    releaseScenes(model.scenes);
    signal.throwIfAborted();
  }
  return model;
}

const defaultClipNames: Record<PetModelPhase | "pose", RegExp> = {
  idle: /\b(idle|breath(?:e|ing)?|rest)\b/i,
  working: /\b(working|work|fly(?:ing)?|flight|flap(?:ping)?|think(?:ing)?|hover(?:ing)?)\b/i,
  attention: /\b(attention|alert|listen(?:ing)?|focus)\b/i,
  happy: /\b(happy|joy|celebrat(?:e|ion)|success|cheer|victory)\b/i,
  pose: /\b(pose|showcase|gesture|spread)\b/i,
};

function resolveClip(animations: AnimationClip[], state: PetModelPhase | "pose", names?: PetModelClipNames) {
  const requested = names?.[state]?.trim().toLowerCase();
  return animations.find(clip => requested === clip.name.trim().toLowerCase())
    ?? animations.find(clip => defaultClipNames[state].test(clip.name.replace(/[_-]/g, " ")));
}

export async function mountPetModel({ host, src, signal, onFailure }: {
  host: HTMLElement;
  src: string;
  signal: AbortSignal;
  onFailure: (failure: PetModelFailure) => void;
}): Promise<PetModelController> {
  const model = await loadModel(src, signal);
  const bounds = new Box3().setFromObject(model.scene);
  const radius = bounds.getSize(new Vector3()).length() / 2;
  if (!(radius > 0) || !Number.isFinite(radius)) {
    releaseScenes(model.scenes);
    throw new PetModelRenderError("format");
  }
  const scene = new Scene();
  const camera = new PerspectiveCamera(35, 1, 0.1, 100);
  const pivot = new Group();
  const centered = new Group();
  bounds.getCenter(centered.position).multiplyScalar(-1 / radius);
  centered.scale.setScalar(1 / radius);
  centered.add(model.scene);
  pivot.add(centered);
  scene.add(pivot, new HemisphereLight(0xfafcff, 0x375273, 1.95));
  const keyLight = new DirectionalLight(0xfff1de, 2.65);
  keyLight.position.set(-3.2, 4.5, 5);
  const rimLight = new DirectionalLight(0x96aaff, 2.15);
  rimLight.position.set(3.2, 1, -3.4);
  scene.add(keyLight, rimLight);
  const mixer = new AnimationMixer(model.scene);

  let frame: number | undefined;
  let tick: number | undefined;
  let dirty = true;
  let resize = true;
  let visible = true;
  let disposed = false;
  let motion = true;
  let posing = false;
  let currentAction: AnimationAction | undefined;
  let borrowed: ReturnType<typeof acquireRenderer>;
  try { borrowed = acquireRenderer(host, () => failGraphics()); }
  catch (error) { releaseScenes(model.scenes); throw error; }
  const renderer = borrowed.renderer;
  const canvas = renderer.domElement;

  function draw(now: number) {
    frame = undefined;
    if (disposed || !visible) return;
    const elapsed = tick === undefined ? 0 : now - tick;
    if (!dirty && elapsed < 1000 / 24) { schedule(); return; }
    tick = now;
    if (resize) {
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      camera.aspect = width / height;
      const halfFov = Math.min(35 * Math.PI / 360, Math.atan(Math.tan(35 * Math.PI / 360) * camera.aspect));
      const distance = 1.14 / Math.sin(halfFov);
      camera.position.set(0, 0, distance);
      camera.near = Math.max(0.01, distance - 2);
      camera.far = distance + 2;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5, 768 / Math.max(width, height)));
      renderer.setSize(width, height, false);
      resize = false;
    }
    dirty = false;
    if (motion) mixer.update(Math.min(elapsed / 1000, 0.1));
    try { renderer.render(scene, camera); }
    catch { failGraphics(); return; }
    if (motion && currentAction?.isRunning()) schedule();
  }

  function schedule(redraw = false) {
    dirty ||= redraw;
    if (!disposed && visible && frame === undefined) frame = requestAnimationFrame(draw);
  }

  const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
    resize = true;
    schedule(true);
  }) : undefined;
  resizeObserver?.observe(host);
  function onContextLost(event: Event) { event.preventDefault(); failGraphics(true); }
  canvas.addEventListener("webglcontextlost", onContextLost);

  function dispose(discard = false) {
    if (disposed) return;
    disposed = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    resizeObserver?.disconnect();
    canvas.removeEventListener("webglcontextlost", onContextLost);
    mixer.stopAllAction();
    mixer.uncacheRoot(model.scene);
    renderer.renderLists.dispose();
    releaseScenes(model.scenes);
    borrowed.release(discard);
  }

  function failGraphics(discard = false) {
    dispose(discard);
    onFailure("graphics");
  }

  function reset() {
    pivot.rotation.set(0.045, -0.22, 0, "YXZ");
    schedule(true);
  }

  function setPlayback(state: Playback) {
    const clip = (state.pose ? resolveClip(model.animations, "pose", state.clipNames) : undefined)
      ?? resolveClip(model.animations, state.phase, state.clipNames)
      ?? resolveClip(model.animations, "idle", state.clipNames);
    const action = clip ? mixer.clipAction(clip) : undefined;
    if (action === currentAction && motion === !state.reduced && posing === state.pose) return;
    const previous = currentAction;
    currentAction = action;
    motion = !state.reduced;
    posing = state.pose;
    tick = undefined;
    if (!motion || !action || previous === action) mixer.stopAllAction();
    if (action && clip) {
      action.reset().setLoop(posing ? LoopOnce : LoopRepeat, posing ? 1 : Infinity);
      action.clampWhenFinished = posing;
      action.play();
      if (previous && previous !== action && motion && previous.isRunning()) action.crossFadeFrom(previous, 0.2, false);
      if (!motion) {
        action.time = clip.duration * (posing ? 0.85 : 0.2);
        mixer.update(0);
      }
    }
    schedule(true);
  }

  reset();
  return {
    hasPose: names => Boolean(resolveClip(model.animations, "pose", names)),
    setPlayback,
    setVisible(next) {
      if (visible === next) return;
      visible = next;
      tick = undefined;
      if (!next && frame !== undefined) { cancelAnimationFrame(frame); frame = undefined; }
      if (next) schedule(true);
    },
    turn(yaw, pitch = 0) {
      pivot.rotation.y = (pivot.rotation.y + yaw) % (2 * Math.PI);
      pivot.rotation.x = Math.min(0.72, Math.max(-0.72, pivot.rotation.x + pitch));
      schedule(true);
    },
    reset,
    dispose,
  };
}
