import { z } from "zod";
import {
  agentOrigin,
  captureIdentityLease,
  currentPrincipal,
  ownerDatabase,
  ownedFetch,
  privateStorage,
  subscribeIdentityChange,
} from "../../lib/identity";
import { readRuntimeConnection } from "../../lib/runtime-connection";
import { isStaticPublicPreview } from "../../lib/runtime-mode";
import { validateTranslatedDocument } from "./jd-translation-validator";

const CACHE_VERSION = 2;
const HOT_STORAGE_KEY = "betterme.atlas-jd-translations.hot.v2";
const IDB_STORE = "translations";
const MAX_MEMORY_ENTRIES = 160;
const MAX_HOT_ENTRIES = 24;
const MAX_HOT_CHARS = 180_000;
const MAX_IDB_ENTRIES = 1_000;

export const CachedJdTranslationSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  jobId: z.string().min(1).max(256),
  snapshotId: z.string().max(256).optional(),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().min(1).max(2_000),
  description: z.string().max(120_000),
  preferredView: z.enum(["translated", "original"]),
  updatedAt: z.number().int().positive(),
}).strict();

export type CachedJdTranslation = z.infer<typeof CachedJdTranslationSchema>;

export type JdTranslationLookupInput = {
  jobId: string;
  snapshotId?: string;
  title: string;
  description: string;
};

// Pure-JS synchronous SHA-256 so cache keys are identical across L1 sync, IDB, and server L2.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const textEncoder = new TextEncoder();

export function sha256HexSync(input: string): string {
  const bytes = textEncoder.encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hi, false);
  view.setUint32(paddedLen - 4, lo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3);
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

export function computeJdTranslationKeys(input: JdTranslationLookupInput): { key: string; sourceHash: string } {
  const sourceHash = sha256HexSync(`v${CACHE_VERSION}\0${input.title}\0${input.description}`);
  const key = sha256HexSync(`doc\0${input.jobId}\0${input.snapshotId ?? ""}\0${sourceHash}`);
  return { key, sourceHash };
}

type OwnerTranslationCacheState = {
  ownerId: string;
  memory: Map<string, CachedJdTranslation>;
  hotLoaded: boolean;
  dbPromise?: Promise<IDBDatabase | null>;
};

let ownerState: OwnerTranslationCacheState | undefined;
let identitySubscribed = false;

function ensureIdentityReset(): void {
  if (identitySubscribed) return;
  identitySubscribed = true;
  subscribeIdentityChange(() => {
    if (ownerState?.dbPromise) {
      void ownerState.dbPromise.then((db) => db?.close()).catch(() => undefined);
    }
    ownerState = undefined;
  });
}

function getOwnerState(): OwnerTranslationCacheState | undefined {
  ensureIdentityReset();
  const ownerId = currentPrincipal()?.id;
  if (!ownerId) return undefined;
  if (ownerState && ownerState.ownerId === ownerId) return ownerState;
  if (ownerState?.dbPromise) {
    void ownerState.dbPromise.then((db) => db?.close()).catch(() => undefined);
  }
  ownerState = {
    ownerId,
    memory: new Map(),
    hotLoaded: false,
  };
  return ownerState;
}

function rememberMemory(state: OwnerTranslationCacheState, entry: CachedJdTranslation): void {
  state.memory.delete(entry.key);
  if (state.memory.size >= MAX_MEMORY_ENTRIES) {
    const oldest = state.memory.keys().next().value;
    if (oldest !== undefined) state.memory.delete(oldest);
  }
  state.memory.set(entry.key, entry);
}

function hydrateHotIndexSync(state: OwnerTranslationCacheState): void {
  if (state.hotLoaded) return;
  state.hotLoaded = true;
  try {
    const raw = privateStorage.getItem(HOT_STORAGE_KEY);
    if (!raw) return;
    const parsed = z.array(CachedJdTranslationSchema).safeParse(JSON.parse(raw));
    if (!parsed.success) return;
    for (const entry of parsed.data) {
      if (!validateTranslatedDocument({ title: entry.title, description: entry.description }).ok) continue;
      rememberMemory(state, entry);
    }
  } catch {
    /* Ignore unreadable hot cache. */
  }
}

function persistHotIndexSync(state: OwnerTranslationCacheState): void {
  try {
    const entries = [...state.memory.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    const picked: CachedJdTranslation[] = [];
    let chars = 0;
    for (const entry of entries) {
      if (picked.length >= MAX_HOT_ENTRIES) break;
      const estimate = entry.title.length + entry.description.length + 220;
      if (picked.length > 0 && chars + estimate > MAX_HOT_CHARS) break;
      picked.push(entry);
      chars += estimate;
    }
    privateStorage.setItem(HOT_STORAGE_KEY, JSON.stringify(picked));
  } catch {
    /* Quota errors on hot index are harmless; IDB and server L2 still hold the record. */
  }
}

function openOwnerIdb(state: OwnerTranslationCacheState): Promise<IDBDatabase | null> {
  if (typeof globalThis.indexedDB === "undefined") return Promise.resolve(null);
  if (state.dbPromise) return state.dbPromise;
  const dbName = ownerDatabase("betterme-atlas-jd-translations-v1");
  state.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = globalThis.indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: "key" });
          store.createIndex("updatedAt", "updatedAt", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return state.dbPromise;
}

async function readIdbEntry(state: OwnerTranslationCacheState, key: string): Promise<CachedJdTranslation | undefined> {
  const db = await openOwnerIdb(state);
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => {
        const parsed = CachedJdTranslationSchema.safeParse(req.result);
        resolve(parsed.success ? parsed.data : undefined);
      };
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

async function writeIdbEntry(state: OwnerTranslationCacheState, entry: CachedJdTranslation): Promise<void> {
  const db = await openOwnerIdb(state);
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      store.put(entry);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - MAX_IDB_ENTRIES;
        if (excess <= 0) return;
        let removed = 0;
        const cursorReq = store.index("updatedAt").openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || removed >= excess) return;
          cursor.delete();
          removed += 1;
          cursor.continue();
        };
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function remoteHeaders(): Record<string, string> {
  const runtime = readRuntimeConnection();
  return {
    "Content-Type": "application/json",
    ...(!runtime?.sessionAuth
      ? { Authorization: `Bearer ${runtime?.agentToken ?? "better-me-agent-token"}` }
      : {}),
  };
}

function canUseRemoteStore(): boolean {
  if (isStaticPublicPreview()) return false;
  try {
    return /^https?:\/\//i.test(agentOrigin());
  } catch {
    return false;
  }
}

async function readRemoteEntry(key: string, signal?: AbortSignal): Promise<CachedJdTranslation | undefined> {
  if (!canUseRemoteStore()) return undefined;
  try {
    const url = new URL(`/api/v1/agent/atlas/translations?key=${encodeURIComponent(key)}`, agentOrigin()).href;
    const response = await ownedFetch(url, {
      method: "GET",
      headers: remoteHeaders(),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2_500)]) : AbortSignal.timeout(2_500),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const payload = await response.json().catch(() => undefined) as { entry?: Record<string, unknown> | null } | undefined;
    if (!payload?.entry) return undefined;
    const { ownerId: _ignoredOwner, ...rest } = payload.entry;
    void _ignoredOwner;
    const parsed = CachedJdTranslationSchema.safeParse(rest);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function writeRemoteEntry(entry: CachedJdTranslation): Promise<void> {
  if (!canUseRemoteStore()) return;
  try {
    const url = new URL("/api/v1/agent/atlas/translations", agentOrigin()).href;
    const response = await ownedFetch(url, {
      method: "POST",
      headers: remoteHeaders(),
      body: JSON.stringify({
        key: entry.key,
        jobId: entry.jobId,
        ...(entry.snapshotId !== undefined ? { snapshotId: entry.snapshotId } : {}),
        sourceHash: entry.sourceHash,
        title: entry.title,
        description: entry.description,
        preferredView: entry.preferredView,
      }),
    });
    void response.body?.cancel().catch(() => undefined);
  } catch {
    /* Remote cache sync is best-effort; L1/IDB retains the local translation. */
  }
}

async function patchRemotePreferredView(key: string, preferredView: "translated" | "original"): Promise<void> {
  if (!canUseRemoteStore()) return;
  try {
    const url = new URL("/api/v1/agent/atlas/translations", agentOrigin()).href;
    const response = await ownedFetch(url, {
      method: "PATCH",
      headers: remoteHeaders(),
      body: JSON.stringify({ key, preferredView }),
    });
    void response.body?.cancel().catch(() => undefined);
  } catch {
    /* Best-effort sync. */
  }
}

/** 0ms synchronous L1 lookup (memory + owner-scoped hot storage). Returns undefined when unauthenticated. */
export function readCachedJdTranslationSync(input: JdTranslationLookupInput): CachedJdTranslation | undefined {
  const state = getOwnerState();
  if (!state) return undefined;
  hydrateHotIndexSync(state);
  const { key, sourceHash } = computeJdTranslationKeys(input);
  const entry = state.memory.get(key);
  if (!entry || entry.sourceHash !== sourceHash || entry.jobId !== input.jobId || entry.snapshotId !== input.snapshotId) {
    return undefined;
  }
  if (!validateTranslatedDocument({ title: entry.title, description: entry.description }, { title: input.title, description: input.description }).ok) {
    state.memory.delete(key);
    persistHotIndexSync(state);
    return undefined;
  }
  rememberMemory(state, entry);
  return entry;
}

/** Asynchronous L1b (IndexedDB) + L2 (owner backend store) lookup. */
export async function readCachedJdTranslationAsync(
  input: JdTranslationLookupInput,
  signal?: AbortSignal,
): Promise<CachedJdTranslation | undefined> {
  const state = getOwnerState();
  if (!state) return undefined;
  const syncHit = readCachedJdTranslationSync(input);
  if (syncHit) return syncHit;
  const lease = captureIdentityLease();
  const { key, sourceHash } = computeJdTranslationKeys(input);
  const matches = (candidate: CachedJdTranslation | undefined): candidate is CachedJdTranslation =>
    Boolean(
      candidate
      && candidate.key === key
      && candidate.sourceHash === sourceHash
      && candidate.jobId === input.jobId
      && candidate.snapshotId === input.snapshotId
      && validateTranslatedDocument(
        { title: candidate.title, description: candidate.description },
        { title: input.title, description: input.description },
      ).ok,
    );
  const idbHit = await readIdbEntry(state, key);
  if (signal?.aborted) return undefined;
  try { lease.assert(); } catch { return undefined; }
  if (matches(idbHit)) {
    rememberMemory(state, idbHit);
    persistHotIndexSync(state);
    return idbHit;
  }
  const remoteHit = await readRemoteEntry(key, signal);
  if (signal?.aborted) return undefined;
  try { lease.assert(); } catch { return undefined; }
  if (matches(remoteHit)) {
    rememberMemory(state, remoteHit);
    persistHotIndexSync(state);
    void writeIdbEntry(state, remoteHit);
    return remoteHit;
  }
  return undefined;
}

/** Persists a validated JD translation across L1 memory, hot localStorage, IndexedDB, and owner L2 store. */
export function writeCachedJdTranslation(
  input: JdTranslationLookupInput,
  translated: { title: string; description: string },
  preferredView: "translated" | "original" = "translated",
): void {
  const state = getOwnerState();
  if (!state) return;
  if (!validateTranslatedDocument(translated, { title: input.title, description: input.description }).ok) {
    return;
  }
  hydrateHotIndexSync(state);
  const { key, sourceHash } = computeJdTranslationKeys(input);
  const entry = CachedJdTranslationSchema.parse({
    version: CACHE_VERSION,
    key,
    jobId: input.jobId,
    ...(input.snapshotId !== undefined ? { snapshotId: input.snapshotId } : {}),
    sourceHash,
    title: translated.title,
    description: translated.description,
    preferredView,
    updatedAt: Date.now(),
  });
  rememberMemory(state, entry);
  persistHotIndexSync(state);
  void writeIdbEntry(state, entry);
  void writeRemoteEntry(entry);
}

/** Updates only the preferred view ("translated" vs "original") for an already cached JD translation. */
export function updateCachedJdTranslationView(
  input: JdTranslationLookupInput,
  preferredView: "translated" | "original",
): void {
  const state = getOwnerState();
  if (!state) return;
  hydrateHotIndexSync(state);
  const { key, sourceHash } = computeJdTranslationKeys(input);
  const existing = state.memory.get(key);
  if (!existing || existing.sourceHash !== sourceHash) return;
  const next: CachedJdTranslation = {
    ...existing,
    preferredView,
    updatedAt: Date.now(),
  };
  rememberMemory(state, next);
  persistHotIndexSync(state);
  void writeIdbEntry(state, next);
  void patchRemotePreferredView(key, preferredView);
}

/** Test helper: clears in-memory state for the current process without touching storage. */
export function resetJdTranslationCacheMemoryForTests(): void {
  if (ownerState?.dbPromise) {
    void ownerState.dbPromise.then((db) => db?.close()).catch(() => undefined);
  }
  ownerState = undefined;
}
