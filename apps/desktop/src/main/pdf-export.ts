import { app, dialog, type BrowserWindow } from "electron";
import path from "node:path";

export interface ExportedPdfPreflight {
  hasFontResources: boolean;
  linkCount: number;
  warning?: string;
}

export type PdfExportResult =
  | { ok: true; filePath: string; preflight?: ExportedPdfPreflight }
  | { ok: false; cancelled?: boolean; error?: string };

export function inspectExportedPdfBytes(pdfBuffer: Uint8Array): ExportedPdfPreflight {
  const raw = Buffer.from(pdfBuffer.buffer, pdfBuffer.byteOffset, pdfBuffer.byteLength).toString("latin1");
  const hasFontResources = /\/Type\s*\/Font\b|\/FontDescriptor\b|\/BaseFont\b/.test(raw);
  const linkCount = (raw.match(/\/Subtype\s*\/Link\b/g) ?? []).length;
  const hasFormXObject = /\/Subtype\s*\/Form\b/.test(raw);
  const warning = !hasFontResources && hasFormXObject
    ? "导出的 PDF 未检测到内嵌字体文字层（可能被系统打印驱动转为矢量路径），建议用 ATS 诊断工具核验文字可提取性。"
    : !hasFontResources
      ? "导出的 PDF 未检测到标准字体字典，请在投递前用 ATS 诊断工具验证文字层可提取性。"
      : undefined;
  return { hasFontResources, linkCount, ...(warning ? { warning } : {}) };
}

export function sanitizePdfFilename(suggested?: string): string {
  const cleaned = (suggested ?? "resume")
    .trim()
    .replace(/\.pdf$/i, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, 80)
    .trim();
  return `${cleaned || "resume"}.pdf`;
}

export async function exportWindowToPdf(win: BrowserWindow | null, suggestedFilename?: unknown): Promise<PdfExportResult> {
  if (!win || win.isDestroyed()) {
    return { ok: false, error: "当前窗口不可用。" };
  }
  const defaultName = sanitizePdfFilename(typeof suggestedFilename === "string" ? suggestedFilename : undefined);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: "导出简历 PDF",
    defaultPath: path.join(app.getPath("documents"), defaultName),
    filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
  });
  if (canceled || !filePath) {
    return { ok: false, cancelled: true };
  }
  if (win.isDestroyed() || win.webContents.isDestroyed()) {
    return { ok: false, error: "当前窗口已关闭。" };
  }
  try {
    const pdfBuffer = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: "A4",
      generateTaggedPDF: true,
    });
    const preflight = inspectExportedPdfBytes(pdfBuffer);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(filePath, pdfBuffer);
    return { ok: true, filePath, preflight };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "导出 PDF 失败。" };
  }
}
