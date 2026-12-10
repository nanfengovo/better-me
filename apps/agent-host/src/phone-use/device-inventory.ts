import type { DeviceMirrorService, HostDeviceMirrorStatus } from "../device-mirror/index.js";

export const PHONE_INVENTORY_MAX_AGE_MS = 2_000;

interface ReadState {
  pending?: Promise<HostDeviceMirrorStatus>;
  snapshot?: { scope: string; expiresAt: number; value: HostDeviceMirrorStatus };
}
const inventories = new WeakMap<DeviceMirrorService, ReadState>();

// Drop the pending reference too. A read started before a device change may
// finish later, but cannot repopulate the next generation's snapshot.
export function invalidateDeviceInventory(mirror: DeviceMirrorService) {
  inventories.delete(mirror);
}

export async function readDeviceInventory(
  mirror: DeviceMirrorService,
  options: { scope?: string; allowCached?: boolean } = {},
): Promise<HostDeviceMirrorStatus> {
  let state = inventories.get(mirror);
  if (!state) {
    state = {};
    inventories.set(mirror, state);
  }
  if (!state.pending && options.allowCached && options.scope && state.snapshot?.scope === options.scope
    && performance.now() < state.snapshot.expiresAt) {
    return state.snapshot.value;
  }
  if (!state.pending) {
    state.snapshot = undefined;
    const current = state;
    state.pending = mirror.getStatus().finally(() => { current.pending = undefined; });
  }
  const value = await state.pending;
  if (options.scope) {
    state.snapshot = { scope: options.scope, expiresAt: performance.now() + PHONE_INVENTORY_MAX_AGE_MS, value };
  }
  return value;
}
