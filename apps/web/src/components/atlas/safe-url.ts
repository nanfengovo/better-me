/**
 * Safely extracts a URL's hostname without throwing on malformed, relative,
 * or corrupted external strings during rendering or catalog ingestion.
 */
export function safeUrlHostname(rawUrl: string | undefined | null, fallback = ""): string {
  if (!rawUrl || typeof rawUrl !== "string") return fallback;
  const trimmed = rawUrl.trim();
  if (!trimmed) return fallback;
  try {
    return new URL(trimmed).hostname || fallback;
  } catch {
    return fallback;
  }
}
