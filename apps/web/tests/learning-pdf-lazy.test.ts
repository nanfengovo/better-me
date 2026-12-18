import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build, normalizePath } from "vite";

test("opening learning materials keeps PDF.js, its local assets and worker out of the static graph", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const result = await build({
    root, configFile: false, logLevel: "silent",
    build: {
      write: false, minify: false, assetsInlineLimit: 0,
      rollupOptions: {
        input: path.join(root, "src/components/LearningOriginalPage.tsx"),
        preserveEntrySignatures: "strict",
      },
    },
  });
  assert.ok(!Array.isArray(result) && "output" in result);
  const chunks = result.output.filter(file => file.type === "chunk");
  const entry = chunks.find(chunk => chunk.isEntry);
  assert.ok(entry);
  const eager = new Set([entry.fileName]);
  for (const file of eager) {
    const chunk = chunks.find(item => item.fileName === file);
    assert.ok(chunk);
    for (const dependency of chunk.imports) eager.add(dependency);
    const ids = Object.keys(chunk.modules).map(normalizePath);
    assert.ok(!ids.some(id => id.includes("/pdfjs-dist/") || id.endsWith("/pdf-local-assets.ts")),
      "text-only materials must not load the PDF runtime");
  }
  const lazy = chunks.filter(chunk => !eager.has(chunk.fileName)).flatMap(chunk => Object.keys(chunk.modules).map(normalizePath));
  assert.ok(lazy.some(id => id.endsWith("/pdfjs-dist/legacy/build/pdf.mjs")));
  assert.ok(lazy.some(id => id.endsWith("/pdf-local-assets.ts")));
  const workers = result.output.filter(file => file.type === "asset")
    .filter(file => /pdf\.worker\.min[^/]*\.mjs$/.test(file.fileName));
  assert.equal(workers.length, 1);
  const expected = await readFile(createRequire(import.meta.url).resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs"));
  assert.ok(expected.equals(Buffer.from(workers[0].source)), "ship the legacy SDK's matching worker for offline use");
});
