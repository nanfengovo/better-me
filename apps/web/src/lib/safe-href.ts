/**
 * Shared URL hygiene helpers for external links and images rendered in React UI
 * or imperative download anchors. Blocks `javascript:`, `vbscript:`, `data:text/html`,
 * `data:image/svg+xml`, and malformed URLs.
 */

const SAFE_RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export interface SafeHrefOptions {
  /** Allow `mailto:` and `tel:` contact links in addition to `http:` / `https:`. */
  allowMailtoTel?: boolean;
}

/**
 * Validates an external link URL. Returns a sanitized URL string for allowed
 * protocols (`http:`, `https:`, and optionally `mailto:` / `tel:`), or `undefined`
 * when the URL is empty, malformed, or uses a disallowed scheme.
 */
export function safeHref(raw: string | null | undefined, options: SafeHrefOptions = {}): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === "http:" || protocol === "https:") {
    return parsed.toString();
  }
  if (options.allowMailtoTel && (protocol === "mailto:" || protocol === "tel:")) {
    return trimmed;
  }
  return undefined;
}

/**
 * Validates an image `src` or download `href` URL. Allows `http:`, `https:`,
 * `blob:` (for local cropped assets), and safe base64 raster `data:image/*`
 * URLs (`png`, `jpeg`, `webp`, `gif` — explicitly blocking `image/svg+xml`).
 */
export function safeImageSrc(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return undefined;

  if (SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === "http:" || protocol === "https:" || protocol === "blob:") {
    return parsed.toString();
  }
  return undefined;
}
