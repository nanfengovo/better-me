import { SourceTransportError } from "./transport.js";

const PUBLIC_ATS_HOST_ALLOWLIST = new Set([
  "boards-api.greenhouse.io",
  "api.lever.co",
  "api.eu.lever.co",
  "api.ashbyhq.com",
  "api.smartrecruiters.com",
  "apply.workable.com",
]);

/** Restricts dynamic discovery endpoint policies to vetted public ATS APIs or caller-approved hosts. */
export function isAllowedDiscoveryHost(hostname: string, allowedDiscoveryHosts?: readonly string[]): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (PUBLIC_ATS_HOST_ALLOWLIST.has(host)) return true;
  if (/^[a-z0-9-]+(?:\.wd\d+)?\.myworkdayjobs\.com$/.test(host)) return true;
  return Boolean(allowedDiscoveryHosts?.some((entry) => entry.trim().toLowerCase() === host));
}

export function assertAllowedDiscoveryHost(hostname: string, allowedDiscoveryHosts?: readonly string[]): void {
  if (!isAllowedDiscoveryHost(hostname, allowedDiscoveryHosts)) {
    throw new SourceTransportError("unsafe-endpoint");
  }
}
