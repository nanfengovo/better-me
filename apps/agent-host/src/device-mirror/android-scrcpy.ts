import { execFile as nodeExecFile, spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync as nodeExistsSync, realpathSync as nodeRealpathSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { MirrorClientControlMessage, MirrorWsConnection } from "./ws-server.js";

export interface AndroidDeviceInfo {
  serial: string;
  state: string;
  model?: string;
  product?: string;
  transport: "usb" | "wifi";
}

export interface AndroidMirrorStatus {
  adbInstalled: boolean;
  scrcpyInstalled: boolean;
  scrcpyVersion: string | null;
  scrcpyServerPath: string | null;
  devices: AndroidDeviceInfo[];
}

export interface AndroidExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface AndroidScrcpyEngineDeps {
  existsSync?: (target: string) => boolean;
  realpathSync?: (target: string) => string;
  execFile?: (file: string, args: readonly string[], options: { timeoutMs: number }) => Promise<AndroidExecResult>;
  spawnProcess?: (file: string, args: readonly string[]) => ChildProcess;
  connectTcp?: (port: number, host: string) => net.Socket;
  allocateLocalPort?: () => Promise<number>;
  env?: NodeJS.ProcessEnv;
}

export const STRICT_ADB_WIFI_ADDRESS_RE = /^[a-zA-Z0-9.-]+:\d{1,5}$/;
const SAFE_ADB_SERIAL_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

function buildAndroidToolEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const extraPaths = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(os.homedir(), "Library/Android/sdk/platform-tools"),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  const existingPath = baseEnv.PATH ? baseEnv.PATH.split(path.delimiter) : [];
  const mergedPath = [...new Set([...extraPaths, ...existingPath.filter(Boolean)])].join(path.delimiter);
  return {
    PATH: mergedPath,
    HOME: os.homedir(),
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    ...(baseEnv.ADB_SERVER_SOCKET ? { ADB_SERVER_SOCKET: baseEnv.ADB_SERVER_SOCKET } : {}),
    ...(baseEnv.ANDROID_SERIAL ? { ANDROID_SERIAL: baseEnv.ANDROID_SERIAL } : {}),
  };
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  { timeoutMs }: { timeoutMs: number },
): Promise<AndroidExecResult> {
  return new Promise((resolve) => {
    nodeExecFile(
      file,
      [...args],
      {
        timeout: Math.min(Math.max(200, timeoutMs), 20_000),
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: buildAndroidToolEnv(),
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
          return;
        }
        const rawCode = (error as NodeJS.ErrnoException & { code?: number | string }).code;
        resolve({
          code: typeof rawCode === "number" ? rawCode : 1,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? error.message ?? ""),
        });
      },
    );
  });
}

async function defaultAllocateLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

export function isValidAdbWifiAddress(address: string): boolean {
  if (typeof address !== "string" || address.startsWith("-") || !STRICT_ADB_WIFI_ADDRESS_RE.test(address)) {
    return false;
  }
  const colonIdx = address.lastIndexOf(":");
  const host = address.slice(0, colonIdx);
  const port = Number.parseInt(address.slice(colonIdx + 1), 10);
  if (!host || host.startsWith(".") || host.endsWith(".")) return false;
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function parseScrcpyVersionOutput(output: string): string | null {
  const match = output.match(/\bscrcpy\s+v?([0-9]+(?:\.[0-9]+){1,3})\b/i);
  return match?.[1] ?? null;
}

export function parseAdbDevicesOutput(stdout: string): AndroidDeviceInfo[] {
  if (!stdout.trim()) return [];
  const devices: AndroidDeviceInfo[] = [];
  const lines = stdout.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const tokens = line.split(/\s+/);
    if (tokens.length < 2) continue;
    const serial = tokens[0]!;
    const state = tokens[1]!;
    if (!SAFE_ADB_SERIAL_RE.test(serial) || serial.startsWith("-")) continue;

    let model: string | undefined;
    let product: string | undefined;
    let hasUsbToken = false;

    for (let i = 2; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (tok.startsWith("model:")) {
        const val = tok.slice("model:".length).replace(/_/g, " ").trim();
        if (val) model = val;
      } else if (tok.startsWith("product:")) {
        const val = tok.slice("product:".length).trim();
        if (val) product = val;
      } else if (tok.startsWith("usb:")) {
        hasUsbToken = true;
      }
    }

    const isWifi =
      !hasUsbToken &&
      (STRICT_ADB_WIFI_ADDRESS_RE.test(serial) ||
        serial.includes(":") ||
        serial.includes("_adb-tls-connect"));

    devices.push({
      serial,
      state,
      ...(model ? { model } : {}),
      ...(product ? { product } : {}),
      transport: isWifi ? "wifi" : "usb",
    });
  }

  return devices;
}

// ── Official scrcpy 2.x / 3.x / 4.x Protocol Demuxer & Binary Control Encoder ─

// scrcpy 2.x / 3.x packet flags
const V3_PACKET_FLAG_CONFIG = 1n << 63n;
const V3_PACKET_FLAG_KEY_FRAME = 1n << 62n;
const V3_PACKET_PTS_MASK = (1n << 62n) - 1n;

// scrcpy >= 4.0 packet flags (verified against scrcpy 4.1 classes.dex Streamer)
const V4_PACKET_FLAG_SESSION = 1n << 63n;
const V4_PACKET_FLAG_CONFIG = 1n << 62n;
const V4_PACKET_FLAG_KEY_FRAME = 1n << 61n;
const V4_PACKET_PTS_MASK = (1n << 61n) - 1n;

export function parseScrcpyMajorVersion(version?: string | null): number {
  if (!version) return 3;
  const first = version.trim().replace(/^v/i, "").split(".")[0] ?? "";
  const major = Number.parseInt(first, 10);
  return Number.isFinite(major) && major > 0 ? major : 3;
}

export interface ScrcpyCodecMeta {
  deviceName: string;
  codecId: number;
  width: number;
  height: number;
  reset?: boolean;
}

export class ScrcpyVideoStreamDemuxer {
  private stage: "dummy" | "device_meta" | "codec_meta" | "frames" = "dummy";
  private buffer: Buffer = Buffer.alloc(0);
  private deviceName = "Android";
  private codecId = 0x68323634;
  private cachedConfigAnnexB: Buffer | null = null;
  private readonly protocolV4: boolean;

  constructor(
    private readonly handlers: {
      onDummyByte?: () => void;
      onMeta: (meta: ScrcpyCodecMeta) => void;
      onFrame: (frame: { flags: number; ptsMs: number; annexB: Buffer }) => void;
    },
    options?: { scrcpyVersion?: string | null },
  ) {
    this.protocolV4 = parseScrcpyMajorVersion(options?.scrcpyVersion) >= 4;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (true) {
      if (this.stage === "dummy") {
        if (this.buffer.length < 1) return;
        this.buffer = this.buffer.subarray(1);
        this.stage = "device_meta";
        this.handlers.onDummyByte?.();
        continue;
      }

      if (this.stage === "device_meta") {
        if (this.buffer.length < 64) return;
        const rawName = this.buffer.subarray(0, 64);
        this.buffer = this.buffer.subarray(64);
        const nulIdx = rawName.indexOf(0);
        const cleanName = (nulIdx >= 0 ? rawName.subarray(0, nulIdx) : rawName).toString("utf8").trim();
        this.deviceName = cleanName || "Android";
        this.stage = "codec_meta";
        continue;
      }

      if (this.stage === "codec_meta") {
        if (this.protocolV4) {
          // scrcpy >= 4.0: writeVideoHeader writes ONLY 4-byte codecId; width/height arrive via PACKET_FLAG_SESSION.
          if (this.buffer.length < 4) return;
          this.codecId = this.buffer.readUInt32BE(0);
          this.buffer = this.buffer.subarray(4);
          this.stage = "frames";
          continue;
        }

        // scrcpy 2.x / 3.x: 12-byte [codecId: u32BE, width: u32BE, height: u32BE]
        if (this.buffer.length < 12) return;
        const codecId = this.buffer.readUInt32BE(0);
        const width = this.buffer.readUInt32BE(4);
        const height = this.buffer.readUInt32BE(8);
        this.codecId = codecId;
        this.buffer = this.buffer.subarray(12);
        this.stage = "frames";
        this.handlers.onMeta({
          deviceName: this.deviceName,
          codecId,
          width,
          height,
        });
        continue;
      }

      if (this.buffer.length < 12) return;
      const ptsAndFlags = this.buffer.readBigUInt64BE(0);

      if (this.protocolV4 && (ptsAndFlags & V4_PACKET_FLAG_SESSION) !== 0n) {
        // scrcpy >= 4.0 writeSessionMeta(width, height, reset):
        // [0x80000000 | reset : u32BE, width : u32BE, height : u32BE] (12 bytes total, no payload)
        const flagsAndReset = this.buffer.readUInt32BE(0);
        const width = this.buffer.readUInt32BE(4);
        const height = this.buffer.readUInt32BE(8);
        const reset = (flagsAndReset & 0x01) !== 0;
        this.buffer = this.buffer.subarray(12);
        if (reset) {
          this.cachedConfigAnnexB = null;
        }
        this.handlers.onMeta({
          deviceName: this.deviceName,
          codecId: this.codecId,
          width,
          height,
          ...(reset ? { reset: true } : {}),
        });
        continue;
      }

      const packetSize = this.buffer.readUInt32BE(8);
      if (packetSize > 16 * 1024 * 1024) {
        this.buffer = Buffer.alloc(0);
        return;
      }
      if (this.buffer.length < 12 + packetSize) return;
      const payload = Buffer.from(this.buffer.subarray(12, 12 + packetSize));
      this.buffer = this.buffer.subarray(12 + packetSize);

      const isConfig = this.protocolV4
        ? (ptsAndFlags & V4_PACKET_FLAG_CONFIG) !== 0n
        : (ptsAndFlags & V3_PACKET_FLAG_CONFIG) !== 0n;
      const isKeyframe = this.protocolV4
        ? (ptsAndFlags & V4_PACKET_FLAG_KEY_FRAME) !== 0n
        : (ptsAndFlags & V3_PACKET_FLAG_KEY_FRAME) !== 0n;
      const ptsUs = this.protocolV4
        ? ptsAndFlags & V4_PACKET_PTS_MASK
        : ptsAndFlags & V3_PACKET_PTS_MASK;
      const ptsMs = Number((ptsUs / 1000n) & 0xffffffffn);

      if (isConfig) {
        this.cachedConfigAnnexB = payload;
        continue;
      }

      if (isKeyframe && this.cachedConfigAnnexB) {
        const combined = Buffer.concat([this.cachedConfigAnnexB, payload]);
        this.handlers.onFrame({ flags: 0x03, ptsMs, annexB: combined });
      } else {
        this.handlers.onFrame({ flags: isKeyframe ? 0x01 : 0x00, ptsMs, annexB: payload });
      }
    }
  }
}

// ControlMessage constants (scrcpy >= 2.0 .. 4.x)
const SC_CONTROL_MSG_INJECT_KEYCODE = 0;
const SC_CONTROL_MSG_INJECT_TEXT = 1;
const SC_CONTROL_MSG_INJECT_TOUCH_EVENT = 2;
const SC_CONTROL_MSG_INJECT_SCROLL_EVENT = 3;
const SC_CONTROL_MSG_BACK_OR_SCREEN_ON = 4;
const SC_CONTROL_MSG_SET_CLIPBOARD = 9;

const AKEY_EVENT_ACTION_DOWN = 0;
const AKEY_EVENT_ACTION_UP = 1;

const AMOTION_EVENT_ACTION_DOWN = 0;
const AMOTION_EVENT_ACTION_UP = 1;
const AMOTION_EVENT_ACTION_MOVE = 2;
const AMOTION_EVENT_BUTTON_PRIMARY = 1;
const AMOTION_EVENT_BUTTON_SECONDARY = 2;

// POINTER_ID_GENERIC_FINGER = -1 (uint64 0xFFFFFFFFFFFFFFFF)
const POINTER_ID_GENERIC_FINGER = 0xffffffffffffffffn;

const ANDROID_KEYCODE_HOME = 3;
const ANDROID_KEYCODE_DPAD_UP = 19;
const ANDROID_KEYCODE_DPAD_DOWN = 20;
const ANDROID_KEYCODE_DPAD_LEFT = 21;
const ANDROID_KEYCODE_DPAD_RIGHT = 22;
const ANDROID_KEYCODE_TAB = 61;
const ANDROID_KEYCODE_SPACE = 62;
const ANDROID_KEYCODE_ENTER = 66;
const ANDROID_KEYCODE_DEL = 67;
const ANDROID_KEYCODE_ESCAPE = 111;
const ANDROID_KEYCODE_FORWARD_DEL = 112;
const ANDROID_KEYCODE_MOVE_HOME = 122;
const ANDROID_KEYCODE_MOVE_END = 123;
const ANDROID_KEYCODE_PAGE_UP = 92;
const ANDROID_KEYCODE_PAGE_DOWN = 93;
const ANDROID_KEYCODE_APP_SWITCH = 187;
const ANDROID_KEYCODE_SEARCH = 84;

const ANDROID_META_SHIFT_ON = 0x01;
const ANDROID_META_ALT_ON = 0x02;
const ANDROID_META_CTRL_ON = 0x1000;
const ANDROID_META_META_ON = 0x10000;

function mapDomKeyToAndroidKeycode(key: string, code?: string): number | null {
  switch (key) {
    case "Enter":
    case "Return":
      return ANDROID_KEYCODE_ENTER;
    case "Backspace":
      return ANDROID_KEYCODE_DEL;
    case "Delete":
      return ANDROID_KEYCODE_FORWARD_DEL;
    case "Escape":
      return ANDROID_KEYCODE_ESCAPE;
    case "Tab":
      return ANDROID_KEYCODE_TAB;
    case " ":
    case "Space":
      return ANDROID_KEYCODE_SPACE;
    case "ArrowUp":
      return ANDROID_KEYCODE_DPAD_UP;
    case "ArrowDown":
      return ANDROID_KEYCODE_DPAD_DOWN;
    case "ArrowLeft":
      return ANDROID_KEYCODE_DPAD_LEFT;
    case "ArrowRight":
      return ANDROID_KEYCODE_DPAD_RIGHT;
    case "Home":
      return ANDROID_KEYCODE_MOVE_HOME;
    case "End":
      return ANDROID_KEYCODE_MOVE_END;
    case "PageUp":
      return ANDROID_KEYCODE_PAGE_UP;
    case "PageDown":
      return ANDROID_KEYCODE_PAGE_DOWN;
  }

  if (key.length === 1) {
    const ch = key.toLowerCase().charCodeAt(0);
    if (ch >= 97 && ch <= 122) {
      // 'a' (97) -> KEYCODE_A (29)
      return 29 + (ch - 97);
    }
    if (ch >= 48 && ch <= 57) {
      // '0' (48) -> KEYCODE_0 (7)
      return 7 + (ch - 48);
    }
  }

  if (code) {
    if (code.startsWith("Key") && code.length === 4) {
      const ch = code.charCodeAt(3);
      if (ch >= 65 && ch <= 90) return 29 + (ch - 65);
    }
    if (code.startsWith("Digit") && code.length === 6) {
      const d = code.charCodeAt(5);
      if (d >= 48 && d <= 57) return 7 + (d - 48);
    }
  }

  return null;
}

function encodeKeycodePair(keycode: number, metastate = 0): Buffer {
  const buf = Buffer.allocUnsafe(28);
  // DOWN (14B)
  buf[0] = SC_CONTROL_MSG_INJECT_KEYCODE;
  buf[1] = AKEY_EVENT_ACTION_DOWN;
  buf.writeInt32BE(keycode, 2);
  buf.writeInt32BE(0, 6);
  buf.writeInt32BE(metastate, 10);
  // UP (14B)
  buf[14] = SC_CONTROL_MSG_INJECT_KEYCODE;
  buf[15] = AKEY_EVENT_ACTION_UP;
  buf.writeInt32BE(keycode, 16);
  buf.writeInt32BE(0, 20);
  buf.writeInt32BE(metastate, 24);
  return buf;
}

function encodeTouchMessage(
  action: number,
  nx: number,
  ny: number,
  screenWidth: number,
  screenHeight: number,
  pressure: number,
  actionButton: number,
  buttons: number,
): Buffer {
  const w = Math.min(Math.max(1, Math.trunc(screenWidth)), 0xffff);
  const h = Math.min(Math.max(1, Math.trunc(screenHeight)), 0xffff);
  const x = Math.round(Math.min(Math.max(nx, 0), 1) * (w - 1));
  const y = Math.round(Math.min(Math.max(ny, 0), 1) * (h - 1));

  // Total: 1 + 1 + 8 + 4 + 4 + 2 + 2 + 2 + 4 + 4 = 32 bytes
  const buf = Buffer.allocUnsafe(32);
  buf[0] = SC_CONTROL_MSG_INJECT_TOUCH_EVENT;
  buf[1] = action & 0xff;
  buf.writeBigUInt64BE(POINTER_ID_GENERIC_FINGER, 2);
  buf.writeInt32BE(x, 10);
  buf.writeInt32BE(y, 14);
  buf.writeUInt16BE(w, 18);
  buf.writeUInt16BE(h, 20);
  buf.writeUInt16BE(pressure & 0xffff, 22);
  buf.writeInt32BE(actionButton, 24);
  buf.writeInt32BE(buttons, 28);
  return buf;
}

export function floatToScrcpyI16FixedPoint(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(Math.max(value, -1), 1);
  if (clamped >= 1) return 0x7fff;
  if (clamped <= -1) return -0x8000;
  return Math.round(clamped * 0x7fff);
}

function encodeScrollMessage(
  nx: number,
  ny: number,
  screenWidth: number,
  screenHeight: number,
  deltaX: number,
  deltaY: number,
): Buffer {
  const w = Math.min(Math.max(1, Math.trunc(screenWidth)), 0xffff);
  const h = Math.min(Math.max(1, Math.trunc(screenHeight)), 0xffff);
  const x = Math.round(Math.min(Math.max(nx, 0), 1) * (w - 1));
  const y = Math.round(Math.min(Math.max(ny, 0), 1) * (h - 1));

  // Browser wheel deltaY > 0 means scroll down -> vscroll negative in scrcpy [-1, 1]
  const hNorm = Math.min(Math.max(-deltaX / 120, -1), 1);
  const vNorm = Math.min(Math.max(-deltaY / 120, -1), 1);
  const hFixed = floatToScrcpyI16FixedPoint(hNorm);
  const vFixed = floatToScrcpyI16FixedPoint(vNorm);

  // Total: 1 + 4 + 4 + 2 + 2 + 2 + 2 + 4 = 21 bytes
  const buf = Buffer.allocUnsafe(21);
  buf[0] = SC_CONTROL_MSG_INJECT_SCROLL_EVENT;
  buf.writeInt32BE(x, 1);
  buf.writeInt32BE(y, 5);
  buf.writeUInt16BE(w, 9);
  buf.writeUInt16BE(h, 11);
  buf.writeInt16BE(hFixed, 13);
  buf.writeInt16BE(vFixed, 15);
  buf.writeInt32BE(0, 17);
  return buf;
}

function encodeSetClipboardPaste(text: string, sequence: bigint): Buffer {
  const utf8 = Buffer.from(text, "utf8");
  const slice = utf8.length > 16384 ? utf8.subarray(0, 16384) : utf8;
  // Total: 1 (type=9) + 8 (sequence) + 1 (paste=1) + 4 (len) + payload
  const buf = Buffer.allocUnsafe(14 + slice.length);
  buf[0] = SC_CONTROL_MSG_SET_CLIPBOARD;
  buf.writeBigUInt64BE(sequence, 1);
  buf[9] = 1; // paste = true
  buf.writeUInt32BE(slice.length, 10);
  slice.copy(buf, 14);
  return buf;
}

export function encodeScrcpyControlMessage(
  msg: MirrorClientControlMessage,
  state: {
    width: number;
    height: number;
    pointerDown: boolean;
    clipboardSeq: bigint;
  },
): Buffer | null {
  if (msg.type === "ping" || msg.type === "setSingleWindow" || msg.type === "syncAnchor") return null;

  if (msg.type === "pointerDown") {
    state.pointerDown = true;
    const btn = msg.button === "right" ? AMOTION_EVENT_BUTTON_SECONDARY : AMOTION_EVENT_BUTTON_PRIMARY;
    return encodeTouchMessage(
      AMOTION_EVENT_ACTION_DOWN,
      msg.nx,
      msg.ny,
      state.width,
      state.height,
      0xffff,
      btn,
      btn,
    );
  }

  if (msg.type === "pointerMove") {
    const isDown = msg.buttons !== undefined ? (msg.buttons & 0x03) !== 0 : state.pointerDown;
    if (!isDown) return null; // Finger touch on Android only moves while pressed
    const btn = msg.buttons !== undefined && (msg.buttons & 2) !== 0
      ? AMOTION_EVENT_BUTTON_SECONDARY
      : AMOTION_EVENT_BUTTON_PRIMARY;
    return encodeTouchMessage(
      AMOTION_EVENT_ACTION_MOVE,
      msg.nx,
      msg.ny,
      state.width,
      state.height,
      0xffff,
      0,
      btn,
    );
  }

  if (msg.type === "pointerUp") {
    state.pointerDown = false;
    const btn = msg.button === "right" ? AMOTION_EVENT_BUTTON_SECONDARY : AMOTION_EVENT_BUTTON_PRIMARY;
    return encodeTouchMessage(
      AMOTION_EVENT_ACTION_UP,
      msg.nx,
      msg.ny,
      state.width,
      state.height,
      0x0000,
      btn,
      0,
    );
  }

  if (msg.type === "wheel") {
    return encodeScrollMessage(msg.nx, msg.ny, state.width, state.height, msg.deltaX, msg.deltaY);
  }

  if (msg.type === "text") {
    // ASCII-only short text can use INJECT_TEXT; any Unicode/Chinese uses SET_CLIPBOARD + paste=1!
    const isPureAscii = /^[\x20-\x7e]+$/.test(msg.text) && msg.text.length <= 256;
    if (isPureAscii) {
      const utf8 = Buffer.from(msg.text, "utf8");
      const buf = Buffer.allocUnsafe(5 + utf8.length);
      buf[0] = SC_CONTROL_MSG_INJECT_TEXT;
      buf.writeUInt32BE(utf8.length, 1);
      utf8.copy(buf, 5);
      return buf;
    }
    state.clipboardSeq += 1n;
    return encodeSetClipboardPaste(msg.text, state.clipboardSeq);
  }

  if (msg.type === "action") {
    if (msg.action === "back") {
      return Buffer.from([
        SC_CONTROL_MSG_BACK_OR_SCREEN_ON,
        AKEY_EVENT_ACTION_DOWN,
        SC_CONTROL_MSG_BACK_OR_SCREEN_ON,
        AKEY_EVENT_ACTION_UP,
      ]);
    }
    if (msg.action === "home") {
      return encodeKeycodePair(ANDROID_KEYCODE_HOME);
    }
    if (msg.action === "switcher") {
      return encodeKeycodePair(ANDROID_KEYCODE_APP_SWITCH);
    }
    if (msg.action === "spotlight") {
      return encodeKeycodePair(ANDROID_KEYCODE_SEARCH);
    }
    return null;
  }

  if (msg.type === "key") {
    let meta = 0;
    if (msg.shift) meta |= ANDROID_META_SHIFT_ON;
    if (msg.alt) meta |= ANDROID_META_ALT_ON;
    if (msg.ctrl) meta |= ANDROID_META_CTRL_ON;
    if (msg.meta) meta |= ANDROID_META_META_ON;

    const mapped = mapDomKeyToAndroidKeycode(msg.key, msg.code);
    if (mapped !== null) {
      // Map Cmd+C / Cmd+V / Cmd+A / Cmd+X from macOS to Ctrl+* on Android
      if (msg.meta && !msg.ctrl) {
        meta = (meta & ~ANDROID_META_META_ON) | ANDROID_META_CTRL_ON;
      }
      return encodeKeycodePair(mapped, meta);
    }
    const printable = msg.text ?? (msg.key.length === 1 ? msg.key : "");
    if (printable) {
      if (/^[\x20-\x7e]+$/.test(printable)) {
        const utf8 = Buffer.from(printable, "utf8");
        const buf = Buffer.allocUnsafe(5 + utf8.length);
        buf[0] = SC_CONTROL_MSG_INJECT_TEXT;
        buf.writeUInt32BE(utf8.length, 1);
        utf8.copy(buf, 5);
        return buf;
      }
      state.clipboardSeq += 1n;
      return encodeSetClipboardPaste(printable, state.clipboardSeq);
    }
  }

  return null;
}

export function createAndroidScrcpyEngine(deps: AndroidScrcpyEngineDeps = {}) {
  const existsSync = deps.existsSync ?? nodeExistsSync;
  const realpathSync = deps.realpathSync ?? nodeRealpathSync;
  const execFile = deps.execFile ?? defaultExecFile;
  const env = deps.env ?? process.env;
  const spawnProcess =
    deps.spawnProcess ??
    ((file: string, args: readonly string[]) =>
      nodeSpawn(file, [...args], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        env: buildAndroidToolEnv(env),
      }));
  const connectTcp = deps.connectTcp ?? ((port: number, host: string) => net.createConnection({ port, host }));
  const allocateLocalPort = deps.allocateLocalPort ?? defaultAllocateLocalPort;

  const findBinaryInCandidates = (explicitEnv: string | undefined, fixedPaths: string[], binName: string): string | null => {
    if (explicitEnv && path.isAbsolute(explicitEnv) && existsSync(explicitEnv)) {
      return explicitEnv;
    }
    for (const candidate of fixedPaths) {
      if (existsSync(candidate)) return candidate;
    }
    const pathDirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
    for (const dir of pathDirs) {
      const full = path.join(dir, binName);
      if (existsSync(full)) return full;
    }
    return null;
  };

  const resolveAdbPath = (): string | null =>
    findBinaryInCandidates(
      env.ADB_PATH,
      [
        "/opt/homebrew/bin/adb",
        "/usr/local/bin/adb",
        path.join(os.homedir(), "Library/Android/sdk/platform-tools/adb"),
      ],
      "adb",
    );

  const resolveScrcpyPath = (): string | null =>
    findBinaryInCandidates(
      env.SCRCPY_PATH,
      ["/opt/homebrew/bin/scrcpy", "/usr/local/bin/scrcpy"],
      "scrcpy",
    );

  const resolveScrcpyServerPath = (scrcpyBinPath: string | null): string | null => {
    const candidates: string[] = [];
    if (env.SCRCPY_SERVER_PATH && path.isAbsolute(env.SCRCPY_SERVER_PATH)) {
      candidates.push(env.SCRCPY_SERVER_PATH);
    }
    candidates.push(
      "/opt/homebrew/share/scrcpy/scrcpy-server",
      "/usr/local/share/scrcpy/scrcpy-server",
      "/usr/share/scrcpy/scrcpy-server",
    );
    if (scrcpyBinPath) {
      try {
        const realBin = realpathSync(scrcpyBinPath);
        candidates.push(path.resolve(path.dirname(realBin), "../share/scrcpy/scrcpy-server"));
      } catch {
        candidates.push(path.resolve(path.dirname(scrcpyBinPath), "../share/scrcpy/scrcpy-server"));
      }
    }
    for (const candidate of candidates) {
      if (candidate && existsSync(candidate)) return candidate;
    }
    return null;
  };

  let cachedScrcpyBin: string | null = null;
  let cachedScrcpyVersion: string | null = null;

  const detectScrcpyVersion = async (scrcpyBin: string | null): Promise<string | null> => {
    if (!scrcpyBin) return null;
    if (cachedScrcpyBin === scrcpyBin && cachedScrcpyVersion) {
      return cachedScrcpyVersion;
    }
    const res = await execFile(scrcpyBin, ["--version"], { timeoutMs: 2500 }).catch(() => ({
      code: 1,
      stdout: "",
      stderr: "",
    }));
    const parsed = res.code === 0 ? parseScrcpyVersionOutput(`${res.stdout}\n${res.stderr}`) : null;
    if (parsed) {
      cachedScrcpyBin = scrcpyBin;
      cachedScrcpyVersion = parsed;
    }
    return parsed;
  };

  const getStatus = async (): Promise<AndroidMirrorStatus> => {
    const adbPath = resolveAdbPath();
    const scrcpyPath = resolveScrcpyPath();
    const scrcpyServerPath = resolveScrcpyServerPath(scrcpyPath);

    const [scrcpyVersion, devicesRes] = await Promise.all([
      detectScrcpyVersion(scrcpyPath),
      adbPath
        ? execFile(adbPath, ["devices", "-l"], { timeoutMs: 3000 }).catch(() => ({
            code: 1,
            stdout: "",
            stderr: "",
          }))
        : Promise.resolve({ code: 1, stdout: "", stderr: "" }),
    ]);

    const devices = devicesRes.code === 0 ? parseAdbDevicesOutput(devicesRes.stdout) : [];

    return {
      adbInstalled: Boolean(adbPath),
      scrcpyInstalled: Boolean(scrcpyPath && scrcpyServerPath && scrcpyVersion),
      scrcpyVersion,
      scrcpyServerPath,
      devices,
    };
  };

  const connectWifi = async (
    address: string,
  ): Promise<{ ok: boolean; output: string; error?: string }> => {
    if (!isValidAdbWifiAddress(address)) {
      return { ok: false, output: "", error: "invalid_adb_address" };
    }
    const adbPath = resolveAdbPath();
    if (!adbPath) {
      return { ok: false, output: "", error: "adb_not_installed" };
    }
    const res = await execFile(adbPath, ["connect", address], { timeoutMs: 6500 });
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const failed =
      res.code !== 0 ||
      /failed to connect|cannot connect|unable to connect|connection refused|timed out|no route to host/i.test(
        combined,
      ) ||
      !/connected to/i.test(combined);
    if (failed) {
      return {
        ok: false,
        output: combined,
        error: combined || "adb_connect_failed",
      };
    }
    return {
      ok: true,
      output: combined,
    };
  };

  const startSession = async (
    conn: MirrorWsConnection,
    params: { serial?: string; maxDim?: number; fps?: number },
  ): Promise<{ close: () => void }> => {
    const fps = Math.min(Math.max(params.fps ?? 60, 15), 60);
    const maxDim = Math.min(Math.max(params.maxDim ?? 1280, 360), 1920);

    let closed = false;
    let adbShellChild: ChildProcess | null = null;
    let videoSocket: net.Socket | null = null;
    let controlSocket: net.Socket | null = null;
    let forwardedPort: number | null = null;
    let targetSerial: string | null = null;
    const adbPath = resolveAdbPath();
    const scrcpyPath = resolveScrcpyPath();
    const scrcpyServerPath = resolveScrcpyServerPath(scrcpyPath);

    const removeAdbForwardIfNeeded = () => {
      if (adbPath && targetSerial && forwardedPort !== null) {
        const portToRemove = forwardedPort;
        const serialToClean = targetSerial;
        forwardedPort = null;
        void execFile(
          adbPath,
          ["-s", serialToClean, "forward", "--remove", `tcp:${portToRemove}`],
          { timeoutMs: 2500 },
        ).catch(() => {});
      }
    };

    const cleanup = () => {
      if (closed) {
        removeAdbForwardIfNeeded();
        return;
      }
      closed = true;
      if (videoSocket) {
        videoSocket.destroy();
        videoSocket = null;
      }
      if (controlSocket) {
        controlSocket.destroy();
        controlSocket = null;
      }
      if (adbShellChild) {
        const proc = adbShellChild;
        adbShellChild = null;
        try {
          if (proc.exitCode === null && proc.signalCode === null) {
            proc.kill("SIGTERM");
          }
        } catch {
          // Ignore kill failure.
        }
      }
      removeAdbForwardIfNeeded();
    };

    conn.onClose(cleanup);

    conn.sendJson({
      type: "status",
      state: "connecting",
      message: "正在建立 Android scrcpy 低延迟硬件流…",
    });

    if (!adbPath || !scrcpyPath || !scrcpyServerPath) {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "scrcpy_not_installed",
        message: "未检测到 adb 或 scrcpy-server，请先通过 Homebrew 安装 scrcpy 与 android-platform-tools。",
      });
      conn.close(1008, "scrcpy_not_installed");
      return { close: cleanup };
    }

    const scrcpyVersion = await detectScrcpyVersion(scrcpyPath);
    if (!scrcpyVersion) {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "scrcpy_version_unknown",
        message: "无法读取 scrcpy 版本号。",
      });
      conn.close(1011, "scrcpy_version_unknown");
      return { close: cleanup };
    }

    const devicesRes = await execFile(adbPath, ["devices", "-l"], { timeoutMs: 3000 });
    const devices = devicesRes.code === 0 ? parseAdbDevicesOutput(devicesRes.stdout) : [];
    const requestedSerial = params.serial?.trim();

    if (requestedSerial && (!SAFE_ADB_SERIAL_RE.test(requestedSerial) || requestedSerial.startsWith("-"))) {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "invalid_serial",
        message: "非法的 Android 设备序列号。",
      });
      conn.close(1008, "invalid_serial");
      return { close: cleanup };
    }

    const matchedDevice = requestedSerial
      ? devices.find((d) => d.serial === requestedSerial)
      : devices.find((d) => d.state === "device") ?? devices[0];

    if (!matchedDevice) {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "android_device_not_found",
        message: "未检测到已连接的 Android 设备，请插入 USB 或连接 Wi-Fi 无线调试。",
      });
      conn.close(1008, "android_device_not_found");
      return { close: cleanup };
    }

    if (matchedDevice.state !== "device") {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: `android_device_${matchedDevice.state}`,
        message:
          matchedDevice.state === "unauthorized"
            ? "请在手机屏幕上点击「允许 USB 调试」授权弹窗后重试。"
            : `Android 设备当前状态不可用（${matchedDevice.state}）。`,
      });
      conn.close(1008, "android_device_unavailable");
      return { close: cleanup };
    }

    targetSerial = matchedDevice.serial;

    // 1. Push scrcpy-server jar to /data/local/tmp/scrcpy-server.jar
    const pushRes = await execFile(
      adbPath,
      ["-s", targetSerial, "push", scrcpyServerPath, "/data/local/tmp/scrcpy-server.jar"],
      { timeoutMs: 10_000 },
    );
    if (closed || conn.closed) {
      cleanup();
      return { close: cleanup };
    }
    if (pushRes.code !== 0) {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "scrcpy_push_failed",
        message: pushRes.stderr.trim() || "推送 scrcpy-server 到手机失败。",
      });
      cleanup();
      conn.close(1011, "scrcpy_push_failed");
      return { close: cleanup };
    }

    // 2. Allocate scid & local TCP port and set up adb forward
    const scid = randomInt(1, 0x7fffffff);
    const scidHex = scid.toString(16).padStart(8, "0");
    const localPort = await allocateLocalPort();
    const fwdRes = await execFile(
      adbPath,
      ["-s", targetSerial, "forward", `tcp:${localPort}`, `localabstract:scrcpy_${scidHex}`],
      { timeoutMs: 3500 },
    );
    if (fwdRes.code === 0) {
      forwardedPort = localPort;
    }
    if (closed || conn.closed) {
      cleanup();
      return { close: cleanup };
    }
    if (fwdRes.code !== 0) {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "adb_forward_failed",
        message: fwdRes.stderr.trim() || "建立 ADB 端口转发失败。",
      });
      cleanup();
      conn.close(1011, "adb_forward_failed");
      return { close: cleanup };
    }

    // 3. Start scrcpy-server on device via adb shell app_process
    // Note: send_device_meta, send_frame_meta, send_dummy_byte, and send_codec_meta/send_stream_meta
    // all default to true across scrcpy 2.x, 3.x, and 4.x when omitted!
    const serverArgs = [
      "-s",
      targetSerial,
      "shell",
      "CLASSPATH=/data/local/tmp/scrcpy-server.jar",
      "app_process",
      "/",
      "com.genymobile.scrcpy.Server",
      scrcpyVersion,
      `scid=${scidHex}`,
      "log_level=info",
      "audio=false",
      "video_codec=h264",
      "tunnel_forward=true",
      `max_size=${maxDim}`,
      `max_fps=${fps}`,
      "video_bit_rate=5000000",
      "clipboard_autosync=false",
    ];

    const serverProc = spawnProcess(adbPath, serverArgs);
    adbShellChild = serverProc;
    let serverStderr = "";
    serverProc.stderr?.setEncoding("utf8");
    serverProc.stderr?.on("data", (d: string) => {
      serverStderr = (serverStderr + d).slice(-1000);
    });
    serverProc.stdout?.setEncoding("utf8");
    serverProc.stdout?.on("data", (d: string) => {
      serverStderr = (serverStderr + d).slice(-1000);
    });

    const controlState = {
      width: 1080,
      height: 2400,
      pointerDown: false,
      clipboardSeq: 0n,
    };

    conn.onControlMessage((msg) => {
      if (msg.type === "ping") return;
      if (msg.type === "setSingleWindow" || msg.type === "syncAnchor") {
        conn.sendJson({ type: "control-ack", ok: true });
        return;
      }
      if (!controlSocket || controlSocket.destroyed || !controlSocket.writable) {
        if (msg.type !== "pointerMove" && msg.type !== "wheel") {
          conn.sendJson({ type: "control-ack", ok: false, error: "control_socket_not_ready" });
        }
        return;
      }
      const binary = encodeScrcpyControlMessage(msg, controlState);
      if (binary) {
        try {
          controlSocket.write(binary);
          if (msg.type !== "pointerMove" && msg.type !== "wheel") {
            conn.sendJson({ type: "control-ack", ok: true });
          }
        } catch {
          conn.sendJson({ type: "control-ack", ok: false, error: "control_write_failed" });
        }
      } else if (msg.type !== "pointerMove" && msg.type !== "wheel") {
        conn.sendJson({ type: "control-ack", ok: true });
      }
    });

    // 4. Connect Video Socket (waits for scrcpy-server dummy byte), then connect Control Socket
    const connectVideoWithRetry = async (): Promise<{ sock: net.Socket; firstChunk: Buffer } | null> => {
      for (let attempt = 0; attempt < 25; attempt += 1) {
        if (closed || conn.closed || serverProc.exitCode !== null) return null;
        const result = await new Promise<{ sock: net.Socket; firstChunk: Buffer } | null>((resolve) => {
          const sock = connectTcp(localPort, "127.0.0.1");
          sock.setNoDelay(true);
          let gotFirstData = false;
          const timer = setTimeout(() => {
            if (!gotFirstData) {
              sock.destroy();
              resolve(null);
            }
          }, 220);

          const onData = (firstChunk: Buffer) => {
            gotFirstData = true;
            clearTimeout(timer);
            sock.pause();
            sock.removeListener("error", onErr);
            sock.removeListener("close", onEarlyClose);
            resolve({ sock, firstChunk });
          };
          const onErr = () => {
            clearTimeout(timer);
            sock.destroy();
            resolve(null);
          };
          const onEarlyClose = () => {
            if (!gotFirstData) {
              clearTimeout(timer);
              resolve(null);
            }
          };
          sock.once("data", onData);
          sock.once("error", onErr);
          sock.once("close", onEarlyClose);
        });

        if (result) return result;
        await new Promise((r) => setTimeout(r, 120));
      }
      return null;
    };

    let sentStreamingStatus = false;
    const demuxer = new ScrcpyVideoStreamDemuxer(
      {
        onDummyByte: () => {
          if (closed || conn.closed || controlSocket) return;
          const ctrl = connectTcp(localPort, "127.0.0.1");
          ctrl.setNoDelay(true);
          ctrl.on("error", () => {});
          controlSocket = ctrl;
        },
        onMeta: (meta) => {
          controlState.width = meta.width;
          controlState.height = meta.height;
          conn.sendJson({
            type: "meta",
            deviceType: "android-scrcpy",
            deviceName: matchedDevice.model || meta.deviceName || matchedDevice.serial,
            width: meta.width,
            height: meta.height,
            codec: "h264",
            fps,
            remoteControlSupported: true,
          });
          if (!sentStreamingStatus) {
            sentStreamingStatus = true;
            conn.sendJson({
              type: "status",
              state: "streaming",
            });
          }
        },
        onFrame: (frame) => {
          conn.sendVideoFrame(frame.flags, frame.ptsMs, frame.annexB);
        },
      },
      { scrcpyVersion },
    );

    const videoConn = await connectVideoWithRetry();
    if (!videoConn || closed || conn.closed) {
      if (videoConn) {
        videoConn.sock.destroy();
      }
      if (!closed && !conn.closed) {
        conn.sendJson({
          type: "status",
          state: "error",
          errorCode: "scrcpy_socket_timeout",
          message: serverStderr.trim().slice(0, 240) || "连接 Android scrcpy 视频通道超时。",
        });
        cleanup();
        conn.close(1011, "scrcpy_socket_timeout");
      } else {
        cleanup();
      }
      return { close: cleanup };
    }

    const vSock = videoConn.sock;
    videoSocket = vSock;
    vSock.on("data", (chunk: Buffer) => {
      if (closed || conn.closed) return;
      demuxer.push(chunk);
    });
    vSock.on("close", () => {
      if (closed || conn.closed) return;
      conn.sendJson({
        type: "status",
        state: "ended",
        message: "Android 镜像连接已断开。",
      });
      cleanup();
      conn.close(1000, "android_stream_ended");
    });
    vSock.on("error", (err) => {
      if (closed || conn.closed) return;
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "android_video_socket_error",
        message: err.message,
      });
      cleanup();
      conn.close(1011, "video_socket_error");
    });

    demuxer.push(videoConn.firstChunk);
    vSock.resume();

    serverProc.on("exit", () => {
      if (closed || conn.closed) return;
      conn.sendJson({
        type: "status",
        state: "ended",
        message: "Android scrcpy 服务进程已结束。",
      });
      cleanup();
      conn.close(1000, "scrcpy_server_exited");
    });

    return { close: cleanup };
  };

  return {
    getStatus,
    connectWifi,
    startSession,
  };
}
