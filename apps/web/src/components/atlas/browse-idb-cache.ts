import {
  CanonicalJobSchema,
  CompanySchema,
  CompensationSchema,
  JobLocationSchema,
  SourceDefinitionSchema,
  SourceListingSchema,
  SourceObservationSchema,
  validateAtlasDatasetReferences,
  type AtlasDataset,
} from "@better-me/opportunities";
import { isAllowedAtlasOrigin } from "./preview-origin";

export const ATLAS_BROWSE_CACHE_DB = "betterme-atlas-browse-cache-v1";
export const ATLAS_BROWSE_CACHE_STORE = "snapshots";
export const ATLAS_BROWSE_CACHE_VERSION = 1;
export const ATLAS_BROWSE_CACHE_MAX_ENTRIES = 2;

const BROWSE_ID_RE = /^[a-f0-9]{32}$/;
const ALLOWED_RECORD_KEYS = new Set(["endpoint", "snapshot", "epoch", "savedAt", "bytes", "dataset", "datasetJson"]);
const LARGE_DATASET_JSON_MIN_JOBS = 500;
const LRU_TOUCH_MIN_AGE_MS = 60_000;

export type CachedAtlasBrowseEntry = {
  endpoint: string;
  snapshot: string;
  epoch: string;
  savedAt: number;
  bytes?: number;
  dataset: AtlasDataset;
};

type StoredAtlasBrowseRecord = {
  endpoint: string;
  snapshot: string;
  epoch: string;
  savedAt: number;
  bytes?: number;
  dataset?: AtlasDataset;
  datasetJson?: string;
};

export type AtlasBrowseCache = {
  read(endpoint: string): Promise<CachedAtlasBrowseEntry | undefined>;
  write(entry: CachedAtlasBrowseEntry): Promise<void>;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function validateBoundaryRows<T>(
  rows: unknown[],
  schema: { safeParse: (v: unknown) => { success: boolean } },
): rows is T[] {
  if (rows.length === 0) return true;
  if (!schema.safeParse(rows[0]).success) return false;
  if (rows.length > 1 && !schema.safeParse(rows[rows.length - 1]).success) return false;
  return true;
}

export function normalizeBrowseCacheEndpoint(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (
    !isAllowedAtlasOrigin(url) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  const normalizedPath = url.pathname.replace(/\/+$/, "");
  return normalizedPath ? `${url.origin}${normalizedPath}` : url.origin;
}

export function validateBrowseDatasetShape(dataset: unknown): dataset is AtlasDataset {
  if (!isPlainRecord(dataset) || Object.keys(dataset).length !== 11) return false;
  if (
    dataset.schemaVersion !== 1 ||
    typeof dataset.revision !== "number" ||
    !Number.isSafeInteger(dataset.revision) ||
    dataset.revision < 0 ||
    dataset.view !== "browse"
  ) {
    return false;
  }
  const { sources, companies, jobs, locations, compensations, listings, observations, snapshots } = dataset;
  if (
    !Array.isArray(sources) ||
    !Array.isArray(companies) ||
    !Array.isArray(jobs) ||
    !Array.isArray(locations) ||
    !Array.isArray(compensations) ||
    !Array.isArray(listings) ||
    !Array.isArray(observations) ||
    !Array.isArray(snapshots) ||
    snapshots.length !== 0
  ) {
    return false;
  }

  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    if (
      !isPlainRecord(job) ||
      typeof job.id !== "string" ||
      !job.id ||
      typeof job.companyId !== "string" ||
      typeof job.description !== "string" ||
      job.description.length > 0 ||
      job.selectedSnapshotId !== undefined ||
      !Array.isArray(job.locationIds) ||
      !Array.isArray(job.compensationIds) ||
      !Array.isArray(job.listingIds)
    ) {
      return false;
    }
  }

  for (let i = 0; i < observations.length; i++) {
    const obs = observations[i];
    if (
      !isPlainRecord(obs) ||
      typeof obs.id !== "string" ||
      !obs.id ||
      obs.rawText !== undefined ||
      obs.snapshotId !== undefined ||
      !Array.isArray(obs.warnings)
    ) {
      return false;
    }
  }

  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    if (!isPlainRecord(src) || typeof src.sourceId !== "string" || !src.sourceId) {
      return false;
    }
  }

  for (const table of [companies, locations, compensations, listings]) {
    for (let i = 0; i < table.length; i++) {
      const row = table[i];
      if (!isPlainRecord(row) || typeof row.id !== "string" || !row.id) {
        return false;
      }
    }
  }

  if (
    !validateBoundaryRows(sources, SourceDefinitionSchema) ||
    !validateBoundaryRows(companies, CompanySchema) ||
    !validateBoundaryRows(jobs, CanonicalJobSchema) ||
    !validateBoundaryRows(locations, JobLocationSchema) ||
    !validateBoundaryRows(compensations, CompensationSchema) ||
    !validateBoundaryRows(listings, SourceListingSchema) ||
    !validateBoundaryRows(observations, SourceObservationSchema)
  ) {
    return false;
  }

  const typedDataset = dataset as unknown as AtlasDataset;
  return validateAtlasDatasetReferences(typedDataset).length === 0;
}

function parseValidCachedEntry(
  raw: unknown,
  expectedEndpoint: string,
): { entry: CachedAtlasBrowseEntry; stored: StoredAtlasBrowseRecord } | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length < 5 || keys.length > 6 || keys.some((key) => !ALLOWED_RECORD_KEYS.has(key))) {
    return null;
  }
  if (
    raw.endpoint !== expectedEndpoint ||
    typeof raw.snapshot !== "string" ||
    !BROWSE_ID_RE.test(raw.snapshot) ||
    typeof raw.epoch !== "string" ||
    !BROWSE_ID_RE.test(raw.epoch) ||
    typeof raw.savedAt !== "number" ||
    !Number.isFinite(raw.savedAt) ||
    (raw.bytes !== undefined && (typeof raw.bytes !== "number" || !Number.isSafeInteger(raw.bytes) || raw.bytes < 0))
  ) {
    return null;
  }
  const hasDataset = raw.dataset !== undefined;
  const hasDatasetJson = typeof raw.datasetJson === "string";
  if (hasDataset === hasDatasetJson) {
    return null;
  }
  let parsedDataset: unknown = raw.dataset;
  if (hasDatasetJson) {
    try {
      parsedDataset = JSON.parse(raw.datasetJson as string);
    } catch {
      return null;
    }
  }
  if (!validateBrowseDatasetShape(parsedDataset)) {
    return null;
  }
  const entry: CachedAtlasBrowseEntry = {
    endpoint: expectedEndpoint,
    snapshot: raw.snapshot,
    epoch: raw.epoch,
    savedAt: raw.savedAt,
    ...(raw.bytes !== undefined ? { bytes: raw.bytes } : {}),
    dataset: parsedDataset,
  };
  const stored: StoredAtlasBrowseRecord = {
    endpoint: expectedEndpoint,
    snapshot: raw.snapshot,
    epoch: raw.epoch,
    savedAt: raw.savedAt,
    ...(raw.bytes !== undefined ? { bytes: raw.bytes } : {}),
    ...(hasDatasetJson ? { datasetJson: raw.datasetJson as string } : { dataset: parsedDataset }),
  };
  return { entry, stored };
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openCacheDatabase(factory: IDBFactory): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) {
        db?.close();
        return;
      }
      settled = true;
      resolve(db);
    };
    let openReq: IDBOpenDBRequest;
    try {
      openReq = factory.open(ATLAS_BROWSE_CACHE_DB, ATLAS_BROWSE_CACHE_VERSION);
    } catch {
      finish(null);
      return;
    }
    openReq.onupgradeneeded = () => {
      try {
        const db = openReq.result;
        if (!db.objectStoreNames.contains(ATLAS_BROWSE_CACHE_STORE)) {
          db.createObjectStore(ATLAS_BROWSE_CACHE_STORE, { keyPath: "endpoint" });
        }
      } catch {
        try {
          openReq.transaction?.abort();
        } catch {
          /* Ignore abort error on degraded IndexedDB. */
        }
      }
    };
    openReq.onerror = () => finish(null);
    openReq.onblocked = () => finish(null);
    openReq.onsuccess = () => {
      const db = openReq.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          /* Ignore close error. */
        }
      };
      if (
        db.version !== ATLAS_BROWSE_CACHE_VERSION ||
        !db.objectStoreNames.contains(ATLAS_BROWSE_CACHE_STORE)
      ) {
        db.close();
        finish(null);
        return;
      }
      finish(db);
    };
  });
}

/**
 * Bounded, corruption-safe IndexedDB cache for read-only Atlas browse projections.
 * Keyed strictly by canonical `endpoint` origin — bearer tokens are NEVER stored.
 */
export function createAtlasBrowseIdbCache(
  idbFactory: IDBFactory | null | undefined = typeof indexedDB !== "undefined" ? indexedDB : undefined,
): AtlasBrowseCache {
  if (!idbFactory) {
    return {
      async read() {
        return undefined;
      },
      async write() {},
    };
  }

  const deleteCorrupted = async (db: IDBDatabase, key: string): Promise<void> => {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(ATLAS_BROWSE_CACHE_STORE, "readwrite");
        tx.objectStore(ATLAS_BROWSE_CACHE_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  };

  return {
    async read(endpoint: string): Promise<CachedAtlasBrowseEntry | undefined> {
      const normalized = normalizeBrowseCacheEndpoint(endpoint);
      if (!normalized) return undefined;
      const db = await openCacheDatabase(idbFactory);
      if (!db) return undefined;
      try {
        const raw = await new Promise<unknown>((resolve) => {
          try {
            const tx = db.transaction(ATLAS_BROWSE_CACHE_STORE, "readonly");
            const req = tx.objectStore(ATLAS_BROWSE_CACHE_STORE).get(normalized);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(undefined);
            tx.onabort = () => resolve(undefined);
          } catch {
            resolve(undefined);
          }
        });
        if (raw === undefined) {
          try {
            db.close();
          } catch {
            /* Ignore close error. */
          }
          return undefined;
        }
        const parsed = parseValidCachedEntry(raw, normalized);
        if (!parsed) {
          await deleteCorrupted(db, normalized);
          try {
            db.close();
          } catch {
            /* Ignore close error. */
          }
          return undefined;
        }
        // Refresh LRU recency timestamp asynchronously only when stale so warm reloads skip heavy puts.
        if (Date.now() - parsed.entry.savedAt >= LRU_TOUCH_MIN_AGE_MS) {
          const touched: StoredAtlasBrowseRecord = {
            ...parsed.stored,
            savedAt: Date.now(),
          };
          void new Promise<void>((resolve) => {
            try {
              const tx = db.transaction(ATLAS_BROWSE_CACHE_STORE, "readwrite");
              tx.objectStore(ATLAS_BROWSE_CACHE_STORE).put(touched);
              tx.oncomplete = () => resolve();
              tx.onerror = () => resolve();
              tx.onabort = () => resolve();
            } catch {
              resolve();
            }
          }).finally(() => {
            try {
              db.close();
            } catch {
              /* Ignore close error. */
            }
          });
        } else {
          try {
            db.close();
          } catch {
            /* Ignore close error. */
          }
        }
        return parsed.entry;
      } catch {
        try {
          db.close();
        } catch {
          /* Ignore close error. */
        }
        return undefined;
      }
    },

    async write(entry: CachedAtlasBrowseEntry): Promise<void> {
      const normalized = normalizeBrowseCacheEndpoint(entry.endpoint);
      if (
        !normalized ||
        !BROWSE_ID_RE.test(entry.snapshot) ||
        !BROWSE_ID_RE.test(entry.epoch) ||
        !("view" in entry.dataset) ||
        entry.dataset.view !== "browse"
      ) {
        return;
      }
      const record: StoredAtlasBrowseRecord = {
        endpoint: normalized,
        snapshot: entry.snapshot,
        epoch: entry.epoch,
        savedAt: Number.isFinite(entry.savedAt) ? entry.savedAt : Date.now(),
        ...(entry.bytes !== undefined && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0
          ? { bytes: entry.bytes }
          : {}),
        ...(entry.dataset.jobs.length > LARGE_DATASET_JSON_MIN_JOBS
          ? { datasetJson: JSON.stringify(entry.dataset) }
          : { dataset: entry.dataset }),
      };
      const db = await openCacheDatabase(idbFactory);
      if (!db) return;
      try {
        await new Promise<void>((resolve) => {
          try {
            const tx = db.transaction(ATLAS_BROWSE_CACHE_STORE, "readwrite");
            const store = tx.objectStore(ATLAS_BROWSE_CACHE_STORE);
            void (async () => {
              await idbRequest(store.put(record));
              const all = await idbRequest(store.getAll());
              if (Array.isArray(all) && all.length > ATLAS_BROWSE_CACHE_MAX_ENTRIES) {
                const sorted = [...all].sort((a, b) => {
                  const ta = isPlainRecord(a) && typeof a.savedAt === "number" ? a.savedAt : 0;
                  const tb = isPlainRecord(b) && typeof b.savedAt === "number" ? b.savedAt : 0;
                  return ta - tb;
                });
                const evictCount = sorted.length - ATLAS_BROWSE_CACHE_MAX_ENTRIES;
                for (let i = 0; i < evictCount; i++) {
                  const candidate = sorted[i];
                  if (isPlainRecord(candidate) && typeof candidate.endpoint === "string" && candidate.endpoint !== normalized) {
                    await idbRequest(store.delete(candidate.endpoint));
                  }
                }
              }
            })().catch(() => {
              try {
                tx.abort();
              } catch {
                resolve();
              }
            });
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
          } catch {
            resolve();
          }
        });
      } finally {
        try {
          db.close();
        } catch {
          /* Ignore close error. */
        }
      }
    },
  };
}
