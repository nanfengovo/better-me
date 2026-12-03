import { randomBytes } from "node:crypto";
import { ToolError, queryJobPage, analyzeAiJobRelevance, stripUndefinedProperties, markImmutableToolOutput, isValidatedAtlasSnapshot, type AtlasDataset, type MapReferencesResult, type ToolHandlerContext, type JobQueryResult } from "@better-me/opportunities";
import type { z } from "zod";
import { BROWSE_PROTOCOL, BrowseResponseSchema, projectBrowseRows, type BrowseDataset, type BrowseResponse, type BrowseQuerySchema, type BrowsePenetrationSchema } from "./browse-contract.js";
import { DATASET_TABLES, datasetEntityId, emptyDatasetUpserts, emptyDatasetDeletes, MAX_DELTA_ENTITIES, MAX_DELTA_BYTES, sameDatasetCursor, type DatasetCursor, type DatasetSyncResponse } from "./dataset-sync-contract.js";

type DetailIndex = {
  jobs: Map<string, AtlasDataset["jobs"][number]>;
  companies: Map<string, AtlasDataset["companies"][number]>;
  locations: Map<string, AtlasDataset["locations"][number]>;
  compensations: Map<string, AtlasDataset["compensations"][number]>;
  listings: Map<string, AtlasDataset["listings"][number]>;
  observationsByListing: Map<string, AtlasDataset["observations"]>;
  snapshotsByListing: Map<string, AtlasDataset["snapshots"]>;
  sources: Map<string, AtlasDataset["sources"][number]>;
};
type Entry = { id: string; cursor: DatasetCursor; source: AtlasDataset; view: BrowseDataset; viewResponse: BrowseResponse; rows?: Map<string, string>; detailIndex?: DetailIndex; lastMapReferences?: { key: string; value: MapReferencesResult } };

function ensureRows(entry: Entry): Map<string, string> {
  if (entry.rows) return entry.rows;
  const rows = new Map<string, string>();
  for (const table of DATASET_TABLES) {
    for (const row of entry.view[table]) rows.set(`${table}:${datasetEntityId(table, row)}`, JSON.stringify(row));
  }
  entry.rows = rows;
  return rows;
}

function ensureDetailIndex(entry: Entry): DetailIndex {
  if (entry.detailIndex) return entry.detailIndex;
  const data = entry.source;
  const observationsByListing = new Map<string, AtlasDataset["observations"]>();
  for (const obs of data.observations) {
    const list = observationsByListing.get(obs.listingId);
    if (list) list.push(obs); else observationsByListing.set(obs.listingId, [obs]);
  }
  const snapshotsByListing = new Map<string, AtlasDataset["snapshots"]>();
  for (const snap of data.snapshots) {
    const list = snapshotsByListing.get(snap.listingId);
    if (list) list.push(snap); else snapshotsByListing.set(snap.listingId, [snap]);
  }
  const index: DetailIndex = {
    jobs: new Map(data.jobs.map(row => [row.id, row])),
    companies: new Map(data.companies.map(row => [row.id, row])),
    locations: new Map(data.locations.map(row => [row.id, row])),
    compensations: new Map(data.compensations.map(row => [row.id, row])),
    listings: new Map(data.listings.map(row => [row.id, row])),
    observationsByListing,
    snapshotsByListing,
    sources: new Map(data.sources.map(row => [row.sourceId, row])),
  };
  entry.detailIndex = index;
  return index;
}

/** One bounded, read-only browse module. Snapshot IDs bind page/metadata reads to the
 * exact captured object, not just a revision shared by independent stores. */
export function createAtlasBrowse(repository: { readSnapshot(): Promise<AtlasDataset>; syncSnapshot(input: object, paged: boolean): Promise<DatasetSyncResponse> }) {
  const entries = new Map<string, Entry>();
  function get(id: string) {
    const entry = entries.get(id);
    if (!entry) throw new ToolError("stale-version");
    return entry;
  }
  async function current() {
    let source: AtlasDataset | undefined, cursor: DatasetCursor | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await repository.syncSnapshot({}, true);
      if (before.kind !== "baseline-required") throw new ToolError("internal-error");
      for (const entry of entries.values()) if (sameDatasetCursor(entry.cursor, before.cursor)) return entry;
      const candidate = await repository.readSnapshot();
      const after = await repository.syncSnapshot({}, true);
      if (after.kind === "baseline-required" && sameDatasetCursor(before.cursor, after.cursor) && candidate.revision === after.cursor.revision) { source = candidate; cursor = after.cursor; break; }
    }
    if (!source || !cursor) throw new ToolError("stale-version");
    // Concurrent first readers may finish the same capture together. Reuse its
    // identity so one observer cannot evict another observer's identical view.
    for (const entry of entries.values()) if (sameDatasetCursor(entry.cursor, cursor)) return entry;
    const id = randomBytes(16).toString("hex");
    const view: BrowseDataset = stripUndefinedProperties({ ...projectBrowseRows(source), schemaVersion: 1, revision: source.revision, view: "browse" });
    const viewResponse: BrowseResponse = markImmutableToolOutput(
      { protocol: BROWSE_PROTOCOL, kind: "view", snapshot: id, dataset: view },
      isValidatedAtlasSnapshot(source) ? { prevalidatedSchema: BrowseResponseSchema } : undefined,
    );
    const entry: Entry = { id, cursor, source, view, viewResponse }; entries.set(id, entry);
    while (entries.size > 4) entries.delete(entries.keys().next().value!);
    return entry;
  }
  return {
    findSnapshotByRevision(revision: number): AtlasDataset | undefined {
      let matched: AtlasDataset | undefined;
      for (const entry of entries.values()) {
        if (entry.source.revision === revision) matched = entry.source;
      }
      return matched;
    },
    async read(input: { snapshot?: string }): Promise<BrowseResponse> {
      const next = await current();
      if (input.snapshot === next.id) return { protocol: BROWSE_PROTOCOL, kind: "unchanged", snapshot: next.id };
      const previous = input.snapshot ? entries.get(input.snapshot) : undefined;
      if (previous && previous.cursor.epoch === next.cursor.epoch && previous.source.revision < next.source.revision) {
        const nextRows = ensureRows(next);
        const prevRows = ensureRows(previous);
        const upserts = emptyDatasetUpserts(), deletes = emptyDatasetDeletes(); let count = 0;
        for (const table of DATASET_TABLES) {
          for (const row of next.view[table]) {
            const id = datasetEntityId(table, row), key = `${table}:${id}`;
            if (nextRows.get(key) !== prevRows.get(key)) { (upserts[table] as unknown[]).push(row); count++; }
          }
          for (const row of previous.view[table]) {
            const id = datasetEntityId(table, row);
            if (!nextRows.has(`${table}:${id}`)) { deletes[table].push(id); count++; }
          }
        }
        const delta: BrowseResponse = { protocol: BROWSE_PROTOCOL, kind: "delta", snapshot: next.id, base: previous.id, revision: next.source.revision, upserts, deletes };
        if (count <= MAX_DELTA_ENTITIES && Buffer.byteLength(JSON.stringify(delta)) <= MAX_DELTA_BYTES) return delta;
      }
      return next.viewResponse;
    },
    async query(input: z.infer<typeof BrowseQuerySchema>, context: ToolHandlerContext): Promise<{ summary: JobQueryResult; page: JobQueryResult; pageIndex?: number }> {
      context.throwIfCancelled();
      const entry = get(input.snapshot);
      let options = input.options;
      if (options?.mapReferences) {
        const key = JSON.stringify(options.mapReferences);
        if (entry.lastMapReferences?.key === key) {
          options = { ...options, mapReferences: entry.lastMapReferences.value };
        } else {
          entry.lastMapReferences = { key, value: options.mapReferences };
        }
      }
      const result = await queryJobPage(entry.source, input.query, options, { ...input.page, signal: context.signal });
      context.throwIfCancelled(); return stripUndefinedProperties(result);
    },
    async penetration(input: z.infer<typeof BrowsePenetrationSchema>, context: ToolHandlerContext) {
      const entry = get(input.snapshot);
      const data = entry.source;
      const companies = ensureDetailIndex(entry).companies;
      const penetratedIds: string[] = [];
      if (input.text.trim()) for (let index = 0; index < data.jobs.length; index++) {
        const job = data.jobs[index]!;
        if (analyzeAiJobRelevance(job, input.text, companies.get(job.companyId)?.names[0]).isPenetrated) penetratedIds.push(job.id);
        if (index % 256 === 255) { await new Promise<void>(resolve => setTimeout(resolve, 0)); context.throwIfCancelled(); }
      }
      context.throwIfCancelled(); return { snapshot: input.snapshot, penetratedIds };
    },
    async detail(input: { snapshot: string; jobId: string }, context: ToolHandlerContext) {
      context.throwIfCancelled();
      const entry = get(input.snapshot);
      const index = ensureDetailIndex(entry);
      const job = index.jobs.get(input.jobId);
      if (!job) throw new ToolError("invalid-input");
      const listings: AtlasDataset["listings"] = [];
      const observations: AtlasDataset["observations"] = [];
      const snapshots: AtlasDataset["snapshots"] = [];
      const sourceIds = new Set<string>();
      for (const listingId of job.listingIds) {
        const listing = index.listings.get(listingId);
        if (listing) { listings.push(listing); sourceIds.add(listing.sourceId); }
        const obs = index.observationsByListing.get(listingId);
        if (obs) observations.push(...obs);
        const snaps = index.snapshotsByListing.get(listingId);
        if (snaps) snapshots.push(...snaps);
      }
      const locations = job.locationIds.map(id => index.locations.get(id)).filter((row): row is NonNullable<typeof row> => Boolean(row));
      const compensations = job.compensationIds.map(id => index.compensations.get(id)).filter((row): row is NonNullable<typeof row> => Boolean(row));
      const sources = [...sourceIds].map(id => index.sources.get(id)).filter((row): row is NonNullable<typeof row> => Boolean(row));
      return stripUndefinedProperties({
        snapshotRevision: entry.source.revision,
        job,
        company: index.companies.get(job.companyId)!,
        locations,
        compensations,
        listings,
        observations,
        snapshots,
        sources,
      });
    },
  };
}
