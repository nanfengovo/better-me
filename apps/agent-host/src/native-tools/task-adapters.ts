import type { CareerTaskReasoner } from "../kernel/model-protocol.js";
import { NativeToolError } from "./process.js";

type ActiveDispatch = { holder: object; controller: AbortController };
type Entry = { session: string; holders: number; used: number; pending: Promise<CareerTaskReasoner>; active?: ActiveDispatch; invalidated?: boolean };

/** Cache only stateless native adapter bindings, never a provider transcript or
 * tool permission. A task and interaction lease share one binding across turns;
 * another task cannot acquire it. Only one provider dispatch may be in flight
 * per binding, and the acquiring holder owns its cancellation. The binding
 * survives successful turns, not the underlying isolated process. */
export class NativeTaskAdapters {
  private entries = new Map<string, Entry>();
  private sequence = 0;
  private closed = false;
  constructor(private readonly capacity = 32) {}

  async acquire(key: string, session: string, create: () => Promise<CareerTaskReasoner>) {
    if (this.closed) throw new NativeToolError("runtime_resolver_closed", 409);
    let entry = this.entries.get(key);
    if (entry && (entry.session !== session || entry.invalidated)) throw new NativeToolError("native_task_binding_changed", 409);
    if (!entry) {
      if (this.entries.size >= this.capacity) {
        const idle = [...this.entries].filter(([, item]) => !item.holders && !item.active).sort((a,b) => a[1].used-b[1].used)[0];
        if (!idle) throw new NativeToolError("runtime_pool_capacity", 503);
        this.entries.delete(idle[0]);
      }
      entry = { session, holders: 0, used: ++this.sequence, pending: Promise.resolve().then(create) };
      this.entries.set(key, entry);
    }
    const acquired = entry;
    acquired.holders++; acquired.used = ++this.sequence;
    const holder = {};
    let released = false;
    const current = () => !released && !this.closed && !acquired.invalidated && this.entries.get(key) === acquired;
    const release = () => {
      if (released) return;
      released = true; acquired.holders--; acquired.used = ++this.sequence;
      if (acquired.active?.holder === holder) acquired.active.controller.abort(new NativeToolError("native_task_binding_released", 409));
    };
    try {
      const reasoner = await acquired.pending;
      if (this.closed || this.entries.get(key) !== acquired) throw new NativeToolError("runtime_resolver_closed", 409);
      const dispatch = async <T>(signal: AbortSignal, invoke: (reasoner: CareerTaskReasoner, signal: AbortSignal) => Promise<T>): Promise<T> => {
        if (!current()) throw new NativeToolError("native_task_binding_changed", 409);
        signal.throwIfAborted();
        if (acquired.active) throw new NativeToolError("native_task_turn_in_flight", 409);
        const active = { holder, controller: new AbortController() };
        acquired.active = active;
        try {
          // Keep the slot until the provider actually settles, even if it
          // ignores cancellation. The runtime fences late model output before
          // adoption and retains its audit bytes where available.
          return await invoke(reasoner, AbortSignal.any([signal, active.controller.signal]));
        } finally {
          if (acquired.active === active) delete acquired.active;
          acquired.used = ++this.sequence;
          if (acquired.invalidated && this.entries.get(key) === acquired) this.entries.delete(key);
        }
      };
      return { dispatch, release, current };
    } catch (error) {
      release();
      if (this.entries.get(key) === acquired) this.entries.delete(key);
      throw error;
    }
  }
  invalidateSession(session: string) {
    for (const [key, entry] of this.entries) if (entry.session === session) {
      entry.invalidated = true;
      entry.active?.controller.abort(new NativeToolError("native_task_binding_changed", 409));
      // Until an ignored abort settles, do not allow this key to dispatch
      // through a newly constructed binding. Actual lease revocation remains
      // independently enforced by the owner service.
      if (!entry.active) this.entries.delete(key);
    }
  }
  close() {
    this.closed = true;
    for (const entry of this.entries.values()) entry.active?.controller.abort(new NativeToolError("runtime_resolver_closed", 409));
    this.entries.clear();
  }
}
