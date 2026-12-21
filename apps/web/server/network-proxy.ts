import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { readFile, mkdir, rename, stat, writeFile, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { isPublicAddress } from "@better-me/source-adapters";
import { Agent, ProxyAgent, type Dispatcher } from "undici";
import type { Plugin } from "vite";
import {
  DEFAULT_NETWORK_SETTINGS, normalizeProxyUrl, validateNetworkSettings,
  type NetworkDetectionResult, type NetworkRoute, type NetworkRoutePreview, type NetworkSettings, type NetworkTestResult, type NetworkTestTarget,
} from "../src/lib/network-settings";
import {
  detectHostNetworkLocation,
  handleLocalLocationRoute,
  type LocalLocationRouteDeps,
  type NetworkGeolocateResult,
} from "./network-geolocate";
import {
  readAmapKeyStatus,
  reverseLookupJobOffice,
  reverseLookupJobOfficesBatch,
  saveLocalAmapKey,
} from "./office-reverse-lookup";
import { resolveCommuteRoutesBatch, type CommuteRouterDeps } from "./commute-router";
import { queryLivingAmenities, type LivingAmenitiesDeps } from "./living-amenities";

export type SystemProxy = { enabled: boolean; server?: string; override?: string; pac?: boolean };
export type NetworkOperation = { fetch: typeof fetch; routeFor: (url: URL) => NetworkRoute };
type Environment = Record<string, string | undefined>;
type ProxyEnvironment = { env: Environment; system: SystemProxy; warnings: string[] };
type RuntimeOptions = {
  settingsFile: string;
  readEnv?: () => Environment;
  readSystemProxy?: () => Promise<SystemProxy>;
  probe?: (url: string) => Promise<boolean>;
};
const COMMON_PORTS = [7890, 7897, 10809, 8080];
const TEST_URLS: Record<NetworkTestTarget, string> = {
  "51job": "https://msearch.51job.com/",
  boss: "https://www.zhipin.com/",
  liepin: "https://www.liepin.com/",
  linkedin: "https://www.linkedin.com/jobs/",
  greenhouse: "https://boards-api.greenhouse.io/v1/boards/duolingo/jobs?content=false",
  lever: "https://api.lever.co/v0/postings/spotify?mode=json&limit=1",
  tencent: "https://careers.tencent.com/tencentcareer/api/post/Query?pageIndex=1&pageSize=1",
};

/** Parses `scutil --proxy` output into a normalized SystemProxy without invoking a shell. */
export function parseMacProxyOutput(stdout: string): SystemProxy & { source?: string } {
  const values: Record<string, string> = {};
  const exceptions: string[] = [];
  let inExceptions = false;
  for (const line of stdout.split(/\r?\n/)) {
    if (inExceptions) {
      if (/^\s*\}/.test(line)) { inExceptions = false; continue; }
      const item = line.match(/^\s*\d+\s*:\s*(.+)$/);
      if (item?.[1]?.trim()) exceptions.push(item[1].trim());
      continue;
    }
    if (/^\s*ExceptionsList\s*:\s*<array>\s*\{/.test(line)) { inExceptions = true; continue; }
    const entry = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.+)$/);
    if (!entry) continue;
    const [, key, raw] = entry;
    const value = raw!.trim();
    if (!value.startsWith("<")) values[key!] = value;
  }
  const servers: string[] = [];
  if (values.HTTPEnable === "1" && values.HTTPProxy && values.HTTPPort) servers.push(`http=${values.HTTPProxy}:${values.HTTPPort}`);
  if (values.HTTPSEnable === "1" && values.HTTPSProxy && values.HTTPSPort) servers.push(`https=${values.HTTPSProxy}:${values.HTTPSPort}`);
  if (values.SOCKSEnable === "1" && values.SOCKSProxy && values.SOCKSPort) servers.push(`socks=${values.SOCKSProxy}:${values.SOCKSPort}`);
  const enabled = servers.length > 0;
  const pac = values.ProxyAutoConfigEnable === "1" || values.ProxyAutoDiscoveryEnable === "1";
  const override = exceptions.length ? exceptions.join(",") : undefined;
  if (!enabled && !pac) return { enabled: false };
  return {
    enabled,
    ...(servers.length ? { server: servers.join(";") } : {}),
    ...(override ? { override } : {}),
    ...(pac ? { pac } : {}),
    source: "macOS 系统代理",
  };
}

/** Reads macOS dynamic store proxy settings via `scutil --proxy`; never mutates OS config. */
export async function readMacProxy(): Promise<SystemProxy> {
  if (process.platform !== "darwin") return { enabled: false };
  try {
    const execFileAsync = promisify(execFile);
    const { stdout } = await execFileAsync("/usr/sbin/scutil", ["--proxy"], { timeout: 2_000, windowsHide: true });
    return parseMacProxyOutput(stdout);
  } catch {
    return { enabled: false };
  }
}

/** Reads active OS proxy settings for Windows (`win32`) or macOS (`darwin`). */
export async function readSystemProxy(): Promise<SystemProxy> {
  if (process.platform === "win32") return readWindowsProxy();
  if (process.platform === "darwin") return readMacProxy();
  return { enabled: false };
}

/** Reads only current-user Internet Settings; never invokes a shell or changes the OS proxy. */
export async function readWindowsProxy(): Promise<SystemProxy> {
  if (process.platform !== "win32") return { enabled: false };
  const run = promisify(execFile);
  const { stdout } = await run("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"], {
    timeout: 2_000, maxBuffer: 128 * 1024, windowsHide: true,
  });
  const value = (name: string) => stdout.match(new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(.*)$`, "mi"))?.[1]?.trim();
  return { enabled: value("ProxyEnable") === "0x1", server: value("ProxyServer"), override: value("ProxyOverride"), pac: !!value("AutoConfigURL") || value("AutoDetect") === "0x1" };
}

export function probeProxyPort(address: string): Promise<boolean> {
  const proxy = new URL(address);
  const host = proxy.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: Number(proxy.port || (proxy.protocol === "https:" ? 443 : 80)) });
    const finish = (reachable: boolean) => { socket.destroy(); resolve(reachable); };
    socket.setTimeout(loopback(host) ? 100 : 350, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** NO_PROXY domains match the domain and subdomains; optional ports and <local> are supported. */
export function bypassesProxy(target: URL, rules: string): boolean {
  const hostname = target.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = target.port || (target.protocol === "https:" ? "443" : "80");
  return rules.split(/[,;]/).some((raw) => {
    let rule = raw.trim().toLowerCase();
    if (!rule) return false;
    if (rule === "*") return true;
    if (rule === "<local>") return !hostname.includes(".") && !hostname.includes(":");
    const withPort = rule.match(/^(\[[\da-f:]+\]|[^:]+):(\d+)$/i);
    if (withPort) { if (withPort[2] !== port) return false; rule = withPort[1]!; }
    rule = rule.replace(/^\[|\]$/g, "");
    if (rule.endsWith("*") && !rule.slice(0, -1).includes("*")) {
      return hostname.startsWith(rule.slice(0, -1));
    }
    rule = rule.replace(/^(?:\*+\.?|\.)/, "");
    return Boolean(rule) && (hostname === rule || (!hostname.includes(":") && hostname.endsWith(`.${rule}`)));
  });
}

function systemProxyFor(system: SystemProxy, protocol: string): string | undefined {
  if (!system.enabled || !system.server) return undefined;
  const parts = system.server.split(";");
  const keyed = parts.some((item) => item.includes("="));
  const value = keyed ? parts.find((item) => item.trim().toLowerCase().startsWith(`${protocol.replace(":", "")}=`))?.split("=").slice(1).join("=") : system.server;
  if (!value?.trim()) return undefined;
  // Windows ProxyServer entries normally omit the transport scheme, even for HTTPS destinations.
  return value.includes("://") ? value.trim() : `http://${value.trim()}`;
}

function systemProxySource(system: SystemProxy): string {
  return (system as SystemProxy & { source?: string }).source ?? "Windows 系统代理";
}

function automaticProxy(snapshot: ProxyEnvironment, protocol: string): { value?: string; source: string; fromSystem?: boolean } {
  const { env, system } = snapshot;
  const candidates = protocol === "https:"
    ? [[env.HTTPS_PROXY ?? env.https_proxy, "HTTPS_PROXY"], [env.HTTP_PROXY ?? env.http_proxy, "HTTP_PROXY"], [env.ALL_PROXY ?? env.all_proxy, "ALL_PROXY"]]
    : [[env.HTTP_PROXY ?? env.http_proxy, "HTTP_PROXY"], [env.ALL_PROXY ?? env.all_proxy, "ALL_PROXY"]];
  for (const [value, source] of candidates) if (value?.trim()) return { value, source: `环境变量 ${source}` };
  const value = systemProxyFor(system, protocol);
  if (value) return { value, source: systemProxySource(system), fromSystem: true };
  if (system.enabled && system.server && /(?:^|;)socks=/i.test(system.server)) throw new Error("系统只配置了 SOCKS 代理；当前请在软件中选择 HTTP / HTTPS 代理端口。");
  if (system.pac) throw new Error("系统启用了 PAC / 自动配置；当前服务无法执行 PAC，请在网络设置中手动指定 HTTP / HTTPS 代理端口，或明确选择直接连接。");
  return { source: "未发现已启用的代理，直接连接" };
}

export function resolveNetworkRoute(settings: NetworkSettings, target: URL, snapshot: ProxyEnvironment): NetworkRoute {
  const hostname = target.hostname.toLowerCase();
  const domesticJob = ["51job.com", "zhipin.com", "liepin.com"].some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
  if (settings.domesticProxyUrl?.trim() && domesticJob) return { mode: "manual", source: "国内招聘平台独立代理", proxyUrl: normalizeProxyUrl(settings.domesticProxyUrl) };
  if (settings.mode === "direct") return { mode: "direct", source: "直接连接" };
  const sharedBypass = [settings.bypass, settings.mode === "auto" ? snapshot.env.NO_PROXY ?? snapshot.env.no_proxy : undefined].filter(Boolean).join(",");
  if (bypassesProxy(target, sharedBypass)) return { mode: settings.mode, source: "命中绕过代理规则，直接连接" };
  const automatic = settings.mode === "auto" ? automaticProxy(snapshot, target.protocol) : undefined;
  if (automatic?.fromSystem && bypassesProxy(target, snapshot.system.override ?? "")) return { mode: settings.mode, source: "命中系统绕过代理规则，直接连接" };
  if (settings.mode === "manual") return { mode: "manual", source: "手动代理", proxyUrl: normalizeProxyUrl(settings.proxyUrl) };
  return { mode: "auto", source: automatic!.source, ...(automatic!.value ? { proxyUrl: normalizeProxyUrl(automatic!.value) } : {}) };
}

function transportReason(error: unknown): string {
  let code: string | undefined;
  let current = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    const detail = current as { code?: unknown; cause?: unknown };
    if (typeof detail.code === "string") { code = detail.code; break; }
    current = detail.cause;
  }
  if (code === "ECONNREFUSED") return "端口拒绝连接，请确认代理已启动且端口正确";
  if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") return "连接被对端重置，请检查代理规则及目标网站限制";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "域名解析失败，请检查网络与代理";
  if (code && /CERT|TLS|SSL|SELF_SIGNED/.test(code)) return "TLS 连接或证书校验失败，请检查代理和系统证书";
  if (code && /TIMEOUT|TIMEDOUT/.test(code)) return "建立连接超时，请检查网络、代理端口与规则";
  return "无法建立连接，请检查网络、代理规则与目标网站限制";
}

const RESERVED_PROXY_HOST_RE = /(?:^|\.)(?:localhost|local|internal|lan|invalid|test|corp|home\.arpa)$/i;
const METADATA_PROXY_HOSTS = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);

class ProxyProbeDenied extends Error {}

async function assertSafeProxyProbeUrl(
  rawProxyUrl: string,
  resolveDns?: (hostname: string) => Promise<ReadonlyArray<{ address: string }>>,
): Promise<void> {
  const normalized = normalizeProxyUrl(rawProxyUrl);
  const parsed = new URL(normalized);
  const bareHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bareHost || RESERVED_PROXY_HOST_RE.test(bareHost) || METADATA_PROXY_HOSTS.has(bareHost)) {
    throw new ProxyProbeDenied("禁止使用回环或内网保留地址进行代理连接探测。");
  }
  if (net.isIP(bareHost) !== 0) {
    if (!isPublicAddress(bareHost)) {
      throw new ProxyProbeDenied("禁止使用回环、局域网（RFC1918）或云元数据 IP 进行代理连接探测。");
    }
    return;
  }
  const resolver = resolveDns ?? ((host: string) => dnsLookup(host, { all: true, verbatim: true }));
  let records: ReadonlyArray<{ address: string }>;
  try {
    records = await resolver(bareHost);
  } catch {
    throw new ProxyProbeDenied("代理主机域名无法解析，已拒绝连接探测。");
  }
  if (!records.length || records.some((entry) => !isPublicAddress(entry.address))) {
    throw new ProxyProbeDenied("禁止使用解析至回环或内网（RFC1918）地址的代理域名进行连接探测。");
  }
}

class NetworkSettingsConflict extends Error {}
const DOMESTIC_RULE_DOMAINS: Partial<Record<NetworkTestTarget, string>> = {
  "51job": "51job.com", boss: "zhipin.com", liepin: "liepin.com",
};
function networkTestTarget(target: unknown): NetworkTestTarget {
  if (typeof target !== "string" || !Object.hasOwn(TEST_URLS, target)) throw new Error("请选择支持的连接测试目标。");
  return target as NetworkTestTarget;
}

export function createNetworkRuntime(options: RuntimeOptions) {
  const dispatchers = new Map<string, Dispatcher>();
  let saves = Promise.resolve();
  let cachedSettings: { statsKey: string; settings: NetworkSettings } | undefined;
  let cachedSystemProxy: { value: SystemProxy; expiresAt: number } | undefined;
  let inFlightSystemProxy: Promise<SystemProxy> | undefined;
  const SYSTEM_PROXY_CACHE_TTL_MS = 1_500;
  let cachedDetection: { value: NetworkDetectionResult; expiresAt: number } | undefined;
  let inFlightDetect: Promise<NetworkDetectionResult> | undefined;
  const DETECT_CACHE_TTL_MS = 2_500;
  const hasInjectedTestDoubles = Boolean(options.readEnv || options.readSystemProxy || options.probe);

  function settingsStatsKey(info: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }): string {
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  }

  async function readCachedDefaultSystemProxy(fresh: boolean): Promise<SystemProxy> {
    if (!fresh && cachedSystemProxy && cachedSystemProxy.expiresAt > Date.now()) {
      return cachedSystemProxy.value;
    }
    if (!fresh && inFlightSystemProxy) {
      return await inFlightSystemProxy;
    }
    const pending = readSystemProxy().then((value) => {
      const copy = { ...value };
      cachedSystemProxy = { value: copy, expiresAt: Date.now() + SYSTEM_PROXY_CACHE_TTL_MS };
      return copy;
    });
    if (!fresh) {
      const tracked: Promise<SystemProxy> = pending.finally(() => {
        if (inFlightSystemProxy === tracked) inFlightSystemProxy = undefined;
      });
      inFlightSystemProxy = tracked;
      return await tracked;
    }
    return await pending;
  }

  async function snapshot(fresh = false): Promise<ProxyEnvironment> {
    const warnings: string[] = [];
    let system: SystemProxy = { enabled: false };
    try {
      // Cache and coalesce default OS proxy inspections (scutil/reg.exe) under concurrency while preserving
      // direct calls to injected test doubles and explicit fresh scans.
      system = { ...await (options.readSystemProxy ? options.readSystemProxy() : readCachedDefaultSystemProxy(fresh)) };
    }
    catch { warnings.push("无法读取本机系统代理，仍可使用环境变量或手动配置。"); }
    if (system.pac) warnings.push("检测到 PAC / 自动配置：当前服务不执行 PAC 脚本，请填写本机 HTTP / HTTPS 代理端口，或使用系统 TUN 网络。");
    return { env: { ...(options.readEnv ?? (() => process.env))() }, system, warnings };
  }
  async function readSettings(): Promise<NetworkSettings> {
    try {
      const info = await stat(options.settingsFile, { bigint: true });
      if (info.size > 8192n) {
        cachedSettings = undefined;
        throw new Error("oversize");
      }
      const statsKey = settingsStatsKey(info);
      if (cachedSettings && cachedSettings.statsKey === statsKey) {
        return { ...cachedSettings.settings };
      }
      const settings = validateNetworkSettings(JSON.parse(await readFile(options.settingsFile, "utf8")));
      cachedSettings = { statsKey, settings };
      return { ...settings };
    } catch (error) {
      cachedSettings = undefined;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_NETWORK_SETTINGS };
      throw new Error("本机网络配置文件无法读取，请在网络设置中重新保存配置。", { cause: error });
    }
  }
  async function saveSettings(input: unknown, expected?: NetworkSettings): Promise<NetworkSettings> {
    const settings = validateNetworkSettings(input);
    const operation = saves.catch(() => undefined).then(async () => {
      if (expected && JSON.stringify(await readSettings()) !== JSON.stringify(expected)) {
        throw new NetworkSettingsConflict("设置已在其他窗口变更，请重新打开此页面后再应用规则。");
      }
      await mkdir(path.dirname(options.settingsFile), { recursive: true });
      const temporary = `${options.settingsFile}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
        await rename(temporary, options.settingsFile);
        const info = await stat(options.settingsFile, { bigint: true });
        cachedSettings = { statsKey: settingsStatsKey(info), settings };
        cachedDetection = undefined;
      } finally { await unlink(temporary).catch(() => undefined); }
    });
    saves = operation;
    await operation;
    return { ...settings };
  }
  function dispatcher(proxyUrl?: string): Dispatcher {
    const key = proxyUrl ?? "direct";
    const existing = dispatchers.get(key);
    if (existing) return existing;
    const instance = proxyUrl
      ? new ProxyAgent({ uri: proxyUrl, connections: 8, connectTimeout: 10_000, headersTimeout: 65_000, bodyTimeout: 65_000 })
      : new Agent({ connections: 8, connect: { timeout: 10_000 }, headersTimeout: 65_000, bodyTimeout: 65_000 });
    if (dispatchers.size >= 8) {
      const first = dispatchers.entries().next().value;
      if (first) { dispatchers.delete(first[0]); void first[1].close().catch(() => undefined); }
    }
    dispatchers.set(key, instance);
    return instance;
  }
  async function prepare(settingsOverride?: NetworkSettings) {
    const settings = settingsOverride ? validateNetworkSettings(settingsOverride) : await readSettings();
    const context = settings.mode === "auto" ? await snapshot() : { env: {}, system: { enabled: false }, warnings: [] };
    return { settings, context };
  }
  function fetchFor(settings: NetworkSettings, context: ProxyEnvironment): typeof fetch {
    return async (input, init) => {
      const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (!["http:", "https:"].includes(target.protocol)) return Promise.reject(new Error("网络请求仅支持 HTTP / HTTPS。"));
      const route = resolveNetworkRoute(settings, target, context);
      const requestInit: RequestInit & { dispatcher: Dispatcher } = { ...init, dispatcher: dispatcher(route.proxyUrl) };
      try { return await fetch(input, requestInit); }
      catch (error) {
        if (init?.signal?.aborted || (input instanceof Request && input.signal.aborted)) throw error;
        throw new Error(`${route.proxyUrl ? `通过代理 ${route.proxyUrl}` : "直接连接"}失败：${transportReason(error)}。${route.proxyUrl ? "本次没有回退到直接连接。" : "可在网络设置中检测或配置本机代理。"}`, { cause: error });
      }
    };
  }
  async function getOperation(settingsOverride?: NetworkSettings): Promise<NetworkOperation> {
    const { settings, context } = await prepare(settingsOverride);
    return {
      fetch: fetchFor(settings, context),
      routeFor: (url: URL) => {
        if (!["http:", "https:"].includes(url.protocol)) throw new Error("网络请求仅支持 HTTP / HTTPS。");
        return resolveNetworkRoute(settings, url, context);
      },
    };
  }
  async function getFetch(settingsOverride?: NetworkSettings): Promise<typeof fetch> {
    return (await getOperation(settingsOverride)).fetch;
  }
  async function runDetect(): Promise<NetworkDetectionResult> {
    const context = await snapshot(hasInjectedTestDoubles);
    const candidates: NetworkDetectionResult["candidates"] = [];
    const pending = new Map<string, string>();
    for (const key of ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"]) {
      const value = context.env[key];
      if (!value?.trim()) continue;
      try { const url = normalizeProxyUrl(value); if (!pending.has(url)) pending.set(url, `环境变量 ${key}`); }
      catch { context.warnings.push(`环境变量 ${key} 的代理格式不受支持，请改用无认证的 HTTP / HTTPS 代理。`); }
    }
    for (const protocol of ["https:", "http:"]) {
      const value = systemProxyFor(context.system, protocol);
      if (!value) continue;
      try { const url = normalizeProxyUrl(value); if (!pending.has(url)) pending.set(url, systemProxySource(context.system)); }
      catch { context.warnings.push("系统代理格式不受支持，请手动指定 HTTP / HTTPS 代理。"); }
    }
    for (const port of COMMON_PORTS) { const url = `http://127.0.0.1:${port}`; if (!pending.has(url)) pending.set(url, "常见本机端口（仅检测监听，需手动选择并测试）"); }
    const probe = options.probe ?? probeProxyPort;
    await Promise.all([...pending].map(async ([url, source]) => {
      const reachable = await probe(url).catch(() => false);
      if (reachable || !source.startsWith("常见")) candidates.push({ url, source, reachable });
    }));
    candidates.sort((a, b) => a.url.localeCompare(b.url));
    let autoRoute: NetworkRoute;
    try { autoRoute = resolveNetworkRoute(DEFAULT_NETWORK_SETTINGS, new URL(TEST_URLS["51job"]), context); }
    catch { autoRoute = { mode: "auto", source: "已发现代理配置，但格式不受支持；请改用手动代理" }; }
    return { candidates, warnings: [...new Set(context.warnings)], autoRoute };
  }
  async function detect(): Promise<NetworkDetectionResult> {
    if (!hasInjectedTestDoubles && cachedDetection && cachedDetection.expiresAt > Date.now()) {
      return structuredClone(cachedDetection.value);
    }
    if (inFlightDetect) {
      return structuredClone(await inFlightDetect);
    }
    const pending = runDetect()
      .then((result) => {
        if (!hasInjectedTestDoubles) {
          cachedDetection = { value: structuredClone(result), expiresAt: Date.now() + DETECT_CACHE_TTL_MS };
        }
        return result;
      })
      .finally(() => {
        if (inFlightDetect === pending) inFlightDetect = undefined;
      });
    inFlightDetect = pending;
    return structuredClone(await pending);
  }
  async function previewRoute(input: unknown, rawTarget: unknown): Promise<NetworkRoutePreview> {
    const target = networkTestTarget(rawTarget);
    const { settings, context } = await prepare(validateNetworkSettings(input));
    const url = new URL(TEST_URLS[target]);
    const route = resolveNetworkRoute(settings, url, context);
    const domain = DOMESTIC_RULE_DOMAINS[target];
    const blockedByDomesticOverride = Boolean(domain && settings.domesticProxyUrl);
    const result: NetworkRoutePreview = { host: url.hostname, route, blockedByDomesticOverride };
    if (route.proxyUrl && domain && !blockedByDomesticOverride) {
      const bypass = [settings.bypass, domain].filter(Boolean).join(",");
      if (bypass.length <= 2048) {
        const proposedRoute = resolveNetworkRoute({ ...settings, bypass }, url, context);
        if (!proposedRoute.proxyUrl) result.directRule = { domain, bypass, route: proposedRoute };
      }
    }
    return result;
  }
  async function testConnection(
    input: unknown,
    target: unknown,
    probeOptions?: { resolveDns?: (hostname: string) => Promise<ReadonlyArray<{ address: string }>> },
  ): Promise<NetworkTestResult> {
    const selectedTarget = networkTestTarget(target);
    const validatedInput = validateNetworkSettings(input);
    if (validatedInput.proxyUrl.trim()) {
      await assertSafeProxyProbeUrl(validatedInput.proxyUrl, probeOptions?.resolveDns);
    }
    if (validatedInput.domesticProxyUrl?.trim()) {
      await assertSafeProxyProbeUrl(validatedInput.domesticProxyUrl, probeOptions?.resolveDns);
    }
    const { settings, context } = await prepare(validatedInput);
    const url = TEST_URLS[selectedTarget];
    const route = resolveNetworkRoute(settings, new URL(url), context);
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 16_000);
    try {
      const response = await fetchFor(settings, context)(url, { redirect: "manual", signal: controller.signal, headers: { "User-Agent": "BetterMe/0.1 (user-requested connectivity test)", Accept: "text/html,application/json" } });
      await response.body?.cancel();
      return { ok: response.status >= 200 && response.status < 400, status: response.status, route, elapsedMs: Date.now() - start,
        message: response.status >= 200 && response.status < 400 ? "已收到目标网站响应。网络连通不代表岗位正文一定可提取。" : `已连接目标网站，但返回 HTTP ${response.status}；可能存在登录、验证或访问限制。` };
    } catch (error) {
      const reason = controller.signal.aborted ? "连接测试超过 16 秒。" : `${transportReason(error)}。`;
      return { ok: false, route, elapsedMs: Date.now() - start, message: `${reason}${route.proxyUrl ? "本次没有回退到直接连接。" : ""}` };
    } finally { clearTimeout(timer); }
  }
  return { readSettings, saveSettings, detect, getFetch, getOperation, previewRoute, testConnection, close: async () => { await Promise.all([...dispatchers.values()].map((item) => item.destroy())); dispatchers.clear(); } };
}

type NetworkRuntime = ReturnType<typeof createNetworkRuntime>;
let defaultRuntime = createNetworkRuntime({ settingsFile: path.resolve(process.cwd(), "data/network-settings.json") });
export function setDefaultNetworkRuntime(runtime: NetworkRuntime): void { defaultRuntime = runtime; }
export function getNetworkFetch(settingsOverride?: NetworkSettings): Promise<typeof fetch> { return defaultRuntime.getFetch(settingsOverride); }
export function getNetworkOperation(settingsOverride?: NetworkSettings): Promise<NetworkOperation> { return defaultRuntime.getOperation(settingsOverride); }

function loopback(value: string | undefined): boolean {
  return !!value && (value === "::1" || value === "localhost" || /^127\.\d+\.\d+\.\d+$/.test(value) || /^::ffff:127\.\d+\.\d+\.\d+$/.test(value));
}
function originsMatchLocal(originHeader: string | undefined, targetOrigin: string): boolean {
  if (!originHeader) return false;
  if (originHeader === targetOrigin) return true;
  try {
    const a = new URL(originHeader);
    const b = new URL(targetOrigin);
    if (a.protocol !== b.protocol || a.port !== b.port) return false;
    return loopback(a.hostname.replace(/^\[|\]$/g, "")) && loopback(b.hostname.replace(/^\[|\]$/g, ""));
  } catch {
    return false;
  }
}
function hostsMatchLocal(requestHost: string | undefined, allowedOriginUrl: string): boolean {
  if (!requestHost) return false;
  try {
    const allowed = new URL(allowedOriginUrl);
    if (allowed.host === requestHost) return true;
    const reqUrl = new URL(`http://${requestHost}`);
    if (allowed.port !== reqUrl.port) return false;
    return loopback(allowed.hostname.replace(/^\[|\]$/g, "")) && loopback(reqUrl.hostname.replace(/^\[|\]$/g, ""));
  } catch {
    return false;
  }
}
export function isTrustedLocalRequest(request: IncomingMessage): boolean {
  if (!loopback(request.socket.remoteAddress)) return false;
  let host: URL;
  try { host = new URL(`http://${request.headers.host}`); } catch { return false; }
  if (!loopback(host.hostname.replace(/^\[|\]$/g, ""))) return false;
  if (request.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = request.headers.origin;
  if (origin && !originsMatchLocal(origin, host.origin)) return false;
  if (request.method === "PUT" || request.method === "POST") {
    if (!originsMatchLocal(origin, host.origin) || !request.headers["content-type"]?.toLowerCase().startsWith("application/json")) return false;
  }
  return true;
}
function readJson(request: IncomingMessage, maxBytes = 8192): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks: Buffer[] = [];
    const cleanup = () => { clearTimeout(timer); request.off("data", onData); request.off("end", onEnd); request.off("error", onError); request.off("aborted", onAborted); };
    const fail = (error: Error) => { cleanup(); request.resume(); reject(error); };
    const onData = (chunk: Buffer) => { total += chunk.length; if (total > maxBytes) fail(new Error(`请求内容超过 ${Math.round(maxBytes / 1024)} KB。`)); else chunks.push(chunk); };
    const onEnd = () => { cleanup(); try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(new Error("请求必须是有效 JSON。")); } };
    const onError = () => fail(new Error("网络设置请求中断。"));
    const onAborted = () => fail(new Error("网络设置请求中断。"));
    const timer = setTimeout(() => fail(new Error("网络设置请求读取超时。")), 10_000);
    request.on("data", onData); request.on("end", onEnd); request.on("error", onError); request.on("aborted", onAborted);
  });
}
export function createNetworkMiddleware(
  runtime: NetworkRuntime,
  options?: {
    geolocate?: (opts?: { allowPrompt?: boolean }) => Promise<NetworkGeolocateResult>;
    allowedOrigins?: readonly string[];
    commuteRoutes?: (rawInput: unknown, deps?: CommuteRouterDeps) => Promise<unknown>;
    livingAmenities?: (lon: number, lat: number, radiusMeters?: number, deps?: LivingAmenitiesDeps) => Promise<unknown>;
  } & Omit<LocalLocationRouteDeps, "geolocate">,
) {
  const inflightByPrompt = new Map<boolean, Promise<NetworkGeolocateResult>>();
  const runGeolocate = (opts?: { allowPrompt?: boolean }): Promise<NetworkGeolocateResult> => {
    if (options?.geolocate) {
      return options.geolocate(opts);
    }
    const allowPrompt = Boolean(opts?.allowPrompt);
    const existing = inflightByPrompt.get(allowPrompt);
    if (existing) {
      return existing;
    }
    const pending = detectHostNetworkLocation({ allowPrompt }).finally(() => {
      inflightByPrompt.delete(allowPrompt);
    });
    inflightByPrompt.set(allowPrompt, pending);
    return pending;
  };

  return async (request: IncomingMessage, response: ServerResponse, next: () => void): Promise<void> => {
    const parsedUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname;
    if (!pathname.startsWith("/api/network/")) { next(); return; }
    response.setHeader("Content-Type", "application/json; charset=utf-8"); response.setHeader("Cache-Control", "no-store"); response.setHeader("X-Content-Type-Options", "nosniff");
    const send = (status: number, value: unknown) => { response.statusCode = status; response.end(JSON.stringify(value)); };
    const trusted = options?.allowedOrigins?.length
      ? (() => {
          const configured = options.allowedOrigins.find(originUrl => hostsMatchLocal(request.headers.host, originUrl));
          if (!configured || request.headers["sec-fetch-site"] === "cross-site") return false;
          try {
            const parsedConfigured = new URL(configured);
            if (loopback(parsedConfigured.hostname.replace(/^\[|\]$/g, "")) && !loopback(request.socket.remoteAddress)) {
              return false;
            }
          } catch { return false; }
          const origin = request.headers.origin;
          if (origin && !originsMatchLocal(origin, configured)) return false;
          if ((request.method === "PUT" || request.method === "POST") && (!originsMatchLocal(origin, configured) || !request.headers["content-type"]?.toLowerCase().startsWith("application/json"))) {
            return false;
          }
          return true;
        })()
      : isTrustedLocalRequest(request);
    if (!trusted) { send(403, { error: "网络设置仅允许本机页面同源访问。" }); return; }
    try {
      if (pathname === "/api/network/settings" && request.method === "GET") { send(200, { settings: await runtime.readSettings() }); return; }
      if (pathname === "/api/network/detect" && request.method === "GET") { send(200, await runtime.detect()); return; }
      const rawOwner = typeof request.headers["x-betterme-owner"] === "string" ? request.headers["x-betterme-owner"].trim() : undefined;
      const locationResponse = await handleLocalLocationRoute(pathname, parsedUrl.searchParams, request.method, {
        geolocate: runGeolocate,
        reverseGeocode: options?.reverseGeocode,
        searchLocations: options?.searchLocations,
        nearbyCompanies: options?.nearbyCompanies,
        ...(rawOwner ? { ownerId: rawOwner } : {}),
      });
      if (locationResponse) {
        send(locationResponse.status, locationResponse.body);
        return;
      }
      if (pathname === "/api/network/settings" && request.method === "PUT") {
        const body = await readJson(request) as { settings?: unknown; expectedSettings?: unknown };
        const settings = validateNetworkSettings(body?.settings);
        const expected = body?.expectedSettings === undefined ? undefined : validateNetworkSettings(body.expectedSettings);
        try { await runtime.saveSettings(settings, expected); }
        catch (error) {
          if (error instanceof NetworkSettingsConflict) { send(409, { error: error.message }); return; }
          send(500, { error: "无法保存本机网络配置，请检查数据目录的写入权限。" }); return;
        }
        send(200, { settings }); return;
      }
      if (pathname === "/api/network/preview" && request.method === "POST") {
        const body = await readJson(request) as { settings?: unknown; target?: unknown };
        send(200, await runtime.previewRoute(body?.settings, body?.target)); return;
      }
      if (pathname === "/api/network/test" && request.method === "POST") { const body = await readJson(request) as { settings?: unknown; target?: unknown }; send(200, await runtime.testConnection(body?.settings, body?.target)); return; }
      if (pathname === "/api/network/amap-key" && request.method === "GET") {
        send(200, readAmapKeyStatus());
        return;
      }
      if (pathname === "/api/network/amap-key" && request.method === "PUT") {
        const body = await readJson(request) as { key?: unknown };
        const key = typeof body?.key === "string" ? body.key : "";
        send(200, saveLocalAmapKey(key));
        return;
      }
      if (pathname === "/api/network/reverse-office-lookup" && request.method === "POST") {
        const body = await readJson(request, 256 * 1024);
        const fetcher = await runtime.getFetch();
        const result = await reverseLookupJobOffice(body, { fetch: fetcher, schedulerScope: runtime });
        send(200, { ok: true, result });
        return;
      }
      if (pathname === "/api/network/reverse-office-lookup-batch" && request.method === "POST") {
        const body = await readJson(request, 512 * 1024);
        const fetcher = await runtime.getFetch();
        const result = await reverseLookupJobOfficesBatch(body, { fetch: fetcher, schedulerScope: runtime });
        send(200, { ok: true, ...result });
        return;
      }
      if (pathname === "/api/network/commute-routes" && request.method === "POST") {
        const body = await readJson(request, 256 * 1024);
        const fetcher = typeof runtime?.getFetch === "function" ? await runtime.getFetch() : undefined;
        const resolveRoutes = options?.commuteRoutes ?? resolveCommuteRoutesBatch;
        const result = await resolveRoutes(body, fetcher ? { fetch: fetcher } : {});
        send(200, result);
        return;
      }
      if (pathname === "/api/network/living-amenities" && request.method === "GET") {
        const lonRaw = parsedUrl.searchParams.get("lon");
        const latRaw = parsedUrl.searchParams.get("lat");
        const lon = Number(lonRaw);
        const lat = Number(latRaw);
        if (
          !lonRaw?.trim()
          || !latRaw?.trim()
          || !Number.isFinite(lon)
          || !Number.isFinite(lat)
          || lon < -180
          || lon > 180
          || lat < -90
          || lat > 90
          || (Math.abs(lon) < 1e-6 && Math.abs(lat) < 1e-6)
        ) {
          send(400, { ok: false, error: "经纬度参数无效。" });
          return;
        }
        const radiusParam = parsedUrl.searchParams.get("radius");
        const parsedRadius = radiusParam?.trim() ? Number(radiusParam) : undefined;
        if (radiusParam?.trim() && !Number.isFinite(parsedRadius)) {
          send(400, { ok: false, error: "检索半径参数无效。" });
          return;
        }
        const forceRefresh = parsedUrl.searchParams.get("refresh") === "1";
        const fetcher = typeof runtime?.getFetch === "function" ? await runtime.getFetch() : undefined;
        const queryAmenities = options?.livingAmenities ?? queryLivingAmenities;
        const result = await queryAmenities(lon, lat, parsedRadius, {
          ...(fetcher ? { fetch: fetcher } : {}),
          ...(forceRefresh ? { forceRefresh: true } : {}),
        });
        send(200, result);
        return;
      }
      send(405, { error: "不支持的网络设置请求。" });
    } catch (error) { send(400, { error: error instanceof Error ? error.message : "网络设置操作失败。", ...(error instanceof ProxyProbeDenied ? { code: "proxy_probe_not_sent" } : {}) }); }
  };
}

export function networkProxyPlugin(): Plugin {
  let runtime: NetworkRuntime;
  return {
    name: "betterme-network-proxy",
    configResolved(config) { runtime = createNetworkRuntime({ settingsFile: path.resolve(config.root, "../..", "data/network-settings.json") }); defaultRuntime = runtime; },
    configureServer(server) { server.middlewares.use(createNetworkMiddleware(runtime)); server.httpServer?.once("close", () => { void runtime.close(); }); },
    configurePreviewServer(server) { server.middlewares.use(createNetworkMiddleware(runtime)); server.httpServer.once("close", () => { void runtime.close(); }); },
    async closeBundle() { if (runtime) await runtime.close(); },
  };
}
