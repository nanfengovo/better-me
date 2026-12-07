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
import type { DesktopPage } from "../src/components/desktop/DesktopDock";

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
  sessionStorage: dom.sessionStorage,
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

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { GLASS_TOAST_EVENT } = await import("../src/components/desktop/DesktopToastStack.tsx");
const { STREAM_FLAG_CONFIG, STREAM_FLAG_KEYFRAME } = await import("../src/services/phone-stream-decoder.ts");
const {
  describeHumanGateReason,
  describePhoneCollectPhase,
  describePhoneScreenState,
  discoverPhoneApps,
  launchPhoneApp,
  pressPhoneKey,
  searchPhoneJobs,
  swipePhoneScreen,
  tapPhoneScreen,
  toPhoneCapturedCardPayload,
  typePhoneText,
} = await import("../src/services/phone-use-client.ts");
const { IPhoneMirrorWindow } = await import("../src/components/desktop/IPhoneMirrorWindow.tsx");
const { PhoneUseCollectorDrawer } = await import("../src/components/desktop/PhoneUseCollectorDrawer.tsx");

let root: ReturnType<typeof createRoot> | undefined;

function buildBinaryPacket(flags: number, ptsMs: number, payload: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(5 + payload.byteLength);
  const view = new DataView(buf);
  view.setUint8(0, flags);
  view.setUint32(1, ptsMs >>> 0, false);
  new Uint8Array(buf, 5).set(payload);
  return buf;
}

const SPS_MAIN_31 = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x4d, 0x40, 0x1f, 0xe8, 0x80]);
const PPS_NAL = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x68, 0xee, 0x3c, 0x80]);
const IDR_NAL = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21, 0xa0]);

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

function installMockWebCodecs() {
  class MockEncodedVideoChunk {
    readonly type: "key" | "delta";
    readonly timestamp: number;
    constructor(init: { type: "key" | "delta"; timestamp: number; data: BufferSource }) {
      this.type = init.type;
      this.timestamp = init.timestamp;
    }
  }
  class MockVideoDecoder {
    state: CodecState = "unconfigured";
    private readonly outputCb: (frame: VideoFrame) => void;
    constructor(init: { output: (frame: VideoFrame) => void; error: (err: DOMException) => void }) {
      this.outputCb = init.output;
    }
    configure() {
      this.state = "configured";
    }
    decode() {
      this.outputCb({
        displayWidth: 588,
        displayHeight: 1298,
        codedWidth: 588,
        codedHeight: 1298,
        close() {},
      } as unknown as VideoFrame);
    }
    close() {
      this.state = "closed";
    }
  }
  Object.defineProperty(globalThis, "VideoDecoder", { configurable: true, writable: true, value: MockVideoDecoder });
  Object.defineProperty(globalThis, "EncodedVideoChunk", {
    configurable: true,
    writable: true,
    value: MockEncodedVideoChunk,
  });
}

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  binaryType: BinaryType = "blob";
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(readonly url: string) {
    MockWebSocket.instances.push(this);
  }
  send() {}
  close(code = 1000, reason = "") {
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
  globalThis.fetch = origFetch;
  globalThis.WebSocket = origWebSocket;
  globalThis.VideoDecoder = origVideoDecoder;
  globalThis.EncodedVideoChunk = origEncodedVideoChunk;
  await dom.happyDOM.cancelAsync();
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  dom.sessionStorage.clear();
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

test("phone-use-collector CSS invariants: frosted wing positioning, left-edge flip rule, tabular-nums, reduced-motion, and zero transition: all", async () => {
  const collectorCss = await readFile(
    new URL("../src/components/desktop/phone-use-collector.css", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(collectorCss, /transition\s*:\s*all/i, "phone-use-collector.css must never use transition: all");
  assert.match(collectorCss, /right:\s*calc\(100%\s*\+\s*12px\)/);
  assert.match(collectorCss, /width:\s*336px/);
  assert.match(collectorCss, /overflow-x:\s*hidden/);
  assert.match(collectorCss, /border:\s*1px solid rgba\(255,\s*255,\s*255,\s*0\.14\)/);
  assert.match(collectorCss, /\.os-phone-collector-wing\[data-side="right"\]/);
  assert.match(collectorCss, /font-variant-numeric:\s*tabular-nums/);
  assert.match(collectorCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(collectorCss, /\.os-phone-collector-drawer input\.os-phone-collector-input/);
  assert.match(collectorCss, /appearance:\s*none/);
  assert.match(collectorCss, /background-color:\s*rgba\(255,\s*255,\s*255,\s*0\.08\)/);

  // Human gate, screen-state, and phase labels cover all required states
  assert.equal(describeHumanGateReason("login"), "登录验证");
  assert.equal(describeHumanGateReason("captcha"), "滑块或图形验证码");
  assert.equal(describeHumanGateReason("risk_control"), "平台风控");
  assert.equal(describeHumanGateReason("device_locked"), "手机镜像已锁定");
  assert.equal(describePhoneScreenState("home_screen"), "主屏幕");
  assert.equal(describePhoneScreenState("device_locked"), "待解锁");
  assert.equal(describePhoneCollectPhase("launching_app"), "启动 App");
  assert.equal(describePhoneCollectPhase("searching"), "搜索岗位");
  assert.equal(describePhoneCollectPhase("collecting"), "滚动采集");
  assert.equal(describePhoneCollectPhase("paused_for_human"), "需人工确认");

  // Strict job-service card serializer strips UI-only fields (id, platformName, bbox, tapCenter)
  const payload = toPhoneCapturedCardPayload(
    {
      id: "ui-card-1",
      platform: "boss",
      platformName: "BOSS直聘",
      title: "自动化控制工程师，软件 (MJ012919)",
      company: "特斯拉 Tesla",
      salaryText: "20-40K",
      locationText: "浦东新区 临港",
      tags: ["C++", "PLC"],
      cardText: "自动化控制工程师，软件 · 20-40K · 特斯拉 Tesla",
      screenshotHash: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
      capturedAt: "2026-11-29T08:00:00.000Z",
      bbox: [0.05, 0.2, 0.95, 0.36],
      tapCenter: [0.5, 0.28],
    },
    "boss",
    Date.parse("2026-11-29T09:00:00.000Z"),
  );
  assert.equal("id" in payload, false);
  assert.equal("platformName" in payload, false);
  assert.equal("bbox" in payload, false);
  assert.equal("tapCenter" in payload, false);
  assert.equal(payload.screenshotHash.length, 64);
});

test("PhoneUseCollectorDrawer full end-to-end flow: 5 platforms, 识别当前屏 OCR latency, 自动翻页采集 + HITL captcha pause/resume, card selection, and job-service preview+import with Idempotency-Key + Atlas navigation", async () => {
  installMockWebCodecs();
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const HASH_TESLA = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const HASH_PDD = "f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a09";
  const HASH_HARNESS = "99887766554433221100ffeeddccbbaa99887766554433221100ffeeddccbbaa";

  const fetchCalls: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: unknown;
  }> = [];

  let pollStage = 0;
  const navigatedPages: DesktopPage[] = [];
  const toasts: GlassToastPayload[] = [];
  const onToast = (e: Event) => toasts.push((e as CustomEvent<GlassToastPayload>).detail);
  dom.addEventListener(GLASS_TOAST_EVENT, onToast);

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
    const headersObj: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headersObj[k.toLowerCase()] = v;
    });
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    fetchCalls.push({ url, method: init?.method ?? "GET", headers: headersObj, body });

    if (url.endsWith("/api/v1/agent/device-mirror/status")) {
      return new Response(JSON.stringify(hostStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/device-mirror/stream-ticket")) {
      return new Response(
        JSON.stringify({
          ok: true,
          ticket: "collector-ticket",
          wsPath: "/api/v1/agent/device-mirror/stream?ticket=collector-ticket",
          wsUrl: "ws://127.0.0.1:5179/api/v1/agent/device-mirror/stream?ticket=collector-ticket",
          deviceType: "ios-continuity",
          expiresAt: Date.now() + 30_000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/device-mirror/hide-native")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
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
    if (url.endsWith("/api/v1/agent/phone-use/observe")) {
      return new Response(
        JSON.stringify({
          ok: true,
          elapsedMs: 142,
          width: 588,
          height: 1298,
          sha256: HASH_TESLA,
          ocrEngine: "apple-vision",
          blocks: [],
          humanGate: null,
          cards: [
            {
              id: "boss-card-1",
              platform: (body as { platform?: string })?.platform ?? "boss",
              platformName: "BOSS直聘",
              title: "自动化控制工程师，软件 (MJ012919)",
              company: "特斯拉 Tesla",
              salaryText: "20-40K",
              locationText: "浦东新区 临港",
              tags: ["已上市", "10000人以上"],
              cardText: "自动化控制工程师，软件 (MJ012919) · 20-40K · 特斯拉 Tesla",
              screenshotHash: HASH_TESLA,
              capturedAt: "2026-11-29T08:30:00.000Z",
            },
            {
              id: "boss-card-2",
              platform: (body as { platform?: string })?.platform ?? "boss",
              platformName: "BOSS直聘",
              title: "仓库自动化专家",
              company: "拼多多集团-PDD",
              salaryText: "30-60K·18薪",
              locationText: "长宁区 娄山关路",
              tags: ["机器人调度", "WMS"],
              cardText: "仓库自动化专家 · 30-60K·18薪 · 拼多多集团-PDD",
              screenshotHash: HASH_PDD,
              capturedAt: "2026-11-29T08:30:02.000Z",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/collect/start")) {
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            sessionId: "sess-boss-42",
            platform: (body as { platform: string }).platform,
            status: "running",
            maxJobs: (body as { maxJobs: number }).maxJobs,
            openDetail: (body as { openDetail: boolean }).openDetail,
            maxScrolls: 12,
            scrollCount: 0,
            stepCount: 1,
            lastElapsedMs: 136,
            jobs: [],
            humanGate: null,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/v1/agent/phone-use/collect/status")) {
      pollStage += 1;
      if (pollStage === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: {
              sessionId: "sess-boss-42",
              platform: "boss",
              status: "paused_for_human",
              maxJobs: 40,
              openDetail: true,
              maxScrolls: 12,
              scrollCount: 2,
              stepCount: 3,
              jobs: [
                {
                  id: "boss-card-3",
                  platform: "boss",
                  title: "Agent Harness工程师【无经验可转】",
                  company: "模力工场",
                  salaryText: "30-60K·16薪",
                  locationText: "徐汇区 漕河泾",
                  tags: ["Multi-Agent", "RLHF"],
                  cardText: "Agent Harness工程师 · 30-60K·16薪 · 模力工场",
                  jdText: "职位描述：负责多智能体评测与 Harness 工程体系研发。",
                  screenshotHash: HASH_HARNESS,
                  capturedAt: "2026-11-29T08:31:00.000Z",
                },
              ],
              humanGate: {
                reason: "captcha",
                matchedText: "请拖动下方滑块完成拼图",
                confidence: 0.97,
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            sessionId: "sess-boss-42",
            platform: "boss",
            status: "completed",
            maxJobs: 30,
            openDetail: true,
            maxScrolls: 12,
            scrollCount: 2,
            stepCount: 3,
            jobs: [],
            humanGate: null,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/collect/resume")) {
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            sessionId: "sess-boss-42",
            platform: "boss",
            status: "running",
            maxJobs: 30,
            openDetail: true,
            maxScrolls: 12,
            scrollCount: 2,
            stepCount: 3,
            jobs: [],
            humanGate: null,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/__better-me/dev/local-job-index")) {
      return new Response(
        JSON.stringify({
          endpoint: "http://127.0.0.1:5178",
          token: "test_job_token_abcdefghijklmnopqrstuvwxyz0123456789ABCDEF",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/enrichment/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          requestId: "req-rev-1",
          value: { revision: 11 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/jobs/phone-cards/preview")) {
      const req = body as { expectedRevision: number; provider: string; cards: Array<{ title: string; company: string }> };
      return new Response(
        JSON.stringify({
          ok: true,
          requestId: "req-prev-1",
          value: {
            expectedRevision: req.expectedRevision,
            previewFingerprint: "c".repeat(64),
            sourceId: `phone-mirror-${req.provider}`,
            completeness: "full",
            availability: "unknown",
            cards: req.cards.map((c, idx) => ({
              jobId: `job-${idx + 1}`,
              listingId: `listing-${idx + 1}`,
              title: c.title,
              company: c.company,
            })),
            warnings: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/jobs/phone-cards/import")) {
      const req = body as { expectedRevision: number; cards: unknown[] };
      return new Response(
        JSON.stringify({
          ok: true,
          requestId: "req-imp-1",
          value: {
            ok: true,
            revision: req.expectedRevision + 1,
            jobIds: req.cards.map((_, idx) => `job-${idx + 1}`),
            snapshotIds: [],
            counts: {
              newJobs: req.cards.length,
              updatedJobs: 0,
              unchangedJobs: 0,
              newListings: req.cards.length,
              newObservations: req.cards.length,
              newSnapshots: req.cards.length,
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (
      url.endsWith("/api/v1/agent/phone-use/tap") ||
      url.endsWith("/api/v1/agent/phone-use/swipe") ||
      url.endsWith("/api/v1/agent/phone-use/type") ||
      url.endsWith("/api/v1/agent/phone-use/key")
    ) {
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
    // Verify low-level primitive helpers (tap / swipe / type / key)
    assert.equal((await tapPhoneScreen({ targetText: "自动化控制工程师" })).ok, true);
    assert.equal((await swipePhoneScreen({ from: [0.5, 0.76], to: [0.5, 0.26], durationMs: 320 })).ok, true);
    assert.equal((await typePhoneText({ text: "Rust", submit: true })).ok, true);
    assert.equal((await pressPhoneKey({ key: "back" })).ok, true);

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
            onNavigate: (page) => navigatedPages.push(page),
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

    // 1. Open collector wing from hover topbar `采集` button
    await flush(() => findButton("采集").click());
    const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
    assert.ok(wing);
    assert.equal(wing.dataset.side, "left");
    assert.match(wing.textContent!, /视觉岗位采集 · phone-use/);
    assert.match(wing.textContent!, /Apple Vision/);
    assert.match(wing.textContent!, /OpenCV 5\.0/);

    // 2. Verify all 5 recruitment platforms are selectable
    const platformLabels = ["BOSS直聘", "51JOB", "猎聘", "LinkedIn", "智联"];
    for (const label of platformLabels) {
      const tab = findButton(label);
      assert.equal(tab.getAttribute("role"), "tab");
    }
    await flush(() => findButton("猎聘").click());
    assert.equal(findButton("猎聘").getAttribute("aria-selected"), "true");
    await flush(() => findButton("BOSS直聘").click());
    assert.equal(findButton("BOSS直聘").getAttribute("aria-selected"), "true");

    // 3. Click `识别当前屏` -> displays 142ms latency, 2 cards, all selected by default, salary + hash + excerpt pill
    await flush(() => findButton("识别当前屏").click());
    assert.match(wing.textContent!, /142ms/);
    assert.match(wing.textContent!, /自动化控制工程师，软件 \(MJ012919\)/);
    assert.match(wing.textContent!, /20-40K/);
    assert.match(wing.textContent!, /特斯拉 Tesla/);
    assert.match(wing.textContent!, /浦东新区 临港/);
    assert.match(wing.textContent!, /列表摘要/);
    assert.match(wing.textContent!, /#a1b2c3d4/);
    assert.ok(findButton("导入岗位库 (2)"));

    // 4. Configure target count `40` + toggle `详情页补全 JD` ON -> start `全自动采集`
    await flush(() => findButton("40").click());
    const detailCheckbox = wing.querySelector<HTMLInputElement>(".os-phone-collector-detail-toggle input[type='checkbox']")!;
    assert.equal(detailCheckbox.checked, false);
    await flush(() => detailCheckbox.click());
    assert.equal(detailCheckbox.checked, true);

    await flush(() => findButton("全自动采集").click());
    const startCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/agent/phone-use/collect/start"));
    assert.deepEqual(startCall?.body, {
      platform: "boss",
      autoNavigate: true,
      maxJobs: 40,
      openDetail: true,
      autoRun: true,
    });
    assert.ok(findButton("停止采集"));

    // 5. Advance 1100ms poll -> hits HITL `paused_for_human` (captcha) + merges 3rd card with `完整 JD`!
    await act(async () => {
      await delay(1200);
    });
    await flush();

    const gateBanner = wing.querySelector<HTMLElement>(".os-phone-collector-gate")!;
    assert.ok(gateBanner, "Mandatory HITL amber alert card must appear on paused_for_human");
    assert.match(gateBanner.textContent!, /滑块或图形验证码/);
    assert.match(gateBanner.textContent!, /请在右侧手机镜像内手动完成，绝不自动绕过验证码/);
    assert.match(wing.textContent!, /已采集 1 \/ 40 岗 · 第 3 屏/);
    assert.match(wing.textContent!, /Agent Harness工程师/);
    assert.match(wing.textContent!, /完整 JD/);
    assert.ok(findButton("导入岗位库 (3)"));

    // 6. Click `我已完成，继续采集` -> calls `/collect/resume` and finishes next poll cleanly!
    await flush(() => findButton("我已完成，继续采集").click());
    assert.ok(
      fetchCalls.some(
        (c) =>
          c.url.endsWith("/api/v1/agent/phone-use/collect/resume") &&
          (c.body as { sessionId?: string })?.sessionId === "sess-boss-42",
      ),
    );
    assert.equal(wing.querySelector(".os-phone-collector-gate"), null, "Gate banner must clear once resumed");

    await act(async () => {
      await delay(1200);
    });
    await flush();

    // 7. Deselect 1 card -> `导入岗位库 (2)` -> calls job-service `/preview` then `/import` with `Idempotency-Key` & `reviewed: true`!
    const cardCheckboxes = [...wing.querySelectorAll<HTMLInputElement>(".os-phone-collector-card-check input[type='checkbox']")];
    assert.equal(cardCheckboxes.length, 3);
    await flush(() => cardCheckboxes[1]!.click());
    assert.ok(findButton("导入岗位库 (2)"));

    await flush(() => findButton("导入岗位库 (2)").click());

    const previewCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/jobs/phone-cards/preview"));
    const importCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/jobs/phone-cards/import"));
    assert.ok(previewCall, "Must call POST /api/v1/jobs/phone-cards/preview");
    assert.ok(importCall, "Must call POST /api/v1/jobs/phone-cards/import");
    assert.equal((previewCall.body as { expectedRevision: number }).expectedRevision, 11);
    assert.equal((previewCall.body as { cards: unknown[] }).cards.length, 2);
    assert.equal((importCall.body as { reviewed: boolean }).reviewed, true);
    assert.equal((importCall.body as { previewFingerprint: string }).previewFingerprint, "c".repeat(64));
    assert.match(importCall.headers["idempotency-key"] ?? "", /^phone-cards-/);
    assert.match(importCall.headers["authorization"] ?? "", /^Bearer test_job_token_/);

    assert.ok(toasts.some((t) => t.id === "phone-use-import-success" && t.title.includes("已入库 2 条真实岗位")));

    // 8. Quick `前往岗位地图` button navigates directly to `atlas`
    const atlasBtn = findButton("前往岗位地图");
    await flush(() => atlasBtn.click());
    assert.deepEqual(navigatedPages, ["atlas"]);
  } finally {
    dom.removeEventListener(GLASS_TOAST_EVENT, onToast);
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
  }
});

test("PhoneUseCollectorDrawer flips to right wing (`data-side='right'`) when mirror is dragged near the left viewport edge", async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        ok: true,
        platform: "darwin",
        activeDeviceType: "ios-continuity",
        appleVisionAvailable: true,
        opencvAvailable: false,
        ready: true,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  const anchorEl = dom.document.createElement("div");
  Object.defineProperty(anchorEl, "getBoundingClientRect", {
    configurable: true,
    value: () => new dom.DOMRect(24, 16, 294, 649),
  });
  dom.document.body.append(anchorEl);

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(PhoneUseCollectorDrawer, {
          open: true,
          anchorRef: { current: anchorEl as unknown as HTMLElement },
          anchorLayoutKey: "left-edge",
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
  assert.ok(wing);
  assert.equal(wing.dataset.side, "right", "Wing must flip to right side when mirror sits near left viewport edge");
});

test("PhoneUseCollectorDrawer hydrates discoveredApps + activePlatform from status, sets tab badges, and auto-selects active platform", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          opencvVersion: "5.0.0",
          ready: true,
          activePlatform: "liepin",
          lastDiscoveryAt: "2026-11-29T12:00:00.000Z",
          discoveredApps: [
            {
              platform: "boss",
              platformName: "BOSS直聘",
              installState: "installed",
              active: false,
              discoveryMethod: "ios-spotlight",
              checkedAt: "2026-11-29T12:00:00.000Z",
            },
            {
              platform: "51job",
              platformName: "51JOB",
              installState: "not_installed",
              active: false,
              discoveryMethod: "ios-spotlight",
              checkedAt: "2026-11-29T12:00:00.000Z",
            },
            {
              platform: "liepin",
              platformName: "猎聘",
              installState: "installed",
              active: true,
              discoveryMethod: "foreground-ocr",
              checkedAt: "2026-11-29T12:00:00.000Z",
            },
            {
              platform: "linkedin",
              platformName: "LinkedIn",
              installState: "unknown",
              active: false,
              discoveryMethod: "none",
              checkedAt: "2026-11-29T12:00:00.000Z",
            },
            {
              platform: "zhaopin",
              platformName: "智联招聘",
              installState: "installed",
              active: false,
              discoveryMethod: "homescreen-ocr",
              checkedAt: "2026-11-29T12:00:00.000Z",
            },
          ],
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
        h(PhoneUseCollectorDrawer, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
  assert.match(wing.textContent!, /已安装 3\/5 · 未安装 1/);

  const bossTab = findButton("BOSS直聘");
  const job51Tab = findButton("51JOB");
  const liepinTab = findButton("猎聘");
  const linkedinTab = findButton("LinkedIn");

  assert.equal(bossTab.dataset.installState, "installed");
  assert.equal(bossTab.dataset.activeApp, "false");
  assert.equal(job51Tab.dataset.installState, "not_installed");
  assert.match(job51Tab.textContent!, /未安装/);
  assert.equal(liepinTab.dataset.installState, "installed");
  assert.equal(liepinTab.dataset.activeApp, "true");
  assert.equal(liepinTab.getAttribute("aria-selected"), "true");
  assert.match(liepinTab.textContent!, /运行中/);
  assert.equal(linkedinTab.dataset.installState, "unknown");
});

test("PhoneUseCollectorDrawer clicking 扫描手机 App calls /apps/discover, updates badges, screen chip, and expandable trace", async () => {
  const fetchCalls: Array<{ url: string; body?: unknown }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    fetchCalls.push({ url, body });

    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/apps/discover")) {
      return new Response(
        JSON.stringify({
          ok: true,
          strategy: "auto",
          elapsedMs: 420,
          activePlatform: null,
          screenState: "home_screen",
          humanGate: null,
          apps: [
            {
              platform: "boss",
              platformName: "BOSS直聘",
              installState: "installed",
              active: false,
              discoveryMethod: "homescreen-ocr",
              checkedAt: "2026-11-29T12:01:00.000Z",
            },
            {
              platform: "51job",
              platformName: "51JOB",
              installState: "not_installed",
              active: false,
              discoveryMethod: "ios-spotlight",
              checkedAt: "2026-11-29T12:01:01.000Z",
            },
            {
              platform: "liepin",
              platformName: "猎聘",
              installState: "installed",
              active: false,
              discoveryMethod: "ios-spotlight",
              checkedAt: "2026-11-29T12:01:02.000Z",
            },
            {
              platform: "linkedin",
              platformName: "LinkedIn",
              installState: "not_installed",
              active: false,
              discoveryMethod: "ios-spotlight",
              checkedAt: "2026-11-29T12:01:03.000Z",
            },
            {
              platform: "zhaopin",
              platformName: "智联招聘",
              installState: "not_installed",
              active: false,
              discoveryMethod: "ios-spotlight",
              checkedAt: "2026-11-29T12:01:04.000Z",
            },
          ],
          trace: [
            { at: "2026-11-29T12:01:00.000Z", phase: "discovering", action: "observe", detail: "识别主屏幕图标：发现 BOSS直聘", ok: true },
            { at: "2026-11-29T12:01:01.000Z", phase: "discovering", action: "spotlight", detail: "Spotlight 探测 51JOB：未安装", ok: false },
            { at: "2026-11-29T12:01:02.000Z", phase: "discovering", action: "spotlight", detail: "Spotlight 探测 猎聘：已安装", ok: true },
            { at: "2026-11-29T12:01:04.000Z", phase: "discovering", action: "escape", detail: "收起 Spotlight 搜索框", ok: true },
          ],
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
        h(PhoneUseCollectorDrawer, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
  assert.match(wing.textContent!, /未扫描 · 点击右侧扫描已装 App/);

  await flush(() => findButton("扫描手机 App").click());

  const discoverCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/agent/phone-use/apps/discover"));
  assert.deepEqual(discoverCall?.body, { strategy: "auto" });

  assert.match(wing.textContent!, /已安装 2\/5 · 未安装 3/);
  assert.match(wing.textContent!, /主屏幕/);
  assert.equal(findButton("BOSS直聘").dataset.installState, "installed");
  assert.equal(findButton("51JOB").dataset.installState, "not_installed");

  // Trace shows latest 3 steps initially and expands to all 4 on click
  assert.equal(wing.querySelectorAll(".os-phone-collector-trace-item").length, 3);
  assert.match(wing.textContent!, /Spotlight 探测 猎聘：已安装/);
  assert.match(wing.textContent!, /收起 Spotlight 搜索框/);

  await flush(() => findButton("全部 (4)").click());
  assert.equal(wing.querySelectorAll(".os-phone-collector-trace-item").length, 4);
  assert.match(wing.textContent!, /识别主屏幕图标：发现 BOSS直聘/);
});

test("PhoneUseCollectorDrawer clicking 启动 App handles app_not_installed message and device_locked HITL banner", async () => {
  let launchStage = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/apps/launch")) {
      launchStage += 1;
      if (launchStage === 1) {
        return new Response(
          JSON.stringify({
            ok: false,
            platform: "51job",
            platformName: "51JOB",
            installed: false,
            launched: false,
            screenState: "spotlight_search",
            humanGate: null,
            error: "app_not_installed",
            message: "手机未安装 51JOB，请先在 App Store 下载后重试。",
            trace: [
              { at: "2026-11-29T12:02:00.000Z", phase: "launching_app", action: "spotlight", detail: "未检测到 51JOB 本地应用", ok: false },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: false,
          platform: "boss",
          platformName: "BOSS直聘",
          launched: false,
          screenState: "device_locked",
          humanGate: {
            reason: "device_locked",
            matchedText: "请输入密码解锁 iPhone",
            confidence: 0.99,
          },
          trace: [
            { at: "2026-11-29T12:02:10.000Z", phase: "paused_for_human", action: "observe", detail: "检测到设备处于锁屏界面", ok: false },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/observe")) {
      return new Response(
        JSON.stringify({
          ok: true,
          elapsedMs: 110,
          width: 588,
          height: 1298,
          sha256: "a".repeat(64),
          ocrEngine: "apple-vision",
          blocks: [],
          cards: [],
          humanGate: null,
          screenState: "target_app_job_list",
          detectedPlatform: "boss",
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
        h(PhoneUseCollectorDrawer, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;

  // 1. Select 51JOB and click `启动 App` -> displays friendly app_not_installed message & updates badge
  await flush(() => findButton("51JOB").click());
  await flush(() => findButton("启动当前平台 App").click());

  assert.match(wing.textContent!, /手机未安装 51JOB/);
  assert.equal(findButton("51JOB").dataset.installState, "not_installed");

  // 2. Switch to BOSS直聘 and click `启动 App` -> hits `device_locked` HITL gate banner & `待解锁` chip
  await flush(() => findButton("BOSS直聘").click());
  await flush(() => findButton("启动当前平台 App").click());

  const gateBanner = wing.querySelector<HTMLElement>(".os-phone-collector-gate")!;
  assert.ok(gateBanner);
  assert.match(gateBanner.textContent!, /手机镜像已锁定/);
  assert.match(gateBanner.textContent!, /请输入密码解锁 iPhone/);
  assert.match(gateBanner.textContent!, /请锁定物理 iPhone 并在镜像窗口点击「连接」后重新扫描或继续采集/);
  assert.match(wing.textContent!, /待解锁/);
  assert.equal(wing.querySelector<HTMLElement>(".os-phone-collector-phase-pill")?.dataset.phase, "paused_for_human");
  assert.match(wing.querySelector<HTMLElement>(".os-phone-collector-phase-pill")?.textContent ?? "", /需人工确认/);

  // 3. Click `我已完成，继续采集` -> re-observes screen and clears lock banner
  await flush(() => findButton("我已完成，继续采集").click());
  assert.equal(wing.querySelector(".os-phone-collector-gate"), null);
  assert.match(wing.textContent!, /BOSS直聘/);
});

test("PhoneUseCollectorDrawer clicking 扫描手机 App when device_locked (`iPhone 使用中`) shows 需人工确认 phase pill (not 已完成) and lock guidance", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/apps/discover")) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: "device_locked",
          strategy: "auto",
          elapsedMs: 185,
          apps: [],
          activePlatform: null,
          screenState: "device_locked",
          humanGate: {
            reason: "device_locked",
            matchedText: "iPhone 使用中",
            confidence: 0.99,
          },
          trace: [
            {
              at: "2026-11-29T12:05:00.000Z",
              phase: "paused_for_human",
              action: "observe",
              detail: "检测到镜像处于「iPhone 使用中」锁定状态",
              ok: false,
            },
          ],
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
        h(PhoneUseCollectorDrawer, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
  await flush(() => findButton("扫描手机 App").click());

  const phasePill = wing.querySelector<HTMLElement>(".os-phone-collector-phase-pill")!;
  assert.ok(phasePill);
  assert.equal(phasePill.dataset.phase, "paused_for_human");
  assert.equal(phasePill.textContent?.trim(), "需人工确认");
  assert.doesNotMatch(phasePill.textContent ?? "", /已完成/);

  const gateBanner = wing.querySelector<HTMLElement>(".os-phone-collector-gate")!;
  assert.ok(gateBanner);
  assert.match(gateBanner.textContent!, /手机镜像已锁定/);
  assert.match(gateBanner.textContent!, /iPhone 使用中/);
  assert.match(gateBanner.textContent!, /请锁定物理 iPhone 并在镜像窗口点击「连接」后重新扫描或继续采集/);
  assert.match(wing.textContent!, /待解锁/);
  assert.match(wing.textContent!, /检测到镜像处于「iPhone 使用中」锁定状态/);
});

test("PhoneUseCollectorDrawer entering keyword + city and clicking 全自动采集 sends autonomous payload and renders phase + trace", async () => {
  const fetchCalls: Array<{ url: string; body?: unknown }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    fetchCalls.push({ url, body });

    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/collect/start")) {
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            sessionId: "sess-auto-99",
            platform: (body as { platform: string }).platform,
            keyword: (body as { keyword?: string }).keyword,
            city: (body as { city?: string }).city,
            autoNavigate: (body as { autoNavigate?: boolean }).autoNavigate,
            status: "running",
            phase: "searching",
            screenState: "target_app_job_list",
            maxJobs: (body as { maxJobs: number }).maxJobs,
            openDetail: (body as { openDetail: boolean }).openDetail,
            maxScrolls: 12,
            scrollCount: 0,
            stepCount: 2,
            jobs: [],
            humanGate: null,
            trace: [
              { at: "2026-11-29T12:03:00.000Z", phase: "launching_app", action: "launch", detail: "已启动 BOSS直聘 并跳过开屏广告", ok: true },
              { at: "2026-11-29T12:03:02.000Z", phase: "navigating_tab", action: "tab", detail: "已切换至「职位」标签页", ok: true },
              { at: "2026-11-29T12:03:04.000Z", phase: "searching", action: "search", detail: "已输入关键词「AI Agent」发起检索", ok: true },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/v1/agent/phone-use/collect/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            sessionId: "sess-auto-99",
            platform: "boss",
            keyword: "AI Agent",
            city: "上海",
            autoNavigate: true,
            status: "completed",
            phase: "completed",
            screenState: "target_app_job_list",
            maxJobs: 25,
            openDetail: false,
            maxScrolls: 12,
            scrollCount: 1,
            stepCount: 3,
            jobs: [],
            humanGate: null,
            trace: [
              { at: "2026-11-29T12:03:00.000Z", phase: "launching_app", action: "launch", detail: "已启动 BOSS直聘 并跳过开屏广告", ok: true },
              { at: "2026-11-29T12:03:04.000Z", phase: "searching", action: "search", detail: "已输入关键词「AI Agent」发起检索", ok: true },
              { at: "2026-11-29T12:03:06.000Z", phase: "completed", action: "done", detail: "自主采集流程完成", ok: true },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/apps/search")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "boss",
          keyword: "AI Agent",
          city: "上海",
          screenState: "target_app_job_list",
          cards: [],
          humanGate: null,
          trace: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/key")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  // Verify new client helpers (`discoverPhoneApps` / `launchPhoneApp` / `searchPhoneJobs` / extended `pressPhoneKey`)
  assert.equal((await pressPhoneKey({ key: "spotlight" })).ok, true);
  assert.equal((await pressPhoneKey({ key: "escape" })).ok, true);
  assert.equal((await pressPhoneKey({ key: "clear" })).ok, true);
  const searchRes = await searchPhoneJobs({ platform: "boss", keyword: "AI Agent", city: "上海" });
  assert.equal(searchRes.ok, true);
  assert.equal(searchRes.keyword, "AI Agent");

  // Also test discoverPhoneApps + launchPhoneApp helper shapes directly
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        null,
        h(PhoneUseCollectorDrawer, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
  const keywordInput = wing.querySelector<HTMLInputElement>('input[aria-label="目标岗位关键词"]')!;
  const cityInput = wing.querySelector<HTMLInputElement>('input[aria-label="目标城市"]')!;

  await flush(() => {
    const setNativeValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!;
    setNativeValue.call(keywordInput, "  AI Agent  ");
    keywordInput.dispatchEvent(new dom.Event("input", { bubbles: true }));
    setNativeValue.call(cityInput, " 上海 ");
    cityInput.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });

  await flush(() => findButton("全自动采集").click());

  const startCall = fetchCalls.find((c) => c.url.endsWith("/api/v1/agent/phone-use/collect/start"));
  assert.deepEqual(startCall?.body, {
    platform: "boss",
    keyword: "AI Agent",
    city: "上海",
    autoNavigate: true,
    maxJobs: 25,
    openDetail: false,
    autoRun: true,
  });

  const phasePill = wing.querySelector<HTMLElement>(".os-phone-collector-phase-pill")!;
  assert.ok(phasePill);
  assert.equal(phasePill.dataset.phase, "searching");
  assert.match(phasePill.textContent!, /搜索岗位/);
  assert.match(wing.textContent!, /已输入关键词「AI Agent」发起检索/);
  const bossTab = findButton("BOSS直聘");
  assert.equal(bossTab.dataset.installState, "installed");
  assert.equal(bossTab.dataset.activeApp, "true");
  assert.match(bossTab.textContent!, /运行中/);

  // Advance poll -> completes cleanly
  await act(async () => {
    await delay(1200);
  });
  await flush();
  assert.equal(wing.querySelector<HTMLElement>(".os-phone-collector-phase-pill")?.dataset.phase, "completed");
  assert.match(wing.textContent!, /自主采集流程完成/);

  // Ensure direct helper exports work cleanly
  assert.equal(typeof discoverPhoneApps, "function");
  assert.equal(typeof launchPhoneApp, "function");
});

test("PhoneUseCollectorDrawer discoverPhoneApps returning all 5 unknown shows 出错 badge + warning banner (never green 已完成)", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/apps/discover")) {
      return new Response(
        JSON.stringify({
          ok: true,
          strategy: "auto",
          elapsedMs: 310,
          activePlatform: null,
          screenState: "home_screen",
          humanGate: null,
          apps: [
            { platform: "boss", platformName: "BOSS直聘", installState: "unknown", active: false, discoveryMethod: "none", checkedAt: "2026-11-29T12:10:00.000Z" },
            { platform: "51job", platformName: "51JOB", installState: "unknown", active: false, discoveryMethod: "none", checkedAt: "2026-11-29T12:10:00.000Z" },
            { platform: "liepin", platformName: "猎聘", installState: "unknown", active: false, discoveryMethod: "none", checkedAt: "2026-11-29T12:10:00.000Z" },
            { platform: "linkedin", platformName: "LinkedIn", installState: "unknown", active: false, discoveryMethod: "none", checkedAt: "2026-11-29T12:10:00.000Z" },
            { platform: "zhaopin", platformName: "智联招聘", installState: "unknown", active: false, discoveryMethod: "none", checkedAt: "2026-11-29T12:10:00.000Z" },
          ],
          trace: [
            { at: "2026-11-29T12:10:00.000Z", phase: "discovering", action: "spotlight", detail: "未能打开 Spotlight 搜索", ok: false },
          ],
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
        h(PhoneUseCollectorDrawer, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
  await flush(() => findButton("扫描手机 App").click());

  const phasePill = wing.querySelector<HTMLElement>(".os-phone-collector-phase-pill")!;
  assert.ok(phasePill);
  assert.equal(phasePill.dataset.phase, "error");
  assert.equal(phasePill.textContent?.trim(), "出错");
  assert.doesNotMatch(phasePill.textContent ?? "", /已完成/);

  const summary = wing.querySelector<HTMLElement>(".os-phone-collector-discovery-summary")!;
  assert.equal(summary.dataset.state, "unconfirmed");
  assert.match(summary.textContent!, /未能确认已装 App/);

  const errBanner = wing.querySelector<HTMLElement>(".os-phone-collector-error")!;
  assert.ok(errBanner);
  assert.match(
    errBanner.textContent!,
    /未能确认手机上的招聘 App（聚焦搜索未响应且当前桌面页未扫到招聘图标），请稍候重试或直接翻到招聘 App 所在桌面页再点扫描。/,
  );
  assert.doesNotMatch(errBanner.textContent!, /确保手机已解锁停留在桌面/);
});

test("PhoneUseCollectorDrawer launchPhoneApp returning ok=false (launch_verification_failed) shows 出错 badge, error banner, and keeps data-active-app='false'", async () => {
  let launchAttempt = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
          activePlatform: "boss",
          discoveredApps: [
            {
              platform: "boss",
              platformName: "BOSS直聘",
              installState: "installed",
              active: true,
              discoveryMethod: "foreground-ocr",
              checkedAt: "2026-11-29T12:12:00.000Z",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/apps/launch")) {
      launchAttempt += 1;
      return new Response(
        JSON.stringify({
          ok: false,
          platform: "boss",
          platformName: "BOSS直聘",
          launched: launchAttempt === 2,
          screenState: "home_screen",
          humanGate: null,
          error: "launch_verification_failed",
          message: "未能验证 BOSS直聘 已在前台打开（当前画面仍为：home_screen），已中止后续操作。",
          trace: [
            { at: "2026-11-29T12:12:05.000Z", phase: "launching_app", action: "verify", detail: "前台校验失败：仍停留在主屏幕", ok: false },
          ],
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
        h(PhoneUseCollectorDrawer, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
  assert.equal(findButton("BOSS直聘").dataset.activeApp, "true");

  // Attempt 1: { ok: false, launched: false }
  await flush(() => findButton("启动当前平台 App").click());
  let phasePill = wing.querySelector<HTMLElement>(".os-phone-collector-phase-pill")!;
  assert.equal(phasePill.dataset.phase, "error");
  assert.equal(phasePill.textContent?.trim(), "出错");
  assert.doesNotMatch(phasePill.textContent ?? "", /已完成/);
  assert.equal(findButton("BOSS直聘").dataset.activeApp, "false");
  assert.match(
    wing.querySelector<HTMLElement>(".os-phone-collector-error")?.textContent ?? "",
    /未能验证 BOSS直聘 已在前台打开/,
  );

  // Attempt 2: even if launched=true while ok=false, must never mark installed+active or 已完成
  await flush(() => findButton("启动当前平台 App").click());
  phasePill = wing.querySelector<HTMLElement>(".os-phone-collector-phase-pill")!;
  assert.equal(phasePill.dataset.phase, "error");
  assert.equal(findButton("BOSS直聘").dataset.activeApp, "false");
});

test("PhoneUseCollectorDrawer startPhoneCollect returning status=error displays Chinese pauseMessage in error banner with 0 jobs", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/collect/start")) {
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            sessionId: "sess-err-1",
            platform: "boss",
            status: "error",
            lastError: "target_app_not_foreground",
            pauseMessage: "未能进入 BOSS直聘 职位列表页（当前画面：home_screen），已终止采集以防误采非岗位数据。",
            screenState: "home_screen",
            maxJobs: 25,
            openDetail: false,
            maxScrolls: 12,
            scrollCount: 0,
            jobs: [],
            humanGate: null,
          },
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
        h(PhoneUseCollectorDrawer, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
  await flush(() => findButton("全自动采集").click());

  const errBanner = wing.querySelector<HTMLElement>(".os-phone-collector-error")!;
  assert.ok(errBanner);
  assert.match(
    errBanner.textContent!,
    /未能进入 BOSS直聘 职位列表页（当前画面：home_screen），已终止采集以防误采非岗位数据。/,
  );
  assert.doesNotMatch(errBanner.textContent!, /target_app_not_foreground/);

  const phasePill = wing.querySelector<HTMLElement>(".os-phone-collector-phase-pill")!;
  assert.equal(phasePill.dataset.phase, "error");
  assert.equal(phasePill.textContent?.trim(), "出错");
  assert.equal(wing.querySelector(".os-phone-collector-trace-pending"), null);
  assert.equal(wing.querySelectorAll(".os-phone-collector-card").length, 0);
  assert.match(wing.textContent!, /已采集 0 \/ 25 岗/);
});

test("PhoneUseCollectorDrawer 识别当前屏 on home_screen with 0 cards shows clear feedback banner", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/observe")) {
      return new Response(
        JSON.stringify({
          ok: true,
          elapsedMs: 95,
          width: 588,
          height: 1298,
          sha256: "b".repeat(64),
          ocrEngine: "apple-vision",
          blocks: [],
          cards: [],
          humanGate: null,
          screenState: "home_screen",
          detectedPlatform: null,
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
        h(PhoneUseCollectorDrawer, {
          open: true,
          onClose() {},
          onNavigate() {},
        }),
      ),
    ),
  );

  const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
  await flush(() => findButton("识别当前屏").click());

  const errBanner = wing.querySelector<HTMLElement>(".os-phone-collector-error")!;
  assert.ok(errBanner);
  assert.match(
    errBanner.textContent!,
    /当前画面为「主屏幕」，未检测到 BOSS直聘 职位列表，未采集任何数据。/,
  );
  assert.equal(wing.querySelectorAll(".os-phone-collector-card").length, 0);
  assert.match(wing.textContent!, /主屏幕/);
});

test("PhoneUseCollectorDrawer Master-Detail Job Inspector: clicking card opens data-expanded='true' with full metadata, filter switches detail pane, copy & collapse restore compact mode", async () => {
  const HASH_1 = "11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff";
  const HASH_2 = "fedcba98765432100123456789abcdeffedcba98765432100123456789abcdef";
  const copiedTexts: string[] = [];

  const origClipboard = dom.navigator.clipboard;
  Object.defineProperty(dom.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copiedTexts.push(text);
      },
    },
  });

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          platform: "darwin",
          activeDeviceType: "ios-continuity",
          appleVisionAvailable: true,
          opencvAvailable: true,
          ready: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/observe")) {
      return new Response(
        JSON.stringify({
          ok: true,
          elapsedMs: 128,
          width: 588,
          height: 1298,
          sha256: HASH_1,
          ocrEngine: "apple-vision",
          blocks: [],
          humanGate: null,
          screenState: "target_app_job_list",
          detectedPlatform: "boss",
          cards: [
            {
              id: "inspect-job-1",
              platform: "boss",
              platformName: "BOSS直聘",
              title: "高级 .NET 后端架构师（分布式实时交易核心系统）",
              company: "某大型券商金融科技总部",
              salaryText: "50-80K·16薪",
              locationText: "上海 浦东新区 陆家嘴",
              experienceText: "5-10年",
              educationText: "本科及以上",
              recruiterText: "张经理 · 技术总监 · 刚刚活跃",
              tags: [".NET 9", "C#", "低延迟", "分布式缓存", "高并发"],
              cardText: "高级 .NET 后端架构师 · 50-80K·16薪 · 某大型券商金融科技总部 · 5-10年 · 本科及以上",
              jdText: "岗位职责：\n1. 负责核心低延迟交易网关架构设计与演进。\n2. 深入优化 .NET GC 与零分配通信链路。",
              screenshotHash: HASH_1,
              capturedAt: "2026-11-29T09:15:30.000Z",
            },
            {
              id: "inspect-job-2",
              platform: "boss",
              platformName: "BOSS直聘",
              title: "AI Agent 平台工程负责人",
              company: "晶泰科技 XtalPi",
              salaryText: "35-55K·15薪",
              locationText: "深圳 南山区 科技园",
              experienceText: "3-5年",
              educationText: "硕士",
              recruiterText: "李女士 · HRBP · 今日活跃",
              tags: ["Multi-Agent", "TypeScript", "Python", "评测体系"],
              cardText: "AI Agent 平台工程负责人 · 35-55K·15薪 · 晶泰科技 XtalPi · 深圳南山",
              jdText: "负责多智能体编排引擎、工具沙箱及自动化评测流水线建设。",
              screenshotHash: HASH_2,
              capturedAt: "2026-11-29T09:16:00.000Z",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    await flush(() =>
      root!.render(
        h(
          UiPreferencesProvider,
          null,
          h(PhoneUseCollectorDrawer, {
            open: true,
            onClose() {},
            onNavigate() {},
          }),
        ),
      ),
    );

    const wing = dom.document.querySelector<HTMLElement>(".os-phone-collector-wing")!;
    assert.equal(wing.dataset.expanded, "false");

    // Collect 2 rich jobs
    await flush(() => findButton("识别当前屏").click());
    assert.equal(wing.dataset.expanded, "false");
    assert.ok(findButton("展开查看岗位详情"), "Toolbar must expose 展开查看 button once jobs are collected");

    // 1. Clicking a collected job card body opens data-expanded="true" Master-Detail Inspector with all fields
    const cardMains = [...wing.querySelectorAll<HTMLElement>(".os-phone-collector-card-main")];
    assert.equal(cardMains.length, 2);
    await flush(() => cardMains[0]!.click());

    assert.equal(wing.dataset.expanded, "true");
    assert.match(wing.textContent!, /控制栏已收起 · 共采集 2 条岗位/);
    assert.ok(findButton("显示采集控制"));
    assert.ok(findButton("收起岗位详情"));

    const detailPane = wing.querySelector<HTMLElement>(".os-phone-collector-detail-col")!;
    assert.ok(detailPane);
    assert.match(detailPane.textContent!, /高级 \.NET 后端架构师（分布式实时交易核心系统）/);
    assert.match(detailPane.textContent!, /某大型券商金融科技总部/);
    assert.match(detailPane.textContent!, /50-80K·16薪/);
    assert.match(detailPane.textContent!, /上海 浦东新区 陆家嘴/);
    assert.match(detailPane.textContent!, /5-10年/);
    assert.match(detailPane.textContent!, /本科及以上/);
    assert.match(detailPane.textContent!, /张经理 · 技术总监 · 刚刚活跃/);
    assert.match(detailPane.textContent!, /\.NET 9/);
    assert.match(detailPane.textContent!, /高并发/);
    assert.match(detailPane.textContent!, /负责核心低延迟交易网关架构设计与演进/);
    assert.match(detailPane.textContent!, /原始卡片识别摘要/);
    assert.match(detailPane.textContent!, /#112233445566/);
    assert.match(detailPane.textContent!, /勾选此岗位导入/);

    // Copy details works and toggles `已复制` feedback
    await flush(() => findButton("复制岗位详情").click());
    assert.equal(copiedTexts.length, 1);
    assert.match(copiedTexts[0]!, /高级 \.NET 后端架构师/);
    assert.match(detailPane.textContent!, /已复制/);

    // 2. Typing in `筛选已采集岗位` filters Master list and switches Detail pane to matching job
    const filterInput = wing.querySelector<HTMLInputElement>('input[aria-label="筛选已采集岗位"]')!;
    assert.ok(filterInput);
    await flush(() => {
      const setNativeValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!;
      setNativeValue.call(filterInput, "晶泰");
      filterInput.dispatchEvent(new dom.Event("input", { bubbles: true }));
    });

    assert.equal(wing.querySelectorAll(".os-phone-collector-master-list .os-phone-collector-card").length, 1);
    assert.match(detailPane.textContent!, /AI Agent 平台工程负责人/);
    assert.match(detailPane.textContent!, /晶泰科技 XtalPi/);
    assert.match(detailPane.textContent!, /35-55K·15薪/);
    assert.match(detailPane.textContent!, /深圳 南山区 科技园/);
    assert.match(detailPane.textContent!, /3-5年/);
    assert.match(detailPane.textContent!, /硕士/);
    assert.match(detailPane.textContent!, /李女士 · HRBP · 今日活跃/);
    assert.match(detailPane.textContent!, /评测体系/);
    assert.match(detailPane.textContent!, /多智能体编排引擎/);
    assert.match(detailPane.textContent!, /#fedcba987654/);

    // Toggling `显示采集控制` reveals upper controls, and `收起采集控制` hides them again
    await flush(() => findButton("显示采集控制").click());
    assert.ok(wing.querySelector(".os-phone-collector-controls"));
    await flush(() => findButton("收起采集控制").click());
    assert.equal(wing.querySelector(".os-phone-collector-controls"), null);

    // 3. Clicking `收起详情` collapses cleanly back to data-expanded="false" compact mode
    await flush(() => findButton("收起岗位详情").click());
    assert.equal(wing.dataset.expanded, "false");
    assert.equal(wing.querySelector(".os-phone-collector-inspector-split"), null);
    assert.ok(wing.querySelector(".os-phone-collector-controls"), "Upper capture controls must reappear in compact mode");
    assert.equal(wing.querySelectorAll(".os-phone-collector-card").length, 2);
  } finally {
    Object.defineProperty(dom.navigator, "clipboard", {
      configurable: true,
      value: origClipboard,
    });
  }
});

test("closing or unmounting PhoneUseCollectorDrawer while auto-collect is running immediately stops backend swipes", async () => {
  const stopCalls: Array<string | undefined> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/api/v1/agent/phone-use/status")) {
      return new Response(
        JSON.stringify({ ok: true, platform: "darwin", appleVisionAvailable: true, opencvAvailable: true, ready: true }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/collect/start")) {
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            sessionId: "sess-runaway-guard",
            platform: "boss",
            status: "running",
            maxJobs: 20,
            openDetail: false,
            maxScrolls: 10,
            scrollCount: 0,
            stepCount: 1,
            jobs: [],
            humanGate: null,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/v1/agent/phone-use/collect/stop")) {
      stopCalls.push((body as { sessionId?: string }).sessionId);
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            sessionId: "sess-runaway-guard",
            platform: "boss",
            status: "stopped",
            maxJobs: 20,
            openDetail: false,
            maxScrolls: 10,
            scrollCount: 1,
            stepCount: 2,
            jobs: [],
            humanGate: null,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/v1/agent/phone-use/collect/status")) {
      return new Response(
        JSON.stringify({
          ok: true,
          session: {
            sessionId: "sess-runaway-guard",
            platform: "boss",
            status: "running",
            maxJobs: 20,
            openDetail: false,
            maxScrolls: 10,
            scrollCount: 1,
            stepCount: 2,
            jobs: [],
            humanGate: null,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof globalThis.fetch;

  try {
    let openState = true;
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);
    const renderDrawer = () =>
      root!.render(
        <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "dark" }}>
          <PhoneUseCollectorDrawer
            open={openState}
            onClose={() => {
              openState = false;
              renderDrawer();
            }}
            onNavigate={() => {}}
          />
        </UiPreferencesProvider>,
      );

    await flush(() => renderDrawer());
    const startBtn = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      (b.textContent ?? "").includes("自动采集"),
    )!;
    assert.ok(startBtn);
    await flush(() => startBtn.click());
    assert.equal(stopCalls.length, 0);

    const closeBtn = dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭岗位采集面板"]')!;
    await flush(() => closeBtn.click());
    assert.deepEqual(stopCalls, ["sess-runaway-guard"], "closing drawer while running must call /collect/stop once");
  } finally {
    globalThis.fetch = origFetch;
  }
});
