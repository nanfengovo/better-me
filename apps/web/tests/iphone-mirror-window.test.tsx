import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
const css = registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import type { HostDeviceMirrorStatus } from "../src/vite-env";
import type { GlassToastPayload } from "../src/components/desktop/DesktopToastStack";

const dom = new Window({ url: "http://127.0.0.1:5173/", width: 1280, height: 900 });
const React = await import("react");

const origFetch = globalThis.fetch;
const origWebSocket = globalThis.WebSocket;
const origVideoDecoder = globalThis.VideoDecoder;
const origEncodedVideoChunk = globalThis.EncodedVideoChunk;

const globals: Record<string, unknown> = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  CustomEvent: dom.CustomEvent,
  Event: dom.Event,
  MouseEvent: dom.MouseEvent,
  KeyboardEvent: dom.KeyboardEvent,
  PointerEvent: dom.PointerEvent,
  WheelEvent: dom.WheelEvent,
  StorageEvent: dom.StorageEvent,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};

const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

Object.defineProperty(dom.navigator, "platform", {
  configurable: true,
  value: "MacIntel",
});

// Allow lightweight mock MediaStream objects on happy-dom HTMLMediaElement.srcObject
const srcObjectMap = new WeakMap<object, MediaStream | null>();
Object.defineProperty(dom.HTMLMediaElement.prototype, "srcObject", {
  configurable: true,
  get() {
    return srcObjectMap.get(this) ?? null;
  },
  set(val: MediaStream | null) {
    srcObjectMap.set(this, val);
  },
});

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { GLASS_TOAST_EVENT } = await import("../src/components/desktop/DesktopToastStack.tsx");
const {
  PhoneStreamDecoder,
  STREAM_FLAG_CONFIG,
  STREAM_FLAG_KEYFRAME,
  STREAM_FLAG_LOSSLESS_PNG,
  computeCanvasNormalizedPoint,
  extractAvcCodecFromSps,
  inspectAnnexBFrame,
  parseBinaryStreamPacket,
  splitAnnexBNalUnits,
} = await import("../src/services/phone-stream-decoder.ts");
const {
  IPHONE_MIRROR_FIT_CROP,
  PhoneMirrorWsSession,
  ZERO_MIRROR_CROP,
  computeMirrorVideoLayout,
  computeNormalizedMirrorPoint,
  hideNativeMirrorWindow,
  resolveMirrorWebSocketUrl,
  showNativeMirrorWindow,
} = await import("../src/services/iphone-mirror-client.ts");
const {
  IPHONE_SCREENSHOT_EVENT,
  IPHONE_TOGGLE_REMOTE_EVENT,
  IPhoneMirrorWindow,
  computeMirrorScreenAnchor,
  normalizeMirrorWheelDelta,
} = await import("../src/components/desktop/IPhoneMirrorWindow.tsx");

let root: ReturnType<typeof createRoot> | undefined;

function buildBinaryPacket(flags: number, ptsMs: number, payload: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(5 + payload.byteLength);
  const view = new DataView(buf);
  view.setUint8(0, flags);
  view.setUint32(1, ptsMs >>> 0, false);
  new Uint8Array(buf, 5).set(payload);
  return buf;
}

// Valid Annex-B H.264 NAL byte sequences
const SPS_MAIN_31 = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x4d, 0x40, 0x1f, 0xe8, 0x80]); // avc1.4D401F
const SPS_HIGH_40 = new Uint8Array([0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28, 0xac, 0xd9]); // avc1.640028 (3-byte start code)
const PPS_NAL = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x68, 0xee, 0x3c, 0x80]);
const IDR_NAL = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21, 0xa0]);
const DELTA_NAL = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a, 0x24, 0x11]);

function concat(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.byteLength;
  }
  return out;
}

interface MockDecodedChunkRecord {
  type: "key" | "delta";
  timestamp: number;
  data: Uint8Array;
}

function installMockWebCodecs(frameDims: { width: number; height: number } = { width: 588, height: 1298 }) {
  const configuredConfigs: VideoDecoderConfig[] = [];
  const decodedChunks: MockDecodedChunkRecord[] = [];
  let closedFrames = 0;
  let decoderClosed = false;

  class MockEncodedVideoChunk {
    readonly type: "key" | "delta";
    readonly timestamp: number;
    readonly data: Uint8Array;
    constructor(init: { type: "key" | "delta"; timestamp: number; data: BufferSource }) {
      this.type = init.type;
      this.timestamp = init.timestamp;
      this.data =
        init.data instanceof ArrayBuffer
          ? new Uint8Array(init.data.slice(0))
          : new Uint8Array(init.data.buffer.slice(init.data.byteOffset, init.data.byteOffset + init.data.byteLength));
    }
  }

  class MockVideoDecoder {
    state: CodecState = "unconfigured";
    decodeQueueSize = 0;
    private readonly outputCb: (frame: VideoFrame) => void;
    private readonly errorCb: (err: DOMException) => void;
    private needKey = true;

    constructor(init: { output: (frame: VideoFrame) => void; error: (err: DOMException) => void }) {
      this.outputCb = init.output;
      this.errorCb = init.error;
    }

    configure(config: VideoDecoderConfig) {
      configuredConfigs.push(config);
      this.state = "configured";
      this.needKey = true;
    }

    decode(chunk: MockEncodedVideoChunk) {
      if (this.state !== "configured") {
        throw new Error("InvalidStateError");
      }
      if (this.needKey && chunk.type !== "key") {
        const err = new Error("DataError: A key frame is required after configure()") as unknown as DOMException;
        this.errorCb(err);
        throw err;
      }
      if (chunk.type === "key") {
        this.needKey = false;
      }
      decodedChunks.push({ type: chunk.type, timestamp: chunk.timestamp, data: chunk.data });
      const fakeFrame = {
        displayWidth: frameDims.width,
        displayHeight: frameDims.height,
        codedWidth: frameDims.width,
        codedHeight: frameDims.height,
        close() {
          closedFrames += 1;
        },
      } as unknown as VideoFrame;
      this.outputCb(fakeFrame);
    }

    close() {
      this.state = "closed";
      decoderClosed = true;
    }
  }

  Object.defineProperty(globalThis, "VideoDecoder", {
    configurable: true,
    writable: true,
    value: MockVideoDecoder,
  });
  Object.defineProperty(globalThis, "EncodedVideoChunk", {
    configurable: true,
    writable: true,
    value: MockEncodedVideoChunk,
  });

  return {
    MockVideoDecoder,
    MockEncodedVideoChunk,
    configuredConfigs,
    decodedChunks,
    getClosedFrames: () => closedFrames,
    isDecoderClosed: () => decoderClosed,
  };
}

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  binaryType: BinaryType = "blob";
  sentText: string[] = [];
  closed = false;

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sentText.push(data);
  }

  close(code = 1000, reason = "") {
    this.closed = true;
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason, wasClean: true } as CloseEvent);
  }

  emitOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new dom.Event("open") as unknown as Event);
  }

  emitJson(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitBinary(buf: ArrayBuffer) {
    this.onmessage?.({ data: buf } as MessageEvent);
  }

  emitServerClose(code = 1000, reason = "") {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason, wasClean: code === 1000 } as CloseEvent);
  }

  parsedSent(): Array<Record<string, unknown>> {
    return this.sentText.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }
}

function createFakeMediaStream(): { stream: MediaStream; emitEnded: () => void } {
  const listeners = new Set<() => void>();
  const videoTrack = {
    kind: "video" as const,
    stopped: false,
    stop() {
      videoTrack.stopped = true;
    },
    addEventListener(type: string, cb: () => void) {
      if (type === "ended") listeners.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      if (type === "ended") listeners.delete(cb);
    },
  };
  const stream = {
    id: "fake-mirror-stream",
    active: true,
    getTracks: () => [videoTrack],
    getVideoTracks: () => [videoTrack],
    getAudioTracks: () => [],
  } as unknown as MediaStream;
  return {
    stream,
    emitEnded: () => {
      for (const cb of [...listeners]) cb();
    },
  };
}

async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
    await nextTurn();
  });
}

function findButton(labelOrText: string): HTMLButtonElement {
  const buttons = [...dom.document.querySelectorAll<HTMLButtonElement>("button")];
  const exact = buttons.find(
    (node) =>
      node.getAttribute("aria-label") === labelOrText ||
      node.textContent?.trim() === labelOrText,
  );
  if (exact) return exact;
  const partial = buttons.find((node) => node.textContent?.includes(labelOrText));
  assert.ok(partial, `Missing button matching "${labelOrText}"`);
  return partial;
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  MockWebSocket.instances = [];
  Reflect.deleteProperty(dom as unknown as Record<string, unknown>, "desktopApi");
  globalThis.fetch = origFetch;
  globalThis.WebSocket = origWebSocket;
  globalThis.VideoDecoder = origVideoDecoder;
  globalThis.EncodedVideoChunk = origEncodedVideoChunk;
  await dom.happyDOM.cancelAsync();
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
});

after(async () => {
  css.deregister();
  globalThis.fetch = origFetch;
  globalThis.WebSocket = origWebSocket;
  globalThis.VideoDecoder = origVideoDecoder;
  globalThis.EncodedVideoChunk = origEncodedVideoChunk;
  await dom.happyDOM.cancelAsync();
  dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("phone-stream-decoder parses Annex-B NAL/SPS avc1 strings, gates delta frames until first IDR, prepends cached SPS/PPS, and closes every VideoFrame", () => {
  // 1. Binary packet header parsing (flags + uint32 BE ptsMs)
  const rawPacket = buildBinaryPacket(STREAM_FLAG_KEYFRAME | STREAM_FLAG_CONFIG, 0x0001_0203, SPS_MAIN_31);
  const parsed = parseBinaryStreamPacket(rawPacket);
  assert.ok(parsed);
  assert.equal(parsed.isKeyframe, true);
  assert.equal(parsed.isConfig, true);
  assert.equal(parsed.ptsMs, 0x0001_0203);
  assert.equal(parsed.payload.byteLength, SPS_MAIN_31.byteLength);
  assert.equal(parseBinaryStreamPacket(new Uint8Array([1, 2, 3])), null);

  // 2. Mixed 4-byte & 3-byte Annex-B splitting + SPS avc1 extraction
  const mixed = concat(SPS_HIGH_40, PPS_NAL, IDR_NAL);
  const units = splitAnnexBNalUnits(mixed);
  assert.equal(units.length, 3);
  assert.deepEqual(
    units.map((u) => u.nalType),
    [7, 8, 5],
  );
  assert.equal(extractAvcCodecFromSps(units[0]!.data), "avc1.640028");

  const inspectedMain = inspectAnnexBFrame(concat(SPS_MAIN_31, PPS_NAL, IDR_NAL));
  assert.equal(inspectedMain.codec, "avc1.4D401F");
  assert.equal(inspectedMain.hasIdr, true);
  assert.equal(inspectedMain.hasVclSlice, true);

  // 3. PhoneStreamDecoder keyframe gating, cached SPS/PPS prepend, canvas drawing & frame.close()
  const mockWc = installMockWebCodecs({ width: 588, height: 1298 });
  const canvas = dom.document.createElement("canvas");
  let drawCount = 0;
  Object.defineProperty(canvas, "getContext", {
    configurable: true,
    value: () => ({
      drawImage() {
        drawCount += 1;
      },
    }),
  });

  const dimUpdates: Array<{ width: number; height: number }> = [];
  const errors: Error[] = [];
  const decoder = new PhoneStreamDecoder({
    canvas: canvas as unknown as HTMLCanvasElement,
    onFrameDimensions: (d) => dimUpdates.push(d),
    onError: (e) => errors.push(e),
  });

  // Delta frame BEFORE any SPS/configure must be dropped safely (zero VideoDecoder errors)
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(0, 10, DELTA_NAL)), false);
  assert.equal(decoder.getStats().droppedBeforeKeyframe, 1);
  assert.equal(mockWc.decodedChunks.length, 0);

  // Separate config-only SPS+PPS packet (scrcpy style): configures avc1.4D401F, does NOT decode yet
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(STREAM_FLAG_CONFIG, 12, concat(SPS_MAIN_31, PPS_NAL))), false);
  assert.equal(mockWc.configuredConfigs.length, 1);
  assert.deepEqual(mockWc.configuredConfigs[0], {
    codec: "avc1.4D401F",
    hardwareAcceleration: "prefer-hardware",
    optimizeForLatency: true,
  });

  // Delta frame AFTER configure() but BEFORE first IDR must ALSO be dropped (prevents DataError)
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(0, 28, DELTA_NAL)), false);
  assert.equal(decoder.getStats().droppedBeforeKeyframe, 2);
  assert.equal(mockWc.decodedChunks.length, 0);

  // First IDR keyframe (WITHOUT inline SPS/PPS) automatically gets cached SPS+PPS prepended & decoded!
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(STREAM_FLAG_KEYFRAME, 33, IDR_NAL)), true);
  assert.equal(mockWc.decodedChunks.length, 1);
  assert.equal(mockWc.decodedChunks[0]!.type, "key");
  const chunkInspect = inspectAnnexBFrame(mockWc.decodedChunks[0]!.data);
  assert.ok(chunkInspect.sps, "Cached SPS must be prepended to IDR keyframe");
  assert.ok(chunkInspect.pps, "Cached PPS must be prepended to IDR keyframe");
  assert.equal(chunkInspect.hasIdr, true);
  assert.equal(canvas.width, 588);
  assert.equal(canvas.height, 1298);
  assert.equal(drawCount, 1);
  assert.equal(mockWc.getClosedFrames(), 1);
  assert.deepEqual(dimUpdates, [{ width: 588, height: 1298 }]);

  // Subsequent delta frame decodes cleanly
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(0, 50, DELTA_NAL)), true);
  assert.equal(mockWc.decodedChunks.length, 2);
  assert.equal(mockWc.decodedChunks[1]!.type, "delta");
  assert.equal(mockWc.getClosedFrames(), 2);

  // Mid-stream SPS level change reconfigures codec and requires a new keyframe
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(STREAM_FLAG_CONFIG, 66, SPS_HIGH_40)), false);
  assert.equal(mockWc.configuredConfigs[1]?.codec, "avc1.640028");
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(0, 80, DELTA_NAL)), false);
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(STREAM_FLAG_KEYFRAME, 96, IDR_NAL)), true);
  assert.equal(mockWc.decodedChunks.length, 3);
  assert.equal(errors.length, 0);

  decoder.destroy();
  assert.equal(mockWc.isDecoderClosed(), true);
});

test("Apple 1:1 borderless bare-screen invariants: zero .os-iphone-notch, hover-only topbar, external status pill, dark select specificity, zero transition: all", async () => {
  const [tsxSource, cssSource] = await Promise.all([
    readFile(new URL("../src/components/desktop/IPhoneMirrorWindow.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/desktop/iphone-mirror.css", import.meta.url), "utf8"),
  ]);

  // Zero fake Dynamic Island / notch or demo artifacts
  assert.equal(tsxSource.includes("os-iphone-notch"), false, "Fake .os-iphone-notch must be completely removed");
  assert.equal(cssSource.includes("os-iphone-notch"), false, "Fake .os-iphone-notch CSS must be completely removed");
  assert.equal(tsxSource.includes("os-iphone-home-bar"), false, "Fake bottom home bar overlay must be removed");
  for (const banned of ["FLASHCARDS", "SWIPE_JOBS", "MobileSquircleGlyph", "播客复盘", "快问快答", "岗位快刷"]) {
    assert.equal(tsxSource.includes(banned), false, `Banned demo token "${banned}" must not exist`);
  }

  // Borderless 3px deep-obsidian anodized rim + 294x640 default + hover-only floating bar + external bottom status pill
  assert.match(cssSource, /background:\s*#14161b/);
  assert.match(cssSource, /padding:\s*3px/);
  assert.match(cssSource, /border-radius:\s*44px/);
  const mirrorZMatch = cssSource.match(/\.os-iphone-mirror\s*\{[\s\S]*?z-index:\s*(\d+)/);
  assert.ok(mirrorZMatch, "iphone-mirror.css must declare .os-iphone-mirror z-index");
  assert.ok(Number(mirrorZMatch[1]) < 70, `mirror z-index (${mirrorZMatch[1]}) must stay below OS overlays (< 70)`);
  assert.match(cssSource, /max-height:\s*calc\(100%\s*-\s*32px\)/);
  assert.match(cssSource, /--mirror-width:\s*294px/);
  assert.match(cssSource, /--mirror-height:\s*640px/);
  // Exact 1:1 single-bezel iOS Continuity rule (eliminates nested double bezel) + crisp canvas fit
  assert.match(
    cssSource,
    /\.os-iphone-mirror\[data-live-source="ios-continuity"\]\s*\{[\s\S]*?padding:\s*0;[\s\S]*?background:\s*#000000;[\s\S]*?border-radius:\s*44px;/,
  );
  assert.match(
    cssSource,
    /\.os-iphone-mirror\[data-live-source="ios-continuity"\]\s+\.os-iphone-screen\s*\{[\s\S]*?border-radius:\s*44px;/,
  );
  assert.match(
    cssSource,
    /\.os-iphone-canvas\s*\{[\s\S]*?width:\s*100%;[\s\S]*?height:\s*100%;[\s\S]*?display:\s*block;[\s\S]*?object-fit:\s*contain;/,
  );
  assert.match(cssSource, /\.os-iphone-status-pill[\s\S]*top:\s*calc\(100%\s*\+\s*8px\);[\s\S]*bottom:\s*auto;/);
  assert.match(cssSource, /\.os-iphone-topbar[\s\S]*opacity:\s*0;[\s\S]*pointer-events:\s*none;/);
  assert.match(cssSource, /\.os-iphone-top-zone:has\(:focus-visible\)\s+\.os-iphone-topbar/);
  assert.doesNotMatch(cssSource, /\.os-iphone-top-zone:focus-within\s+\.os-iphone-topbar/, "Mouse click focus must not pin topbar over live screen");
  assert.match(cssSource, /html\[data-workspace-theme\]\[data-theme\]\s+\.os-iphone-mirror\s+\.os-iphone-screen\s+select/);
  assert.doesNotMatch(cssSource, /transition\s*:\s*all/i, "iphone-mirror.css must contain zero transition: all");
  assert.match(cssSource, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

  // Coordinate mapping math sanity check
  const canvasPt = computeCanvasNormalizedPoint(100 + 144, 50 + 317, { left: 100, top: 50, width: 288, height: 634 }, 588, 1298);
  assert.ok(Math.abs(canvasPt.nx - 0.5) < 0.01);
  assert.ok(Math.abs(canvasPt.ny - 0.5) < 0.01);

  const fullLayout = computeMirrorVideoLayout(274, 530, 548, 1060, ZERO_MIRROR_CROP, "full");
  assert.equal(Math.round(fullLayout.cropBoxWidth), 274);
  const clamped = computeNormalizedMirrorPoint(-50, 9999, { left: 100, top: 50, width: 274, height: 530 }, 548, 1060, IPHONE_MIRROR_FIT_CROP, "fit");
  assert.deepEqual(clamped, { nx: 0, ny: 1 });
});

test("iOS Continuity auto-connects seamlessly over WebSocket, decodes 60fps H.264 on <canvas>, forwards pointer/swipe/wheel/IME Chinese text/actions, and handles accessibility ack", async () => {
  const mockWc = installMockWebCodecs({ width: 588, height: 1298 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const fetchCalls: Array<{ url: string; method: string; body?: unknown }> = [];
  const hostStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: true,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: { width: 294, height: 649 },
    },
    android: {
      adbInstalled: true,
      scrcpyInstalled: true,
      scrcpyVersion: "3.1",
      scrcpyServerPath: "/opt/homebrew/share/scrcpy/scrcpy-server",
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    fetchCalls.push({ url, method: init?.method ?? "GET", body });

    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(hostStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "ios-ticket-abc",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=ios-ticket-abc",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=ios-ticket-abc",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/open-privacy")) {
      return new Response(JSON.stringify({ ok: true, pane: body?.pane }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage() {} }),
  });

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    const renderMirror = (open: boolean): void =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(IPhoneMirrorWindow, {
            open,
            onClose: () => renderMirror(false),
            onShow: () => renderMirror(true),
            onMinimize: () => renderMirror(false),
            onNavigate() {},
          }),
        ),
      );
    await flush(() => renderMirror(true));

    // 1. Auto-connected with ZERO OS picker via stream-ticket -> WebSocket (requests Retina maxDim: 2160)
    const ticketCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/agent/device-mirror/stream-ticket"));
    assert.ok(ticketCall, "Must request stream-ticket automatically when ScreenCaptureKit + iPhone Mirroring window ready");
    assert.equal((ticketCall.body as { deviceType: string }).deviceType, "ios-continuity");
    assert.equal((ticketCall.body as { maxDim: number }).maxDim, 2160);
    assert.equal(MockWebSocket.instances.length, 1);

    const ws = MockWebSocket.instances[0]!;
    assert.equal(ws.url, "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=ios-ticket-abc");
    assert.equal(ws.binaryType, "arraybuffer");

    // 2. Receive meta + Annex-B keyframe -> <canvas> renders live pixels, remote control auto-activates
    await flush(() => {
      ws.emitOpen();
      ws.emitJson({
        type: "meta",
        deviceType: "ios-continuity",
        deviceName: "iPhone 16 Pro",
        width: 588,
        height: 1298,
        windowWidth: 294,
        windowHeight: 649,
        codec: "h264",
        fps: 60,
        remoteControlSupported: true,
      });
      ws.emitBinary(buildBinaryPacket(STREAM_FLAG_KEYFRAME | STREAM_FLAG_CONFIG, 16, concat(SPS_MAIN_31, PPS_NAL, IDR_NAL)));
    });

    const canvas = dom.document.querySelector<HTMLCanvasElement>("canvas.os-iphone-canvas")!;
    assert.ok(canvas, "Live WebCodecs <canvas> must mount");
    assert.equal(canvas.width, 588);
    assert.equal(canvas.height, 1298);
    assert.equal(mockWc.decodedChunks.length, 1);
    assert.equal(dom.document.querySelector(".os-iphone-notch"), null, "Must never render fake notch");
    assert.equal(dom.document.querySelector(".os-iphone-stream-loading"), null, "Loading overlay must disappear after first frame");

    const surface = dom.document.querySelector<HTMLElement>(".os-iphone-remote-surface")!;
    const imeInput = dom.document.querySelector<HTMLInputElement>(".os-iphone-ime-input")!;
    assert.ok(surface, "Remote control surface must be active automatically over WebSocket in browser");
    assert.ok(imeInput, "Hidden Chinese IME capture input must mount alongside remote surface");

    const stageEl = dom.document.querySelector<HTMLElement>(".os-iphone-live-stage")!;
    Object.defineProperty(stageEl, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(800, 40, 288, 634),
    });

    // 3. Pointer tap, drag/swipe (rAF), wheel scroll, keyboard, shortcuts, and Chinese IME commit!
    await flush(() => {
      surface.dispatchEvent(
        new dom.PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          button: 0,
          buttons: 1,
          clientX: 800 + 144,
          clientY: 40 + 317,
        }),
      );
      surface.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          buttons: 1,
          clientX: 800 + 144,
          clientY: 40 + 150,
        }),
      );
    });
    await act(async () => {
      await delay(25);
    });
    await flush(() => {
      surface.dispatchEvent(
        new dom.PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          button: 0,
          buttons: 0,
          clientX: 800 + 144,
          clientY: 40 + 150,
        }),
      );
      surface.dispatchEvent(
        new dom.WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          clientX: 800 + 144,
          clientY: 40 + 317,
          deltaX: 0,
          deltaY: 96,
        } as never),
      );
      // ASCII key
      imeInput.dispatchEvent(new dom.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "b", code: "KeyB" }));
      // Apple shortcuts: ⌘1 Home, ⌘2 Switcher, ⌘3 Spotlight, Esc Back
      imeInput.dispatchEvent(new dom.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "1", metaKey: true }));
      imeInput.dispatchEvent(new dom.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "2", metaKey: true }));
      imeInput.dispatchEvent(new dom.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "3", metaKey: true }));
      imeInput.dispatchEvent(new dom.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }));
      // Chinese IME composition commit for BOSS直聘!
      imeInput.dispatchEvent(new dom.Event("compositionstart", { bubbles: true }));
      const compEnd = new dom.Event("compositionend", { bubbles: true });
      Object.defineProperty(compEnd, "data", { value: "自动化控制工程师" });
      imeInput.dispatchEvent(compEnd);
    });

    const sent = ws.parsedSent();
    assert.ok(sent.some((m) => m.type === "pointerDown" && Math.abs(Number(m.nx) - 0.5) < 0.02));
    assert.ok(sent.some((m) => m.type === "pointerMove"));
    assert.ok(sent.some((m) => m.type === "pointerUp"));
    assert.ok(sent.some((m) => m.type === "wheel" && m.deltaY === 96));
    assert.ok(sent.some((m) => m.type === "key" && m.key === "b" && m.text === "b"));
    assert.ok(sent.some((m) => m.type === "action" && m.action === "home"));
    assert.ok(sent.some((m) => m.type === "action" && m.action === "switcher"));
    assert.ok(sent.some((m) => m.type === "action" && m.action === "spotlight"));
    assert.ok(sent.some((m) => m.type === "action" && m.action === "back"));
    assert.ok(sent.some((m) => m.type === "text" && m.text === "自动化控制工程师"), "Chinese IME text must forward over WS");

    // 4. Accessibility denied control-ack shows external status pill with 1-click grant button
    await flush(() => {
      ws.emitJson({ type: "control-ack", ok: false, error: "accessibility_denied" });
    });
    const pill = dom.document.querySelector(".os-iphone-status-pill")!;
    assert.ok(pill, "External status pill must float above top rim");
    assert.match(pill.textContent!, /请先授权辅助功能/);
    await flush(() => findButton("授权辅助功能").click());
    assert.ok(
      fetchCalls.some(
        (c) =>
          c.url.endsWith("/api/v1/agent/device-mirror/open-privacy") &&
          (c.body as { pane: string }).pane === "accessibility",
      ),
    );

    // 5. F8 toggles WS remote control OFF and ON cleanly in Web browser
    await flush(() => dom.dispatchEvent(new dom.Event(IPHONE_TOGGLE_REMOTE_EVENT)));
    assert.equal(dom.document.querySelector(".os-iphone-remote-surface"), null);
    await flush(() => dom.dispatchEvent(new dom.Event(IPHONE_TOGGLE_REMOTE_EVENT)));
    assert.ok(dom.document.querySelector(".os-iphone-remote-surface"));

    // 6. Scale presets cycle Standard -> Large -> Compact -> Standard
    const mirrorEl = dom.document.querySelector<HTMLElement>(".os-iphone-mirror")!;
    assert.equal(mirrorEl.dataset.scale, "standard");
    await flush(() => findButton("切换窗口尺寸").click());
    assert.equal(mirrorEl.dataset.scale, "large");
    await flush(() => findButton("切换窗口尺寸").click());
    assert.equal(mirrorEl.dataset.scale, "compact");

    await flush(() => findButton("最小化 iPhone 镜像").click());
    assert.equal(mirrorEl.hidden, true);
    assert.equal(ws.closed, false);
    await flush(() => findButton("手机镜像 · 已在后台").click());
    assert.equal(mirrorEl.hidden, false);
    assert.equal(MockWebSocket.instances.length, 1);
    await flush(() => findButton("关闭 iPhone 镜像").click());
    assert.equal(ws.closed, false);
    await flush(() => findButton("手机镜像 · 已在后台").click());

    // 7. Clicking Disconnect closes WS cleanly and returns to standby without auto-reconnecting
    await flush(() => findButton("断开镜像连接").click());
    assert.equal(ws.closed, true);
    assert.ok(dom.document.querySelector(".os-iphone-standby"), "Standby OLED screen must reappear after disconnect");
    assert.equal(MockWebSocket.instances.length, 1, "Manual disconnect must not immediately re-trigger auto-connect");
  } finally {
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
  }
});

test("Android scrcpy 60fps flow, Wi-Fi adb connect form, F9 native <canvas> PNG capture, USB fallback, and browser window picker fallback", async () => {
  installMockWebCodecs({ width: 1080, height: 2400 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const fetchCalls: Array<{ url: string; method: string; body?: unknown }> = [];
  let wifiConnected = false;

  const makeStatus = (): HostDeviceMirrorStatus => ({
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: false,
    iphoneMirroringWindowFound: false,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [{ name: "Alex's iPhone", serialSuffix: "9C4E", productId: "0x12a8" }],
    permissions: { screenRecording: "denied", accessibility: "unknown" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: null,
    },
    android: {
      adbInstalled: true,
      scrcpyInstalled: true,
      scrcpyVersion: "3.2",
      scrcpyServerPath: "/opt/homebrew/share/scrcpy/scrcpy-server",
      devices: [
        { serial: "USB123456", state: "unauthorized", model: "Pixel_9", transport: "usb" },
        ...(wifiConnected
          ? [{ serial: "192.168.1.88:5555", state: "device", model: "Xiaomi_14", transport: "wifi" as const }]
          : []),
      ],
    },
    checkedAt: Date.now(),
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    fetchCalls.push({ url, method: init?.method ?? "GET", body });

    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(makeStatus()), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/android/connect")) {
      wifiConnected = true;
      return new Response(
        JSON.stringify({
          ok: true,
          output: `connected to ${String((body as { address?: string })?.address)}`,
          status: makeStatus(),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      const req = body as { deviceType: string; serial?: string };
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "android-ticket-xyz",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=android-ticket-xyz",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=android-ticket-xyz",
          deviceType: req.deviceType,
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  // Stub mediaDevices for synchronous browser picker & USB fallback
  let pickerSync = false;
  let inClick = false;
  let lastUsbConstraints: MediaStreamConstraints | undefined;
  const { stream: fallbackStream, emitEnded } = createFakeMediaStream();
  Object.defineProperty(dom.navigator, "mediaDevices", {
    configurable: true,
    value: {
      enumerateDevices: async () => [
        { kind: "videoinput", deviceId: "mac-cam", label: "FaceTime HD Camera (Built-in)" },
        { kind: "videoinput", deviceId: "ios-usb-1", label: "iPhone Continuity USB Video" },
      ],
      getDisplayMedia: () => {
        pickerSync = inClick;
        return Promise.resolve(fallbackStream);
      },
      getUserMedia: (c: MediaStreamConstraints) => {
        lastUsbConstraints = c;
        return Promise.resolve(fallbackStream);
      },
      addEventListener() {},
      removeEventListener() {},
    },
  });

  // Mock 2D canvas, toBlob, and ClipboardItem for F9 native canvas PNG capture
  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  const origToBlob = dom.HTMLCanvasElement.prototype.toBlob;
  let toBlobCalls = 0;
  let clipboardWrites = 0;
  Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage() {} }),
  });
  Object.defineProperty(dom.HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value(cb: (b: Blob | null) => void) {
      toBlobCalls += 1;
      cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }));
    },
  });
  class FakeClipboardItem {
    constructor(public items: Record<string, Blob>) {}
  }
  (globalThis as Record<string, unknown>).ClipboardItem = FakeClipboardItem;
  Object.defineProperty(dom.navigator, "clipboard", {
    configurable: true,
    value: {
      write: async () => {
        clipboardWrites += 1;
      },
    },
  });

  const toasts: GlassToastPayload[] = [];
  const onToast = ((e: Event) => toasts.push((e as CustomEvent<GlassToastPayload>).detail)) as unknown as Parameters<typeof dom.addEventListener>[1];
  dom.addEventListener(GLASS_TOAST_EVENT, onToast);

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    await flush(() =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(IPhoneMirrorWindow, {
            open: true,
            onClose() {},
            onNavigate() {},
          }),
        ),
      ),
    );

    // 1. iPhone tab shows compact denied permission pill for Screen Recording ONLY (not Accessibility since unknown)
    assert.ok(findButton("前往授权屏幕录制"));
    assert.equal(dom.document.querySelector('button[aria-label="前往授权辅助功能"]'), null);

    // 2. Switch to Android tab -> sees unauthorized Pixel_9 -> opens Wi-Fi drawer -> connects 192.168.1.88:5555
    await flush(() => findButton("Android").click());
    assert.match(dom.document.querySelector(".os-iphone-android-panel")!.textContent!, /Pixel_9/);
    assert.match(dom.document.querySelector(".os-iphone-android-panel")!.textContent!, /允许 USB 调试/);

    await flush(() => findButton("Wi-Fi 无线调试 (IP:端口)").click());
    const wifiInput = dom.document.querySelector<HTMLInputElement>('input[aria-label="Android Wi-Fi 调试地址"]')!;
    assert.ok(wifiInput);
    await flush(() => {
      const setter = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!;
      setter.call(wifiInput, "192.168.1.88:5555");
      wifiInput.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });
    await flush(() => {
      wifiInput.closest("form")!.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true }));
    });

    assert.ok(
      fetchCalls.some(
        (c) =>
          c.url.endsWith("/api/v1/agent/device-mirror/android/connect") &&
          (c.body as { address: string }).address === "192.168.1.88:5555",
      ),
    );
    assert.match(dom.document.querySelector(".os-iphone-android-panel")!.textContent!, /Xiaomi_14/);

    // 3. Click 1-click "连接 60fps 镜像" -> streams Android scrcpy WebCodecs frames -> F9 grabs native 1080x2400 PNG!
    await flush(() => findButton("连接 60fps 镜像").click());
    const androidTicketCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/agent/device-mirror/stream-ticket"));
    assert.deepEqual(
      {
        deviceType: (androidTicketCall?.body as { deviceType: string })?.deviceType,
        serial: (androidTicketCall?.body as { serial: string })?.serial,
      },
      { deviceType: "android-scrcpy", serial: "192.168.1.88:5555" },
    );

    const ws = MockWebSocket.instances[0]!;
    await flush(() => {
      ws.emitOpen();
      ws.emitJson({
        type: "meta",
        deviceType: "android-scrcpy",
        deviceName: "Xiaomi 14",
        width: 1080,
        height: 2400,
        codec: "h264",
        fps: 60,
        remoteControlSupported: true,
      });
      ws.emitBinary(buildBinaryPacket(STREAM_FLAG_KEYFRAME, 20, concat(SPS_HIGH_40, PPS_NAL, IDR_NAL)));
    });

    assert.match(dom.document.querySelector(".os-iphone-title")!.textContent!, /Android · Xiaomi 14/);
    const canvas = dom.document.querySelector<HTMLCanvasElement>("canvas.os-iphone-canvas")!;
    assert.equal(canvas.width, 1080);
    assert.equal(canvas.height, 2400);

    // Trigger F9 screenshot directly from live <canvas>
    await flush(() => dom.dispatchEvent(new dom.Event(IPHONE_SCREENSHOT_EVENT)));
    assert.equal(toBlobCalls, 1);
    assert.equal(clipboardWrites, 1);
    assert.ok(toasts.some((toast) => toast.id === "iphone-mirror-screenshot" && toast.body?.includes("1080×2400")));
    assert.match(dom.document.querySelector(".os-iphone-status-pill")!.textContent!, /已截取真机画面/);

    // 4. Disconnect -> switch to USB tab -> iOS camera sorted first -> connect USB video fallback
    await flush(() => findButton("断开镜像连接").click());
    await flush(() => findButton("USB").click());
    const usbSelect = dom.document.querySelector<HTMLSelectElement>('select[aria-label="选择 USB 视频输入设备"]')!;
    assert.equal(usbSelect.value, "ios-usb-1");
    assert.match(usbSelect.options[0]!.textContent!, /★ iPhone Continuity USB Video/);
    assert.match(dom.document.querySelector(".os-iphone-usb-panel")!.textContent!, /Alex's iPhone ···9C4E/);

    await flush(() => findButton("连接 USB 画面").click());
    assert.deepEqual((lastUsbConstraints?.video as MediaTrackConstraints)?.deviceId, { exact: "ios-usb-1" });
    assert.ok(dom.document.querySelector("video.os-iphone-video"));

    // Track end returns cleanly to standby
    await flush(() => emitEnded());
    assert.equal(dom.document.querySelector("video.os-iphone-video"), null);

    // 5. Switch to iPhone tab -> "浏览器选窗兜底" preserves synchronous click user gesture
    await flush(() => findButton("iPhone").click());
    const pickerBtn = findButton("浏览器选窗兜底");
    await flush(() => {
      inClick = true;
      try {
        pickerBtn.click();
      } finally {
        inClick = false;
      }
    });
    assert.equal(pickerSync, true, "Browser window picker fallback must invoke getDisplayMedia synchronously inside click");
    assert.ok(dom.document.querySelector("video.os-iphone-video"));
  } finally {
    dom.removeEventListener(GLASS_TOAST_EVENT, onToast);
    Reflect.deleteProperty(globalThis, "ClipboardItem");
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      value: origToBlob,
    });
  }
});

test("Offline agent-host degrades gracefully on standby with zero crashes and honest F9 guidance", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("fetch failed: ECONNREFUSED");
  }) as typeof fetch;

  const toasts: GlassToastPayload[] = [];
  const onToast = ((e: Event) => toasts.push((e as CustomEvent<GlassToastPayload>).detail)) as unknown as Parameters<typeof dom.addEventListener>[1];
  dom.addEventListener(GLASS_TOAST_EVENT, onToast);

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);
    await flush(() =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(IPhoneMirrorWindow, {
            open: true,
            onClose() {},
            onNavigate() {},
          }),
        ),
      ),
    );

    assert.ok(dom.document.querySelector(".os-iphone-standby"));
    assert.ok(findButton("连接 iPhone 镜像"));
    assert.ok(findButton("浏览器选窗兜底"));

    await flush(() => dom.dispatchEvent(new dom.Event(IPHONE_SCREENSHOT_EVENT)));
    assert.ok(toasts.some((item) => item.id === "iphone-mirror-screenshot-disconnected"));
  } finally {
    dom.removeEventListener(GLASS_TOAST_EVENT, onToast);
  }
});

test("Manual iPhone connect launches iPhone Mirroring.app when not yet open, then opens ScreenCaptureKit WebSocket stream", async () => {
  installMockWebCodecs({ width: 588, height: 1298 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const callOrder: string[] = [];
  const baseStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: false,
    iphoneMirroringWindowFound: false,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: null,
    },
    android: {
      adbInstalled: false,
      scrcpyInstalled: false,
      scrcpyVersion: null,
      scrcpyServerPath: null,
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      callOrder.push("status");
      return new Response(JSON.stringify(baseStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/launch")) {
      callOrder.push("launch");
      return new Response(
        JSON.stringify({
          ok: true,
          launched: "iphone-mirroring",
          status: { ...baseStatus, iphoneMirroringRunning: true, iphoneMirroringWindowFound: true },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      callOrder.push("stream-ticket");
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "launched-ios-ticket",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=launched-ios-ticket",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=launched-ios-ticket",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(IPhoneMirrorWindow, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  // Not running yet -> stays on minimal Apple Continuity standby (does NOT auto-connect)
  assert.equal(MockWebSocket.instances.length, 0);
  assert.ok(dom.document.querySelector(".os-iphone-standby"));

  // Single primary click automatically launches iPhone Mirroring.app THEN requests stream-ticket & connects WS
  await flush(() => findButton("连接 iPhone 镜像").click());
  assert.deepEqual(callOrder, ["status", "launch", "stream-ticket"]);
  assert.equal(MockWebSocket.instances.length, 1);
  assert.ok(dom.document.querySelector("canvas.os-iphone-canvas"));
});

test("Regression (P1 #1): closing mirror window mid-ticket, mid-picker, or mid-USB-prompt cancels WS open and stops late MediaStream tracks", async () => {
  installMockWebCodecs({ width: 588, height: 1298 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  let resolveTicket!: (res: Response) => void;
  let resolveDisplay!: (stream: MediaStream) => void;
  let resolveUsb!: (stream: MediaStream) => void;

  const baseStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: false,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: null,
    },
    android: {
      adbInstalled: false,
      scrcpyInstalled: false,
      scrcpyVersion: null,
      scrcpyServerPath: null,
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(baseStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/launch")) {
      return new Response(JSON.stringify({ ok: true, launched: "iphone-mirroring" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      return new Promise<Response>((resolve) => {
        resolveTicket = resolve;
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const pickerStream = createFakeMediaStream();
  const usbStream = createFakeMediaStream();
  Object.defineProperty(dom.navigator, "mediaDevices", {
    configurable: true,
    value: {
      enumerateDevices: async () => [{ kind: "videoinput", deviceId: "ios-usb-late", label: "iPhone USB" }],
      getDisplayMedia: () =>
        new Promise<MediaStream>((resolve) => {
          resolveDisplay = resolve;
        }),
      getUserMedia: () =>
        new Promise<MediaStream>((resolve) => {
          resolveUsb = resolve;
        }),
      addEventListener() {},
      removeEventListener() {},
    },
  });

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  const renderMirror = (open: boolean) =>
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(IPhoneMirrorWindow, {
          open,
          onClose() {},
          onNavigate() {},
        }),
      ),
    );

  // 1. Start iOS connect (blocks on in-flight stream-ticket), close window BEFORE ticket resolves -> zero WebSockets opened!
  await flush(() => renderMirror(true));
  await flush(() => findButton("连接 iPhone 镜像").click());
  assert.ok(resolveTicket, "stream-ticket promise should be in-flight");
  await flush(() => renderMirror(false));
  await flush(() =>
    resolveTicket(
      new Response(
        JSON.stringify({
          ok: true,
          ticket: "late-ticket",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=late-ticket",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=late-ticket",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ),
  );
  assert.equal(MockWebSocket.instances.length, 0, "Closing mid-ticket must never open a background WebSocket");

  // 2. Reopen, click browser window picker fallback, close BEFORE getDisplayMedia resolves -> tracks stopped immediately!
  await flush(() => renderMirror(true));
  await flush(() => findButton("浏览器选窗兜底").click());
  assert.ok(resolveDisplay, "getDisplayMedia promise should be in-flight");
  await flush(() => renderMirror(false));
  await flush(() => resolveDisplay(pickerStream.stream));
  assert.equal(
    (pickerStream.stream.getTracks()[0] as unknown as { stopped: boolean }).stopped,
    true,
    "Late-resolved getDisplayMedia tracks must be stopped immediately after close",
  );

  // 3. Reopen, switch to USB tab, click Connect USB, close BEFORE getUserMedia resolves -> tracks stopped immediately!
  await flush(() => renderMirror(true));
  await flush(() => findButton("USB").click());
  await flush(() => findButton("连接 USB 画面").click());
  assert.ok(resolveUsb, "getUserMedia promise should be in-flight");
  await flush(() => renderMirror(false));
  await flush(() => resolveUsb(usbStream.stream));
  assert.equal(
    (usbStream.stream.getTracks()[0] as unknown as { stopped: boolean }).stopped,
    true,
    "Late-resolved getUserMedia tracks must be stopped immediately after close",
  );
});

test("Phase 17: STREAM_FLAG_LOSSLESS_PNG (4) draws 4:4:4 RGB sharpen frame at native pixels and drops stale async PNG when newer H.264 frame arrives", async () => {
  assert.equal(STREAM_FLAG_LOSSLESS_PNG, 4);

  const PNG_MAGIC_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const parsedPng = parseBinaryStreamPacket(buildBinaryPacket(STREAM_FLAG_LOSSLESS_PNG, 420, PNG_MAGIC_BYTES));
  assert.ok(parsedPng);
  assert.equal(parsedPng.flags, 4);
  assert.equal(parsedPng.isLosslessPng, true);
  assert.equal(parsedPng.isKeyframe, false);
  assert.equal(parsedPng.isConfig, false);
  assert.equal(parsedPng.ptsMs, 420);
  assert.deepEqual(parsedPng.payload, PNG_MAGIC_BYTES);

  const mockWc = installMockWebCodecs({ width: 588, height: 1298 });
  const canvas = dom.document.createElement("canvas");
  const drawCalls: Array<{
    source: unknown;
    w: number;
    h: number;
    smoothing: boolean | undefined;
    quality: string | undefined;
  }> = [];
  const ctxMock: {
    imageSmoothingEnabled?: boolean;
    imageSmoothingQuality?: string;
    drawImage: (source: unknown, _x: number, _y: number, w: number, h: number) => void;
  } = {
    drawImage(source, _x, _y, w, h) {
      drawCalls.push({
        source,
        w,
        h,
        smoothing: this.imageSmoothingEnabled,
        quality: this.imageSmoothingQuality,
      });
    },
  };
  Object.defineProperty(canvas, "getContext", {
    configurable: true,
    value: () => ctxMock,
  });

  // 1. Graceful fallback when createImageBitmap is unavailable in synthetic DOM
  const origCreateImageBitmap = globalThis.createImageBitmap;
  Reflect.deleteProperty(globalThis as Record<string, unknown>, "createImageBitmap");
  try {
    const noBitmapDecoder = new PhoneStreamDecoder({ canvas: canvas as unknown as HTMLCanvasElement });
    assert.equal(noBitmapDecoder.feedBinaryPacket(buildBinaryPacket(STREAM_FLAG_LOSSLESS_PNG, 10, PNG_MAGIC_BYTES)), false);
    assert.equal(noBitmapDecoder.getStats().losslessFrames, 0);
    noBitmapDecoder.destroy();
  } finally {
    if (origCreateImageBitmap) {
      globalThis.createImageBitmap = origCreateImageBitmap;
    }
  }

  // 2. Active PNG decoding: emits onFirstFrame & onFrameDimensions, draws with imageSmoothingEnabled = false, closes bitmap
  const pendingDecodes: Array<{
    blob: Blob;
    resolve: (bitmap: ImageBitmap) => void;
  }> = [];
  const firstFrames: Array<{ width: number; height: number }> = [];
  const dimEvents: Array<{ width: number; height: number }> = [];

  const decoder = new PhoneStreamDecoder({
    canvas: canvas as unknown as HTMLCanvasElement,
    onFirstFrame: (d) => firstFrames.push(d),
    onFrameDimensions: (d) => dimEvents.push(d),
    createImageBitmapFn: (blob) =>
      new Promise<ImageBitmap>((resolve) => {
        pendingDecodes.push({ blob, resolve });
      }),
  });

  // First packet is a lossless PNG sharpen frame
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(STREAM_FLAG_LOSSLESS_PNG, 100, PNG_MAGIC_BYTES)), true);
  assert.equal(pendingDecodes.length, 1);
  assert.equal(pendingDecodes[0]!.blob.type, "image/png");
  assert.equal(pendingDecodes[0]!.blob.size, PNG_MAGIC_BYTES.byteLength);

  let png1Closed = false;
  const pngBitmap1 = {
    kind: "png-1",
    width: 588,
    height: 1298,
    close() {
      png1Closed = true;
    },
  } as unknown as ImageBitmap;

  pendingDecodes[0]!.resolve(pngBitmap1);
  await nextTurn();
  await nextTurn();

  assert.equal(png1Closed, true, "Accepted PNG ImageBitmap must be closed in finally");
  assert.equal(canvas.width, 588);
  assert.equal(canvas.height, 1298);
  assert.equal(drawCalls.length, 1);
  assert.equal(drawCalls[0]!.source, pngBitmap1);
  assert.equal(drawCalls[0]!.smoothing, false, "Lossless 4:4:4 PNG draw must disable smoothing for bit-exact pixels");
  assert.equal(decoder.getStats().decodedFrames, 1);
  assert.equal(decoder.getStats().losslessFrames, 1);
  assert.deepEqual(firstFrames, [{ width: 588, height: 1298 }]);
  assert.deepEqual(dimEvents, [{ width: 588, height: 1298 }]);

  // 3. Race protection: start async PNG #2, then a newer H.264 IDR frame decodes BEFORE PNG #2 resolves!
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(STREAM_FLAG_LOSSLESS_PNG, 150, PNG_MAGIC_BYTES)), true);
  assert.equal(pendingDecodes.length, 2);

  // Newer 60fps H.264 keyframe arrives and decodes immediately
  assert.equal(
    decoder.feedBinaryPacket(buildBinaryPacket(STREAM_FLAG_KEYFRAME | STREAM_FLAG_CONFIG, 166, concat(SPS_MAIN_31, PPS_NAL, IDR_NAL))),
    true,
  );
  assert.equal(mockWc.decodedChunks.length, 1);
  assert.equal(drawCalls.length, 2);
  assert.equal(drawCalls[1]!.smoothing, true, "H.264 VideoFrame draw must enable high-quality smoothing");
  assert.equal(drawCalls[1]!.quality, "high");
  assert.equal(decoder.getStats().decodedFrames, 2);
  assert.equal(decoder.getStats().losslessFrames, 1);

  // Now the stale PNG #2 resolves late — must NOT overwrite the newer H.264 frame, and MUST still close bitmap!
  let stalePngClosed = false;
  const staleBitmap = {
    kind: "png-stale",
    width: 588,
    height: 1298,
    close() {
      stalePngClosed = true;
    },
  } as unknown as ImageBitmap;

  pendingDecodes[1]!.resolve(staleBitmap);
  await nextTurn();
  await nextTurn();

  assert.equal(stalePngClosed, true, "Discarded stale PNG ImageBitmap must still be closed in finally");
  assert.equal(drawCalls.length, 2, "Stale async PNG must NEVER overwrite a newer H.264 motion frame");
  assert.equal(decoder.getStats().decodedFrames, 2);
  assert.equal(decoder.getStats().losslessFrames, 1);

  // 4. Subsequent settled PNG #3 (with no newer H.264 frame arriving) draws cleanly!
  assert.equal(decoder.feedBinaryPacket(buildBinaryPacket(STREAM_FLAG_LOSSLESS_PNG, 350, PNG_MAGIC_BYTES)), true);
  assert.equal(pendingDecodes.length, 3);
  let png3Closed = false;
  const pngBitmap3 = {
    kind: "png-3",
    width: 588,
    height: 1298,
    close() {
      png3Closed = true;
    },
  } as unknown as ImageBitmap;

  pendingDecodes[2]!.resolve(pngBitmap3);
  await nextTurn();
  await nextTurn();

  assert.equal(png3Closed, true);
  assert.equal(drawCalls.length, 3);
  assert.equal(drawCalls[2]!.source, pngBitmap3);
  assert.equal(drawCalls[2]!.smoothing, false);
  assert.equal(decoder.getStats().decodedFrames, 3);
  assert.equal(decoder.getStats().losslessFrames, 2);

  decoder.destroy();
});

test("Phase 17: ios-continuity single-bezel data-live-source, exact 1:1 Retina sizing (windowWidth/windowHeight + DPR fallback), maxDim 2160, and 单窗 hide-native action", async () => {
  installMockWebCodecs({ width: 588, height: 1298 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const fetchCalls: Array<{ url: string; method: string; body?: unknown; auth?: string | null }> = [];
  const hostStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: true,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: { width: 294, height: 649 },
    },
    android: {
      adbInstalled: true,
      scrcpyInstalled: true,
      scrcpyVersion: "4.1",
      scrcpyServerPath: "/opt/homebrew/share/scrcpy/scrcpy-server",
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const headers = new Headers(init?.headers);
    fetchCalls.push({ url, method: init?.method ?? "GET", body, auth: headers.get("Authorization") });

    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(hostStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "retina-ios-ticket",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=retina-ios-ticket",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=retina-ios-ticket",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/hide-native")) {
      return new Response(JSON.stringify({ ok: true, activatedApp: "Antigravity" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/show-native")) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  const origDprDescriptor = Object.getOwnPropertyDescriptor(dom, "devicePixelRatio");
  Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage() {} }),
  });
  Object.defineProperty(dom, "devicePixelRatio", {
    configurable: true,
    value: 2,
  });

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    await flush(() =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(IPhoneMirrorWindow, {
            open: true,
            onClose() {},
            onNavigate() {},
          }),
        ),
      ),
    );

    // 1. Stream ticket requests maxDim: 2160 for exact 1:1 Retina ScreenCaptureKit capture
    const ticketCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/agent/device-mirror/stream-ticket"));
    assert.ok(ticketCall);
    assert.equal((ticketCall.body as { maxDim: number }).maxDim, 2160);

    const ws = MockWebSocket.instances[0]!;
    assert.ok(ws);

    const mirrorEl = dom.document.querySelector<HTMLElement>(".os-iphone-mirror")!;
    Object.defineProperty(mirrorEl, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(920, 16, 294, 649),
    });

    // Direct check of computeMirrorScreenAnchor (empty synthetic vs valid screen rect)
    const emptyEl = dom.document.createElement("div");
    assert.equal(computeMirrorScreenAnchor(emptyEl as unknown as HTMLElement), null);
    assert.deepEqual(computeMirrorScreenAnchor(mirrorEl), {
      screenX: 920,
      screenY: 16,
      width: 294,
      height: 649,
    });

    // 2. Meta with explicit windowWidth × windowHeight (294 × 649) -> exact 1:1 CSS size, single-bezel,
    //    AND Phase 18 auto single-window sync (setSingleWindow(true) + syncAnchor + hide-native with parkX/parkY)!
    const portraitMeta = {
      type: "meta",
      deviceType: "ios-continuity",
      deviceName: "iPhone 16 Pro",
      width: 588,
      height: 1298,
      windowWidth: 294,
      windowHeight: 649,
      codec: "h264",
      fps: 60,
      remoteControlSupported: true,
    };
    await flush(() => {
      ws.emitOpen();
      ws.emitJson(portraitMeta);
      ws.emitBinary(buildBinaryPacket(STREAM_FLAG_KEYFRAME | STREAM_FLAG_CONFIG, 16, concat(SPS_MAIN_31, PPS_NAL, IDR_NAL)));
    });

    assert.equal(mirrorEl.dataset.liveSource, "ios-continuity");
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-width"), "294px");
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-height"), "649px");

    const initialSent = ws.parsedSent();
    assert.ok(
      initialSent.some((m) => m.type === "setSingleWindow" && m.enabled === true),
      "Must send setSingleWindow(true) automatically on ws-ios connect",
    );
    assert.ok(
      initialSent.some(
        (m) =>
          m.type === "syncAnchor" &&
          m.screenX === 920 &&
          m.screenY === 16 &&
          m.width === 294 &&
          m.height === 649,
      ),
      "Must send syncAnchor automatically on ws-ios connect",
    );

    const autoHideCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/agent/device-mirror/hide-native"));
    assert.ok(autoHideCall, "Must auto-invoke POST /api/v1/agent/device-mirror/hide-native on ws-ios connect");
    assert.deepEqual(autoHideCall.body, { parkX: 920, parkY: 16 });
    assert.match(autoHideCall.auth ?? "", /^Bearer\s+/);

    await act(async () => { await delay(30); });
    const anchorsBeforeDuplicates = ws.parsedSent().filter(m => m.type === "syncAnchor").length;
    await act(async () => {
      ws.emitJson(portraitMeta);
      ws.emitJson(portraitMeta);
      await delay(30);
    });
    assert.equal(ws.parsedSent().filter(m => m.type === "syncAnchor").length, anchorsBeforeDuplicates,
      "duplicate stream headers must not resend unchanged native window geometry");

    // 3. Fallback sizing when meta omits windowWidth/windowHeight -> divides frameDims (588×1298) by DPR (2) = 294×649
    await flush(() => {
      ws.emitJson({
        type: "meta",
        deviceType: "ios-continuity",
        deviceName: "iPhone 16 Pro",
        width: 588,
        height: 1298,
        codec: "h264",
        fps: 60,
        remoteControlSupported: true,
      });
    });
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-width"), "294px");
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-height"), "649px");

    // 4. 单窗 toggle button defaults to ON (aria-pressed="true"), toggles OFF -> show-native, and toggles ON -> hide-native
    const singleWinBtn = findButton("单窗");
    assert.equal(singleWinBtn.getAttribute("aria-pressed"), "true");

    await flush(() => singleWinBtn.click());
    assert.equal(singleWinBtn.getAttribute("aria-pressed"), "false");
    assert.equal(dom.localStorage.getItem("betterme.phoneMirror.singleWindow"), "false");
    assert.ok(ws.parsedSent().some((m) => m.type === "setSingleWindow" && m.enabled === false));
    assert.ok(
      fetchCalls.some((c) => c.url.endsWith("/api/v1/agent/device-mirror/show-native")),
      "Toggling 单窗 OFF must call POST /api/v1/agent/device-mirror/show-native",
    );
    assert.match(dom.document.querySelector(".os-iphone-status-pill")!.textContent!, /已恢复显示系统原生镜像窗口/);

    // Toggle 单窗 back ON -> sends setSingleWindow(true) + syncAnchor + POST /hide-native with parkX/parkY
    ws.sentText.length = 0;
    const prevHideCount = fetchCalls.filter((c) => c.url.endsWith("/api/v1/agent/device-mirror/hide-native")).length;
    await flush(() => singleWinBtn.click());
    assert.equal(singleWinBtn.getAttribute("aria-pressed"), "true");
    assert.equal(dom.localStorage.getItem("betterme.phoneMirror.singleWindow"), "true");
    assert.ok(ws.parsedSent().some((m) => m.type === "setSingleWindow" && m.enabled === true));
    assert.ok(ws.parsedSent().some((m) => m.type === "syncAnchor" && m.screenX === 920 && m.screenY === 16));
    assert.equal(
      fetchCalls.filter((c) => c.url.endsWith("/api/v1/agent/device-mirror/hide-native")).length,
      prevHideCount + 1,
    );
    assert.match(dom.document.querySelector(".os-iphone-status-pill")!.textContent!, /单窗模式已开启（仅保留当前镜像）/);

    // Changing scale preset schedules rAF syncAnchor so hidden native window stays aligned
    ws.sentText.length = 0;
    await flush(() => findButton("切换窗口尺寸").click());
    await act(async () => {
      await delay(25);
    });
    assert.ok(ws.parsedSent().some((m) => m.type === "syncAnchor"));

    // 5. Disconnecting clears data-live-source so standby restores crisp 3px obsidian bezel
    await flush(() => findButton("断开镜像连接").click());
    assert.equal(mirrorEl.dataset.liveSource, undefined);

    // 6. hideNativeMirrorWindow & showNativeMirrorWindow degrade silently if backend endpoint is unavailable
    const failedRes = await hideNativeMirrorWindow({ parkX: 900, parkY: 20 }, undefined, (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch);
    assert.equal(failedRes.ok, false);
    const failedLegacySigRes = await hideNativeMirrorWindow(undefined, (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch);
    assert.equal(failedLegacySigRes.ok, false);
    const failedShowRes = await showNativeMirrorWindow(undefined, (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch);
    assert.equal(failedShowRes.ok, false);
  } finally {
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
    if (origDprDescriptor) {
      Object.defineProperty(dom, "devicePixelRatio", origDprDescriptor);
    } else {
      Reflect.deleteProperty(dom as unknown as Record<string, unknown>, "devicePixelRatio");
    }
  }
});

test("Phase 19 Regression #1: missed pointerUp and window blur never trap pointer capture or emit phantom pointerMove(buttons: 1)", async () => {
  installMockWebCodecs({ width: 588, height: 1298 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const hostStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: true,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: { width: 294, height: 649 },
    },
    android: {
      adbInstalled: false,
      scrcpyInstalled: false,
      scrcpyVersion: null,
      scrcpyServerPath: null,
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(hostStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "p19-no-phantom-drag",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=p19-no-phantom-drag",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=p19-no-phantom-drag",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/hide-native")) {
      return new Response(JSON.stringify({ ok: true, activatedApp: "Antigravity" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage() {} }),
  });

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    await flush(() =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(IPhoneMirrorWindow, {
            open: true,
            onClose() {},
            onNavigate() {},
          }),
        ),
      ),
    );

    const ws = MockWebSocket.instances[0]!;
    await flush(() => {
      ws.emitOpen();
      ws.emitJson({
        type: "meta",
        deviceType: "ios-continuity",
        deviceName: "iPhone 16 Pro",
        width: 588,
        height: 1298,
        windowWidth: 294,
        windowHeight: 649,
        codec: "h264",
        fps: 60,
        remoteControlSupported: true,
      });
      ws.emitBinary(buildBinaryPacket(STREAM_FLAG_KEYFRAME | STREAM_FLAG_CONFIG, 16, concat(SPS_MAIN_31, PPS_NAL, IDR_NAL)));
    });

    const surface = dom.document.querySelector<HTMLElement>(".os-iphone-remote-surface")!;
    const stageEl = dom.document.querySelector<HTMLElement>(".os-iphone-live-stage")!;
    Object.defineProperty(stageEl, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(900, 40, 294, 649),
    });

    let pointerCaptureCalls = 0;
    surface.setPointerCapture = () => {
      pointerCaptureCalls += 1;
    };

    ws.sentText.length = 0;

    // 1. User clicks mirror -> Continuity takes OS focus so browser NEVER receives pointerUp.
    //    Single-window ws-ios mode must NOT call setPointerCapture!
    await flush(() => {
      surface.dispatchEvent(
        new dom.PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 7,
          button: 0,
          buttons: 1,
          clientX: 900 + 147,
          clientY: 40 + 320,
        }),
      );
    });
    assert.equal(pointerCaptureCalls, 0, "Single-window ws-ios mode must not trap browser pointer capture");
    assert.equal(ws.parsedSent().filter((m) => m.type === "pointerDown").length, 1);

    // 2. Focus returns to BetterMe; user moves mouse back over mirror with buttons: 0 (no pointerUp ever arrived!).
    //    Must immediately reset remotePointerDownRef and emit ZERO pointerMove messages!
    ws.sentText.length = 0;
    await flush(() => {
      surface.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 7,
          buttons: 0,
          clientX: 900 + 120,
          clientY: 40 + 260,
        }),
      );
      surface.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 7,
          buttons: 0,
          clientX: 900 + 135,
          clientY: 40 + 240,
        }),
      );
    });
    await act(async () => {
      await delay(30);
    });
    assert.equal(
      ws.parsedSent().filter((m) => m.type === "pointerMove").length,
      0,
      "Hovering with buttons === 0 after missed pointerUp must send ZERO phantom pointerMove messages",
    );

    // 3. Even if pointerDown fires and window immediately blurs (OS focus handoff to iPhone Mirroring),
    //    remotePointerDownRef is cleared immediately so subsequent stray pointerMoves never drag!
    await flush(() => {
      surface.dispatchEvent(
        new dom.PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 8,
          button: 0,
          buttons: 1,
          clientX: 900 + 147,
          clientY: 40 + 300,
        }),
      );
      dom.dispatchEvent(new dom.Event("blur"));
    });
    ws.sentText.length = 0;
    await flush(() => {
      surface.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 8,
          buttons: 1,
          clientX: 900 + 147,
          clientY: 40 + 180,
        }),
      );
      surface.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 8,
          buttons: 0,
          clientX: 900 + 147,
          clientY: 40 + 160,
        }),
      );
    });
    await act(async () => {
      await delay(30);
    });
    assert.equal(
      ws.parsedSent().filter((m) => m.type === "pointerMove").length,
      0,
      "Window blur must clear stuck pointer state so zero phantom drags fire",
    );
  } finally {
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
  }
});

test("Phase 19 Regression #2: Antigravity IDE multi-pane split-view anchor calibration and hidden-tab sync guard", async () => {
  installMockWebCodecs({ width: 588, height: 1298 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const fetchCalls: Array<{ url: string; method: string; body?: unknown }> = [];
  const hostStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: true,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: { width: 294, height: 649 },
    },
    android: {
      adbInstalled: false,
      scrcpyInstalled: false,
      scrcpyVersion: null,
      scrcpyServerPath: null,
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    fetchCalls.push({ url, method: init?.method ?? "GET", body });

    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(hostStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "p19-ide-anchor",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=p19-ide-anchor",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=p19-ide-anchor",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/hide-native")) {
      return new Response(JSON.stringify({ ok: true, activatedApp: "Antigravity" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  const origOuterWidth = Object.getOwnPropertyDescriptor(dom, "outerWidth");
  const origInnerWidth = Object.getOwnPropertyDescriptor(dom, "innerWidth");
  const origScreenX = Object.getOwnPropertyDescriptor(dom, "screenX");
  const origScreenY = Object.getOwnPropertyDescriptor(dom, "screenY");
  const origVisibility = Object.getOwnPropertyDescriptor(dom.document, "visibilityState");

  // Simulate Antigravity IDE with a 680px left editor/chat split pane (`outerWidth - innerWidth = 680 > 80`)
  Object.defineProperty(dom, "outerWidth", { configurable: true, value: 1720 });
  Object.defineProperty(dom, "innerWidth", { configurable: true, value: 1040 });
  Object.defineProperty(dom, "screenX", { configurable: true, value: 40 });
  Object.defineProperty(dom, "screenY", { configurable: true, value: -1020 });
  Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage() {} }),
  });

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    await flush(() =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(IPhoneMirrorWindow, {
            open: true,
            onClose() {},
            onNavigate() {},
          }),
        ),
      ),
    );

    const ws = MockWebSocket.instances[0]!;
    const mirrorEl = dom.document.querySelector<HTMLElement>(".os-iphone-mirror")!;
    Object.defineProperty(mirrorEl, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(710, 18, 294, 649),
    });

    // Direct helper check: uncalibrated multi-pane IDE window returns null instead of bogus window.screenX + rect.left (750)
    assert.equal(computeMirrorScreenAnchor(mirrorEl, null), null);
    assert.deepEqual(computeMirrorScreenAnchor(mirrorEl, { dx: 720, dy: -940 }), {
      screenX: 1430,
      screenY: -922,
      width: 294,
      height: 649,
    });

    // 1. Initial connect before any pointer hover: must call hide-native WITHOUT bogus parkX/parkY, and send ZERO bogus syncAnchor!
    await flush(() => {
      ws.emitOpen();
      ws.emitJson({
        type: "meta",
        deviceType: "ios-continuity",
        deviceName: "iPhone 16 Pro",
        width: 588,
        height: 1298,
        windowWidth: 294,
        windowHeight: 649,
        codec: "h264",
        fps: 60,
        remoteControlSupported: true,
      });
      ws.emitBinary(buildBinaryPacket(STREAM_FLAG_KEYFRAME | STREAM_FLAG_CONFIG, 16, concat(SPS_MAIN_31, PPS_NAL, IDR_NAL)));
    });
    await act(async () => {
      await delay(25);
    });

    const hideCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/agent/device-mirror/hide-native"));
    assert.ok(hideCall, "Must still tuck iPhone Mirroring behind host window on connect");
    assert.deepEqual(hideCall.body, {}, "Must NOT pass bogus parkX/parkY when multi-pane IDE offset is uncalibrated");
    assert.equal(
      ws.parsedSent().filter((m) => m.type === "syncAnchor").length,
      0,
      "Must NOT send bogus syncAnchor before pointer calibration in wide multi-pane IDE",
    );

    // 2. First pointer hover on mirror shell calibrates exact OS Quartz viewport offset:
    //    screenX = 1520, clientX = 800 => dx = 720 => anchor.screenX = 720 + 710 = 1430
    //    screenY = -740, clientY = 200 => dy = -940 => anchor.screenY = -940 + 18 = -922
    await flush(() => {
      mirrorEl.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          buttons: 0,
          clientX: 800,
          clientY: 200,
          screenX: 1520,
          screenY: -740,
        }),
      );
    });

    const calibratedAnchors = ws.parsedSent().filter((m) => m.type === "syncAnchor");
    assert.equal(calibratedAnchors.length, 1, "First pointer calibration must immediately sync exact anchor once");
    assert.deepEqual(calibratedAnchors[0], {
      type: "syncAnchor",
      screenX: 1430,
      screenY: -922,
      width: 294,
      height: 649,
    });

    // Subsequent sub-6px pointer jitter does NOT spam syncAnchor
    ws.sentText.length = 0;
    await flush(() => {
      mirrorEl.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          buttons: 0,
          clientX: 805,
          clientY: 204,
          screenX: 1525,
          screenY: -736,
        }),
      );
    });
    assert.equal(ws.parsedSent().filter((m) => m.type === "syncAnchor").length, 0);

    // 3. Hidden background tab must NOT send syncAnchor on resize, then syncs cleanly once visible again
    Object.defineProperty(dom.document, "visibilityState", { configurable: true, value: "hidden" });
    ws.sentText.length = 0;
    await flush(() => {
      dom.dispatchEvent(new dom.Event("resize"));
    });
    await act(async () => {
      await delay(25);
    });
    assert.equal(
      ws.parsedSent().filter((m) => m.type === "syncAnchor").length,
      0,
      "Hidden background tab must never steal iPhone Mirroring anchor position",
    );

    Object.defineProperty(dom.document, "visibilityState", { configurable: true, value: "visible" });
    await flush(() => {
      dom.document.dispatchEvent(new dom.Event("visibilitychange"));
    });
    await act(async () => {
      await delay(25);
    });
    assert.equal(ws.parsedSent().filter((m) => m.type === "syncAnchor" && m.screenX === 1430).length, 1);
  } finally {
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
    const restoreProp = (target: object, key: string, desc: PropertyDescriptor | undefined) => {
      if (desc) Object.defineProperty(target, key, desc);
      else Reflect.deleteProperty(target as Record<string, unknown>, key);
    };
    restoreProp(dom, "outerWidth", origOuterWidth);
    restoreProp(dom, "innerWidth", origInnerWidth);
    restoreProp(dom, "screenX", origScreenX);
    restoreProp(dom, "screenY", origScreenY);
    restoreProp(dom.document, "visibilityState", origVisibility);
  }
});

test("Phase 20: non-passive native wheel listener normalizes deltaMode (pixel/line/page), calls preventDefault + stopPropagation, cleans up on toggle/disconnect, and mounts 采集 wing only on demand", async () => {
  // Direct unit check of deltaMode normalization + WS tap/swipe client messages
  assert.deepEqual(normalizeMirrorWheelDelta(0, 120, 0), { deltaX: 0, deltaY: 120 });
  assert.deepEqual(normalizeMirrorWheelDelta(-2, 3, 1), { deltaX: -48, deltaY: 72 });
  assert.deepEqual(normalizeMirrorWheelDelta(0, 1.5, 2), { deltaX: 0, deltaY: 360 });

  installMockWebCodecs({ width: 588, height: 1298 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const hostStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: true,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: { width: 294, height: 649 },
    },
    android: {
      adbInstalled: false,
      scrcpyInstalled: false,
      scrcpyVersion: null,
      scrcpyServerPath: null,
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(hostStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "p20-wheel-ticket",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=p20-wheel-ticket",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=p20-wheel-ticket",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/hide-native")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/phone-use/status") {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          opencvVersion: "5.0.0",
          ready: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  const origAddEventListener = dom.HTMLElement.prototype.addEventListener;
  const origRemoveEventListener = dom.HTMLElement.prototype.removeEventListener;

  const wheelRegistrations: Array<{ options: unknown }> = [];
  let wheelRemovals = 0;

  dom.HTMLElement.prototype.addEventListener = function (
    this: unknown,
    type: string,
    listener: Parameters<typeof origAddEventListener>[1],
    options?: Parameters<typeof origAddEventListener>[2],
  ) {
    if (type === "wheel" && (this as unknown as HTMLElement).classList?.contains("os-iphone-remote-surface")) {
      wheelRegistrations.push({ options });
    }
    return origAddEventListener.call(this as typeof dom.HTMLElement.prototype, type, listener, options);
  } as unknown as typeof origAddEventListener;
  dom.HTMLElement.prototype.removeEventListener = function (
    this: unknown,
    type: string,
    listener: Parameters<typeof origRemoveEventListener>[1],
    _options?: Parameters<typeof origRemoveEventListener>[2],
  ) {
    if (type === "wheel" && (this as unknown as HTMLElement).classList?.contains("os-iphone-remote-surface")) {
      wheelRemovals += 1;
    }
    return origRemoveEventListener.call(this as typeof dom.HTMLElement.prototype, type, listener);
  } as unknown as typeof origRemoveEventListener;

  Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage() {} }),
  });

  try {
    // Verify tap & swipe serialization on PhoneMirrorWsSession
    const standaloneSession = new PhoneMirrorWsSession("ws://127.0.0.1:5179/test", {
      WebSocketCtor: MockWebSocket as unknown as typeof WebSocket,
    });
    const standaloneWs = MockWebSocket.instances.pop()!;
    standaloneWs.emitOpen();
    assert.equal(standaloneSession.send({ type: "tap", nx: 0.4, ny: 0.6, button: "left" }), true);
    assert.equal(
      standaloneSession.send({ type: "swipe", fromX: 0.5, fromY: 0.75, toX: 0.5, toY: 0.25, durationMs: 320 }),
      true,
    );
    assert.equal(standaloneWs.parsedSent()[0]?.type, "tap");
    assert.equal(standaloneWs.parsedSent()[1]?.type, "swipe");
    standaloneSession.close();

    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    let parentBubbledWheelCount = 0;
    host.addEventListener("wheel", () => {
      parentBubbledWheelCount += 1;
    });

    await flush(() =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(IPhoneMirrorWindow, {
            open: true,
            onClose() {},
            onNavigate() {},
          }),
        ),
      ),
    );

    const ws = MockWebSocket.instances[0]!;
    await flush(() => {
      ws.emitOpen();
      ws.emitJson({
        type: "meta",
        deviceType: "ios-continuity",
        deviceName: "iPhone 16 Pro",
        width: 588,
        height: 1298,
        windowWidth: 294,
        windowHeight: 649,
        codec: "h264",
        fps: 60,
        remoteControlSupported: true,
      });
      ws.emitBinary(buildBinaryPacket(STREAM_FLAG_KEYFRAME | STREAM_FLAG_CONFIG, 16, concat(SPS_MAIN_31, PPS_NAL, IDR_NAL)));
    });

    // 1. Native wheel listener registered explicitly with { passive: false }
    assert.equal(wheelRegistrations.length, 1);
    assert.deepEqual(wheelRegistrations[0]?.options, { passive: false });

    const surface = dom.document.querySelector<HTMLElement>(".os-iphone-remote-surface")!;
    const stageEl = dom.document.querySelector<HTMLElement>(".os-iphone-live-stage")!;
    Object.defineProperty(stageEl, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(800, 40, 294, 649),
    });

    ws.sentText.length = 0;

    // 2. Dispatch DOM_DELTA_LINE (deltaMode: 1) and DOM_DELTA_PAGE (deltaMode: 2) wheel events
    const lineWheel = new dom.WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: 800 + 147,
      clientY: 40 + 324,
      deltaX: 0,
      deltaY: 3,
      deltaMode: 1,
    } as never);
    const pageWheel = new dom.WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: 800 + 147,
      clientY: 40 + 324,
      deltaX: 0,
      deltaY: 1,
      deltaMode: 2,
    } as never);

    await flush(() => {
      surface.dispatchEvent(lineWheel);
      surface.dispatchEvent(pageWheel);
    });

    assert.equal(lineWheel.defaultPrevented, true, "Non-passive wheel handler must call preventDefault()");
    assert.equal(pageWheel.defaultPrevented, true);
    assert.equal(parentBubbledWheelCount, 0, "Wheel handler must call stopPropagation() so parent desktop never scrolls");

    const wheelMsgs = ws.parsedSent().filter((m) => m.type === "wheel");
    assert.equal(wheelMsgs.length, 2);
    assert.equal(wheelMsgs[0]?.deltaY, 72, "DOM_DELTA_LINE (3) must scale by 24 -> 72");
    assert.equal(wheelMsgs[1]?.deltaY, 240, "DOM_DELTA_PAGE (1) must scale by 240 -> 240");

    // 3. Collector button starts closed with ZERO visual/DOM wing mounted, toggles open & closed cleanly
    const collectBtn = findButton("采集");
    assert.equal(collectBtn.getAttribute("aria-pressed"), "false");
    assert.equal(dom.document.querySelector(".os-phone-collector-wing"), null);

    await flush(() => collectBtn.click());
    assert.equal(collectBtn.getAttribute("aria-pressed"), "true");
    assert.ok(dom.document.querySelector(".os-phone-collector-wing"), "PhoneUseCollectorDrawer wing must mount when 采集 is toggled on");

    // 4. Toggling F8 remote OFF cleans up native wheel listener; disconnecting also closes collector wing
    await flush(() => dom.dispatchEvent(new dom.Event(IPHONE_TOGGLE_REMOTE_EVENT)));
    assert.equal(wheelRemovals, 1, "Remote toggle OFF must remove native wheel listener");

    await flush(() => findButton("断开镜像连接").click());
    assert.equal(dom.document.querySelector(".os-phone-collector-wing"), null, "Disconnecting mirror must close collector wing");
  } finally {
    dom.HTMLElement.prototype.addEventListener = origAddEventListener;
    dom.HTMLElement.prototype.removeEventListener = origRemoveEventListener;
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
  }
});

test("Smoothness & anti-misoperation regression: isolates pointer/drag/wheel events from parent layout, guards topbar hover-intent during active touch, and updates --mirror-dx/--mirror-dy synchronously during drag", async () => {
  installMockWebCodecs({ width: 588, height: 1298 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const hostStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: true,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: { width: 294, height: 649 },
    },
    android: {
      adbInstalled: false,
      scrcpyInstalled: false,
      scrcpyVersion: null,
      scrcpyServerPath: null,
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(hostStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "smooth-isolation-ticket",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=smooth-isolation-ticket",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=smooth-isolation-ticket",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/hide-native")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ drawImage() {} }),
  });

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    let leakedPointerDown = 0;
    let leakedMouseDown = 0;
    let leakedDragStart = 0;
    let leakedDoubleClick = 0;
    let leakedWheel = 0;
    host.addEventListener("wheel", () => {
      leakedWheel += 1;
    });

    await flush(() =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(
            "div",
            {
              className: "mock-desktop-shell-parent",
              onPointerDown() {
                leakedPointerDown += 1;
              },
              onMouseDown() {
                leakedMouseDown += 1;
              },
              onDragStart() {
                leakedDragStart += 1;
              },
              onDoubleClick() {
                leakedDoubleClick += 1;
              },
            },
            h(IPhoneMirrorWindow, {
              open: true,
              onClose() {},
              onNavigate() {},
            }),
          ),
        ),
      ),
    );

    const ws = MockWebSocket.instances[0]!;
    await flush(() => {
      ws.emitOpen();
      ws.emitJson({
        type: "meta",
        deviceType: "ios-continuity",
        deviceName: "iPhone 16 Pro",
        width: 588,
        height: 1298,
        windowWidth: 294,
        windowHeight: 649,
        codec: "h264",
        fps: 60,
        remoteControlSupported: true,
      });
      ws.emitBinary(buildBinaryPacket(STREAM_FLAG_KEYFRAME | STREAM_FLAG_CONFIG, 16, concat(SPS_MAIN_31, PPS_NAL, IDR_NAL)));
    });

    const mirrorEl = dom.document.querySelector<HTMLElement>(".os-iphone-mirror")!;
    const topZoneEl = dom.document.querySelector<HTMLElement>(".os-iphone-top-zone")!;
    const topbarEl = dom.document.querySelector<HTMLElement>(".os-iphone-topbar")!;
    const surface = dom.document.querySelector<HTMLElement>(".os-iphone-remote-surface")!;
    Object.defineProperty(mirrorEl, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(800, 40, 294, 649),
    });

    // 1. Swiping into the top 10px while remote pointer is pressed NEVER pops open `.os-iphone-topbar`
    await flush(() => {
      surface.dispatchEvent(
        new dom.PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 3,
          button: 0,
          buttons: 1,
          clientX: 800 + 120,
          clientY: 40 + 240,
        }),
      );
      mirrorEl.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 3,
          buttons: 1,
          clientX: 800 + 120,
          clientY: 40 + 8,
        }),
      );
    });
    assert.equal(mirrorEl.getAttribute("data-touching"), "true");
    assert.equal(topZoneEl.getAttribute("data-revealed"), null, "Active phone swipe must never pop open floating titlebar");

    await flush(() => {
      surface.dispatchEvent(
        new dom.PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 3,
          button: 0,
          buttons: 0,
          clientX: 800 + 120,
          clientY: 40 + 8,
        }),
      );
    });
    assert.equal(mirrorEl.getAttribute("data-touching"), null);

    // 2. Direct zero-delay drag on `.os-iphone-top-zone` (even BEFORE any hover reveal!) moves the mirror immediately,
    //    AND hovering top rim with buttons === 0 reveals `.os-iphone-topbar` immediately with zero lag
    await flush(() => {
      topZoneEl.dispatchEvent(
        new dom.PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 4,
          button: 0,
          buttons: 1,
          clientX: 900,
          clientY: 50,
        }),
      );
      topZoneEl.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 4,
          buttons: 1,
          clientX: 840,
          clientY: 75,
        }),
      );
    });
    assert.equal(mirrorEl.getAttribute("data-dragging"), "true");
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-dx"), "-60px");
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-dy"), "25px");

    await flush(() => {
      topZoneEl.dispatchEvent(
        new dom.PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 4,
          button: 0,
          buttons: 0,
          clientX: 840,
          clientY: 75,
        }),
      );
    });
    assert.equal(mirrorEl.getAttribute("data-dragging"), null);
    assert.equal(mirrorEl.dataset.userPlaced, "true");
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-dx"), "-60px");
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-dy"), "25px");

    // 3. Hovering top rim with buttons === 0 reveals `.os-iphone-topbar` immediately, and dragging a second time starts from (-60, 25) cleanly
    await flush(() => {
      mirrorEl.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 5,
          buttons: 0,
          clientX: 800 + 120,
          clientY: 40 + 12,
        }),
      );
    });
    assert.equal(topZoneEl.getAttribute("data-revealed"), "true", "Hovering top rim with buttons === 0 reveals floating titlebar immediately");

    await flush(() => {
      topbarEl.dispatchEvent(
        new dom.PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 5,
          button: 0,
          buttons: 1,
          clientX: 840,
          clientY: 55,
        }),
      );
      topbarEl.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 5,
          buttons: 1,
          clientX: 820,
          clientY: 65,
        }),
      );
    });
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-dx"), "-80px");
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-dy"), "35px");
    await flush(() => {
      topbarEl.dispatchEvent(
        new dom.PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 5,
          button: 0,
          buttons: 0,
          clientX: 820,
          clientY: 65,
        }),
      );
    });

    // 3b. Opening `采集` wing allows coupled dragging from `.os-phone-collector-title-row` AND preserves native wheel scroll inside collector wing
    await flush(() => findButton("采集").click());
    const collectorWing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
    const collectorTitleRow = dom.document.querySelector<HTMLElement>(".os-phone-collector-title-row")!;
    assert.ok(collectorWing && collectorTitleRow);
    assert.equal(collectorTitleRow.getAttribute("data-draggable"), "true");

    await flush(() => {
      collectorTitleRow.dispatchEvent(
        new dom.PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: 6,
          button: 0,
          buttons: 1,
          clientX: 600,
          clientY: 60,
        }),
      );
      collectorTitleRow.dispatchEvent(
        new dom.PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerId: 6,
          buttons: 1,
          clientX: 630,
          clientY: 80,
        }),
      );
    });
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-dx"), "-50px");
    assert.equal(mirrorEl.style.getPropertyValue("--mirror-dy"), "55px");
    await flush(() => {
      collectorTitleRow.dispatchEvent(
        new dom.PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          pointerId: 6,
          button: 0,
          buttons: 0,
          clientX: 630,
          clientY: 80,
        }),
      );
    });

    const collectorWheel = new dom.WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
    await flush(() => {
      collectorWing.dispatchEvent(collectorWheel);
    });
    assert.equal(
      collectorWheel.defaultPrevented,
      false,
      "Collector wing inner lists must preserve native browser wheel scrolling",
    );
    assert.equal(leakedWheel, 0, "Collector wing wheel must still not leak to parent workspace");

    // 4. Even when F8 remote control is paused, wheel/dragstart/mousedown/pointerdown on mirror NEVER leak to parent layout
    await flush(() => dom.dispatchEvent(new dom.Event(IPHONE_TOGGLE_REMOTE_EVENT)));
    const dragEvt = new dom.Event("dragstart", { bubbles: true, cancelable: true });
    const pausedWheel = new dom.WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 80 });
    await flush(() => {
      mirrorEl.dispatchEvent(new dom.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      mirrorEl.dispatchEvent(new dom.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      mirrorEl.dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
      mirrorEl.dispatchEvent(dragEvt);
      mirrorEl.dispatchEvent(pausedWheel);
    });
    assert.equal(dragEvt.defaultPrevented, true);
    assert.equal(pausedWheel.defaultPrevented, true);
    assert.equal(leakedPointerDown, 0, "Zero pointerdown events may leak out of mirror to DesktopWindow/DesktopShell");
    assert.equal(leakedMouseDown, 0, "Zero mousedown events may leak out of mirror");
    assert.equal(leakedDoubleClick, 0, "Zero dblclick events may leak out of mirror");
    assert.equal(leakedDragStart, 0, "Zero dragstart events may leak out of mirror");
    assert.equal(leakedWheel, 0, "Zero wheel events may leak out of mirror even when F8 remote is paused");
  } finally {
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
  }
});

test("P0 Regression: teardown/unmount restores hidden native iPhone Mirroring window, WS connect failure disposes VideoDecoder, and preferences isolate per ownerId", async () => {
  const mockWc = installMockWebCodecs({ width: 588, height: 1298 });
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const fetchCalls: string[] = [];
  const hostStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: true,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: true,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: { width: 294, height: 649 },
    },
    android: {
      adbInstalled: false,
      scrcpyInstalled: false,
      scrcpyVersion: null,
      scrcpyServerPath: null,
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    fetchCalls.push(url);
    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(hostStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "p0-restore-ticket",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=p0-restore-ticket",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=p0-restore-ticket",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/hide-native") || url.endsWith("/api/v1/agent/device-mirror/show-native")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const { activatePrincipal } = await import("../src/lib/identity");
  const ownerA = { id: "11111111-1111-4111-8111-111111111111", username: "alpha", displayName: "Alpha" };
  const ownerB = { id: "22222222-2222-4222-8222-222222222222", username: "beta", displayName: "Beta" };

  try {
    activatePrincipal(ownerA);
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    await flush(() =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(IPhoneMirrorWindow, {
            open: true,
            onClose() {},
            onNavigate() {},
          }),
        ),
      ),
    );

    const ws = MockWebSocket.instances[0]!;
    await flush(() => {
      ws.emitOpen();
      ws.emitJson({
        type: "meta",
        deviceType: "ios-continuity",
        deviceName: "iPhone 16 Pro",
        width: 588,
        height: 1298,
        windowWidth: 294,
        windowHeight: 649,
        codec: "h264",
        fps: 60,
        remoteControlSupported: true,
      });
    });

    assert.equal(fetchCalls.filter((u) => u.endsWith("/hide-native")).length, 1);
    assert.equal(fetchCalls.filter((u) => u.endsWith("/show-native")).length, 0);

    // Owner A changes scale to large
    await flush(() => findButton("切换窗口尺寸").click());
    assert.equal(
      dom.localStorage.getItem(`betterme.owner.v1:${ownerA.id}:betterme.phoneMirror.scalePreset`),
      "large",
    );

    // Switching to Owner B tears down active stream, calls show-native to restore hidden macOS window, and resets scale to Owner B default
    await flush(() => activatePrincipal(ownerB));
    assert.equal(fetchCalls.filter((u) => u.endsWith("/show-native")).length, 1, "Account switch / teardown must restore hidden native iPhone Mirroring window");
    assert.equal(dom.document.querySelector<HTMLElement>(".os-iphone-mirror")?.dataset.scale, "standard");

    // Now simulate WebSocket constructor throwing during connect -> PhoneStreamDecoder must still be destroyed in catch!
    const origDestroy = PhoneStreamDecoder.prototype.destroy;
    let decoderDestroyCalls = 0;
    PhoneStreamDecoder.prototype.destroy = function () {
      decoderDestroyCalls += 1;
      return origDestroy.call(this);
    };
    globalThis.WebSocket = class ThrowingWs {
      constructor() {
        throw new Error("ws_handshake_rejected");
      }
    } as unknown as typeof WebSocket;

    try {
      await flush(() => findButton("连接 iPhone 镜像").click());
      assert.equal(decoderDestroyCalls, 1, "Failed WebSocket handshake must destroy PhoneStreamDecoder in catch");
      assert.ok(dom.document.querySelector(".os-iphone-standby"));
      assert.ok(mockWc);
    } finally {
      PhoneStreamDecoder.prototype.destroy = origDestroy;
    }
  } finally {
    await flush(() => activatePrincipal(undefined));
  }
});

test("Standby mode exposes OpenCV / Apple Vision visual collector drawer directly before streaming", async () => {
  const hostStatus: HostDeviceMirrorStatus = {
    platform: "darwin",
    iphoneMirroringAppInstalled: true,
    iphoneMirroringRunning: true,
    iphoneMirroringWindowFound: true,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: false,
    usbIosDevices: [],
    permissions: { screenRecording: "granted", accessibility: "granted" },
    iosStreamEngine: {
      screenCaptureKitAvailable: true,
      helperBinaryReady: true,
      windowBounds: { width: 294, height: 649 },
    },
    android: {
      adbInstalled: false,
      scrcpyInstalled: false,
      scrcpyVersion: null,
      scrcpyServerPath: null,
      devices: [],
    },
    checkedAt: Date.now(),
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/device-mirror/status") {
      return new Response(JSON.stringify(hostStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (new URL(url, "http://localhost").pathname === "/api/v1/agent/phone-use/status") {
      return new Response(JSON.stringify({
        appleVisionAvailable: true,
        opencvAvailable: true,
        opencvVersion: "5.0.0",
        visionModelAvailable: false,
        visionModelName: null,
        discoveredApps: [],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        { initialPreferences: { locale: "zh", theme: "dark" } },
        h(IPhoneMirrorWindow, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const standbyBtn = [...dom.document.querySelectorAll("button")].find((el) =>
    el.textContent?.includes("视觉岗位采集 · OpenCV / OCR"),
  );
  assert.ok(standbyBtn, "standby iPhone Mirroring view must expose OpenCV / OCR collector button");
  assert.equal(dom.document.querySelector(".os-phone-collector-wing"), null);

  await flush(() => standbyBtn.click());
  const wing = dom.document.querySelector(".os-phone-collector-wing");
  assert.ok(wing, "clicking standby collector button must open PhoneUseCollectorDrawer");
  assert.match(wing.textContent ?? "", /视觉岗位采集 · phone-use/);
  assert.match(wing.textContent ?? "", /Apple Vision/);
  assert.match(wing.textContent ?? "", /OpenCV 5\.0/);

  await flush(() => standbyBtn.click());
  assert.equal(dom.document.querySelector(".os-phone-collector-wing"), null, "toggling standby button closes drawer");
});

test("resolveMirrorWebSocketUrl routes fallback loopback dev ports via same-origin Vite WS proxy while preserving direct 5173/prod URLs", async () => {
  const ticket = {
    wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=abc123",
    wsPath: "/api/v1/agent/device-mirror/stream?ticket=abc123",
  };
  assert.equal(
    resolveMirrorWebSocketUrl(ticket, { isDev: true, pageOrigin: "http://localhost:5173" }),
    ticket.wsUrl,
  );
  assert.equal(
    resolveMirrorWebSocketUrl(ticket, { isDev: true, pageOrigin: "http://127.0.0.1:5173" }),
    ticket.wsUrl,
  );
  assert.equal(
    resolveMirrorWebSocketUrl(ticket, { isDev: true, pageOrigin: "http://localhost:5174" }),
    "ws://localhost:5174/api/v1/agent/device-mirror/stream?ticket=abc123",
  );
  assert.equal(
    resolveMirrorWebSocketUrl(ticket, { isDev: false, pageOrigin: "http://localhost:5174" }),
    ticket.wsUrl,
  );
  assert.equal(
    resolveMirrorWebSocketUrl(ticket, { isDev: true, pageOrigin: "https://example.invalid" }),
    ticket.wsUrl,
  );

  const viteConfigSrc = await readFile(new URL("../vite.config.ts", import.meta.url), "utf8");
  assert.match(viteConfigSrc, /ws:\s*true/);
  assert.match(viteConfigSrc, /proxy\.on\("proxyReqWs"/);
});
