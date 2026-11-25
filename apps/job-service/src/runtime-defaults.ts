import { existsSync } from "node:fs";
import { join } from "node:path";
import type { JobServiceConfig } from "./lifecycle.js";

/** Entry-point defaults. The geocoder resolves the configured key at request time. */
export function jobServiceRuntimeDefaults(dataDirectory: string, env = process.env): Pick<JobServiceConfig, "proxy" | "officeGeocoder"> {
  const hasAmap = Boolean(env.AMAP_KEY?.trim() || env.AMAP_WEB_KEY?.trim()) || existsSync(join(dataDirectory, "amap.key"));
  return { proxy: "auto", ...(hasAmap ? { officeGeocoder: { provider: "amap" } } : {}) };
}
