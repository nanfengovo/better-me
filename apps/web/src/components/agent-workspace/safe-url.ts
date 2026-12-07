/**
 * Strict URL protocol allowlist for user/external links rendered in Agent/Autopilot/Career UI.
 * Permits only `http:` and `https:` URLs to block `javascript:`, `data:`, `vbscript:`, etc.
 */
export function toSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}
