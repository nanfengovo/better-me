import { createHash } from "node:crypto";
import type { BrowserWindow, Rectangle, Session, WebContentsView, WebContentsViewConstructorOptions } from "electron";
import { normalizeProxyUrl } from "../../../web/src/lib/network-settings.js";
import { VERIFICATION_HOSTS_51JOB } from "../../../web/src/lib/jd-verification-network.js";

const PLATFORM_DOMAINS = {
  "51JOB": "51job.com",
  BOSS直聘: "zhipin.com",
  猎聘: "liepin.com",
  智联招聘: "zhaopin.com",
} as const;
type Platform = keyof typeof PLATFORM_DOMAINS;

const PUBLIC_ASSETS: Record<Platform, readonly string[]> = {
  "51JOB": [
    "js.51jobcdn.com", "img01.51jobcdn.com", "img04.51jobcdn.com", "img06.51jobcdn.com",
    "fecdn.51jobcdn.com", "fccdn.51jobcdn.com", "o.alicdn.com", "img.alicdn.com",
    "g.alicdn.com", "x.alicdn.com",
  ],
  BOSS直聘: ["img.bosszhipin.com", "static.zhipin.com"],
  猎聘: ["concat.lietou-static.com", "image0.lietou-static.com"],
  智联招聘: ["fe.zhaopin.com"],
};
const SECURITY_HOSTS: Record<Platform, readonly string[]> = {
  "51JOB": VERIFICATION_HOSTS_51JOB,
  BOSS直聘: ["api.geetest.com", "api.geevisit.com", "static.geetest.com", "monitor.geetest.com", "static.geevisit.com"],
  猎聘: ["turing.captcha.qcloud.com", "turing.captcha.gtimg.com"],
  智联招聘: [],
};
const PUBLIC_ASSET_SETS: Record<Platform, ReadonlySet<string>> = {
  "51JOB": new Set(PUBLIC_ASSETS["51JOB"]),
  BOSS直聘: new Set(PUBLIC_ASSETS.BOSS直聘),
  猎聘: new Set(PUBLIC_ASSETS.猎聘),
  智联招聘: new Set(PUBLIC_ASSETS.智联招聘),
};
const SECURITY_HOST_SETS: Record<Platform, ReadonlySet<string>> = {
  "51JOB": new Set(SECURITY_HOSTS["51JOB"]),
  BOSS直聘: new Set(SECURITY_HOSTS.BOSS直聘),
  猎聘: new Set(SECURITY_HOSTS.猎聘),
  智联招聘: new Set(SECURITY_HOSTS.智联招聘),
};
const MAX_PAGES = 16;
const MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024;

type PageState = "loading" | "ready" | "blocked" | "failed";
type PageGate = "login_required" | "verification_required";
type Partition = { browserSession: Session; proxy?: string | null; pendingProxy?: Promise<void>; disconnecting: boolean };
type Page = {
  id: string;
  initialUrl: string;
  searchPage: boolean;
  platform: Platform;
  partition: Partition;
  view: WebContentsView;
  interactive: boolean;
  state: PageState;
  generation: number;
  httpStatus?: number;
  blockedUrl?: string;
};
type ElectronFactory = {
  fromPartition: (partition: string) => Session;
  createView: (options: WebContentsViewConstructorOptions) => WebContentsView;
};

function productionFactory(): ElectronFactory {
  // The Electron-only dependency is deferred so the injected host can run under Node tests.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const electron = require("electron") as typeof import("electron");
  return { fromPartition: partition => electron.session.fromPartition(partition), createView: options => new electron.WebContentsView(options) };
}

function httpsUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 4096) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && (!url.port || url.port === "443")) return url;
  } catch { /* Invalid destinations are denied. */ }
}

function platformUrl(platform: Platform, url: URL): boolean {
  const domain = PLATFORM_DOMAINS[platform];
  return url.hostname === domain || url.hostname.endsWith(`.${domain}`);
}

function wechatUrl(url: URL): boolean {
  return (url.hostname === "open.weixin.qq.com" && /^\/connect\/(?:qrconnect|qrcode|l\/qrconnect)(?:\/|$)/.test(url.pathname))
    || (url.hostname === "lp.open.weixin.qq.com" && url.pathname === "/connect/l/qrconnect");
}

function gateFor(platform: Platform, url: URL): PageGate | undefined {
  if (platform === "BOSS直聘" && ["m.zhipin.com", "www.zhipin.com"].includes(url.hostname)) {
    if (["/web/passport/zp/security.html", "/web/common/security-check.html"].includes(url.pathname)) return "verification_required";
    if (["/web/user", "/web/user/"].includes(url.pathname)) return "login_required";
  }
  if (platform === "猎聘") {
    if (url.hostname === "safe.liepin.com" && url.pathname === "/page/liepin/captchaPage_ip_PC") return "verification_required";
    if ((url.hostname === "passport.liepin.com" && url.pathname === "/account/v1/toLogin")
      || (url.hostname === "wow.liepin.com" && url.pathname === "/t1012695/4410f519.html")) return "login_required";
  }
  if (platform === "51JOB" && url.hostname === "login.51job.com") return "login_required";
  if (platform === "智联招聘" && url.hostname === "passport.zhaopin.com") return "login_required";
  if (wechatUrl(url)) return "login_required";
}

function nativeNavigation(platform: Platform, value: unknown, interactive: boolean, mainFrame: boolean): boolean {
  if (!mainFrame && value === "about:blank") return true;
  const url = httpsUrl(value);
  return Boolean(url && (platformUrl(platform, url)
    || (!mainFrame && SECURITY_HOST_SETS[platform].has(url.hostname))
    || ((!mainFrame || interactive) && wechatUrl(url))));
}

function safeBlockedUrl(value: unknown): string | undefined {
  const url = httpsUrl(value);
  return url ? url.origin + url.pathname : undefined;
}

function requestedBounds(value: unknown): Rectangle | undefined {
  if (!value || typeof value !== "object") return;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number"
    || ![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return;
  return { x, y, width, height };
}

function getPartitionKey(owner: unknown, platform: unknown): { key: string; platform: Platform } {
  if (typeof owner !== "string" || !owner.length || owner.length > 1024
    || typeof platform !== "string" || !Object.hasOwn(PLATFORM_DOMAINS, platform)) throw new Error("招聘会话归属无效。");
  const hash = createHash("sha256").update(JSON.stringify([owner, platform])).digest("hex");
  return { key: `persist:betterme-recruitment-${hash}`, platform: platform as Platform };
}

export function createRecruitmentBrowserHost(options: { getWindow: () => BrowserWindow | null | undefined; electron?: ElectronFactory }) {
  const pages = new Map<string, Page>();
  const pagesByWebContentsId = new Map<number, Page>();
  const partitions = new Map<string, Partition>();
  let shown: { page: Page; window: BrowserWindow; bounds?: Rectangle } | undefined;

  function place() {
    if (!shown || shown.window.isDestroyed()) return;
    const { width, height } = shown.window.getContentBounds();
    const baselineWidth = Math.min(width - 32, Math.max(660, Math.floor(width * 0.52)));
    const requested = shown.bounds ?? { x: width - baselineWidth - 16, y: 100, width: baselineWidth, height: height - 116 };
    const x = Math.round(Math.max(0, Math.min(width - 1, requested.x)));
    const y = Math.round(Math.max(0, Math.min(height - 1, requested.y)));
    shown.page.view.setBounds({
      x, y, width: Math.round(Math.max(1, Math.min(width - x, requested.width))),
      height: Math.round(Math.max(1, Math.min(height - y, requested.height))),
    });
  }

  function hide(id?: string) {
    if (!shown || (id !== undefined && shown.page.id !== id)) return;
    const { page, window } = shown;
    shown = undefined;
    window.removeListener("resize", place);
    window.removeListener("closed", hideOnWindowClose);
    if (!window.isDestroyed()) window.contentView.removeChildView(page.view);
    if (!page.view.webContents.isDestroyed()) {
      page.view.webContents.setBackgroundThrottling?.(true);
    }
    return page;
  }

  async function flushPartition(partition: Partition) {
    partition.browserSession.flushStorageData();
    await partition.browserSession.cookies.flushStore();
  }

  function hideAndFlush(id?: string) {
    const page = hide(id);
    return page ? flushPartition(page.partition) : Promise.resolve();
  }

  function hideOnWindowClose() { void hideAndFlush().catch(() => {}); }

  function closePage(page: Page) {
    hide(page.id);
    pages.delete(page.id);
    if (pagesByWebContentsId.get(page.view.webContents.id) === page) pagesByWebContentsId.delete(page.view.webContents.id);
    if (!page.view.webContents.isDestroyed()) page.view.webContents.close({ waitForBeforeUnload: false });
  }

  async function closeAll() {
    for (const page of pages.values()) closePage(page);
    await Promise.all([...partitions.values()].map(flushPartition));
  }

  function loadPage(page: Page, url: string) {
    const contents = page.view.webContents;
    page.state = "loading";
    page.generation++;
    page.blockedUrl = undefined;
    page.httpStatus = undefined;
    void contents.loadURL(url).catch(() => {
      if (pages.get(page.id) === page && page.state === "loading" && !contents.isLoadingMainFrame()) page.state = "failed";
    });
  }

  function getPartition(key: string, platform: Platform): Partition {
    const existing = partitions.get(key);
    if (existing) return existing;
    const browserSession = (options.electron ?? productionFactory()).fromPartition(key);
    const partition = { browserSession, disconnecting: false };
    partitions.set(key, partition);
    browserSession.setPermissionCheckHandler(() => false);
    browserSession.setPermissionRequestHandler((_source, _permission, respond) => respond(false));
    browserSession.on("will-download", event => event.preventDefault());
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      const page = details.webContentsId !== undefined ? pagesByWebContentsId.get(details.webContentsId) : undefined;
      if (details.resourceType === "mainFrame" || details.resourceType === "subFrame") {
        const mainFrame = details.resourceType === "mainFrame";
        const allowed = nativeNavigation(platform, details.url, Boolean(page?.interactive || (page && shown?.page === page)), mainFrame);
        if (!allowed && mainFrame && page) {
          page.state = "blocked";
          page.blockedUrl = safeBlockedUrl(details.url);
        }
        callback({ cancel: !allowed });
        return;
      }
      const url = httpsUrl(details.url);
      const localImage = details.resourceType === "image" && details.url.startsWith("data:image/");
      const allowed = localImage || Boolean(url && (platformUrl(platform, url) || PUBLIC_ASSET_SETS[platform].has(url.hostname)
        || SECURITY_HOST_SETS[platform].has(url.hostname) || wechatUrl(url) || url.hostname === "res.wx.qq.com"));
      callback({ cancel: !allowed });
    });
    return partition;
  }

  function getPage(id: unknown): Page {
    if (typeof id !== "string") throw new Error("招聘页面标识无效。");
    const page = pages.get(id);
    if (!page || page.view.webContents.isDestroyed()) throw new Error("招聘页面已关闭。");
    return page;
  }

  function describe(page: Page) {
    const contents = page.view.webContents;
    const current = httpsUrl(contents.getURL());
    const trusted = current && (platformUrl(page.platform, current) || wechatUrl(current)) ? current : undefined;
    const gate = trusted ? gateFor(page.platform, trusted) : undefined;
    const loading = page.state === "loading" || (page.state === "ready" && contents.isLoadingMainFrame());
    return {
      url: trusted ? gate ? trusted.origin + trusted.pathname : trusted.href : "",
      title: trusted && !gate ? contents.getTitle().slice(0, 300) : "",
      loading,
      state: loading ? "loading" as const : page.state,
      ...(page.blockedUrl ? { blockedUrl: page.blockedUrl } : {}),
      ...(page.httpStatus !== undefined ? { httpStatus: page.httpStatus } : {}),
      ...(gate ? { gate } : {}),
    };
  }

  async function open(input: Record<string, unknown>) {
    const id = input.id;
    const { key, platform } = getPartitionKey(input.owner, input.platform);
    const destination = httpsUrl(input.url);
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{16,200}$/.test(id) || !destination || !platformUrl(platform, destination)) {
      throw new Error("招聘页面地址无效。");
    }
    if (pages.has(id) || pages.size >= MAX_PAGES) throw new Error("已有招聘页面正在使用，请先关闭不用的页面。");
    const partition = getPartition(key, platform);
    if (partition.disconnecting) throw new Error("当前平台正在断开连接。");
    if (input.proxyUrl !== undefined && input.proxyUrl !== null && typeof input.proxyUrl !== "string") throw new Error("代理地址无效。");
    const proxy = typeof input.proxyUrl === "string" ? normalizeProxyUrl(input.proxyUrl) : input.proxyUrl as null | undefined;
    const view = (options.electron ?? productionFactory()).createView({
      webPreferences: { session: partition.browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
    });
    // An unattached page still needs a desktop viewport for responsive search results.
    view.setBounds({ x: 0, y: 0, width: 1280, height: 900 });
    const page: Page = {
      id, initialUrl: destination.href, searchPage: input.searchPage === true, platform, partition, view,
      interactive: input.interactive === true, state: "loading", generation: 0,
    };
    pages.set(id, page);
    const contents = view.webContents;
    pagesByWebContentsId.set(contents.id, page);
    contents.setAudioMuted(true);
    contents.setBackgroundThrottling?.(true);
    contents.once("destroyed", () => {
      if (pages.get(id) === page) { hide(id); pages.delete(id); }
      if (pagesByWebContentsId.get(contents.id) === page) pagesByWebContentsId.delete(contents.id);
    });
    contents.on("will-attach-webview", event => event.preventDefault());
    contents.on("before-input-event", (event, input) => {
      if (shown?.page === page && input.type === "keyDown" && input.key === "Escape") {
        event.preventDefault();
        void hideAndFlush(id).catch(() => {});
      }
    });
    const rejectNavigation = (event: { preventDefault(): void; url: string; isMainFrame: boolean }) => {
      if (nativeNavigation(platform, event.url, page.interactive || shown?.page === page, event.isMainFrame)) return;
      event.preventDefault();
      if (event.isMainFrame) { page.state = "blocked"; page.blockedUrl = safeBlockedUrl(event.url); }
    };
    contents.on("will-frame-navigate", rejectNavigation);
    contents.on("will-redirect", rejectNavigation);
    contents.on("did-start-navigation", event => {
      if (!event.isMainFrame) return;
      page.generation++;
      if (!event.isSameDocument) {
        page.state = "loading";
        page.blockedUrl = undefined;
        page.httpStatus = undefined;
      }
    });
    contents.on("did-navigate", (_event, url, status) => {
      if (!nativeNavigation(platform, url, page.interactive || shown?.page === page, true)) return;
      page.state = "ready";
      page.blockedUrl = undefined;
      page.httpStatus = status >= 100 && status <= 599 ? status : undefined;
    });
    contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3 && page.state !== "blocked") page.state = "failed";
    });
    contents.on("render-process-gone", () => { page.state = "failed"; page.generation++; });
    contents.setWindowOpenHandler(({ url }) => {
      if (shown?.page === page && nativeNavigation(platform, url, true, true)) {
        queueMicrotask(() => {
          if (shown?.page === page && !contents.isDestroyed()) loadPage(page, url);
        });
      }
      return { action: "deny" };
    });
    try {
      if (partition.pendingProxy) await partition.pendingProxy;
      if (proxy !== undefined && proxy !== partition.proxy) {
        if ([...pages.values()].some(candidate => candidate !== page && candidate.partition === partition)) {
          throw new Error("网络设置已变化，请先关闭此平台的其他招聘页面。");
        }
        const configure = proxy
          ? partition.browserSession.setProxy({ mode: "fixed_servers", proxyRules: proxy, proxyBypassRules: "<-loopback>" })
          : partition.browserSession.setProxy({ mode: "direct" });
        partition.pendingProxy = configure;
        try { await configure; partition.proxy = proxy; }
        finally { if (partition.pendingProxy === configure) partition.pendingProxy = undefined; }
      }
      if (pages.get(id) !== page || partition.disconnecting) throw new Error("招聘页面已关闭。");
      loadPage(page, page.initialUrl);
      return describe(page);
    } catch (error) {
      if (pages.get(id) === page) closePage(page);
      throw error;
    }
  }

  async function snapshot(page: Page, script: unknown) {
    if (typeof script !== "string" || script.length > 128_000 || !script.length) throw new Error("招聘页面读取脚本无效。");
    const before = describe(page);
    if (before.state !== "ready" || before.gate || !before.url) return before;
    const generation = page.generation;
    let result: unknown;
    try {
      // Only the owned runtime sends this script, using its fixed visible-page readers.
      result = await page.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: script }]);
    } catch {
      return pages.get(page.id) === page && !page.view.webContents.isDestroyed()
        ? describe(page) : { url: "", title: "", loading: false as const, state: "failed" as const };
    }
    if (getPage(page.id) !== page) throw new Error("招聘页面已关闭。");
    const after = describe(page);
    if (generation !== page.generation || before.url !== after.url || after.state !== "ready") return { ...after, loading: true, state: "loading" as const };
    if (Buffer.byteLength(JSON.stringify(result) ?? "") > MAX_SNAPSHOT_BYTES) throw new Error("招聘页面内容超过读取上限。");
    return { ...after, snapshot: result };
  }

  async function disconnect(input: Record<string, unknown>) {
    const { key, platform } = getPartitionKey(input.owner, input.platform);
    const partition = getPartition(key, platform);
    if (partition.disconnecting) throw new Error("当前平台正在断开连接。");
    partition.disconnecting = true;
    try {
      for (const page of pages.values()) if (page.partition === partition) closePage(page);
      await partition.pendingProxy;
      await partition.browserSession.closeAllConnections();
      await partition.browserSession.clearData();
      await flushPartition(partition);
    } finally { partition.disconnecting = false; }
  }

  return {
    closeAll,
    async dispatch(message: unknown): Promise<unknown> {
      if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error("招聘浏览器请求无效。");
      const input = message as Record<string, unknown>;
      switch (input.op) {
        case "open": return open(input);
        case "snapshot": return snapshot(getPage(input.id), input.script);
        case "restore-search": {
          const page = getPage(input.id);
          if (!page.searchPage || page.partition.disconnecting || describe(page).gate === "verification_required") throw new Error("当前招聘页面不能恢复搜索。");
          loadPage(page, page.initialUrl);
          break;
        }
        case "show": {
          const page = getPage(input.id);
          const window = options.getWindow();
          if (!window || window.isDestroyed()) throw new Error("BetterMe 主窗口当前不可用。");
          const bounds = requestedBounds(input.bounds);
          if (shown?.page === page && shown.window === window) {
            shown.bounds = bounds;
            place();
            break;
          }
          void hideAndFlush().catch(() => {});
          shown = { page, window, bounds };
          page.view.webContents.setBackgroundThrottling?.(false);
          window.contentView.addChildView(page.view);
          window.on("resize", place);
          window.on("closed", hideOnWindowClose);
          place();
          page.view.webContents.focus();
          break;
        }
        case "resize": {
          const bounds = requestedBounds(input.bounds);
          if (shown && shown.page.id === input.id && bounds) {
            shown.bounds = bounds;
            place();
          }
          break;
        }
        case "hide": {
          if (input.id !== undefined && typeof input.id !== "string") throw new Error("招聘页面标识无效。");
          await hideAndFlush(input.id);
          break;
        }
        case "close": {
          if (typeof input.id !== "string") throw new Error("招聘页面标识无效。");
          const page = pages.get(input.id);
          if (page) {
            closePage(page);
            await flushPartition(page.partition);
          }
          break;
        }
        case "close-all":
          await closeAll();
          break;
        case "disconnect": await disconnect(input); break;
        default: throw new Error("招聘浏览器操作无效。");
      }
      return { ok: true };
    },
  };
}
