import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import {
  assertPublicDns,
  ControlledEgressError,
  validateControlledEgressUrl,
  type EgressDnsResolver,
} from "./controlled-egress";
import { isTrustedLocalRequest } from "./network-proxy";

export type PortfolioCaptureSuccess = {
  ok: true;
  url: string;
  finalUrl: string;
  title: string;
  description: string;
  themeColor?: string;
  imageDataUrl: string;
  width: number;
  height: number;
  capturedAt: string;
  cached: boolean;
};

export type PortfolioCaptureFailure = {
  ok: false;
  code:
    | "invalid_url"
    | "ssrf_blocked"
    | "chrome_missing"
    | "busy"
    | "timeout"
    | "anti_bot_gate"
    | "navigation_failed";
  message: string;
};

export type PortfolioCaptureResult = PortfolioCaptureSuccess | PortfolioCaptureFailure;

export interface CapturePortfolioOptions {
  forceRefresh?: boolean;
  timeoutMs?: number;
  resolveDns?: EgressDnsResolver;
  executablePath?: string | null;
}

const CAPTURE_ROUTE = "/api/portfolio-preview/capture";
const MAX_BODY_BYTES = 8 * 1024;
const MAX_CACHE_ENTRIES = 24;
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CONCURRENT = 2;
const VIEWPORT_WIDTH = 1440;
const VIEWPORT_HEIGHT = 900;
const DEVICE_SCALE = 2;
const MAX_PNG_BYTES = 900 * 1024;
const DNS_CACHE_TTL_MS = 60 * 1000;

const captureCache = new Map<string, { value: PortfolioCaptureSuccess; expiresAt: number }>();
const hostDnsCache = new Map<string, { ok: boolean; expiresAt: number }>();
let activeCaptures = 0;

export function findLocalChromeExecutable(): string | null {
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function getCachedCapture(key: string): PortfolioCaptureSuccess | null {
  const entry = captureCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    captureCache.delete(key);
    return null;
  }
  // Refresh LRU order
  captureCache.delete(key);
  captureCache.set(key, entry);
  return { ...entry.value, cached: true };
}

function setCachedCapture(key: string, value: PortfolioCaptureSuccess) {
  if (captureCache.has(key)) captureCache.delete(key);
  captureCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  while (captureCache.size > MAX_CACHE_ENTRIES) {
    const oldest = captureCache.keys().next().value;
    if (oldest === undefined) break;
    captureCache.delete(oldest);
  }
}

async function assertPublicHostCached(hostname: string, resolveDns?: EgressDnsResolver): Promise<void> {
  const key = hostname.toLowerCase();
  if (!resolveDns) {
    const cached = hostDnsCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      if (!cached.ok) {
        throw new ControlledEgressError("ssrf_blocked_private_ip", `主机 ${key} 解析到非公网地址，已被拦截。`);
      }
      return;
    }
  }
  try {
    await assertPublicDns(key, resolveDns);
    if (!resolveDns) {
      if (hostDnsCache.size >= 256) hostDnsCache.clear();
      hostDnsCache.set(key, { ok: true, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
    }
  } catch (error) {
    if (!resolveDns && error instanceof ControlledEgressError && error.code === "ssrf_blocked_private_ip") {
      if (hostDnsCache.size >= 256) hostDnsCache.clear();
      hostDnsCache.set(key, { ok: false, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
    }
    throw error;
  }
}

function mapEgressError(error: ControlledEgressError): PortfolioCaptureFailure {
  if (error.code === "unsafe_url") {
    return { ok: false, code: "invalid_url", message: error.message };
  }
  return { ok: false, code: "ssrf_blocked", message: error.message };
}

function looksLikeAntiBotInterstitial(info: {
  title: string;
  bodyText: string;
  hasChallengeWidget: boolean;
}): boolean {
  const title = info.title.trim().toLowerCase();
  const body = info.bodyText.trim().toLowerCase();
  const shortBody = body.length < 1800;
  if (
    title === "just a moment..." ||
    title.includes("attention required!") ||
    title.includes("verify you are human") ||
    title.includes("security verification") ||
    title.includes("安全验证") ||
    title.includes("人机验证")
  ) {
    return true;
  }
  if (
    shortBody &&
    info.hasChallengeWidget &&
    (body.includes("cloudflare") ||
      body.includes("verify you are human") ||
      body.includes("checking your browser") ||
      body.includes("captcha") ||
      body.includes("turnstile") ||
      body.includes("人机验证"))
  ) {
    return true;
  }
  return false;
}

export async function capturePortfolioPreview(
  rawUrl: string,
  options: CapturePortfolioOptions = {},
): Promise<PortfolioCaptureResult> {
  let validated: URL;
  try {
    validated = validateControlledEgressUrl(rawUrl, { allowHttp: true });
    await assertPublicHostCached(validated.hostname, options.resolveDns);
  } catch (error) {
    if (error instanceof ControlledEgressError) {
      return mapEgressError(error);
    }
    return { ok: false, code: "invalid_url", message: "目标链接格式无效，仅支持公网 HTTP/HTTPS 网页。" };
  }

  const normalizedUrl = validated.toString();
  if (!options.forceRefresh) {
    const cached = getCachedCapture(normalizedUrl);
    if (cached) return cached;
  }

  const executablePath = options.executablePath === undefined ? findLocalChromeExecutable() : options.executablePath;
  if (!executablePath) {
    return {
      ok: false,
      code: "chrome_missing",
      message: "未在本机默认路径检测到 Chrome/Chromium，可直接使用实时预览或上传 4K 本地封面图。",
    };
  }

  if (activeCaptures >= MAX_CONCURRENT) {
    return {
      ok: false,
      code: "busy",
      message: "当前已有 2 个超高清快照正在采集，请稍候再试。",
    };
  }

  const timeoutMs = Math.max(5000, Math.min(25000, options.timeoutMs ?? 15000));
  activeCaptures += 1;
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;

  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: [
        "--disable-dev-shm-usage",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu-sandbox",
      ],
    });
    context = await browser.newContext({
      viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
      deviceScaleFactor: DEVICE_SCALE,
      locale: "zh-CN",
      javaScriptEnabled: true,
      ignoreHTTPSErrors: false,
    });

    await context.route("**/*", async (route) => {
      const req = route.request();
      const resourceType = req.resourceType();
      if (resourceType === "media" || resourceType === "websocket" || resourceType === "eventsource") {
        await route.abort();
        return;
      }
      const reqUrl = req.url();
      if (reqUrl.startsWith("data:") || reqUrl.startsWith("blob:") || reqUrl === "about:blank") {
        await route.continue();
        return;
      }
      try {
        const parsed = validateControlledEgressUrl(reqUrl, { allowHttp: true });
        await assertPublicHostCached(parsed.hostname, options.resolveDns);
        await route.continue();
      } catch {
        await route.abort("blockedbyclient");
      }
    });

    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    await page.goto(normalizedUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    // Best-effort brief settle for fonts/hero imagery without stalling on analytics long-polls.
    await Promise.race([
      page.waitForLoadState("networkidle", { timeout: 2500 }).catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 900)),
    ]);

    const finalUrlRaw = page.url();
    const finalParsed = validateControlledEgressUrl(finalUrlRaw, { allowHttp: true });
    await assertPublicHostCached(finalParsed.hostname, options.resolveDns);

    const meta = await page.evaluate<{
      title: string;
      description: string;
      themeColor?: string;
      bodyText: string;
      hasChallengeWidget: boolean;
    }>(`(() => {
      const docTitle = document.title || "";
      const descEl =
        document.querySelector('meta[property="og:description"]') ??
        document.querySelector('meta[name="description"]');
      const themeEl = document.querySelector('meta[name="theme-color"]');
      const hasChallengeWidget = Boolean(
        document.querySelector(
          'iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .cf-turnstile, .g-recaptcha, .h-captcha, #challenge-running, #challenge-form',
        ),
      );
      const bodyText = (document.body?.innerText || "").slice(0, 2000);
      return {
        title: docTitle.trim().slice(0, 140),
        description: (descEl?.getAttribute("content") || "").trim().slice(0, 260),
        themeColor: (themeEl?.getAttribute("content") || "").trim().slice(0, 32) || undefined,
        bodyText,
        hasChallengeWidget,
      };
    })()`);

    if (looksLikeAntiBotInterstitial(meta)) {
      return {
        ok: false,
        code: "anti_bot_gate",
        message: "目标网站启用了人机验证，已自动切换为智能卡片 / 本地封面模式。",
      };
    }

    let imageDataUrl: string;
    const pngBuffer = await page.screenshot({ type: "png", fullPage: false, animations: "disabled" });
    if (pngBuffer.byteLength <= MAX_PNG_BYTES) {
      imageDataUrl = `data:image/png;base64,${pngBuffer.toString("base64")}`;
    } else {
      const jpegBuffer = await page.screenshot({
        type: "jpeg",
        quality: 92,
        fullPage: false,
        animations: "disabled",
      });
      imageDataUrl = `data:image/jpeg;base64,${jpegBuffer.toString("base64")}`;
    }

    const result: PortfolioCaptureSuccess = {
      ok: true,
      url: normalizedUrl,
      finalUrl: finalParsed.toString(),
      title: meta.title || finalParsed.hostname,
      description: meta.description,
      themeColor: meta.themeColor,
      imageDataUrl,
      width: VIEWPORT_WIDTH * DEVICE_SCALE,
      height: VIEWPORT_HEIGHT * DEVICE_SCALE,
      capturedAt: new Date().toISOString(),
      cached: false,
    };
    setCachedCapture(normalizedUrl, result);
    return result;
  } catch (error) {
    if (error instanceof ControlledEgressError) {
      return mapEgressError(error);
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/timeout/i.test(message)) {
      return { ok: false, code: "timeout", message: "网页加载超时，请改用实时预览或上传本地 4K 封面。" };
    }
    return {
      ok: false,
      code: "navigation_failed",
      message: "无法抓取该页面快照，已保留智能卡片与外部直达链接。",
    };
  } finally {
    activeCaptures = Math.max(0, activeCaptures - 1);
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error("body_too_large");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks, total).toString("utf8");
  return raw.trim() ? JSON.parse(raw) : {};
}

export function portfolioPreviewPlugin(): Plugin {
  return {
    name: "better-me:portfolio-preview",
    configureServer(server) {
      server.middlewares.use(CAPTURE_ROUTE, (req, res, next) => {
        if (req.method !== "POST") {
          sendJson(res, 405, { ok: false, code: "invalid_url", message: "Method not allowed." });
          return;
        }
        if (!isTrustedLocalRequest(req)) {
          sendJson(res, 403, { ok: false, code: "ssrf_blocked", message: "仅允许本机可信工作台发起快照采集。" });
          return;
        }
        void (async () => {
          try {
            const body = (await readJsonBody(req, MAX_BODY_BYTES)) as { url?: unknown; forceRefresh?: unknown };
            if (!body || typeof body.url !== "string" || !body.url.trim()) {
              sendJson(res, 400, { ok: false, code: "invalid_url", message: "请提供有效的作品集链接。" });
              return;
            }
            const result = await capturePortfolioPreview(body.url, {
              forceRefresh: body.forceRefresh === true,
            });
            const status = result.ok
              ? 200
              : result.code === "busy"
                ? 429
                : result.code === "ssrf_blocked"
                  ? 403
                  : result.code === "invalid_url"
                    ? 400
                    : 502;
            sendJson(res, status, result);
          } catch (error) {
            if (error instanceof Error && error.message === "body_too_large") {
              sendJson(res, 413, { ok: false, code: "invalid_url", message: "请求体过大。" });
              return;
            }
            sendJson(res, 400, { ok: false, code: "invalid_url", message: "无效的 JSON 请求。" });
          }
        })().catch(() => next());
      });
    },
  };
}
