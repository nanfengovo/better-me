import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { isPublicAddress } from "@better-me/source-adapters";
import { CloudRuntimeBindingSchema, PrivacyError } from "./types.js";
import type { CloudPrivacyAdapter, CloudRuntimeBinding } from "./types.js";
import { privacyDigest } from "./content-guard.js";

function expandIpv6(address: string): number[] | undefined {
  if (isIP(address) !== 6 || address.includes("%")) return undefined;
  let expanded = address.toLowerCase();
  if (expanded.includes(".")) {
    const split = expanded.lastIndexOf(":");
    const v4 = expanded.slice(split + 1);
    if (isIP(v4) !== 4) return undefined;
    const parts = v4.split(".").map(Number);
    expanded = `${expanded.slice(0, split)}:${((parts[0]! << 8) | parts[1]!).toString(16)}:${((parts[2]! << 8) | parts[3]!).toString(16)}`;
  }
  const halves = expanded.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":").map(w => Number.parseInt(w, 16)) : [];
  const right = halves[1] ? halves[1].split(":").map(w => Number.parseInt(w, 16)) : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0) return undefined;
  const words = halves.length === 2 ? [...left, ...Array.from({ length: missing }, () => 0), ...right] : left;
  return words.length === 8 ? words : undefined;
}

export function isLoopbackHost(hostname: string): boolean {
  const bare = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bare) return false;
  if (bare === "localhost" || bare.endsWith(".localhost")) return true;
  if (isIP(bare) === 4) {
    return bare.startsWith("127.");
  }
  if (isIP(bare) === 6) {
    const words = expandIpv6(bare);
    if (!words) return false;
    if (words.slice(0, 7).every(w => w === 0) && words[7] === 1) return true;
    if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0xffff) {
      return ((words[6]! >> 8) & 0xff) === 127;
    }
  }
  return false;
}

function isReservedOrNonPublicCloudHost(hostname: string): boolean {
  const bare = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bare || isLoopbackHost(bare)) return true;
  const ipVer = isIP(bare);
  if (ipVer === 4 || ipVer === 6) {
    return !isPublicAddress(bare);
  }
  if (!bare.includes(".")) return true;
  if (/(?:^|\.)(?:localhost|local|internal|lan|invalid|test|corp|home\.arpa)$/i.test(bare)) return true;
  if (bare === "metadata.google.internal" || bare === "metadata.goog" || bare === "instance-data") return true;
  return false;
}

/** Shared byte-bounded JSON reader. Never exposes the HTTP error body. */
export async function readBoundedJson(response: Response, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new PrivacyError("privacy_http_failed"); }
  const length = response.headers.get("content-length");
  if (length && Number(length) > maxBytes) { await response.body.cancel(); throw new PrivacyError("privacy_http_output_limit"); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      if (signal.aborted) throw new PrivacyError("privacy_cancelled");
      const result = await reader.read();
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > maxBytes) throw new PrivacyError("privacy_http_output_limit");
      chunks.push(result.value);
    }
    if (signal.aborted) throw new PrivacyError("privacy_cancelled");
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; } catch { throw new PrivacyError("privacy_http_invalid_json"); }
  } finally { await reader.cancel().catch(() => {}); }
}

function postPinnedHttpsJson(params: {
  url: URL;
  address: { address: string; family: 4 | 6 };
  headers: Record<string, string>;
  body: string;
  maxBytes: number;
  signal: AbortSignal;
}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (params.signal.aborted) { reject(new PrivacyError("privacy_cancelled")); return; }
    let settled = false;
    const finish = (err?: unknown, value?: unknown) => {
      if (settled) return;
      settled = true;
      params.signal.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(value);
    };
    const req = httpsRequest({
      protocol: "https:",
      hostname: params.url.hostname,
      port: params.url.port ? Number(params.url.port) : 443,
      path: `${params.url.pathname}${params.url.search}`,
      method: "POST",
      headers: params.headers,
      servername: params.url.hostname,
      lookup: (_host, _opts, cb) => cb(null, params.address.address, params.address.family),
    }, res => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        res.destroy();
        finish(new PrivacyError("privacy_http_failed"));
        return;
      }
      const cl = res.headers["content-length"];
      if (cl && Number(cl) > params.maxBytes) {
        res.destroy();
        finish(new PrivacyError("privacy_http_output_limit"));
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on("data", (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buf.length;
        if (bytes > params.maxBytes) {
          res.destroy();
          finish(new PrivacyError("privacy_http_output_limit"));
          return;
        }
        chunks.push(buf);
      });
      res.on("end", () => {
        if (params.signal.aborted) { finish(new PrivacyError("privacy_cancelled")); return; }
        try { finish(undefined, JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown); }
        catch { finish(new PrivacyError("privacy_http_invalid_json")); }
      });
      res.on("error", () => finish(new PrivacyError(params.signal.aborted ? "privacy_cancelled" : "cloud_transport_failed")));
    });
    const onAbort = () => { req.destroy(); finish(new PrivacyError("privacy_cancelled")); };
    params.signal.addEventListener("abort", onAbort, { once: true });
    req.on("error", () => finish(new PrivacyError(params.signal.aborted ? "privacy_cancelled" : "cloud_transport_failed")));
    req.end(params.body);
  });
}

/** Generic already-configured JSON reasoner endpoint, not an OpenAI adapter.
 * Host supplies any existing scoped credentials without giving them to models.
 * HTTP is available only for an explicitly enabled loopback test fixture. */
export function createJsonHttpCloudAdapter(options: {
  endpoint: string;
  recipientId: string;
  runtimeVersion?: string;
  model: string;
  maxResponseBytes?: number;
  allowLoopbackHttpFixture?: boolean;
  authorization?: () => Promise<string | undefined>;
  resolveDns?: (hostname: string) => Promise<readonly { address: string; family: 4 | 6 }[]>;
}): CloudPrivacyAdapter {
  let url: URL;
  try { url = new URL(options.endpoint); } catch { throw new PrivacyError("invalid_cloud_endpoint"); }
  const fixture = options.allowLoopbackHttpFixture === true && url.protocol === "http:" && isLoopbackHost(url.hostname);
  if (
    url.username || url.password || url.search || url.hash
    || (url.protocol !== "https:" && !fixture)
    || (!fixture && isReservedOrNonPublicCloudHost(url.hostname))
  ) {
    throw new PrivacyError("invalid_cloud_endpoint");
  }
  const maxBytes = options.maxResponseBytes ?? 64_000;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 256_000) throw new PrivacyError("invalid_cloud_response_limit");
  let binding: CloudRuntimeBinding;
  try {
    binding = CloudRuntimeBindingSchema.parse({ id: options.recipientId, version: options.runtimeVersion ?? "json-http-v1", location: "cloud", recipientOrigin: url.origin, endpointFingerprint: privacyDigest({ endpoint: url.href, protocol: "betterme.disclosure.v1", maxResponseBytes: maxBytes }), model: options.model });
  } catch { throw new PrivacyError("invalid_cloud_binding"); }
  const resolveDns = options.resolveDns ?? (async (hostname: string) => {
    const records = await lookup(hostname, { all: true, verbatim: true });
    return records.map(r => ({ address: r.address, family: r.family === 6 ? 6 as const : 4 as const }));
  });
  return {
    binding: async () => structuredClone(binding),
    async dispatch(input, signal) {
      if (signal.aborted) throw new PrivacyError("privacy_cancelled");
      if (input.protocol !== "betterme.disclosure.v1" || input.model !== binding.model) throw new PrivacyError("cloud_envelope_binding_mismatch");
      try {
        const authorization = await options.authorization?.();
        if (signal.aborted) throw new PrivacyError("privacy_cancelled");
        if (fixture) {
          const response = await fetch(url, { method: "POST", redirect: "error", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) }, body: JSON.stringify(input), signal });
          return await readBoundedJson(response, maxBytes, signal);
        }
        const bareHost = url.hostname.replace(/^\[|\]$/g, "");
        const literalIp = isIP(bareHost);
        const addresses = literalIp === 4 || literalIp === 6
          ? [{ address: bareHost, family: literalIp as 4 | 6 }]
          : await resolveDns(bareHost);
        if (!addresses.length || addresses.some(addr => !isPublicAddress(addr.address))) {
          throw new PrivacyError("invalid_cloud_endpoint");
        }
        if (signal.aborted) throw new PrivacyError("privacy_cancelled");
        return await postPinnedHttpsJson({
          url,
          address: addresses[0]!,
          headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
          body: JSON.stringify(input),
          maxBytes,
          signal,
        });
      } catch (error) {
        if (error instanceof PrivacyError) throw error;
        throw new PrivacyError(signal.aborted ? "privacy_cancelled" : "cloud_transport_failed");
      }
    },
  };
}
