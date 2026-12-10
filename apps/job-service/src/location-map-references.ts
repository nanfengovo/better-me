import { MapReferencesInputSchema, MapReferencesResultSchema, ToolError, defineTool, fingerprintMapReferenceLocation, isValidatedAtlasSnapshot, markImmutableToolOutput, mergeMapReferences,
  type AtlasDataset, type MapReferencesResult, type ToolHandlerContext } from "@better-me/opportunities";
import { GeocodingProviderError, type MapReferenceProvider } from "@better-me/source-adapters";
import type { JobRepository } from "./repository.js";
import type { OwnerFilterOptions } from "./repository-types.js";

const MAP_REFERENCE_BATCH_SIZE = 1000;
const CACHED_BATCHES_PER_SNAPSHOT = 16;
const RESULT_METADATA = ["schemaVersion", "snapshotRevision", "totalLocations", "processedLocations", "truncated"];

/** Derive references for an already captured snapshot without rereading the index. */
export async function projectLocationMapReferences(
  snapshot: Pick<AtlasDataset, "revision" | "locations">,
  provider: MapReferenceProvider,
  input: { locationIds?: readonly string[]; limit: number },
  context: ToolHandlerContext,
) {
  context.throwIfCancelled();
  if (provider.offline !== true) throw new ToolError("unsupported-capability");
  const ids = input.locationIds ? new Set(input.locationIds) : undefined;
  const selected = snapshot.locations.filter(location => !ids || ids.has(location.id)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (ids && selected.length !== ids.size) throw new ToolError("invalid-input");
  const locations = selected.slice(0, input.limit);
  try {
    const raw = await provider.resolveMapReferences(locations, context);
    context.throwIfCancelled();
    if (RESULT_METADATA.some(key => Object.hasOwn(raw, key))) throw new ToolError("invalid-output");
    // This strict result schema validates both the provider projection and our batch metadata.
    const projection = MapReferencesResultSchema.parse({ ...raw, schemaVersion: 1, snapshotRevision: snapshot.revision,
      totalLocations: selected.length, processedLocations: locations.length, truncated: selected.length > locations.length });
    const byId = new Map(locations.map(location => [location.id, location]));
    if (projection.providerId !== provider.providerId
      || [...projection.references, ...projection.unresolved].some(row => !byId.has(row.locationId))) throw new ToolError("invalid-output");
    const fingerprints = await Promise.all(
      projection.references.map(async reference => {
        const location = byId.get(reference.locationId)!;
        if (
          location.kind === "remote-region" ||
          location.coordinates ||
          location.verification === "conflicting" ||
          location.countryCode !== reference.countryCode ||
          location.city !== reference.city
        ) {
          throw new ToolError("invalid-output");
        }
        return [reference.locationFingerprint, await fingerprintMapReferenceLocation(location)] as const;
      }),
    );
    context.throwIfCancelled();
    for (const [expectedFp, actualFp] of fingerprints) {
      if (actualFp !== expectedFp) throw new ToolError("invalid-output");
    }
    return projection;
  } catch (error) {
    if (error instanceof ToolError) throw error;
    if (error instanceof GeocodingProviderError) throw new ToolError(error.code === "cancelled" ? "cancelled" : error.code === "invalid-request" ? "invalid-input" : "source-changed");
    throw new ToolError("invalid-output");
  }
}

/** Resolve all city-eligible locations on one captured snapshot in bounded 1,000-location batches. */
export async function projectAllCityMapReferences(
  snapshot: Pick<AtlasDataset, "revision" | "locations">,
  provider: MapReferenceProvider,
  context: ToolHandlerContext,
): Promise<MapReferencesResult> {
  if (snapshot.locations.length <= MAP_REFERENCE_BATCH_SIZE) {
    return projectLocationMapReferences(snapshot, provider, { limit: MAP_REFERENCE_BATCH_SIZE }, context);
  }
  const eligibleIds = snapshot.locations
    .filter(location => location.kind !== "remote-region" && !location.coordinates && !!location.countryCode && !!location.city && location.verification !== "conflicting")
    .map(location => location.id)
    .sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  if (!eligibleIds.length) {
    return projectLocationMapReferences(snapshot, provider, { locationIds: [], limit: MAP_REFERENCE_BATCH_SIZE }, context);
  }
  const batches: MapReferencesResult[] = [];
  for (let offset = 0; offset < eligibleIds.length; offset += MAP_REFERENCE_BATCH_SIZE) {
    const chunk = eligibleIds.slice(offset, offset + MAP_REFERENCE_BATCH_SIZE);
    batches.push(await projectLocationMapReferences(snapshot, provider, { locationIds: chunk, limit: MAP_REFERENCE_BATCH_SIZE }, context));
  }
  return mergeMapReferences(batches, eligibleIds.length);
}

/** Snapshot-bound derived map data. No repository write, address confirmation or private anchor is involved. */
export function createLocationMapReferencesTool(
  repository: Pick<JobRepository, "readSnapshot">,
  provider: MapReferenceProvider,
  options?: { findCachedSnapshot?: (revision: number, filter: OwnerFilterOptions) => Pick<AtlasDataset, "revision" | "locations"> | undefined },
) {
  // Snapshot identity binds the owner and revision. Eviction from browse releases the
  // projections too, without this cache retaining the full source data.
  const snapshotCaches = new WeakMap<object, Map<string, MapReferencesResult>>();
  return defineTool({
    name: "locations.map-references", version: 1, effect: "read-index",
    description: "从同版本岗位地点的明确国家和城市派生离线城市分布参考，保留地名来源和歧义；不核实办公地址、不写索引、不计算离家距离。",
    inputSchema: MapReferencesInputSchema,
    outputSchema: MapReferencesResultSchema,
    execute: async (input, context) => {
      context.throwIfCancelled();
      if (provider.offline !== true) throw new ToolError("unsupported-capability");
      const filter = { actorScope: context.actorScope };
      const snapshot = options?.findCachedSnapshot?.(input.expectedRevision, filter) ?? await repository.readSnapshot(filter);
      context.throwIfCancelled();
      if (snapshot.revision !== input.expectedRevision) throw new ToolError("stale-version");
      const cacheKey = JSON.stringify([input.limit, input.locationIds ? [...input.locationIds].sort() : null]);
      const cache = snapshotCaches.get(snapshot);
      const cached = cache?.get(cacheKey);
      if (cache && cached) {
        cache.delete(cacheKey);
        cache.set(cacheKey, cached);
        return cached;
      }
      const computed = await projectLocationMapReferences(snapshot, provider, input, context);
      const validatedSnap = isValidatedAtlasSnapshot(snapshot as AtlasDataset);
      const immutable = validatedSnap
        ? markImmutableToolOutput(computed, { prevalidatedSchema: MapReferencesResultSchema })
        : computed;
      if (validatedSnap) {
        // Another request may have populated other batches while the provider ran.
        const batches = snapshotCaches.get(snapshot) ?? new Map<string, MapReferencesResult>();
        snapshotCaches.set(snapshot, batches);
        batches.set(cacheKey, immutable);
        if (batches.size > CACHED_BATCHES_PER_SNAPSHOT) batches.delete(batches.keys().next().value!);
      }
      return immutable;
    },
  });
}
