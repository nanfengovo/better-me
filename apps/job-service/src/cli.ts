import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { LocalJobServiceError, startLocalJobService, validateJobServiceConfig, type JobServiceConfig, type LocalJobServiceHandle } from "./lifecycle.js";
import { formatProxyLogLabel } from "./proxy.js";

export const JOB_SERVICE_USAGE = `BetterMe local job service

Usage:
  pnpm --filter @better-me/job-service start --data-dir <absolute-directory> --origin <exact-ui-origin> [options]

Required:
  --data-dir <path>      Dedicated local data directory; choose a private location outside Git.
  --origin <origin>      Exact allowed UI origin; repeat for each UI, for example http://localhost:5173.

Options:
  --host <address>       127.0.0.1 (default) or ::1 only.
  --port <number>        5178 by default; 1-65535.
  --dns <provider>       system (default), auto (Fake-IP DoH fallback), or google-doh; applies only inside this service.
  --proxy <mode>         direct (default), auto, or an HTTP(S) proxy URL; applies only inside this service.
  --career-search <id>   Optional duckduckgo-html or searxng; disabled by default.
  --employer-signals <id>  Optional bing-rss for consented one-off reads only. A configured career search takes priority.
  --career-search-endpoint <https-url>  Required only for searxng; no API keys are supported.
  --office-geocoder <id> Optional nominatim or amap address lookup; disabled by default, explicit per-address queries only.
  --amap-key <key>       Optional AMap Web Service key for the amap provider.
  --help, -h            Show help without creating files or starting a listener.

The service stores jobs.sqlite, service.token and an exclusive owner lock in the data directory.
Logs show the token file path only. Read that private file locally to configure a trusted client.
On Windows, choose a directory whose NTFS permissions are restricted to your account.
On POSIX systems, an existing data directory must exclude group and other users.
Ctrl+C stops new requests and waits for running writes before closing SQLite.
duckduckgo-html is an explicitly enabled experimental HTML provider, not an official search API.
For searxng, use an instance you manage; this service does not rotate public instances.
Nominatim and AMap are for occasional user-triggered office address lookup, not autocomplete or bulk collection.
Address queries go to OpenStreetMap Nominatim or AMap; candidates require your review and retain attribution.
`;
export function parseJobServiceArgs(args: readonly string[]): { help: true } | { help: false; config: JobServiceConfig } {
  if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) return { help: true };
  const values = new Map<string, string>();
  const origins: string[] = [];
  const supported = new Set(["--data-dir", "--origin", "--host", "--port", "--dns", "--proxy", "--career-search", "--career-search-endpoint", "--employer-signals", "--office-geocoder", "--amap-key"]);
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]!;
    const value = args[index + 1];
    if (!supported.has(flag) || !value || value.startsWith("--") || (flag !== "--origin" && values.has(flag))) throw new LocalJobServiceError("invalid-config", "Use named options once and provide every option value. See --help.");
    if (flag === "--origin") origins.push(value); else values.set(flag, value);
  }
  const rawPort = values.get("--port");
  if (rawPort !== undefined && (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535)) throw new LocalJobServiceError("invalid-config", "The CLI port must be an integer from 1 to 65535.");
  const careerProvider = values.get("--career-search"), careerEndpoint = values.get("--career-search-endpoint");
  const employerSignals = values.get("--employer-signals");
  if (employerSignals !== undefined && employerSignals !== "bing-rss") throw new LocalJobServiceError("invalid-config", "Interactive employer search supports bing-rss only.");
  if (careerProvider !== undefined && !["duckduckgo-html", "searxng"].includes(careerProvider)
    || careerEndpoint !== undefined && careerProvider !== "searxng") throw new LocalJobServiceError("invalid-config", "Career search supports duckduckgo-html or searxng; only searxng accepts an endpoint.");
  const careerSearch: JobServiceConfig["careerSearch"] = careerProvider === "duckduckgo-html" ? { provider: "duckduckgo-html" }
    : careerProvider === "searxng" ? { provider: "searxng", endpoint: careerEndpoint ?? "" } : undefined;
  const officeProvider = values.get("--office-geocoder");
  if (officeProvider !== undefined && !["nominatim", "amap"].includes(officeProvider)) throw new LocalJobServiceError("invalid-config", "Office geocoding supports nominatim or amap only; omit the option to disable external address queries.");
  const amapKey = values.get("--amap-key");
  if (amapKey !== undefined && officeProvider !== "amap") throw new LocalJobServiceError("invalid-config", "The --amap-key option requires --office-geocoder amap.");
  const proxy = values.get("--proxy");
  const config = validateJobServiceConfig({
    dataDirectory: values.get("--data-dir") ?? "",
    host: (values.get("--host") ?? "127.0.0.1") as JobServiceConfig["host"],
    port: rawPort === undefined ? 5178 : Number(rawPort),
    allowedOrigins: origins,
    dns: (values.get("--dns") ?? "system") as JobServiceConfig["dns"],
    ...(proxy !== undefined ? { proxy } : {}),
    ...(careerSearch ? { careerSearch } : {}),
    ...(employerSignals ? { employerSignals } : {}),
    ...(officeProvider === "nominatim" ? { officeGeocoder: { provider: "nominatim" as const } } : {}),
    ...(officeProvider === "amap" ? { officeGeocoder: { provider: "amap" as const, ...(amapKey ? { key: amapKey } : {}) } } : {}),
  });
  return { help: false, config };
}
export type JobServiceSignalSource = {
  on: (signal: "SIGINT" | "SIGTERM", listener: () => void) => unknown;
  off: (signal: "SIGINT" | "SIGTERM", listener: () => void) => unknown;
};
export async function runJobServiceCli(args: readonly string[], options: {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  signals?: JobServiceSignalSource;
  start?: (config: JobServiceConfig, dependencies?: { signal?: AbortSignal }) => Promise<LocalJobServiceHandle>;
} = {}): Promise<number> {
  const output = options.stdout ?? ((text) => { process.stdout.write(text); });
  const errors = options.stderr ?? ((text) => { process.stderr.write(text); });
  let parsed: ReturnType<typeof parseJobServiceArgs>;
  try { parsed = parseJobServiceArgs(args); }
  catch (error) { errors(`${error instanceof LocalJobServiceError ? error.message : "Invalid service options."}\n`); return 2; }
  if (parsed.help) { output(JOB_SERVICE_USAGE); return 0; }
  const signals = options.signals ?? process;
  const stopController = new AbortController();
  let stopSignalReceived = false;
  let notifyStop!: () => void;
  const stopRequested = new Promise<void>((resolveStop) => { notifyStop = resolveStop; });
  const onStopSignal = () => {
    stopSignalReceived = true;
    stopController.abort();
    notifyStop();
  };
  signals.on("SIGINT", onStopSignal);
  signals.on("SIGTERM", onStopSignal);
  try {
    const startFn = options.start ?? ((config: JobServiceConfig, dependencies?: { signal?: AbortSignal }) => startLocalJobService(config, dependencies));
    const service = await startFn(parsed.config, { signal: stopController.signal });
    if (stopSignalReceived) {
      await service.close();
      output("Job service stopped after pending writes finished.\n");
      return 0;
    }
    output(`BetterMe job service: ${service.url}\nData directory: ${JSON.stringify(service.dataDirectory)}\nDatabase: ${JSON.stringify(service.databasePath)}\nToken file: ${JSON.stringify(service.tokenPath)}\nAllowed UI origins: ${JSON.stringify(service.allowedOrigins)}\nDNS provider: ${service.dns}\nProxy: ${formatProxyLogLabel(parsed.config.proxy)}\nCareer search: ${parsed.config.careerSearch?.provider ?? "disabled"}\nOffice address lookup: ${parsed.config.officeGeocoder?.provider ?? "disabled"}\nRecovered interrupted runs: ${service.recoveredRuns}\n`);
    await stopRequested;
    await service.close();
    output("Job service stopped after pending writes finished.\n");
    return 0;
  } catch (error) {
    if (stopSignalReceived && error instanceof LocalJobServiceError && error.code === "startup-failed") {
      output("Job service stopped before listening.\n");
      return 0;
    }
    errors(`${error instanceof LocalJobServiceError ? error.message : "The job service failed; inspect its local configuration and data directory."}\n`);
    return 1;
  } finally {
    signals.off("SIGINT", onStopSignal);
    signals.off("SIGTERM", onStopSignal);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) process.exitCode = await runJobServiceCli(process.argv.slice(2));
