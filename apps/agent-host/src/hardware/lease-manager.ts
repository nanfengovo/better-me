import { randomUUID } from "node:crypto";

export class HardwareLeaseError extends Error {
  constructor(
    readonly status: number,
    readonly code: "hardware_lease_held_by_another_owner" | "hardware_lease_invalid" | "authentication_required",
    message: string,
  ) {
    super(message);
    this.name = "HardwareLeaseError";
  }
}

export interface HostHardwareLeaseSnapshot {
  leaseId: string;
  ownerId: string;
  sessionDigest?: string;
  acquiredAt: string;
  expiresAt: string;
  activeHolds: number;
  lastChannel: "device-mirror" | "phone-use";
}

export interface AcquireHardwareLeaseInput {
  ownerId: string;
  sessionDigest?: string;
  channel: "device-mirror" | "phone-use";
  ttlMs?: number;
  pinHold?: boolean;
  verifyCurrentOwner?: () => Promise<boolean>;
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
  lastChannel: "device-mirror" | "phone-use";
  verifyCurrentOwner?: () => Promise<boolean>;
}

/**
 * Exclusive physical device control fence for `device-mirror` and `phone-use`.
 * Ensures a single physical phone/mirror host resource cannot be concurrently
 * controlled or hijacked across distinct `ownerId` tenants, and immediately
 * revokes active hardware control when the lease holder signs out.
 */
export class HostHardwareLeaseManager {
  private current: InternalHardwareLease | null = null;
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
      this.current = null;
      return null;
    }
    return this.toSnapshot(this.current);
  }

  async acquire(input: AcquireHardwareLeaseInput): Promise<HostHardwareLeaseSnapshot> {
    if (input.verifyCurrentOwner && !(await input.verifyCurrentOwner())) {
      throw new HardwareLeaseError(401, "authentication_required", "Current owner session is no longer valid.");
    }
    const nowMs = this.nowFn();
    if (this.current && this.isExpired(this.current, nowMs)) {
      this.current = null;
    }

    // If another owner holds a non-expired lease, verify whether that holder's session was revoked/logged out.
    if (this.current && this.current.ownerId !== input.ownerId) {
      if (this.current.verifyCurrentOwner) {
        const holderStillValid = await this.current.verifyCurrentOwner().catch(() => false);
        if (!holderStillValid) {
          this.current = null;
        }
      }
      if (this.current && this.current.ownerId !== input.ownerId) {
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
      };
    } else {
      this.current.expiresAtMs = Math.max(this.current.expiresAtMs, nowMs + ttlMs);
      this.current.lastChannel = input.channel;
      if (input.sessionDigest) this.current.sessionDigest = input.sessionDigest;
      if (input.verifyCurrentOwner) this.current.verifyCurrentOwner = input.verifyCurrentOwner;
      if (input.pinHold) this.current.activeHolds += 1;
    }

    return this.toSnapshot(this.current);
  }

  async withExclusiveControl<T>(
    input: AcquireHardwareLeaseInput,
    fn: (lease: HostHardwareLeaseSnapshot) => Promise<T>,
  ): Promise<T> {
    const acquired = await this.acquire({ ...input, pinHold: true });
    try {
      return await fn(acquired);
    } finally {
      this.releaseHold(input.ownerId, acquired.leaseId);
    }
  }

  releaseHold(ownerId: string, leaseId?: string): void {
    if (!this.current || this.current.ownerId !== ownerId) return;
    if (leaseId && this.current.leaseId !== leaseId) return;
    this.current.activeHolds = Math.max(0, this.current.activeHolds - 1);
  }

  releaseOwner(ownerId: string): boolean {
    if (!this.current || this.current.ownerId !== ownerId) return false;
    this.current = null;
    return true;
  }

  invalidateSession(ownerId?: string, sessionDigest?: string): boolean {
    if (!this.current) return false;
    if (ownerId && this.current.ownerId === ownerId) {
      if (!sessionDigest || !this.current.sessionDigest || this.current.sessionDigest === sessionDigest) {
        this.current = null;
        return true;
      }
    }
    if (!ownerId && sessionDigest && this.current.sessionDigest === sessionDigest) {
      this.current = null;
      return true;
    }
    return false;
  }

  clear(): void {
    this.current = null;
  }
}
