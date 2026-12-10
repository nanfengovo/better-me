import { agentOrigin, captureIdentityLease, ownedFetch } from "../lib/identity";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { AGENT_HOST_DEV_TOKEN } from "./vork-client";
import { captureCanvasFramePng, encodeCanvasToPngBlob } from "./phone-stream-decoder";
import type {
  AndroidMirrorDevice,
  AndroidMirrorStatus,
  DesktopCaptureWindowSource,
  DesktopIphoneMirrorApi,
  HostDeviceMirrorStatus,
  IosStreamEngineStatus,
  MirrorActionKind,
  MirrorControlEvent,
  MirrorCropInsets,
  MirrorDeviceType,
} from "../vite-env";

export type {
  AndroidMirrorDevice,
  AndroidMirrorStatus,
  DesktopCaptureWindowSource,
  DesktopIphoneMirrorApi,
  HostDeviceMirrorStatus,
  IosStreamEngineStatus,
  MirrorActionKind,
  MirrorControlEvent,
  MirrorCropInsets,
  MirrorDeviceType,
};

export { captureCanvasFramePng };

export type MirrorCropMode = "fit" | "full";
export type MirrorConnectionKind = "ws-ios" | "ws-android" | "wireless-mirror" | "usb-video";

/**
 * Trims macOS `iPhone Mirroring.app` window titlebar & subtle window rim when
 * falling back to `getDisplayMedia` capture.
 */
export const IPHONE_MIRROR_FIT_CROP: MirrorCropInsets = {
  top: 0.055,
  bottom: 0.01,
  left: 0.02,
  right: 0.02,
};

export const ZERO_MIRROR_CROP: MirrorCropInsets = {
  top: 0,
  bottom: 0,
  left: 0,
  right: 0,
};

export interface UsbVideoInputOption {
  deviceId: string;
  label: string;
  isLikelyIos: boolean;
}

export interface UnifiedMirrorEnvironmentStatus extends HostDeviceMirrorStatus {
  iosStreamEngine: IosStreamEngineStatus;
  android: AndroidMirrorStatus;
  isElectron: boolean;
  helperReady: boolean;
  helperError?: string;
  remoteControlActive: boolean;
  matchedSourceId: string | null;
  sources: DesktopCaptureWindowSource[];
  hostReachable: boolean;
}

export interface MirrorVideoLayout {
  /** Rendered CSS box of the `<video>` element inside the stage container (px). */
  videoLeft: number;
  videoTop: number;
  videoWidth: number;
  videoHeight: number;
  /** Rendered CSS box of the active cropped sub-region inside the stage container (px). */
  cropBoxLeft: number;
  cropBoxTop: number;
  cropBoxWidth: number;
  cropBoxHeight: number;
}

export interface CapturedMirrorFrame {
  blob: Blob;
  width: number;
  height: number;
  delivery: "clipboard" | "download";
}

export interface DeviceMirrorStreamTicketRequest {
  deviceType: MirrorDeviceType;
  serial?: string;
  maxDim?: number;
  fps?: number;
}

export interface DeviceMirrorStreamTicketResponse {
  ok: boolean;
  ticket: string;
  wsPath: string;
  wsUrl: string;
  deviceType: MirrorDeviceType;
  expiresAt: number;
  error?: string;
}

export interface AndroidWifiConnectResponse {
  ok: boolean;
  output?: string;
  error?: string;
  status?: HostDeviceMirrorStatus;
}

export interface MirrorStreamMetaMessage {
  type: "meta";
  deviceType: MirrorDeviceType;
  deviceName: string;
  width: number;
  height: number;
  windowWidth?: number;
  windowHeight?: number;
  codec: "h264";
  fps: number;
  remoteControlSupported: boolean;
  permissions?: {
    screenRecording?: "granted" | "denied" | "unknown";
    accessibility?: "granted" | "denied" | "unknown";
  };
}

export interface HideNativeMirrorWindowOptions {
  parkX?: number;
  parkY?: number;
}

export interface HideNativeMirrorWindowResponse {
  ok: boolean;
  activatedApp?: string;
  error?: string;
}

export interface ShowNativeMirrorWindowResponse {
  ok: boolean;
  error?: string;
}

export interface MirrorStreamStatusMessage {
  type: "status";
  state: "connecting" | "streaming" | "reconnecting" | "ended" | "error";
  message?: string;
  errorCode?: string;
}

export interface MirrorStreamControlAckMessage {
  type: "control-ack";
  ok: boolean;
  error?: string;
}

export interface MirrorStreamPongMessage {
  type: "pong";
}

export type MirrorServerMessage =
  | MirrorStreamMetaMessage
  | MirrorStreamStatusMessage
  | MirrorStreamControlAckMessage
  | MirrorStreamPongMessage;

export type MirrorWsClientMessage =
  | { type: "pointerDown"; nx: number; ny: number; button?: "left" | "right" }
  | { type: "pointerMove"; nx: number; ny: number; buttons?: number }
  | { type: "pointerUp"; nx: number; ny: number; button?: "left" | "right" }
  | { type: "wheel"; nx: number; ny: number; deltaX: number; deltaY: number }
  | { type: "tap"; nx: number; ny: number; button?: "left" | "right" }
  | { type: "swipe"; fromX: number; fromY: number; toX: number; toY: number; durationMs?: number }
  | {
      type: "key";
      key: string;
      code?: string;
      text?: string;
      meta?: boolean;
      ctrl?: boolean;
      alt?: boolean;
      shift?: boolean;
    }
  | { type: "text"; text: string }
  | { type: "action"; action: MirrorActionKind }
  | { type: "setSingleWindow"; enabled: boolean }
  | { type: "syncAnchor"; screenX: number; screenY: number; width: number; height: number }
  | { type: "ping" };

export interface PhoneMirrorWsSessionCallbacks {
  onOpen?: () => void;
  onMeta?: (msg: MirrorStreamMetaMessage) => void;
  onStatus?: (msg: MirrorStreamStatusMessage) => void;
  onControlAck?: (msg: MirrorStreamControlAckMessage) => void;
  onPong?: () => void;
  onBinaryFrame?: (buffer: ArrayBuffer) => void;
  onClose?: (event: { code: number; reason: string; wasClean: boolean }) => void;
  onError?: (error: Error) => void;
  WebSocketCtor?: typeof WebSocket;
}

const DEFAULT_IOS_STREAM_ENGINE: IosStreamEngineStatus = {
  screenCaptureKitAvailable: false,
  helperBinaryReady: false,
  windowBounds: null,
};

const DEFAULT_ANDROID_STATUS: AndroidMirrorStatus = {
  adbInstalled: false,
  scrcpyInstalled: false,
  scrcpyVersion: null,
  scrcpyServerPath: null,
  devices: [],
};

function normalizeIosStreamEngine(raw?: IosStreamEngineStatus): IosStreamEngineStatus {
  if (!raw) return { ...DEFAULT_IOS_STREAM_ENGINE };
  return {
    screenCaptureKitAvailable: Boolean(raw.screenCaptureKitAvailable),
    helperBinaryReady: Boolean(raw.helperBinaryReady),
    windowBounds: raw.windowBounds ?? null,
  };
}

function normalizeAndroidStatus(raw?: AndroidMirrorStatus): AndroidMirrorStatus {
  if (!raw) return { ...DEFAULT_ANDROID_STATUS, devices: [] };
  return {
    adbInstalled: Boolean(raw.adbInstalled),
    scrcpyInstalled: Boolean(raw.scrcpyInstalled),
    scrcpyVersion: raw.scrcpyVersion ?? null,
    scrcpyServerPath: raw.scrcpyServerPath ?? null,
    devices: Array.isArray(raw.devices) ? raw.devices : [],
  };
}

function authHeader(): Record<string, string> {
  const connection = readRuntimeConnection();
  if (connection?.agentToken) return { Authorization: `Bearer ${connection.agentToken}` };
  if (connection?.sessionAuth === true) return {};
  return { Authorization: `Bearer ${AGENT_HOST_DEV_TOKEN}` };
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function getDesktopIphoneMirrorApi(): DesktopIphoneMirrorApi | null {
  if (typeof window === "undefined") return null;
  return window.desktopApi?.iphoneMirror ?? null;
}

export function detectClientPlatform(): string {
  if (typeof window !== "undefined" && window.desktopApi?.platform) {
    return window.desktopApi.platform;
  }
  if (typeof navigator !== "undefined") {
    const ua = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
    if (/(iPhone|iPad|iPod)/i.test(ua)) return "ios";
    if (/(Mac|Darwin)/i.test(ua)) return "darwin";
    if (/Win/i.test(ua)) return "win32";
    if (/Linux/i.test(ua)) return "linux";
  }
  return "darwin";
}

export function isMacHostPlatform(status?: Pick<HostDeviceMirrorStatus, "platform"> | null): boolean {
  const plat = status?.platform || detectClientPlatform();
  return plat === "darwin";
}

export function createFallbackMirrorStatus(
  isElectron = Boolean(getDesktopIphoneMirrorApi()),
): UnifiedMirrorEnvironmentStatus {
  return {
    platform: detectClientPlatform(),
    iphoneMirroringAppInstalled: false,
    iphoneMirroringRunning: false,
    iphoneMirroringWindowFound: false,
    iphoneMirroringBundleId: "com.apple.ScreenContinuity",
    quickTimeInstalled: false,
    usbIosDevices: [],
    permissions: {
      screenRecording: "unknown",
      accessibility: "unknown",
    },
    iosStreamEngine: { ...DEFAULT_IOS_STREAM_ENGINE },
    android: { ...DEFAULT_ANDROID_STATUS, devices: [] },
    checkedAt: Date.now(),
    isElectron,
    helperReady: false,
    remoteControlActive: false,
    matchedSourceId: null,
    sources: [],
    hostReachable: false,
  };
}

function isSyntheticInvalidHost(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location?.hostname ?? "";
  return host.endsWith(".invalid");
}

export async function fetchHostDeviceMirrorStatus(
  signal?: AbortSignal,
  fetcher?: typeof fetch,
  mode: "fresh" | "cached" = "fresh",
): Promise<HostDeviceMirrorStatus> {
  const timeoutSignal = AbortSignal.timeout(4000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/device-mirror/status${mode === "cached" ? "?cached=1" : ""}`,
    {
      headers: authHeader(),
      signal: combinedSignal,
    },
    fetcher,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(errBody.message || errBody.error || `Device mirror status HTTP ${res.status}`);
  }
  return (await res.json()) as HostDeviceMirrorStatus;
}

export async function launchHostDeviceMirrorApp(
  target: "iphone-mirroring" | "quicktime" = "iphone-mirroring",
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ ok: boolean; launched: string; error?: string; status?: HostDeviceMirrorStatus }> {
  const timeoutSignal = AbortSignal.timeout(5000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/device-mirror/launch`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeader(),
      },
      body: JSON.stringify({ target }),
      signal: combinedSignal,
    },
    fetcher,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(errBody.message || errBody.error || `Launch device mirror HTTP ${res.status}`);
  }
  return (await res.json()) as { ok: boolean; launched: string; error?: string; status?: HostDeviceMirrorStatus };
}

export async function connectAndroidWifiDevice(
  address: string,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<AndroidWifiConnectResponse> {
  const trimmed = address.trim();
  if (!/^[a-zA-Z0-9.-]+:\d{1,5}$/.test(trimmed)) {
    return {
      ok: false,
      error: "请输入正确的无线调试地址，例如 192.168.1.88:5555",
    };
  }
  const timeoutSignal = AbortSignal.timeout(8000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/device-mirror/android/connect`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeader(),
      },
      body: JSON.stringify({ address: trimmed }),
      signal: combinedSignal,
    },
    fetcher,
  );
  const body = (await res.json().catch(() => ({}))) as Partial<AndroidWifiConnectResponse> & {
    message?: string;
  };
  if (!res.ok) {
    return {
      ok: false,
      output: body.output,
      error: body.error || body.message || `Android Wi-Fi connect HTTP ${res.status}`,
      status: body.status,
    };
  }
  return {
    ok: Boolean(body.ok),
    output: body.output,
    error: body.error,
    status: body.status,
  };
}

export async function requestDeviceMirrorStreamTicket(
  params: DeviceMirrorStreamTicketRequest,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<DeviceMirrorStreamTicketResponse> {
  const timeoutSignal = AbortSignal.timeout(6000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const resolvedParams: DeviceMirrorStreamTicketRequest = {
    ...params,
    maxDim: params.maxDim ?? (params.deviceType === "ios-continuity" ? 2160 : 1280),
  };
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/device-mirror/stream-ticket`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeader(),
      },
      body: JSON.stringify(resolvedParams),
      signal: combinedSignal,
    },
    fetcher,
  );
  const body = (await res.json().catch(() => ({}))) as Partial<DeviceMirrorStreamTicketResponse> & {
    message?: string;
  };
  if (!res.ok || !body.ok || !body.ticket) {
    throw new Error(body.error || body.message || `Stream ticket HTTP ${res.status}`);
  }
  return {
    ok: true,
    ticket: body.ticket,
    wsPath: body.wsPath || `/api/v1/agent/device-mirror/stream?ticket=${encodeURIComponent(body.ticket)}`,
    wsUrl: body.wsUrl || "",
    deviceType: body.deviceType ?? params.deviceType,
    expiresAt: typeof body.expiresAt === "number" ? body.expiresAt : Date.now() + 30_000,
  };
}

function isAbortSignalLike(value: unknown): value is AbortSignal {
  return Boolean(value && typeof value === "object" && "aborted" in value);
}

export async function hideNativeMirrorWindow(
  optionsOrSignal?: HideNativeMirrorWindowOptions | AbortSignal,
  signalOrFetcher?: AbortSignal | typeof fetch,
  maybeFetcher?: typeof fetch,
): Promise<HideNativeMirrorWindowResponse> {
  let options: HideNativeMirrorWindowOptions | undefined;
  let signal: AbortSignal | undefined;
  let fetcher: typeof fetch | undefined;

  if (isAbortSignalLike(optionsOrSignal)) {
    signal = optionsOrSignal;
    if (typeof signalOrFetcher === "function") {
      fetcher = signalOrFetcher;
    }
  } else {
    options = optionsOrSignal;
    if (isAbortSignalLike(signalOrFetcher)) {
      signal = signalOrFetcher;
      fetcher = maybeFetcher;
    } else if (typeof signalOrFetcher === "function") {
      fetcher = signalOrFetcher;
    } else {
      fetcher = maybeFetcher;
    }
  }

  if (isSyntheticInvalidHost() && !fetcher) {
    return { ok: false };
  }
  try {
    const timeoutSignal = AbortSignal.timeout(4000);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const payload =
      options &&
      typeof options.parkX === "number" &&
      Number.isFinite(options.parkX) &&
      typeof options.parkY === "number" &&
      Number.isFinite(options.parkY)
        ? { parkX: Math.round(options.parkX), parkY: Math.round(options.parkY) }
        : {};
    const res = await ownedFetch(
      `${agentOrigin()}/api/v1/agent/device-mirror/hide-native`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeader(),
        },
        body: JSON.stringify(payload),
        signal: combinedSignal,
      },
      fetcher,
    );
    const body = (await res.json().catch(() => ({}))) as Partial<HideNativeMirrorWindowResponse> & {
      message?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        error: body.error || body.message || `Hide native mirror HTTP ${res.status}`,
      };
    }
    return {
      ok: Boolean(body.ok ?? true),
      activatedApp: body.activatedApp,
      error: body.error,
    };
  } catch {
    return { ok: false };
  }
}

export async function showNativeMirrorWindow(
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<ShowNativeMirrorWindowResponse> {
  if (isSyntheticInvalidHost() && !fetcher) {
    return { ok: false };
  }
  try {
    const timeoutSignal = AbortSignal.timeout(4000);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const res = await ownedFetch(
      `${agentOrigin()}/api/v1/agent/device-mirror/show-native`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeader(),
        },
        body: JSON.stringify({}),
        signal: combinedSignal,
      },
      fetcher,
    );
    const body = (await res.json().catch(() => ({}))) as Partial<ShowNativeMirrorWindowResponse> & {
      message?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        error: body.error || body.message || `Show native mirror HTTP ${res.status}`,
      };
    }
    return {
      ok: Boolean(body.ok ?? true),
      error: body.error,
    };
  } catch {
    return { ok: false };
  }
}

const DEFAULT_DIRECT_DEV_ORIGINS = new Set([
  "http://127.0.0.1:5173",
  "http://localhost:5173",
  "http://127.0.0.1:5193",
]);

export function resolveMirrorWebSocketUrl(
  ticket: Pick<DeviceMirrorStreamTicketResponse, "wsUrl" | "wsPath">,
  options?: { isDev?: boolean; pageOrigin?: string },
): string {
  const isDev = options?.isDev ?? Boolean(import.meta.env?.DEV);
  const pageOrigin = options?.pageOrigin ?? (typeof window !== "undefined" ? window.location?.origin : undefined);
  const isFallbackLoopbackDevOrigin = Boolean(
    isDev
    && pageOrigin
    && /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/i.test(pageOrigin)
    && !DEFAULT_DIRECT_DEV_ORIGINS.has(pageOrigin),
  );
  if (isFallbackLoopbackDevOrigin && ticket.wsPath) {
    const wsOrigin = pageOrigin!.replace(/^http:\/\//i, "ws://");
    const normalizedPath = ticket.wsPath.startsWith("/") ? ticket.wsPath : `/${ticket.wsPath}`;
    return `${wsOrigin}${normalizedPath}`;
  }
  if (ticket.wsUrl && /^wss?:\/\//i.test(ticket.wsUrl)) {
    return ticket.wsUrl;
  }
  const baseOrigin = agentOrigin();
  const wsOrigin = baseOrigin.replace(/^http:\/\//i, "ws://").replace(/^https:\/\//i, "wss://");
  const normalizedPath = ticket.wsPath.startsWith("/") ? ticket.wsPath : `/${ticket.wsPath}`;
  return `${wsOrigin}${normalizedPath}`;
}

export class PhoneMirrorWsSession {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private closedByClient = false;
  private blobDecodeChain: Promise<void> = Promise.resolve();
  private identityAbortCleanup: (() => void) | undefined;

  constructor(
    readonly url: string,
    private readonly callbacks: PhoneMirrorWsSessionCallbacks,
  ) {
    const lease = captureIdentityLease();
    const WsCtor = callbacks.WebSocketCtor ?? globalThis.WebSocket;
    if (typeof WsCtor !== "function") {
      throw new Error("当前环境不支持 WebSocket 实时镜像通道");
    }
    const ws = new WsCtor(url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    const onIdentityAbort = () => {
      this.close();
    };
    if (lease.signal.aborted) {
      this.close();
    } else {
      lease.signal.addEventListener("abort", onIdentityAbort, { once: true });
      this.identityAbortCleanup = () => {
        lease.signal.removeEventListener("abort", onIdentityAbort);
      };
    }

    ws.onopen = () => {
      if (this.closedByClient) return;
      this.startHeartbeat();
      this.callbacks.onOpen?.();
    };

    ws.onmessage = (event: MessageEvent) => {
      if (this.closedByClient) return;
      const data = event.data;
      if (typeof data === "string") {
        this.handleTextMessage(data);
        return;
      }
      if (data instanceof ArrayBuffer) {
        this.callbacks.onBinaryFrame?.(data);
        return;
      }
      if (ArrayBuffer.isView(data)) {
        const copy = new Uint8Array(data.byteLength);
        copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        this.callbacks.onBinaryFrame?.(copy.buffer);
        return;
      }
      if (typeof Blob !== "undefined" && data instanceof Blob) {
        this.blobDecodeChain = this.blobDecodeChain
          .then(() => data.arrayBuffer())
          .then((buf) => {
            if (!this.closedByClient) {
              this.callbacks.onBinaryFrame?.(buf);
            }
          })
          .catch(() => {
            /* Keep H.264 Blob decode queue intact if a single Blob read fails. */
          });
      }
    };

    ws.onerror = () => {
      if (this.closedByClient) return;
      this.callbacks.onError?.(new Error("实时镜像 WebSocket 连接异常"));
    };

    ws.onclose = (event: CloseEvent) => {
      this.stopHeartbeat();
      if (this.closedByClient) return;
      this.callbacks.onClose?.({
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
      });
    };
  }

  get isOpen(): boolean {
    const ws = this.ws;
    if (!ws) return false;
    const openState = typeof WebSocket !== "undefined" ? WebSocket.OPEN : 1;
    return ws.readyState === openState;
  }

  send(message: MirrorWsClientMessage): boolean {
    if (!this.ws || !this.isOpen) return false;
    try {
      this.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    this.closedByClient = true;
    this.identityAbortCleanup?.();
    this.identityAbortCleanup = undefined;
    this.stopHeartbeat();
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      ws.close();
    } catch {
      /* Ignore close errors */
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      this.send({ type: "ping" });
    }, 15_000);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== undefined) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
  }

  private handleTextMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || !("type" in parsed)) return;
    const msg = parsed as MirrorServerMessage;
    switch (msg.type) {
      case "meta":
        this.callbacks.onMeta?.(msg);
        break;
      case "status":
        this.callbacks.onStatus?.(msg);
        break;
      case "control-ack":
        this.callbacks.onControlAck?.(msg);
        break;
      case "pong":
        this.callbacks.onPong?.();
        break;
      default:
        break;
    }
  }
}

export async function openHostPrivacySettings(
  pane: "screen-recording" | "accessibility",
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ ok: boolean; pane?: string; error?: string }> {
  const bridge = getDesktopIphoneMirrorApi();
  if (bridge) {
    return bridge.openPrivacySettings(pane);
  }
  const timeoutSignal = AbortSignal.timeout(3500);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/device-mirror/open-privacy`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeader(),
      },
      body: JSON.stringify({ pane }),
      signal: combinedSignal,
    },
    fetcher,
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(errBody.message || errBody.error || `Open privacy HTTP ${res.status}`);
  }
  return (await res.json()) as { ok: boolean; pane?: string; error?: string };
}

export async function probeMirrorEnvironment(
  signal?: AbortSignal,
  fetcher?: typeof fetch,
  mode: "fresh" | "cached" = "fresh",
): Promise<UnifiedMirrorEnvironmentStatus> {
  const bridge = getDesktopIphoneMirrorApi();
  if (bridge) {
    try {
      const hostPromise =
        isSyntheticInvalidHost() && !fetcher
          ? Promise.resolve<HostDeviceMirrorStatus | null>(null)
          : fetchHostDeviceMirrorStatus(signal, fetcher, mode).catch(() => null);
      const [desktopStatus, hostStatus] = await Promise.all([bridge.getStatus(), hostPromise]);
      const mergedIosEngine = normalizeIosStreamEngine(
        hostStatus?.iosStreamEngine ?? desktopStatus.iosStreamEngine,
      );
      const mergedAndroid = normalizeAndroidStatus(
        hostStatus?.android ?? desktopStatus.android,
      );
      return {
        ...desktopStatus,
        iphoneMirroringRunning:
          desktopStatus.iphoneMirroringRunning || Boolean(hostStatus?.iphoneMirroringRunning),
        iphoneMirroringWindowFound:
          desktopStatus.iphoneMirroringWindowFound || Boolean(hostStatus?.iphoneMirroringWindowFound),
        iosStreamEngine: mergedIosEngine,
        android: mergedAndroid,
        isElectron: true,
        hostReachable: Boolean(hostStatus) || true,
      };
    } catch {
      return createFallbackMirrorStatus(true);
    }
  }

  // Skip real network DNS calls in RFC 6761 `.invalid` synthetic DOM harnesses unless a custom fetcher was supplied.
  if (isSyntheticInvalidHost() && !fetcher) {
    return createFallbackMirrorStatus(false);
  }

  try {
    const hostStatus = await fetchHostDeviceMirrorStatus(signal, fetcher, mode);
    return {
      ...hostStatus,
      iosStreamEngine: normalizeIosStreamEngine(hostStatus.iosStreamEngine),
      android: normalizeAndroidStatus(hostStatus.android),
      isElectron: false,
      helperReady: Boolean(hostStatus.iosStreamEngine?.helperBinaryReady),
      remoteControlActive: false,
      matchedSourceId: null,
      sources: [],
      hostReachable: true,
    };
  } catch {
    return createFallbackMirrorStatus(false);
  }
}

function classifyIosVideoLabel(label: string): { isLikelyIos: boolean; rank: number } {
  const trimmed = label.trim();
  if (!trimmed) return { isLikelyIos: false, rank: 3 };
  const isBuiltInMacCam = /\b(facetime|built-in|isight|macbook|imac\s*camera|studio\s*display\s*camera)\b/i.test(
    trimmed,
  );
  if (/\b(iphone|ipad|ipod|ios|screen\s*continuity)\b/i.test(trimmed)) {
    return { isLikelyIos: true, rank: 0 };
  }
  if (!isBuiltInMacCam && /\b(continuity|apple\s*mobile|usb\s*capture|capture\s*card|uvc)\b/i.test(trimmed)) {
    return { isLikelyIos: true, rank: 1 };
  }
  return { isLikelyIos: false, rank: isBuiltInMacCam ? 4 : 2 };
}

export async function enumerateUsbVideoInputs(): Promise<UsbVideoInputOption[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoDevices = devices.filter((d) => d.kind === "videoinput");
    return videoDevices
      .map((dev, index) => {
        const cleanLabel = dev.label.trim() || `USB / 摄像头输入 #${index + 1}`;
        const { isLikelyIos, rank } = classifyIosVideoLabel(dev.label);
        return {
          deviceId: dev.deviceId,
          label: cleanLabel,
          isLikelyIos,
          rank,
          index,
        };
      })
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map(({ deviceId, label, isLikelyIos }) => ({ deviceId, label, isLikelyIos }));
  } catch {
    return [];
  }
}

export async function connectElectronWirelessMirror(preferredSourceId?: string | null): Promise<{
  stream: MediaStream;
  sourceId: string;
}> {
  const bridge = getDesktopIphoneMirrorApi();
  if (!bridge) {
    throw new Error("Electron mirror bridge unavailable");
  }
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("当前运行环境不支持屏幕窗口捕获 (getDisplayMedia)");
  }

  let sourceId = preferredSourceId ?? null;
  if (!sourceId) {
    const status = await bridge.getStatus();
    sourceId =
      status.matchedSourceId ??
      status.sources.find((s) => s.isIphoneMirroring)?.id ??
      null;
  }

  if (!sourceId) {
    const launched = await bridge.launchMirroringApp("iphone-mirroring");
    if (!launched.ok && launched.error) {
      throw new Error(launched.error);
    }
    sourceId = launched.matchedSourceId;
  }

  if (!sourceId) {
    const windows = await bridge.listCaptureWindows();
    sourceId =
      windows.find((w) => w.isIphoneMirroring)?.id ??
      windows.find((w) => w.isQuickTime)?.id ??
      null;
  }

  if (!sourceId) {
    throw new Error("未检测到 macOS「iPhone 镜像」窗口，请确认手机在附近且已登录同一 Apple 账号，并授予屏幕录制权限。");
  }

  const armed = await bridge.armDisplayCapture(sourceId);
  if (!armed) {
    bridge.disarmCapture();
    throw new Error("桌面窗口捕获授权令牌未能就绪，请重试。");
  }

  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 60 } },
      audio: false,
    });
    return { stream, sourceId };
  } catch (err) {
    bridge.disarmCapture();
    throw err;
  }
}

/**
 * MUST be called synchronously inside a user click handler in Web browsers
 * so Chromium's transient user activation never expires before `getDisplayMedia`.
 */
export function requestWebDisplayMirrorStream(): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
    return Promise.reject(new Error("当前浏览器不支持屏幕共享捕获 (getDisplayMedia)"));
  }
  return navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: 60 } },
    audio: false,
  });
}

export async function connectUsbMirrorStream(deviceId?: string): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("当前环境不支持 USB 视频输入捕获 (getUserMedia)");
  }
  const bridge = getDesktopIphoneMirrorApi();
  const constraints: MediaStreamConstraints = {
    video: deviceId
      ? { deviceId: { exact: deviceId }, frameRate: { ideal: 60 } }
      : { frameRate: { ideal: 60 } },
    audio: false,
  };

  if (bridge) {
    const armed = await bridge.armUsbVideoCapture();
    if (!armed) {
      bridge.disarmCapture();
      throw new Error("USB 视频采集授权未能就绪，请重试。");
    }
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      bridge.disarmCapture();
      throw err;
    }
  }

  return navigator.mediaDevices.getUserMedia(constraints);
}

/**
 * Computes the exact `<video>` placement and cropped content rectangle inside a
 * stage of size `(stageWidth, stageHeight)`.
 */
export function computeMirrorVideoLayout(
  stageWidth: number,
  stageHeight: number,
  videoWidth: number,
  videoHeight: number,
  crop: MirrorCropInsets,
  mode: MirrorCropMode,
): MirrorVideoLayout {
  const cw = Math.max(1, stageWidth);
  const ch = Math.max(1, stageHeight);
  const safeTop = clamp(crop.top, 0, 0.35);
  const safeBottom = clamp(crop.bottom, 0, 0.35);
  const safeLeft = clamp(crop.left, 0, 0.35);
  const safeRight = clamp(crop.right, 0, 0.35);
  const fracW = Math.max(0.2, 1 - safeLeft - safeRight);
  const fracH = Math.max(0.2, 1 - safeTop - safeBottom);

  const vw = videoWidth > 0 ? videoWidth : cw / fracW;
  const vh = videoHeight > 0 ? videoHeight : ch / fracH;
  const croppedW = vw * fracW;
  const croppedH = vh * fracH;

  const scaleContain = Math.min(cw / croppedW, ch / croppedH);
  const scaleCover = Math.max(cw / croppedW, ch / croppedH);
  const scale =
    mode === "full"
      ? scaleContain
      : scaleCover <= scaleContain * 1.055
        ? scaleCover
        : scaleContain * 1.02;

  const cropBoxWidth = croppedW * scale;
  const cropBoxHeight = croppedH * scale;
  const cropBoxLeft = (cw - cropBoxWidth) * 0.5;
  const cropBoxTop = (ch - cropBoxHeight) * 0.5;

  const fullVideoWidth = vw * scale;
  const fullVideoHeight = vh * scale;
  const videoLeft = cropBoxLeft - vw * safeLeft * scale;
  const videoTop = cropBoxTop - vh * safeTop * scale;

  return {
    videoLeft,
    videoTop,
    videoWidth: fullVideoWidth,
    videoHeight: fullVideoHeight,
    cropBoxLeft,
    cropBoxTop,
    cropBoxWidth,
    cropBoxHeight,
  };
}

/**
 * Maps a client pointer coordinate `(clientX, clientY)` to exact normalized `(nx, ny)`
 * within `[0, 1]` of the active cropped region.
 */
export function computeNormalizedMirrorPoint(
  clientX: number,
  clientY: number,
  stageRect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  videoWidth: number,
  videoHeight: number,
  crop: MirrorCropInsets,
  mode: MirrorCropMode,
): { nx: number; ny: number } {
  if (stageRect.width <= 0 || stageRect.height <= 0) {
    return { nx: 0.5, ny: 0.5 };
  }
  const layout = computeMirrorVideoLayout(
    stageRect.width,
    stageRect.height,
    videoWidth,
    videoHeight,
    crop,
    mode,
  );
  const localX = clientX - stageRect.left;
  const localY = clientY - stageRect.top;
  const nx = clamp((localX - layout.cropBoxLeft) / Math.max(1, layout.cropBoxWidth), 0, 1);
  const ny = clamp((localY - layout.cropBoxTop) / Math.max(1, layout.cropBoxHeight), 0, 1);
  return {
    nx: Math.round(nx * 10000) / 10000,
    ny: Math.round(ny * 10000) / 10000,
  };
}

function triggerPngDownload(blob: Blob): void {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = `iphone-mirror-${stamp}.png`;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      /* Ignore revoke errors in synthetic DOMs */
    }
  }, 1000);
}

/**
 * Captures the live `<video>` frame (honoring crop insets) to an offscreen `<canvas>`,
 * encodes PNG, and copies to clipboard (falling back to `.png` file download).
 */
export async function captureLiveVideoFramePng(
  video: HTMLVideoElement,
  crop: MirrorCropInsets,
): Promise<CapturedMirrorFrame> {
  const rawW = video.videoWidth > 0 ? video.videoWidth : 1080;
  const rawH = video.videoHeight > 0 ? video.videoHeight : 2340;

  const safeTop = clamp(crop.top, 0, 0.35);
  const safeBottom = clamp(crop.bottom, 0, 0.35);
  const safeLeft = clamp(crop.left, 0, 0.35);
  const safeRight = clamp(crop.right, 0, 0.35);

  const sx = Math.round(rawW * safeLeft);
  const sy = Math.round(rawH * safeTop);
  const sw = Math.max(1, Math.round(rawW * (1 - safeLeft - safeRight)));
  const sh = Math.max(1, Math.round(rawH * (1 - safeTop - safeBottom)));

  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("无法创建 2D 画布上下文以截取镜像帧");
  }

  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
  const blob = await encodeCanvasToPngBlob(canvas);

  const ClipboardItemCtor = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (
    ClipboardItemCtor &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  ) {
    try {
      await navigator.clipboard.write([new ClipboardItemCtor({ "image/png": blob })]);
      return { blob, width: sw, height: sh, delivery: "clipboard" };
    } catch {
      // Fall through to PNG download fallback
    }
  }

  triggerPngDownload(blob);
  return { blob, width: sw, height: sh, delivery: "download" };
}
