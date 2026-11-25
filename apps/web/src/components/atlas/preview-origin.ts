export function atlasPreviewOrigin(): string | undefined {
  const configured = import.meta.env?.DEV && import.meta.env?.VITE_ATLAS_PREVIEW_ORIGIN;
  if (configured && typeof window !== 'undefined' && [configured, 'http://localhost:5173'].includes(window.location.origin)) return window.location.origin;
}

export function atlasAuthHeaders(url: URL, token: string): Record<string, string> {
  return url.origin === atlasPreviewOrigin() ? { 'X-Atlas-Preview': url.origin, 'X-Atlas-Ticket': token } : { Authorization: `Bearer ${token}` };
}
