import { randomUUID } from "node:crypto";
import { SaxesParser } from "saxes";
import type {
  PdfExtractedPagesSnapshot,
  ReadCoverage,
  RemoteGrantRequest,
  SourceInspectRequest,
  SourceInspectResult,
  SourceProvider,
  UnderstandingEvidence,
  UnderstandingGrant,
} from "@better-me/agent-contracts";
import { normalizeOriginPort, RemoteSourceError } from "../errors.js";
import { extractPdfToPageSnapshot } from "../pdf-extractor.js";
import {
  decodeAndScreenUtf8,
  normalizeVirtualPath,
  searchTextLines,
  type AdapterContext,
  type RemoteReadPayload,
  type RemoteSearchResult,
  type RemoteSourceAdapter,
} from "./types.js";

type AcademicTarget = {
  provider: Extract<SourceProvider, "arxiv" | "orcid" | "semantic_scholar" | "doi">;
  canonicalUrl: string;
  identifier: string;
  pdfUrl?: string;
  instanceOrigin: string;
};

type PaperMetadata = {
  title: string;
  authors: string[];
  published?: string;
  venue?: string;
  abstract: string;
  pdfUrl?: string;
  works?: Array<{ title: string; year?: string; doi?: string; url?: string }>;
};

function parseAcademicUrl(rawUrl: string): AcademicTarget | undefined {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return undefined;
  }
  const host = url.hostname.toLowerCase();
  const norm = normalizeOriginPort(rawUrl);

  if (host === "arxiv.org" || host === "www.arxiv.org") {
    const match = /^\/(?:abs|pdf|html)\/([^/?#]+?)(?:\.pdf)?$/i.exec(url.pathname);
    if (!match) return undefined;
    const id = match[1]!;
    return {
      provider: "arxiv",
      canonicalUrl: `https://arxiv.org/abs/${id}`,
      identifier: id,
      pdfUrl: `https://arxiv.org/pdf/${id}.pdf`,
      instanceOrigin: norm.origin,
    };
  }
  if (host === "orcid.org" || host === "www.orcid.org") {
    const match = /^\/(\d{4}-\d{4}-\d{4}-\d{3}[0-9X])$/i.exec(url.pathname.replace(/\/+$/, ""));
    if (!match) return undefined;
    const id = match[1]!.toUpperCase();
    return {
      provider: "orcid",
      canonicalUrl: `https://orcid.org/${id}`,
      identifier: id,
      instanceOrigin: norm.origin,
    };
  }
  if (host === "www.semanticscholar.org" || host === "semanticscholar.org") {
    const match = /\/paper\/(?:[^/]+\/)?([a-f0-9]{20,64})/i.exec(url.pathname);
    if (!match) return undefined;
    const id = match[1]!;
    return {
      provider: "semantic_scholar",
      canonicalUrl: url.href,
      identifier: id,
      instanceOrigin: norm.origin,
    };
  }
  if (host === "doi.org" || host === "dx.doi.org") {
    const doi = url.pathname.replace(/^\/+/, "");
    if (!doi) return undefined;
    return {
      provider: "doi",
      canonicalUrl: `https://doi.org/${doi}`,
      identifier: doi,
      instanceOrigin: norm.origin,
    };
  }
  return undefined;
}

function parseArxivAtom(xml: string): PaperMetadata {
  const parser = new SaxesParser();
  let inEntry = false;
  let currentTag = "";
  let inAuthor = false;
  let title = "";
  let abstract = "";
  let published = "";
  let pdfUrl: string | undefined;
  const authors: string[] = [];
  let buf = "";

  parser.on("opentag", tag => {
    currentTag = tag.name.toLowerCase();
    if (currentTag === "entry") inEntry = true;
    else if (inEntry && currentTag === "author") inAuthor = true;
    else if (inEntry && currentTag === "link") {
      const attrs = tag.attributes as Record<string, string | undefined>;
      if (attrs["title"] === "pdf" && attrs["href"]) pdfUrl = attrs["href"];
    }
    buf = "";
  });
  parser.on("text", text => {
    if (inEntry) buf += text;
  });
  parser.on("closetag", tag => {
    const name = tag.name.toLowerCase();
    if (inEntry) {
      const val = buf.replace(/\s+/g, " ").trim();
      if (name === "title" && !inAuthor && !title) title = val;
      else if (name === "summary" && !abstract) abstract = val;
      else if (name === "published" && !published) published = val;
      else if (name === "name" && inAuthor && val) authors.push(val);
      else if (name === "author") inAuthor = false;
      else if (name === "entry") inEntry = false;
    }
    buf = "";
    currentTag = "";
  });
  parser.write(xml).close();

  if (!title) {
    throw new RemoteSourceError("academic_metadata_unavailable", "无法从 arXiv 解析论文元数据。", 502);
  }
  return { title, authors, published: published || undefined, abstract: abstract || "（未提供摘要）", pdfUrl };
}

async function fetchAcademicMetadata(target: AcademicTarget, ctx: AdapterContext): Promise<PaperMetadata> {
  if (target.provider === "arxiv") {
    const res = await ctx.transport.request({
      url: `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(target.identifier)}`,
      headers: { accept: "application/atom+xml, application/xml" },
      signal: ctx.signal,
    });
    if (res.status >= 400) {
      throw new RemoteSourceError("academic_fetch_failed", `arXiv 接口返回状态 ${res.status}。`, 502);
    }
    const meta = parseArxivAtom(res.text());
    return { ...meta, pdfUrl: meta.pdfUrl ?? target.pdfUrl };
  }

  if (target.provider === "orcid") {
    const res = await ctx.transport.request({
      url: `https://pub.orcid.org/v3.0/${encodeURIComponent(target.identifier)}/works`,
      headers: { accept: "application/json" },
      signal: ctx.signal,
    });
    if (res.status >= 400) {
      throw new RemoteSourceError("academic_fetch_failed", `ORCID 接口返回状态 ${res.status}。`, 502);
    }
    const data = res.json<{
      group?: Array<{
        "work-summary"?: Array<{
          title?: { title?: { value?: string } };
          "publication-date"?: { year?: { value?: string } };
          url?: { value?: string };
          "external-ids"?: { "external-id"?: Array<{ "external-id-type"?: string; "external-id-value"?: string }> };
        }>;
      }>;
    }>();
    const works = (data.group ?? []).flatMap(g => {
      const summary = g["work-summary"]?.[0];
      const title = summary?.title?.title?.value;
      if (!title) return [];
      const doiObj = summary?.["external-ids"]?.["external-id"]?.find(e => e["external-id-type"]?.toLowerCase() === "doi");
      return [{
        title,
        year: summary?.["publication-date"]?.year?.value,
        doi: doiObj?.["external-id-value"],
        url: summary?.url?.value,
      }];
    });
    return {
      title: `ORCID 作者发表记录 (${target.identifier})`,
      authors: [target.identifier],
      abstract: `共检索到 ${works.length} 篇公开登记的学术作品。`,
      works,
    };
  }

  if (target.provider === "semantic_scholar") {
    const res = await ctx.transport.request({
      url: `https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(target.identifier)}?fields=title,authors,year,venue,abstract,openAccessPdf`,
      headers: { accept: "application/json" },
      signal: ctx.signal,
    });
    if (res.status >= 400) {
      throw new RemoteSourceError("academic_fetch_failed", `Semantic Scholar 返回状态 ${res.status}。`, 502);
    }
    const data = res.json<{
      title?: string;
      authors?: Array<{ name?: string }>;
      year?: number;
      venue?: string;
      abstract?: string | null;
      openAccessPdf?: { url?: string } | null;
    }>();
    return {
      title: data.title || target.identifier,
      authors: (data.authors ?? []).map(a => a.name).filter((n): n is string => Boolean(n)),
      published: data.year ? String(data.year) : undefined,
      venue: data.venue || undefined,
      abstract: data.abstract || "（该论文仅提供题录信息，未开放摘要或全文）",
      pdfUrl: data.openAccessPdf?.url || undefined,
    };
  }

  // DOI via Crossref / doi.org content negotiation
  const res = await ctx.transport.request({
    url: `https://api.crossref.org/works/${encodeURIComponent(target.identifier)}`,
    headers: { accept: "application/json" },
    signal: ctx.signal,
  });
  if (res.status >= 400) {
    throw new RemoteSourceError("academic_fetch_failed", `Crossref / DOI 解析失败（状态 ${res.status}）。`, 502);
  }
  const msg = res.json<{
    message?: {
      title?: string[];
      author?: Array<{ given?: string; family?: string }>;
      abstract?: string;
      "container-title"?: string[];
      published?: { "date-parts"?: number[][] };
      link?: Array<{ URL?: string; "content-type"?: string }>;
    };
  }>().message;
  const openPdf = msg?.link?.find(l => l["content-type"]?.includes("pdf"))?.URL;
  return {
    title: msg?.title?.[0] || target.identifier,
    authors: (msg?.author ?? []).map(a => [a.given, a.family].filter(Boolean).join(" ")).filter(Boolean),
    venue: msg?.["container-title"]?.[0],
    published: msg?.published?.["date-parts"]?.[0]?.[0] ? String(msg.published["date-parts"][0][0]) : undefined,
    abstract: msg?.abstract ? msg.abstract.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : "（DOI 仅提供公开题录/摘要信息，受出版商权限限制未获取 PDF 全文）",
    pdfUrl: openPdf,
  };
}

function renderOverviewMarkdown(target: AcademicTarget, meta: PaperMetadata, coverage: ReadCoverage, pageCount?: number, failedPages?: number[]): string {
  const lines = [
    `# ${meta.title}`,
    "",
    `- **来源平台**：${target.provider}`,
    `- **链接**：${target.canonicalUrl}`,
    `- **作者**：${meta.authors.join(", ") || "未知"}`,
    ...(meta.venue ? [`- **发表载体**：${meta.venue}`] : []),
    ...(meta.published ? [`- **发表时间**：${meta.published}`] : []),
    `- **阅读覆盖度**：${coverage === "abstract_only" ? "已读摘要（Abstract Only — 仅获取公开题录/摘要，无开放全文）" : coverage === "full" ? `全文可分页读取（共 ${pageCount ?? 0} 页${failedPages?.length ? `，解析失败页：${failedPages.join(", ")}` : ""}）` : "部分章节可读"}`,
    "",
    "## 摘要 / 概览",
    "",
    meta.abstract,
  ];
  if (meta.works?.length) {
    lines.push("", `## 公开作品清单（${meta.works.length}）`);
    for (const w of meta.works) {
      lines.push(`- **${w.title}**${w.year ? ` (${w.year})` : ""}${w.doi ? ` · DOI: \`${w.doi}\`` : ""}${w.url ? ` · ${w.url}` : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function extractTocAndSections(snapshot: PdfExtractedPagesSnapshot): {
  tocMarkdown: string;
  sections: Array<{ slug: string; title: string; pageNumber: number; text: string }>;
} {
  const headingRe = /^(?:\d+(?:\.\d+)*\.?\s+[A-Z\u4e00-\u9fa5][^\n]{2,90}|(?:Abstract|Introduction|Related Work|Background|Method|Methodology|Architecture|Experiments?|Evaluation|Results?|Discussion|Conclusion|References|摘要|引言|相关工作|方法|实验|结论))$/m;
  const sections: Array<{ slug: string; title: string; pageNumber: number; text: string }> = [];
  let current: { title: string; pageNumber: number; chunks: string[] } | undefined;

  for (const page of snapshot.pages) {
    const lines = page.text.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length >= 3 && trimmed.length <= 100 && headingRe.test(trimmed)) {
        if (current) {
          const idx = sections.length + 1;
          sections.push({
            slug: `${String(idx).padStart(2, "0")}-${current.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/gi, "-").replace(/^-|-$/g, "").slice(0, 40) || `sec-${idx}`}`,
            title: current.title,
            pageNumber: current.pageNumber,
            text: `# ${current.title} (Page ${current.pageNumber})\n\n${current.chunks.join("\n")}\n`,
          });
        }
        current = { title: trimmed, pageNumber: page.pageNumber, chunks: [] };
      } else if (current) {
        current.chunks.push(line);
      }
    }
  }
  if (current) {
    const idx = sections.length + 1;
    sections.push({
      slug: `${String(idx).padStart(2, "0")}-${current.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/gi, "-").replace(/^-|-$/g, "").slice(0, 40) || `sec-${idx}`}`,
      title: current.title,
      pageNumber: current.pageNumber,
      text: `# ${current.title} (Page ${current.pageNumber})\n\n${current.chunks.join("\n")}\n`,
    });
  }

  const tocLines = [
    "# 论文目录与页码索引",
    "",
    `- 总页数：${snapshot.totalPages}`,
    `- 提取状态：${snapshot.failedPages.length ? `第 ${snapshot.failedPages.join(", ")} 页解析失败（已显式标注）` : "全部页面提取成功"}`,
    "- 建议阅读顺序：先读 `_overview.md`（摘要）与本目录，再按问题直读对应 `sections/*.md` 或 `pages/page-NNN.txt`。",
    "",
    "## 检测到的章节",
    ...(sections.length
      ? sections.map(s => `- \`sections/${s.slug}.md\` — ${s.title}（起始第 ${s.pageNumber} 页）`)
      : ["- （未自动识别出标准章节标题，请直接按页阅读 `pages/page-001.txt` 等页面）"]),
    "",
    "## 按页索引",
    ...snapshot.pages.map(p => `- \`pages/page-${String(p.pageNumber).padStart(3, "0")}.txt\` · 第 ${p.pageNumber} 页 · ${p.status === "ok" ? `${p.text.length} 字符` : `解析失败（${p.issue ?? "无文本"}）`}`),
  ];
  return { tocMarkdown: `${tocLines.join("\n")}\n`, sections };
}

/**
 * Academic Paper & Scholarly Profile Adapter (arXiv, ORCID, Semantic Scholar, DOI).
 * Implements progressive layered reading: `_overview.md` (abstract) -> `_toc.md` ->
 * `sections/*.md` -> `pages/page-NNN.txt`, persisting `pdf_extracted_pages_v1` in
 * SnapshotStore and explicitly labeling abstract-only papers as `abstract_only`.
 */
export class AcademicPaperAdapter implements RemoteSourceAdapter {
  readonly id = "academic-paper";

  canHandle(url: string): boolean {
    return Boolean(parseAcademicUrl(url));
  }

  async inspect(input: SourceInspectRequest, ctx: AdapterContext): Promise<SourceInspectResult> {
    const target = parseAcademicUrl(input.url);
    if (!target) throw new RemoteSourceError("unsupported_source_url", "不是受支持的学术论文或作者主页链接。", 400);
    const meta = await fetchAcademicMetadata(target, ctx);
    const readCoverage: ReadCoverage = target.provider === "orcid"
      ? "full"
      : meta.pdfUrl ? "full" : "abstract_only";
    return {
      url: target.canonicalUrl,
      label: meta.title.slice(0, 200),
      sourceKind: "academic_paper",
      provider: target.provider,
      readMode: "cloud_api",
      visibility: "public",
      instanceOrigin: target.instanceOrigin,
      readCoverage,
      defaultEgressPolicy: { mode: "local_only" },
      warnings: readCoverage === "abstract_only"
        ? ["该论文当前仅公开题录与摘要（Abstract Only），所有引文将显式标注「已读摘要」。"]
        : ["将按「摘要与目录 → 章节 → 原文页码片段」分层读取，PDF 提取结果将以带页码映射的文本快照形式保存用于离线复核。"],
    };
  }

  async resolveGrant(input: RemoteGrantRequest, ctx: AdapterContext): Promise<UnderstandingGrant> {
    const target = parseAcademicUrl(input.url);
    if (!target) throw new RemoteSourceError("unsupported_source_url", "无法解析该学术论文链接。", 400);
    const meta = await fetchAcademicMetadata(target, ctx);
    const readCoverage: ReadCoverage = target.provider === "orcid" ? "full" : meta.pdfUrl ? "full" : "abstract_only";
    return {
      id: `remote_grant_${randomUUID()}`,
      path: target.canonicalUrl,
      label: input.label ?? meta.title.slice(0, 200),
      createdAt: new Date().toISOString(),
      sourceKind: "academic_paper",
      provider: target.provider,
      readMode: "cloud_api",
      visibility: "public",
      scope: {
        url: target.canonicalUrl,
        instanceOrigin: target.instanceOrigin,
        readCoverage,
      },
      ...(input.libraryItemId ? { libraryItemId: input.libraryItemId } : {}),
    };
  }

  private async ensurePdfSnapshot(
    grant: UnderstandingGrant,
    target: AcademicTarget,
    pdfUrl: string | undefined,
    ctx: AdapterContext,
  ): Promise<PdfExtractedPagesSnapshot | undefined> {
    const existing = await ctx.snapshotStore.readPdfSnapshot(grant.id, "_paper.pdf");
    if (existing) return existing.snapshot;
    if (!pdfUrl) return undefined;
    try {
      const res = await ctx.transport.request({
        url: pdfUrl,
        headers: { accept: "application/pdf" },
        maxResponseBytes: 15 * 1024 * 1024,
        timeoutMs: 30_000,
        signal: ctx.signal,
      });
      if (res.status >= 400 || !res.bytes.length) return undefined;
      const snapshot = await extractPdfToPageSnapshot(res.bytes);
      await ctx.snapshotStore.putPdfSnapshot(grant.id, "_paper.pdf", snapshot, {
        readCoverage: "full",
      });
      return snapshot;
    } catch {
      return undefined;
    }
  }

  async list(grant: UnderstandingGrant, relPath: string, ctx: AdapterContext): Promise<{
    entries: { path: string; kind: "file" | "directory" }[];
    truncated: boolean;
  }> {
    const cleanRel = normalizeVirtualPath(relPath);
    const target = parseAcademicUrl(grant.scope?.url ?? grant.path);
    if (!target) throw new RemoteSourceError("grant_invalid", "学术来源授权地址无效。", 400);

    const existingPdf = await ctx.snapshotStore.readPdfSnapshot(grant.id, "_paper.pdf");
    let pdfSnap = existingPdf?.snapshot;
    if (!pdfSnap && target.provider !== "orcid") {
      const meta = await fetchAcademicMetadata(target, ctx).catch(() => undefined);
      pdfSnap = await this.ensurePdfSnapshot(grant, target, meta?.pdfUrl ?? target.pdfUrl, ctx);
    }

    if (!cleanRel) {
      const entries: { path: string; kind: "file" | "directory" }[] = [{ path: "_overview.md", kind: "file" }];
      if (pdfSnap) {
        entries.push({ path: "_toc.md", kind: "file" });
        entries.push({ path: "sections", kind: "directory" });
        entries.push({ path: "pages", kind: "directory" });
      }
      return { entries, truncated: false };
    }
    if (cleanRel === "sections" && pdfSnap) {
      const { sections } = extractTocAndSections(pdfSnap);
      return {
        entries: sections.map(s => ({ path: `sections/${s.slug}.md`, kind: "file" as const })),
        truncated: false,
      };
    }
    if (cleanRel === "pages" && pdfSnap) {
      return {
        entries: pdfSnap.pages.map(p => ({
          path: `pages/page-${String(p.pageNumber).padStart(3, "0")}.txt`,
          kind: "file" as const,
        })),
        truncated: false,
      };
    }
    throw new RemoteSourceError("path_denied", "学术来源中不存在该子目录。", 404);
  }

  async readFile(grant: UnderstandingGrant, relPath: string, ctx: AdapterContext): Promise<RemoteReadPayload> {
    const cleanRel = normalizeVirtualPath(relPath);
    const target = parseAcademicUrl(grant.scope?.url ?? grant.path);
    if (!target) throw new RemoteSourceError("grant_invalid", "学术来源授权地址无效。", 400);

    if (cleanRel === "_overview.md") {
      const meta = await fetchAcademicMetadata(target, ctx);
      const pdfSnap = target.provider === "orcid"
        ? undefined
        : await this.ensurePdfSnapshot(grant, target, meta.pdfUrl ?? target.pdfUrl, ctx);
      const coverage: ReadCoverage = target.provider === "orcid" ? "full" : pdfSnap ? "full" : "abstract_only";
      const md = renderOverviewMarkdown(target, meta, coverage, pdfSnap?.totalPages, pdfSnap?.failedPages);
      return {
        bytes: Buffer.from(md, "utf8"),
        readCoverage: coverage,
        verificationBasis: "remote_live",
      };
    }

    const existingPdf = await ctx.snapshotStore.readPdfSnapshot(grant.id, "_paper.pdf");
    let pdfSnap = existingPdf?.snapshot;
    if (!pdfSnap && target.provider !== "orcid") {
      const meta = await fetchAcademicMetadata(target, ctx);
      pdfSnap = await this.ensurePdfSnapshot(grant, target, meta.pdfUrl ?? target.pdfUrl, ctx);
    }
    if (!pdfSnap) {
      throw new RemoteSourceError("paper_abstract_only", "该论文仅开放摘要，无法读取 PDF 正文章节。", 404);
    }

    if (cleanRel === "_toc.md") {
      const { tocMarkdown } = extractTocAndSections(pdfSnap);
      return {
        bytes: Buffer.from(tocMarkdown, "utf8"),
        readCoverage: "full",
        verificationBasis: "pdf_extracted_snapshot",
      };
    }

    const pageMatch = /^pages\/page-(\d{3})\.txt$/.exec(cleanRel);
    if (pageMatch) {
      const pageNum = Number(pageMatch[1]);
      const page = pdfSnap.pages.find(p => p.pageNumber === pageNum);
      if (!page) throw new RemoteSourceError("path_denied", `第 ${pageNum} 页不存在。`, 404);
      const pageText = `--- Page ${page.pageNumber} (${page.status}) ---\n${page.text}\n`;
      return {
        bytes: Buffer.from(pageText, "utf8"),
        pageNumber: page.pageNumber,
        readCoverage: "full",
        verificationBasis: "pdf_extracted_snapshot",
      };
    }

    if (cleanRel.startsWith("sections/") && cleanRel.endsWith(".md")) {
      const slug = cleanRel.slice("sections/".length, -3);
      const { sections } = extractTocAndSections(pdfSnap);
      const section = sections.find(s => s.slug === slug);
      if (!section) throw new RemoteSourceError("path_denied", `章节 ${cleanRel} 不存在。`, 404);
      return {
        bytes: Buffer.from(section.text, "utf8"),
        pageNumber: section.pageNumber,
        sectionTitle: section.title,
        readCoverage: "partial_sections",
        verificationBasis: "pdf_extracted_snapshot",
      };
    }

    throw new RemoteSourceError("path_denied", `学术来源中不存在路径 ${cleanRel}。`, 404);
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
    const evidence: UnderstandingEvidence[] = [];
    const overview = await this.readFile(grant, "_overview.md", ctx);
    const overviewScreened = decodeAndScreenUtf8(overview.bytes);
    const savedOverview = await ctx.snapshotStore.putTextFile(grant.id, "_overview.md", overview.bytes, {
      readCoverage: overview.readCoverage,
    });
    evidence.push(...searchTextLines(grant, "_overview.md", overviewScreened.text, overviewScreened.hash, query, 8, {
      offlineVerifiable: savedOverview.offlineVerifiable,
      snapshotStatus: savedOverview.snapshotStatus,
      verificationBasis: savedOverview.persisted ? "snapshot_offline" : "remote_live",
      readCoverage: overview.readCoverage,
    }));

    const pdfRecord = await ctx.snapshotStore.readPdfSnapshot(grant.id, "_paper.pdf");
    if (pdfRecord) {
      for (const page of pdfRecord.snapshot.pages) {
        if (evidence.length >= 20) break;
        const rel = `pages/page-${String(page.pageNumber).padStart(3, "0")}.txt`;
        const pageText = `--- Page ${page.pageNumber} (${page.status}) ---\n${page.text}\n`;
        const bytes = Buffer.from(pageText, "utf8");
        const screened = decodeAndScreenUtf8(bytes);
        const matches = searchTextLines(grant, rel, screened.text, screened.hash, query, 20 - evidence.length, {
          offlineVerifiable: true,
          snapshotStatus: "pdf_extracted",
          verificationBasis: "pdf_extracted_snapshot",
          readCoverage: "full",
        });
        if (matches.length) {
          await ctx.snapshotStore.putTextFile(grant.id, rel, bytes, { readCoverage: "full" });
          for (const m of matches) {
            m.pageNumber = page.pageNumber;
            evidence.push(m);
          }
        }
      }
    }

    return { evidence: evidence.slice(0, 20), truncated: evidence.length >= 20 };
  }
}
