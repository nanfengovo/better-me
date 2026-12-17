import { existsSync } from "node:fs";
import { join } from "node:path";
import type { JobServiceConfig, JobServiceDnsMode } from "./lifecycle.js";

/** Only desktop and development call this. Server deployments remain opt-in. */
export function localEmployerSignals(env = process.env): JobServiceConfig["employerSignals"] {
  const mode = env.BETTER_ME_EMPLOYER_SIGNALS;
  return mode === undefined || mode === "bing-rss" ? "bing-rss" : undefined;
}

function parseDnsDefault(raw: string | undefined): JobServiceDnsMode {
  const trimmed = raw?.trim();
  if (trimmed === "system" || trimmed === "auto" || trimmed === "google-doh") return trimmed;
  return "auto";
}

/** Entry-point defaults. The geocoder resolves the configured key at request time. */
export function jobServiceRuntimeDefaults(dataDirectory: string, env = process.env): Pick<JobServiceConfig, "proxy" | "dns" | "officeGeocoder"> {
  const hasAmap = Boolean(env.AMAP_KEY?.trim() || env.AMAP_WEB_KEY?.trim()) || existsSync(join(dataDirectory, "amap.key"));
  return {
    proxy: "auto",
    dns: parseDnsDefault(env.BETTER_ME_JOB_DNS),
    ...(hasAmap ? { officeGeocoder: { provider: "amap" } } : {}),
  };
}
