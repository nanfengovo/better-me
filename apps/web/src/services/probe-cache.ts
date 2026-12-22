import { agentOrigin, currentPrincipal } from "../lib/identity";

type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

const inFlight = new Map<string, Promise<unknown>>();
const resolved = new Map<string, CacheEntry<unknown>>();
const fetchIds = new WeakMap<object, number>();
let nextFetchId = 1;
let signOutHookBound = false;

function fetchIdentity(fn: unknown): number {
  if (!fn || (typeof fn !== "function" && typeof fn !== "object")) return 0;
  let id = fetchIds.get(fn as object);
  if (!id) {
    id = nextFetchId++;
    fetchIds.set(fn as object, id);
  }
  return id;
}

function bindSignOutReset(): void {
  if (signOutHookBound || typeof window === "undefined") return;
  signOutHookBound = true;
  window.addEventListener("betterme:before-sign-out", () => {
    clearProbeCache();
  });
}

function createAbortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? createAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? createAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function buildProbeCacheKey(
  namespace: string,
  options: { baseUrl?: string; fetchImpl?: unknown } = {},
): string {
  const principalId = currentPrincipal()?.id ?? "anon";
  const origin = options.baseUrl ?? agentOrigin();
  const fetchTag = fetchIdentity(options.fetchImpl ?? globalThis.fetch);
  return `${principalId}|${origin}|${fetchTag}|${namespace}`;
}

/**
 * Deduplicates overlapping read-only capability/status probes per principal and host origin.
 * Caller AbortSignals detach only the caller's waiter without aborting the shared in-flight HTTP read,
 * avoiding `net::ERR_ABORTED` fetch storms during rapid workspace navigation.
 */
export function runDedupedProbe<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: { ttlMs?: number; signal?: AbortSignal; force?: boolean } = {},
): Promise<T> {
  bindSignOutReset();
  const { ttlMs = 2_000, signal, force = false } = options;
  if (signal?.aborted) return Promise.reject(signal.reason ?? createAbortError());

  if (!force) {
    const cached = resolved.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.value as T);
    }
    const pending = inFlight.get(key) as Promise<T> | undefined;
    if (pending) {
      return raceWithSignal(pending, signal);
    }
  }

  let rawPromise: Promise<T>;
  try {
    rawPromise = Promise.resolve(fetcher());
  } catch (error) {
    rawPromise = Promise.reject(error);
  }

  const shared = rawPromise
    .then(value => {
      if (ttlMs > 0 && inFlight.get(key) === shared) {
        resolved.set(key, { value, expiresAt: Date.now() + ttlMs });
      }
      return value;
    })
    .finally(() => {
      if (inFlight.get(key) === shared) {
        inFlight.delete(key);
      }
    });

  // Prevent unhandled rejections if every waiter detaches via AbortSignal before a failure settles.
  void shared.catch(() => {});

  inFlight.set(key, shared);
  return raceWithSignal(shared, signal);
}

/** After a write, older reads can finish for their callers but cannot refill this cache entry. */
export function invalidateProbeCacheKey(key: string): void {
  resolved.delete(key);
  inFlight.delete(key);
}

export function invalidateProbeCache(substring?: string): void {
  if (!substring) {
    resolved.clear();
    return;
  }
  for (const key of resolved.keys()) {
    if (key.includes(substring)) resolved.delete(key);
  }
}

export function clearProbeCache(): void {
  resolved.clear();
  inFlight.clear();
}
