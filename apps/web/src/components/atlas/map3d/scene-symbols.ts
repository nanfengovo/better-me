import type { WorkspacePalette } from "../../../themes/workspace-theme";

type SymbolKind = "office" | "nearby" | "radar" | "housing" | "sweetSpot" | "anchor";

/** A themed plate and outline keep source/category colors legible over aerial imagery. */
export function createSceneSymbols(colors: WorkspacePalette) {
  const cache = new Map<string, string>();
  return (kind: SymbolKind, ink: string): string => {
    const key = kind + ink;
    const cached = cache.get(key);
    if (cached) return cached;
    const plate = 'fill="' + colors.surface + '" stroke="' + colors.text + '" stroke-width="1.6"';
    const circle = '<circle cx="18" cy="18" r="15" ' + plate + '/>';
    let body: string;
    switch (kind) {
      case "nearby":
        body = '<path d="m18 2 16 16-16 16L2 18Z" ' + plate + '/><path d="M11 25V11h14v14ZM15 15v3m6-3v3m-6 3v2m6-2v2" fill="none" stroke="' + ink + '" stroke-width="2.2"/>';
        break;
      case "housing":
        body = circle + '<path d="m8 18 10-9 10 9-2 1v8h-6v-7h-4v7h-6v-8z" fill="' + ink + '"/>';
        break;
      case "sweetSpot":
        body = circle + '<path d="m18 7 3.2 7 7.6 1-5.6 5.2 1.5 7.5-6.7-3.7-6.7 3.7 1.5-7.5L7.2 15l7.6-1Z" fill="' + ink + '"/>';
        break;
      case "radar":
        body = circle + '<circle cx="18" cy="18" r="10" fill="none" stroke="' + ink + '" stroke-width="2"/><circle cx="18" cy="18" r="4" fill="' + ink + '"/>';
        break;
      case "anchor":
        body = circle + '<circle cx="18" cy="18" r="9" fill="' + ink + '"/><circle cx="18" cy="18" r="3" fill="' + colors.surface + '"/>';
        break;
      case "office":
        body = circle + '<circle cx="18" cy="18" r="11" fill="' + ink + '"/><circle cx="18" cy="18" r="3.5" fill="' + colors.surface + '"/>';
        break;
    }
    const image = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36">' + body + "</svg>");
    if (cache.size < 256) cache.set(key, image);
    return image;
  };
}
