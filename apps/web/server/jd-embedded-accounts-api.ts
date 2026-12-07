import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { JdExtractionError } from "../src/lib/jd-errors";
import { isTrustedLocalRequest } from "./network-proxy";
import { resolveTrustedRequestOwner } from "./jd-extractor";

import {
  embeddedRecruitmentProviders, type EmbeddedAccountAction, type EmbeddedAccountReceipt,
  type EmbeddedRecruitmentProvider, type EmbeddedViewBounds,
} from "./jd-embedded-session";
const Provider = z.enum(embeddedRecruitmentProviders);
const Bounds = z.object({
  x: z.number().int().min(0).max(8192), y: z.number().int().min(0).max(8192),
  width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192),
}).strict();
const Input = z.union([
  z.object({ action: z.literal("list") }).strict(),
  z.object({
    action: z.enum(["open", "open-login", "check", "hide", "disconnect", "resize"]),
    provider: Provider,
    bounds: Bounds.optional(),
  }).strict(),
]);

export type EmbeddedAccountReader = (
  owner: string, provider: EmbeddedRecruitmentProvider, action: EmbeddedAccountAction,
  bounds?: EmbeddedViewBounds, signal?: AbortSignal,
) => Promise<EmbeddedAccountReceipt>;

const send = (response: ServerResponse, status: number, body: unknown) => {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
};

export async function embeddedAccountMiddleware(request: IncomingMessage, response: ServerResponse, account: EmbeddedAccountReader) {
  if (request.method !== "POST") { send(response, 405, { error: "招聘账号操作需要 POST。" }); return; }
  if (!isTrustedLocalRequest(request) || !request.headers.origin || !request.headers.host) {
    send(response, 403, { error: "招聘账号只允许当前桌面工作台操作。" }); return;
  }
  const operation = new AbortController();
  const abort = () => operation.abort(new DOMException("招聘账号操作已取消。", "AbortError"));
  const onClose = () => { if (!response.writableEnded) abort(); };
  request.once("aborted", abort);
  response.once("close", onClose);
  const timer = setTimeout(() => { abort(); request.destroy(); }, 5_000);
  try {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request) {
      operation.signal.throwIfAborted();
      bytes += chunk.length;
      if (bytes > 4096) { send(response, 413, { error: "招聘账号参数超过上限。" }); return; }
      chunks.push(Buffer.from(chunk));
    }
    clearTimeout(timer);
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { send(response, 400, { error: "招聘账号操作需要有效的 JSON 参数。" }); return; }
    const options = Input.safeParse(body);
    if (!options.success || (options.data.action === "resize" && !options.data.bounds)) {
      send(response, 400, { error: "招聘平台或窗口参数无效。" }); return;
    }
    const owner = resolveTrustedRequestOwner(request);
    const input = options.data;
    const accounts = input.action === "list"
      ? await Promise.all(embeddedRecruitmentProviders.map(async provider => {
        try { return await account(owner, provider, "check", undefined, operation.signal); }
        catch { return { provider, state: "unavailable" as const }; }
      }))
      : [await account(owner, input.provider, input.action, input.bounds, operation.signal)];
    send(response, 200, { available: true, accounts });
  } catch (error) {
    if (!operation.signal.aborted) send(response, 422, {
      error: error instanceof JdExtractionError ? error.failure.message : "招聘账号操作暂未完成，请重试。",
    });
  } finally {
    clearTimeout(timer);
    request.off("aborted", abort);
    response.off("close", onClose);
  }
}
