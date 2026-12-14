import { AsyncLocalStorage } from "node:async_hooks";
import { addAbortListener } from "node:events";

// All local model aliases share the same device. Keep the queue process-wide,
// but run each operation in the caller's own async/identity context.
const activeCall = new AsyncLocalStorage<symbol>();
const waiting = new Set<() => void>();
let owner: symbol | undefined;

function waitForSlot(ticket: symbol, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = addAbortListener(signal, () => {
      waiting.delete(grant);
      reject(signal.reason);
    });
    function grant() {
      cancel[Symbol.dispose]();
      // Reserve before waking the waiter so new callers cannot overtake it.
      owner = ticket;
      resolve();
    }
    waiting.add(grant);
  });
}

/** Abort while queued removes the waiter immediately. Once dispatched, the
 * operation uses the same signal and retains the slot through provider cleanup. */
export async function withLocalInferenceSlot<T>(
  signal: AbortSignal, run: (queuedMs: number) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  if (owner && activeCall.getStore() === owner) throw new Error("local_inference_reentrant");

  const ticket = Symbol();
  const queuedAt = owner ? performance.now() : undefined;
  if (owner) await waitForSlot(ticket, signal);
  else owner = ticket;

  try {
    // Cancellation may race the hand-off after the queue listener is removed.
    signal.throwIfAborted();
    const queuedMs = queuedAt === undefined ? 0 : Math.ceil(performance.now() - queuedAt);
    return await activeCall.run(ticket, run, queuedMs);
  } finally {
    owner = undefined;
    const next = waiting.values().next().value;
    if (next) {
      waiting.delete(next);
      next();
    }
  }
}
