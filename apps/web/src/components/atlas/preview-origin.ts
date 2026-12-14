import { readRuntimeConnection, SESSION_AUTH_TOKEN } from "../../lib/runtime-connection";

export function atlasPreviewOrigin(): string | undefined {
  const configured = import.meta.env?.DEV && import.meta.env?.VITE_ATLAS_PREVIEW_ORIGIN;
  const origin = globalThis.location?.origin;
  if (configured && origin && [configured, 'http://localhost:5173'].includes(origin)) return origin;
}

export function currentAtlasPageOrigin(): string | undefined {
  try {
    const origin = (typeof window !== "undefined" ? window.location?.origin : undefined) ?? globalThis.location?.origin;
    return origin && origin !== "null" ? origin : undefined;
  } catch {
    return undefined;
  }
}

export function isAllowedAtlasOrigin(url: URL): boolean {
  if (!["http:", "https:"].includes(url.protocol)) return false;
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return true;
  const previewOrigin = atlasPreviewOrigin();
  if (previewOrigin && url.origin === previewOrigin) return true;
  const runtimeOrigin = readRuntimeConnection()?.origin;
  if (runtimeOrigin && url.origin === runtimeOrigin) return true;
  const pageOrigin = currentAtlasPageOrigin();
  if (pageOrigin && url.origin === pageOrigin &&
      (url.protocol === "https:" || (typeof window === "undefined" && url.hostname.endsWith(".localhost")))) return true;
  return false;
}

export function isAtlasSessionAuth(url: URL, token: string): boolean {
  const runtime = readRuntimeConnection();
  // The dedicated worker shares the page's origin but cannot see its injected
  // runtime object. Never forward the session placeholder as a real token.
  return token === SESSION_AUTH_TOKEN && (Boolean(runtime?.sessionAuth && url.origin === runtime.origin)
    || (typeof window === "undefined" && url.origin === currentAtlasPageOrigin()));
}

export function atlasAuthHeaders(url: URL, token: string): Record<string, string> {
  if (isAtlasSessionAuth(url, token)) return {};
  if (token === SESSION_AUTH_TOKEN) throw new Error("当前岗位连接与登录会话不匹配，请重新连接。");
  return url.origin === atlasPreviewOrigin() ? { 'X-Atlas-Preview': url.origin, 'X-Atlas-Ticket': token } : { Authorization: `Bearer ${token}` };
}
