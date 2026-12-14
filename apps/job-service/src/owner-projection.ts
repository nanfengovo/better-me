import {
  validateAtlasDatasetReferences, type AtlasDataset, type LocationConfirmationDecision, type MergeDecision, type OfficeAddressDecision,
} from "@better-me/opportunities";
import { datasetReferences } from "./dataset-references.js";
import { type DatasetTable } from "./dataset-tables.js";
import { compareIds, emptyDataset, RepositoryError, sourceIdOrId } from "./repository-types.js";

// Avoid parsing and hashing every JD again for a small set of private decisions.
// The underlying snapshot reader orders all tables by ID before projection.
const MAX_REPLAY_ROWS = 4096;
function findRow(base: AtlasDataset, table: DatasetTable, id: string) {
  const rows = base[table];
  let low = 0, high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const row = rows[mid]!;
    const order = compareIds(sourceIdOrId(table, row), id);
    if (order === 0) return row;
    if (order < 0) low = mid + 1;
    else high = mid;
  }
  return undefined;
}

/** Read-only path over already validated origin rows. The same domain replay
 * applies to either a closed graph or the entire dataset. Decisions can only
 * alter jobs, the canonical IDs of their listings, and their locations. */
export function projectOwnerRows(
  base: AtlasDataset,
  areas: readonly LocationConfirmationDecision[],
  offices: readonly OfficeAddressDecision[],
  merges: readonly MergeDecision[],
  replay: (slice: AtlasDataset) => AtlasDataset,
): AtlasDataset {
  if (!areas.length && !offices.length && !merges.length) return base;
  const selected = new Set<string>();
  const pending: [DatasetTable, string][] = [];
  function add(table: DatasetTable, id: string) {
    if (pending.length > MAX_REPLAY_ROWS) return;
    const key = table + "\0" + id;
    if (selected.has(key)) return;
    selected.add(key);
    pending.push([table, id]);
  }
  for (const decision of [...areas, ...offices]) {
    if (decision.kind === "invalidate") continue;
    add("jobs", decision.jobId);
    add("locations", decision.locationId);
    add("listings", decision.listingId);
    for (const entry of decision.sourceLocation?.evidence ?? []) add("observations", entry.observationId);
  }
  for (const decision of merges) {
    if (decision.kind !== "merge") continue;
    add("jobs", decision.sourceJobId);
    add("jobs", decision.targetJobId);
  }
  const slice = emptyDataset(base.revision);
  for (const [table, id] of pending) {
    if (pending.length > MAX_REPLAY_ROWS) return replay(base);
    const row = findRow(base, table, id);
    if (!row) return replay(base);
    (slice[table] as unknown[]).push(row);
    for (const [target, key] of datasetReferences(table, row)) add(target, key);
  }
  if (validateAtlasDatasetReferences(slice).length) return replay(base);
  const changed = replay(slice);
  const jobs = new Map(changed.jobs.map(row => [row.id, row]));
  const listings = new Map(changed.listings.map(row => [row.id, row]));
  const locations = new Map(changed.locations.map(row => [row.id, row]));
  const result: AtlasDataset = {
    ...base,
    jobs: base.jobs.filter(job => !selected.has("jobs\0" + job.id) || jobs.has(job.id)).map(job => jobs.get(job.id) ?? job),
    listings: base.listings.map(row => listings.get(row.id) ?? row),
    locations: base.locations.map(row => locations.get(row.id) ?? row),
  };
  if (validateAtlasDatasetReferences(result).length) throw new RepositoryError("invalid-data");
  return result;
}
