import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { configureJobBrowserProfileRoot } from "./jd-browser";
import { browserSessionManager } from "./jd-browser-session";
import { jdExtractionMiddleware } from "./jd-extractor";
import { configureDesktopChrome, stopDesktopChrome } from "./jd-real-chrome-launcher";
import { getNetworkOperation } from "./network-proxy";
import { verifyManagedDomesticBrowserProxy } from "./jd-managed-browser-proxy";

export async function desktopNativeBrowserSelection(
  platform = process.platform, loadNetwork = getNetworkOperation, verifyProxy = verifyManagedDomesticBrowserProxy,
) {
  const standard = { useNativeLiepin: false, useNativeBoss: false, useNative51Job: false };
  if (platform !== "win32") return standard;
  try {
    const operation = await loadNetwork();
    const proofs = new Map<string, Promise<boolean>>();
    const verify = (target: string) => {
      const proxy = operation.routeFor(new URL(target)).proxyUrl;
      if (!proxy) return Promise.resolve(false);
      const existing = proofs.get(proxy);
      if (existing) return existing;
      const proof = Promise.resolve().then(() => verifyProxy(proxy)).catch(() => false);
      proofs.set(proxy, proof);
      return proof;
    };
    const [useNativeLiepin, useNativeBoss, useNative51Job] = await Promise.all([
      verify("https://m.liepin.com"), verify("https://m.zhipin.com"), verify("https://jobs.51job.com"),
    ]);
    return { useNativeLiepin, useNativeBoss, useNative51Job };
  } catch { return standard; }
}

export async function configureDesktopJdBridge(privateData: string) {
  configureJobBrowserProfileRoot(resolve(privateData, "recruitment-browser"));
  configureDesktopChrome(resolve(privateData, "recruitment-browser", "chrome", "profile"));
  browserSessionManager.configure(await desktopNativeBrowserSelection());
}

export function handleDesktopJdRequest(
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
): Promise<void> {
  return jdExtractionMiddleware(req, res, next);
}

export async function stopDesktopJdBrowser(): Promise<void> {
  const closed = await Promise.allSettled([browserSessionManager.stopBrowser("owned-only"), stopDesktopChrome()]);
  if (closed.some(result => result.status === "rejected")) throw new Error("recruitment_browser_shutdown_failed");
}
