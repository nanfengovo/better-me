import { ToolError } from "@better-me/opportunities";
import type { SourceTransportResponse } from "./contracts.js";
import { SourceTransportError } from "./transport.js";

export type WebDiscoveryFailureCode =
  | "needs-auth" | "needs-human-verification" | "rate-limited" | "timeout" | "server-error" | "network-error"
  | "source-changed" | "identity-mismatch" | "unavailable" | "unsafe-endpoint" | "response-too-large" | "budget-exceeded"
  | "transport-unavailable" | "posting-missing";
type Recovery = "retry" | "blocked" | "failed";

export class WebDiscoveryRequestError extends Error {
  constructor(readonly code: WebDiscoveryFailureCode, readonly recovery: Recovery, readonly retryAfterMs?: number) {
    super(code);
    this.name = "WebDiscoveryRequestError";
  }
}

function retryAfterMs(value: string | undefined, now: number) {
  if (!value) return;
  const trimmed = value.trim();
  const delay = /^\d+$/.test(trimmed) ? Number(trimmed) * 1000 : Date.parse(trimmed) - now;
  if (Number.isFinite(delay)) return Math.max(0, Math.min(31_536_000_000, Math.ceil(delay)));
}

function statusFailure(status: number, retryAfter?: number): WebDiscoveryRequestError {
  if (status === 401) return new WebDiscoveryRequestError("needs-auth", "blocked");
  if (status === 403 || status === 407) return new WebDiscoveryRequestError("needs-human-verification", "blocked");
  if (status === 404 || status === 410) return new WebDiscoveryRequestError("posting-missing", "failed");
  if (status === 429) return new WebDiscoveryRequestError("rate-limited", "retry", retryAfter);
  if (status === 408 || status === 425) return new WebDiscoveryRequestError("timeout", "retry", retryAfter);
  if (status >= 500 && status !== 501 && status !== 505) return new WebDiscoveryRequestError("server-error", "retry", retryAfter);
  return new WebDiscoveryRequestError("unavailable", "failed");
}

export function discoveryFailure(error: unknown): WebDiscoveryRequestError {
  if (error instanceof WebDiscoveryRequestError) return error;
  if (error instanceof SourceTransportError) {
    if (error.code === "http-error" && error.status !== undefined)
      return statusFailure(error.status, error.retryAfterSeconds === undefined ? undefined : error.retryAfterSeconds * 1000);
    if (error.code === "rate-limited") return new WebDiscoveryRequestError("rate-limited", "retry", (error.retryAfterSeconds ?? 0) * 1000);
    if (error.code === "timeout" || error.code === "cancelled") return new WebDiscoveryRequestError("timeout", "retry");
    if (error.code === "unsafe-endpoint" || error.code === "response-too-large") return new WebDiscoveryRequestError(error.code, "failed");
    return new WebDiscoveryRequestError(error.status === undefined ? "network-error" : "source-changed", error.status === undefined ? "retry" : "failed");
  }
  if (error instanceof ToolError) {
    if (error.code === "needs-auth" || error.code === "needs-human-verification") return new WebDiscoveryRequestError(error.code, "blocked");
    if (error.code === "timeout" || error.code === "rate-limited") return new WebDiscoveryRequestError(error.code, "retry");
    if (error.code === "budget-exceeded") return new WebDiscoveryRequestError(error.code, "retry");
    return new WebDiscoveryRequestError("source-changed", "failed");
  }
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
    return new WebDiscoveryRequestError("timeout", "retry");
  return new WebDiscoveryRequestError("network-error", "retry");
}

const challengePage = /(?:<(?:title|h1)\b[^>]*>\s*(?:verify (?:you are (?:a )?human|your identity)|just a moment|access denied|security check|安全验证|请完成验证)(?:[!.…]+)?(?=\s*<)|<(?:form|iframe)\b[^>]*(?:id|src|action)=["'][^"']*(?:challenge-form|\/cdn-cgi\/challenge|anomaly\.js))/i;
const loginPage = /<(?:title|h1)\b[^>]*>\s*(?:sign[ -]in|log[ -]in|authentication required|请先登录|账号登录)\s*<\//i;
export function requireDiscoveryResponse(response: SourceTransportResponse, requestedUrl: string, now: number, mediaTypes: readonly string[]) {
  const header = (name: string) => response.headers[name] ?? Object.entries(response.headers).find(([key]) => key.toLowerCase() === name)?.[1];
  if (response.status !== 200) throw statusFailure(response.status, retryAfterMs(header("retry-after"), now));
  if (response.url !== requestedUrl) throw new WebDiscoveryRequestError("identity-mismatch", "failed");
  if (Buffer.byteLength(response.text) > 2 * 1024 * 1024) throw new WebDiscoveryRequestError("response-too-large", "failed");
  const type = header("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!type || type.includes("html")) {
    const prefix = response.text.slice(0, 65_536);
    if (challengePage.test(prefix)) throw new WebDiscoveryRequestError("needs-human-verification", "blocked");
    if (loginPage.test(prefix)) throw new WebDiscoveryRequestError("needs-auth", "blocked");
  }
  if (type && !mediaTypes.includes(type)) throw new WebDiscoveryRequestError("source-changed", "failed");
  return response.text;
}
