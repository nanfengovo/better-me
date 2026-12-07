export type ModuleErrorKind = "stale_chunk" | "network" | "runtime";

export type RecoveryStepStatus = "idle" | "running" | "done" | "warn";

export interface RecoveryStepUpdate {
  index: 0 | 1 | 2;
  status: RecoveryStepStatus;
  detail: string;
}

export interface LocalDataSummary {
  storageEntries: number;
  databaseCount: number;
}

const STALE_CHUNK_PATTERNS = [
  /does not provide an export named/i,
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /loading (?:css )?chunk [\w-]+ failed/i,
  /chunkloaderror/i,
  /outdated optimize dep/i,
  /unable to preload css/i,
];

const NETWORK_PATTERNS = [
  /\bfailed to fetch\b/i,
  /\bnetworkerror\b/i,
  /\bload failed\b/i,
  /err_connection_refused/i,
  /err_internet_disconnected/i,
  /err_network/i,
  /fetch.*timeout|timed out/i,
];

const LOCAL_PATH_PATTERN = /(?:file:\/\/)?(?:\/Users\/[^\s:'")]+|\/home\/[^\s:'")]+|[A-Za-z]:\\[^\s:'")]+)/g;
const SENSITIVE_KEY_PATTERN = /token|secret|apikey|api[-_]?key|auth|credential|llm[-_]?config|password|cookie/i;
const BETTERME_KEY_PATTERN = /^(?:better-?me[.:_-])/i;

const AUTO_RELOAD_STORAGE_KEY = "betterme:auto-chunk-reload:v1";
const AUTO_RELOAD_COOLDOWN_MS = 15_000;
export const RECOVERY_QUERY_PARAM = "_bm_recover";

export function errorReferenceCode(kind: ModuleErrorKind): string {
  if (kind === "stale_chunk") return "BM-CACHE-02";
  if (kind === "network") return "BM-NET-03";
  return "BM-VIEW-04";
}

export function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const prefix = error.name && error.name !== "Error" ? `${error.name}: ` : "";
    return `${prefix}${error.message || ""}`.trim() || error.name || "Unknown error";
  }
  if (typeof error === "string") return error.trim() || "Unknown error";
  if (error && typeof error === "object" && "message" in error) {
    const raw = (error as { message?: unknown }).message;
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return "Unknown error";
}

export function classifyModuleError(error: unknown): ModuleErrorKind {
  const message = extractErrorMessage(error);
  if (STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(message))) {
    return "stale_chunk";
  }
  if (NETWORK_PATTERNS.some((pattern) => pattern.test(message))) {
    return "network";
  }
  return "runtime";
}

export function sanitizeErrorMessage(raw: string, maxLength = 280): string {
  const normalized = raw
    .replace(LOCAL_PATH_PATTERN, "<local-path>")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "Unknown error";
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 1)}…` : normalized;
}

export function formatModuleRecoveryReport(input: {
  label: string;
  kind: ModuleErrorKind;
  error: unknown;
  attempt: number;
  occurredAt?: string;
}): string {
  const timestamp = input.occurredAt ?? new Date().toISOString();
  const safeMessage = sanitizeErrorMessage(extractErrorMessage(input.error));
  return [
    `Code: ${errorReferenceCode(input.kind)}`,
    `Module: ${input.label}`,
    `Category: ${input.kind}`,
    `Retry attempt: ${input.attempt}`,
    `Time: ${timestamp}`,
    `Detail: ${safeMessage}`,
  ].join("\n");
}

export function buildCacheBustedUrl(href: string, timestamp = Date.now()): string {
  try {
    const url = new URL(href);
    url.searchParams.set(RECOVERY_QUERY_PARAM, String(timestamp));
    return url.toString();
  } catch {
    return href;
  }
}

export function clearRecoveryQueryParam(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(RECOVERY_QUERY_PARAM)) return;
    url.searchParams.delete(RECOVERY_QUERY_PARAM);
    window.history.replaceState(window.history.state, "", url.toString());
  } catch {
    /* Ignore restricted history environments. */
  }
}

/**
 * Clears browser CacheStorage and stale Service Worker registrations.
 * Strictly never touches localStorage, IndexedDB, or OPFS where user data lives.
 */
export async function clearStaleBrowserCaches(options?: {
  cachesApi?: Pick<CacheStorage, "keys" | "delete"> | null;
  serviceWorkerApi?: Pick<ServiceWorkerContainer, "getRegistrations"> | null;
}): Promise<{ clearedCaches: number; unregisteredWorkers: number }> {
  let clearedCaches = 0;
  let unregisteredWorkers = 0;

  const cachesApi = options?.cachesApi !== undefined
    ? options.cachesApi
    : (typeof window !== "undefined" && "caches" in window ? window.caches : null);
  if (cachesApi) {
    try {
      const names = await cachesApi.keys();
      await Promise.all(
        names.map(async (name) => {
          const removed = await cachesApi.delete(name);
          if (removed) clearedCaches += 1;
        }),
      );
    } catch {
      /* Ignore opaque or restricted CacheStorage access. */
    }
  }

  const swApi = options?.serviceWorkerApi !== undefined
    ? options.serviceWorkerApi
    : (typeof navigator !== "undefined" && "serviceWorker" in navigator ? navigator.serviceWorker : null);
  if (swApi?.getRegistrations) {
    try {
      const registrations = await swApi.getRegistrations();
      await Promise.all(
        registrations.map(async (reg) => {
          const ok = await reg.unregister();
          if (ok) unregisteredWorkers += 1;
        }),
      );
    } catch {
      /* Ignore restricted ServiceWorker access. */
    }
  }

  return { clearedCaches, unregisteredWorkers };
}

export async function inspectLocalDataSummary(options?: {
  storage?: Pick<Storage, "length" | "key"> | null;
  indexedDbApi?: { databases?: () => Promise<Array<{ name?: string }>> } | null;
}): Promise<LocalDataSummary> {
  let storageEntries = 0;
  let databaseCount = 0;

  const storage = options?.storage !== undefined
    ? options.storage
    : (typeof window !== "undefined" ? window.localStorage : null);
  if (storage) {
    try {
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && BETTERME_KEY_PATTERN.test(key) && !SENSITIVE_KEY_PATTERN.test(key)) {
          storageEntries += 1;
        }
      }
    } catch {
      /* Ignore restricted storage access. */
    }
  }

  const idb = options?.indexedDbApi !== undefined
    ? options.indexedDbApi
    : (typeof window !== "undefined" ? (window.indexedDB as { databases?: () => Promise<Array<{ name?: string }>> } | undefined) ?? null : null);
  if (idb && typeof idb.databases === "function") {
    try {
      const dbs = await idb.databases();
      databaseCount = dbs.filter((db) => db.name && BETTERME_KEY_PATTERN.test(db.name)).length;
    } catch {
      /* Ignore browsers where indexedDB.databases() is restricted. */
    }
  }

  return { storageEntries, databaseCount };
}

export function collectSafeLocalBackupPayload(storage?: Pick<Storage, "length" | "key" | "getItem"> | null): {
  exportedAt: string;
  entryCount: number;
  records: Record<string, string>;
} {
  const source = storage !== undefined
    ? storage
    : (typeof window !== "undefined" ? window.localStorage : null);
  const records: Record<string, string> = {};
  if (source) {
    try {
      for (let i = 0; i < source.length; i += 1) {
        const key = source.key(i);
        if (!key || !BETTERME_KEY_PATTERN.test(key) || SENSITIVE_KEY_PATTERN.test(key)) continue;
        const value = source.getItem(key);
        if (value !== null) records[key] = value;
      }
    } catch {
      /* Ignore restricted storage access. */
    }
  }
  return {
    exportedAt: new Date().toISOString(),
    entryCount: Object.keys(records).length,
    records,
  };
}

export function downloadSafeLocalBackup(storage?: Pick<Storage, "length" | "key" | "getItem"> | null): number {
  const payload = collectSafeLocalBackupPayload(storage);
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return payload.entryCount;
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const stamp = payload.exportedAt.slice(0, 19).replace(/[:T]/g, "-");
  anchor.href = objectUrl;
  anchor.download = `betterme-local-backup-${stamp}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return payload.entryCount;
}

export function performCacheBustedNavigation(href?: string): void {
  if (typeof window === "undefined") return;
  const target = buildCacheBustedUrl(href ?? window.location.href);
  window.location.replace(target);
}

export function tryAutoRecoverStaleChunk(options?: {
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  now?: number;
  scopeKey?: string;
  reload?: () => void;
  clearCaches?: () => Promise<unknown>;
}): boolean {
  const now = options?.now ?? Date.now();
  const scopeKey = options?.scopeKey ?? (typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "/");
  const storage = options?.storage !== undefined
    ? options.storage
    : (typeof window !== "undefined" ? window.sessionStorage : null);
  const reload = options?.reload ?? (() => performCacheBustedNavigation());

  try {
    const raw = storage?.getItem(AUTO_RELOAD_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { scopeKey?: string; timestamp?: number };
      if (parsed.scopeKey === scopeKey && typeof parsed.timestamp === "number" && now - parsed.timestamp < AUTO_RELOAD_COOLDOWN_MS) {
        return false;
      }
    }
    storage?.setItem(AUTO_RELOAD_STORAGE_KEY, JSON.stringify({ scopeKey, timestamp: now }));
  } catch {
    return false;
  }

  const cleanup = options?.clearCaches ?? (() => clearStaleBrowserCaches());
  void Promise.resolve(cleanup()).finally(() => {
    reload();
  });
  return true;
}

function wait(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export async function runOneClickWorkspaceRecovery(options: {
  onStep: (update: RecoveryStepUpdate) => void;
  onNavigate?: () => void;
  settleMs?: number;
  clearCaches?: () => Promise<{ clearedCaches: number; unregisteredWorkers: number }>;
  inspectData?: () => Promise<LocalDataSummary>;
  labels: {
    cleaning: string;
    cleaned: string;
    verifying: string;
    verified: (summary: LocalDataSummary) => string;
    reloading: string;
    ready: string;
  };
}): Promise<LocalDataSummary> {
  const settleMs = options.settleMs ?? 220;

  options.onStep({ index: 0, status: "running", detail: options.labels.cleaning });
  await (options.clearCaches ? options.clearCaches() : clearStaleBrowserCaches());
  await wait(settleMs);
  options.onStep({ index: 0, status: "done", detail: options.labels.cleaned });

  options.onStep({ index: 1, status: "running", detail: options.labels.verifying });
  const summary = await (options.inspectData ? options.inspectData() : inspectLocalDataSummary());
  await wait(settleMs);
  options.onStep({ index: 1, status: "done", detail: options.labels.verified(summary) });

  options.onStep({ index: 2, status: "running", detail: options.labels.reloading });
  await wait(settleMs);
  options.onStep({ index: 2, status: "done", detail: options.labels.ready });

  if (options.onNavigate) {
    options.onNavigate();
  } else {
    performCacheBustedNavigation();
  }

  return summary;
}
