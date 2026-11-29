import { randomUUID } from "node:crypto";
import type {
  RemoteGrantRequest,
  SourceInspectRequest,
  SourceInspectResult,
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

type CloudNoteTarget = {
  provider: Extract<SourceProvider, "notion" | "yuque" | "feishu" | "gitbook">;
  canonicalUrl: string;
  instanceOrigin: string;
  resourceId: string;
  namespace?: string;
  slug?: string;
  trustedInstanceId?: string;
};

function extractNotionId(pathname: string): string | undefined {
  const match = /([a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:\/|$)/i.exec(pathname);
  return match?.[1]?.replace(/-/g, "");
}

async function parseCloudNoteUrl(
  rawUrl: string,
  instanceId: string | undefined,
  ctx: AdapterContext,
): Promise<CloudNoteTarget | undefined> {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return undefined;
  }
  const norm = normalizeOriginPort(rawUrl);
  const host = norm.hostname;
  const matchedIntranet = instanceId
    ? await ctx.intranetRegistry.matchUrl(rawUrl, instanceId)
    : await ctx.intranetRegistry.matchUrl(rawUrl);

  if (host === "www.notion.so" || host === "notion.so" || host.endsWith(".notion.site")) {
    const resourceId = extractNotionId(url.pathname) ?? url.pathname.replace(/^\/+|\/+$/g, "");
    if (!resourceId) return undefined;
    return {
      provider: "notion",
      canonicalUrl: url.href,
      instanceOrigin: "https://api.notion.com",
      resourceId,
    };
  }

  if (host === "www.yuque.com" || host === "yuque.com" || matchedIntranet?.provider === "yuque") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return undefined;
    return {
      provider: "yuque",
      canonicalUrl: url.href,
      instanceOrigin: matchedIntranet ? matchedIntranet.origin : "https://www.yuque.com",
      resourceId: parts.join("/"),
      namespace: `${parts[0]}/${parts[1]}`,
      slug: parts[2],
      trustedInstanceId: matchedIntranet?.id,
    };
  }

  if (
    host.endsWith(".feishu.cn")
    || host.endsWith(".larksuite.com")
    || matchedIntranet?.provider === "feishu"
  ) {
    const match = /\/(?:docx|docs|wiki)\/([A-Za-z0-9_-]+)/.exec(url.pathname);
    if (!match) return undefined;
    return {
      provider: "feishu",
      canonicalUrl: url.href,
      instanceOrigin: matchedIntranet ? matchedIntranet.origin : "https://open.feishu.cn",
      resourceId: match[1]!,
      trustedInstanceId: matchedIntranet?.id,
    };
  }

  if (host.endsWith(".gitbook.io") || host.endsWith(".readthedocs.io")) {
    return {
      provider: "gitbook",
      canonicalUrl: url.href,
      instanceOrigin: norm.origin,
      resourceId: url.pathname.replace(/^\/+|\/+$/g, "") || "index",
    };
  }

  return undefined;
}

function notionBlocksToMarkdown(blocks: Array<{ type?: string; [key: string]: unknown }>): string {
  const lines: string[] = [];
  for (const block of blocks) {
    const type = block.type ?? "";
    const payload = block[type] as { rich_text?: Array<{ plain_text?: string }>; language?: string } | undefined;
    const text = (payload?.rich_text ?? []).map(t => t.plain_text ?? "").join("");
    if (!text && type !== "divider") continue;
    if (type === "heading_1") lines.push(`# ${text}`);
    else if (type === "heading_2") lines.push(`## ${text}`);
    else if (type === "heading_3") lines.push(`### ${text}`);
    else if (type === "bulleted_list_item") lines.push(`- ${text}`);
    else if (type === "numbered_list_item") lines.push(`1. ${text}`);
    else if (type === "code") lines.push(`\`\`\`${payload?.language ?? ""}\n${text}\n\`\`\``);
    else if (type === "quote") lines.push(`> ${text}`);
    else if (type === "divider") lines.push("---");
    else lines.push(text);
  }
  return `${lines.join("\n\n")}\n`;
}

function htmlToPlainMarkdown(html: string): string {
  const withoutScripts = html
    .replace(/<(?:script|style|noscript|nav|footer|header)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|nav|footer|header)>/gi, "\n");
  const withHeadings = withoutScripts
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, "\n$1\n")
    .replace(/<br\s*\/?>/gi, "\n");
  return withHeadings
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim() + "\n";
}

type NotionParent = {
  type?: string;
  page_id?: string;
  block_id?: string;
  database_id?: string;
};

type NotionPageResponse = {
  id?: string;
  parent?: NotionParent;
  properties?: Record<string, { title?: Array<{ plain_text?: string }> }>;
};

function normalizeNotionHexId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const cleaned = id.trim().replace(/-/g, "").toLowerCase();
  return /^[a-f0-9]{32}$/.test(cleaned) ? cleaned : undefined;
}

/**
 * Verifies that `candidatePageId` is a strict descendant of `grantedRootId` by walking
 * Notion's parent chain (page_id / block_id / database_id) with cycle and depth limits.
 * Fails closed whenever ancestry cannot be proven.
 */
async function verifyNotionPageAncestry(params: {
  instanceOrigin: string;
  grantedRootId: string;
  candidatePage: NotionPageResponse;
  candidatePageId: string;
  headers: Record<string, string>;
  ctx: AdapterContext;
}): Promise<void> {
  const rootHex = normalizeNotionHexId(params.grantedRootId);
  const candidateHex = normalizeNotionHexId(params.candidatePageId);
  if (!rootHex || !candidateHex) {
    throw new RemoteSourceError("path_denied", "Notion 页面标识无效，拒绝跨范围读取。", 403);
  }
  if (candidateHex === rootHex) return;

  const visited = new Set<string>([candidateHex]);
  let currentParent: NotionParent | undefined = params.candidatePage.parent;

  for (let depth = 0; depth < 8 && currentParent; depth++) {
    if (currentParent.type === "page_id") {
      const parentHex = normalizeNotionHexId(currentParent.page_id);
      if (!parentHex || visited.has(parentHex)) break;
      if (parentHex === rootHex) return;
      visited.add(parentHex);
      const parentRes = await params.ctx.transport.request({
        url: `${params.instanceOrigin}/v1/pages/${encodeURIComponent(parentHex)}`,
        headers: params.headers,
        signal: params.ctx.signal,
      });
      if (parentRes.status !== 200) break;
      const parentJson = parentRes.json<NotionPageResponse>();
      currentParent = parentJson.parent;
      continue;
    }
    if (currentParent.type === "block_id") {
      const blockHex = normalizeNotionHexId(currentParent.block_id);
      if (!blockHex || visited.has(`block:${blockHex}`)) break;
      visited.add(`block:${blockHex}`);
      const blockRes = await params.ctx.transport.request({
        url: `${params.instanceOrigin}/v1/blocks/${encodeURIComponent(blockHex)}`,
        headers: params.headers,
        signal: params.ctx.signal,
      });
      if (blockRes.status !== 200) break;
      const blockJson = blockRes.json<{ parent?: NotionParent }>();
      currentParent = blockJson.parent;
      continue;
    }
    if (currentParent.type === "database_id") {
      const dbHex = normalizeNotionHexId(currentParent.database_id);
      if (!dbHex || visited.has(`db:${dbHex}`)) break;
      visited.add(`db:${dbHex}`);
      const dbRes = await params.ctx.transport.request({
        url: `${params.instanceOrigin}/v1/databases/${encodeURIComponent(dbHex)}`,
        headers: params.headers,
        signal: params.ctx.signal,
      });
      if (dbRes.status !== 200) break;
      const dbJson = dbRes.json<{ parent?: NotionParent }>();
      currentParent = dbJson.parent;
      continue;
    }
    // workspace or unknown parent terminates chain without reaching grantedRootId.
    break;
  }

  throw new RemoteSourceError("path_denied", "请求的 Notion 页面不属于本次授权根页面及其子页面范围。", 403);
}

async function fetchNoteContent(
  target: CloudNoteTarget,
  credentialRefId: string | undefined,
  relPath: string,
  ctx: AdapterContext,
): Promise<{ title: string; markdown: string; children: Array<{ path: string; title: string }> }> {
  if (target.provider === "notion") {
    if (!credentialRefId) {
      throw new RemoteSourceError("remote_auth_required", "读取 Notion 笔记需要绑定只读 Integration Token。", 401);
    }
    const auth = await ctx.credentialVault.resolveForRequest({
      credentialRefId,
      targetOrigin: target.instanceOrigin,
    });
    const isRootRead = relPath === "_index.md" || !relPath;
    let pageId: string;
    if (isRootRead) {
      pageId = target.resourceId;
    } else {
      const match = /^pages\/([a-f0-9]{32})\.md$/i.exec(relPath);
      if (!match) {
        throw new RemoteSourceError("path_denied", "Notion 页面路径无效或超出授权范围。", 403);
      }
      pageId = match[1]!.toLowerCase();
    }
    const headers = {
      authorization: `Bearer ${auth.token}`,
      "notion-version": "2022-06-28",
      accept: "application/json",
    };
    const pageRes = await ctx.transport.request({
      url: `${target.instanceOrigin}/v1/pages/${encodeURIComponent(pageId)}`,
      headers,
      signal: ctx.signal,
    });
    if (pageRes.status === 401 || pageRes.status === 403) {
      throw new RemoteSourceError("remote_auth_required", "Notion Token 无权访问该页面，请确认已在 Notion 中共享只读权限。", 403);
    }
    if (!isRootRead && pageRes.status >= 400) {
      throw new RemoteSourceError("path_denied", "无法核验该 Notion 页面的父级归属，已拒绝越界读取。", 403);
    }
    const pageJson: NotionPageResponse = pageRes.status === 200
      ? pageRes.json<NotionPageResponse>()
      : {};
    if (!isRootRead) {
      await verifyNotionPageAncestry({
        instanceOrigin: target.instanceOrigin,
        grantedRootId: target.resourceId,
        candidatePage: pageJson,
        candidatePageId: pageId,
        headers,
        ctx,
      });
    }
    const blocksRes = await ctx.transport.request({
      url: `${target.instanceOrigin}/v1/blocks/${encodeURIComponent(pageId)}/children?page_size=100`,
      headers,
      signal: ctx.signal,
    });
    if (blocksRes.status === 401 || blocksRes.status === 403) {
      throw new RemoteSourceError("remote_auth_required", "Notion Token 无权访问该页面，请确认已在 Notion 中共享只读权限。", 403);
    }
    if (blocksRes.status >= 400) {
      throw new RemoteSourceError("remote_read_failed", `Notion API 返回状态 ${blocksRes.status}。`, 502);
    }
    const titleProp = Object.values(pageJson.properties ?? {}).find(p => Array.isArray(p?.title));
    const title = titleProp?.title?.map(t => t.plain_text ?? "").join("").trim() || `Notion ${pageId}`;
    const blocksJson = blocksRes.json<{ results?: Array<{ id?: string; type?: string; child_page?: { title?: string }; [key: string]: unknown }> }>();
    const results = blocksJson.results ?? [];
    const children = results
      .filter(b => b.type === "child_page" && b.id)
      .map(b => ({ path: `pages/${b.id!.replace(/-/g, "")}.md`, title: b.child_page?.title ?? b.id! }));
    const body = notionBlocksToMarkdown(results);
    const childList = children.length
      ? `\n## 子页面（${children.length}）\n${children.map(c => `- [${c.title}](${c.path})`).join("\n")}\n`
      : "";
    return { title, markdown: `# ${title}\n\n${body}${childList}`, children };
  }

  if (target.provider === "yuque") {
    const headers: Record<string, string> = { accept: "application/json" };
    if (credentialRefId) {
      const auth = await ctx.credentialVault.resolveForRequest({
        credentialRefId,
        targetOrigin: target.instanceOrigin,
      });
      headers["x-auth-token"] = auth.token;
    }
    const apiBase = `${target.instanceOrigin}/api/v2`;
    if (target.slug) {
      if (relPath && relPath !== "_index.md") {
        throw new RemoteSourceError("path_denied", "当前语雀授权仅限单个文档，禁止读取知识库内其他文档。", 403);
      }
      const docRes = await ctx.transport.request({
        url: `${apiBase}/repos/${target.namespace}/docs/${encodeURIComponent(target.slug)}`,
        headers,
        trustedInstanceId: target.trustedInstanceId,
        signal: ctx.signal,
      });
      if (docRes.status === 401 || docRes.status === 403) {
        throw new RemoteSourceError("remote_auth_required", "读取该语雀文档需要绑定有效的只读 Token。", docRes.status);
      }
      if (docRes.status >= 400) {
        throw new RemoteSourceError("remote_read_failed", `语雀接口返回状态 ${docRes.status}。`, 502);
      }
      const doc = docRes.json<{ data?: { title?: string; body?: string } }>().data;
      const title = doc?.title || target.slug;
      return { title, markdown: `# ${title}\n\n${doc?.body ?? ""}\n`, children: [] };
    }

    // Repo TOC or sub-doc read
    if (relPath.startsWith("docs/") && relPath.endsWith(".md")) {
      const docSlug = relPath.slice("docs/".length, -3);
      if (!/^[A-Za-z0-9._-]+$/.test(docSlug)) {
        throw new RemoteSourceError("path_denied", "语雀子文档路径无效。", 403);
      }
      const docRes = await ctx.transport.request({
        url: `${apiBase}/repos/${target.namespace}/docs/${encodeURIComponent(docSlug)}`,
        headers,
        trustedInstanceId: target.trustedInstanceId,
        signal: ctx.signal,
      });
      if (docRes.status >= 400) {
        throw new RemoteSourceError("remote_read_failed", `读取语雀子文档失败（状态 ${docRes.status}）。`, 502);
      }
      const doc = docRes.json<{ data?: { title?: string; body?: string } }>().data;
      const title = doc?.title || docSlug;
      return { title, markdown: `# ${title}\n\n${doc?.body ?? ""}\n`, children: [] };
    }

    const tocRes = await ctx.transport.request({
      url: `${apiBase}/repos/${target.namespace}/toc`,
      headers,
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    if (tocRes.status === 401 || tocRes.status === 403) {
      throw new RemoteSourceError("remote_auth_required", "读取语雀知识库目录需要绑定只读 Token。", tocRes.status);
    }
    if (tocRes.status >= 400) {
      throw new RemoteSourceError("remote_read_failed", `语雀目录接口返回状态 ${tocRes.status}。`, 502);
    }
    const items = tocRes.json<{ data?: Array<{ title?: string; slug?: string; type?: string }> }>().data ?? [];
    const children = items
      .filter(i => i.slug && i.type !== "TITLE")
      .map(i => ({ path: `docs/${i.slug}.md`, title: i.title ?? i.slug! }));
    const md = `# 语雀知识库 ${target.namespace}\n\n${children.map(c => `- \`${c.path}\` — ${c.title}`).join("\n")}\n`;
    return { title: `语雀知识库 ${target.namespace}`, markdown: md, children };
  }

  if (target.provider === "feishu") {
    if (!credentialRefId) {
      throw new RemoteSourceError("remote_auth_required", "读取飞书文档需要绑定只读访问 Token。", 401);
    }
    const auth = await ctx.credentialVault.resolveForRequest({
      credentialRefId,
      targetOrigin: target.instanceOrigin,
    });
    const res = await ctx.transport.request({
      url: `${target.instanceOrigin}/open-apis/docx/v1/documents/${encodeURIComponent(target.resourceId)}/raw_content`,
      headers: { authorization: `Bearer ${auth.token}`, accept: "application/json" },
      trustedInstanceId: target.trustedInstanceId,
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw new RemoteSourceError("remote_auth_required", "飞书 Token 无权访问该文档。", res.status);
    }
    if (res.status >= 400) {
      throw new RemoteSourceError("remote_read_failed", `飞书文档接口返回状态 ${res.status}。`, 502);
    }
    const content = res.json<{ data?: { content?: string } }>().data?.content ?? "";
    return { title: `飞书文档 ${target.resourceId}`, markdown: `# 飞书文档 ${target.resourceId}\n\n${content}\n`, children: [] };
  }

  // GitBook / ReadTheDocs public HTML page
  const res = await ctx.transport.request({
    url: target.canonicalUrl,
    headers: { accept: "text/html, text/markdown, text/plain" },
    signal: ctx.signal,
  });
  if (res.status >= 400) {
    throw new RemoteSourceError("remote_read_failed", `读取文档站点失败（状态 ${res.status}）。`, 502);
  }
  const html = res.text();
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch?.[1]?.replace(/\s+/g, " ").trim() || target.resourceId;
  return { title, markdown: htmlToPlainMarkdown(html), children: [] };
}

/**
 * Cloud Notes & Documentation Adapter (Notion, 语雀, 飞书, GitBook / ReadTheDocs).
 * Supports single document or knowledge-base hierarchy traversal using per-account
 * OS-encrypted read-only credentials.
 */
export class CloudNotesAdapter implements RemoteSourceAdapter {
  readonly id = "cloud-notes";

  async canHandle(url: string, ctx: AdapterContext): Promise<boolean> {
    return Boolean(await parseCloudNoteUrl(url, undefined, ctx));
  }

  async inspect(input: SourceInspectRequest, ctx: AdapterContext): Promise<SourceInspectResult> {
    const target = await parseCloudNoteUrl(input.url, input.instanceId, ctx);
    if (!target) throw new RemoteSourceError("unsupported_source_url", "不是受支持的云端笔记平台地址。", 400);
    const requiresCred = ["notion", "feishu"].includes(target.provider) && !input.credentialRefId;
    const visibility = target.trustedInstanceId
      ? "intranet"
      : (target.provider === "gitbook" ? "public" : "private");
    let title = `${target.provider} · ${target.resourceId}`;
    const warnings: string[] = [];
    if (!requiresCred) {
      try {
        const fetched = await fetchNoteContent(target, input.credentialRefId, "_index.md", ctx);
        title = fetched.title;
      } catch (error) {
        if (error instanceof RemoteSourceError && error.code === "remote_auth_required") {
          warnings.push(error.message);
        } else {
          throw error;
        }
      }
    } else {
      warnings.push(`访问 ${target.provider} 私有文档前，请先绑定对应的只读 Token。`);
    }
    return {
      url: target.canonicalUrl,
      label: title,
      sourceKind: "cloud_note",
      provider: target.provider,
      readMode: "cloud_api",
      visibility,
      instanceOrigin: target.instanceOrigin,
      ...(target.trustedInstanceId ? { instanceId: target.trustedInstanceId } : {}),
      defaultEgressPolicy: { mode: "local_only" },
      requiresCredential: requiresCred,
      warnings,
    };
  }

  async resolveGrant(input: RemoteGrantRequest, ctx: AdapterContext): Promise<UnderstandingGrant> {
    const target = await parseCloudNoteUrl(input.url, input.instanceId, ctx);
    if (!target) throw new RemoteSourceError("unsupported_source_url", "无法解析该云端笔记链接。", 400);
    const visibility = input.visibility
      ?? (target.trustedInstanceId ? "intranet" : (target.provider === "gitbook" ? "public" : "private"));
    const egressPolicy = visibility === "private" || visibility === "intranet"
      ? (input.contentEgressPolicy ?? { mode: "local_only" })
      : input.contentEgressPolicy;
    return {
      id: `remote_grant_${randomUUID()}`,
      path: target.canonicalUrl,
      label: input.label ?? `${target.provider} · ${target.resourceId}`,
      createdAt: new Date().toISOString(),
      sourceKind: "cloud_note",
      provider: target.provider,
      readMode: "cloud_api",
      visibility,
      scope: {
        url: target.canonicalUrl,
        instanceOrigin: target.instanceOrigin,
        ...(target.trustedInstanceId ? { instanceId: target.trustedInstanceId } : {}),
        ...(input.credentialRefId ? { credentialRefId: input.credentialRefId } : {}),
      },
      ...(egressPolicy ? { contentEgressPolicy: egressPolicy } : {}),
      ...(input.libraryItemId ? { libraryItemId: input.libraryItemId } : {}),
    };
  }

  async list(grant: UnderstandingGrant, relPath: string, ctx: AdapterContext): Promise<{
    entries: { path: string; kind: "file" | "directory" }[];
    truncated: boolean;
  }> {
    const cleanRel = normalizeVirtualPath(relPath);
    const target = await parseCloudNoteUrl(grant.scope?.url ?? grant.path, grant.scope?.instanceId, ctx);
    if (!target) throw new RemoteSourceError("grant_invalid", "云端笔记授权无效。", 400);
    const fetched = await fetchNoteContent(target, grant.scope?.credentialRefId, "_index.md", ctx);
    if (!cleanRel) {
      const entries: { path: string; kind: "file" | "directory" }[] = [
        { path: "_index.md", kind: "file" },
        ...fetched.children.map(c => ({ path: c.path, kind: "file" as const })),
      ];
      return { entries, truncated: false };
    }
    return {
      entries: fetched.children.filter(c => c.path.startsWith(`${cleanRel}/`)).map(c => ({ path: c.path, kind: "file" as const })),
      truncated: false,
    };
  }

  async readFile(grant: UnderstandingGrant, relPath: string, ctx: AdapterContext): Promise<RemoteReadPayload> {
    const cleanRel = normalizeVirtualPath(relPath);
    const target = await parseCloudNoteUrl(grant.scope?.url ?? grant.path, grant.scope?.instanceId, ctx);
    if (!target) throw new RemoteSourceError("grant_invalid", "云端笔记授权无效。", 400);
    const fetched = await fetchNoteContent(target, grant.scope?.credentialRefId, cleanRel || "_index.md", ctx);
    return {
      bytes: Buffer.from(fetched.markdown, "utf8"),
      sectionTitle: fetched.title,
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
    const payload = await this.readFile(grant, "_index.md", ctx);
    const screened = decodeAndScreenUtf8(payload.bytes);
    const saved = await ctx.snapshotStore.putTextFile(grant.id, "_index.md", payload.bytes);
    const evidence = searchTextLines(grant, "_index.md", screened.text, screened.hash, query, 20, {
      offlineVerifiable: saved.offlineVerifiable,
      snapshotStatus: saved.snapshotStatus,
      verificationBasis: saved.persisted ? "snapshot_offline" : "remote_live",
    });
    return { evidence, truncated: evidence.length >= 20 };
  }
}
