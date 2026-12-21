import { JobLocationSchema, type JobLocation } from "@better-me/opportunities";
import { sourceAreaProposal } from "./background-enrichment.js";
import { areaCatalogVersion, listSourceNormalizationAreas } from "./location-catalog.js";
import type { RepositoryStore } from "./repository-store.js";
import { RepositoryError, same } from "./repository-types.js";

export const AREA_CURSOR = "historical-source-area";
const RULE_VERSION = "area-v1";

function propose(location: JobLocation) {
  if (!location.evidence.length || location.userResolution || location.officeResolution || location.coordinates ||
    location.kind === "remote-region" || location.verification === "verified" || location.verification === "conflicting") return;
  const next = sourceAreaProposal(location, listSourceNormalizationAreas());
  if (!next) return;
  // Do not mine an apparent district from e.g. a street or building name.
  if (!location.district && next.district) {
    const district = next.district;
    const tokens = location.raw.normalize("NFKC").split(/[，,、;；/|·\s\-—]+/u);
    if (!tokens.some(token => token === district || token === (next.city ?? "") + district ||
        token === (next.city ?? "").replace(/市$/u, "") + district)) delete next.district;
  }
  if (!["countryCode", "region", "city", "district"].some(key =>
    !location[key as keyof JobLocation] && next[key as keyof JobLocation])) return;
  return JobLocationSchema.parse(next);
}

/** Bounded source-only repair. Normal collection handles new rows. The cursor and
 * the projection commit together, including after a process restart. */
export function createAreaBackfill(store: RepositoryStore) {
  const { prep, transaction, revision, projectionSlice, now } = store;
  const version = () => RULE_VERSION + "/" + areaCatalogVersion();
  return function backfillAreas(options: { preview?: boolean; after?: string; limit?: number; signal?: AbortSignal } = {}) {
    const limit = options.limit ?? 128;
    if (!Number.isInteger(limit) || limit < 1 || limit > 512 || (!options.preview && options.after !== undefined)) {
      throw new RepositoryError("invalid-data");
    }
    if (store.readOnly && !options.preview) throw new RepositoryError("not-authorized");
    return transaction(() => {
      options.signal?.throwIfAborted();
      const row = prep("SELECT value FROM metadata WHERE key=?").get(AREA_CURSOR) as { value: string } | undefined;
      const saved = row && JSON.parse(row.value) as { version: string; after: string; done: boolean };
      const current = !options.preview && saved?.version === version() ? saved : undefined;
      const after = current?.after ?? options.after ?? "";
      if (current?.done) return { done: true, after, scanned: 0, changed: 0, revision: revision() };
      const rows = prep("SELECT id,document FROM base_locations WHERE id>? ORDER BY id LIMIT ?").all(after, limit) as {id:string; document:string}[];
      const protectedIds = new Set((prep("SELECT json_extract(document,'$.locationId') AS id FROM location_decisions UNION SELECT json_extract(document,'$.locationId') AS id FROM office_decisions").all() as {id: string}[]).map(r => r.id));
      const candidates = new Map<string, JobLocation>();
      for (const record of rows) {
        if (protectedIds.has(record.id)) continue;
        const source = JobLocationSchema.parse(JSON.parse(record.document));
        if (source.id !== record.id) throw new RepositoryError("invalid-data");
        const next = propose(source);
        if (next) candidates.set(source.id, next);
      }
      if (candidates.size) {
        const slice = projectionSlice.read({ seeds: { locations: [...candidates.keys()] } });
        const original = new Map(slice.base.locations.map(l => [l.id, l]));
        const locations = new Map(slice.current.locations.map(l => [l.id, l]));
        const active = new Set(slice.base.jobs.filter(job => job.workMode !== "remote").flatMap(job => job.locationIds));
        for (const id of candidates.keys()) {
          if (!active.has(id) || !same(original.get(id), locations.get(id))) candidates.delete(id);
        }
        for (const job of slice.base.jobs) if (job.workMode === "remote") {
          for (const id of job.locationIds) candidates.delete(id);
        }
        if (!options.preview && candidates.size) {
          const base = { ...slice.base, locations: slice.base.locations.map(l => candidates.get(l.id) ?? l) };
          const projected = store.canonicalProjection(base, slice.current, slice.merges, now(), slice.locations, slice.offices);
          projected.dataset.revision = slice.current.revision + 1;
          store.writeBaseLocations([...candidates.values()]);
          store.write(projected.dataset, false, new Set(slice.current.jobs.map(job => job.id)));
          store.saveAliases(projected.aliases, projected.dataset.revision, now(), undefined, true);
        }
      }
      options.signal?.throwIfAborted();
      const cursor = { version: version(), after: rows.at(-1)?.id ?? after, done: rows.length < limit };
      if (!options.preview) prep("INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(AREA_CURSOR, JSON.stringify(cursor));
      return { ...cursor, scanned: rows.length, changed: candidates.size, revision: revision() };
    }, !!options.preview);
  };
}
