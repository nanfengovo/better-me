import type { WorkspacePalette } from "../../themes/workspace-theme";

type Rgb = readonly [number, number, number];
type LabelPalette = Pick<WorkspacePalette, "surface" | "text">;
function hexRgb(hex: string): Rgb | null {
  const expanded = /^#[0-9a-f]{3}$/i.test(hex)
    ? hex.replace(/[0-9a-f]/gi, digit => digit.repeat(2))
    : hex;
  if (!/^#[0-9a-f]{6}$/i.test(expanded)) return null;
  const channel = (i: number) => Number.parseInt(expanded.slice(i, i + 2), 16);
  return [channel(1), channel(3), channel(5)];
}
function luminance(rgb: Rgb): number {
  const [r,g,b] = rgb.map(channel => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return r! * 0.2126 + g! * 0.7152 + b! * 0.0722;
}
function contrastRatio(a: Rgb, b: Rgb): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Compatibility for old projections with faint, explicitly painted neutral
 * annotation text: use the host foreground if the annotation fails 4.5:1
 * contrast on the host scene surface. Never rewrite colored data encodings,
 * non-text SVG geometry or a guest-authored background.
 *
 * The bounded canvas does not yet expose semantic label/data/background
 * roles. This is a readability fallback, not a canvas-wide contrast audit.
 * New authors should omit literal paint on ordinary labels and use tokens.
 */
export function programUiLabelPaint(fill: string | undefined, palette: LabelPalette): string {
  if (fill === undefined) return "currentColor";
  const color = hexRgb(fill), surface = hexRgb(palette.surface), foreground = hexRgb(palette.text);
  if (!color || !surface || !foreground) return fill;
  // Same achromatic envelope as the BetterMe workspace neutral palette.
  if (Math.max(...color) - Math.min(...color) > 40) return fill;
  if (contrastRatio(color, surface) < 4.5 && contrastRatio(foreground, surface) >= 4.5) return palette.text;
  return fill;
}
