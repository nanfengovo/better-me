import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import mammoth from "mammoth";
import { readResumeImage, resolveImageCrop } from "./resume-image";
import { reflowPdfText } from "./pdf-text";
import { PdfLocalBinaryDataFactory } from "./pdf-local-assets";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/types/src/display/api";

// Register the worker as a Vite asset so linked dependencies are served safely
// in development and the matching, local worker is emitted for production.
// Keep both builds legacy: desktop Chromium may lack newer typed-array APIs,
// and compatibility polyfills in the page do not cover a separate worker realm.
if (typeof window !== "undefined") {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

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
      return extractFromPdf(file);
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

/**
 * Convert a PDF.js image object to a base64 Data URL.
 */
function convertPdfImageObjToDataUrl(imageObj: any): string | null {
  if (!imageObj) return null;
  try {
    const width = Number(imageObj.width);
    const height = Number(imageObj.height);
    if (!width || !height || width < 48 || height < 48) return null;

    // Filter out thin divider lines or banners
    const ratio = width / height;
    if (ratio < 0.4 || ratio > 2.5) return null;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    if (imageObj.bitmap && typeof ctx.drawImage === "function") {
      ctx.drawImage(imageObj.bitmap, 0, 0);
      return canvas.toDataURL("image/jpeg", 0.92);
    }

    if (imageObj.data) {
      const imgData = ctx.createImageData(width, height);
      const data = imageObj.data;
      const dataLen = data.length;

      if (dataLen === width * height * 4) {
        imgData.data.set(data);
      } else if (dataLen === width * height * 3) {
        let src = 0;
        for (let dst = 0; dst < imgData.data.length; dst += 4) {
          imgData.data[dst] = data[src++];
          imgData.data[dst + 1] = data[src++];
          imgData.data[dst + 2] = data[src++];
          imgData.data[dst + 3] = 255;
        }
      } else if (dataLen === width * height) {
        let src = 0;
        for (let dst = 0; dst < imgData.data.length; dst += 4) {
          const val = data[src++];
          imgData.data[dst] = val;
          imgData.data[dst + 1] = val;
          imgData.data[dst + 2] = val;
          imgData.data[dst + 3] = 255;
        }
      } else {
        return null;
      }

      ctx.putImageData(imgData, 0, 0);
      return canvas.toDataURL("image/jpeg", 0.92);
    }
  } catch (err) {
    console.warn("Failed to convert PDF image object:", err);
  }
  return null;
}

/**
 * Extracts embedded image objects from a PDF page using operator lists.
 */
async function extractEmbeddedImagesFromPdfPage(page: any): Promise<string[]> {
  const images: string[] = [];
  try {
    const opList = await page.getOperatorList();
    const fnArray = opList.fnArray;
    const argsArray = opList.argsArray;
    const seenKeys = new Set<string>();

    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i];
      if (
        fn === pdfjsLib.OPS.paintImageXObject ||
        fn === pdfjsLib.OPS.paintInlineImageXObject ||
        fn === pdfjsLib.OPS.paintImageMaskXObject
      ) {
        const objId = argsArray[i]?.[0];
        if (!objId || seenKeys.has(objId)) continue;
        seenKeys.add(objId);

        try {
          const imgObj = await new Promise((resolve) => {
            try {
              if (page.objs && typeof page.objs.get === "function") {
                const res = page.objs.get(objId, (data: any) => resolve(data));
                if (res !== undefined) resolve(res);
              } else {
                resolve(null);
              }
            } catch {
              resolve(null);
            }
            setTimeout(() => resolve(null), 300);
          });

          if (imgObj) {
            const dataUrl = convertPdfImageObjToDataUrl(imgObj);
            if (dataUrl) {
              images.push(dataUrl);
            }
          }
        } catch {
          // ignore individual image read error
        }
      }
    }
  } catch (err) {
    console.warn("Operator list image extraction skipped:", err);
  }
  return images;
}

/**
 * Detects if a canvas region is likely a photograph (not empty whitespace or plain text).
 */
function isPhotographicRegion(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  try {
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;
    const totalPixels = width * height;
    if (totalPixels < 100) return false;

    const step = Math.max(1, Math.floor(totalPixels / 1200));
    let sampleCount = 0;
    let sumR = 0, sumG = 0, sumB = 0;
    let coloredPixels = 0;
    let nonWhitePixels = 0;

    for (let i = 0; i < data.length; i += step * 4) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      const a = data[i + 3] ?? 255;

      if (a < 50) continue;

      sampleCount++;
      sumR += r;
      sumG += g;
      sumB += b;

      if (r < 240 || g < 240 || b < 240) {
        nonWhitePixels++;
      }

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      if (maxC - minC > 16) {
        coloredPixels++;
      }
    }

    if (sampleCount === 0) return false;

    const nonWhiteRatio = nonWhitePixels / sampleCount;
    if (nonWhiteRatio < 0.15) return false;

    const meanR = sumR / sampleCount;
    const meanG = sumG / sampleCount;
    const meanB = sumB / sampleCount;

    let varSum = 0;
    for (let i = 0; i < data.length; i += step * 4) {
      const dr = (data[i] ?? 0) - meanR;
      const dg = (data[i + 1] ?? 0) - meanG;
      const db = (data[i + 2] ?? 0) - meanB;
      varSum += dr * dr + dg * dg + db * db;
    }
    const variance = varSum / sampleCount;
    const colorRatio = coloredPixels / sampleCount;

    return variance > 500 && (colorRatio > 0.10 || nonWhiteRatio > 0.35);
  } catch {
    return false;
  }
}

/**
 * Scans standard resume candidate regions on Page 1 canvas to detect photo crops.
 */
function detectAndCropPhotosFromPageCanvas(sourceCanvas: HTMLCanvasElement): string[] {
  const candidates: string[] = [];
  try {
    const W = sourceCanvas.width;
    const H = sourceCanvas.height;

    // Typical resume photo regions in standard 1寸/2寸 proportions
    const regions = [
      { x: 0.70, y: 0.025, w: 0.24, h: 0.20 }, // Top Right outer
      { x: 0.62, y: 0.025, w: 0.24, h: 0.20 }, // Top Right inner
      { x: 0.04, y: 0.025, w: 0.24, h: 0.20 }, // Top Left outer
      { x: 0.04, y: 0.035, w: 0.28, h: 0.22 }, // Top Left sidebar
    ];

    for (const r of regions) {
      const rx = Math.round(W * r.x);
      const ry = Math.round(H * r.y);
      const rw = Math.round(W * r.w);
      const rh = Math.round(H * r.h);

      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = rw;
      cropCanvas.height = rh;
      const cropCtx = cropCanvas.getContext("2d");
      if (!cropCtx) continue;

      cropCtx.drawImage(sourceCanvas, rx, ry, rw, rh, 0, 0, rw, rh);

      if (isPhotographicRegion(cropCtx, rw, rh)) {
        candidates.push(cropCanvas.toDataURL("image/jpeg", 0.92));
        if (candidates.length >= 2) break;
      }
    }
  } catch (e) {
    console.warn("Canvas photo candidate detection error:", e);
  }
  return candidates;
}

/**
 * PDF text extraction with layout-aware line grouping + avatar detection + canvas rendering
 */
async function extractFromPdf(file: File): Promise<ExtractedFileResult> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
    useSystemFonts: true,
    useWorkerFetch: false,
    BinaryDataFactory: PdfLocalBinaryDataFactory,
  });

  try {
    return await extractPdfPages(await loadingTask.promise, file.name);
  } finally {
    await loadingTask.destroy();
  }
}

const imageOperators = new Set<number>([
  pdfjsLib.OPS.paintImageXObject, pdfjsLib.OPS.paintImageXObjectRepeat,
  pdfjsLib.OPS.paintInlineImageXObject, pdfjsLib.OPS.paintInlineImageXObjectGroup,
  pdfjsLib.OPS.paintImageMaskXObject, pdfjsLib.OPS.paintImageMaskXObjectGroup,
  pdfjsLib.OPS.paintImageMaskXObjectRepeat,
]);

async function readPdfPageText(page: PDFPageProxy) {
  try {
    const content = await page.getTextContent();
    const text = reflowPdfText(content.items.filter(item => "str" in item)).trim();
    const nonWsLen = text.replace(/\s/g, "").length;
    const lineCount = text ? text.split("\n").filter(Boolean).length : 0;
    // Rich digital-text pages (>= 120 non-ws chars or >= 50 chars across >= 3 distinct lines) need no vision pass.
    if (nonWsLen >= 120 || (nonWsLen >= 50 && lineCount >= 3)) return { text, needsVision: false };
    const operators = await page.getOperatorList();
    // Mixed scanned PDFs per page: sparse header/watermark text (< 120 chars on <= 2 lines) accompanied by
    // raster image operators still flags this specific page for vision recognition while retaining extracted text.
    const hasRasterImage = operators.fnArray.some(op => imageOperators.has(op));
    const needsVision = text ? hasRasterImage : operators.fnArray.length > 0;
    return { text, needsVision };
  } catch {
    return { text: "", needsVision: true };
  }
}

async function extractPdfPages(pdf: PDFDocumentProxy, fileName: string): Promise<ExtractedFileResult> {
  const numPages = pdf.numPages;
  const textChunks: string[] = [];
  const pageImages: string[] = [];
  const detectedAvatars: string[] = [];
  const visionPageNumbers: number[] = [];
  const missingPreviews: number[] = [];

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const { text, needsVision } = await readPdfPageText(page);
    if (text) textChunks.push(text);
    if (needsVision) visionPageNumbers.push(pageNum);

    // Render page as image thumbnail for preview, avatar extraction, or high-DPI vision OCR on scanned pages
    try {
      const scale = pageNum === 1 || needsVision ? 1.5 : 1.0;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, viewport }).promise;
      const image = canvas.toDataURL("image/jpeg", 0.85);
      if (!image.startsWith("data:image/")) throw new Error("无法生成页面图像");
      pageImages.push(image);

      if (pageNum === 1) {
        const embedded = await extractEmbeddedImagesFromPdfPage(page);
        detectedAvatars.push(...new Set([...embedded, ...detectAndCropPhotosFromPageCanvas(canvas)]));
      }
    } catch (e) {
      missingPreviews.push(pageNum);
      console.warn("PDF page thumbnail rendering skipped:", e);
    } finally {
      page.cleanup();
    }
  }

  const combinedText = textChunks.join("\n\n");
  const charCount = combinedText.replace(/\s/g, "").length;
  const isScannedPdf = visionPageNumbers.length > 0;
  if (isScannedPdf && missingPreviews.length) {
    throw new Error(`第 ${missingPreviews.join("、")} 页无法生成图像，无法完整识别这份 PDF。请重新导出 PDF 后导入。`);
  }
  if (!charCount && !isScannedPdf) throw new Error("PDF 中没有可读取的正文或页面内容。");

  return {
    fileName,
    fileType: "pdf",
    rawText: combinedText,
    isScannedPdf,
    // A partial preview would mislabel original pages and misalign avatar crops.
    pageImages: missingPreviews.length ? [] : pageImages,
    visionPageNumbers,
    detectedAvatars,
    charCount,
    numPages,
  };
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
