import {
  closeStreamingJsxPrefix,
  transpileInteractiveJsx,
  type InteractiveUiAction,
  type InteractiveUiBlockEvalResult,
  type InteractiveUiBlockSource,
  type InteractiveUiElementNode,
  type InteractiveUiEnv,
  type InteractiveUiEvalRequest,
  type InteractiveUiEvalResponse,
  type InteractiveUiStateSnapshot,
  type InteractiveUiWorkerRequestMessage,
  type InteractiveUiWorkerResponseMessage,
} from "@better-me/agent-contracts/interactive-ui-worker";

export interface InteractiveUiBlockDraft {
  blockIndex: number;
  code: string;
  closed: boolean;
}

export interface InteractiveUiBlockViewState {
  blockIndex: number;
  status: "loading" | "streaming" | "ready" | "error";
  tree?: InteractiveUiElementNode;
  /** Exact source revision used to produce this accepted tree. */
  sourceRevision?: number;
  error?: string;
}

export type InteractiveUiActionReceipt = "accepted" | "rejected" | "stale";

export interface InteractiveUiEvaluatorPort {
  evaluate(request: InteractiveUiEvalRequest): Promise<InteractiveUiEvalResponse>;
  dispose(): void;
}

type EvaluatorFactory = () => InteractiveUiEvaluatorPort;

let customFactory: EvaluatorFactory | null = null;

/** Allows isolated Node/happy-dom tests to inject a direct QuickJS evaluator. */
export function setInteractiveUiEvaluatorFactoryForTest(factory: EvaluatorFactory | null): void {
  customFactory = factory;
}

function createBrowserWorkerEvaluator(timeoutMs = 8000): InteractiveUiEvaluatorPort {
  let worker: Worker | null = null;
  let closed = false;
  let nextId = 0;
  let pending: {
    id: number;
    timer: ReturnType<typeof setTimeout>;
    resolve: (res: InteractiveUiEvalResponse) => void;
    reject: (err: Error) => void;
  } | null = null;

  const terminate = () => {
    if (pending) {
      clearTimeout(pending.timer);
      const p = pending;
      pending = null;
      p.reject(new Error("worker_terminated"));
    }
    if (worker) {
      try { worker.terminate(); } catch { /* noop */ }
      worker = null;
    }
  };

  const ensureWorker = (): Worker => {
    if (worker) return worker;
    const w = new Worker(new URL("./interactive-ui-worker.ts", import.meta.url), {
      type: "module",
      name: "betterme-interactive-ui",
    });
    w.addEventListener("message", (event: MessageEvent<unknown>) => {
      const msg = event.data as Partial<InteractiveUiWorkerResponseMessage> | undefined;
      if (!msg || msg.kind !== "interactive-ui-result" || !pending || msg.id !== pending.id) return;
      const p = pending;
      pending = null;
      clearTimeout(p.timer);
      p.resolve(msg.response!);
    });
    w.addEventListener("error", () => {
      terminate();
    });
    w.addEventListener("messageerror", () => {
      terminate();
    });
    worker = w;
    return w;
  };

  return {
    evaluate(request: InteractiveUiEvalRequest): Promise<InteractiveUiEvalResponse> {
      if (closed) return Promise.reject(new Error("evaluator_closed"));
      if (pending) {
        // Supersede any stale in-flight evaluation safely
        terminate();
      }
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          terminate();
          reject(new Error("worker_timeout"));
        }, timeoutMs);
        pending = { id, timer, resolve, reject };
        try {
          const w = ensureWorker();
          const payload: InteractiveUiWorkerRequestMessage = {
            id,
            kind: "interactive-ui-eval",
            request,
          };
          w.postMessage(payload);
        } catch (err) {
          terminate();
          reject(err instanceof Error ? err : new Error("worker_post_failed"));
        }
      });
    },
    dispose() {
      closed = true;
      terminate();
    },
  };
}

const STATE_STORE_KEY = "betterme.iui.state.v1";
const STATE_STORE_MAX_ENTRIES = 64;
const STATE_MAX_BYTES = 32 * 1024;
const UNSAFE_STATE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const memoryStateCache = new Map<string, InteractiveUiStateSnapshot>();

function isSafeStateRecord(value: unknown, depth = 0): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 12) return false;
  for (const [k, v] of Object.entries(value)) {
    if (UNSAFE_STATE_KEYS.has(k)) return false;
    if (v && typeof v === "object") {
      if (Array.isArray(v)) {
        if (v.length > 512) return false;
      } else if (!isSafeStateRecord(v, depth + 1)) {
        return false;
      }
    }
  }
  return true;
}

function sanitizeSnapshot(raw: unknown): InteractiveUiStateSnapshot | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (!isSafeStateRecord(obj.shared) || !isSafeStateRecord(obj.locals)) return undefined;
  const snap: InteractiveUiStateSnapshot = { shared: obj.shared, locals: obj.locals as Record<string, unknown[]> };
  const json = JSON.stringify(snap);
  if (new TextEncoder().encode(json).length > STATE_MAX_BYTES) return undefined;
  return JSON.parse(json) as InteractiveUiStateSnapshot;
}

function readPersistedMap(): Record<string, InteractiveUiStateSnapshot> {
  try {
    if (typeof window === "undefined" || !window.localStorage) return {};
    const raw = window.localStorage.getItem(STATE_STORE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isSafeStateRecord(parsed)) return {};
    const out: Record<string, InteractiveUiStateSnapshot> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (UNSAFE_STATE_KEYS.has(k)) continue;
      const snap = sanitizeSnapshot(v);
      if (snap) out[k] = snap;
    }
    return out;
  } catch {
    return {};
  }
}

function writePersistedMap(map: Record<string, InteractiveUiStateSnapshot>): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(STATE_STORE_KEY, JSON.stringify(map));
  } catch {
    /* quota/private mode — keep in-memory cache */
  }
}

export function loadPersistedInteractiveUiState(storageKey: string): InteractiveUiStateSnapshot | undefined {
  if (!storageKey) return undefined;
  const cached = memoryStateCache.get(storageKey);
  if (cached) return sanitizeSnapshot(cached);
  const all = readPersistedMap();
  const found = all[storageKey];
  if (found) memoryStateCache.set(storageKey, found);
  return found ? sanitizeSnapshot(found) : undefined;
}

export function savePersistedInteractiveUiState(storageKey: string, state: InteractiveUiStateSnapshot): void {
  if (!storageKey) return;
  const clean = sanitizeSnapshot(state);
  if (!clean) return;
  memoryStateCache.delete(storageKey);
  memoryStateCache.set(storageKey, clean);
  while (memoryStateCache.size > STATE_STORE_MAX_ENTRIES) {
    const oldest = memoryStateCache.keys().next().value;
    if (oldest === undefined) break;
    memoryStateCache.delete(oldest);
  }
  const all = readPersistedMap();
  delete all[storageKey];
  all[storageKey] = clean;
  const keys = Object.keys(all);
  while (keys.length > STATE_STORE_MAX_ENTRIES) {
    const oldest = keys.shift();
    if (oldest !== undefined) delete all[oldest];
  }
  writePersistedMap(all);
}

export function clearPersistedInteractiveUiStateForTest(): void {
  memoryStateCache.clear();
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(STATE_STORE_KEY);
    }
  } catch { /* noop */ }
}

/**
 * Per-assistant-message controller that runs all `bm-ui` blocks in one shared
 * QuickJS state scope (`useValue`), preserves last-good rendered frames during
 * streaming, persists interaction snapshots across turns/reloads, and executes
 * user interactions locally with zero network calls.
 */
export interface InteractiveUiReplyControllerOptions {
  storageKey?: string;
  handoffStorageKey?: string;
}

/** Continuous controls may update a Metric in any block through useValue.
 * Inspect the accepted tree, never infer cadence from string labels or values. */
function containsContinuousControl(node: InteractiveUiElementNode): boolean {
  return ["Slider", "Timeline", "Input", "Textarea", "Scene"].includes(node.tag) ||
    node.children.some((child) => typeof child !== "string" && containsContinuousControl(child));
}

export class InteractiveUiReplyController {
  private readonly evaluator: InteractiveUiEvaluatorPort;
  private readonly storageKey?: string;
  private readonly listeners = new Set<() => void>();
  private blocks: InteractiveUiBlockDraft[] = [];
  private env: InteractiveUiEnv = { locale: "zh", theme: "light", reducedMotion: false };
  private state: InteractiveUiStateSnapshot = { shared: {}, locals: {} };
  private viewByBlock = new Map<number, InteractiveUiBlockViewState>();
  private lastSignature = "";
  private sourceRevision = 0;
  private compiledSources?: InteractiveUiBlockSource[];
  private disposed = false;
  private queue: Promise<void> = Promise.resolve();
  private pendingActions = 0;
  private readonly rejectedActionBlocks = new Set<number>();
  private metricMotionReady = false;
  private continuousControlSeen = false;

  constructor(options?: InteractiveUiReplyControllerOptions) {
    this.evaluator = customFactory ? customFactory() : createBrowserWorkerEvaluator();
    this.storageKey = options?.storageKey;
    const restored =
      (options?.storageKey ? loadPersistedInteractiveUiState(options.storageKey) : undefined) ??
      (options?.handoffStorageKey ? loadPersistedInteractiveUiState(options.handoffStorageKey) : undefined);
    if (restored) {
      this.state = restored;
      if (options?.storageKey && options.handoffStorageKey) {
        savePersistedInteractiveUiState(options.storageKey, restored);
      }
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  getBlockView(blockIndex: number): InteractiveUiBlockViewState {
    let existing = this.viewByBlock.get(blockIndex);
    if (!existing) {
      existing = { blockIndex, status: "loading" };
      this.viewByBlock.set(blockIndex, existing);
    }
    return existing;
  }

  sync(blocks: readonly InteractiveUiBlockDraft[], env: InteractiveUiEnv): void {
    if (this.disposed) return;
    const signature = JSON.stringify({
      env,
      blocks: blocks.map((b) => [b.blockIndex, b.closed, b.code]),
    });
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.sourceRevision++;
    this.compiledSources = undefined;
    this.blocks = blocks.map((b) => ({ ...b }));
    this.env = { ...env };
    // A newly streaming or changed source cannot inherit permission to animate
    // from the previous accepted trees while its next projection is pending.
    this.metricMotionReady = false;
    this.emit();
    this.scheduleEvaluate();
  }

  getSourceRevision(): number {
    return this.sourceRevision;
  }

  /** Optional exact source guard for receipt-aware native range controls. The
   * receipt signals projection acceptance, not semantic success; accepted trees remain
   * authoritative. Every admitted event still executes FIFO. */
  dispatch(action: InteractiveUiAction, expectedSourceRevision?: number): Promise<InteractiveUiActionReceipt> {
    if (this.disposed || (expectedSourceRevision !== undefined && expectedSourceRevision !== this.sourceRevision)) return Promise.resolve("stale");
    return this.scheduleEvaluate(action, expectedSourceRevision);
  }

  /** A stage button must never use the last-good view while a newer user edit
   * is queued, or after the worker rejected that edit. */
  isStageBlocked(): boolean {
    return this.pendingActions > 0 || this.rejectedActionBlocks.size > 0;
  }

  /** Visual-only permission, scoped to the whole current reply. Once a
   * continuous control has been seen, later removal does not prove a safe cadence. */
  isMetricMotionAllowed(): boolean {
    return this.metricMotionReady && !this.continuousControlSeen && this.rejectedActionBlocks.size === 0;
  }

  private buildSources(): InteractiveUiBlockSource[] {
    if (this.compiledSources) return this.compiledSources;
    const out: InteractiveUiBlockSource[] = [];
    for (const draft of this.blocks) {
      if (draft.closed) {
        const compiled = transpileInteractiveJsx(draft.code);
        out.push({
          blockIndex: draft.blockIndex,
          source: compiled.ok ? compiled.code : draft.code,
          compiled: compiled.ok,
        });
      } else {
        const closedPrefix = closeStreamingJsxPrefix(draft.code);
        if (closedPrefix) {
          const compiled = transpileInteractiveJsx(closedPrefix);
          if (compiled.ok) {
            out.push({ blockIndex: draft.blockIndex, source: compiled.code, compiled: true });
          }
        }
      }
    }
    this.compiledSources = out;
    return out;
  }

  private scheduleEvaluate(action?: InteractiveUiAction, expectedSourceRevision?: number): Promise<InteractiveUiActionReceipt> {
    let outcome: InteractiveUiActionReceipt = "rejected";
    if (action) {
      this.pendingActions++;
      // Notify subscribers immediately, before the queued worker begins.
      this.emit();
    }
    this.queue = this.queue
      .then(async () => {
        if (this.disposed) return;
        if (action && expectedSourceRevision !== undefined && expectedSourceRevision !== this.sourceRevision) {
          outcome = "stale";
          this.rejectedActionBlocks.add(action.blockIndex);
          return;
        }
        const sources = this.buildSources();
        if (sources.length === 0) {
          this.metricMotionReady = false;
          if (action) this.rejectedActionBlocks.add(action.blockIndex);
          for (const draft of this.blocks) {
            if (!this.viewByBlock.has(draft.blockIndex)) {
              this.viewByBlock.set(draft.blockIndex, {
                blockIndex: draft.blockIndex,
                status: draft.closed ? "error" : "streaming",
                error: draft.closed ? "incomplete_ui_block" : undefined,
              });
            }
          }
          this.emit();
          return;
        }

        const evaluatedSignature = this.lastSignature;
        const evaluatedSourceRevision = this.sourceRevision;
        const response = await this.evaluator.evaluate({
          blocks: sources,
          state: this.state,
          env: this.env,
          action,
        });
        if (this.disposed) return;
        // An old range event must not mutate the accepted state of a newly
        // streamed/replaced source. Its result is discarded, never replayed.
        if (action && expectedSourceRevision !== undefined && expectedSourceRevision !== this.sourceRevision) {
          outcome = "stale";
          this.rejectedActionBlocks.add(action.blockIndex);
          return;
        }

        if (!response.ok) {
          this.metricMotionReady = false;
          if (action) this.rejectedActionBlocks.add(action.blockIndex);
          // Preserve last accepted trees on failed action; only show error if no tree exists yet.
          for (const draft of this.blocks) {
            const prev = this.viewByBlock.get(draft.blockIndex);
            if (!prev?.tree && draft.closed) {
              this.viewByBlock.set(draft.blockIndex, {
                blockIndex: draft.blockIndex,
                status: "error",
                error: response.error ?? "evaluation_failed",
              });
            }
          }
          this.emit();
          return;
        }

        this.state = response.state;
        if (this.storageKey) {
          savePersistedInteractiveUiState(this.storageKey, this.state);
        }
        const resultByIndex = new Map<number, InteractiveUiBlockEvalResult>();
        for (const r of response.blocks) resultByIndex.set(r.blockIndex, r);
        this.metricMotionReady = evaluatedSignature === this.lastSignature && this.blocks.length > 0 && this.blocks.every((draft) => {
          const result = resultByIndex.get(draft.blockIndex);
          return draft.closed && result?.ok && Boolean(result.tree);
        });
        for (const result of response.blocks) {
          if (result.ok && result.tree && containsContinuousControl(result.tree)) this.continuousControlSeen = true;
        }
        if (action) {
          const result = resultByIndex.get(action.blockIndex);
          if (result?.ok && result.tree) {
            outcome = "accepted";
            this.rejectedActionBlocks.delete(action.blockIndex);
          } else this.rejectedActionBlocks.add(action.blockIndex);
        }

        for (const draft of this.blocks) {
          const res = resultByIndex.get(draft.blockIndex);
          const prev = this.viewByBlock.get(draft.blockIndex);
          if (res?.ok && res.tree) {
            this.viewByBlock.set(draft.blockIndex, {
              blockIndex: draft.blockIndex,
              status: draft.closed ? "ready" : "streaming",
              tree: res.tree,
              sourceRevision: evaluatedSourceRevision,
            });
          } else if (prev?.tree) {
            // Keep last accepted interactive frame intact while streaming or on transient error.
            this.viewByBlock.set(draft.blockIndex, {
              ...prev,
              status: draft.closed ? "ready" : "streaming",
            });
          } else if (draft.closed) {
            this.viewByBlock.set(draft.blockIndex, {
              blockIndex: draft.blockIndex,
              status: "error",
              error: res?.error ?? "render_failed",
            });
          } else {
            this.viewByBlock.set(draft.blockIndex, {
              blockIndex: draft.blockIndex,
              status: "streaming",
            });
          }
        }
        this.emit();
      })
      .catch(() => {
        if (this.disposed) return;
        this.metricMotionReady = false;
        if (action) this.rejectedActionBlocks.add(action.blockIndex);
        for (const draft of this.blocks) {
          const prev = this.viewByBlock.get(draft.blockIndex);
          if (!prev?.tree && draft.closed) {
            this.viewByBlock.set(draft.blockIndex, {
              blockIndex: draft.blockIndex,
              status: "error",
              error: "worker_unavailable",
            });
          }
        }
        this.emit();
      }).finally(() => {
        if (action) {
          this.pendingActions--;
          if (!this.disposed) this.emit();
        }
      });
    return this.queue.then(() => this.disposed ? "stale" : outcome);
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.evaluator.dispose();
  }
}
