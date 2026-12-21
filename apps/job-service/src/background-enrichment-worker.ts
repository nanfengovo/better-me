type BatchResult = {
  processed: number;
  status: { nextRetryAt?: string };
};

type Processor = {
  processEnrichmentBatch(options?: { limit?: number; actorScope?: string; signal?: AbortSignal }): Promise<BatchResult>;
  backfillAreas?(options: { signal: AbortSignal }): { scanned: number; done: boolean };
  listActiveEnrichmentScopes?(): Promise<string[]>;
};

export type BackgroundEnrichmentWorkerState = {
  workerState: "idle" | "running" | "stopped" | "error";
  workerError?: string;
};

export type BackgroundEnrichmentWorker = {
  wake(): void;
  status(): BackgroundEnrichmentWorkerState;
  stop(): Promise<void>;
};

type WorkerOptions = {
  actorScope?: string;
  batchSize?: number;
  pollIntervalMs?: number;
  batchPacingMs?: number;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => () => void;
  /** Serialize only the bounded local repository batch, never remote lookups. */
  runLocalBatch?: (operation: () => Promise<BatchResult>) => Promise<BatchResult>;
};

const workers = new WeakMap<Processor, Map<string, BackgroundEnrichmentWorker>>();

/** Service-owned lifetime: neither an HTTP disconnect nor a search owns this signal. */
export function startBackgroundEnrichmentWorker(repository: Processor, options: WorkerOptions = {}): BackgroundEnrichmentWorker {
  const fixedActorScope = options.actorScope;
  const workerKey = fixedActorScope ?? "*";
  const existing = workers.get(repository)?.get(workerKey);
  if (existing) return existing;
  const batchSize = options.batchSize ?? 16;
  const interval = options.pollIntervalMs ?? 1000;
  const batchPacingMs = options.batchPacingMs ?? 150;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 32 || !Number.isFinite(interval) || interval < 1 || !Number.isFinite(batchPacingMs) || batchPacingMs < 0) {
    throw new Error("Invalid background enrichment worker limits.");
  }
  const schedule = options.schedule ?? ((callback, delayMs) => {
    // Even a full queue yields to imports, queries and cancellation between batches.
    const timer = setTimeout(callback, delayMs);
    timer.unref();
    return () => clearTimeout(timer);
  });
  const controller = new AbortController();
  let state: BackgroundEnrichmentWorkerState = { workerState: "idle" };
  let cancelScheduled: (() => void) | undefined;
  let inFlight: Promise<void> | undefined;
  let stopped = false;
  let wakeRequested = false;
  let idleStreak = 0;
  let backfillDone = false;
  let roundRobinIndex = 0;

  function queue(delayMs: number): void {
    if (stopped || cancelScheduled) return;
    cancelScheduled = schedule(() => {
      cancelScheduled = undefined;
      if (!stopped) inFlight = run();
    }, delayMs);
  }

  async function resolveScopes(): Promise<string[]> {
    if (fixedActorScope !== undefined) return [fixedActorScope];
    if (typeof repository.listActiveEnrichmentScopes === "function") {
      const active = await repository.listActiveEnrichmentScopes();
      if (active.length > 0) return active;
    }
    return ["local-owner"];
  }

  async function run(): Promise<void> {
    // Keep the inFlight promise installed even if a dependency throws synchronously.
    await Promise.resolve();
    state = { workerState: "running" };
    let delayMs = interval;
    try {
      controller.signal.throwIfAborted();
      const scopes = await resolveScopes();
      const startIndex = scopes.length ? roundRobinIndex % scopes.length : 0;
      let totalProcessed = 0;
      let earliestRetryAt: string | undefined;
      for (let offset = 0; offset < scopes.length; offset++) {
        const index = (startIndex + offset) % scopes.length;
        const actorScope = scopes[index]!;
        const operation = () => {
          controller.signal.throwIfAborted();
          return repository.processEnrichmentBatch({ limit: batchSize, actorScope, signal: controller.signal });
        };
        const result = await (options.runLocalBatch ? options.runLocalBatch(operation) : operation());
        if (result.status.nextRetryAt && (!earliestRetryAt || result.status.nextRetryAt < earliestRetryAt)) {
          earliestRetryAt = result.status.nextRetryAt;
        }
        if (result.processed > 0) {
          totalProcessed += result.processed;
          roundRobinIndex = (index + 1) % scopes.length;
          break;
        }
      }
      if (!totalProcessed && !backfillDone && !fixedActorScope && repository.backfillAreas) {
        const backfill = repository.backfillAreas;
        const processAreas = async () => {
          controller.signal.throwIfAborted();
          const batch = backfill({ signal: controller.signal });
          backfillDone = batch.done;
          return { processed: batch.scanned, status: {} };
        };
        const result = await (options.runLocalBatch ? options.runLocalBatch(processAreas) : processAreas());
        totalProcessed += result.processed;
      }
      state = { workerState: "idle" };
      if (totalProcessed > 0) {
        idleStreak = 0;
        delayMs = batchPacingMs;
      } else if (earliestRetryAt) {
        idleStreak = 0;
        const retryAt = Date.parse(earliestRetryAt);
        if (Number.isFinite(retryAt)) delayMs = Math.max(1, Math.min(30_000, retryAt - (options.now?.() ?? Date.now())));
      } else {
        // Back off repeated idle ticks because writes wake this worker explicitly.
        idleStreak = Math.min(idleStreak + 1, 4);
        delayMs = Math.min(15_000, interval * (1 << (idleStreak - 1)));
      }
    } catch {
      idleStreak = 0;
      // Do not leak storage paths, source excerpts or credentials in a public status.
      state = { workerState: "error", workerError: "后台补全暂不可用，将自动重试。" };
    } finally {
      inFlight = undefined;
      if (stopped) state = { workerState: "stopped" };
      else {
        queue(wakeRequested ? 0 : delayMs);
        wakeRequested = false;
      }
    }
  }

  const worker: BackgroundEnrichmentWorker = {
    wake() {
      if (stopped) return;
      // A restore clears the persisted cursor, even in an already running worker.
      backfillDone = false;
      idleStreak = 0;
      if (inFlight) { wakeRequested = true; return; }
      cancelScheduled?.();
      cancelScheduled = undefined;
      queue(0);
    },
    status: () => ({ ...state }),
    async stop() {
      stopped = true;
      controller.abort();
      cancelScheduled?.();
      cancelScheduled = undefined;
      await inFlight;
      state = { workerState: "stopped" };
      if (workers.get(repository)?.get(workerKey) === worker) workers.get(repository)?.delete(workerKey);
    },
  };
  const scopedWorkers = workers.get(repository) ?? new Map<string, BackgroundEnrichmentWorker>();
  scopedWorkers.set(workerKey, worker);
  workers.set(repository, scopedWorkers);
  queue(0);
  return worker;
}
