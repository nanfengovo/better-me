import { Worker } from "node:worker_threads";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  PdfExtractedPagesSnapshotSchema,
  type PdfExtractedPage,
  type PdfExtractedPagesSnapshot,
} from "@better-me/agent-contracts";
import { learningPdfAssetDirectories } from "../growth/learning-pdf.js";
import { RemoteSourceError } from "./errors.js";

const EXTRACTOR_VERSION = "pdfjs-pages-v1";
const MAX_PDF_PAGES = 120;
const MAX_TOTAL_CHARS = 400_000;

const PDF_WORKER_CODE = String.raw`
const { parentPort, workerData: d } = require('node:worker_threads');
(async () => {
  const pdfjs = await import(d.engine);
  const task = pdfjs.getDocument({
    data: new Uint8Array(d.bytes),
    useSystemFonts: true,
    stopAtErrors: false,
    useWorkerFetch: false,
    cMapUrl: d.cmaps,
    standardFontDataUrl: d.fonts,
  });
  try {
    const pdf = await task.promise;
    const totalPages = Math.min(pdf.numPages, d.maxPages);
    const pages = [];
    let totalChars = 0;
    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      let page;
      try {
        page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        const lines = [];
        let currentLine = [];
        let lastY = null;
        for (const item of content.items) {
          if (!('str' in item)) continue;
          const str = String(item.str);
          const y = Array.isArray(item.transform) ? item.transform[5] : null;
          if (lastY !== null && y !== null && Math.abs(y - lastY) > 3) {
            if (currentLine.length) lines.push(currentLine.join(' ').trim());
            currentLine = [];
          }
          if (str.trim()) currentLine.push(str.trim());
          if (y !== null) lastY = y;
        }
        if (currentLine.length) lines.push(currentLine.join(' ').trim());
        const text = lines.filter(Boolean).join('\n').trim();
        totalChars += text.length;
        if (totalChars > d.maxChars) {
          pages.push({ pageNumber, status: 'parse_failed', text: '', issue: '超出单篇 PDF 提取字符上限，后续页未展开。' });
          break;
        }
        pages.push({ pageNumber, status: text.length > 0 ? 'ok' : 'parse_failed', text, ...(text.length === 0 ? { issue: '本页无可提取文本（可能为扫描图）。' } : {}) });
      } catch {
        pages.push({ pageNumber, status: 'parse_failed', text: '', issue: '本页解析失败。' });
      } finally {
        if (page) page.cleanup();
      }
    }
    parentPort.postMessage({ ok: true, totalPages: pdf.numPages, pages });
  } finally {
    await task.destroy();
  }
})().catch(() => parentPort.postMessage({ ok: false, code: 'pdf_parse_failed' }));
`;

export function buildPdfExtractedPagesSnapshot(
  rawPages: ReadonlyArray<{ pageNumber: number; status: "ok" | "parse_failed"; text: string; issue?: string }>,
  totalPages = rawPages.length,
  capturedAt = new Date().toISOString(),
): PdfExtractedPagesSnapshot {
  const parts: string[] = [];
  const pages: PdfExtractedPage[] = [];
  const failedPages: number[] = [];
  let offset = 0;

  for (const raw of rawPages) {
    const header = `--- Page ${raw.pageNumber} ---\n`;
    const body = raw.status === "ok" ? raw.text : `[Page ${raw.pageNumber} parse_failed: ${raw.issue ?? "无法提取文本"}]`;
    const chunk = `${header}${body}\n\n`;
    const startOffset = offset;
    const endOffset = startOffset + chunk.length;
    offset = endOffset;
    parts.push(chunk);
    if (raw.status === "parse_failed") failedPages.push(raw.pageNumber);
    pages.push({
      pageNumber: raw.pageNumber,
      status: raw.status,
      text: body,
      startOffset,
      endOffset,
      ...(raw.issue ? { issue: raw.issue } : {}),
    });
  }

  const fullText = parts.join("");
  const sha256 = createHash("sha256").update(Buffer.from(fullText, "utf8")).digest("hex");
  return PdfExtractedPagesSnapshotSchema.parse({
    snapshotKind: "pdf_extracted_pages_v1",
    extractorVersion: EXTRACTOR_VERSION,
    capturedAt,
    totalPages,
    failedPages,
    fullText,
    sha256,
    pages,
  });
}

/**
 * Extracts deterministic page-mapped text from a PDF buffer in a resource-bounded
 * Node Worker thread using pdfjs-dist. Per-page parse failures are recorded honestly
 * in `failedPages` rather than silently omitted.
 */
export async function extractPdfToPageSnapshot(bytes: Buffer): Promise<PdfExtractedPagesSnapshot> {
  const require = createRequire(import.meta.url);
  const assets = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const result = await new Promise<{ totalPages: number; pages: Array<{ pageNumber: number; status: "ok" | "parse_failed"; text: string; issue?: string }> }>((resolve, reject) => {
    const worker = new Worker(PDF_WORKER_CODE, {
      eval: true,
      env: {},
      execArgv: [],
      resourceLimits: {
        maxOldGenerationSizeMb: 128,
        maxYoungGenerationSizeMb: 16,
        stackSizeMb: 4,
      },
      workerData: {
        bytes,
        engine: pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href,
        maxPages: MAX_PDF_PAGES,
        maxChars: MAX_TOTAL_CHARS,
        ...learningPdfAssetDirectories(assets),
      },
    });
    let settled = false;
    const finish = (err?: Error, value?: { totalPages: number; pages: Array<{ pageNumber: number; status: "ok" | "parse_failed"; text: string; issue?: string }> }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().then(() => (err ? reject(err) : resolve(value!)));
    };
    const timer = setTimeout(() => finish(new RemoteSourceError("pdf_parse_timeout", "PDF 解析超时。", 504)), 25_000);
    worker.once("error", () => finish(new RemoteSourceError("pdf_parse_failed", "PDF 解析失败。", 422)));
    worker.once("exit", () => {
      if (!settled) finish(new RemoteSourceError("pdf_parse_failed", "PDF 解析器异常退出。", 422));
    });
    worker.once("message", (msg: { ok?: boolean; totalPages?: number; pages?: Array<{ pageNumber: number; status: "ok" | "parse_failed"; text: string; issue?: string }> }) => {
      if (!msg.ok || !Array.isArray(msg.pages)) {
        finish(new RemoteSourceError("pdf_parse_failed", "PDF 内容不可读或解析失败。", 422));
        return;
      }
      finish(undefined, { totalPages: msg.totalPages ?? msg.pages.length, pages: msg.pages });
    });
  });

  return buildPdfExtractedPagesSnapshot(result.pages, result.totalPages);
}
