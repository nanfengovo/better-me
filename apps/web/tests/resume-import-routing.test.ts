import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "vite";
import { DEFAULT_LLM_CONFIG, upgradeGeminiDefault } from "../src/lib/llm-config";

const require = createRequire(import.meta.url);

test("upgrade the retired official Gemini default, preserving custom endpoints and model choices", () => {
  const old = { ...DEFAULT_LLM_CONFIG, apiKey: "fixture-only", model: "gemini-1.5-flash" };
  assert.deepEqual(upgradeGeminiDefault(old), { ...old, model: "gemini-3.1-flash-lite" });
  for (const config of [{ ...old, baseUrl: "https://custom.invalid/" }, { ...old, model: "user-chosen" }]) {
    assert.equal(upgradeGeminiDefault(config), config);
  }
});

// The text uses a predefined Chinese CMap, with no embedded ToUnicode map.
function chinesePdf(): Uint8Array {
  const stream = "BT /F1 12 Tf 20 760 Td <4e2d65877b8053866d4b8bd5> Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>",
  ];
  let data = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = data.length;
    data += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = data.length;
  data += "xref\n0 7\n0000000000 65535 f \n" + offsets.map(pos => String(pos).padStart(10, "0") + " 00000 n \n").join("");
  return new TextEncoder().encode(data + `trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
}

test("bundled importer reads Chinese CMaps offline and routes mixed PDFs without losing scan pages", async t => {
  const entry = fileURLToPath(new URL("../src/lib/file-parsers.ts", import.meta.url));
  const built = await build({
    root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, logLevel: "silent",
    build: { write: false, minify: false, lib: { entry, formats: ["es"], fileName: "parser" },
      rollupOptions: { external: ["mammoth", "pdfjs-dist/legacy/build/pdf.mjs"],
        output: { inlineDynamicImports: true, paths: id => pathToFileURL(require.resolve(id)).href } } },
  });
  const output = Array.isArray(built) ? built[0] : built;
  assert.ok(output && "output" in output);
  const module = output.output.find(item => item.type === "chunk" && item.isEntry);
  assert.ok(module?.type === "chunk");
  const { extractTextFromFile } = await import("data:text/javascript;base64," + Buffer.from(module.code).toString("base64"));
  const pdfRequire = createRequire(require.resolve("pdfjs-dist/package.json"));
  const { createCanvas } = pdfRequire("@napi-rs/canvas");
  let failRender = false;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement(tag: string) {
    assert.equal(tag, "canvas");
    if (failRender) throw new Error("test canvas unavailable");
    return createCanvas(1, 1);
  } } });
  t.after(() => previous ? Object.defineProperty(globalThis, "document", previous) : Reflect.deleteProperty(globalThis, "document"));
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) => {
    assert.ok(url.startsWith("data:"), "Vite library assets must be embedded, no network access");
    return originalFetch(url, init);
  });
  const text = await extractTextFromFile(new File([chinesePdf()], "chinese.pdf"));
  assert.equal(text.rawText, "中文简历测试");
  assert.equal(text.isScannedPdf, false);
  const mixed = new File([await readFile(new URL("../../agent-host/tests/fixtures/learning/checkpoint-notes-mixed.pdf", import.meta.url))], "mixed.pdf");
  const result = await extractTextFromFile(mixed);
  assert.ok(result.charCount > 50);
  assert.deepEqual(result.visionPageNumbers, [2, 3]);
  assert.equal(result.isScannedPdf, true);
  assert.equal(result.pageImages.length, 3);
  assert.ok(result.pageImages.every((image: string) => image.startsWith("data:image/jpeg")));
  failRender = true;
  const warnings = t.mock.method(console, "warn", () => {});
  await assert.rejects(extractTextFromFile(mixed), /无法完整识别/);
  assert.ok(warnings.mock.calls.some(call => call.arguments[0] === "PDF page thumbnail rendering skipped:"));
});
