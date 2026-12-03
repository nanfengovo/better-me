/**
 * Unified hardware-accelerated WebCodecs H.264 Annex-B decoder & `<canvas>`
 * renderer for both macOS iOS Continuity (`ScreenCaptureKit`) and Android
 * (`scrcpy`) 60fps loopback WebSocket streams.
 */

export const STREAM_FLAG_KEYFRAME = 1;
export const STREAM_FLAG_CONFIG = 2;
export const STREAM_FLAG_LOSSLESS_PNG = 4;

export interface ParsedBinaryStreamPacket {
  flags: number;
  isKeyframe: boolean;
  isConfig: boolean;
  isLosslessPng: boolean;
  ptsMs: number;
  payload: Uint8Array;
}

export interface AnnexBNalUnit {
  nalType: number;
  /** NAL unit bytes WITHOUT leading Annex-B start code. */
  data: Uint8Array;
  /** NAL unit bytes WITH original Annex-B start code (`00 00 00 01` or `00 00 01`). */
  raw: Uint8Array;
}

export interface AnnexBInspection {
  nalUnits: AnnexBNalUnit[];
  sps: AnnexBNalUnit | null;
  pps: AnnexBNalUnit | null;
  codec: string | null;
  hasIdr: boolean;
  hasVclSlice: boolean;
}

export interface DecodedFrameDimensions {
  width: number;
  height: number;
}

export interface CapturedMirrorCanvasFrame {
  blob: Blob;
  width: number;
  height: number;
  delivery: "clipboard" | "download";
}

export interface PhoneStreamDecoderStats {
  configuredCodec: string | null;
  waitingForKeyframe: boolean;
  decodedFrames: number;
  losslessFrames: number;
  droppedBeforeKeyframe: number;
  droppedForBackpressure: number;
  frameWidth: number;
  frameHeight: number;
}

export interface PhoneStreamDecoderOptions {
  canvas?: HTMLCanvasElement | null;
  onFrameDimensions?: (dims: DecodedFrameDimensions) => void;
  onFirstFrame?: (dims: DecodedFrameDimensions) => void;
  onCodecConfigured?: (codec: string) => void;
  onError?: (error: Error) => void;
  /** Optional WebCodecs / ImageBitmap overrides for deterministic unit testing. */
  VideoDecoderCtor?: typeof VideoDecoder;
  EncodedVideoChunkCtor?: typeof EncodedVideoChunk;
  createImageBitmapFn?: (blob: Blob) => Promise<ImageBitmap>;
}

const ANNEX_B_START_CODE_4 = new Uint8Array([0x00, 0x00, 0x00, 0x01]);

function toHex2(value: number): string {
  return (value & 0xff).toString(16).toUpperCase().padStart(2, "0");
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function toAnnexB4(nalBody: Uint8Array): Uint8Array {
  return concatBytes([ANNEX_B_START_CODE_4, nalBody]);
}

function cloneBytes(src: Uint8Array): Uint8Array {
  const copy = new Uint8Array(src.byteLength);
  copy.set(src);
  return copy;
}

export function isWebCodecsSupported(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    typeof globalThis.VideoDecoder === "function" &&
    typeof globalThis.EncodedVideoChunk === "function"
  );
}

/**
 * Parses the 5-byte binary WebSocket frame header:
 * - Byte 0: `flags` (`bit 0` keyframe, `bit 1` codec-config SPS/PPS, `bit 2` lossless 4:4:4 RGB PNG sharpen frame)
 * - Bytes 1..4: `ptsMs` (`uint32` big-endian)
 * - Bytes 5..end: raw Annex-B H.264 payload or raw PNG bytes when `isLosslessPng` is set
 */
export function parseBinaryStreamPacket(
  input: ArrayBuffer | ArrayBufferView,
): ParsedBinaryStreamPacket | null {
  const bytes =
    input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.byteLength < 5) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = view.getUint8(0);
  const ptsMs = view.getUint32(1, false);
  const payload = bytes.subarray(5);
  return {
    flags,
    isKeyframe: (flags & STREAM_FLAG_KEYFRAME) !== 0,
    isConfig: (flags & STREAM_FLAG_CONFIG) !== 0,
    isLosslessPng: (flags & STREAM_FLAG_LOSSLESS_PNG) !== 0,
    ptsMs,
    payload,
  };
}

/**
 * Splits an Annex-B H.264 byte buffer (`00 00 00 01` and/or `00 00 01` start codes)
 * into individual NAL units.
 */
export function splitAnnexBNalUnits(data: Uint8Array): AnnexBNalUnit[] {
  const startPositions: Array<{ startCodePos: number; nalStart: number }> = [];
  const len = data.byteLength;

  let i = 0;
  while (i + 2 < len) {
    if (data[i] === 0x00 && data[i + 1] === 0x00) {
      if (i + 3 < len && data[i + 2] === 0x00 && data[i + 3] === 0x01) {
        startPositions.push({ startCodePos: i, nalStart: i + 4 });
        i += 4;
        continue;
      }
      if (data[i + 2] === 0x01) {
        startPositions.push({ startCodePos: i, nalStart: i + 3 });
        i += 3;
        continue;
      }
    }
    i += 1;
  }

  const units: AnnexBNalUnit[] = [];
  for (let idx = 0; idx < startPositions.length; idx += 1) {
    const cur = startPositions[idx]!;
    const end = idx + 1 < startPositions.length ? startPositions[idx + 1]!.startCodePos : len;
    if (cur.nalStart >= end) continue;
    const nalBody = data.subarray(cur.nalStart, end);
    const firstByte = nalBody[0];
    if (firstByte === undefined) continue;
    units.push({
      nalType: firstByte & 0x1f,
      data: nalBody,
      raw: data.subarray(cur.startCodePos, end),
    });
  }
  return units;
}

/**
 * Extracts a WebCodecs `avc1.PPCCLL` codec string from an H.264 SPS NAL unit body
 * (`sps[0] & 0x1f === 7`, bytes `[1..3]` = profile_idc, constraint_set_flags, level_idc).
 */
export function extractAvcCodecFromSps(spsBody: Uint8Array): string | null {
  if (spsBody.byteLength < 4) return null;
  const nalHeader = spsBody[0];
  if (nalHeader === undefined || (nalHeader & 0x1f) !== 7) return null;
  const profileIdc = spsBody[1];
  const constraintFlags = spsBody[2];
  const levelIdc = spsBody[3];
  if (profileIdc === undefined || constraintFlags === undefined || levelIdc === undefined) {
    return null;
  }
  return `avc1.${toHex2(profileIdc)}${toHex2(constraintFlags)}${toHex2(levelIdc)}`;
}

/**
 * Inspects an Annex-B H.264 payload to locate SPS, PPS, IDR keyframes, VCL slices,
 * and the exact `avc1` WebCodecs codec string.
 */
export function inspectAnnexBFrame(annexB: Uint8Array): AnnexBInspection {
  const nalUnits = splitAnnexBNalUnits(annexB);
  let sps: AnnexBNalUnit | null = null;
  let pps: AnnexBNalUnit | null = null;
  let hasIdr = false;
  let hasVclSlice = false;

  for (const unit of nalUnits) {
    if (unit.nalType === 7 && !sps) {
      sps = unit;
    } else if (unit.nalType === 8 && !pps) {
      pps = unit;
    } else if (unit.nalType === 5) {
      hasIdr = true;
      hasVclSlice = true;
    } else if (unit.nalType >= 1 && unit.nalType <= 4) {
      hasVclSlice = true;
    }
  }

  return {
    nalUnits,
    sps,
    pps,
    codec: sps ? extractAvcCodecFromSps(sps.data) : null,
    hasIdr,
    hasVclSlice,
  };
}

/**
 * Computes exact normalized `[0, 1]` coordinates for a pointer event over a
 * `<canvas>` rendered inside a stage container with `object-fit: contain` geometry.
 */
export function computeCanvasNormalizedPoint(
  clientX: number,
  clientY: number,
  stageRect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  frameWidth: number,
  frameHeight: number,
): { nx: number; ny: number } {
  if (stageRect.width <= 0 || stageRect.height <= 0) {
    return { nx: 0.5, ny: 0.5 };
  }
  const fw = frameWidth > 0 ? frameWidth : stageRect.width;
  const fh = frameHeight > 0 ? frameHeight : stageRect.height;
  const scale = Math.min(stageRect.width / fw, stageRect.height / fh);
  const drawnW = Math.max(1, fw * scale);
  const drawnH = Math.max(1, fh * scale);
  const offsetX = (stageRect.width - drawnW) * 0.5;
  const offsetY = (stageRect.height - drawnH) * 0.5;

  const rawNx = (clientX - stageRect.left - offsetX) / drawnW;
  const rawNy = (clientY - stageRect.top - offsetY) / drawnH;
  const nx = Math.max(0, Math.min(1, rawNx));
  const ny = Math.max(0, Math.min(1, rawNy));

  return {
    nx: Math.round(nx * 10000) / 10000,
    ny: Math.round(ny * 10000) / 10000,
  };
}

function dataUrlToBlob(dataUrl: string): Blob {
  const parts = dataUrl.split(",");
  const mimeMatch = parts[0]?.match(/:(.*?);/);
  const mime = mimeMatch?.[1] || "image/png";
  const b64 = parts[1] ?? "";
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export async function encodeCanvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((result) => resolve(result), "image/png");
      } catch {
        resolve(null);
      }
    });
    if (blob) return blob;
  }
  if (typeof canvas.toDataURL === "function") {
    const dataUrl = canvas.toDataURL("image/png");
    if (dataUrl.startsWith("data:image/")) {
      return dataUrlToBlob(dataUrl);
    }
  }
  return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" });
}

function downloadPngBlob(blob: Blob, filenamePrefix: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = `${filenamePrefix}-${stamp}.png`;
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
 * Grabs a native-resolution PNG directly from the live decoded `<canvas>` and
 * copies it to the system clipboard (falling back to `.png` file download).
 */
export async function captureCanvasFramePng(
  canvas: HTMLCanvasElement,
  filenamePrefix = "phone-mirror",
): Promise<CapturedMirrorCanvasFrame> {
  if (canvas.width <= 0 || canvas.height <= 0) {
    throw new Error("当前镜像画布尚未收到首帧画面");
  }
  const blob = await encodeCanvasToPngBlob(canvas);
  const width = canvas.width;
  const height = canvas.height;

  const ClipboardItemCtor = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (
    ClipboardItemCtor &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  ) {
    try {
      await navigator.clipboard.write([new ClipboardItemCtor({ "image/png": blob })]);
      return { blob, width, height, delivery: "clipboard" };
    } catch {
      // Fall through to PNG file download
    }
  }

  downloadPngBlob(blob, filenamePrefix);
  return { blob, width, height, delivery: "download" };
}

/**
 * Hardware-accelerated WebCodecs `VideoDecoder` pipeline for Annex-B H.264 streams.
 *
 * Key guarantees:
 * 1. Dynamically extracts `avc1.PPCCLL` from incoming SPS NAL units before `configure()`.
 * 2. Caches SPS/PPS from config-only packets and prepends them to IDR keyframes if omitted.
 * 3. Strictly gates delta frames until the first IDR keyframe after `configure()`, avoiding
 *    `DataError: A key frame is required after configure()`.
 * 4. Draws every decoded `VideoFrame` at native pixel resolution and closes it in `finally`.
 */
export class PhoneStreamDecoder {
  private canvas: HTMLCanvasElement | null;
  private ctx: CanvasRenderingContext2D | null = null;
  private currentSmoothing: boolean | null = null;
  private decoder: VideoDecoder | null = null;
  private configuredCodec: string | null = null;
  private cachedSpsAnnexB: Uint8Array | null = null;
  private cachedPpsAnnexB: Uint8Array | null = null;
  private waitingForKeyframe = true;
  private decodedFrames = 0;
  private losslessFrames = 0;
  private frameSequence = 0;
  private droppedBeforeKeyframe = 0;
  private droppedForBackpressure = 0;
  private frameWidth = 0;
  private frameHeight = 0;
  private destroyed = false;
  private lastTimestampUs = -1;

  private readonly onFrameDimensions?: (dims: DecodedFrameDimensions) => void;
  private readonly onFirstFrame?: (dims: DecodedFrameDimensions) => void;
  private readonly onCodecConfigured?: (codec: string) => void;
  private readonly onError?: (error: Error) => void;
  private readonly VideoDecoderCtor?: typeof VideoDecoder;
  private readonly EncodedVideoChunkCtor?: typeof EncodedVideoChunk;
  private readonly createImageBitmapFn?: (blob: Blob) => Promise<ImageBitmap>;

  constructor(options: PhoneStreamDecoderOptions = {}) {
    this.canvas = options.canvas ?? null;
    this.onFrameDimensions = options.onFrameDimensions;
    this.onFirstFrame = options.onFirstFrame;
    this.onCodecConfigured = options.onCodecConfigured;
    this.onError = options.onError;
    this.VideoDecoderCtor = options.VideoDecoderCtor;
    this.EncodedVideoChunkCtor = options.EncodedVideoChunkCtor;
    this.createImageBitmapFn = options.createImageBitmapFn;
  }

  attachCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.canvas === canvas) return;
    this.canvas = canvas;
    this.ctx = null;
    this.currentSmoothing = null;
  }

  getStats(): PhoneStreamDecoderStats {
    return {
      configuredCodec: this.configuredCodec,
      waitingForKeyframe: this.waitingForKeyframe,
      decodedFrames: this.decodedFrames,
      losslessFrames: this.losslessFrames,
      droppedBeforeKeyframe: this.droppedBeforeKeyframe,
      droppedForBackpressure: this.droppedForBackpressure,
      frameWidth: this.frameWidth,
      frameHeight: this.frameHeight,
    };
  }

  feedBinaryPacket(packetBuffer: ArrayBuffer | ArrayBufferView): boolean {
    if (this.destroyed) return false;
    const packet = parseBinaryStreamPacket(packetBuffer);
    if (!packet || packet.payload.byteLength === 0) return false;
    if (packet.isLosslessPng) {
      return this.feedLosslessPng(packet.payload);
    }
    return this.feedAnnexB(packet.payload, packet.ptsMs, packet.isKeyframe, packet.isConfig);
  }

  feedLosslessPng(pngBytes: Uint8Array): boolean {
    if (this.destroyed || pngBytes.byteLength === 0) return false;
    const createBitmap = this.createImageBitmapFn ?? globalThis.createImageBitmap;
    if (typeof createBitmap !== "function") {
      return false;
    }

    const targetSeq = ++this.frameSequence;
    const blobSource =
      pngBytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength)
        : cloneBytes(pngBytes);
    const blob = new Blob([blobSource as Uint8Array<ArrayBuffer>], { type: "image/png" });

    try {
      void Promise.resolve(createBitmap(blob))
        .then((bitmap) => {
          try {
            if (this.destroyed || this.frameSequence !== targetSeq) return;
            const width = bitmap.width || 0;
            const height = bitmap.height || 0;
            if (width <= 0 || height <= 0) return;

            const dimsChanged = width !== this.frameWidth || height !== this.frameHeight;
            this.frameWidth = width;
            this.frameHeight = height;

            const canvas = this.canvas;
            if (canvas) {
              if (canvas.width !== width || canvas.height !== height) {
                canvas.width = width;
                canvas.height = height;
                this.ctx = null;
                this.currentSmoothing = null;
              }
              if (!this.ctx) {
                this.ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
                this.currentSmoothing = null;
              }
              if (this.ctx) {
                if (this.currentSmoothing !== false) {
                  this.ctx.imageSmoothingEnabled = false;
                  this.currentSmoothing = false;
                }
                this.ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
              }
            }

            const wasFirst = this.decodedFrames === 0;
            this.decodedFrames += 1;
            this.losslessFrames += 1;
            if (dimsChanged) {
              this.onFrameDimensions?.({ width: this.frameWidth, height: this.frameHeight });
            }
            if (wasFirst) {
              this.onFirstFrame?.({ width: this.frameWidth, height: this.frameHeight });
            }
          } finally {
            try {
              bitmap.close();
            } catch {
              /* Ignore bitmap close errors */
            }
          }
        })
        .catch(() => {
          /* Ignore transient lossless PNG sharpen decode errors so live H.264 stream stays uninterrupted */
        });
      return true;
    } catch {
      return false;
    }
  }

  feedAnnexB(
    annexB: Uint8Array,
    ptsMs: number,
    flagKeyframe = false,
    flagConfig = false,
  ): boolean {
    if (this.destroyed || annexB.byteLength === 0) return false;

    const inspection = inspectAnnexBFrame(annexB);

    // Cache SPS/PPS whenever present (supports both separate config packets and inline SPS+PPS+IDR)
    let configChanged = false;
    if (inspection.sps) {
      this.cachedSpsAnnexB = cloneBytes(toAnnexB4(inspection.sps.data));
      if (inspection.codec && inspection.codec !== this.configuredCodec) {
        configChanged = true;
      }
    }
    if (inspection.pps) {
      this.cachedPpsAnnexB = cloneBytes(toAnnexB4(inspection.pps.data));
    }

    // Configure (or reconfigure on SPS codec profile/level change)
    if (inspection.codec && (!this.decoder || this.decoder.state !== "configured" || configChanged)) {
      const configured = this.configureDecoder(inspection.codec);
      if (!configured) return false;
    }

    // Config-only packet (e.g. scrcpy initial SPS+PPS without IDR slice): do NOT call decode() yet
    if (!inspection.hasVclSlice) {
      if (flagConfig && inspection.codec && !this.configuredCodec) {
        this.configureDecoder(inspection.codec);
      }
      return false;
    }

    // Ensure decoder is configured (fallback to cached SPS codec or Main 4.0 if stream started without SPS)
    if (!this.decoder || this.decoder.state !== "configured") {
      const fallbackCodec =
        inspection.codec ??
        (this.cachedSpsAnnexB ? extractAvcCodecFromSps(this.cachedSpsAnnexB.subarray(4)) : null);
      if (!fallbackCodec) {
        this.droppedBeforeKeyframe += 1;
        return false;
      }
      const configured = this.configureDecoder(fallbackCodec);
      if (!configured) return false;
    }

    const decoder = this.decoder;
    if (!decoder || decoder.state !== "configured") {
      return false;
    }

    const isKeyframe = flagKeyframe || inspection.hasIdr;

    // Strictly wait for first keyframe after configure() or backpressure reset
    if (this.waitingForKeyframe && !isKeyframe) {
      this.droppedBeforeKeyframe += 1;
      return false;
    }

    // Shed queue backlog cleanly on slow tabs: drop delta frames and resync on next IDR
    if (!isKeyframe && decoder.decodeQueueSize > 16) {
      this.droppedForBackpressure += 1;
      this.waitingForKeyframe = true;
      return false;
    }

    // Prepend cached Annex-B SPS/PPS to keyframes that don't carry them inline
    let chunkData = annexB;
    if (isKeyframe && (!inspection.sps || !inspection.pps)) {
      const prefix: Uint8Array[] = [];
      if (!inspection.sps && this.cachedSpsAnnexB) prefix.push(this.cachedSpsAnnexB);
      if (!inspection.pps && this.cachedPpsAnnexB) prefix.push(this.cachedPpsAnnexB);
      if (prefix.length > 0) {
        prefix.push(annexB);
        chunkData = concatBytes(prefix);
      }
    }

    const ChunkCtor = this.EncodedVideoChunkCtor ?? globalThis.EncodedVideoChunk;
    if (typeof ChunkCtor !== "function") {
      this.emitError(new Error("当前浏览器不支持 WebCodecs EncodedVideoChunk"));
      return false;
    }

    let timestampUs = Math.max(0, Math.round(ptsMs * 1000));
    if (timestampUs <= this.lastTimestampUs) {
      timestampUs = this.lastTimestampUs + 16_667;
    }
    this.lastTimestampUs = timestampUs;

    try {
      const chunk = new ChunkCtor({
        type: isKeyframe ? "key" : "delta",
        timestamp: timestampUs,
        data: chunkData,
      });
      decoder.decode(chunk);
      if (isKeyframe) {
        this.waitingForKeyframe = false;
      }
      return true;
    } catch (err) {
      this.waitingForKeyframe = true;
      this.emitError(err instanceof Error ? err : new Error(String(err)));
      return false;
    }
  }

  reset(): void {
    this.frameSequence += 1;
    this.waitingForKeyframe = true;
    this.configuredCodec = null;
    this.cachedSpsAnnexB = null;
    this.cachedPpsAnnexB = null;
    this.lastTimestampUs = -1;
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.close();
        }
      } catch {
        /* Ignore close errors */
      }
      this.decoder = null;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.reset();
    this.canvas = null;
    this.ctx = null;
  }

  private configureDecoder(codec: string): boolean {
    const DecoderCtor = this.VideoDecoderCtor ?? globalThis.VideoDecoder;
    if (typeof DecoderCtor !== "function") {
      this.emitError(new Error("当前浏览器不支持 WebCodecs VideoDecoder 硬件解码"));
      return false;
    }

    try {
      if (!this.decoder || this.decoder.state === "closed") {
        this.decoder = new DecoderCtor({
          output: (frame: VideoFrame) => {
            this.handleDecodedFrame(frame);
          },
          error: (err: DOMException) => {
            this.waitingForKeyframe = true;
            this.emitError(err instanceof Error ? err : new Error(String(err)));
          },
        });
      }

      this.decoder.configure({
        codec,
        hardwareAcceleration: "prefer-hardware",
        optimizeForLatency: true,
      });
      this.configuredCodec = codec;
      this.waitingForKeyframe = true;
      this.onCodecConfigured?.(codec);
      return true;
    } catch (err) {
      this.waitingForKeyframe = true;
      this.emitError(err instanceof Error ? err : new Error(String(err)));
      return false;
    }
  }

  private handleDecodedFrame(frame: VideoFrame): void {
    try {
      if (this.destroyed) return;
      this.frameSequence += 1;
      const width = frame.displayWidth || frame.codedWidth || 0;
      const height = frame.displayHeight || frame.codedHeight || 0;
      const dimsChanged = width > 0 && height > 0 && (width !== this.frameWidth || height !== this.frameHeight);
      if (width > 0 && height > 0) {
        this.frameWidth = width;
        this.frameHeight = height;
      }

      const canvas = this.canvas;
      if (canvas && width > 0 && height > 0) {
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          this.ctx = null;
          this.currentSmoothing = null;
        }
        if (!this.ctx) {
          this.ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
          this.currentSmoothing = null;
        }
        if (this.ctx) {
          if (this.currentSmoothing !== true) {
            this.ctx.imageSmoothingEnabled = true;
            this.ctx.imageSmoothingQuality = "high";
            this.currentSmoothing = true;
          }
          this.ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
        }
      }

      const wasFirst = this.decodedFrames === 0;
      this.decodedFrames += 1;
      if (dimsChanged) {
        this.onFrameDimensions?.({ width: this.frameWidth, height: this.frameHeight });
      }
      if (wasFirst && this.frameWidth > 0 && this.frameHeight > 0) {
        this.onFirstFrame?.({ width: this.frameWidth, height: this.frameHeight });
      }
    } finally {
      try {
        frame.close();
      } catch {
        /* Ignore frame close errors */
      }
    }
  }

  private emitError(error: Error): void {
    this.onError?.(error);
  }
}
