import type { ProjectedResume } from "@better-me/core";
import { safeHref, safeImageSrc } from "./safe-href";

export type PortfolioPlatform = "github" | "figma" | "dribbble" | "behance" | "vercel" | "docs" | "web";

export interface PortfolioShowcaseItem {
  id: string;
  url: string;
  hostname: string;
  displayPath: string;
  title: string;
  subtitle?: string;
  platform: PortfolioPlatform;
  source: "profile" | "experience" | "demo";
  experienceId?: string;
  techStack: string[];
  highlights: string[];
  iframeLikelyBlocked: boolean;
  isDemo?: boolean;
}

export interface PortfolioSnapshotRecord {
  dataUrl: string;
  title?: string;
  description?: string;
  themeColor?: string;
  width?: number;
  height?: number;
  capturedAt?: string;
  source: "capture" | "upload";
}

const IFRAME_BLOCKED_DOMAINS = [
  "github.com",
  "gitlab.com",
  "gitee.com",
  "dribbble.com",
  "behance.net",
  "linkedin.com",
  "notion.so",
  "notion.site",
  "x.com",
  "twitter.com",
  "medium.com",
  "zhihu.com",
  "juejin.cn",
  "bilibili.com",
  "youtube.com",
  "huggingface.co",
];

const CUSTOM_COVERS_STORAGE_KEY = "better-me:portfolio-covers:v1";
const MAX_STORED_COVERS = 12;
const MAX_COVER_DATA_URL_LENGTH = 2_400_000;

function matchesDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function classifyPortfolioPlatform(hostname: string): PortfolioPlatform {
  const host = hostname.toLowerCase();
  if (matchesDomain(host, "github.com") || matchesDomain(host, "gitlab.com") || matchesDomain(host, "gitee.com")) {
    return "github";
  }
  if (matchesDomain(host, "figma.com")) return "figma";
  if (matchesDomain(host, "dribbble.com")) return "dribbble";
  if (matchesDomain(host, "behance.net")) return "behance";
  if (
    matchesDomain(host, "vercel.app") ||
    matchesDomain(host, "netlify.app") ||
    matchesDomain(host, "pages.dev") ||
    matchesDomain(host, "github.io")
  ) {
    return "vercel";
  }
  if (
    matchesDomain(host, "notion.so") ||
    matchesDomain(host, "notion.site") ||
    matchesDomain(host, "medium.com") ||
    matchesDomain(host, "juejin.cn") ||
    matchesDomain(host, "zhihu.com") ||
    matchesDomain(host, "docs.rs") ||
    host.startsWith("docs.")
  ) {
    return "docs";
  }
  return "web";
}

export function isIframeLikelyBlocked(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return IFRAME_BLOCKED_DOMAINS.some((domain) => matchesDomain(host, domain));
}

function normalizeUrlKey(rawHref: string): string {
  try {
    const parsed = new URL(rawHref);
    parsed.hash = "";
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return rawHref.trim().toLowerCase();
  }
}

function buildDisplayPath(parsed: URL): string {
  const path = `${parsed.pathname}${parsed.search}`.replace(/\/+$/, "");
  if (!path || path === "/") return "";
  return path.length > 42 ? `${path.slice(0, 39)}…` : path;
}

export function platformLabel(platform: PortfolioPlatform, locale: "zh" | "en"): string {
  switch (platform) {
    case "github":
      return "GitHub";
    case "figma":
      return "Figma";
    case "dribbble":
      return "Dribbble";
    case "behance":
      return "Behance";
    case "vercel":
      return locale === "en" ? "Live Deploy" : "在线部署";
    case "docs":
      return locale === "en" ? "Case Study" : "技术专栏";
    default:
      return locale === "en" ? "Live Site" : "作品网站";
  }
}

export function extractPortfolioShowcaseItems(resume: ProjectedResume): PortfolioShowcaseItem[] {
  const byKey = new Map<string, PortfolioShowcaseItem>();

  const upsert = (candidate: PortfolioShowcaseItem) => {
    const key = normalizeUrlKey(candidate.url);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, candidate);
      return;
    }
    byKey.set(key, {
      ...existing,
      title: existing.source === "profile" && candidate.source === "experience" ? candidate.title : existing.title,
      subtitle: existing.subtitle || candidate.subtitle,
      experienceId: existing.experienceId || candidate.experienceId,
      techStack: existing.techStack.length >= candidate.techStack.length ? existing.techStack : candidate.techStack,
      highlights: existing.highlights.length >= candidate.highlights.length ? existing.highlights : candidate.highlights,
    });
  };

  for (const [index, link] of resume.profile.links.entries()) {
    const safeUrl = safeHref(link.url, { allowMailtoTel: false });
    if (!safeUrl) continue;
    const parsed = new URL(safeUrl);
    const platform = classifyPortfolioPlatform(parsed.hostname);
    const cleanLabel = link.label.trim();
    upsert({
      id: `profile-link-${index}`,
      url: safeUrl,
      hostname: parsed.hostname,
      displayPath: buildDisplayPath(parsed),
      title: cleanLabel && cleanLabel !== safeUrl ? cleanLabel : parsed.hostname,
      platform,
      source: "profile",
      techStack: [],
      highlights: [],
      iframeLikelyBlocked: isIframeLikelyBlocked(parsed.hostname),
    });
  }

  for (const exp of resume.experiences) {
    if (!exp.url) continue;
    const safeUrl = safeHref(exp.url, { allowMailtoTel: false });
    if (!safeUrl) continue;
    const parsed = new URL(safeUrl);
    const platform = classifyPortfolioPlatform(parsed.hostname);
    const subtitleParts = [exp.org, exp.title].filter(Boolean);
    const highlights = exp.claims
      .map((claim) => claim.text.trim())
      .filter((text) => text.length > 0 && text.length <= 160)
      .slice(0, 2);
    upsert({
      id: `exp-link-${exp.id}`,
      url: safeUrl,
      hostname: parsed.hostname,
      displayPath: buildDisplayPath(parsed),
      title: exp.projectName?.trim() || exp.org.trim() || parsed.hostname,
      subtitle: subtitleParts.join(" · ") || undefined,
      platform,
      source: "experience",
      experienceId: exp.id,
      techStack: exp.techStack.slice(0, 6),
      highlights,
      iframeLikelyBlocked: isIframeLikelyBlocked(parsed.hostname),
    });
  }

  return [...byKey.values()];
}

export function getDemoShowcaseItems(locale: "zh" | "en"): PortfolioShowcaseItem[] {
  const isEn = locale === "en";
  return [
    {
      id: "demo-github",
      url: "https://github.com/vercel/next.js",
      hostname: "github.com",
      displayPath: "/your-name/robotics-rcs-core",
      title: isEn ? "Sample · Open-Source Architecture Repo" : "示例 · 开源核心架构仓库",
      subtitle: isEn ? "Demo preview only · Not saved to resume" : "仅作展台效果演示 · 不会写入简历事实",
      platform: "github",
      source: "demo",
      techStack: ["C# / .NET", "ABP vNext", "Modbus TCP", "React"],
      highlights: isEn
        ? ["Click 2× HD Snapshot to capture real URLs from your resume.", "Supports Retina 2880×1800 lightbox zoom inspection."]
        : ["添加真实链接后可一键采集 2880×1800 Retina 2× 超高清快照。", "支持全屏灯箱 100% / 150% / 200% 无损放大审阅。"],
      iframeLikelyBlocked: true,
      isDemo: true,
    },
    {
      id: "demo-web",
      url: "https://linear.app",
      hostname: "linear.app",
      displayPath: "/showcase",
      title: isEn ? "Sample · Interactive Product Website" : "示例 · 交互式产品官网 / 作品集",
      subtitle: isEn ? "Demo preview only · Not saved to resume" : "仅作展台效果演示 · 不会写入简历事实",
      platform: "vercel",
      source: "demo",
      techStack: ["TypeScript", "Three.js", "WebGL", "Design System"],
      highlights: isEn
        ? ["Switch between 2× HD Capture, Live Iframe, or 4K local cover upload.", "Device frame switcher: Desktop 1440 / Tablet 1024 / Mobile 390."]
        : ["支持「2× 超高清快照 / 实时交互网页 / 本地 4K 封面上传」三档切换。", "内置桌面 1440 / 平板 1024 / 移动 390 多视口切换。"],
      iframeLikelyBlocked: false,
      isDemo: true,
    },
  ];
}

export function loadCustomPortfolioCovers(): Record<string, PortfolioSnapshotRecord> {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(CUSTOM_COVERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const valid: Record<string, PortfolioSnapshotRecord> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const rec = value as Partial<PortfolioSnapshotRecord>;
      const safeData = safeImageSrc(rec.dataUrl);
      if (!safeData || !safeData.startsWith("data:image/")) continue;
      valid[key] = {
        dataUrl: safeData,
        title: typeof rec.title === "string" ? rec.title.slice(0, 140) : undefined,
        description: typeof rec.description === "string" ? rec.description.slice(0, 260) : undefined,
        width: typeof rec.width === "number" ? rec.width : undefined,
        height: typeof rec.height === "number" ? rec.height : undefined,
        capturedAt: typeof rec.capturedAt === "string" ? rec.capturedAt : undefined,
        source: rec.source === "capture" ? "capture" : "upload",
      };
    }
    return valid;
  } catch {
    return {};
  }
}

export function persistCustomPortfolioCover(url: string, record: PortfolioSnapshotRecord): boolean {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return false;
  const safeData = safeImageSrc(record.dataUrl);
  if (!safeData || !safeData.startsWith("data:image/")) return false;
  if (safeData.length > MAX_COVER_DATA_URL_LENGTH) return false;
  try {
    const current = loadCustomPortfolioCovers();
    const key = normalizeUrlKey(url);
    delete current[key];
    current[key] = { ...record, dataUrl: safeData };
    const entries = Object.entries(current);
    const trimmed =
      entries.length > MAX_STORED_COVERS
        ? Object.fromEntries(entries.slice(entries.length - MAX_STORED_COVERS))
        : current;
    window.localStorage.setItem(CUSTOM_COVERS_STORAGE_KEY, JSON.stringify(trimmed));
    return true;
  } catch {
    return false;
  }
}

export function removeCustomPortfolioCover(url: string): void {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return;
  try {
    const current = loadCustomPortfolioCovers();
    const key = normalizeUrlKey(url);
    if (!(key in current)) return;
    delete current[key];
    window.localStorage.setItem(CUSTOM_COVERS_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
}

export function getSnapshotForUrl(
  snapshots: Record<string, PortfolioSnapshotRecord>,
  url: string,
): PortfolioSnapshotRecord | undefined {
  return snapshots[normalizeUrlKey(url)] ?? snapshots[url];
}

export function portfolioSnapshotKey(url: string): string {
  return normalizeUrlKey(url);
}

/**
 * Downscales oversized local screenshots only if wider than 2560px so uploads stay
 * ultra-HD Retina sharp while fitting comfortably inside browser storage.
 */
export async function readUploadedCoverAsDataUrl(file: File): Promise<{ dataUrl: string; width: number; height: number }> {
  const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
  if (!allowedTypes.has(file.type)) {
    throw new Error("仅支持 PNG、JPG 或 WebP 高清截图。");
  }
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("读取图片失败。")));
    reader.onerror = () => reject(new Error("读取图片失败。"));
    reader.readAsDataURL(file);
  });

  if (typeof Image === "undefined" || typeof document === "undefined") {
    return { dataUrl: rawDataUrl, width: 0, height: 0 };
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("图片解码失败。"));
    el.src = rawDataUrl;
  });

  const maxW = 2560;
  if (img.naturalWidth <= maxW && rawDataUrl.length <= MAX_COVER_DATA_URL_LENGTH) {
    return { dataUrl: rawDataUrl, width: img.naturalWidth, height: img.naturalHeight };
  }

  const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { dataUrl: rawDataUrl, width: img.naturalWidth, height: img.naturalHeight };
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, width, height);
  const webp = canvas.toDataURL("image/webp", 0.92);
  const chosen = webp.length <= MAX_COVER_DATA_URL_LENGTH ? webp : canvas.toDataURL("image/jpeg", 0.9);
  return { dataUrl: chosen, width, height };
}
