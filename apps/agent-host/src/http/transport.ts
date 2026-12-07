import { createHash, timingSafeEqual } from "node:crypto";
import type http from "node:http";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { CuaDriverError } from "../cua-driver/service.js";
import { GrowthJourneyError } from "../growth/service.js";
import { HardwareLeaseError } from "../hardware/lease-manager.js";
import { IdentityError } from "../identity/service.js";
import { DeepSeekApiError } from "../model.js";
import { PhoneUseError } from "../phone-use/index.js";
import { AgentPlanError } from "../plans/service.js";
import { SandboxBuildError } from "../sandbox/build-service.js";
import { CodingTaskError } from "../sandbox/coding-tasks.js";
import { AccountModelBudgetError } from "../tasks/account-dispatch.js";
import { VorkRenderError } from "../vork/service.js";

const AGENT_COMPRESS_MIN_BYTES = 1024;

function negotiateAgentEncoding(acceptEncoding: string | string[] | undefined): "br" | "gzip" | null {
  if (!acceptEncoding) return null;
  const header = Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding;
  const lower = header.toLowerCase();
  if (/\bbr\b/.test(lower)) return "br";
  if (/\bgzip\b/.test(lower)) return "gzip";
  return null;
}

export function jsonResponse(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  const encoding =
    payload.byteLength >= AGENT_COMPRESS_MIN_BYTES
      ? negotiateAgentEncoding(res.req?.headers["accept-encoding"])
      : null;
  if (encoding) {
    const finish = (err: Error | null, compressed: Buffer) => {
      if (res.destroyed || res.writableEnded) return;
      if (!err && compressed.byteLength < payload.byteLength) {
        res.writeHead(status, {
          "Content-Type": "application/json",
          "Content-Encoding": encoding,
          "Content-Length": compressed.byteLength,
        });
        res.end(compressed);
        return;
      }
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": payload.byteLength,
      });
      res.end(payload);
    };
    if (encoding === "br") {
      brotliCompress(payload, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }, finish);
    } else {
      gzip(payload, { level: 3 }, finish);
    }
    return;
  }
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": payload.byteLength,
  });
  res.end(payload);
}

export async function readBody(
  req: http.IncomingMessage,
  maxBytes = 16 * 1024 * 1024,
  allowEmpty = false,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  let oversized = false;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    byteLength += buffer.length;
    if (byteLength > maxBytes) {
      oversized = true;
      continue;
    }
    chunks.push(buffer);
  }
  if (oversized) {
    const error = Object.assign(new Error("request_body_too_large"), {
      code: "request_body_too_large",
      status: 413,
    });
    error.name = "PayloadTooLargeError";
    throw error;
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (allowEmpty && !text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw Object.assign(new Error("invalid_json_body"), { name: "BadJsonBodyError", status: 400 });
    }
    throw error;
  }
}

export function isLoopbackRemote(address: string | undefined): boolean {
  if (!address) return false;
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1" ||
    /^127\.\d+\.\d+\.\d+$/.test(address) ||
    /^::ffff:127\.\d+\.\d+\.\d+$/.test(address)
  );
}

export function isLoopbackOriginUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

export function capabilitySessionDigest(cookie: string | undefined): string {
  return createHash("sha256")
    .update(
      (cookie ?? "")
        .split(";")
        .map((item) => item.trim())
        .find((item) => item.startsWith("betterme_session=")) ?? "",
    )
    .digest("hex");
}

export function matchesBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  const auth = authHeader ?? "";
  const expectedBearer = Buffer.from(`Bearer ${expectedToken}`, "utf8");
  const actualBearer = Buffer.from(auth, "utf8");
  return actualBearer.length === expectedBearer.length && timingSafeEqual(actualBearer, expectedBearer);
}

export function applyCorsHeaders(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  allowedOrigins: readonly string[],
  currentServerOrigin: string,
): { allowed: boolean; origin: string } {
  const origin = typeof req.headers["origin"] === "string" ? req.headers["origin"] : "";
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin, Accept-Encoding");
  const allowed = allowedOrigins.includes(origin) || origin === currentServerOrigin;
  if (origin && !allowed) {
    return { allowed: false, origin };
  }
  if (origin && allowed) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-BetterMe-Owner, Last-Event-ID");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Max-Age", "600");
  }
  return { allowed: true, origin };
}

export function handleAgentServerError(res: http.ServerResponse, err: unknown): void {
  if (err instanceof HardwareLeaseError) {
    jsonResponse(res, err.status, { ok: false, error: err.code, code: err.code, message: err.message });
    return;
  }
  if (err instanceof AccountModelBudgetError) {
    jsonResponse(res, err.status, { error: err.code });
    return;
  }
  if (err instanceof PhoneUseError) {
    jsonResponse(res, err.status, { ok: false, error: err.code });
    return;
  }
  if (err instanceof CuaDriverError) {
    jsonResponse(res, err.status, { ok: false, error: err.code, message: err.message });
    return;
  }
  if (err instanceof CodingTaskError || err instanceof SandboxBuildError) {
    jsonResponse(res, err.status, { error: err.code });
    return;
  }
  if (err instanceof VorkRenderError) {
    jsonResponse(res, err.status, { success: false, error: err.code, message: err.message });
    return;
  }
  if (err instanceof GrowthJourneyError) {
    jsonResponse(res, err.status, { error: err.code });
    return;
  }
  if (err instanceof AgentPlanError) {
    jsonResponse(res, err.status, { error: err.code });
    return;
  }
  if (err instanceof IdentityError) {
    jsonResponse(res, err.status, { error: err.code });
    return;
  }
  if (err instanceof DeepSeekApiError) {
    jsonResponse(res, err.status, { error: "model_provider_error", message: err.message });
    return;
  }
  const named = err as { name?: string; issues?: unknown } | null | undefined;
  if (named?.name === "PayloadTooLargeError") {
    jsonResponse(res, 413, { error: "request_body_too_large" });
    return;
  }
  if (named?.name === "BadJsonBodyError" || err instanceof SyntaxError) {
    jsonResponse(res, 400, { error: "invalid_request" });
    return;
  }
  if (named?.name === "ZodError") {
    jsonResponse(res, 400, { error: "invalid_request", details: named.issues });
    return;
  }
  console.error("[agent-host] private request failed:", err instanceof Error ? err.name : "UnknownError");
  jsonResponse(res, 500, { error: "internal_error" });
}
