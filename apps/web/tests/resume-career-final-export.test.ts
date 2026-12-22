import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { createDemoFactBase, createDefaultResumeView, projectResume } from "@better-me/core";

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css?raw")) {
      const cleanUrl = url.slice(0, -"?raw".length);
      const rawCss = readFileSync(new URL(cleanUrl), "utf8");
      return {
        format: "module",
        source: `export default ${JSON.stringify(rawCss)};`,
        shortCircuit: true,
      };
    }
    if (url.endsWith(".css")) {
      return { format: "module", source: "export {};", shortCircuit: true };
    }
    if (url.includes(".mjs?url")) {
      return { format: "module", source: 'export default "/mock-pdf-worker.mjs";', shortCircuit: true };
    }
    return next(url, context);
  },
});

const { RESUME_TEMPLATES } = await import("../src/components/ResumeTemplate.tsx");
const { createCareerFinalExporter, resolveTemplateStylesheetFile } = await import("../src/services/career-final-export.tsx");
const { docxHtmlToStructuredText } = await import("../src/lib/file-parsers.ts");

after(() => {
  hooks.deregister();
});

test("resolveTemplateStylesheetFile maps every template to its single stylesheet and isolates CC BY-NC-SA rickosborne-theme.css", () => {
  assert.equal(resolveTemplateStylesheetFile("zh-classic"), null);
  assert.equal(resolveTemplateStylesheetFile("en-ats"), null);
  assert.equal(resolveTemplateStylesheetFile("ivory-executive"), null);
  assert.equal(resolveTemplateStylesheetFile("jsonresume-rickosborne"), "rickosborne-theme.css");
  assert.equal(resolveTemplateStylesheetFile("rendercv-classic"), "rendercv-themes.css");
  assert.equal(resolveTemplateStylesheetFile("billryan"), "billryan-theme.css");
  assert.equal(resolveTemplateStylesheetFile("deedy"), "deedy-theme.css");

  for (const tpl of RESUME_TEMPLATES) {
    const file = resolveTemplateStylesheetFile(tpl.id);
    if (tpl.id !== "jsonresume-rickosborne") {
      assert.notEqual(
        file,
        "rickosborne-theme.css",
        `non-rickosborne template ${tpl.id} must never pull CC BY-NC-SA rickosborne-theme.css`,
      );
    }
    if (file !== null) {
      const diskPath = new URL(`../src/components/templates/${file}`, import.meta.url);
      const css = readFileSync(diskPath, "utf8");
      assert.ok(css.length > 50, `stylesheet ${file} for ${tpl.id} must exist on disk`);
    }
  }
});

test("createCareerFinalExporter injects only the selected template CSS into exported PDF HTML", async () => {
  const factBase = createDemoFactBase("2026-01-01T00:00:00.000Z");
  const baseView = createDefaultResumeView(factBase, factBase.updatedAt);
  const scope = { ownerId: "owner-1", sessionGeneration: 1, revision: "1", documentId: "doc-1", viewId: baseView.id, contentHash: "hash-1" };

  let capturedHtml = "";
  const loadedFiles: string[] = [];

  const exporter = createCareerFinalExporter({
    contextId: "ctx-1",
    getCurrentScope: () => scope,
    loadTemplateCss: (fileName) => {
      loadedFiles.push(fileName);
      return readFileSync(new URL(`../src/components/templates/${fileName}`, import.meta.url), "utf8");
    },
    request: async (_path, body) => {
      const payload = body as { inputBase64: string; inputSha256: string; contentHash: string; operationId: string; contextId: string };
      capturedHtml = Buffer.from(payload.inputBase64, "base64").toString("utf8");
      return {
        operationId: payload.operationId,
        contextId: payload.contextId,
        format: "pdf",
        contentHash: payload.contentHash,
        sourceSha256: payload.inputSha256,
        renderedSha256: payload.inputSha256,
        artifactBase64: payload.inputBase64,
        receipt: {
          id: "rcpt-1",
          renderer: { name: "test-renderer", version: "1.0.0" },
          renderedAt: "2026-01-01T00:00:00.000Z",
        },
        limitations: [],
      };
    },
  });

  // 1. Built-in zh-classic loads 0 community template CSS files and contains zero rickosborne rules
  const zhResume = projectResume(factBase, { ...baseView, templateId: "zh-classic" });
  await exporter({
    operationId: "op-zh",
    format: "pdf",
    resume: zhResume,
    scope,
    renderBinding: { candidateId: "cand-zh", fingerprint: "fp-zh" },
    signal: new AbortController().signal,
  });
  assert.deepEqual(loadedFiles, []);
  assert.equal(capturedHtml.includes(".tpl-jr-rickosborne"), false);

  // Signature originals use their bundled local CSS, not a community adapter.
  const signatureResume = projectResume(factBase, { ...baseView, templateId: "ivory-executive" });
  await exporter({
    operationId: "op-signature",
    format: "pdf",
    resume: signatureResume,
    scope,
    renderBinding: { candidateId: "cand-signature", fingerprint: "fp-signature" },
    signal: new AbortController().signal,
  });
  assert.deepEqual(loadedFiles, []);
  assert.match(capturedHtml, /class="[^"]*resume-template-ivory-executive/);
  assert.ok(capturedHtml.includes(".resume-template-ivory-executive"));
  assert.equal(capturedHtml.includes(".tpl-jr-rickosborne"), false);

  // 2. RenderCV loads ONLY rendercv-themes.css and never rickosborne-theme.css
  const rendercvResume = projectResume(factBase, { ...baseView, templateId: "rendercv-classic" });
  await exporter({
    operationId: "op-rcv",
    format: "pdf",
    resume: rendercvResume,
    scope,
    renderBinding: { candidateId: "cand-rcv", fingerprint: "fp-rcv" },
    signal: new AbortController().signal,
  });
  assert.deepEqual(loadedFiles, ["rendercv-themes.css"]);
  assert.equal(capturedHtml.includes(".tpl-jr-rickosborne"), false);
});

test("docxHtmlToStructuredText preserves table cells, rows, and bullet lists from Mammoth HTML", () => {
  const html = [
    "<h1>林明远</h1>",
    "<table>",
    "<tr><th>学校</th><th>专业与学历</th><th>就读时间</th></tr>",
    "<tr><td>示例理工大学</td><td>计算机科学与技术 · 本科</td><td>2018.09 - 2022.06</td></tr>",
    "</table>",
    "<p>工作经历</p>",
    "<ul><li>主导核心网关重构，吞吐提升 45%</li><li>建设多租户隔离存储体系</li></ul>",
  ].join("");

  const text = docxHtmlToStructuredText(html);
  assert.match(text, /学校 \| 专业与学历 \| 就读时间/);
  assert.match(text, /示例理工大学 \| 计算机科学与技术 · 本科 \| 2018\.09 - 2022\.06/);
  assert.match(text, /• 主导核心网关重构，吞吐提升 45%/);
  assert.match(text, /• 建设多租户隔离存储体系/);
});
