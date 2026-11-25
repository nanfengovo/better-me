export function atlasPreviewOrigin(): string | undefined {
  const configured = import.meta.env?.DEV && import.meta.env?.VITE_ATLAS_PREVIEW_ORIGIN;
  const origin = globalThis.location?.origin;
  if (configured && origin && [configured, 'http://localhost:5173'].includes(origin)) return origin;
}

export function atlasAuthHeaders(url: URL, token: string): Record<string, string> {
  return url.origin === atlasPreviewOrigin() ? { 'X-Atlas-Preview': url.origin, 'X-Atlas-Ticket': token } : { Authorization: `Bearer ${token}` };
}
