import { captureIdentityLease } from "../../lib/identity";
import { readBackgroundEnrichmentStatus, type BackgroundEnrichmentStatus } from "../../lib/background-enrichment-client";

type Listener = (status: BackgroundEnrichmentStatus | undefined) => void;
type Poll = {
  listeners: Set<Listener>;
  read: () => void;
  cancel: () => void;
};
const pollsByIdentity = new WeakMap<AbortSignal, Map<string, Poll>>();

function createPoll(endpoint: string, token: string, identity: AbortSignal): Poll {
  const listeners = new Set<Listener>();
  let request: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idleRounds = 0;
  let failedPolls = 0;

  function nextDelay(status?: BackgroundEnrichmentStatus) {
    if (!status) {
      const delay = Math.min(30_000, 3_000 * 2 ** Math.min(failedPolls, 4));
      failedPolls++;
      return delay;
    }
    failedPolls = 0;
    if (status.pending + status.running > 0) { idleRounds = 0; return 1_500; }
    const idleDelay = Math.min(30_000, 5_000 * 2 ** Math.min(idleRounds++, 3));
    const retryAt = status.nextRetryAt ? Date.parse(status.nextRetryAt) - Date.now() : Number.NaN;
    return Number.isFinite(retryAt) ? Math.min(idleDelay, Math.max(1_500, retryAt)) : idleDelay;
  }

  async function read() {
    if (request || identity.aborted || !listeners.size) return;
    clearTimeout(timer);
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), 10_000);
    const signal = AbortSignal.any([controller.signal, identity]);
    const clearDeadline = () => clearTimeout(timeout);
    signal.addEventListener("abort", clearDeadline, { once: true });
    let status: BackgroundEnrichmentStatus | undefined;
    try {
      status = await readBackgroundEnrichmentStatus(endpoint, token, { signal });
    } catch { /* Each observer displays its existing status and safe retry message. */ }
    finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", clearDeadline);
    }
    if (request !== controller || identity.aborted || !listeners.size) return;
    request = undefined;
    for (const listener of listeners) {
      try { listener(status && { ...status }); } catch { /* An observer cannot interrupt other workspaces. */ }
    }
    if (listeners.size && !request) timer = setTimeout(() => void read(), nextDelay(status));
  }

  function cancel() {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  }

  return { listeners, read: () => void read(), cancel };
}

/** All visible observers for the exact identity and connection use one polling clock. */
export function subscribeBackgroundEnrichment(endpoint: string, token: string, listener: Listener) {
  const { signal } = captureIdentityLease();
  const key = JSON.stringify([endpoint, token]);
  let polls = pollsByIdentity.get(signal);
  if (!polls) { polls = new Map(); pollsByIdentity.set(signal, polls); }
  let poll = polls.get(key);
  if (!poll) { poll = createPoll(endpoint, token, signal); polls.set(key, poll); }
  poll.listeners.add(listener);
  // A new/returning observer gets a fresh read, and joins any current HTTP request.
  poll.read();
  return () => {
    if (!poll.listeners.delete(listener)) return;
    if (!poll.listeners.size) {
      polls.delete(key);
      poll.cancel();
    }
  };
}
