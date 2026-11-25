/** Resolve a packaged Vite public file without changing its stored path. */
export function publicAssetUrl(file: string, base = import.meta.env?.BASE_URL ?? "/"): string {
  return `${base}${file.replace(/^\//, "")}`;
}
