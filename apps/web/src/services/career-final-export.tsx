import { z } from "zod";
import { ResumeTemplate, resolveResumeTemplate } from "../components/ResumeTemplate";
import { BUILTIN_ORIGINAL_TEMPLATE_IDS } from "../components/template-catalog";
import { JSONRESUME_COMMUNITY_TEMPLATES } from "../components/templates/jsonresume-community-catalog";
import type { CareerLayoutFinalExportRequest } from "../components/CareerLayoutPanel";
import { projectedResumeToDocx } from "../lib/docx-export";
import { getResumePrintCss } from "../lib/resume-print";
import { finalArtifactSha256, sameLayoutScope, type FinalLayoutExportArtifact, type LayoutScope } from "../lib/layout-compiler";
import type { StudioRequest } from "./career-studio-client";
import paperCss from "../components/resume-paper.css?raw";
import signatureTemplatesCss from "../components/resume-signature-templates.css?raw";
import themeCss from "../components/resume-themes.css?raw";

const lazyTemplateStyles =
  typeof import.meta.glob === "function"
    ? import.meta.glob<string>("../components/templates/*.css", { query: "?raw", import: "default" })
    : undefined;

const JSONRESUME_COMMUNITY_IDS = new Set<string>(JSONRESUME_COMMUNITY_TEMPLATES.map((t) => t.id));

/**
 * Maps a resolved `templateId` to its single isolated stylesheet filename (or `null` for built-in
 * BetterMe templates styled solely by `resume-paper.css`), strictly preventing cross-template
 * license contamination (e.g. `CC BY-NC-SA 4.0` `rickosborne-theme.css` is NEVER injected into other exports).
 */
export function resolveTemplateStylesheetFile(templateId: string): string | null {
  if (BUILTIN_ORIGINAL_TEMPLATE_IDS.has(templateId)) return null;
  if (templateId === "jsonresume-rickosborne") return "rickosborne-theme.css";
  if (templateId === "community-pandoc" || templateId === "community-mcc108") return "cc-community-themes.css";
  if (templateId === "community-geekplux" || templateId === "community-resume-ng" || templateId === "community-liweitianux") {
    return "lppl-community-themes.css";
  }
  if (templateId === "billryan") return "billryan-theme.css";
  if (templateId === "deedy") return "deedy-theme.css";
  if (templateId.startsWith("best-resume-")) return "best-resume-themes.css";
  if (templateId.startsWith("newfuture")) return "newfuture-theme.css";
  if (templateId.startsWith("rendercv-")) return "rendercv-themes.css";
  if (templateId.startsWith("community-")) return "community-themes.css";
  if (templateId === "jsonresume-stackoverflow" || templateId === "jsonresume-kendall") return "jsonresume-themes.css";
  if (JSONRESUME_COMMUNITY_IDS.has(templateId)) return "jsonresume-community-themes.css";
  if (templateId.startsWith("jsonresume-")) return "jsonresume-extra-themes.css";
  return null;
}

async function defaultLoadTemplateCss(fileName: string): Promise<string> {
  const key = `../components/templates/${fileName}`;
  const loader = lazyTemplateStyles?.[key];
  if (loader) return loader();
  throw new Error(`未找到所选简历模板样式资源：${fileName}`);
}

const responseSchema = z.object({
  operationId: z.string(),
  contextId: z.string(),
  format: z.enum(["pdf", "docx"]),
  contentHash: z.string(),
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  renderedSha256: z.string().regex(/^[a-f0-9]{64}$/),
  artifactBase64: z.string().max(11_000_000),
  renderedPdfBase64: z.string().max(11_000_000).optional(),
  receipt: z
    .object({
      id: z.string(),
      renderer: z.object({ name: z.string(), version: z.string() }).strict(),
      renderedAt: z.string().datetime(),
    })
    .strict(),
  limitations: z.array(z.string()).max(20),
}).strict();

const encode = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
};
const decode = (base64: string) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));

/** Exact existing serializers, not a second resume generator. The Host rejects
 * external image/font resources instead of fetching or silently removing them.
 * Expected text/hrefs are independently captured by the Panel's source DOM. */
export function createCareerFinalExporter(options: {
  contextId: string;
  request: StudioRequest;
  getCurrentScope(): LayoutScope;
  loadTemplateCss?: (fileName: string) => Promise<string> | string;
}) {
  const readTemplateCss = options.loadTemplateCss ?? defaultLoadTemplateCss;
  return async (input: CareerLayoutFinalExportRequest): Promise<FinalLayoutExportArtifact> => {
    const assertCurrent = () => {
      input.signal.throwIfAborted();
      if (!sameLayoutScope(input.scope, options.getCurrentScope())) throw new Error("最终文件原稿版本已失效。");
    };
    assertCurrent();
    let source: Uint8Array, filename: string;
    if (input.format === "docx") {
      const docx = await projectedResumeToDocx(input.resume);
      source = new Uint8Array(await docx.blob.arrayBuffer());
      filename = docx.filename;
    } else {
      const resolvedId = resolveResumeTemplate(input.resume.templateId);
      const { renderToStaticMarkup } = await import("react-dom/server");
      const markup = renderToStaticMarkup(<ResumeTemplate resume={input.resume} templateId={resolvedId} />);
      const templateCssFile = resolveTemplateStylesheetFile(resolvedId);
      const selectedTemplateCss = templateCssFile ? await readTemplateCss(templateCssFile) : "";
      const css = [
        "html,body{margin:0;padding:0}*,*::before,*::after{box-sizing:border-box}ul,ol{margin:0;padding:0;list-style:none}button,input{font:inherit}",
        paperCss,
        ...(selectedTemplateCss ? [selectedTemplateCss] : []),
        themeCss,
        signatureTemplatesCss,
        getResumePrintCss(input.resume),
      ].join("\n");
      if (/<\/style/i.test(css)) throw new Error("打印样式无效，未导出。");
      source = new TextEncoder().encode(
        `<!doctype html><html lang="${input.resume.locale === "en" ? "en" : "zh-CN"}"><head><meta charset="utf-8"><title>BetterMe</title><style>${css}</style></head><body>${markup}</body></html>`,
      );
      filename = `better-me-${input.resume.locale}-${input.operationId.slice(0, 80)}.pdf`;
    }
    assertCurrent();
    const sourceHash = await finalArtifactSha256(source);
    const output = responseSchema.parse(
      await options.request(
        "/layout/export",
        {
          contextId: options.contextId,
          operationId: input.operationId,
          format: input.format,
          contentHash: input.scope.contentHash,
          inputSha256: sourceHash,
          inputBase64: encode(source),
          consent: true,
        },
        input.signal,
      ),
    );
    assertCurrent();
    if (
      output.operationId !== input.operationId ||
      output.contextId !== options.contextId ||
      output.format !== input.format ||
      output.contentHash !== input.scope.contentHash ||
      output.sourceSha256 !== sourceHash
    ) {
      throw new Error("最终文件回执不属于本次输入。");
    }
    const artifact = {
      bytes: decode(output.artifactBase64),
      sha256: input.format === "pdf" ? output.renderedSha256 : output.sourceSha256,
      filename,
    };
    if ((input.format === "docx" && !output.renderedPdfBase64) || (input.format === "pdf" && output.renderedPdfBase64 !== undefined)) {
      throw new Error("最终文件格式回执不匹配。");
    }
    return {
      operationId: input.operationId,
      format: input.format,
      scope: { ...input.scope },
      renderBinding: { ...input.renderBinding },
      artifact,
      ...(output.renderedPdfBase64
        ? {
            renderedPdf: {
              bytes: decode(output.renderedPdfBase64),
              sha256: output.renderedSha256,
              filename: filename.replace(/\.docx$/i, "-rendered.pdf"),
            },
          }
        : {}),
      receipt: output.receipt,
    };
  };
}
