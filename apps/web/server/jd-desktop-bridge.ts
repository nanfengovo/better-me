import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { configureJobBrowserProfileRoot } from "./jd-browser";
import { browserSessionManager } from "./jd-browser-session";
import { jdExtractionMiddleware } from "./jd-extractor";
import { configureDesktopChrome, stopDesktopChrome } from "./jd-real-chrome-launcher";
import { getNetworkOperation } from "./network-proxy";
import { verifyManagedDomesticBrowserProxy } from "./jd-managed-browser-proxy";
import { createEmbeddedJobSessionBackend, embeddedRecruitmentProviders, type EmbeddedRecruitmentRequest } from "./jd-embedded-session";
import { embeddedAccountMiddleware } from "./jd-embedded-accounts-api";
import { createEmbeddedBatchSearch } from "./jd-embedded-batch";
import { jobSearchMiddleware } from "./jd-search-api";
import { isLocalBridgeTransfer } from "./local-bridge";

type EmbeddedDesktopConfig = { request: EmbeddedRecruitmentRequest; windowToken: string };
let embedded: {
  windowToken: Buffer;
  reader: ReturnType<typeof createEmbeddedJobSessionBackend>;
  batch: ReturnType<typeof createEmbeddedBatchSearch>;
} | undefined;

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

export async function configureDesktopJdBridge(privateData: string, config?: EmbeddedDesktopConfig) {
  configureJobBrowserProfileRoot(resolve(privateData, "recruitment-browser"));
  configureDesktopChrome(resolve(privateData, "recruitment-browser", "chrome", "profile"));
  if (!config) {
    browserSessionManager.configure(await desktopNativeBrowserSelection());
    return;
  }
  const reader = createEmbeddedJobSessionBackend(config.request, { stateDirectory: privateData });
  browserSessionManager.configure({ useNativeLiepin: false, useNativeBoss: false, useNative51Job: false, embedded: reader });
  embedded = { windowToken: Buffer.from(config.windowToken), reader, batch: createEmbeddedBatchSearch(reader) };
}

export async function handleDesktopJdRequest(
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
): Promise<void> {
  if (!embedded) return jdExtractionMiddleware(req, res, next);
  const runtime = embedded;
  const pathname = req.url?.split("?")[0] ?? "";
  // S5: Default-deny ALL /api/jd/* routes unless carrying the verified desktop window token
  // (or an explicitly paired cross-origin transfer authenticated by local-bridge's one-use grant token).
  if (pathname === "/api/jd" || pathname.startsWith("/api/jd/")) {
    const supplied = req.headers["x-betterme-recruitment-window"];
    const suppliedBytes = typeof supplied === "string" && supplied.length === runtime.windowToken.length
      ? Buffer.from(supplied) : undefined;
    const hasWindowToken = Boolean(
      suppliedBytes && suppliedBytes.length === runtime.windowToken.length && timingSafeEqual(suppliedBytes, runtime.windowToken),
    );
    if (!hasWindowToken && !isLocalBridgeTransfer(req)) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ error: "请在 BetterMe 桌面窗口打开招聘账号与采集。" }));
      return;
    }
  }
  if (pathname === "/api/jd/embedded-accounts") return embeddedAccountMiddleware(req, res, runtime.reader.account);
  if (pathname === "/api/jd/search-session") {
    return jobSearchMiddleware(req, res, browserSessionManager, {
      embedded: true, run: runtime.batch,
      async focusGate(owner) {
        for (const provider of embeddedRecruitmentProviders) {
          const account = await runtime.reader.account(owner, provider, "check");
          if (account.pending) {
            await runtime.reader.account(owner, provider, "open");
            return true;
          }
        }
        return false;
      },
    });
  }
  return jdExtractionMiddleware(req, res, next, browserSessionManager, true);
}

export async function stopDesktopJdBrowser(): Promise<void> {
  const closed = await Promise.allSettled([browserSessionManager.stopBrowser("owned-only"), stopDesktopChrome()]);
  if (closed.some(result => result.status === "rejected")) throw new Error("recruitment_browser_shutdown_failed");
}
