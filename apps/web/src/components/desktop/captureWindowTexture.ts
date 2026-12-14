import { subscribeIdentityChange } from "../../lib/identity";
import type { DesktopPage } from "./DesktopDock";

export type WindowCaptureKey = DesktopPage | "settings" | "iphone";

export interface WindowTextureSnapshot {
  key: WindowCaptureKey;
  canvas: HTMLCanvasElement;
  logicalWidth: number;
  logicalHeight: number;
  pixelScale: number;
  cornerRadius: number;
  theme: "light" | "dark";
  capturedAt: number;
}

export interface CaptureWindowOptions {
  key: WindowCaptureKey;
  theme: "light" | "dark";
  ignoreRootOpacity?: boolean;
}

const MAX_CAPTURE_MS = 28;
const MAX_VISIBLE_ELEMENTS = 520;
const MAX_TEXTURE_SIDE = 2048;
const MAX_DOM_DEPTH = 40;
const MAX_CACHE_ENTRIES = 6;

const SKIPPED_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "TEMPLATE",
  "NOSCRIPT",
  "LINK",
  "META",
  "HEAD",
  "DEFS",
  "TITLE",
]);

const textureCache = new Map<WindowCaptureKey, WindowTextureSnapshot>();

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export function canCaptureWindowCanvas(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  try {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const ctx = probe.getContext("2d");
    return Boolean(ctx && typeof ctx.fillRect === "function");
  } catch {
    return false;
  }
}

export function isCanvasSafeUrl(
  rawUrl: string,
  crossOrigin?: string | null,
  baseHref?: string,
): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/^(?:javascript|vbscript):/i.test(trimmed)) return false;
  if (/^data:image\//i.test(trimmed)) return true;
  if (/^data:/i.test(trimmed)) return false;

  const effectiveBase =
    baseHref ?? (typeof window !== "undefined" && window.location?.href ? window.location.href : "http://localhost/");

  let baseOrigin: string;
  try {
    baseOrigin = new URL(effectiveBase).origin;
  } catch {
    baseOrigin = "";
  }

  if (/^blob:/i.test(trimmed)) {
    const inner = trimmed.slice(5);
    if (!inner || inner.startsWith("null")) {
      return crossOrigin === "anonymous";
    }
    try {
      const parsedBlob = new URL(inner);
      if (baseOrigin && parsedBlob.origin === baseOrigin) return true;
    } catch {
      return false;
    }
    return crossOrigin === "anonymous";
  }

  try {
    const resolved = new URL(trimmed, effectiveBase);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:" && resolved.protocol !== "file:") {
      return false;
    }
    if (baseOrigin && resolved.origin === baseOrigin) {
      return true;
    }
    return crossOrigin === "anonymous";
  } catch {
    return false;
  }
}

function releaseCanvasBuffer(canvas: HTMLCanvasElement): void {
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    /* Ignore synthetic canvas stubs with readonly width/height. */
  }
}

export function cacheWindowTexture(snapshot: WindowTextureSnapshot): void {
  const prev = textureCache.get(snapshot.key);
  if (prev) {
    if (prev.canvas !== snapshot.canvas) releaseCanvasBuffer(prev.canvas);
    textureCache.delete(snapshot.key);
  }
  while (textureCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = textureCache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = textureCache.get(oldest);
    if (evicted && evicted.canvas !== snapshot.canvas) releaseCanvasBuffer(evicted.canvas);
    textureCache.delete(oldest);
  }
  textureCache.set(snapshot.key, snapshot);
}

export function getCachedWindowTexture(
  key: WindowCaptureKey,
  expectedTheme?: "light" | "dark",
): WindowTextureSnapshot | null {
  const entry = textureCache.get(key);
  if (!entry) return null;
  if (expectedTheme && entry.theme !== expectedTheme) return null;
  textureCache.delete(key);
  textureCache.set(key, entry);
  return entry;
}

export function evictWindowTexture(key: WindowCaptureKey): void {
  const entry = textureCache.get(key);
  if (!entry) return;
  releaseCanvasBuffer(entry.canvas);
  textureCache.delete(key);
}

export function clearWindowTextureCache(): void {
  for (const entry of textureCache.values()) {
    releaseCanvasBuffer(entry.canvas);
  }
  textureCache.clear();
}

subscribeIdentityChange(() => {
  clearWindowTextureCache();
});

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  if (radius <= 0.25) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function getColorAlpha(cssColor: string | null | undefined): number {
  if (!cssColor) return 0;
  const c = cssColor.trim().toLowerCase();
  if (!c || c === "transparent" || c === "none") return 0;
  if (c === "rgba(0, 0, 0, 0)" || c === "rgba(0,0,0,0)") return 0;

  if (c.startsWith("#")) {
    if (c.length === 5) {
      const a = Number.parseInt(c[4]! + c[4]!, 16);
      return Number.isFinite(a) ? a / 255 : 1;
    }
    if (c.length === 9) {
      const a = Number.parseInt(c.slice(7, 9), 16);
      return Number.isFinite(a) ? a / 255 : 1;
    }
    return 1;
  }

  const slashIdx = c.indexOf("/");
  if (slashIdx !== -1) {
    const closeIdx = c.lastIndexOf(")");
    const rawAlpha = c.slice(slashIdx + 1, closeIdx === -1 ? undefined : closeIdx).trim();
    if (rawAlpha.endsWith("%")) {
      const pct = Number.parseFloat(rawAlpha);
      return Number.isFinite(pct) ? clamp(pct / 100, 0, 1) : 1;
    }
    const val = Number.parseFloat(rawAlpha);
    return Number.isFinite(val) ? clamp(val, 0, 1) : 1;
  }

  if (c.startsWith("rgba(") || c.startsWith("hsla(")) {
    const parts = c.slice(5, -1).split(",");
    if (parts.length >= 4) {
      const rawA = parts[3]!.trim();
      if (rawA.endsWith("%")) {
        const pct = Number.parseFloat(rawA);
        return Number.isFinite(pct) ? clamp(pct / 100, 0, 1) : 1;
      }
      const val = Number.parseFloat(rawA);
      return Number.isFinite(val) ? clamp(val, 0, 1) : 1;
    }
  }

  return 1;
}

function parseElementZoom(style: CSSStyleDeclaration): number {
  const raw = (style as CSSStyleDeclaration & { zoom?: string }).zoom?.trim();
  if (!raw || raw === "normal" || raw === "1" || raw === "100%") return 1;
  if (raw.endsWith("%")) {
    const pct = Number.parseFloat(raw);
    return Number.isFinite(pct) && pct > 0 ? clamp(pct / 100, 0.1, 8) : 1;
  }
  const val = Number.parseFloat(raw);
  return Number.isFinite(val) && val > 0 ? clamp(val, 0.1, 8) : 1;
}

function parseCornerRadius(
  style: CSSStyleDeclaration,
  w: number,
  h: number,
  zoom = 1,
): number {
  const raw = style.borderTopLeftRadius?.trim() ?? "";
  if (!raw) return 0;
  const firstToken = raw.split(/\s+/)[0] ?? "";
  if (firstToken.endsWith("%")) {
    const pct = Number.parseFloat(firstToken);
    if (!Number.isFinite(pct)) return 0;
    return clamp((Math.min(w, h) * pct) / 100, 0, Math.min(w, h) * 0.5);
  }
  const px = Number.parseFloat(firstToken);
  if (!Number.isFinite(px)) return 0;
  return clamp(px * zoom, 0, Math.min(w, h) * 0.5);
}

function clipsOverflow(style: CSSStyleDeclaration): boolean {
  const ox = style.overflowX || style.overflow;
  const oy = style.overflowY || style.overflow;
  return (
    ox === "hidden" ||
    ox === "clip" ||
    ox === "auto" ||
    ox === "scroll" ||
    oy === "hidden" ||
    oy === "clip" ||
    oy === "auto" ||
    oy === "scroll"
  );
}

function splitTopLevelCommas(input: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      out.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function createCssAngleGradient(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angleDeg: number,
): CanvasGradient {
  const rad = ((angleDeg % 360) * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = -Math.cos(rad);
  const halfLen = (Math.abs(w * sin) + Math.abs(h * cos)) * 0.5;
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  return ctx.createLinearGradient(
    cx - sin * halfLen,
    cy - cos * halfLen,
    cx + sin * halfLen,
    cy + cos * halfLen,
  );
}

function parseDirectionAngle(token: string): number | null {
  const t = token.trim().toLowerCase();
  if (t.endsWith("deg")) {
    const v = Number.parseFloat(t);
    return Number.isFinite(v) ? v : 180;
  }
  if (t.endsWith("turn")) {
    const v = Number.parseFloat(t);
    return Number.isFinite(v) ? v * 360 : 180;
  }
  if (t.endsWith("rad")) {
    const v = Number.parseFloat(t);
    return Number.isFinite(v) ? (v * 180) / Math.PI : 180;
  }
  if (t.startsWith("to ")) {
    const dir = t.slice(3).trim();
    switch (dir) {
      case "top":
        return 0;
      case "right":
        return 90;
      case "bottom":
        return 180;
      case "left":
        return 270;
      case "top right":
      case "right top":
        return 45;
      case "bottom right":
      case "right bottom":
        return 135;
      case "bottom left":
      case "left bottom":
        return 225;
      case "top left":
      case "left top":
        return 315;
      default:
        return 180;
    }
  }
  return null;
}

function parseGradientStop(raw: string): { color: string; offset: number | null } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(.*?)(?:\s+(-?\d+(?:\.\d+)?%))?\s*$/);
  if (!match) return { color: trimmed, offset: null };
  const colorPart = (match[1] ?? "").trim();
  if (!colorPart) return null;
  const pctPart = match[2];
  if (pctPart) {
    const pct = Number.parseFloat(pctPart);
    return {
      color: colorPart,
      offset: Number.isFinite(pct) ? clamp(pct / 100, 0, 1) : null,
    };
  }
  return { color: colorPart, offset: null };
}

function buildCssGradient(
  ctx: CanvasRenderingContext2D,
  bgImage: string,
  x: number,
  y: number,
  w: number,
  h: number,
): CanvasGradient | null {
  const linIdx = bgImage.indexOf("linear-gradient(");
  const radIdx = bgImage.indexOf("radial-gradient(");
  if (linIdx === -1 && radIdx === -1) return null;

  const isLinear = linIdx !== -1 && (radIdx === -1 || linIdx < radIdx);
  const openParen = bgImage.indexOf("(", isLinear ? linIdx : radIdx);
  if (openParen === -1) return null;

  let depth = 0;
  let closeParen = -1;
  for (let i = openParen; i < bgImage.length; i++) {
    if (bgImage[i] === "(") depth++;
    else if (bgImage[i] === ")") {
      depth--;
      if (depth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen === -1) return null;

  const inner = bgImage.slice(openParen + 1, closeParen);
  const args = splitTopLevelCommas(inner);
  if (args.length < 2) return null;

  let stopStartIdx = 0;
  let grad: CanvasGradient;
  if (isLinear) {
    const maybeAngle = parseDirectionAngle(args[0]!);
    if (maybeAngle !== null) {
      stopStartIdx = 1;
      grad = createCssAngleGradient(ctx, x, y, w, h, maybeAngle);
    } else {
      grad = createCssAngleGradient(ctx, x, y, w, h, 180);
    }
  } else {
    const first = args[0]!.toLowerCase();
    if (
      first.includes("circle") ||
      first.includes("ellipse") ||
      first.includes("at ") ||
      first.includes("farthest") ||
      first.includes("closest")
    ) {
      stopStartIdx = 1;
    }
    grad = ctx.createRadialGradient(
      x + w * 0.5,
      y + h * 0.45,
      0,
      x + w * 0.5,
      y + h * 0.5,
      Math.max(w, h) * 0.65,
    );
  }

  const rawStops = args.slice(stopStartIdx);
  if (rawStops.length === 0) return null;

  const stops = rawStops.map(parseGradientStop).filter((s): s is { color: string; offset: number | null } => s !== null);
  if (stops.length === 0) return null;

  let added = 0;
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i]!;
    const fallbackOffset = stops.length === 1 ? 0 : i / (stops.length - 1);
    const offset = stop.offset ?? fallbackOffset;
    try {
      grad.addColorStop(clamp(offset, 0, 1), stop.color);
      added++;
    } catch {
      /* Ignore unsupported color syntax in synthetic environments. */
    }
  }

  return added > 0 ? grad : null;
}

function drawImageWithObjectFit(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  objectFit: string,
): void {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (nw <= 0 || nh <= 0) return;

  if (objectFit === "contain" || objectFit === "scale-down") {
    const scale =
      objectFit === "scale-down" ? Math.min(1, w / nw, h / nh) : Math.min(w / nw, h / nh);
    const dw = nw * scale;
    const dh = nh * scale;
    ctx.drawImage(img, x + (w - dw) * 0.5, y + (h - dh) * 0.5, dw, dh);
    return;
  }

  if (objectFit === "cover") {
    const scale = Math.max(w / nw, h / nh);
    const sw = w / scale;
    const sh = h / scale;
    const sx = (nw - sw) * 0.5;
    const sy = (nh - sh) * 0.5;
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
    return;
  }

  ctx.drawImage(img, x, y, w, h);
}

function drawImagePlaceholder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  alt: string | null | undefined,
  isDark: boolean,
): void {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, Math.max(4, radius));
  ctx.fillStyle = isDark ? "rgba(148, 163, 184, 0.16)" : "rgba(15, 23, 42, 0.07)";
  ctx.fill();
  ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.14)" : "rgba(15, 23, 42, 0.12)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const label = (alt ?? "").trim();
  if (label && w >= 18 && h >= 18) {
    const glyph = Array.from(label)[0] ?? "";
    if (glyph) {
      const fontPx = clamp(Math.round(Math.min(w, h) * 0.42), 9, 18);
      ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = isDark ? "rgba(226, 232, 240, 0.78)" : "rgba(51, 65, 85, 0.75)";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(glyph, x + w * 0.5, y + h * 0.5);
    }
  }
  ctx.restore();
}

function paintCanvasSurfaceBackdrop(
  ctx: CanvasRenderingContext2D,
  canvasEl: HTMLCanvasElement,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  isDark: boolean,
): void {
  if (w < 24 || h < 24) return;
  const isMapLike =
    Boolean(
      canvasEl.closest?.(
        ".atlas-map, .maplibregl-map, .cesium-widget, .cesium-viewer, .atlas-globe, [data-map-stage]",
      ),
    ) ||
    (w > 200 && h > 140);

  ctx.save();
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.clip();

  const grad = createCssAngleGradient(ctx, x, y, w, h, 155);
  if (isMapLike) {
    if (isDark) {
      grad.addColorStop(0, "#132033");
      grad.addColorStop(0.55, "#0f1928");
      grad.addColorStop(1, "#16263d");
    } else {
      grad.addColorStop(0, "#e5effa");
      grad.addColorStop(0.55, "#d8e7f6");
      grad.addColorStop(1, "#eaf2fb");
    }
  } else if (isDark) {
    grad.addColorStop(0, "#192231");
    grad.addColorStop(1, "#121926");
  } else {
    grad.addColorStop(0, "#f1f5fb");
    grad.addColorStop(1, "#e5edf8");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  if (isMapLike) {
    ctx.strokeStyle = isDark ? "rgba(125, 211, 252, 0.08)" : "rgba(30, 64, 175, 0.07)";
    ctx.lineWidth = 1;
    const step = clamp(Math.round(Math.min(w, h) / 5), 36, 96);
    ctx.beginPath();
    for (let gx = x + step; gx < x + w; gx += step) {
      ctx.moveTo(gx, y);
      ctx.lineTo(gx, y + h);
    }
    for (let gy = y + step; gy < y + h; gy += step) {
      ctx.moveTo(x, gy);
      ctx.lineTo(x + w, gy);
    }
    ctx.stroke();
  }

  ctx.restore();
}

function applySvgTransform(ctx: CanvasRenderingContext2D, rawTransform: string | null): void {
  if (!rawTransform) return;
  const re = /(translate|scale|rotate)\(\s*([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(rawTransform)) !== null) {
    const fn = match[1];
    const nums = (match[2] ?? "")
      .trim()
      .split(/[\s,]+/)
      .map((s) => Number.parseFloat(s))
      .filter((n) => Number.isFinite(n));
    if (fn === "translate" && nums.length >= 1) {
      ctx.translate(nums[0]!, nums[1] ?? 0);
    } else if (fn === "scale" && nums.length >= 1) {
      ctx.scale(nums[0]!, nums[1] ?? nums[0]!);
    } else if (fn === "rotate" && nums.length >= 1) {
      const rad = (nums[0]! * Math.PI) / 180;
      if (nums.length >= 3) {
        ctx.translate(nums[1]!, nums[2]!);
        ctx.rotate(rad);
        ctx.translate(-nums[1]!, -nums[2]!);
      } else {
        ctx.rotate(rad);
      }
    }
  }
}

function resolveSvgPaint(
  ctx: CanvasRenderingContext2D,
  rawPaint: string | null,
  currentColor: string,
  defsGradients: Map<string, Element>,
  vbW: number,
  vbH: number,
): string | CanvasGradient | null {
  if (!rawPaint) return null;
  const p = rawPaint.trim();
  if (!p || p === "none" || p === "transparent") return null;
  if (p === "currentColor" || p === "currentcolor") return currentColor;

  const urlMatch = p.match(/^url\(\s*['"]?#([^'")\s]+)['"]?\s*\)$/i);
  if (urlMatch) {
    const id = urlMatch[1]!;
    const gradEl = defsGradients.get(id);
    if (!gradEl) return currentColor;
    const units = gradEl.getAttribute("gradientUnits") || "objectBoundingBox";
    const parseCoord = (attr: string | null, fallback: number, span: number): number => {
      if (!attr) return fallback * span;
      const v = Number.parseFloat(attr);
      if (!Number.isFinite(v)) return fallback * span;
      if (attr.endsWith("%")) return (v / 100) * span;
      return units === "userSpaceOnUse" ? v : v * span;
    };
    const x1 = parseCoord(gradEl.getAttribute("x1"), 0, vbW);
    const y1 = parseCoord(gradEl.getAttribute("y1"), 0, vbH);
    const x2 = parseCoord(gradEl.getAttribute("x2"), 1, vbW);
    const y2 = parseCoord(gradEl.getAttribute("y2"), 0, vbH);
    const grad = ctx.createLinearGradient(x1, y1, x2, y2);
    const stops = gradEl.querySelectorAll("stop");
    let count = 0;
    stops.forEach((stopEl, idx) => {
      const rawOffset = stopEl.getAttribute("offset") ?? "";
      let offset = stops.length <= 1 ? 0 : idx / (stops.length - 1);
      if (rawOffset.endsWith("%")) {
        const pct = Number.parseFloat(rawOffset);
        if (Number.isFinite(pct)) offset = pct / 100;
      } else if (rawOffset) {
        const val = Number.parseFloat(rawOffset);
        if (Number.isFinite(val)) offset = val;
      }
      const stopColor =
        stopEl.getAttribute("stop-color") ||
        stopEl.getAttribute("stopColor") ||
        stopEl.style?.stopColor ||
        currentColor;
      try {
        grad.addColorStop(clamp(offset, 0, 1), stopColor);
        count++;
      } catch {
        /* Ignore invalid stop color. */
      }
    });
    return count > 0 ? grad : currentColor;
  }

  return p;
}

function paintSvgElement(
  ctx: CanvasRenderingContext2D,
  svg: SVGSVGElement,
  x: number,
  y: number,
  w: number,
  h: number,
  style: CSSStyleDeclaration,
  isDark: boolean,
): void {
  if (w < 1 || h < 1) return;
  const vbAttr = svg.getAttribute("viewBox")?.trim();
  let vbX = 0;
  let vbY = 0;
  let vbW = w;
  let vbH = h;
  if (vbAttr) {
    const parts = vbAttr.split(/[\s,]+/).map((n) => Number.parseFloat(n));
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n)) && parts[2]! > 0 && parts[3]! > 0) {
      vbX = parts[0]!;
      vbY = parts[1]!;
      vbW = parts[2]!;
      vbH = parts[3]!;
    }
  } else {
    const attrW = Number.parseFloat(svg.getAttribute("width") ?? "");
    const attrH = Number.parseFloat(svg.getAttribute("height") ?? "");
    if (Number.isFinite(attrW) && attrW > 0) vbW = attrW;
    if (Number.isFinite(attrH) && attrH > 0) vbH = attrH;
  }

  const currentColor =
    style.color && getColorAlpha(style.color) > 0
      ? style.color
      : isDark
        ? "#f8fafc"
        : "#0f172a";

  const svgDefaultFill = svg.getAttribute("fill") ?? "currentColor";
  const svgDefaultStroke = svg.getAttribute("stroke") ?? "none";
  const svgDefaultStrokeWidth = Number.parseFloat(svg.getAttribute("stroke-width") ?? svg.getAttribute("strokeWidth") ?? "2") || 2;
  const svgDefaultLinecap = (svg.getAttribute("stroke-linecap") ?? svg.getAttribute("strokeLinecap") ?? "round") as CanvasLineCap;
  const svgDefaultLinejoin = (svg.getAttribute("stroke-linejoin") ?? svg.getAttribute("strokeLinejoin") ?? "round") as CanvasLineJoin;

  const defsGradients = new Map<string, Element>();
  svg.querySelectorAll("linearGradient[id]").forEach((g) => {
    const id = g.getAttribute("id");
    if (id) defsGradients.set(id, g);
  });

  const hasPath2D = typeof Path2D === "function";

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / vbW, h / vbH);
  ctx.translate(-vbX, -vbY);

  const walkSvgNode = (
    node: Element,
    inheritedFill: string,
    inheritedStroke: string,
    inheritedStrokeW: number,
  ) => {
    const tag = node.tagName.toLowerCase();
    if (tag === "defs" || tag === "title" || tag === "desc" || tag === "clippath" || tag === "mask") {
      return;
    }

    const rawFill = node.getAttribute("fill") ?? inheritedFill;
    const rawStroke = node.getAttribute("stroke") ?? inheritedStroke;
    const rawStrokeW =
      Number.parseFloat(node.getAttribute("stroke-width") ?? node.getAttribute("strokeWidth") ?? "") ||
      inheritedStrokeW;

    ctx.save();
    applySvgTransform(ctx, node.getAttribute("transform"));

    const nodeOpacity = Number.parseFloat(node.getAttribute("opacity") ?? "1");
    if (Number.isFinite(nodeOpacity) && nodeOpacity < 1) {
      ctx.globalAlpha *= clamp(nodeOpacity, 0, 1);
    }

    if (tag === "g" || tag === "svg") {
      for (let i = 0; i < node.children.length; i++) {
        walkSvgNode(node.children[i]!, rawFill, rawStroke, rawStrokeW);
      }
      ctx.restore();
      return;
    }

    const fillStyle = resolveSvgPaint(ctx, rawFill, currentColor, defsGradients, vbW, vbH);
    const strokeStyle = resolveSvgPaint(ctx, rawStroke, currentColor, defsGradients, vbW, vbH);
    if (!fillStyle && !strokeStyle) {
      ctx.restore();
      return;
    }

    const dashAttr = node.getAttribute("stroke-dasharray") ?? node.getAttribute("strokeDasharray");
    if (dashAttr && dashAttr !== "none" && typeof ctx.setLineDash === "function") {
      const dashes = dashAttr
        .split(/[\s,]+/)
        .map((n) => Number.parseFloat(n))
        .filter((n) => Number.isFinite(n) && n >= 0);
      ctx.setLineDash(dashes);
    }

    ctx.lineWidth = rawStrokeW;
    ctx.lineCap = (node.getAttribute("stroke-linecap") ?? node.getAttribute("strokeLinecap") ?? svgDefaultLinecap) as CanvasLineCap;
    ctx.lineJoin = (node.getAttribute("stroke-linejoin") ?? node.getAttribute("strokeLinejoin") ?? svgDefaultLinejoin) as CanvasLineJoin;

    if (tag === "path") {
      const d = node.getAttribute("d");
      if (d && hasPath2D) {
        try {
          const path2d = new Path2D(d);
          if (fillStyle) {
            ctx.fillStyle = fillStyle;
            ctx.fill(path2d);
          }
          if (strokeStyle) {
            ctx.strokeStyle = strokeStyle;
            ctx.stroke(path2d);
          }
        } catch {
          /* Ignore malformed SVG path data. */
        }
      }
      ctx.restore();
      return;
    }

    let drewPrimitive = false;
    if (tag === "rect") {
      const rx = Number.parseFloat(node.getAttribute("rx") ?? node.getAttribute("ry") ?? "0") || 0;
      const px = Number.parseFloat(node.getAttribute("x") ?? "0") || 0;
      const py = Number.parseFloat(node.getAttribute("y") ?? "0") || 0;
      const pw = Number.parseFloat(node.getAttribute("width") ?? "0") || 0;
      const ph = Number.parseFloat(node.getAttribute("height") ?? "0") || 0;
      if (pw > 0 && ph > 0) {
        roundRectPath(ctx, px, py, pw, ph, rx);
        drewPrimitive = true;
      }
    } else if (tag === "circle") {
      const cx = Number.parseFloat(node.getAttribute("cx") ?? "0") || 0;
      const cy = Number.parseFloat(node.getAttribute("cy") ?? "0") || 0;
      const r = Number.parseFloat(node.getAttribute("r") ?? "0") || 0;
      if (r > 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        drewPrimitive = true;
      }
    } else if (tag === "ellipse") {
      const cx = Number.parseFloat(node.getAttribute("cx") ?? "0") || 0;
      const cy = Number.parseFloat(node.getAttribute("cy") ?? "0") || 0;
      const rx = Number.parseFloat(node.getAttribute("rx") ?? "0") || 0;
      const ry = Number.parseFloat(node.getAttribute("ry") ?? "0") || 0;
      if (rx > 0 && ry > 0 && typeof ctx.ellipse === "function") {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        drewPrimitive = true;
      }
    } else if (tag === "line") {
      const x1 = Number.parseFloat(node.getAttribute("x1") ?? "0") || 0;
      const y1 = Number.parseFloat(node.getAttribute("y1") ?? "0") || 0;
      const x2 = Number.parseFloat(node.getAttribute("x2") ?? "0") || 0;
      const y2 = Number.parseFloat(node.getAttribute("y2") ?? "0") || 0;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      drewPrimitive = true;
    } else if (tag === "polyline" || tag === "polygon") {
      const pts = (node.getAttribute("points") ?? "")
        .trim()
        .split(/[\s,]+/)
        .map((n) => Number.parseFloat(n))
        .filter((n) => Number.isFinite(n));
      if (pts.length >= 4) {
        ctx.beginPath();
        ctx.moveTo(pts[0]!, pts[1]!);
        for (let i = 2; i + 1 < pts.length; i += 2) {
          ctx.lineTo(pts[i]!, pts[i + 1]!);
        }
        if (tag === "polygon") ctx.closePath();
        drewPrimitive = true;
      }
    }

    if (drewPrimitive) {
      if (fillStyle && tag !== "line") {
        ctx.fillStyle = fillStyle;
        ctx.fill();
      }
      if (strokeStyle) {
        ctx.strokeStyle = strokeStyle;
        ctx.stroke();
      }
    }
    ctx.restore();
  };

  for (let i = 0; i < svg.children.length; i++) {
    walkSvgNode(svg.children[i]!, svgDefaultFill, svgDefaultStroke, svgDefaultStrokeWidth);
  }
  ctx.restore();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  if (maxLines <= 1 || maxWidth <= 8) return [text];
  const tokens = text.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]|\S+\s*|\s+/g) ?? [text];
  const lines: string[] = [];
  let current = "";

  const measure = (str: string): number => {
    if (typeof ctx.measureText === "function") {
      const m = ctx.measureText(str);
      if (m && Number.isFinite(m.width) && m.width > 0) return m.width;
    }
    return str.length * 8;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const candidate = current + token;
    if (!current || measure(candidate) <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current.trimEnd());
      if (lines.length >= maxLines - 1) {
        current = tokens.slice(i).join("").trimStart();
        break;
      }
      current = token.trimStart();
    }
  }
  if (current.trim()) {
    lines.push(current.trimEnd());
  }
  return lines.slice(0, maxLines);
}

function paintFormControl(
  ctx: CanvasRenderingContext2D,
  el: HTMLElement,
  tag: string,
  x: number,
  y: number,
  w: number,
  h: number,
  style: CSSStyleDeclaration,
  isDark: boolean,
  zoom = 1,
): void {
  if (tag === "INPUT") {
    const input = el as HTMLInputElement;
    const type = (input.type || "text").toLowerCase();
    if (type === "range") {
      const min = Number.parseFloat(input.min || "0") || 0;
      const max = Number.parseFloat(input.max || "100") || 100;
      const val = Number.parseFloat(input.value || String(min)) || min;
      const ratio = max > min ? clamp((val - min) / (max - min), 0, 1) : 0.5;
      const cy = y + h * 0.5;
      const trackH = 4 * zoom;
      const pad = 7 * zoom;
      const trackW = Math.max(8, w - pad * 2);

      ctx.save();
      roundRectPath(ctx, x + pad, cy - trackH * 0.5, trackW, trackH, 2 * zoom);
      ctx.fillStyle = isDark ? "rgba(148, 163, 184, 0.28)" : "rgba(15, 23, 42, 0.14)";
      ctx.fill();

      roundRectPath(ctx, x + pad, cy - trackH * 0.5, Math.max(4 * zoom, trackW * ratio), trackH, 2 * zoom);
      ctx.fillStyle = "#38bdf8";
      ctx.fill();

      const thumbX = x + pad + trackW * ratio;
      ctx.beginPath();
      ctx.arc(thumbX, cy, 6.5 * zoom, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.strokeStyle = "rgba(15, 23, 42, 0.22)";
      ctx.lineWidth = Math.max(0.5, zoom);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (type === "checkbox" || type === "radio" || type === "hidden" || type === "button" || type === "submit") {
      return;
    }
  }

  let displayValue = "";
  let isPlaceholder = false;
  if (tag === "INPUT") {
    const input = el as HTMLInputElement;
    const rawVal = input.value ?? "";
    if (rawVal) {
      displayValue = input.type === "password" ? "•".repeat(Math.min(rawVal.length, 24)) : rawVal;
    } else if (input.placeholder) {
      displayValue = input.placeholder;
      isPlaceholder = true;
    }
  } else if (tag === "TEXTAREA") {
    const area = el as HTMLTextAreaElement;
    if (area.value) {
      displayValue = area.value;
    } else if (area.placeholder) {
      displayValue = area.placeholder;
      isPlaceholder = true;
    }
  } else if (tag === "SELECT") {
    const sel = el as HTMLSelectElement;
    displayValue = sel.selectedOptions?.[0]?.textContent?.trim() || sel.value || "";
  }

  if (!displayValue) return;

  const padL = (Number.parseFloat(style.paddingLeft || "8") || 8) * zoom;
  const padR = (Number.parseFloat(style.paddingRight || "8") || 8) * zoom;
  const padT = (Number.parseFloat(style.paddingTop || "6") || 6) * zoom;
  const fontPx = (Number.parseFloat(style.fontSize || "13") || 13) * zoom;
  const innerW = Math.max(8, w - padL - padR);
  const innerH = Math.max(8, h - padT * 2);

  ctx.save();
  ctx.beginPath();
  ctx.rect(x + padL, y + 2 * zoom, innerW, Math.max(4, h - 4 * zoom));
  ctx.clip();
  ctx.font = `${style.fontWeight || "400"} ${fontPx.toFixed(2)}px ${style.fontFamily || "sans-serif"}`;
  ctx.fillStyle = style.color || (isDark ? "#f8fafc" : "#0f172a");
  if (isPlaceholder) ctx.globalAlpha *= 0.48;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  if (tag === "TEXTAREA") {
    const rawLineH = Number.parseFloat(style.lineHeight || "");
    const lineH = Math.max(fontPx * 1.42, Number.isFinite(rawLineH) ? rawLineH * zoom : fontPx * 1.42);
    const maxLines = clamp(Math.floor(innerH / lineH), 1, 8);
    const rawParagraphs = displayValue.split(/\r?\n/);
    let drawn = 0;
    for (const para of rawParagraphs) {
      if (drawn >= maxLines) break;
      const wrapped = para ? wrapTextLines(ctx, para, innerW, maxLines - drawn) : [""];
      for (const line of wrapped) {
        if (drawn >= maxLines) break;
        if (line) ctx.fillText(line, x + padL, y + padT + drawn * lineH);
        drawn++;
      }
    }
  } else {
    const ty = y + Math.max(2 * zoom, (h - fontPx) * 0.5);
    ctx.fillText(displayValue, x + padL, ty);
  }
  ctx.restore();
}

function paintMinimalHeadlessFallback(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  isDark: boolean,
): void {
  const barH = Math.min(36, Math.max(24, h * 0.1));
  ctx.fillStyle = isDark ? "rgba(30, 41, 59, 0.72)" : "rgba(255, 255, 255, 0.72)";
  ctx.fillRect(0, 0, w, barH);
  const colors = ["#ff5f57", "#febc2e", "#28c840"];
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(18 + i * 18, barH * 0.5, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = colors[i]!;
    ctx.fill();
  }
  ctx.fillStyle = isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(15, 23, 42, 0.08)";
  ctx.fillRect(0, barH, w, 1);
}

export function captureWindowTexture(
  winEl: HTMLElement,
  options: CaptureWindowOptions,
): WindowTextureSnapshot | null {
  if (!winEl || !canCaptureWindowCanvas()) return null;

  const winRect = winEl.getBoundingClientRect();
  if (winRect.width < 2 || winRect.height < 2) return null;

  const rootStyle = window.getComputedStyle(winEl);
  if (rootStyle.display === "none" || rootStyle.visibility === "hidden") {
    return null;
  }
  if (!options.ignoreRootOpacity) {
    const rootAlpha = Number.parseFloat(rootStyle.opacity || "1");
    if (Number.isFinite(rootAlpha) && rootAlpha < 0.02) {
      return null;
    }
  }

  const logicalWidth = Math.max(1, Math.round(winRect.width));
  const logicalHeight = Math.max(1, Math.round(winRect.height));
  const rawDpr = clamp(window.devicePixelRatio || 1, 1, 1.75);
  const pixelScale = Math.min(
    rawDpr,
    MAX_TEXTURE_SIDE / logicalWidth,
    MAX_TEXTURE_SIDE / logicalHeight,
  );

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(logicalWidth * pixelScale));
  canvas.height = Math.max(1, Math.round(logicalHeight * pixelScale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const startMs = nowMs();
  const isDark = options.theme === "dark" || options.key === "iphone";
  const rootZoom = parseElementZoom(rootStyle);

  const rawRootRadius = rootStyle.borderTopLeftRadius?.trim() ?? "";
  let cornerRadius: number;
  if (rawRootRadius !== "") {
    cornerRadius = clamp(parseCornerRadius(rootStyle, logicalWidth, logicalHeight, rootZoom), 0, 48);
  } else if (winEl.classList?.contains("is-maximized")) {
    cornerRadius = 0;
  } else {
    cornerRadius = options.key === "iphone" ? 40 : 16;
  }

  ctx.setTransform(pixelScale, 0, 0, pixelScale, 0, 0);
  ctx.clearRect(0, 0, logicalWidth, logicalHeight);

  // Pass 0: Frosted opaque backing surface + root background
  ctx.save();
  roundRectPath(ctx, 0, 0, logicalWidth, logicalHeight, cornerRadius);
  ctx.clip();

  const backingGrad = createCssAngleGradient(ctx, 0, 0, logicalWidth, logicalHeight, 165);
  if (isDark) {
    backingGrad.addColorStop(0, "#1b2333");
    backingGrad.addColorStop(1, "#111723");
  } else {
    backingGrad.addColorStop(0, "#f4f8ff");
    backingGrad.addColorStop(1, "#e6effb");
  }
  ctx.fillStyle = backingGrad;
  ctx.fillRect(0, 0, logicalWidth, logicalHeight);

  if (getColorAlpha(rootStyle.backgroundColor) > 0.01) {
    ctx.fillStyle = rootStyle.backgroundColor;
    ctx.fillRect(0, 0, logicalWidth, logicalHeight);
  }
  if (rootStyle.backgroundImage && rootStyle.backgroundImage.includes("gradient(")) {
    const rootGrad = buildCssGradient(
      ctx,
      rootStyle.backgroundImage,
      0,
      0,
      logicalWidth,
      logicalHeight,
    );
    if (rootGrad) {
      ctx.fillStyle = rootGrad;
      ctx.fillRect(0, 0, logicalWidth, logicalHeight);
    }
  }

  const sharedRange = typeof document.createRange === "function" ? document.createRange() : null;
  let visibleElements = 0;
  let paintedChildRects = 0;

  const paintTextRun = (
    textNode: Text,
    parentEl: HTMLElement,
    parentStyle: CSSStyleDeclaration,
    px: number,
    py: number,
    pw: number,
    ph: number,
    zoom: number,
    fallbackInlineCursorX = 0,
  ): number => {
    if (nowMs() - startMs > MAX_CAPTURE_MS) return fallbackInlineCursorX;
    const raw = textNode.nodeValue;
    if (!raw || !raw.trim()) return fallbackInlineCursorX;
    const resolvedTextColor = parentStyle.color?.trim()
      ? parentStyle.color
      : isDark
        ? "#f8fafc"
        : "#0f172a";
    if (getColorAlpha(resolvedTextColor) < 0.02) return fallbackInlineCursorX;

    const fontPx = (Number.parseFloat(parentStyle.fontSize || "13") || 13) * zoom;
    if (fontPx < 2) return fallbackInlineCursorX;

    const preserveWs = (parentStyle.whiteSpace || "").startsWith("pre");
    const hasLeadingSpace = !preserveWs && /^\s/.test(raw);
    const hasTrailingSpace = !preserveWs && /\s$/.test(raw);
    const trimmedCore = preserveWs ? raw : raw.replace(/\s+/g, " ").trim();
    if (!trimmedCore) return fallbackInlineCursorX;
    const text =
      parentEl.childNodes.length > 1 && !preserveWs
        ? `${hasLeadingSpace && fallbackInlineCursorX > 0 ? " " : ""}${trimmedCore}${hasTrailingSpace ? " " : ""}`
        : trimmedCore;

    const fontStyle =
      parentStyle.fontStyle && parentStyle.fontStyle !== "normal" ? `${parentStyle.fontStyle} ` : "";
    ctx.font = `${fontStyle}${parentStyle.fontWeight || "400"} ${fontPx.toFixed(2)}px ${parentStyle.fontFamily || "sans-serif"}`;
    ctx.fillStyle = resolvedTextColor;
    ctx.textBaseline = "top";

    const padL = (Number.parseFloat(parentStyle.paddingLeft || "0") || 0) * zoom;
    const padR = (Number.parseFloat(parentStyle.paddingRight || "0") || 0) * zoom;
    const padT = (Number.parseFloat(parentStyle.paddingTop || "0") || 0) * zoom;
    const padB = (Number.parseFloat(parentStyle.paddingBottom || "0") || 0) * zoom;
    const contentLeft = px + padL;
    const contentWidth = Math.max(8, pw - padL - padR);
    const rawLineH = Number.parseFloat(parentStyle.lineHeight || "");
    const computedLineH = Number.isFinite(rawLineH) && rawLineH > 0 ? rawLineH * zoom : 0;

    // Fast box-wrapped path whenever this Text node is the sole child node of its parent (skips expensive DOM Range.getClientRects layout queries)
    if (parentEl.childNodes.length === 1) {
      if (ph <= fontPx * 1.85 && !text.includes("\n")) {
        const disp = parentStyle.display || "";
        const align = parentStyle.textAlign || "left";
        const isFlexCenter = disp.includes("flex") && parentStyle.justifyContent === "center";
        const ty =
          disp.includes("flex") && parentStyle.alignItems === "center"
            ? py + (ph - fontPx) * 0.5
            : py + padT + Math.max(0, (ph - padT - padB - fontPx) * 0.5);

        if (align === "center" || isFlexCenter) {
          ctx.textAlign = "center";
          ctx.fillText(text, px + pw * 0.5, ty);
        } else if (align === "right" || align === "end") {
          ctx.textAlign = "right";
          ctx.fillText(text, px + pw - padR, ty);
        } else {
          ctx.textAlign = "left";
          ctx.fillText(text, contentLeft, ty);
        }
        return fallbackInlineCursorX;
      }
      const lineHeight = computedLineH || fontPx * 1.38;
      const maxLines = clamp(Math.floor(Math.max(fontPx, ph - padT - padB) / lineHeight), 1, 6);
      const lines = wrapTextLines(ctx, trimmedCore, contentWidth, maxLines);
      ctx.textAlign = "left";
      for (let i = 0; i < lines.length; i++) {
        const ly = py + padT + i * lineHeight;
        if (ly + fontPx < 0) continue;
        if (ly >= logicalHeight) break;
        ctx.fillText(lines[i]!, contentLeft, ly);
      }
      return fallbackInlineCursorX;
    }

    // Multi-line or multi-sibling-node path via Range client rects
    if (sharedRange) {
      try {
        sharedRange.selectNodeContents(textNode);
        const rects = sharedRange.getClientRects?.();
        if (rects && rects.length === 1) {
          const r0 = rects[0]!;
          const rx = r0.left - winRect.left;
          const ry = r0.top - winRect.top + Math.max(0, (r0.height - fontPx) * 0.5);
          if (rx + r0.width > 0 && ry + r0.height > 0 && rx < logicalWidth && ry < logicalHeight) {
            ctx.textAlign = "left";
            ctx.fillText(trimmedCore, rx, ry);
          }
          return rx - contentLeft + r0.width;
        }
        if (rects && rects.length > 1) {
          const r0 = rects[0]!;
          const firstLineLeft = r0.left - winRect.left;
          const baseTop = r0.top - winRect.top;
          if (baseTop >= logicalHeight) return fallbackInlineCursorX;
          const lineCount = Math.min(rects.length, 6);
          const lineHeight = computedLineH || Math.max(fontPx * 1.38, r0.height);
          const lines = wrapTextLines(ctx, trimmedCore, contentWidth, lineCount);
          ctx.textAlign = "left";
          for (let i = 0; i < lines.length; i++) {
            const ly = baseTop + i * lineHeight;
            if (ly + fontPx < 0) continue;
            if (ly >= logicalHeight) break;
            const lxLine = i === 0 ? firstLineLeft : contentLeft;
            ctx.fillText(lines[i]!, lxLine, ly);
          }
          return fallbackInlineCursorX;
        }
      } catch {
        /* Fallback to box-wrapped lines when Range API is unavailable. */
      }
    }

    // Fallback box-wrapped / inline-cursor text (e.g. headless DOM without Range layout)
    const measuredW =
      typeof ctx.measureText === "function"
        ? ctx.measureText(text).width || text.length * fontPx * 0.55
        : text.length * fontPx * 0.55;
    if (parentEl.childNodes.length > 1 && ph <= fontPx * 1.85 && !text.includes("\n")) {
      const tx = contentLeft + fallbackInlineCursorX;
      const ty = py + padT + Math.max(0, (ph - padT - padB - fontPx) * 0.5);
      if (tx < px + pw && ty < logicalHeight) {
        ctx.textAlign = "left";
        ctx.fillText(text, tx, ty);
      }
      return fallbackInlineCursorX + measuredW;
    }

    const lineHeight = computedLineH || fontPx * 1.38;
    const maxLines = clamp(Math.floor(Math.max(fontPx, ph - padT - padB) / lineHeight), 1, 6);
    const lines = wrapTextLines(ctx, trimmedCore, contentWidth, maxLines);
    ctx.textAlign = "left";
    for (let i = 0; i < lines.length; i++) {
      const ly = py + padT + i * lineHeight;
      if (ly >= logicalHeight) break;
      ctx.fillText(lines[i]!, i === 0 ? contentLeft + fallbackInlineCursorX : contentLeft, ly);
    }
    return fallbackInlineCursorX + measuredW;
  };

  const walkElement = (el: HTMLElement, depth: number, parentZoom: number): number => {
    if (depth > MAX_DOM_DEPTH) return 0;
    if (visibleElements >= MAX_VISIBLE_ELEMENTS) return 0;
    if (nowMs() - startMs > MAX_CAPTURE_MS) return 0;

    const tag = el.tagName?.toUpperCase() ?? "";
    if (!tag || SKIPPED_TAGS.has(tag)) return 0;
    if (el.hidden || el.hasAttribute?.("hidden") || el.classList?.contains("os-resize-handle")) return 0;

    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return 0;

    const opacity = Number.parseFloat(style.opacity || "1");
    if (Number.isFinite(opacity) && opacity < 0.02) return 0;

    const effectiveZoom = clamp(parentZoom * parseElementZoom(style), 0.1, 8);
    const isContents = style.display === "contents";
    const rect = el.getBoundingClientRect();
    const rectRightIfPositive = rect.width > 0 ? rect.right : 0;
    const lx = rect.left - winRect.left;
    const ly = rect.top - winRect.top;
    const lw = rect.width;
    const lh = rect.height;

    const outOfView =
      lw < 0.5 ||
      lh < 0.5 ||
      lx + lw <= 0 ||
      ly + lh <= 0 ||
      lx >= logicalWidth ||
      ly >= logicalHeight;

    if (outOfView) {
      if (clipsOverflow(style)) return 0;
      if (!isContents && el.childElementCount === 0) return 0;
      for (let i = 0; i < el.children.length; i++) {
        walkElement(el.children[i] as HTMLElement, depth + 1, effectiveZoom);
      }
      return 0;
    }

    visibleElements++;
    paintedChildRects++;

    const hasOpacity = Number.isFinite(opacity) && opacity < 0.999;
    const shouldClip = clipsOverflow(style);
    const elRadius = parseCornerRadius(style, lw, lh, effectiveZoom);

    if (hasOpacity) {
      ctx.save();
      ctx.globalAlpha *= clamp(opacity, 0, 1);
    }

    // Box background, shadow & CSS gradients
    const bgAlpha = getColorAlpha(style.backgroundColor);
    const hasGrad = Boolean(style.backgroundImage && style.backgroundImage.includes("gradient("));
    const hasShadow =
      lw > 40 &&
      lh > 24 &&
      Boolean(style.boxShadow && style.boxShadow !== "none") &&
      (bgAlpha > 0.3 || hasGrad);

    if (bgAlpha > 0.01) {
      if (hasShadow) {
        ctx.shadowColor = isDark ? "rgba(2, 6, 18, 0.34)" : "rgba(15, 23, 42, 0.09)";
        ctx.shadowBlur = 12;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 4;
      }
      roundRectPath(ctx, lx, ly, lw, lh, elRadius);
      ctx.fillStyle = style.backgroundColor;
      ctx.fill();
      if (hasShadow) {
        ctx.shadowColor = "transparent";
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      }
    }

    if (hasGrad) {
      const grad = buildCssGradient(ctx, style.backgroundImage, lx, ly, lw, lh);
      if (grad) {
        if (hasShadow && bgAlpha <= 0.01) {
          ctx.shadowColor = isDark ? "rgba(2, 6, 18, 0.34)" : "rgba(15, 23, 42, 0.09)";
          ctx.shadowBlur = 12;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 4;
        }
        roundRectPath(ctx, lx, ly, lw, lh, elRadius);
        ctx.fillStyle = grad;
        ctx.fill();
        if (hasShadow && bgAlpha <= 0.01) {
          ctx.shadowColor = "transparent";
          ctx.shadowBlur = 0;
          ctx.shadowOffsetY = 0;
        }
      }
    }

    // Borders & hairlines (scaled by effective CSS zoom)
    const bt =
      style.borderTopStyle !== "none"
        ? (Number.parseFloat(style.borderTopWidth || "0") || 0) * effectiveZoom
        : 0;
    const br =
      style.borderRightStyle !== "none"
        ? (Number.parseFloat(style.borderRightWidth || "0") || 0) * effectiveZoom
        : 0;
    const bb =
      style.borderBottomStyle !== "none"
        ? (Number.parseFloat(style.borderBottomWidth || "0") || 0) * effectiveZoom
        : 0;
    const bl =
      style.borderLeftStyle !== "none"
        ? (Number.parseFloat(style.borderLeftWidth || "0") || 0) * effectiveZoom
        : 0;

    if (
      bt >= 0.4 &&
      Math.abs(bt - br) < 0.5 &&
      Math.abs(bt - bb) < 0.5 &&
      Math.abs(bt - bl) < 0.5 &&
      getColorAlpha(style.borderTopColor) > 0.01
    ) {
      roundRectPath(
        ctx,
        lx + bt * 0.5,
        ly + bt * 0.5,
        Math.max(0, lw - bt),
        Math.max(0, lh - bt),
        Math.max(0, elRadius - bt * 0.5),
      );
      ctx.strokeStyle = style.borderTopColor;
      ctx.lineWidth = bt;
      ctx.stroke();
    } else {
      if (bt >= 0.4 && getColorAlpha(style.borderTopColor) > 0.01) {
        ctx.fillStyle = style.borderTopColor;
        ctx.fillRect(lx, ly, lw, bt);
      }
      if (bb >= 0.4 && getColorAlpha(style.borderBottomColor) > 0.01) {
        ctx.fillStyle = style.borderBottomColor;
        ctx.fillRect(lx, ly + lh - bb, lw, bb);
      }
      if (bl >= 0.4 && getColorAlpha(style.borderLeftColor) > 0.01) {
        ctx.fillStyle = style.borderLeftColor;
        ctx.fillRect(lx, ly, bl, lh);
      }
      if (br >= 0.4 && getColorAlpha(style.borderRightColor) > 0.01) {
        ctx.fillStyle = style.borderRightColor;
        ctx.fillRect(lx + lw - br, ly, br, lh);
      }
    }

    // Authentic macOS traffic-light circles (.os-traffic > button uses ::before in CSS)
    if (tag === "BUTTON" && el.parentElement?.classList?.contains("os-traffic")) {
      const siblings = el.parentElement.children;
      let btnIdx = -1;
      for (let i = 0; i < siblings.length; i++) {
        if (siblings[i] === el) {
          btnIdx = i;
          break;
        }
      }
      const trafficColors = ["#ff5f57", "#febc2e", "#28c840"];
      const dotColor = trafficColors[btnIdx];
      if (dotColor) {
        ctx.beginPath();
        ctx.arc(lx + lw * 0.5, ly + lh * 0.5, 6 * effectiveZoom, 0, Math.PI * 2);
        ctx.fillStyle = dotColor;
        ctx.fill();
        ctx.strokeStyle = "rgba(0, 0, 0, 0.18)";
        ctx.lineWidth = 0.5 * effectiveZoom;
        ctx.stroke();
      }
    }

    // Replaced & vector elements
    if (tag === "SVG") {
      paintSvgElement(ctx, el as unknown as SVGSVGElement, lx, ly, lw, lh, style, isDark);
      if (hasOpacity) ctx.restore();
      return rectRightIfPositive;
    }

    if (tag === "IMG") {
      const img = el as HTMLImageElement;
      const src = img.currentSrc || img.getAttribute("src") || img.src || "";
      const safe = isCanvasSafeUrl(src, img.crossOrigin, window.location?.href);
      if (safe && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
        ctx.save();
        if (elRadius > 0) {
          roundRectPath(ctx, lx, ly, lw, lh, elRadius);
          ctx.clip();
        }
        try {
          drawImageWithObjectFit(ctx, img, lx, ly, lw, lh, style.objectFit || "fill");
        } catch {
          drawImagePlaceholder(ctx, lx, ly, lw, lh, elRadius, img.alt, isDark);
        }
        ctx.restore();
      } else if (src) {
        drawImagePlaceholder(ctx, lx, ly, lw, lh, elRadius, img.alt, isDark);
      }
      if (hasOpacity) ctx.restore();
      return rectRightIfPositive;
    }

    if (tag === "CANVAS") {
      const srcCanvas = el as HTMLCanvasElement;
      if (srcCanvas !== canvas) {
        paintCanvasSurfaceBackdrop(ctx, srcCanvas, lx, ly, lw, lh, elRadius, isDark);
        if (srcCanvas.width > 0 && srcCanvas.height > 0) {
          ctx.save();
          if (elRadius > 0) {
            roundRectPath(ctx, lx, ly, lw, lh, elRadius);
            ctx.clip();
          }
          try {
            ctx.drawImage(srcCanvas, lx, ly, lw, lh);
          } catch {
            /* Guard tainted or lost WebGL source canvases cleanly. */
          }
          ctx.restore();
        }
      }
      if (hasOpacity) ctx.restore();
      return rectRightIfPositive;
    }

    if (tag === "VIDEO") {
      const video = el as HTMLVideoElement;
      const src = video.currentSrc || video.getAttribute("src") || video.src || "";
      if (video.readyState >= 2 && (!src || isCanvasSafeUrl(src, video.crossOrigin, window.location?.href))) {
        ctx.save();
        if (elRadius > 0) {
          roundRectPath(ctx, lx, ly, lw, lh, elRadius);
          ctx.clip();
        }
        try {
          ctx.drawImage(video, lx, ly, lw, lh);
        } catch {
          /* Ignore unreadable media frame. */
        }
        ctx.restore();
      }
      if (hasOpacity) ctx.restore();
      return rectRightIfPositive;
    }

    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      paintFormControl(ctx, el, tag, lx, ly, lw, lh, style, isDark, effectiveZoom);
      if (hasOpacity) ctx.restore();
      return rectRightIfPositive;
    }

    if (shouldClip) {
      ctx.save();
      roundRectPath(ctx, lx, ly, lw, lh, elRadius);
      ctx.clip();
    }

    const isClosedDetails = tag === "DETAILS" && !(el as HTMLDetailsElement).open;
    const childNodes = el.childNodes;
    const padLeftPx = (Number.parseFloat(style.paddingLeft || "0") || 0) * effectiveZoom;
    let inlineCursorX = 0;
    for (let i = 0; i < childNodes.length; i++) {
      const child = childNodes[i]!;
      if (isClosedDetails) {
        if (child.nodeType === 1 && (child as HTMLElement).tagName?.toUpperCase() === "SUMMARY") {
          walkElement(child as HTMLElement, depth + 1, effectiveZoom);
        }
      } else if (child.nodeType === 1) {
        const childRight = walkElement(child as HTMLElement, depth + 1, effectiveZoom);
        if (childRight > 0) {
          inlineCursorX = Math.max(inlineCursorX, childRight - winRect.left - (lx + padLeftPx));
        }
      } else if (child.nodeType === 3) {
        inlineCursorX = paintTextRun(
          child as Text,
          el,
          style,
          lx,
          ly,
          lw,
          lh,
          effectiveZoom,
          inlineCursorX,
        );
      }
      if (visibleElements >= MAX_VISIBLE_ELEMENTS || nowMs() - startMs > MAX_CAPTURE_MS) {
        break;
      }
    }

    if (shouldClip) {
      ctx.restore();
    }
    if (hasOpacity) {
      ctx.restore();
    }
    return rectRightIfPositive;
  };

  // Pass 1: Traverse winEl children in DOM paint order
  const rootChildNodes = winEl.childNodes;
  for (let i = 0; i < rootChildNodes.length; i++) {
    const node = rootChildNodes[i]!;
    if (node.nodeType === 1) {
      walkElement(node as HTMLElement, 1, rootZoom);
    } else if (node.nodeType === 3) {
      paintTextRun(node as Text, winEl, rootStyle, 0, 0, logicalWidth, logicalHeight, rootZoom);
    }
    if (visibleElements >= MAX_VISIBLE_ELEMENTS || nowMs() - startMs > MAX_CAPTURE_MS) {
      break;
    }
  }

  // Minimal frosted fallback ONLY when winEl has 0 measurable child rects (headless unit tests)
  if (paintedChildRects === 0) {
    paintMinimalHeadlessFallback(ctx, logicalWidth, logicalHeight, isDark);
  }

  ctx.restore();

  // Pass 2: 1px diagonal liquid-glass prism rim when rounded
  if (cornerRadius > 0) {
    ctx.save();
    roundRectPath(
      ctx,
      0.5,
      0.5,
      Math.max(1, logicalWidth - 1),
      Math.max(1, logicalHeight - 1),
      Math.max(0, cornerRadius - 0.5),
    );
    const rimGrad = ctx.createLinearGradient(0, 0, logicalWidth, logicalHeight);
    rimGrad.addColorStop(0, "rgba(255, 255, 255, 0.68)");
    rimGrad.addColorStop(0.45, "rgba(186, 230, 253, 0.24)");
    rimGrad.addColorStop(1, "rgba(255, 255, 255, 0.30)");
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  const snapshot: WindowTextureSnapshot = {
    key: options.key,
    canvas,
    logicalWidth,
    logicalHeight,
    pixelScale,
    cornerRadius,
    theme: options.theme,
    capturedAt: Date.now(),
  };

  cacheWindowTexture(snapshot);
  return snapshot;
}
