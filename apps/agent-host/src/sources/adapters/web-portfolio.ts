import { randomUUID } from "node:crypto";
import { SaxesParser } from "saxes";
import type {
  RemoteGrantRequest,
  SourceInspectRequest,
  SourceInspectResult,
  SourceKind,
  SourceProvider,
  UnderstandingGrant,
} from "@better-me/agent-contracts";
import { normalizeOriginPort, RemoteSourceError } from "../errors.js";
import {
  decodeAndScreenUtf8,
  normalizeVirtualPath,
  searchTextLines,
  type AdapterContext,
  type RemoteReadPayload,
  type RemoteSearchResult,
  type RemoteSourceAdapter,
} from "./types.js";

/**
 * Tier C platforms gated by mandatory login walls or anti-bot/CAPTCHA challenges.
 * BetterMe NEVER bypasses CAPTCHAs, solves anti-bot challenges, or extracts browser
 * cookies; instead we fail closed honestly and guide export/local authorization.
 */
const RESTRICTED_PLATFORMS: ReadonlyArray<{ hostPattern: RegExp; name: string }> = [
  { hostPattern: /(?:^|\.)zhihu\.com$/i, name: "知乎" },
  { hostPattern: /(?:^|\.)mp\.weixin\.qq\.com$/i, name: "微信公众号" },
  { hostPattern: /(?:^|\.)xiaohongshu\.com$/i, name: "小红书" },
  { hostPattern: /(?:^|\.)linkedin\.com$/i, name: "LinkedIn" },
  { hostPattern: /(?:^|\.)maimai\.cn$/i, name: "脉脉" },
  { hostPattern: /(?:^|\.)(?:x|twitter)\.com$/i, name: "X / Twitter" },
];

export function matchRestrictedPlatform(hostname: string): string | undefined {
  return RESTRICTED_PLATFORMS.find(item => item.hostPattern.test(hostname))?.name;
}

function parseRssOrAtomFeed(xml: string): { title: string; items: Array<{ title: string; link?: string; summary: string }> } {
  const parser = new SaxesParser();
  let feedTitle = "";
  let inItem = false;
  let buf = "";
  let curTitle = "";
  let curLink = "";
  let curSummary = "";
  const items: Array<{ title: string; link?: string; summary: string }> = [];

  parser.on("opentag", tag => {
    const name = tag.name.toLowerCase();
    if (name === "item" || name === "entry") {
      inItem = true;
      curTitle = "";
      curLink = "";
      curSummary = "";
    } else if (inItem && name === "link") {
      const href = (tag.attributes as Record<string, string | undefined>)["href"];
      if (href) curLink = href;
    }
    buf = "";
  });
  parser.on("text", text => { buf += text; });
  parser.on("closetag", tag => {
    const name = tag.name.toLowerCase();
    const val = buf.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (!inItem) {
      if (name === "title" && !feedTitle && val) feedTitle = val;
    } else {
      if (name === "title" && val) curTitle = val;
      else if (name === "link" && !curLink && val) curLink = val;
      else if ((name === "description" || name === "summary" || name === "content") && val && !curSummary) {
        curSummary = val.slice(0, 2000);
      } else if (name === "item" || name === "entry") {
        if (curTitle || curSummary) {
          items.push({ title: curTitle || "Untitled", ...(curLink ? { link: curLink } : {}), summary: curSummary });
        }
        inItem = false;
      }
    }
    buf = "";
  });
  parser.write(xml).close();
  return { title: feedTitle || "RSS / Atom 订阅源", items: items.slice(0, 50) };
}

function htmlToStructuredMarkdown(html: string): { title: string; markdown: string; sameOriginLinks: string[] } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch?.[1]?.replace(/\s+/g, " ").trim() || "网页文档";
  const sameOriginLinks: string[] = [];
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi)) {
    if (match[1] && !match[1].startsWith("#") && !match[1].startsWith("javascript:")) {
      sameOriginLinks.push(match[1]);
    }
  }
  const cleaned = html
    .replace(/<(?:script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|svg)>/gi, "\n")
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, "\n$1\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return {
    title,
    markdown: `# ${title}\n\n${cleaned}\n`,
    sameOriginLinks: [...new Set(sameOriginLinks)].slice(0, 40),
  };
}

function detectWebProvider(url: URL): { provider: Extract<SourceProvider, "devto" | "hashnode" | "rss" | "web">; sourceKind: Extract<SourceKind, "public_social" | "personal_web"> } {
  const host = url.hostname.toLowerCase();
  if (host === "dev.to" || host === "www.dev.to") return { provider: "devto", sourceKind: "public_social" };
  if (host === "hashnode.com" || host.endsWith(".hashnode.dev")) return { provider: "hashnode", sourceKind: "public_social" };
  if (/(?:rss|atom|feed)(?:\.xml)?$/i.test(url.pathname)) return { provider: "rss", sourceKind: "public_social" };
  return { provider: "web", sourceKind: "personal_web" };
}

/**
 * Personal Website, Portfolio & Public Technical Social Adapter.
 * - Supports personal websites/blogs, Dev.to, Hashnode, and RSS/Atom feeds.
 * - Strictly enforces SSRF boundaries (never inherits intranet privileges for web links).
 * - Fails closed honestly on Tier C login/anti-bot platforms (知乎/公众号/小红书/LinkedIn/脉脉/X)
 *   with local export & directory authorization guidance.
 */
export class WebPortfolioAdapter implements RemoteSourceAdapter {
  readonly id = "web-portfolio";

  canHandle(url: string): boolean {
    try {
      const parsed = new URL(url.trim());
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }

  private assertNotRestricted(hostname: string): void {
    const restricted = matchRestrictedPlatform(hostname);
    if (restricted) {
      throw new RemoteSourceError(
        "platform_access_restricted",
        `${restricted} 受登录墙或人机验证限制，BetterMe 不会绕过验证码或读取浏览器 Cookie。请先将文章导出为 Markdown / PDF 到本地文件夹，再通过「本机目录授权」读取。`,
        422,
      );
    }
  }

  async inspect(input: SourceInspectRequest, ctx: AdapterContext): Promise<SourceInspectResult> {
    const norm = normalizeOriginPort(input.url);
    const restricted = matchRestrictedPlatform(norm.hostname);
    const parsedUrl = new URL(input.url.trim());
    const detected = detectWebProvider(parsedUrl);
    if (restricted) {
      return {
        url: parsedUrl.href,
        label: `${restricted}（受平台访问限制）`,
        sourceKind: "public_social",
        provider: "web",
        readMode: "cloud_api",
        visibility: "public",
        instanceOrigin: norm.origin,
        defaultEgressPolicy: { mode: "local_only" },
        restrictedPlatform: true,
        restrictionGuidance: `${restricted} 需要登录或人机验证。建议将你的文章导出为本地 Markdown / PDF 后，使用「本机目录授权」供 Agent 读取。`,
        warnings: [`${restricted} 不支持直接远程抓取，已按安全策略诚实提示。`],
      };
    }

    const matchedIntranet = input.instanceId
      ? await ctx.intranetRegistry.matchUrl(input.url, input.instanceId)
      : undefined;
    const res = await ctx.transport.request({
      url: parsedUrl.href,
      headers: { accept: "application/json, application/rss+xml, application/atom+xml, text/html, text/plain" },
      trustedInstanceId: matchedIntranet?.id,
      signal: ctx.signal,
    });
    if (res.status >= 400) {
      throw new RemoteSourceError("remote_read_failed", `网页读取失败（状态 ${res.status}）。`, res.status === 404 ? 404 : 502);
    }
    const contentType = res.headers["content-type"] ?? "";
    let label = parsedUrl.hostname + parsedUrl.pathname;
    if (contentType.includes("xml") || detected.provider === "rss") {
      label = parseRssOrAtomFeed(res.text()).title;
    } else if (contentType.includes("html")) {
      label = htmlToStructuredMarkdown(res.text()).title;
    }

    return {
      url: parsedUrl.href,
      label: label.slice(0, 200),
      sourceKind: detected.sourceKind,
      provider: detected.provider,
      readMode: "cloud_api",
      visibility: matchedIntranet ? "intranet" : "public",
      instanceOrigin: norm.origin,
      ...(matchedIntranet ? { instanceId: matchedIntranet.id } : {}),
      defaultEgressPolicy: { mode: "local_only" },
      warnings: ["网页与作品集正文按标题与段落定位，外部链接不会自动追踪或继承内网权限。"],
    };
  }

  async resolveGrant(input: RemoteGrantRequest, ctx: AdapterContext): Promise<UnderstandingGrant> {
    const norm = normalizeOriginPort(input.url);
    this.assertNotRestricted(norm.hostname);
    const parsedUrl = new URL(input.url.trim());
    const detected = detectWebProvider(parsedUrl);
    const matchedIntranet = input.instanceId
      ? await ctx.intranetRegistry.matchUrl(input.url, input.instanceId)
      : undefined;
    const visibility = input.visibility ?? (matchedIntranet ? "intranet" : "public");
    const egressPolicy = visibility === "private" || visibility === "intranet"
      ? (input.contentEgressPolicy ?? { mode: "local_only" })
      : input.contentEgressPolicy;

    return {
      id: `remote_grant_${randomUUID()}`,
      path: parsedUrl.href,
      label: input.label ?? `${parsedUrl.hostname}${parsedUrl.pathname === "/" ? "" : parsedUrl.pathname}`.slice(0, 200),
      createdAt: new Date().toISOString(),
      sourceKind: detected.sourceKind,
      provider: detected.provider,
      readMode: "cloud_api",
      visibility,
      scope: {
        url: parsedUrl.href,
        instanceOrigin: norm.origin,
        ...(matchedIntranet ? { instanceId: matchedIntranet.id } : {}),
      },
      ...(egressPolicy ? { contentEgressPolicy: egressPolicy } : {}),
      ...(input.libraryItemId ? { libraryItemId: input.libraryItemId } : {}),
    };
  }

  private async fetchPageMarkdown(grant: UnderstandingGrant, ctx: AdapterContext): Promise<string> {
    const urlStr = grant.scope?.url ?? grant.path;
    const norm = normalizeOriginPort(urlStr);
    this.assertNotRestricted(norm.hostname);
    const parsedUrl = new URL(urlStr);

    // Dev.to public author articles API
    if (grant.provider === "devto") {
      const parts = parsedUrl.pathname.split("/").filter(Boolean);
      if (parts.length === 1) {
        const res = await ctx.transport.request({
          url: `https://dev.to/api/articles?username=${encodeURIComponent(parts[0]!)}&per_page=30`,
          headers: { accept: "application/json" },
          signal: ctx.signal,
        });
        if (res.status === 200) {
          const articles = res.json<Array<{ title?: string; url?: string; description?: string; published_at?: string }>>();
          const lines = [
            `# Dev.to 作者主页：${parts[0]}`,
            "",
            ...articles.map(a => `- **${a.title ?? "Untitled"}** (${a.published_at?.slice(0, 10) ?? ""}) · ${a.url ?? ""}\n  ${a.description ?? ""}`),
          ];
          return `${lines.join("\n")}\n`;
        }
      }
    }

    const res = await ctx.transport.request({
      url: urlStr,
      headers: { accept: "application/rss+xml, application/atom+xml, text/html, text/markdown, text/plain" },
      trustedInstanceId: grant.scope?.instanceId,
      signal: ctx.signal,
    });
    if (res.status >= 400) {
      throw new RemoteSourceError("remote_read_failed", `读取网页失败（状态 ${res.status}）。`, res.status === 404 ? 404 : 502);
    }
    const contentType = res.headers["content-type"] ?? "";
    if (contentType.includes("xml") || grant.provider === "rss") {
      const feed = parseRssOrAtomFeed(res.text());
      return [
        `# ${feed.title}`,
        "",
        ...feed.items.map((item, idx) => `## ${idx + 1}. ${item.title}\n${item.link ? `- 链接：${item.link}\n` : ""}\n${item.summary}\n`),
      ].join("\n");
    }
    if (contentType.includes("html")) {
      return htmlToStructuredMarkdown(res.text()).markdown;
    }
    return res.text();
  }

  async list(grant: UnderstandingGrant, relPath: string): Promise<{
    entries: { path: string; kind: "file" | "directory" }[];
    truncated: boolean;
  }> {
    const cleanRel = normalizeVirtualPath(relPath);
    if (cleanRel) return { entries: [], truncated: false };
    return {
      entries: [{ path: "_page.md", kind: "file" }],
      truncated: false,
    };
  }

  async readFile(grant: UnderstandingGrant, relPath: string, ctx: AdapterContext): Promise<RemoteReadPayload> {
    const cleanRel = normalizeVirtualPath(relPath);
    if (cleanRel && cleanRel !== "_page.md") {
      throw new RemoteSourceError("path_denied", "当前网页来源仅支持读取已授权页面 `_page.md`。", 404);
    }
    const md = await this.fetchPageMarkdown(grant, ctx);
    return {
      bytes: Buffer.from(md, "utf8"),
      verificationBasis: "remote_live",
    };
  }

  async search(
    grant: UnderstandingGrant,
    _relPath: string,
    query: string,
    _opts: { maxEvidenceFiles?: number },
    ctx: AdapterContext,
  ): Promise<RemoteSearchResult> {
    if (!query.trim() || query.length > 200) {
      throw new RemoteSourceError("query_invalid", "请提供 1–200 字符的搜索词。", 422);
    }
    const payload = await this.readFile(grant, "_page.md", ctx);
    const screened = decodeAndScreenUtf8(payload.bytes);
    const saved = await ctx.snapshotStore.putTextFile(grant.id, "_page.md", payload.bytes);
    const evidence = searchTextLines(grant, "_page.md", screened.text, screened.hash, query, 20, {
      offlineVerifiable: saved.offlineVerifiable,
      snapshotStatus: saved.snapshotStatus,
      verificationBasis: saved.persisted ? "snapshot_offline" : "remote_live",
    });
    return { evidence, truncated: evidence.length >= 20 };
  }
}
