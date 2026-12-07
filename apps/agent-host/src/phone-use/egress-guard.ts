import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPublicAddress } from "@better-me/source-adapters";
import { isLoopbackHost } from "../privacy/http-cloud.js";

const ALLOWED_LOCAL_VLM_PORTS = new Set(["11434", "1234"]);

export type EgressDnsResolver = (hostname: string) => Promise<readonly { address: string; family: 4 | 6 }[]>;

export interface AssertSafeEgressUrlOptions {
  allowlistedUrls?: readonly string[];
  resolveDns?: EgressDnsResolver;
  skipDnsLookup?: boolean;
}

export interface SafeEgressTarget {
  url: URL;
  isLoopback: boolean;
  allowlisted: boolean;
}

function normalizeBareHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

function isReservedCloudHostname(hostname: string): boolean {
  const bare = normalizeBareHostname(hostname);
  if (!bare) return true;
  if (isLoopbackHost(bare)) return true;
  if (!bare.includes(".")) return true;
  if (/(?:^|\.)(?:localhost|local|internal|lan|invalid|test|corp|home\.arpa)$/i.test(bare)) return true;
  if (bare === "metadata.google.internal" || bare === "metadata.goog" || bare === "instance-data") return true;
  return false;
}

function matchesAllowlistedUrl(url: URL, allowlistedUrls: readonly string[] | undefined): boolean {
  if (!allowlistedUrls || allowlistedUrls.length === 0) return false;
  for (const entry of allowlistedUrls) {
    try {
      const candidate = new URL(entry);
      if (candidate.origin === url.origin) return true;
    } catch {
      // Ignore malformed allowlist entries.
    }
  }
  return false;
}

/**
 * Validates VLM egress URLs before sending base64 phone screenshots.
 * - Enforces http:/https: with no embedded credentials.
 * - Allows loopback ONLY for configured local Ollama/LMStudio ports (11434/1234) or explicit allowlist.
 * - Blocks RFC1918, link-local (169.254.169.254), loopback, and non-public DNS targets.
 */
export async function assertSafeEgressUrl(
  rawUrl: string,
  options: AssertSafeEgressUrlOptions = {},
): Promise<SafeEgressTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new Error("vision_egress_invalid_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("vision_egress_protocol_blocked");
  }
  if (url.username || url.password) {
    throw new Error("vision_egress_credentials_blocked");
  }

  const allowlisted = matchesAllowlistedUrl(url, options.allowlistedUrls);
  const bareHost = normalizeBareHostname(url.hostname);
  if (isLoopbackHost(bareHost)) {
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    if (!allowlisted && !ALLOWED_LOCAL_VLM_PORTS.has(port)) {
      throw new Error("vision_egress_loopback_port_blocked");
    }
    return { url, isLoopback: true, allowlisted };
  }

  const ipVersion = isIP(bareHost);
  if (ipVersion === 4 || ipVersion === 6) {
    if (!allowlisted && !isPublicAddress(bareHost)) {
      throw new Error("vision_egress_private_ip_blocked");
    }
    return { url, isLoopback: false, allowlisted };
  }

  if (allowlisted) {
    return { url, isLoopback: false, allowlisted: true };
  }
  if (isReservedCloudHostname(bareHost)) {
    throw new Error("vision_egress_reserved_host_blocked");
  }

  if (!options.skipDnsLookup) {
    const resolveDns = options.resolveDns ?? (async (hostname: string) => {
      const records = await lookup(hostname, { all: true, verbatim: true });
      return records.map((r) => ({ address: r.address, family: (r.family === 6 ? 6 : 4) as 4 | 6 }));
    });
    const addresses = await resolveDns(bareHost);
    if (!addresses.length || addresses.some((entry) => !isPublicAddress(entry.address))) {
      throw new Error("vision_egress_dns_private_ip_blocked");
    }
  }

  return { url, isLoopback: false, allowlisted: false };
}
