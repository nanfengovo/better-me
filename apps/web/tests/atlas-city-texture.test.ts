import test from "node:test";
import assert from "node:assert/strict";
import { cityTexture } from "../src/components/atlas/prototypes/buildings3d/city-texture.ts";

test("texture decode precedes rendering, transfers once, and releases late bitmaps after map disposal", async t => {
  let loads = 0, closes = 0, repaints = 0, deletes = 0;
  const uploads: unknown[] = [];
  const bitmap = { close() { closes++; } };
  const imageNodes: FakeImage[] = [];
  class FakeImage {
    constructor() { imageNodes.push(this); }
    onload?: () => Promise<void>;
  }
  let done!: (value: typeof bitmap) => void;
  const deferred = new Promise<typeof bitmap>(resolve => { done = resolve; });
  const signals: AbortSignal[] = [];
  const fetcher = (_url: URL, init: RequestInit) => {
    signals.push(init.signal!);
    return Promise.resolve({ ok: true, blob: async () => new Blob() });
  };
  const decode = () => { loads++; return deferred; };
  const tick = () => new Promise<void>(resolve => setImmediate(resolve));
  for (const [key, value] of [["Image", FakeImage], ["createImageBitmap", decode],
    ["fetch", fetcher], ["location", { origin: "https://example.invalid" }]] as const) {
    const before = Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(() => { if (before) Object.defineProperty(globalThis,key,before); else Reflect.deleteProperty(globalThis,key); });
    Object.defineProperty(globalThis,key,{value,configurable:true});
  }
  const gl = new Proxy({
    createTexture: () => ({}),
    texImage2D(...args: unknown[]) { uploads.push(args.at(-1)); },
    deleteTexture() { deletes++; },
  }, { get: (o,k) => Reflect.get(o,k) ?? (() => undefined) }) as unknown as WebGL2RenderingContext;
  const create = () => cityTexture(gl, () => { repaints++; }, new URL("https://example.invalid/test.webp"), 1);
  const first = create(), second = create(), uniforms = { sampler: null, available: null };
  await tick();
  first.bind(uniforms);
  assert.equal(uploads.length,0);
  assert.equal(loads,2);
  first.dispose(false);
  first.dispose(false);
  done(bitmap);
  await tick();
  assert.ok(signals[0]?.aborted && !signals[1]?.aborted);
  assert.equal(repaints,1);
  assert.equal(closes,1);
  first.bind(uniforms);
  second.bind(uniforms);
  second.unbind();
  second.bind(uniforms);
  second.dispose(true);
  assert.equal(closes,2);
  assert.deepEqual(uploads,[bitmap]);
  assert.equal(deletes,1);

  Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value() { throw new Error("Unsupported image source"); } });
  const legacy = create();
  await tick();
  const image = imageNodes.at(-1)!;
  await image.onload!();
  legacy.bind(uniforms);
  assert.strictEqual(uploads.at(-1),image);
  legacy.dispose(false);
});
