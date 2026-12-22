import {
  AtlasJobEvidenceSchema,
  BROWSE_PROTOCOL,
  BrowsePenetrationResultSchema,
  BrowseQueryWireSchema,
  BrowseResponseSchema,
  DATASET_SYNC_PROTOCOL,
  DATASET_TABLES,
  applyDatasetTableDelta,
  validateAtlasDatasetReferences,
  type AtlasDataset,
  type DatasetDelta,
  type JobQueryInput,
  type QueryOptions,
} from "@better-me/opportunities";
import { readAtlasEnvelope, type SnapshotOptions } from "./snapshot-transport";
import { AtlasClientError } from "./client-error";
import {
  createAtlasBrowseIdbCache,
  validateBrowseDatasetShape,
  type AtlasBrowseCache,
} from "./browse-idb-cache";
import type { AtlasPageOptions } from "./client";
import type { SyncedSnapshot } from "./snapshot-sync";
import { identityGenerationSnapshot } from "../../lib/identity";
import { atlasReadScope, bindAtlasDataset, atlasDatasetScope } from "./read-identity";

const invalid = () => new AtlasClientError("invalid-response", "岗位浏览投影或版本不一致，请重新读取索引；已入库数据不受影响。");
export type AtlasBrowseBinding = { endpoint: string; token: string; id: string; ownerId?: string };
type State = { data?: AtlasDataset; binding?: AtlasBrowseBinding; epoch?: string; tail: Promise<unknown> };

const BROWSE_ID_RE = /^[a-f0-9]{32}$/;
const FAST_VIEW_MIN_JOBS = 500;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/**
 * Fast structural + boundary Zod + full referential-integrity validator for large cold `kind === "view"`
 * payloads (> 500 jobs), avoiding 100k-object Zod clone overhead while preserving all security invariants.
 */
function fastParseLargeBrowseView(raw: unknown): { snapshot: string; dataset: AtlasDataset } | null {
  if (!isPlainRecord(raw)) return null;
  if (
    raw.protocol !== BROWSE_PROTOCOL ||
    raw.kind !== "view" ||
    typeof raw.snapshot !== "string" ||
    !BROWSE_ID_RE.test(raw.snapshot) ||
    Object.keys(raw).length !== 4
  ) {
    return null;
  }
  const dataset = raw.dataset;
  if (!isPlainRecord(dataset) || !Array.isArray(dataset.jobs) || dataset.jobs.length <= FAST_VIEW_MIN_JOBS) {
    return null;
  }
  if (!validateBrowseDatasetShape(dataset)) {
    return null;
  }
  return { snapshot: raw.snapshot, dataset };
}

export type CreateAtlasBrowseReaderOptions = {
  cache?: AtlasBrowseCache;
  idbFactory?: IDBFactory | null;
};

/** Runs in the page-owned worker. Heavy baseline JSON never passes through the renderer.
 * Browse projections are never used by local query/index or full export/import. */
export function createAtlasBrowseReader(readerOptions: CreateAtlasBrowseReaderOptions = {}) {
  const persistentCache =
    readerOptions.cache ??
    (readerOptions.idbFactory !== undefined
      ? createAtlasBrowseIdbCache(readerOptions.idbFactory)
      : createAtlasBrowseIdbCache());
  const states = new Map<string, State>(), bindings = new WeakMap<AtlasDataset, AtlasBrowseBinding>();
  // A legacy v1 service accepts query.locationIds but rejects the newer page selector.
  // Bind that capability to the exact authorized snapshot, never the endpoint alone.
  const legacyLocationSelection = new WeakSet<AtlasDataset>();
  const jobIdsCache = new WeakMap<AtlasDataset, ReadonlySet<string>>();
  const pendingCacheWrites = new Map<string, ReturnType<typeof setTimeout>>();
  function scheduleCacheWrite(entry: Parameters<AtlasBrowseCache["write"]>[0]) {
    const timerKey = `${entry.ownerId ?? ""}::${entry.endpoint}`;
    const existing = pendingCacheWrites.get(timerKey);
    if (existing !== undefined) clearTimeout(existing);
    if (entry.dataset.jobs.length <= FAST_VIEW_MIN_JOBS) {
      pendingCacheWrites.delete(timerKey);
      void persistentCache.write(entry);
      return;
    }
    const timer = setTimeout(() => {
      pendingCacheWrites.delete(timerKey);
      void persistentCache.write(entry);
    }, 1500);
    pendingCacheWrites.set(timerKey, timer);
  }
  function getJobIdsSet(data: AtlasDataset): ReadonlySet<string> {
    let cached = jobIdsCache.get(data);
    if (!cached) {
      cached = new Set(data.jobs.map(job => job.id));
      jobIdsCache.set(data, cached);
    }
    return cached;
  }
  async function request(binding: AtlasBrowseBinding, path: string, body: unknown, signal?: AbortSignal) {
    const result = await readAtlasEnvelope(binding.endpoint, binding.token, { signal, ownerId: binding.ownerId }, { path, body });
    if (!result.supported) throw invalid(); return result.value;
  }
  return {
    has: (data: AtlasDataset) => bindings.has(data),
    binding: (data: AtlasDataset) => bindings.get(data),
    attach: (data: AtlasDataset, binding: AtlasBrowseBinding) => {
      if (!("view" in data) || data.view !== "browse") throw invalid();
      bindAtlasDataset(data, binding.ownerId);
      bindings.set(data, binding);
    },
    async read(endpoint: string, token: string, options: SnapshotOptions): Promise<SyncedSnapshot | undefined> {
      options = atlasReadScope(options);
      const effectiveOwnerId = options.ownerId;
      const key = JSON.stringify([endpoint, token, effectiveOwnerId ?? null, options.maxBytes, identityGenerationSnapshot()]);
      const state = states.get(key) ?? { tail: Promise.resolve() };
      states.delete(key); states.set(key, state);
      while (states.size > 3) states.delete(states.keys().next().value!);
      const work = state.tail.then(async (): Promise<SyncedSnapshot | undefined> => {
        options.signal?.throwIfAborted();
        const rawCached = !state.binding ? await persistentCache.read(endpoint, effectiveOwnerId) : undefined;
        const cached =
          rawCached &&
          (options.maxBytes === undefined || rawCached.bytes === undefined || rawCached.bytes <= options.maxBytes)
            ? rawCached
            : undefined;
        options.signal?.throwIfAborted();
        const candidateSnapshot = state.binding?.id ?? cached?.snapshot;
        const response = await readAtlasEnvelope(
          endpoint,
          token,
          options,
          {
            path: "/api/v1/atlas/browse",
            body: candidateSnapshot ? { snapshot: candidateSnapshot } : {},
            allowUnsupported: true,
          },
        );
        options.signal?.throwIfAborted();
        if (!response.supported) return undefined;
        const fastView = fastParseLargeBrowseView(response.value);
        if (fastView) {
          options.signal?.throwIfAborted();
          const memBase = state.data;
          const data = fastView.dataset;
          const binding = { endpoint, token, ownerId: effectiveOwnerId, id: fastView.snapshot };
          bindings.set(data, binding); state.binding = binding; state.data = data; state.epoch ??= fastView.snapshot;
          scheduleCacheWrite({
            endpoint,
            ownerId: effectiveOwnerId ?? "",
            snapshot: fastView.snapshot,
            epoch: state.epoch,
            savedAt: Date.now(),
            bytes: response.bytes,
            dataset: data,
          });
          return { dataset: data, ...(memBase ? { base: memBase } : {}) };
        }
        const parsed = BrowseResponseSchema.safeParse(response.value);
        if (!parsed.success) throw invalid();
        const value = parsed.data;
        const memBase = state.data;
        const effectiveBase = memBase ?? cached?.dataset;
        const expectedSnapshot = state.binding?.id ?? cached?.snapshot;
        let data: AtlasDataset, delta: DatasetDelta | undefined;
        if (value.kind === "view") {
          data = value.dataset;
        } else if (value.kind === "unchanged") {
          if (!effectiveBase || value.snapshot !== expectedSnapshot) throw invalid();
          options.signal?.throwIfAborted();
          if (!state.data) {
            const binding = { endpoint, token, ownerId: effectiveOwnerId, id: value.snapshot };
            bindings.set(effectiveBase, binding);
            state.binding = binding;
            state.data = effectiveBase;
            state.epoch ??= cached?.epoch ?? value.snapshot;
          }
          return { dataset: effectiveBase, base: effectiveBase };
        } else {
          const effectiveEpoch = state.epoch ?? cached?.epoch ?? expectedSnapshot;
          if (!effectiveBase || !effectiveEpoch || value.base !== expectedSnapshot || value.revision <= effectiveBase.revision || value.snapshot === value.base
            || value.upserts.snapshots.length || value.upserts.jobs.some(job => job.description || job.selectedSnapshotId)
            || value.upserts.observations.some(row => row.rawText !== undefined || row.snapshotId !== undefined)) throw invalid();
          data = { ...effectiveBase, revision: value.revision };
          for (const table of DATASET_TABLES) {
            if (!value.upserts[table].length && !value.deletes[table].length) continue;
            (data as unknown as Record<string, unknown>)[table] = applyDatasetTableDelta<unknown>(table, effectiveBase[table], value.upserts[table], value.deletes[table]);
          }
          if (validateAtlasDatasetReferences(data).length) throw invalid();
          state.epoch = effectiveEpoch;
          delta = { protocol: DATASET_SYNC_PROTOCOL, kind: "delta", schemaVersion: 1,
            from: { epoch: effectiveEpoch, revision: effectiveBase.revision }, to: { epoch: effectiveEpoch, revision: data.revision }, upserts: value.upserts, deletes: value.deletes };
        }
        options.signal?.throwIfAborted();
        const binding = { endpoint, token, ownerId: effectiveOwnerId, id: value.snapshot };
        bindings.set(data, binding); state.binding = binding; state.data = data; state.epoch ??= value.snapshot;
        scheduleCacheWrite({
          endpoint,
          ownerId: effectiveOwnerId ?? "",
          snapshot: value.snapshot,
          epoch: state.epoch,
          savedAt: Date.now(),
          ...(value.kind === "view"
            ? { bytes: response.bytes }
            : cached?.bytes !== undefined
              ? { bytes: cached.bytes }
              : {}),
          dataset: data,
        });
        return { dataset: data, ...(effectiveBase ? { base: effectiveBase } : {}), ...(delta ? { delta } : {}) };
      });
      state.tail = work.then(() => {}, () => {});
      const result = await work;
      options.signal?.throwIfAborted();
      if (result) bindAtlasDataset(result.dataset, effectiveOwnerId);
      return result;
    },
    async query(data: AtlasDataset, query: JobQueryInput, options: QueryOptions, { signal, ...page }: AtlasPageOptions) {
      signal = atlasDatasetScope(data, signal).signal;
      const binding = bindings.get(data); if (!binding) throw invalid();
      const read = async (filters: JobQueryInput, selection: typeof page) => {
        signal?.throwIfAborted();
        const raw = await request(binding, "/api/v1/atlas/query", { snapshot: binding.id, query: filters, options, page: selection }, signal);
        const parsed = BrowseQueryWireSchema.safeParse(raw);
        if (!parsed.success || parsed.data.summary.snapshotVersion !== data.revision) throw invalid();
        const { summary, page: resultPage } = parsed.data;
        if (resultPage === "summary") {
          if (selection.selectedJobIds !== undefined || selection.selectedLocationIds !== undefined) throw invalid();
          return { ...parsed.data, page: summary };
        }
        if (resultPage.snapshotVersion !== data.revision) throw invalid();
        return { ...parsed.data, page: resultPage };
      };
      const { selectedLocationIds, ...legacyPage } = page;
      if (!selectedLocationIds) return read(query, page);
      if (!legacyLocationSelection.has(data)) {
        try { return await read(query, page); }
        catch (error) {
          if (!(error instanceof AtlasClientError && error.code === "query-rejected")) throw error;
        }
      }
      // Keep the full map separate from the filtered page. Never drop the location
      // constraint or combine results from two revisions while translating it.
      const { summary } = await read(query, {});
      const allowed = summary.normalizedQuery.locationIds && new Set(summary.normalizedQuery.locationIds);
      const locationIds = [...new Set(selectedLocationIds)].filter(id => !allowed || allowed.has(id)).sort();
      const selected = await read({ ...query, locationIds }, legacyPage);
      legacyLocationSelection.add(data);
      return { ...selected, summary };
    },
    async penetration(data: AtlasDataset, text: string, signal: AbortSignal): Promise<string[]> {
      signal = atlasDatasetScope(data, signal).signal;
      const binding = bindings.get(data); if (!binding) throw invalid();
      const parsed = BrowsePenetrationResultSchema.safeParse(await request(binding, "/api/v1/atlas/penetration", { snapshot: binding.id, text }, signal));
      const ids = getJobIdsSet(data);
      if (!parsed.success || parsed.data.snapshot !== binding.id || new Set(parsed.data.penetratedIds).size !== parsed.data.penetratedIds.length || parsed.data.penetratedIds.some(id => !ids.has(id))) throw invalid();
      return parsed.data.penetratedIds;
    },
    async detail(data: AtlasDataset, jobId: string, signal?: AbortSignal) {
      signal = atlasDatasetScope(data, signal).signal;
      const binding = bindings.get(data); if (!binding) throw invalid();
      const parsed = AtlasJobEvidenceSchema.safeParse(await request(binding, "/api/v1/atlas/detail", { snapshot: binding.id, jobId }, signal));
      if (!parsed.success || parsed.data.snapshotRevision !== data.revision || parsed.data.job.id !== jobId || parsed.data.company.id !== parsed.data.job.companyId) throw invalid();
      return parsed.data;
    },
  };
}
