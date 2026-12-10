import assert from "node:assert/strict";
import test from "node:test";
import { PhoneDiscoveryOperations, guardDiscoveryAdapter } from "../src/phone-use/discovery-operations.js";
import type { PhoneAppDiscoveryResult } from "../src/phone-use/types.js";
import { createDeviceMirrorService } from "../src/device-mirror/index.js";
import { invalidateDeviceInventory, readDeviceInventory } from "../src/phone-use/device-inventory.js";

const result: PhoneAppDiscoveryResult = {
  ok: true, strategy: "fast", elapsedMs: 1, apps: [], activePlatform: null,
  screenState: "unknown", humanGate: null, trace: [],
};

for (const reason of ["cancel", "revoked", "shutdown"] as const) {
  test(`a pending native read drains before reuse on ${reason}`, async () => {
    const operations = new PhoneDiscoveryOperations();
    const frame = Promise.withResolvers<void>();
    let current = true, commands = 0, releases = 0;
    const device = guardDiscoveryAdapter({ key() { commands++; } });
    const scan = operations.start("owner-a/session-a", () => current, async () => {
      await frame.promise;
      device.key();
      return result;
    }, () => { releases++; })!;
    assert.equal(operations.read("owner-b/session-b", scan.view.operationId, true), undefined);
    const id = scan.view.operationId;
    let close: Promise<void> | undefined;
    if (reason === "revoked") current = false;
    if (reason === "cancel") {
      assert.equal(operations.read("owner-a/session-a", id, true)?.state, "cancelled");
      assert.equal(operations.read("owner-a/session-a", id, true)?.state, "cancelled");
    }
    if (reason === "shutdown") close = operations.close();
    assert.equal(operations.busy, true);
    assert.equal(operations.start("owner-a/session-a", () => true, async () => result, () => {}), undefined);
    frame.resolve();
    await scan.done;
    await close;
    assert.equal(commands, 0);
    assert.equal(releases, 1);
    assert.equal(operations.busy, false);
    assert.equal(scan.view.state, "cancelled");
    if (reason === "shutdown") {
      assert.equal(operations.read("owner-a/session-a", id), undefined);
      assert.equal(operations.start("owner-a/session-a", () => true, async () => result, () => {}), undefined);
    }
    if (reason === "revoked") assert.equal(scan.view.error, "discovery_lease_lost");
    await operations.close();
  });
}

test("a topology change discards stale in-flight inventories and isolates completed reads by session", async () => {
  const mirror = createDeviceMirrorService({ platform: "linux", execFile: async () => ({code: 1, stdout: "", stderr: ""}) });
  const initial = await mirror.getStatus();
  const pending = Promise.withResolvers<typeof initial>();
  let reads = 0;
  mirror.getStatus = async () => ++reads === 1 ? pending.promise : { ...initial, checkedAt: reads };
  const scope = { scope: "one", allowCached: true };
  const stale = readDeviceInventory(mirror, scope);
  invalidateDeviceInventory(mirror);
  assert.equal((await readDeviceInventory(mirror, scope)).checkedAt, 2);
  pending.resolve({ ...initial, checkedAt: 1 });
  assert.equal((await stale).checkedAt, 1);
  assert.equal((await readDeviceInventory(mirror, scope)).checkedAt, 2);
  assert.equal((await readDeviceInventory(mirror, { scope: "two", allowCached: true })).checkedAt, 3);
  assert.equal((await readDeviceInventory(mirror)).checkedAt, 4);
});
