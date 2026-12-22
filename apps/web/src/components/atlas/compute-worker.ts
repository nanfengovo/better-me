import { datasetEntityId, mergeMapReferences, prepareCityMapReferences, type AtlasDataset, type MapReferencesResult } from "@better-me/opportunities";
import { queryAtlasPageDirect, type AtlasPageResult } from "./client";
import { createAtlasSnapshotSynchronizer } from "./snapshot-sync";
import { getAtlasDataCoverage } from "./coverage";
import { analyzeAiJobRelevance } from "./ai-job-relevance";
import { prepareAtlasMapGeometry } from "./prototypes/map-performance";
import { ATLAS_CHUNK_SIZE, ATLAS_TABLES, emptyComputeSnapshot, type ComputeRequest, type ComputeResponse, type AtlasTable } from "./compute-protocol";
import { createAtlasBrowseReader } from "./browse-reader";
import { AtlasSourceServiceError, createAtlasSourceClient } from "./service-client";

const MAP_REFERENCE_BATCH_SIZE = 1000;
const MAP_REFERENCE_CONCURRENCY = 3;

function summarizeMapReferences(result: MapReferencesResult): MapReferencesResult {
  return {
    schemaVersion: result.schemaVersion,
    snapshotRevision: result.snapshotRevision,
    providerId: result.providerId,
    ...(result.provenance ? { provenance: result.provenance } : {}),
    places: [],
    references: [],
    unresolved: [],
    warnings: result.warnings,
    totalLocations: result.totalLocations,
    processedLocations: result.processedLocations,
    truncated: result.truncated,
  };
}

type PageRead = {
  promise: Promise<AtlasPageResult>;
  controller: AbortController;
  observers: number;
};

type WorkerPort = { postMessage(message: ComputeResponse): void; onmessage: ((event: { data: ComputeRequest }) => void) | null };
const yieldTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const MAX_CACHED_SNAPSHOT_ROWS = 90_000;
function datasetRowCount(data: AtlasDataset): number {
  let total = 0;
  for (let i = 0; i < ATLAS_TABLES.length; i++) total += data[ATLAS_TABLES[i]!].length;
  return total;
}

/** Exported for a real worker-thread harness, not a main-thread fallback. */
export function startAtlasComputeWorker(port: WorkerPort) {
  const snapshots = new Map<string, AtlasDataset>();
  const snapshotKeys = new WeakMap<AtlasDataset, string>();
  const synchronizer = createAtlasSnapshotSynchronizer();
  const browse = createAtlasBrowseReader();
  const pages = new WeakMap<AtlasDataset, Map<string, PageRead>>();
  const geometries = new WeakMap<AtlasPageResult["summary"]["mapBuckets"], ReturnType<typeof prepareAtlasMapGeometry>>();
  const coverages = new WeakMap<AtlasDataset, { key: string; value: ReturnType<typeof getAtlasDataCoverage> }>();
  const mapRefsCache = new Map<string, MapReferencesResult>();
  const mapRefChunkCache = new Map<string, MapReferencesResult>();
  const installing = new Map<string, AtlasDataset>();
  const controllers = new Map<number, AbortController>();
  const acknowledgements = new Map<string, () => void>();
  let snapshotSequence = 0, chunkSequence = 0;
  function put(key: string, value: AtlasDataset) {
    snapshotKeys.set(value, key);
    snapshots.delete(key); snapshots.set(key, value);
    let totalRows = 0;
    for (const item of snapshots.values()) totalRows += datasetRowCount(item);
    while (snapshots.size > 3 || (snapshots.size > 2 && totalRows > MAX_CACHED_SNAPSHOT_ROWS)) {
      const oldestKey = snapshots.keys().next().value!;
      const oldest = snapshots.get(oldestKey)!;
      totalRows -= datasetRowCount(oldest);
      snapshots.delete(oldestKey); port.postMessage({ type: "evicted", snapshot: oldestKey });
    }
  }
  function get(key: string): AtlasDataset {
    const dataset = snapshots.get(key);
    if (!dataset) throw Object.assign(new Error("岗位快照已释放，正在重新读取。"), { code: "snapshot-missing" });
    put(key, dataset); return dataset;
  }
  async function chunks(id: number, target: AtlasTable | "summaryBuckets" | "pageBuckets" | "mapFeatures" | "officeBucketIds" | "coordinateStacks", values: unknown[], signal: AbortSignal) {
    for (let offset = 0; offset < values.length; offset += ATLAS_CHUNK_SIZE) {
      signal.throwIfAborted();
      const sequence = ++chunkSequence, key = `${id}:${sequence}`;
      await new Promise<void>((resolve, reject) => {
        const abort = () => { acknowledgements.delete(key); reject(signal.reason); };
        signal.addEventListener("abort", abort, { once: true });
        acknowledgements.set(key, () => { signal.removeEventListener("abort", abort); resolve(); });
        port.postMessage({ type: "chunk", id, sequence, target, values: values.slice(offset, offset + ATLAS_CHUNK_SIZE) });
      });
    }
  }
  port.onmessage = ({ data: message }) => {
    if (message.type === "ack") { const key = `${message.id}:${message.sequence}`; acknowledgements.get(key)?.(); acknowledgements.delete(key); return; }
    if (message.type === "cancel") { controllers.get(message.id)?.abort(); return; }
    if (message.type === "install") {
      const dataset = emptyComputeSnapshot(message.header);
      if (message.browseBinding) browse.attach(dataset, message.browseBinding);
      installing.set(message.snapshot, dataset);
      return;
    }
    if (message.type === "install-chunk") { (installing.get(message.snapshot)?.[message.table] as unknown[] | undefined)?.push(...message.values); return; }
    if (message.type === "installed") {
      const dataset = installing.get(message.snapshot);
      if (dataset) { installing.delete(message.snapshot); put(message.snapshot, dataset); port.postMessage({ type: "result", id: message.id }); }
      return;
    }
    const { id, operation } = message;
    const controller = new AbortController(); controllers.set(id, controller);
    // Give already-queued cancellations a turn before starting expensive work.
    void (async () => {
      await yieldTask(); controller.signal.throwIfAborted();
      if (operation.kind === "snapshot") {
        let previewKey: string | undefined;
        const relayed = new Map(ATLAS_TABLES.map(table => [table, new Set<string>()]));
        const browseResult = operation.view === "browse" ? await browse.read(operation.endpoint, operation.token, { signal: controller.signal, maxBytes: operation.maxBytes, ...(operation.ownerId ? { ownerId: operation.ownerId } : {}) }) : undefined;
        const { dataset, base, delta } = browseResult ?? await synchronizer.read(operation.endpoint, operation.token, { signal: controller.signal, maxBytes: operation.maxBytes, ownerId: operation.ownerId,
          onProgress: async (partial, progress) => {
            controller.signal.throwIfAborted();
            const key = `service-${++snapshotSequence}`; put(key, partial); previewKey = key;
            port.postMessage({ type: "begin-baseline", id, snapshot: key, header: { schemaVersion: 1, revision: partial.revision } });
            for (const table of ATLAS_TABLES) {
              const added = partial[table].filter(row => !relayed.get(table)!.has(datasetEntityId(table, row)));
              await chunks(id, table, added, controller.signal);
              for (const row of added) relayed.get(table)!.add(datasetEntityId(table, row));
            }
            // One closed prefix at a time: acknowledge after the UI has assembled
            // it, so a fast loopback cannot flood the render thread with snapshots.
            const sequence = ++chunkSequence, ack = `${id}:${sequence}`;
            await new Promise<void>((resolve, reject) => {
              const abort = () => { acknowledgements.delete(ack); reject(controller.signal.reason); };
              controller.signal.addEventListener("abort", abort, { once: true });
              acknowledgements.set(ack, () => { controller.signal.removeEventListener("abort", abort); resolve(); });
              port.postMessage({ type: "baseline-checkpoint", id, sequence, progress });
            });
          },
        });
        controller.signal.throwIfAborted();
        const key = snapshotKeys.get(dataset) ?? `service-${++snapshotSequence}`;
        const baseKey = base && snapshotKeys.get(base);
        put(key, dataset);
        const browseId = browse.binding(dataset)?.id;
        if (previewKey === key || operation.knownSnapshots?.includes(key)) {
          port.postMessage({ type: "use-snapshot", id, snapshot: key, browseId });
        } else if (delta && baseKey && operation.knownSnapshots?.includes(baseKey)) {
          const { upserts, ...header } = delta;
          port.postMessage({ type: "begin-delta", id, snapshot: key, base: baseKey, delta: header, browseId });
          for (const table of ATLAS_TABLES) await chunks(id, table, upserts[table], controller.signal);
        } else {
          // A cancelled/evicted UI transfer can be repaired from this worker's
          // validated baseline without forcing another full HTTP download.
          port.postMessage({ type: "begin-snapshot", id, snapshot: key, browseId, header: { schemaVersion: dataset.schemaVersion, revision: dataset.revision, ...("view" in dataset && dataset.view === "browse" ? { view: "browse" as const } : {}) } });
          for (const table of ATLAS_TABLES) await chunks(id, table, dataset[table], controller.signal);
        }
      } else if (operation.kind === "page") {
        const dataset = get(operation.snapshot);
        const workerMapReferences = operation.mapReferencesKey ? mapRefsCache.get(operation.mapReferencesKey) : undefined;
        const effectiveOptions = workerMapReferences ? { ...operation.options, mapReferences: workerMapReferences } : operation.options;
        // The query engine freezes salary and cursor inputs at UTC midnight.
        // Publication filters alone depend on the exact clock. Keep unrecognised
        // timestamps intact so validation cannot be bypassed by a cache hit.
        const now = operation.options.now;
        const day = now === undefined ? new Date().toISOString() : now;
        const canonical = typeof day === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(day)
          && Number.isFinite(Date.parse(day)) && new Date(day).toISOString() === day;
        const clock = operation.query.publication || !canonical ? day : day.slice(0, 10) + "T00:00:00.000Z";
        const key = JSON.stringify([operation.query, { ...operation.options, now: clock }, workerMapReferences ? operation.mapReferencesKey : null, operation.page]);
        const cache = pages.get(dataset) ?? new Map<string, PageRead>();
        pages.set(dataset, cache);
        let read = cache.get(key);
        if (!read) {
          if ("view" in dataset && dataset.view === "browse" && !browse.has(dataset)) throw Object.assign(new Error("岗位浏览会话已释放，请重新读取索引。"), { code: "snapshot-missing" });
          const shared = new AbortController();
          const promise = (browse.has(dataset)
            ? browse.query(dataset, operation.query, effectiveOptions, { ...operation.page, signal: AbortSignal.any([shared.signal, AbortSignal.timeout(30_000)]) })
            : queryAtlasPageDirect(dataset, operation.query, effectiveOptions, { ...operation.page, signal: shared.signal }))
            .then(async value => {
              shared.signal.throwIfAborted();
              let geometry = geometries.get(value.summary.mapBuckets);
              if (!geometry) { geometry = prepareAtlasMapGeometry(value.summary.mapBuckets); geometries.set(value.summary.mapBuckets, geometry); }
              return { ...value, geometry: await geometry };
            });
          read = { promise, controller: shared, observers: 0 };
          cache.set(key, read);
          while (cache.size > 4) cache.delete(cache.keys().next().value!);
          void promise.catch(() => { if (cache.get(key) === read) cache.delete(key); });
        }
        const current = read;
        current.observers++;
        const detach = () => {
          if (--current.observers === 0) {
            if (cache.get(key) === current) cache.delete(key);
            current.controller.abort();
          }
        };
        controller.signal.addEventListener("abort", detach, { once: true });
        let result: AtlasPageResult;
        try {
          result = await current.promise;
        } finally {
          controller.signal.removeEventListener("abort", detach);
          if (!controller.signal.aborted) current.observers--;
        }
        controller.signal.throwIfAborted();
        const summary = { ...result.summary, mapBuckets: [] };
        const page = result.page === result.summary ? summary : { ...result.page, mapBuckets: [] };
        const geometry = result.geometry ? { ...result.geometry, data: { ...result.geometry.data, features: [] }, officeBucketIds: [], coordinateStacks: [] } : undefined;
        port.postMessage({ type: "begin-page", id, value: { ...result, summary, page, geometry } });
        await chunks(id, "summaryBuckets", result.summary.mapBuckets, controller.signal);
        if (page !== summary) await chunks(id, "pageBuckets", result.page.mapBuckets, controller.signal);
        if (result.geometry) {
          await chunks(id, "mapFeatures", result.geometry.data.features, controller.signal);
          await chunks(id, "officeBucketIds", result.geometry.officeBucketIds, controller.signal);
          await chunks(id, "coordinateStacks", result.geometry.coordinateStacks, controller.signal);
        }
      } else if (operation.kind === "detail") {
        const value = await browse.detail(get(operation.snapshot), operation.jobId, controller.signal);
        controller.signal.throwIfAborted(); port.postMessage({ type: "result", id, value }); return;
      } else if (operation.kind === "mapReferences") {
        const dataset = get(operation.snapshot);
        const referenced = new Set<string>();
        for (let i = 0; i < dataset.jobs.length; i++) {
          const job = dataset.jobs[i]!;
          if (job.workMode === "remote") continue;
          for (let j = 0; j < job.locationIds.length; j++) referenced.add(job.locationIds[j]!);
        }
        const eligibleIds = dataset.locations
          .filter(location => referenced.has(location.id) && location.kind !== "remote-region"
            && !location.coordinates && !!location.countryCode && !!location.city && location.verification !== "conflicting")
          .map(location => location.id)
          .sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
        if (!eligibleIds.length) {
          port.postMessage({ type: "result", id, value: null });
          return;
        }
        const mapRefKey = JSON.stringify([operation.ownerId, operation.endpoint, operation.snapshot]);
        let merged = mapRefsCache.get(mapRefKey);
        if (!merged) {
          const sourceClient = createAtlasSourceClient(operation.endpoint, operation.token, operation.ownerId);
          if (dataset.locations.length <= MAP_REFERENCE_BATCH_SIZE) {
            merged = await sourceClient.mapReferences({ expectedRevision: dataset.revision }, { signal: controller.signal });
          } else {
            const slices: string[][] = [];
            for (let offset = 0; offset < eligibleIds.length; offset += MAP_REFERENCE_BATCH_SIZE) {
              slices.push(eligibleIds.slice(offset, offset + MAP_REFERENCE_BATCH_SIZE));
            }
            const batches = new Array<MapReferencesResult>(slices.length);
            let nextSlice = 0;
            const runWorkerLane = async () => {
              while (true) {
                controller.signal.throwIfAborted();
                const idx = nextSlice++;
                if (idx >= slices.length) return;
                const chunk = slices[idx]!;
                const chunkKey = `${mapRefKey}|${idx}`;
                let batch = mapRefChunkCache.get(chunkKey);
                if (!batch) {
                  batch = await sourceClient.mapReferences(
                    { expectedRevision: dataset.revision, locationIds: chunk },
                    { signal: controller.signal },
                  );
                  mapRefChunkCache.delete(chunkKey);
                  mapRefChunkCache.set(chunkKey, batch);
                  while (mapRefChunkCache.size > 32) mapRefChunkCache.delete(mapRefChunkCache.keys().next().value!);
                }
                batches[idx] = batch;
              }
            };
            await Promise.all(
              Array.from({ length: Math.min(MAP_REFERENCE_CONCURRENCY, slices.length) }, () => runWorkerLane()),
            );
            controller.signal.throwIfAborted();
            merged = mergeMapReferences(batches, eligibleIds.length);
          }
          mapRefsCache.delete(mapRefKey);
          mapRefsCache.set(mapRefKey, merged);
          while (mapRefsCache.size > 8) mapRefsCache.delete(mapRefsCache.keys().next().value!);
        } else {
          mapRefsCache.delete(mapRefKey);
          mapRefsCache.set(mapRefKey, merged);
        }
        try { await prepareCityMapReferences(dataset, merged); }
        catch { throw new AtlasSourceServiceError("invalid-response", "城市分布参考与当前索引地点不一致，请重新读取；岗位列表仍可使用。"); }
        controller.signal.throwIfAborted();
        port.postMessage({ type: "result", id, value: { key: mapRefKey, summary: summarizeMapReferences(merged) } });
        return;
      } else {
        const dataset = get(operation.snapshot);
        if ("view" in dataset && dataset.view === "browse" && !browse.has(dataset)) throw Object.assign(new Error("岗位浏览会话已释放，请重新读取索引。"), { code: "snapshot-missing" });
        const key = JSON.stringify(operation.options), previous = coverages.get(dataset);
        const coverage = operation.options.now && previous?.key === key ? previous.value : getAtlasDataCoverage(dataset, operation.options);
        if (operation.options.now) coverages.set(dataset, { key, value: coverage });
        if (browse.has(dataset)) {
          const penetratedIds = operation.text.trim() ? await browse.penetration(dataset, operation.text, controller.signal) : [];
          controller.signal.throwIfAborted(); port.postMessage({ type: "result", id, value: { coverage, penetratedIds } }); return;
        }
        const companies = new Map(dataset.companies.map(company => [company.id, company]));
        const penetratedIds: string[] = [];
        if (operation.text.trim()) for (let index = 0; index < dataset.jobs.length; index++) {
          const job = dataset.jobs[index]!;
          if (analyzeAiJobRelevance(job, operation.text, companies.get(job.companyId)?.names[0]).isPenetrated) penetratedIds.push(job.id);
          if (index % 256 === 255) { await yieldTask(); controller.signal.throwIfAborted(); }
        }
        port.postMessage({ type: "result", id, value: { coverage, penetratedIds } }); return;
      }
      controller.signal.throwIfAborted(); port.postMessage({ type: "result", id });
    })().catch((error: unknown) => {
      const value = error instanceof Error ? error : new Error("岗位计算失败，请重试。");
      port.postMessage({
        type: "error",
        id,
        name: value.name,
        message: value.message,
        ...("code" in value && typeof value.code === "string" ? { code: value.code } : {}),
        ...("status" in value && typeof value.status === "number" ? { status: value.status } : {}),
      });
    }).finally(() => { controllers.delete(id); });
  };
}

// No DOM or network is touched by importing this module in a Node test.
if (typeof self !== "undefined" && typeof document === "undefined") startAtlasComputeWorker(self as unknown as WorkerPort);
