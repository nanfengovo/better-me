import { join } from "node:path";
import { createAutoDnsResolver, createControlledSourceTransport, createGoogleDohResolver, createCareerWebSearchProvider } from "@better-me/source-adapters";
import { configuredCareerBrowser } from "./isolated-career-browser.js";
import { createJobApplication } from "./application.js";
import { createNominatimOfficeProvider, createAmapOfficeProvider } from "./office-address-provider.js";
import type { JobRepository } from "./repository.js";
import type { JobServiceConfig } from "./lifecycle.js";
import { createJobServiceProxyResolver } from "./proxy.js";

/** Host-selected dependencies only; no endpoint/provider can be installed by an RPC. */
export function configuredApplicationOptions(config: JobServiceConfig, repository: JobRepository) {
  const resolveProxy = createJobServiceProxyResolver(config.proxy);
  const dohOptions = { cacheMaxTtlMs: 30_000, ...(resolveProxy ? { resolveProxy } : {}) };
  const resolve = config.dns === "google-doh"
    ? createGoogleDohResolver(dohOptions)
    : config.dns === "auto"
      ? createAutoDnsResolver(dohOptions)
      : undefined;
  const network = {
    ...(resolve ? { resolve } : {}),
    ...(resolveProxy ? { resolveProxy } : {}),
  };
  const transport = createControlledSourceTransport({ ...network, timeoutMs: 65_000 });
  const officialJobDetailTransport = createControlledSourceTransport({ ...network, allowFakeIp: false, timeoutMs: 5000 });
  return {
    repository, transport, officialJobDetailTransport, officialJobPageRenderer: configuredCareerBrowser(), jobWatchDatabasePath: join(config.dataDirectory, "job-watch.sqlite"),
    ...(config.officeGeocoder?.provider === "nominatim" ? { officeAddressProvider: createNominatimOfficeProvider(transport) } : {}),
    ...(config.officeGeocoder?.provider === "amap" ? { officeAddressProvider: createAmapOfficeProvider(transport, { key: config.officeGeocoder.key, dataDirectory: config.dataDirectory }) } : {}),
    ...(config.careerSearch ? { careerWebSearchProvider: createCareerWebSearchProvider(config.careerSearch) } : {}),
    ...(config.employerSignals ? { employerSignals: config.employerSignals } : {}),
  } satisfies Parameters<typeof createJobApplication>[0];
}
