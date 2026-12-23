/**
 * Client-only 2x Retina SVG -> PNG exporter.
 * Serializes an inline SVG element with explicit computed typography and
 * background color without issuing any external network requests.
 */
export async function exportSvgElementToPng(
  svgEl: SVGSVGElement,
  filename: string,
  options: { isDark?: boolean; scale?: number; background?: string } = {},
): Promise<boolean> {
  if (typeof window === "undefined" || typeof document === "undefined" || typeof Image === "undefined") {
    return false;
  }
  const { isDark = false, scale = 2 } = options;
  const rect = svgEl.getBoundingClientRect();
  const viewBox = svgEl.viewBox?.baseVal;
  const width = Math.max(1, Math.round(rect.width || viewBox?.width || 640));
  const height = Math.max(1, Math.round(rect.height || viewBox?.height || 320));
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  if (!clone.getAttribute("style")) {
    clone.setAttribute("style", "");
  }
  const computedColor = window.getComputedStyle(svgEl).color || (isDark ? "#f1f5f9" : "#0f172a");
  clone.style.color = computedColor;
  clone.style.fontFamily =
    window.getComputedStyle(svgEl).fontFamily ||
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

  const serialized = new XMLSerializer().serializeToString(clone);
  const svgBlob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
  const svgUrl = URL.createObjectURL(svgBlob);
  try {
    const img = new Image();
    img.decoding = "sync";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("svg_image_load_failed"));
      img.src = svgUrl;
    });
    const canvas = document.createElement("canvas");
    const safeScale = Math.max(1, Math.min(3, scale));
    canvas.width = width * safeScale;
    canvas.height = height * safeScale;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.scale(safeScale, safeScale);
    ctx.fillStyle = options.background ?? (isDark ? "#181d25" : "#ffffff");
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!pngBlob) return false;
    const pngUrl = URL.createObjectURL(pngBlob);
    try {
      const link = document.createElement("a");
      link.href = pngUrl;
      link.download = filename.endsWith(".png") ? filename : `${filename}.png`;
      link.click();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(pngUrl), 1000);
    }
    return true;
  } catch {
    return false;
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
