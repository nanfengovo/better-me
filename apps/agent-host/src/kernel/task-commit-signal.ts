/** Per-owner revision hints, never task content. Re-read under the writer lock
 * after waking. The timeout covers eviction, partial mirror failures and leases. */
export class TaskCommitSignal {
  private readonly revisions = new Map<string, number>();
  private readonly listeners = new Map<string, Set<() => void>>();

  publish(id: string, revision: number) {
    this.revisions.delete(id);
    this.revisions.set(id, revision);
    if (this.revisions.size > 128) this.revisions.delete(this.revisions.keys().next().value!);
    for (const wake of this.listeners.get(id) ?? []) wake();
  }

  wait(id: string, after: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted || (this.revisions.get(id) ?? 0) > after) return Promise.resolve();
    return new Promise(resolve => {
      const listeners = this.listeners.get(id) ?? new Set();
      const wake = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", wake);
        listeners.delete(wake);
        if (!listeners.size) this.listeners.delete(id);
        resolve();
      };
      const timer = setTimeout(wake, 3000);
      signal.addEventListener("abort", wake, { once: true });
      listeners.add(wake);
      this.listeners.set(id, listeners);
    });
  }
}
