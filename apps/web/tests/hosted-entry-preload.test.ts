import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("HTML permits Vite's static design-system dependency without preloading heavy workspaces", () => {
  const config = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  const filter = config.match(/if \(context\.hostType === "html"\)\s*\{([\s\S]+?)\n\s*\}/)?.[1];
  assert.ok(filter, "expected an HTML-only modulepreload filter");
  assert.doesNotMatch(filter, /!dep\.includes\(["']design-system["']\)/, "the entry statically imports this module; filtering it forces a later discovery");
  for (const name of ["desktop-shell", "vendor-maplibre", "vendor-three", "vendor-pdfjs", "vendor-cesium"]) {
    assert.ok(filter.includes('!dep.includes("' + name + '")'), "keep lazy: " + name);
  }
});
