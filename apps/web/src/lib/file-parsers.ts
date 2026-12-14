import { readResumeImage, resolveImageCrop } from "./resume-image";
import type { PdfAtsPreflightReport } from "./pdf-ats-preflight";

export interface ExtractedFileResult {
  fileName: string;
  fileType: "pdf" | "docx" | "doc" | "html" | "md" | "txt" | "json" | "image" | "unknown";
  rawText: string;
  isScannedPdf: boolean;
  pageImages: string[];
  detectedAvatars: string[];
  charCount: number;
  numPages?: number;
  /** Original one-based PDF page numbers whose visual content needs recognition. */
  visionPageNumbers?: number[];
  /** Deterministic ATS text-layer, vector-outline, and clickable-link audit for PDF files. */
  pdfAtsPreflight?: PdfAtsPreflightReport;
}

/**
 * Extracts plain text and structure from uploaded resume files:
 * Supports: .pdf, .docx, .doc, .html/.htm, .md, .txt, .json
 */
export async function extractTextFromFile(file: File): Promise<ExtractedFileResult> {
  const fileName = file.name;
  const ext = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();

  switch (ext) {
    case ".jpg":
    case ".jpeg":
    case ".png":
    case ".webp": {
      const pageImage = await readResumeImage(file);
      return { fileName, fileType: "image", rawText: "", isScannedPdf: false, pageImages: [pageImage], detectedAvatars: [], charCount: 0, numPages: 1 };
    }
    case ".pdf":
      return (await import("./pdf-import")).extractFromPdf(file);
    case ".docx":
      return extractFromDocx(file);
    case ".doc":
      return extractFromDoc(file);
    case ".html":
    case ".htm":
      return extractFromHtml(file);
    case ".md":
    case ".markdown":
      return extractFromPlainText(file, "md");
    case ".txt":
      return extractFromPlainText(file, "txt");
    case ".json":
      return extractFromPlainText(file, "json");
    default:
      throw new Error("暂不支持此文件格式。请选择 PDF、DOCX、DOC、HTML、Markdown、TXT、JSON 或 JPG / PNG / WebP 图片。");
  }
}

function decodeBasicHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

/**
 * Converts Mammoth HTML output into structured plain text while preserving `<table>`
 * row/cell topology (`cell1 | cell2 | cell3`), bullet lists, and block boundaries
 * without requiring browser DOMParser (safe in both browser and Node runtimes).
 */
export function docxHtmlToStructuredText(html: string): string {
  if (!html.trim()) return "";
  const stripInlineTags = (fragment: string) =>
    decodeBasicHtmlEntities(
      fragment
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|div|li|h[1-6])>/gi, "\n")
        .replace(/<li\b[^>]*>/gi, "• ")
        .replace(/<[^>]+>/g, ""),
    )
      .split("\n")
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);

  const withTablesFormatted = html.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_tableMatch, tableInner: string) => {
    const rows: string[] = [];
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trMatch: RegExpExecArray | null;
    while ((trMatch = trRe.exec(tableInner)) !== null) {
      const rowInner = trMatch[1] ?? "";
      const cells: string[] = [];
      const cellRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellRe.exec(rowInner)) !== null) {
        const lines = stripInlineTags(cellMatch[1] ?? "");
        if (lines.length > 0) {
          cells.push(lines.join(" "));
        }
      }
      if (cells.length > 0) {
        rows.push(cells.join(" | "));
      }
    }
    return `\n${rows.join("\n")}\n`;
  });

  const blocks = withTablesFormatted
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/(?:p|div|section|article|h[1-6]|ul|ol|tr|blockquote)>/gi, "\n");

  return decodeBasicHtmlEntities(blocks.replace(/<[^>]+>/g, ""))
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/**
 * Word DOCX extraction via single-pass Mammoth HTML conversion (preserving `<table>` rows/cells + embedded avatars)
 */
async function extractFromDocx(file: File): Promise<ExtractedFileResult> {
  const arrayBuffer = await file.arrayBuffer();
  try {
    const { default: mammoth } = await import("mammoth");
    const detectedAvatars: string[] = [];
    let rawText = "";
    try {
      type MammothImageInput = { contentType: string; read(encoding: "base64"): Promise<string> };
      const mammothWithHtml = mammoth as unknown as {
        convertToHtml(
          input: { arrayBuffer: ArrayBuffer },
          options?: { convertImage?: unknown },
        ): Promise<{ value: string }>;
        images?: { imgElement?: (handler: (image: MammothImageInput) => Promise<{ src: string }>) => unknown };
      };
      const htmlResult = await mammothWithHtml.convertToHtml(
        { arrayBuffer },
        {
          convertImage: mammothWithHtml.images?.imgElement?.(async (image) => {
            const buffer = await image.read("base64");
            return {
              src: `data:${image.contentType};base64,${buffer}`,
            };
          }),
        },
      );
      const imgRegex = /<img[^>]+src=["'](data:image\/[^"']+)["']/gi;
      let m: RegExpExecArray | null;
      while ((m = imgRegex.exec(htmlResult.value)) !== null) {
        if (m[1] && m[1].length > 1200) {
          detectedAvatars.push(m[1]);
        }
      }
      rawText = docxHtmlToStructuredText(htmlResult.value);
    } catch (e) {
      console.warn("DOCX HTML 提取回退至纯文本:", e);
    }

    if (!rawText) {
      const fallback = await mammoth.extractRawText({ arrayBuffer });
      rawText = fallback.value.trim();
    }

    return {
      fileName: file.name,
      fileType: "docx",
      rawText,
      isScannedPdf: false,
      pageImages: [],
      detectedAvatars,
      charCount: rawText.length,
    };
  } catch (err) {
    throw new Error(`DOCX 解析失败: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/**
 * Word DOC (Legacy binary 97-2003 format) fallback
 */
async function extractFromDoc(file: File): Promise<ExtractedFileResult> {
  // Mammoth occasionally parses simple binary doc files, otherwise fallback to text extraction
  try {
    const arrayBuffer = await file.arrayBuffer();
    const { default: mammoth } = await import("mammoth");
    const result = await mammoth.extractRawText({ arrayBuffer });
    if (result.value.trim().length > 20) {
      return {
        fileName: file.name,
        fileType: "doc",
        rawText: result.value.trim(),
        isScannedPdf: false,
        pageImages: [],
        detectedAvatars: [],
        charCount: result.value.trim().length,
      };
    }
  } catch {
    // ignore mammoth error on binary doc
  }

  // Fallback: read text streams from binary file
  const text = await file.text();
  const readableText = text
    // eslint-disable-next-line no-control-regex -- Legacy DOC text recovery intentionally strips binary control characters while preserving line breaks and tabs.
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, " ")
    .replace(/\s{2,}/g, "\n")
    .trim();

  return {
    fileName: file.name,
    fileType: "doc",
    rawText: readableText,
    isScannedPdf: false,
    pageImages: [],
    detectedAvatars: [],
    charCount: readableText.length,
  };
}

/**
 * HTML resume extraction with DOM formatting and image extraction
 */
async function extractFromHtml(file: File): Promise<ExtractedFileResult> {
  const htmlContent = await file.text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlContent, "text/html");

  const detectedAvatars: string[] = [];
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src");
    if (src && (src.startsWith("data:image/") || src.startsWith("http") || src.startsWith("blob:"))) {
      detectedAvatars.push(src);
    }
  });

  // Remove scripts, styles, metadata
  doc.querySelectorAll("script, style, link, meta, noscript").forEach((el) => el.remove());

  // Replace block elements with line breaks before text extraction
  const blocks = doc.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, tr, div, section, article");
  blocks.forEach((el) => {
    el.prepend(document.createTextNode("\n"));
    el.append(document.createTextNode("\n"));
  });

  const rawText = (doc.body.textContent || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");

  return {
    fileName: file.name,
    fileType: "html",
    rawText,
    isScannedPdf: false,
    pageImages: [],
    detectedAvatars,
    charCount: rawText.length,
  };
}

/**
 * Plain text / Markdown / JSON extraction
 */
async function extractFromPlainText(
  file: File,
  type: "md" | "txt" | "json" | "unknown",
): Promise<ExtractedFileResult> {
  const rawText = (await file.text()).trim();
  return {
    fileName: file.name,
    fileType: type,
    rawText,
    isScannedPdf: false,
    pageImages: [],
    detectedAvatars: [],
    charCount: rawText.length,
  };
}

/**
 * Crops a sub-region from an image data URL (e.g. Page 1 canvas screenshot)
 * using percentage coordinates (0-100) or pixel coordinates.
 */
export async function cropImageRegion(
  sourceImageUrl: string,
  rect: { x: number; y: number; width: number; height: number },
  isPercentage = true,
  outputType: "image/jpeg" | "image/png" = "image/jpeg",
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const { x: clampedX, y: clampedY, width: clampedW, height: clampedH } = resolveImageCrop(rect, img.width, img.height, isPercentage);

        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(clampedW));
        canvas.height = Math.max(1, Math.round(clampedH));
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("浏览器无法创建图片裁剪画布，请重试。"));
          return;
        }

        ctx.drawImage(
          img,
          clampedX,
          clampedY,
          clampedW,
          clampedH,
          0,
          0,
          canvas.width,
          canvas.height,
        );
        resolve(canvas.toDataURL(outputType, 0.92));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error("Failed to load source image for cropping"));
    img.src = sourceImageUrl;
  });
}

/**
 * Crops a normalized bounding box [ymin, xmin, ymax, xmax] (0-1000 scale, as returned by Gemini Vision)
 * from a Page 1 image data URL.
 */
export async function cropBboxFromImage(
  sourceImageUrl: string,
  bbox: [number, number, number, number] | number[],
): Promise<string> {
  const [ymin, xmin, ymax, xmax] = bbox;
  return cropImageRegion(
    sourceImageUrl,
    {
      x: (xmin ?? 0) / 10,
      y: (ymin ?? 0) / 10,
      width: ((xmax ?? 1000) - (xmin ?? 0)) / 10,
      height: ((ymax ?? 1000) - (ymin ?? 0)) / 10,
    },
    true,
  );
}
