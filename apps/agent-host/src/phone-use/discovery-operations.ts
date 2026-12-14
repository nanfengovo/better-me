import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { PhoneUseError, type PhoneAppDiscoveryResult } from "./types.js";

type DiscoveryState = "running" | "completed" | "cancelled" | "failed";
type DiscoveryView = { operationId: string; state: DiscoveryState; result?: PhoneAppDiscoveryResult; error?: string };
interface Operation {
  owner: string;
  view: DiscoveryView;
  controller: AbortController;
  done: Promise<void>;
  terminal: Promise<void>;
  notifyTerminal: () => void;
  finishedAt?: number;
}

export const phoneRequestScope = new AsyncLocalStorage<{
  owner: string;
  check?: () => void;
  authorize?: () => Promise<void>;
  retain?: () => () => void;
}>();

export function checkPhoneOperation() {
  phoneRequestScope.getStore()?.check?.();
}

export async function authorizePhoneOperation() {
  const scope = phoneRequestScope.getStore();
  scope?.check?.();
  await scope?.authorize?.();
  scope?.check?.();
}

// Navigation uses several cooperating helpers. Check the lease before every
// call into a device or vision adapter, including adapters supplied by hosts.
export function guardDiscoveryAdapter<T extends object>(adapter: T): T {
  return new Proxy(adapter, {
    get(target, key) {
      const member = Reflect.get(target, key);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        checkPhoneOperation();
        const result = Reflect.apply(member, target, args);
        if (!(result instanceof Promise)) return result;
        return result.then(value => {
          checkPhoneOperation();
          // A window switch invalidates every outstanding OCR target, including
          // fallback actions in helpers that can normally ignore a missed tap.
          if (value?.error === "mirror_window_changed") throw new PhoneUseError("mirror_window_changed", 409);
          return value;
        });
      };
    },
  });
}

export class PhoneDiscoveryOperations {
  private readonly records = new Map<string, Operation>();
  private active?: Operation;
  private closed = false;

  constructor(private readonly deadlineMs = 65_000) {}

  get busy() { return Boolean(this.active); }

  start(
    owner: string, isCurrent: () => boolean, run: () => Promise<PhoneAppDiscoveryResult>,
    release: () => void, verifySession?: () => Promise<boolean>,
  ) {
    if (this.active || this.closed) return undefined;
    const now = Date.now();
    for (const [id, entry] of this.records) {
      if (entry.finishedAt !== undefined && (now - entry.finishedAt > 120_000 || this.records.size >= 64)) {
        this.records.delete(id);
      }
    }
    const operationId = randomUUID();
    let notifyTerminal!: () => void;
    const terminal = new Promise<void>(resolve => { notifyTerminal = resolve; });
    const op: Operation = {
      owner, view: { operationId, state: "running" }, controller: new AbortController(),
      terminal, notifyTerminal, done: Promise.resolve(),
    };
    this.active = op;
    this.records.set(operationId, op);
    const deadline = now + this.deadlineMs;
    const check = () => {
      if (Date.now() >= deadline) this.abort(op, "discovery_timeout");
      if (!isCurrent()) this.abort(op, "discovery_lease_lost");
      op.controller.signal.throwIfAborted();
    };
    const timer = setTimeout(() => this.abort(op, "discovery_timeout"), this.deadlineMs);
    timer.unref();
    const authorize = async () => {
      if (verifySession && !(await verifySession().catch(() => false))) this.abort(op, "discovery_session_expired");
    };
    op.done = phoneRequestScope.run({ owner, check, authorize }, async () => {
      try {
        check();
        const result = await run();
        await authorizePhoneOperation();
        op.view = { operationId, state: "completed", result };
      } catch {
        if (!op.controller.signal.aborted) {
          op.view = { operationId, state: "failed", error: "discovery_failed" };
        }
      } finally {
        clearTimeout(timer);
        this.active = undefined;
        op.finishedAt = Date.now();
        op.notifyTerminal();
        release();
      }
    });
    return op;
  }

  read(owner: string, id: string, cancel = false) {
    const op = this.records.get(id);
    if (!op || op.owner !== owner) return undefined;
    if (op.finishedAt !== undefined && Date.now() - op.finishedAt > 120_000) {
      this.records.delete(id);
      return undefined;
    }
    if (cancel) this.abort(op, "discovery_cancelled");
    return op.view;
  }

  private abort(op: Operation, reason: string) {
    if (op.view.state !== "running") return;
    op.view = { operationId: op.view.operationId, state: "cancelled", error: reason };
    op.controller.abort(new Error(reason));
    op.notifyTerminal();
  }

  async close() {
    this.closed = true;
    if (this.active) {
      this.abort(this.active, "discovery_cancelled");
      await this.active.done;
    }
    this.records.clear();
  }
}
