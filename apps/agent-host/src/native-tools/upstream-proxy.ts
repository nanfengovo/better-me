import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

let macProxyCache: { expires: number; result: Promise<string | undefined> } | undefined;

function detectMacProxy(): Promise<string | undefined> {
  if (process.platform !== "darwin") return Promise.resolve(undefined);
  if (!macProxyCache || macProxyCache.expires <= Date.now()) {
    const result = exec("/usr/sbin/scutil", ["--proxy"], { timeout: 1_000, maxBuffer: 32_768 })
      .then(({ stdout }) => {
        for (const prefix of ["HTTPS", "HTTP"]) {
          const setting = (key: string) => new RegExp(`^\\s*${prefix}${key}\\s*:\\s*(\\S+)`, "m").exec(stdout)?.[1];
          const host = setting("Proxy");
          const port = setting("Port");
          if (setting("Enable") === "1" && host && port) return `http://${host}:${port}`;
        }
        return undefined;
      })
      .catch(() => undefined);
    macProxyCache = { expires: Date.now() + 60_000, result };
  }
  return macProxyCache.result;
}

function parseStrictHttpProxyUrl(value: string): URL | undefined {
  try {
    const proxy = new URL(value.trim());
    if (!["http:", "https:"].includes(proxy.protocol) || proxy.pathname !== "/" || proxy.search || proxy.hash) {
      return undefined;
    }
    return proxy;
  } catch {
    return undefined;
  }
}

/** Resolves an authorized host HTTP/HTTPS upstream proxy from BetterMe network settings,
 * environment variables, or macOS scutil --proxy. Returns undefined when mode is direct
 * or no valid HTTP/HTTPS proxy is configured. */
export async function resolveNativeUpstreamProxy(networkSettingsPath?: string): Promise<URL | undefined> {
  const files = [
    networkSettingsPath,
    path.join(os.homedir(), "Library", "Application Support", "BetterMe", "network-settings.json"),
    path.resolve("data/network-settings.json"),
  ];
  let manual: string | undefined;
  for (const file of files) {
    if (!file) continue;
    try {
      const settings = JSON.parse(await readFile(file, "utf8")) as { mode?: unknown; proxyUrl?: unknown };
      if (settings?.mode === "direct") return undefined;
      if (settings?.mode === "manual") {
        if (typeof settings.proxyUrl !== "string" || !settings.proxyUrl.trim()) return undefined;
        manual = settings.proxyUrl;
        break;
      }
      if (settings?.mode === "auto") break;
    } catch {
      // Missing or unreadable settings file falls through to next source.
    }
  }
  const env = process.env;
  const value =
    manual
    || env.HTTPS_PROXY
    || env.https_proxy
    || env.HTTP_PROXY
    || env.http_proxy
    || env.ALL_PROXY
    || env.all_proxy
    || (await detectMacProxy());
  if (!value) return undefined;
  return parseStrictHttpProxyUrl(value);
}

/** Establishes an HTTP CONNECT tunnel through an upstream HTTP/HTTPS proxy strictly to
 * an already-allowlisted provider hostname:port. */
export function connectViaUpstreamHttpProxy(
  proxyUrl: URL,
  host: string,
  port = 443,
  timeoutMs = 15_000,
): Promise<{ socket: net.Socket; head: Buffer }> {
  return new Promise((resolve, reject) => {
    const destination = `${host}:${port}`;
    const headers: http.OutgoingHttpHeaders = { Host: destination };
    if (proxyUrl.username || proxyUrl.password) {
      const credentials = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
      headers["Proxy-Authorization"] = `Basic ${Buffer.from(credentials).toString("base64")}`;
    }
    const endpoint = new URL(proxyUrl);
    endpoint.username = "";
    endpoint.password = "";

    let settled = false;
    const request = (proxyUrl.protocol === "https:" ? https : http).request(endpoint, {
      method: "CONNECT",
      path: destination,
      headers,
      agent: false,
    });

    const cleanup = () => {
      request.removeAllListeners();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      request.destroy();
      reject(error instanceof Error ? error : new Error("upstream_proxy_connect_failed"));
    };

    request.setTimeout(timeoutMs, () => fail(new Error("upstream_proxy_timeout")));
    request.once("error", fail);
    request.once("connect", (response, socket, head) => {
      if (settled) {
        socket.destroy();
        return;
      }
      if (response.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`upstream_proxy_status_${response.statusCode ?? 0}`));
        return;
      }
      settled = true;
      cleanup();
      socket.setTimeout(0);
      resolve({ socket, head });
    });
    request.end();
  });
}
