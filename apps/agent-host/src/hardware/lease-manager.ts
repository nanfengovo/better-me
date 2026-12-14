import { randomUUID } from "node:crypto";

export class HardwareLeaseError extends Error {
  constructor(
    readonly status: number,
    readonly code: "hardware_lease_held_by_another_owner" | "hardware_lease_invalid" | "hardware_control_busy" | "authentication_required",
    message: string,
  ) {
    super(message);
    this.name = "HardwareLeaseError";
  }
}

type HardwareChannel = "device-mirror" | "phone-use" | "cua";

export interface HostHardwareLeaseSnapshot {
  leaseId: string;
  ownerId: string;
  sessionDigest?: string;
  acquiredAt: string;
  expiresAt: string;
  activeHolds: number;
  lastChannel: HardwareChannel;
}

export interface AcquireHardwareLeaseInput {
  ownerId: string;
  sessionDigest?: string;
  channel: HardwareChannel;
  ttlMs?: number;
  pinHold?: boolean;
  verifyCurrentOwner?: () => Promise<boolean>;
  onLeaseCleared?: () => void;
}

const DEFAULT_INTERACTIVE_LEASE_TTL_MS = 30_000;
const MAX_LEASE_TTL_MS = 15 * 60_000;

interface InternalHardwareLease {
  leaseId: string;
  ownerId: string;
  sessionDigest?: string;
  acquiredAtMs: number;
  expiresAtMs: number;
  activeHolds: number;
  lastChannel: HardwareChannel;
  verifyCurrentOwner?: () => Promise<boolean>;
  controller: AbortController;
  onCleared?: Set<() => void>;
}

export interface HardwareControl {
  lease: HostHardwareLeaseSnapshot;
  signal: AbortSignal;
  release(): void;
}

// A preview may share the lease. Only one writer may drive the device, even
// when a second task belongs to the same authenticated account.
export class HostHardwareLeaseManager {
  private current: InternalHardwareLease | null = null;
  private writer?: { controller: AbortController; done: Promise<void>; manual: boolean };
  private generation = 0;
  private readonly defaultTtlMs: number;
  private readonly nowFn: () => number;

  constructor(options: { defaultTtlMs?: number; now?: () => number } = {}) {
    this.defaultTtlMs = Math.max(
      1_000,
      Math.min(options.defaultTtlMs ?? DEFAULT_INTERACTIVE_LEASE_TTL_MS, MAX_LEASE_TTL_MS),
    );
    this.nowFn = options.now ?? (() => Date.now());
  }

  private isExpired(lease: InternalHardwareLease, nowMs: number): boolean {
    return lease.activeHolds <= 0 && nowMs >= lease.expiresAtMs;
  }

  private toSnapshot(lease: InternalHardwareLease): HostHardwareLeaseSnapshot {
    return {
      leaseId: lease.leaseId,
      ownerId: lease.ownerId,
      ...(lease.sessionDigest ? { sessionDigest: lease.sessionDigest } : {}),
      acquiredAt: new Date(lease.acquiredAtMs).toISOString(),
      expiresAt: new Date(lease.expiresAtMs).toISOString(),
      activeHolds: lease.activeHolds,
      lastChannel: lease.lastChannel,
    };
  }

  snapshot(): HostHardwareLeaseSnapshot | null {
    const nowMs = this.nowFn();
    if (!this.current) return null;
    if (this.isExpired(this.current, nowMs)) {
      this.clear();
      return null;
    }
    return this.toSnapshot(this.current);
  }

  getLeaseSignal(leaseId?: string): AbortSignal | undefined {
    if (!this.current) return undefined;
    if (leaseId && this.current.leaseId !== leaseId) return undefined;
    return this.current.controller.signal;
  }

  onLeaseCleared(listener: () => void, leaseId?: string): () => void {
    const target = this.current;
    if (!target || (leaseId && target.leaseId !== leaseId)) {
      listener();
      return () => {};
    }
    (target.onCleared ??= new Set()).add(listener);
    return () => {
      target.onCleared?.delete(listener);
    };
  }

  async verify(lease: HostHardwareLeaseSnapshot): Promise<boolean> {
    const current = this.current;
    if (!current || current.leaseId !== lease.leaseId || current.sessionDigest !== lease.sessionDigest) return false;
    const valid = !current.verifyCurrentOwner || await current.verifyCurrentOwner().catch(() => false);
    return valid && this.current === current && !this.isExpired(current, this.nowFn());
  }

  async acquire(input: AcquireHardwareLeaseInput): Promise<HostHardwareLeaseSnapshot> {
    if (input.verifyCurrentOwner && !(await input.verifyCurrentOwner())) {
      throw new HardwareLeaseError(401, "authentication_required", "Current owner session is no longer valid.");
    }
    const nowMs = this.nowFn();
    if (this.current && this.isExpired(this.current, nowMs)) {
      this.clear();
    }

    // If another owner holds a non-expired lease, verify whether that holder's session was revoked/logged out.
    const conflictingSession = () => this.current && (this.current.ownerId !== input.ownerId ||
      (input.sessionDigest && this.current.sessionDigest && input.sessionDigest !== this.current.sessionDigest));
    if (conflictingSession()) {
      const previous = this.current;
      if (previous?.verifyCurrentOwner) {
        const holderStillValid = await previous.verifyCurrentOwner().catch(() => false);
        if (!holderStillValid && this.current === previous) this.clear();
      }
      if (conflictingSession()) {
        throw new HardwareLeaseError(
          409,
          "hardware_lease_held_by_another_owner",
          "Physical device control is currently leased to another active owner session.",
        );
      }
    }

    const ttlMs = Math.max(1_000, Math.min(input.ttlMs ?? this.defaultTtlMs, MAX_LEASE_TTL_MS));
    if (!this.current) {
      this.current = {
        leaseId: `hwlease_${randomUUID()}`,
        ownerId: input.ownerId,
        ...(input.sessionDigest ? { sessionDigest: input.sessionDigest } : {}),
        acquiredAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
        activeHolds: input.pinHold ? 1 : 0,
        lastChannel: input.channel,
        ...(input.verifyCurrentOwner ? { verifyCurrentOwner: input.verifyCurrentOwner } : {}),
        controller: new AbortController(),
        ...(input.onLeaseCleared ? { onCleared: new Set([input.onLeaseCleared]) } : {}),
      };
    } else {
      this.current.expiresAtMs = Math.max(this.current.expiresAtMs, nowMs + ttlMs);
      this.current.lastChannel = input.channel;
      if (input.sessionDigest) this.current.sessionDigest = input.sessionDigest;
      if (input.verifyCurrentOwner) this.current.verifyCurrentOwner = input.verifyCurrentOwner;
      if (input.pinHold) this.current.activeHolds += 1;
      if (input.onLeaseCleared) (this.current.onCleared ??= new Set()).add(input.onLeaseCleared);
    }

    return this.toSnapshot(this.current);
  }

  async acquireControl(
    input: AcquireHardwareLeaseInput,
    manualTakeover?: (interruptedWriter: boolean) => Promise<void>,
  ): Promise<HardwareControl> {
    const generation = this.generation;
    const lease = await this.acquire({ ...input, pinHold: true });
    const previous = this.writer;
    if (this.current?.leaseId !== lease.leaseId || generation !== this.generation ||
        (previous && (!manualTakeover || previous.manual))) {
      this.releaseHold(input.ownerId, lease.leaseId);
      throw new HardwareLeaseError(409, "hardware_control_busy", "Another operation is controlling this device.");
    }

    const controller = new AbortController();
    let resolve!: () => void;
    const done = new Promise<void>(finish => { resolve = finish; });
    const writer = { controller, done, manual: Boolean(manualTakeover) };
    this.writer = writer;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (this.writer === writer) this.writer = undefined;
      this.releaseHold(input.ownerId, lease.leaseId);
      resolve();
    };
    if (manualTakeover) {
      // Reserve the next turn before draining the previous one. Tasks still
      // authenticating when the user takes over must not run afterwards.
      this.generation++;
      try {
        const paused = manualTakeover(Boolean(previous));
        previous?.controller.abort();
        await Promise.all([previous?.done, paused]);
        if (controller.signal.aborted) throw new HardwareLeaseError(409, "hardware_lease_invalid", "Device control was revoked.");
      } catch (error) {
        previous?.controller.abort();
        await previous?.done;
        release();
        throw error;
      }
    }
    return { lease, signal: controller.signal, release };
  }

  async withExclusiveControl<T>(
    input: AcquireHardwareLeaseInput,
    fn: (lease: HostHardwareLeaseSnapshot, signal: AbortSignal) => Promise<T>,
    manualTakeover?: (interruptedWriter: boolean) => Promise<void>,
  ): Promise<T> {
    const control = await this.acquireControl(input, manualTakeover);
    try {
      if (control.signal.aborted) throw new HardwareLeaseError(409, "hardware_lease_invalid", "Device control was revoked.");
      return await fn(control.lease, control.signal);
    } finally {
      control.release();
    }
  }

  releaseHold(ownerId: string, leaseId?: string): void {
    if (!this.current || this.current.ownerId !== ownerId) return;
    if (leaseId && this.current.leaseId !== leaseId) return;
    this.current.activeHolds = Math.max(0, this.current.activeHolds - 1);
  }

  releaseOwner(ownerId: string): boolean {
    if (!this.current || this.current.ownerId !== ownerId) return false;
    this.clear();
    return true;
  }

  invalidateSession(ownerId?: string, sessionDigest?: string): boolean {
    if (!this.current) return false;
    if (ownerId && this.current.ownerId === ownerId) {
      if (!sessionDigest || !this.current.sessionDigest || this.current.sessionDigest === sessionDigest) {
        this.clear();
        return true;
      }
    }
    if (!ownerId && sessionDigest && this.current.sessionDigest === sessionDigest) {
      this.clear();
      return true;
    }
    return false;
  }

  clear(): void {
    this.generation++;
    this.writer?.controller.abort();
    const cleared = this.current;
    this.current = null;
    if (cleared) {
      cleared.controller.abort();
      if (cleared.onCleared) {
        for (const listener of cleared.onCleared) {
          try { listener(); } catch { /* ignore listener error */ }
        }
        cleared.onCleared.clear();
      }
    }
  }
}
