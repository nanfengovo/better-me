import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/types/src/display/api";
import { PdfLocalBinaryDataFactory } from "./pdf-local-assets";
import { reflowPdfText } from "./pdf-text";

if (typeof window !== "undefined") {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export type PdfAtsDiagnosis = "ok" | "vector_outlined" | "scanned_image" | "sparse_text";
export type PdfAtsSeverity = "ok" | "warn" | "critical";

export interface PdfAtsPreflightReport {
  numPages: number;
  extractedCharCount: number;
  clickableLinkCount: number;
  clickableLinks: string[];
  vectorPathOpCount: number;
  rasterImageOpCount: number;
  fontTextOpCount: number;
  diagnosis: PdfAtsDiagnosis;
  severity: PdfAtsSeverity;
}

const TEXT_OPERATORS = new Set<number>(
  [
    pdfjsLib.OPS.showText,
    pdfjsLib.OPS.showSpacedText,
    pdfjsLib.OPS.nextLineShowText,
    pdfjsLib.OPS.nextLineSetSpacingShowText,
  ].filter((op): op is number => typeof op === "number"),
);

const VECTOR_OPERATORS = new Set<number>(
  [
    pdfjsLib.OPS.constructPath,
    pdfjsLib.OPS.moveTo,
    pdfjsLib.OPS.lineTo,
    pdfjsLib.OPS.curveTo,
    pdfjsLib.OPS.curveTo2,
    pdfjsLib.OPS.curveTo3,
    pdfjsLib.OPS.fill,
    pdfjsLib.OPS.eoFill,
    pdfjsLib.OPS.stroke,
    pdfjsLib.OPS.fillStroke,
    pdfjsLib.OPS.eoFillStroke,
    pdfjsLib.OPS.paintFormXObjectBegin,
  ].filter((op): op is number => typeof op === "number"),
);

const RASTER_IMAGE_OPERATORS = new Set<number>(
  [
    pdfjsLib.OPS.paintImageXObject,
    pdfjsLib.OPS.paintImageXObjectRepeat,
    pdfjsLib.OPS.paintInlineImageXObject,
    pdfjsLib.OPS.paintInlineImageXObjectGroup,
    pdfjsLib.OPS.paintImageMaskXObject,
    pdfjsLib.OPS.paintImageMaskXObjectGroup,
    pdfjsLib.OPS.paintImageMaskXObjectRepeat,
  ].filter((op): op is number => typeof op === "number"),
);

export interface PageOperatorAndLinkMetrics {
  clickableLinkCount: number;
  clickableLinks: string[];
  vectorPathOpCount: number;
  rasterImageOpCount: number;
  fontTextOpCount: number;
}

export async function inspectPdfPageOperatorsAndLinks(
  page: PDFPageProxy,
  existingOperatorList?: { fnArray: ArrayLike<number> },
): Promise<PageOperatorAndLinkMetrics> {
  let clickableLinkCount = 0;
  const clickableLinks: string[] = [];
  let vectorPathOpCount = 0;
  let rasterImageOpCount = 0;
  let fontTextOpCount = 0;

  try {
    const annotations = await page.getAnnotations();
    for (const annot of annotations) {
      if (!annot || typeof annot !== "object") continue;
      const rec = annot as { subtype?: unknown; url?: unknown; unsafeUrl?: unknown };
      if (rec.subtype !== "Link") continue;
      const target =
        typeof rec.url === "string" && rec.url.trim()
          ? rec.url.trim()
          : typeof rec.unsafeUrl === "string" && rec.unsafeUrl.trim()
            ? rec.unsafeUrl.trim()
            : "";
      if (target) {
        clickableLinkCount += 1;
        if (!clickableLinks.includes(target) && clickableLinks.length < 24) {
          clickableLinks.push(target);
        }
      }
    }
  } catch {
    // Non-fatal annotation read failure
  }

  try {
    const opList = existingOperatorList ?? (await page.getOperatorList());
    const fnArray = opList.fnArray;
    for (let i = 0; i < fnArray.length; i += 1) {
      const op = fnArray[i]!;
      if (TEXT_OPERATORS.has(op)) fontTextOpCount += 1;
      else if (RASTER_IMAGE_OPERATORS.has(op)) rasterImageOpCount += 1;
      else if (VECTOR_OPERATORS.has(op)) vectorPathOpCount += 1;
    }
  } catch {
    // Non-fatal operator list failure
  }

  return {
    clickableLinkCount,
    clickableLinks,
    vectorPathOpCount,
    rasterImageOpCount,
    fontTextOpCount,
  };
}

export function classifyPdfAtsPreflight(input: {
  numPages: number;
  extractedCharCount: number;
  clickableLinkCount: number;
  clickableLinks: readonly string[];
  vectorPathOpCount: number;
  rasterImageOpCount: number;
  fontTextOpCount: number;
  mentionsContactOrUrl?: boolean;
}): PdfAtsPreflightReport {
  const {
    numPages,
    extractedCharCount,
    clickableLinkCount,
    clickableLinks,
    vectorPathOpCount,
    rasterImageOpCount,
    fontTextOpCount,
    mentionsContactOrUrl = false,
  } = input;

  let diagnosis: PdfAtsDiagnosis;
  let severity: PdfAtsSeverity;

  if (extractedCharCount < 20) {
    if (rasterImageOpCount > 0 && vectorPathOpCount < Math.max(20, rasterImageOpCount * 8)) {
      diagnosis = "scanned_image";
    } else {
      diagnosis = "vector_outlined";
    }
    severity = "critical";
  } else if (extractedCharCount < 80) {
    diagnosis = "sparse_text";
    severity = "warn";
  } else {
    diagnosis = "ok";
    severity = clickableLinkCount === 0 && mentionsContactOrUrl ? "warn" : "ok";
  }

  return {
    numPages,
    extractedCharCount,
    clickableLinkCount,
    clickableLinks: [...clickableLinks].slice(0, 24),
    vectorPathOpCount,
    rasterImageOpCount,
    fontTextOpCount,
    diagnosis,
    severity,
  };
}

export async function inspectPdfBytesAtsReadability(bytes: Uint8Array): Promise<{
  report: PdfAtsPreflightReport;
  extractedText: string;
}> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: typeof window === "undefined",
    useSystemFonts: true,
    useWorkerFetch: false,
    verbosity: 0,
    BinaryDataFactory: PdfLocalBinaryDataFactory,
  });

  try {
    const pdf: PDFDocumentProxy = await loadingTask.promise;
    const textChunks: string[] = [];
    const clickableLinks: string[] = [];
    let clickableLinkCount = 0;
    let vectorPathOpCount = 0;
    let rasterImageOpCount = 0;
    let fontTextOpCount = 0;

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      try {
        const content = await page.getTextContent();
        const text = reflowPdfText(content.items.filter((item) => "str" in item)).trim();
        if (text) textChunks.push(text);
        const metrics = await inspectPdfPageOperatorsAndLinks(page);
        clickableLinkCount += metrics.clickableLinkCount;
        for (const link of metrics.clickableLinks) {
          if (!clickableLinks.includes(link) && clickableLinks.length < 24) {
            clickableLinks.push(link);
          }
        }
        vectorPathOpCount += metrics.vectorPathOpCount;
        rasterImageOpCount += metrics.rasterImageOpCount;
        fontTextOpCount += metrics.fontTextOpCount;
      } finally {
        page.cleanup();
      }
    }

    const extractedText = textChunks.join("\n\n");
    const extractedCharCount = extractedText.replace(/\s/g, "").length;
    const mentionsContactOrUrl = /(?:https?:\/\/|github\.com\/|@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i.test(extractedText);

    return {
      extractedText,
      report: classifyPdfAtsPreflight({
        numPages: pdf.numPages,
        extractedCharCount,
        clickableLinkCount,
        clickableLinks,
        vectorPathOpCount,
        rasterImageOpCount,
        fontTextOpCount,
        mentionsContactOrUrl,
      }),
    };
  } finally {
    await loadingTask.destroy();
  }
}

export async function inspectPdfFileAtsReadability(file: File): Promise<{
  report: PdfAtsPreflightReport;
  extractedText: string;
}> {
  const buffer = await file.arrayBuffer();
  return inspectPdfBytesAtsReadability(new Uint8Array(buffer));
}
