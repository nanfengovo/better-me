import { createHash, randomBytes } from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";
import type net from "node:net";

export type MirrorStreamDeviceType = "ios-continuity" | "android-scrcpy";

export interface StreamTicketRequest {
  ownerId: string;
  leaseId?: string;
  deviceType: MirrorStreamDeviceType;
  serial?: string;
  maxDim?: number;
  fps?: number;
}

export interface StreamTicketRecord extends StreamTicketRequest {
  ticket: string;
  createdAt: number;
  expiresAt: number;
}

export type MirrorClientControlMessage =
  | { type: "pointerDown"; nx: number; ny: number; button?: "left" | "right" }
  | { type: "pointerMove"; nx: number; ny: number; buttons?: number }
  | { type: "pointerUp"; nx: number; ny: number; button?: "left" | "right" }
  | { type: "wheel"; nx: number; ny: number; deltaX: number; deltaY: number }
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
  | { type: "action"; action: "home" | "back" | "switcher" | "spotlight" }
  | { type: "setSingleWindow"; enabled: boolean }
  | { type: "syncAnchor"; screenX: number; screenY: number; width: number; height: number }
  | { type: "ping" };

export const STREAM_FLAG_KEYFRAME = 0x01;
export const STREAM_FLAG_CONFIG = 0x02;
export const STREAM_FLAG_LOSSLESS_PNG = 0x04;

export type MirrorServerTextMessage =
  | {
      type: "meta";
      deviceType: MirrorStreamDeviceType;
      deviceName: string;
      width: number;
      height: number;
      windowWidth?: number;
      windowHeight?: number;
      codec: "h264";
      fps: number;
      remoteControlSupported: boolean;
      permissions?: {
        screenRecording: "granted" | "denied" | "unknown";
        accessibility: "granted" | "denied" | "unknown";
      };
    }
  | {
      type: "status";
      state: "connecting" | "streaming" | "reconnecting" | "ended" | "error";
      message?: string;
      errorCode?: string;
    }
  | { type: "control-ack"; ok: boolean; error?: string }
  | { type: "pong" };

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const TICKET_HEX_RE = /^[a-f0-9]{64}$/;
const MAX_CLIENT_MESSAGE_BYTES = 64 * 1024;
const MAX_BACKPRESSURE_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_HARD_BACKPRESSURE_BUFFER_BYTES = 8 * 1024 * 1024;

export class StreamTicketStore {
  private readonly tickets = new Map<string, StreamTicketRecord>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly maxPending: number;

  constructor(options?: { ttlMs?: number; now?: () => number; maxPending?: number }) {
    this.ttlMs = options?.ttlMs ?? 30_000;
    this.now = options?.now ?? Date.now;
    this.maxPending = options?.maxPending ?? 128;
  }

  private pruneExpired(currentNow: number): void {
    for (const [key, entry] of this.tickets) {
      if (entry.expiresAt <= currentNow) {
        this.tickets.delete(key);
      }
    }
    while (this.tickets.size >= this.maxPending) {
      const oldestKey = this.tickets.keys().next().value;
      if (!oldestKey) break;
      this.tickets.delete(oldestKey);
    }
  }

  mint(request: StreamTicketRequest): StreamTicketRecord {
    const currentNow = this.now();
    this.pruneExpired(currentNow);
    const ticket = randomBytes(32).toString("hex");
    const record: StreamTicketRecord = {
      ...request,
      ticket,
      createdAt: currentNow,
      expiresAt: currentNow + this.ttlMs,
    };
    this.tickets.set(ticket, record);
    return record;
  }

  consume(rawTicket: string | null | undefined): StreamTicketRecord | null {
    const currentNow = this.now();
    this.pruneExpired(currentNow);
    if (typeof rawTicket !== "string" || !TICKET_HEX_RE.test(rawTicket)) {
      return null;
    }
    const record = this.tickets.get(rawTicket);
    if (!record) return null;
    this.tickets.delete(rawTicket);
    if (record.expiresAt <= currentNow) {
      return null;
    }
    return record;
  }

  clear(): void {
    this.tickets.clear();
  }
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1" ||
    /^127\.\d+\.\d+\.\d+$/.test(address) ||
    /^::ffff:127\.\d+\.\d+\.\d+$/.test(address)
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function clampUnit(value: number): number {
  return Math.min(Math.max(value, 0), 1);
}

export function parseMirrorClientControlMessage(rawText: string): MirrorClientControlMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  const type = obj.type;

  if (type === "ping") {
    return { type: "ping" };
  }

  if (type === "pointerDown" || type === "pointerUp") {
    if (!isFiniteNumber(obj.nx) || !isFiniteNumber(obj.ny)) return null;
    const button =
      obj.button === undefined || obj.button === "left"
        ? "left"
        : obj.button === "right"
          ? "right"
          : null;
    if (!button) return null;
    return {
      type,
      nx: clampUnit(obj.nx),
      ny: clampUnit(obj.ny),
      button,
    };
  }

  if (type === "pointerMove") {
    if (!isFiniteNumber(obj.nx) || !isFiniteNumber(obj.ny)) return null;
    const buttons =
      obj.buttons === undefined
        ? undefined
        : isFiniteNumber(obj.buttons)
          ? Math.max(0, Math.trunc(obj.buttons))
          : null;
    if (buttons === null) return null;
    return {
      type: "pointerMove",
      nx: clampUnit(obj.nx),
      ny: clampUnit(obj.ny),
      ...(buttons !== undefined ? { buttons } : {}),
    };
  }

  if (type === "wheel") {
    if (
      !isFiniteNumber(obj.nx) ||
      !isFiniteNumber(obj.ny) ||
      !isFiniteNumber(obj.deltaX) ||
      !isFiniteNumber(obj.deltaY)
    ) {
      return null;
    }
    return {
      type: "wheel",
      nx: clampUnit(obj.nx),
      ny: clampUnit(obj.ny),
      deltaX: Math.min(Math.max(obj.deltaX, -2000), 2000),
      deltaY: Math.min(Math.max(obj.deltaY, -2000), 2000),
    };
  }

  if (type === "key") {
    if (typeof obj.key !== "string" || obj.key.length === 0 || obj.key.length > 64) return null;
    if (obj.code !== undefined && (typeof obj.code !== "string" || obj.code.length > 64)) return null;
    if (obj.text !== undefined && (typeof obj.text !== "string" || obj.text.length > 64)) return null;
    return {
      type: "key",
      key: obj.key,
      ...(typeof obj.code === "string" ? { code: obj.code } : {}),
      ...(typeof obj.text === "string" ? { text: obj.text } : {}),
      ...(typeof obj.meta === "boolean" ? { meta: obj.meta } : {}),
      ...(typeof obj.ctrl === "boolean" ? { ctrl: obj.ctrl } : {}),
      ...(typeof obj.alt === "boolean" ? { alt: obj.alt } : {}),
      ...(typeof obj.shift === "boolean" ? { shift: obj.shift } : {}),
    };
  }

  if (type === "text") {
    if (typeof obj.text !== "string" || obj.text.length === 0 || obj.text.length > 4096) return null;
    return { type: "text", text: obj.text };
  }

  if (type === "action") {
    if (
      obj.action !== "home" &&
      obj.action !== "back" &&
      obj.action !== "switcher" &&
      obj.action !== "spotlight"
    ) {
      return null;
    }
    return { type: "action", action: obj.action };
  }

  if (type === "setSingleWindow") {
    if (typeof obj.enabled !== "boolean") return null;
    return { type: "setSingleWindow", enabled: obj.enabled };
  }

  if (type === "syncAnchor") {
    if (
      !isFiniteNumber(obj.screenX) ||
      !isFiniteNumber(obj.screenY) ||
      !isFiniteNumber(obj.width) ||
      !isFiniteNumber(obj.height)
    ) {
      return null;
    }
    if (
      obj.screenX < -16000 ||
      obj.screenX > 16000 ||
      obj.screenY < -16000 ||
      obj.screenY > 16000 ||
      obj.width < 100 ||
      obj.width > 3000 ||
      obj.height < 100 ||
      obj.height > 3000
    ) {
      return null;
    }
    return {
      type: "syncAnchor",
      screenX: obj.screenX,
      screenY: obj.screenY,
      width: obj.width,
      height: obj.height,
    };
  }

  return null;
}

export function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let headerLen: number;
  if (len < 126) {
    headerLen = 2;
  } else if (len < 65536) {
    headerLen = 4;
  } else {
    headerLen = 10;
  }

  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    out[1] = len;
  } else if (len < 65536) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(out, headerLen);
  return out;
}

export interface MirrorWsConnection {
  readonly closed: boolean;
  sendJson(message: MirrorServerTextMessage): void;
  sendVideoFrame(flags: number, ptsMs: number, annexBNalBytes: Buffer): void;
  close(code?: number, reason?: string): void;
  onControlMessage(handler: (msg: MirrorClientControlMessage) => void): void;
  onClose(handler: () => void): void;
}

function truncateUtf8Bytes(text: string, maxBytes: number): Buffer {
  if (!text || maxBytes <= 0) return Buffer.alloc(0);
  const full = Buffer.from(text, "utf8");
  if (full.length <= maxBytes) return full;
  let end = maxBytes;
  while (end > 0 && (full[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return full.subarray(0, end);
}

export function createMirrorWsConnection(socket: Duplex, initialHead?: Buffer): MirrorWsConnection {
  const netSocket = socket as net.Socket;
  if (typeof netSocket.setNoDelay === "function") {
    netSocket.setNoDelay(true);
  }

  let isClosed = false;
  let recvBuffer: Buffer = Buffer.alloc(0);
  let fragmentOpcode: number | null = null;
  let fragmentChunks: Buffer[] = [];
  let fragmentBytes = 0;
  let waitingForKeyframeAfterDrop = false;

  const controlListeners: Array<(msg: MirrorClientControlMessage) => void> = [];
  const closeListeners: Array<() => void> = [];

  const fireClose = () => {
    if (isClosed) return;
    isClosed = true;
    recvBuffer = Buffer.alloc(0);
    fragmentChunks = [];
    for (const listener of closeListeners) {
      try {
        listener();
      } catch {
        // Ignore cleanup errors.
      }
    }
  };

  const writeRaw = (frame: Buffer) => {
    if (isClosed || socket.destroyed || !socket.writable) return;
    try {
      socket.write(frame);
    } catch {
      fireClose();
      socket.destroy();
    }
  };

  const closeWithFrame = (code = 1000, reason = "") => {
    if (!isClosed && !socket.destroyed && socket.writable) {
      // RFC 6455 §5.5: control frame payload must be <= 125 bytes (2B status + <= 123B valid UTF-8).
      const reasonBuf = truncateUtf8Bytes(reason, 123);
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      try {
        socket.end(encodeWsFrame(0x8, payload));
      } catch {
        socket.destroy();
      }
    } else if (!socket.destroyed) {
      socket.destroy();
    }
    fireClose();
  };

  const processIncomingBuffer = () => {
    while (!isClosed && recvBuffer.length >= 2) {
      const b0 = recvBuffer[0]!;
      const b1 = recvBuffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;

      if (rsv !== 0 || !masked) {
        closeWithFrame(1002, "protocol_error");
        return;
      }

      let payloadLen = b1 & 0x7f;
      let headerOffset = 2;
      if (payloadLen === 126) {
        if (recvBuffer.length < 4) return;
        payloadLen = recvBuffer.readUInt16BE(2);
        headerOffset = 4;
      } else if (payloadLen === 127) {
        if (recvBuffer.length < 10) return;
        const bigLen = recvBuffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_CLIENT_MESSAGE_BYTES)) {
          closeWithFrame(1009, "message_too_big");
          return;
        }
        payloadLen = Number(bigLen);
        headerOffset = 10;
      }

      if (payloadLen > MAX_CLIENT_MESSAGE_BYTES) {
        closeWithFrame(1009, "message_too_big");
        return;
      }

      const totalFrameBytes = headerOffset + 4 + payloadLen;
      if (recvBuffer.length < totalFrameBytes) return;

      const maskOffset = headerOffset;
      const dataStart = headerOffset + 4;
      const unmasked = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        unmasked[i] = recvBuffer[dataStart + i]! ^ recvBuffer[maskOffset + (i & 3)]!;
      }
      recvBuffer = recvBuffer.subarray(totalFrameBytes);

      if (opcode === 0x8) {
        // Client Close
        closeWithFrame(1000, "");
        return;
      }
      if (opcode === 0x9) {
        // Client Ping -> Pong
        if (unmasked.length <= 125) {
          writeRaw(encodeWsFrame(0xa, unmasked));
        }
        continue;
      }
      if (opcode === 0xa) {
        // Client Pong
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fragmentOpcode !== null) {
          closeWithFrame(1002, "unexpected_new_data_frame");
          return;
        }
        if (fin) {
          if (opcode === 0x1) {
            handleTextPayload(unmasked.toString("utf8"));
          }
        } else {
          fragmentOpcode = opcode;
          fragmentChunks = [unmasked];
          fragmentBytes = unmasked.length;
        }
        continue;
      }

      if (opcode === 0x0) {
        if (fragmentOpcode === null) {
          closeWithFrame(1002, "unexpected_continuation");
          return;
        }
        fragmentBytes += unmasked.length;
        if (fragmentBytes > MAX_CLIENT_MESSAGE_BYTES) {
          closeWithFrame(1009, "message_too_big");
          return;
        }
        fragmentChunks.push(unmasked);
        if (fin) {
          const full = Buffer.concat(fragmentChunks, fragmentBytes);
          const completedOpcode = fragmentOpcode;
          fragmentOpcode = null;
          fragmentChunks = [];
          fragmentBytes = 0;
          if (completedOpcode === 0x1) {
            handleTextPayload(full.toString("utf8"));
          }
        }
        continue;
      }

      closeWithFrame(1002, "unsupported_opcode");
      return;
    }
  };

  const handleTextPayload = (text: string) => {
    const parsed = parseMirrorClientControlMessage(text);
    if (!parsed) {
      writeRaw(
        encodeWsFrame(
          0x1,
          Buffer.from(JSON.stringify({ type: "control-ack", ok: false, error: "invalid_control_message" }), "utf8"),
        ),
      );
      return;
    }
    if (parsed.type === "ping") {
      writeRaw(encodeWsFrame(0x1, Buffer.from(JSON.stringify({ type: "pong" }), "utf8")));
      return;
    }
    for (const listener of controlListeners) {
      listener(parsed);
    }
  };

  socket.on("data", (chunk: Buffer) => {
    if (isClosed) return;
    recvBuffer = recvBuffer.length === 0 ? chunk : Buffer.concat([recvBuffer, chunk]);
    processIncomingBuffer();
  });

  socket.on("close", fireClose);
  socket.on("end", fireClose);
  socket.on("error", () => {
    fireClose();
    socket.destroy();
  });

  if (initialHead && initialHead.length > 0) {
    recvBuffer = Buffer.from(initialHead);
    queueMicrotask(processIncomingBuffer);
  }

  return {
    get closed() {
      return isClosed;
    },
    sendJson(message: MirrorServerTextMessage) {
      if (isClosed) return;
      writeRaw(encodeWsFrame(0x1, Buffer.from(JSON.stringify(message), "utf8")));
    },
    sendVideoFrame(flags: number, ptsMs: number, annexBNalBytes: Buffer) {
      if (isClosed || annexBNalBytes.length === 0) return;
      const isLosslessPng = (flags & STREAM_FLAG_LOSSLESS_PNG) !== 0;
      const bufferedBytes = socket.writableLength;
      if (bufferedBytes > MAX_HARD_BACKPRESSURE_BUFFER_BYTES) {
        if (!isLosslessPng) waitingForKeyframeAfterDrop = true;
        return;
      }
      if (!isLosslessPng) {
        const isKeyOrConfig = (flags & (STREAM_FLAG_KEYFRAME | STREAM_FLAG_CONFIG)) !== 0;
        if (bufferedBytes > MAX_BACKPRESSURE_BUFFER_BYTES && !isKeyOrConfig) {
          waitingForKeyframeAfterDrop = true;
          return;
        }
        if (waitingForKeyframeAfterDrop) {
          if ((flags & STREAM_FLAG_KEYFRAME) === 0 && (flags & STREAM_FLAG_CONFIG) === 0) return;
          if ((flags & STREAM_FLAG_KEYFRAME) !== 0) waitingForKeyframeAfterDrop = false;
        }
      }
      const binaryPayload = Buffer.allocUnsafe(5 + annexBNalBytes.length);
      binaryPayload[0] = flags & 0xff;
      binaryPayload.writeUInt32BE(ptsMs >>> 0, 1);
      annexBNalBytes.copy(binaryPayload, 5);
      writeRaw(encodeWsFrame(0x2, binaryPayload));
    },
    close(code = 1000, reason = "") {
      closeWithFrame(code, reason);
    },
    onControlMessage(handler) {
      controlListeners.push(handler);
    },
    onClose(handler) {
      if (isClosed) {
        handler();
      } else {
        closeListeners.push(handler);
      }
    },
  };
}

function rejectUpgrade(socket: Duplex, statusLine: string): void {
  try {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    // Ignore write failure on closing socket.
  }
  socket.destroy();
}

export interface DeviceMirrorWsServerOptions {
  server: http.Server;
  allowedOrigins: readonly string[];
  getServerOrigin: () => string;
  ticketStore: StreamTicketStore;
  onSession: (conn: MirrorWsConnection, ticket: StreamTicketRecord) => void | Promise<void>;
}

export function attachDeviceMirrorWsServer(options: DeviceMirrorWsServerOptions): {
  closeAll: () => void;
} {
  const activeConnections = new Set<MirrorWsConnection>();

  options.server.on("upgrade", (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      rejectUpgrade(socket, "400 Bad Request");
      return;
    }
    if (url.pathname !== "/api/v1/agent/device-mirror/stream") {
      rejectUpgrade(socket, "404 Not Found");
      return;
    }

    if (!isLoopbackAddress(req.socket?.remoteAddress)) {
      rejectUpgrade(socket, "403 Forbidden");
      return;
    }

    const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
    const originAllowed =
      origin.length > 0 &&
      (options.allowedOrigins.includes(origin) || origin === options.getServerOrigin());
    if (!originAllowed) {
      rejectUpgrade(socket, "403 Forbidden");
      return;
    }

    const upgradeHeader = typeof req.headers.upgrade === "string" ? req.headers.upgrade.toLowerCase() : "";
    const secKey = typeof req.headers["sec-websocket-key"] === "string" ? req.headers["sec-websocket-key"].trim() : "";
    if (upgradeHeader !== "websocket" || !secKey) {
      rejectUpgrade(socket, "400 Bad Request");
      return;
    }

    const ticket = options.ticketStore.consume(url.searchParams.get("ticket"));
    if (!ticket) {
      rejectUpgrade(socket, "401 Unauthorized");
      return;
    }

    const acceptKey = createHash("sha1")
      .update(secKey + WS_MAGIC_GUID)
      .digest("base64");

    try {
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${acceptKey}`,
          "\r\n",
        ].join("\r\n"),
      );
    } catch {
      socket.destroy();
      return;
    }

    // Lease verification is asynchronous. Keep the first gesture (including
    // bytes sent with the upgrade) in the socket until its handler is ready.
    socket.pause();
    if (head.length) socket.unshift(head);
    const conn = createMirrorWsConnection(socket);
    activeConnections.add(conn);
    conn.onClose(() => {
      activeConnections.delete(conn);
    });

    void Promise.resolve(options.onSession(conn, ticket)).then(() => {
      if (!conn.closed) socket.resume();
    }).catch(() => {
      conn.sendJson({
        type: "status",
        state: "error",
        errorCode: "session_internal_error",
        message: "Mirror session terminated unexpectedly.",
      });
      conn.close(1011, "internal_error");
    });
  });

  return {
    closeAll() {
      options.ticketStore.clear();
      for (const conn of activeConnections) {
        conn.close(1001, "server_shutdown");
      }
      activeConnections.clear();
    },
  };
}
