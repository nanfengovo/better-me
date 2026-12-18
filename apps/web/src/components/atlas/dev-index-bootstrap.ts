import { atlasPreviewOrigin } from './preview-origin';
import { DEFAULT_ATLAS_ENDPOINT, parseAtlasConnectionSession } from "./connection-session";
import { readRuntimeConnection, SESSION_AUTH_TOKEN } from "../../lib/runtime-connection";

/** Same path as the Vite development middleware. Public builds never call it. */
export const ATLAS_DEV_JOB_INDEX_PATH = "/__better-me/dev/local-job-index";
export const ATLAS_DEV_AUTOCONNECT_SUPPRESSED_KEY = "better-me:atlas-dev-autoconnect-suppressed:v1";

export type DevJobIndexBootstrap = { ok: true; endpoint: string; token: string } | { ok: false; error: string };
type SessionStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function sessionStore(): SessionStore | undefined {
  try { return window.sessionStorage; } catch { return undefined; }
}

export function readAtlasDevAutoConnectSuppressed(storage = sessionStore()): boolean {
  try { return storage?.getItem(ATLAS_DEV_AUTOCONNECT_SUPPRESSED_KEY) === "1"; } catch { return false; }
}

export function writeAtlasDevAutoConnectSuppressed(storage = sessionStore()): void {
  try { storage?.setItem(ATLAS_DEV_AUTOCONNECT_SUPPRESSED_KEY, "1"); } catch { /* The in-memory flag still blocks this mounted page. */ }
}

export function clearAtlasDevAutoConnectSuppressed(storage = sessionStore()): void {
  try { storage?.removeItem(ATLAS_DEV_AUTOCONNECT_SUPPRESSED_KEY); } catch { /* An explicit connection can still proceed. */ }
}

function isLoopbackHttpOrigin(endpoint: string): boolean {
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "http:") return false;
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  } catch {
    return false;
  }
}

/** Accept valid loopback development origins and configured runtime/preview origins. */
export function parseDevJobIndexBootstrap(value: unknown): DevJobIndexBootstrap | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 1 && keys[0] === "error" && typeof record.error === "string" && record.error.trim() && record.error.length <= 500 && !record.error.includes("\n")) {
    return { ok: false, error: record.error };
  }
  if (keys.length === 2 && typeof record.endpoint === "string" && record.sessionAuth === true) {
    const runtime = readRuntimeConnection();
    if (!runtime || runtime.sessionAuth !== true) return undefined;
    const rawEndpoint = record.endpoint.trim();
    if (!rawEndpoint || rawEndpoint.includes("?") || rawEndpoint.includes("#")) return undefined;
    try {
      const parsed = new URL(rawEndpoint);
      if (
        parsed.username
        || parsed.password
        || parsed.search
        || parsed.hash
        || parsed.pathname !== "/"
        || parsed.origin !== runtime.origin
      ) {
        return undefined;
      }
      return { ok: true, endpoint: parsed.origin, token: SESSION_AUTH_TOKEN };
    } catch {
      return undefined;
    }
  }
  if (keys.length !== 2 || typeof record.endpoint !== "string" || typeof record.token !== "string") return undefined;
  const session = parseAtlasConnectionSession({ schemaVersion: 1, dataMode: "live", endpoint: record.endpoint, token: record.token });
  if (!session || session.dataMode !== "live") return undefined;
  let origin: string;
  try {
    origin = new URL(session.endpoint).origin;
  } catch {
    return undefined;
  }
  const allowedOrigin = isLoopbackHttpOrigin(origin)
    || [DEFAULT_ATLAS_ENDPOINT, readRuntimeConnection()?.origin, atlasPreviewOrigin()].includes(origin);
  if (!allowedOrigin) return undefined;
  return { ok: true, endpoint: origin, token: session.token };
}

export async function requestDevJobIndex(signal: AbortSignal): Promise<DevJobIndexBootstrap | undefined> {
  const hosted = readRuntimeConnection()?.mode === "docker";
  if (!hosted) return fetchDevJobIndex(signal);
  const deadline = AbortSignal.timeout(8_000);
  try {
    return await fetchDevJobIndex(AbortSignal.any([signal, deadline]));
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) return { ok: false, error: "云端岗位服务未及时响应，请重新读取索引。" };
    throw error;
  }
}

async function fetchDevJobIndex(signal: AbortSignal): Promise<DevJobIndexBootstrap | undefined> {
  signal.throwIfAborted();
  let response: Response;
  try {
    const preview = atlasPreviewOrigin();
    response = await fetch(ATLAS_DEV_JOB_INDEX_PATH, {
      signal, method: preview ? 'POST' : 'GET', credentials: "same-origin", cache: "no-store", redirect: "error", headers: { Accept: "application/json", ...(preview ? { 'X-Atlas-Preview': preview } : {}) },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error(error instanceof Error && error.message ? error.message : "无法询问本地开发服务。", { cause: error });
  }
  signal.throwIfAborted();
  if (response.status === 404) return undefined;
  const text = await response.text();
  signal.throwIfAborted();
  let payload: unknown;
  try { payload = JSON.parse(text); } catch {
    if (response.ok && response.headers.get("content-type")?.includes("text/html")) {
      return { ok: false, error: "本机岗位自动连接尚未就绪。请先保存当前编辑，再启动或重启 pnpm dev；独立验收入口使用 pnpm dev:isolated。无需手填访问令牌。" };
    }
    return undefined;
  }
  const parsed = parseDevJobIndexBootstrap(payload);
  if (!parsed) return undefined;
  if (!response.ok && parsed.ok) return { ok: false, error: `本地开发服务返回 ${response.status}，没有交出可用连接。` };
  return parsed;
}
