/** A local HTTP/1.1 browser origin typically has six connections. Collection
 * requests can hold a connection for minutes, so reserve two for queries,
 * details and other foreground work. Applies at dispatch as well as in settings. */
export const MAX_INTERACTIVE_ATLAS_SOURCE_CONCURRENCY = 4;

export function interactiveAtlasSourceConcurrency(requested: number): number {
  return Number.isInteger(requested)
    ? Math.min(MAX_INTERACTIVE_ATLAS_SOURCE_CONCURRENCY, Math.max(1, requested))
    : MAX_INTERACTIVE_ATLAS_SOURCE_CONCURRENCY;
}
