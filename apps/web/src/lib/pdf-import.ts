import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { ExtractedFileResult } from "./file-parsers";
import { classifyPdfAtsPreflight, inspectPdfPageOperatorsAndLinks } from "./pdf-ats-preflight";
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
export async function extractFromPdf(file: File): Promise<ExtractedFileResult> {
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
  const clickableLinks: string[] = [];
  let clickableLinkCount = 0;
  let vectorPathOpCount = 0;
  let rasterImageOpCount = 0;
  let fontTextOpCount = 0;

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const { text, needsVision } = await readPdfPageText(page);
    if (text) textChunks.push(text);
    if (needsVision) visionPageNumbers.push(pageNum);
    const metrics = await inspectPdfPageOperatorsAndLinks(page);
    clickableLinkCount += metrics.clickableLinkCount;
    for (const link of metrics.clickableLinks) {
      if (!clickableLinks.includes(link) && clickableLinks.length < 24) clickableLinks.push(link);
    }
    vectorPathOpCount += metrics.vectorPathOpCount;
    rasterImageOpCount += metrics.rasterImageOpCount;
    fontTextOpCount += metrics.fontTextOpCount;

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

  const mentionsContactOrUrl = /(?:https?:\/\/|github\.com\/|@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i.test(combinedText);
  const pdfAtsPreflight = classifyPdfAtsPreflight({
    numPages,
    extractedCharCount: charCount,
    clickableLinkCount,
    clickableLinks,
    vectorPathOpCount,
    rasterImageOpCount,
    fontTextOpCount,
    mentionsContactOrUrl,
  });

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
    pdfAtsPreflight,
  };
}
