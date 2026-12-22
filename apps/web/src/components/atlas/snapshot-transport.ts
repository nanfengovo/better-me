import { atlasPreviewOrigin, currentAtlasPageOrigin, isAllowedAtlasOrigin, isAtlasSessionAuth } from './preview-origin';
import { atlasReadHeaders, atlasReadScope, bindAtlasDataset } from "./read-identity";
import { COMPACT_BROWSE_ACCEPT, AtlasDatasetSchema, type AtlasDataset, type BaselineProgress } from "@better-me/opportunities";
import { AtlasClientError } from "./client-error";

export type SnapshotOptions = { signal?: AbortSignal; maxBytes?: number; view?: "browse"; ownerId?: string; onProgress?: (dataset: AtlasDataset, progress: BaselineProgress) => void | Promise<void> };
export const HOSTED_ATLAS_READ_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_BYTES = 96 * 1024 * 1024;
async function readSmallToolError(response: Response): Promise<string | undefined> {
  const declared = response.headers.get("Content-Length");
  if (declared && /^\d+$/.test(declared) && Number(declared) > 4096) return undefined;
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 4096) return undefined;
      chunks.push(part.value);
    }
    const raw = new TextDecoder().decode(Uint8Array.from(chunks.flatMap(chunk => [...chunk])));
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && "error" in parsed && parsed.error && typeof parsed.error === "object"
      && "code" in parsed.error && typeof parsed.error.code === "string" ? parsed.error.code : undefined;
  } catch { return undefined; }
  finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export function atlasConnection(endpoint: string, token: string, maxBytes = DEFAULT_MAX_BYTES) {
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new AtlasClientError("invalid-endpoint", "请输入有效的本机服务地址。"); }
  if (!isAllowedAtlasOrigin(url) || url.username || url.password
      || url.search || url.hash || url.pathname !== "/") {
    throw new AtlasClientError("invalid-endpoint", "请输入本机 loopback 或已配置的同源 HTTPS 服务根地址，例如 http://127.0.0.1:5178。");
  }
  if (!token.trim()) throw new AtlasClientError("missing-token", "请填写本机服务的访问令牌。");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("maxBytes must be a positive safe integer.");
  return { url, token: token.trim(), maxBytes };
}

/** Shared bounded UTF-8/envelope reader for both versioned sync and legacy export. */
export async function readAtlasEnvelope(endpoint: string, token: string, options: SnapshotOptions,
  request: { path: string; body?: unknown; allowUnsupported?: boolean }): Promise<{ supported: false } | { supported: true; value: unknown; bytes: number }> {
  const scoped = atlasReadScope(options);
  const connection = atlasConnection(endpoint, token, scoped.maxBytes);
  const hosted = isAtlasSessionAuth(connection.url, connection.token) && connection.url.protocol === "https:";
  // Bound each hosted request, including its response body. Keep the larger overall
  // baseline budget for multiple healthy pages and leave local reads unchanged.
  const deadline = hosted && request.path !== "/api/v1/dataset/export"
    ? AbortSignal.timeout(HOSTED_ATLAS_READ_TIMEOUT_MS) : undefined;
  const signal = scoped.signal && deadline ? AbortSignal.any([scoped.signal, deadline]) : deadline ?? scoped.signal;
  try {
    return await fetchAtlasEnvelope(connection, { ...scoped, signal }, request);
  } catch (error) {
    scoped.signal?.throwIfAborted();
    if (deadline?.aborted) throw new AtlasClientError("http-error", "云端岗位索引未及时响应。已显示岗位保留，可重新读取索引。");
    throw error;
  }
}

async function fetchAtlasEnvelope(connection: ReturnType<typeof atlasConnection>, { signal, ownerId }: SnapshotOptions,
  request: { path: string; body?: unknown; allowUnsupported?: boolean }): Promise<{ supported: false } | { supported: true; value: unknown; bytes: number }> {
  const sameOriginHttps = connection.url.protocol === "https:" && connection.url.origin === currentAtlasPageOrigin();
  const response = await fetch(new URL(request.path, connection.url), {
    signal, ...(request.body === undefined ? {} : { method: "POST" }),
    headers: { ...atlasReadHeaders(connection.url, connection.token, ownerId),
      ...(request.path === "/api/v1/atlas/query" ? { Accept: COMPACT_BROWSE_ACCEPT } : {}),
      ...(request.body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    credentials: connection.url.origin === atlasPreviewOrigin() || sameOriginHttps || isAtlasSessionAuth(connection.url, connection.token) ? "same-origin" : "omit", redirect: "error", cache: "no-store",
  });
  if (signal?.aborted) void response.body?.cancel(signal.reason).catch(() => {});
  signal?.throwIfAborted();
  if (request.allowUnsupported && !response.redirected && [404, 405].includes(response.status)) {
    void response.body?.cancel().catch(() => {});
    return { supported: false };
  }
  if (!response.ok || response.redirected) {
    const queryRejected = response.status === 400 && request.path === "/api/v1/atlas/query";
    const errorCode = queryRejected || [409, 422].includes(response.status) ? await readSmallToolError(response) : undefined;
    void response.body?.cancel().catch(() => {});
    signal?.throwIfAborted();
    if (queryRejected && errorCode === "invalid-input") {
      throw new AtlasClientError("query-rejected", "岗位服务无法识别这次查询条件（400）。可重新读取索引或重置筛选，已收录的岗位会保留。");
    }
    if (errorCode === "budget-exceeded") throw new AtlasClientError("too-large", "公开岗位索引超过单次快照预算；服务仍在线。请缩小采集范围或升级增量读取方式。");
    if (errorCode === "stale-version") throw new AtlasClientError("stale-snapshot", "岗位浏览版本已过期，请重新读取索引；已入库岗位和历史证据不受影响。");
    throw new AtlasClientError("http-error", [401, 403].includes(response.status)
      ? `服务返回 ${response.status}。请核对令牌和当前网页的允许 Origin。`
      : `岗位索引服务返回 ${response.status}。请检查本机服务状态后重试。`);
  }
  if (sameOriginHttps && response.headers.get("Content-Type")?.includes("text/html")) {
    void response.body?.cancel().catch(() => {});
    throw new AtlasClientError("http-error", "云端入口没有返回岗位索引。请检查入口或登录会话，再重新读取。");
  }
  const tooLarge = () => new AtlasClientError("too-large", "索引超过当前浏览器快照模式的字节上限，请缩小采集范围。");
  const declaredLength = response.headers.get("Content-Length");
  if (declaredLength !== null && /^\d+$/.test(declaredLength) && Number(declaredLength) > connection.maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) throw new AtlasClientError("invalid-response", "服务没有返回公开索引内容。");
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  let complete = false;
  try {
    signal?.throwIfAborted();
    const decoder = new TextDecoder("utf-8", { fatal: true }), parts: string[] = [];
    let bytes = 0;
    while (true) {
      const next = await reader.read();
      signal?.throwIfAborted();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > connection.maxBytes) throw tooLarge();
      parts.push(decoder.decode(next.value, { stream: true }));
    }
    parts.push(decoder.decode());
    let payload: unknown;
    try { payload = JSON.parse(parts.join("")); } catch { throw new AtlasClientError("invalid-response", "服务返回的索引不是有效 JSON。"); }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)
        || !("ok" in payload) || payload.ok !== true || !("value" in payload)
        || !("requestId" in payload) || typeof payload.requestId !== "string" || !payload.requestId.length || payload.requestId.length > 150
        || Object.keys(payload).some(key => !["ok", "requestId", "value"].includes(key))) {
      throw new AtlasClientError("invalid-response", "服务未返回有效的公开索引信封。");
    }
    signal?.throwIfAborted();
    complete = true;
    return { supported: true, value: payload.value, bytes };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof TypeError) throw new AtlasClientError("invalid-response", "服务返回的索引包含无效 UTF-8 或读取失败。");
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Retained reference adapter for older services and non-browser clients. */
export async function readAtlasSnapshotLegacy(endpoint: string, token: string, options: SnapshotOptions = {}): Promise<AtlasDataset> {
  options = atlasReadScope(options);
  const result = await readAtlasEnvelope(endpoint, token, options, { path: "/api/v1/dataset/export" });
  const parsed = AtlasDatasetSchema.safeParse(result.supported ? result.value : undefined);
  if (!parsed.success) throw new AtlasClientError("invalid-response", "服务返回的公开索引不符合岗位数据契约。");
  options.signal?.throwIfAborted();
  return bindAtlasDataset(parsed.data, options.ownerId);
}
