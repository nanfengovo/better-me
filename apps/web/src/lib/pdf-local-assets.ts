/** Resolve only version-matched assets emitted by Vite, including offline desktop builds. */
export class PdfLocalBinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const assets = import.meta.glob<string>([
      "../../node_modules/pdfjs-dist/cmaps/*.bcmap",
      "../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}",
      "../../node_modules/pdfjs-dist/wasm/{openjpeg,jbig2,qcms_bg}.wasm",
      "../../node_modules/pdfjs-dist/wasm/{openjpeg,jbig2}_nowasm_fallback.js",
    ], { eager: true, exhaustive: true, query: "?url", import: "default" });
    const directory = { cMapUrl: "cmaps", standardFontDataUrl: "standard_fonts", wasmUrl: "wasm" }[kind];
    const url = directory && assets[`../../node_modules/pdfjs-dist/${directory}/${filename}`];
    if (!url) throw new Error(`PDF 本地资源不可用：${filename}`);
    const response = await fetch(url, { credentials: "omit" });
    if (!response.ok) throw new Error(`PDF 本地资源读取失败：${filename}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
