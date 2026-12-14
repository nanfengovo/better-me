import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import type { MirrorClientControlMessage, MirrorWsConnection } from "../src/device-mirror/ws-server.js";
import { phoneCollectionSessionId, startPhoneCollectionOnce } from "../src/hardware/collection-request.js";
import { HostHardwareLeaseManager } from "../src/hardware/lease-manager.js";
import { guardMirrorControls } from "../src/hardware/phone-control.js";
import { capabilitySessionDigest } from "../src/http/transport.js";
import { PhoneCollectionMemory } from "../src/phone-use/collection-memory.js";
import { authorizePhoneOperation, phoneRequestScope } from "../src/phone-use/discovery-operations.js";
import { createPhoneDriver, createPhoneUseService } from "../src/phone-use/index.js";
import { createAgentServer } from "../src/server.js";
import { registerTestIdentity } from "./fixtures/identity.js";

const device = { ownerId: "owner", sessionDigest: "first", channel: "phone-use" } as const;

test("preview holds coexist with one writer and takeover invalidates outstanding authorizations", async () => {
  const leases = new HostHardwareLeaseManager();
  const preview = await leases.acquire({ ...device, channel: "device-mirror", pinHold: true });
  const writer = await leases.acquireControl(device);
  const waiting = Promise.withResolvers<boolean>();
  const pending = leases.acquireControl({ ...device, verifyCurrentOwner: () => waiting.promise });
  await assert.rejects(leases.acquireControl({ ...device, channel: "cua" }), { code: "hardware_control_busy" });
  await assert.rejects(leases.acquireControl({ ...device, sessionDigest: "other" }), {
    code: "hardware_lease_held_by_another_owner",
  });
  assert.equal(leases.snapshot()?.activeHolds, 2);
  const interrupted = Promise.withResolvers<void>();
  writer.signal.addEventListener("abort", () => interrupted.resolve());
  const takeover = leases.acquireControl(device, async () => {});
  await interrupted.promise;
  writer.release();
  const manual = await takeover;
  manual.release();
  assert.equal(leases.snapshot()?.activeHolds, 1);
  waiting.resolve(true);
  await assert.rejects(pending, { code: "hardware_control_busy" });
  assert.equal(leases.snapshot()?.leaseId, preview.leaseId);
  assert.equal(leases.snapshot()?.activeHolds, 1);
  const next = await leases.acquireControl(device);
  leases.invalidateSession(device.ownerId, device.sessionDigest);
  assert.equal(next.signal.aborted, true);
  next.release();
  assert.equal(leases.snapshot(), null);
});

test("mirror housekeeping never takes over; a gesture waits for automation to drain and obeys revocation", async () => {
  const manager = new HostHardwareLeaseManager();
  const preview = await manager.acquire({ ...device, channel: "device-mirror", pinHold: true });
  const writer = await manager.acquireControl(device);
  const interrupted = Promise.withResolvers<void>();
  writer.signal.addEventListener("abort", () => interrupted.resolve());
  const service = createPhoneUseService({ visionAdvisor: null });
  let input!: (message: MirrorClientControlMessage) => void;
  const seen: string[] = [];
  const released = Promise.withResolvers<void>();
  const acknowledgment = Promise.withResolvers<void>();
  const conn: MirrorWsConnection = {
    closed: false, sendJson() {}, sendVideoFrame() {}, onClose() {},
    onControlMessage(handler) { input = handler; },
    close() { seen.push("closed"); },
  };
  const guarded = guardMirrorControls(conn, preview, manager, service.collector);
  guarded.onControlMessage(async message => {
    seen.push(message.type);
    if (message.type === "pointerUp") released.resolve();
    if (message.type === "pointerMove") await acknowledgment.promise;
  });
  input({ type: "setSingleWindow", enabled: true });
  input({ type: "pointerMove", nx: 0.2, ny: 0.3, buttons: 0 });
  assert.equal(writer.signal.aborted, false);
  input({ type: "pointerDown", nx: 0.2, ny: 0.3 });
  for (let i = 0; i < 12; i++) input({ type: "pointerMove", nx: i / 20, ny: 0.3, buttons: 1 });
  input({ type: "pointerUp", nx: 0.2, ny: 0.3 });
  await interrupted.promise;
  assert.deepEqual(seen, ["setSingleWindow"]);
  writer.release();
  await released.promise;
  assert.equal(manager.snapshot()?.activeHolds, 2);
  await assert.rejects(manager.acquireControl(device), { code: "hardware_control_busy" });
  acknowledgment.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(manager.snapshot()?.activeHolds, 1);
  manager.clear();
  input({ type: "text", text: "never delivered" });
  assert.deepEqual(seen, ["setSingleWindow", "pointerDown", ...Array(12).fill("pointerMove"), "pointerUp", "closed"]);
  await service.close();
});

test("HTTP phone starts are idempotent and pause fences CUA and pending driver writes", { timeout: 15_000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "phone-hardware-test-"));
  const memory = new PhoneCollectionMemory(path.join(root, "checkpoints"));
  const hardware = new HostHardwareLeaseManager();
  const onObserve = Promise.withResolvers<void>();
  const frame = Promise.withResolvers<void>();
  const paused = Promise.withResolvers<void>();
  let preparations = 0, writes = 0;
  const driver = {
    ...createPhoneDriver({}),
    prepareIosCollection: async () => { preparations++; },
    getDiscoveryStatus: async () => ({ activeDeviceType: "ios-continuity" as const, androidDevices: [], discoveredApps: [] }),
    observe: async () => {
      onObserve.resolve();
      await frame.promise;
      await authorizePhoneOperation();
      writes++;
      throw new Error("Stale command reached the device");
    },
  };
  const phone = createPhoneUseService({ memory, driver, visionAdvisor: null });
  const pause = phone.collector.pauseCollection;
  phone.collector.pauseCollection = (ownerId, sessionId) => {
    const draining = pause(ownerId, sessionId);
    paused.resolve();
    return draining;
  };
  const token = "test-hardware-control";
  const server = createAgentServer({
    port: 0, host: "127.0.0.1", allowedOrigins: [], authToken: token, runsDirectory: root,
    phoneUseService: phone, hardwareLeaseManager: hardware, checkpointer: new MemorySaver() as never,
  });
  try {
    if (!server.listening) await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const identity = await registerTestIdentity(base, token, "phone-hardware");
    const post = (route: string, body: object) => fetch(`${base}/api/v1/agent/${route}`, {
      method: "POST", headers: { ...identity.headers, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const params = { requestId: "one-chat-message", deviceType: "ios-continuity", platform: "boss",
      autoRun: true, autoNavigate: false, maxJobs: 30 };
    const start = () => post("phone-use/collect/start", params);
    const starts = await Promise.all([start(), start()]);
    const [first, retry] = await Promise.all(starts.map(response => response.json()));
    assert.equal(first.session.sessionId, retry.session.sessionId);
    assert.equal(preparations, 1);
    await onObserve.promise;
    const sameOwner = await post("cua/invoke", { tool: "list_windows", consent: true });
    assert.equal(sameOwner.status, 409);
    assert.equal((await sameOwner.json()).error, "hardware_control_busy");
    const takeOver = post("phone-use/collect/takeover", {});
    await paused.promise;
    frame.resolve();
    assert.equal((await takeOver).status, 200);
    const receipt = await (await start()).json();
    assert.equal(receipt.session.status, "paused_for_human");
    assert.equal(receipt.session.sessionId, first.session.sessionId);
    assert.equal(preparations, 1);
    assert.equal(writes, 0);
    assert.equal(hardware.snapshot()?.activeHolds, 0);

    const requester = JSON.stringify([identity.principal.id, capabilitySessionDigest(identity.cookie)]);
    const restored = createPhoneUseService({ memory, driver, visionAdvisor: null });
    try {
      const result = await phoneRequestScope.run({ owner: requester }, () => startPhoneCollectionOnce(
        restored.collector, identity.principal.id, requester, params.requestId,
        async () => { throw new Error("A persisted request must not start again"); },
      ));
      assert.equal(result.session.sessionId, phoneCollectionSessionId(requester, params.requestId));
      assert.equal(result.session.recoveryPending, true);
      assert.notEqual(phoneCollectionSessionId("different-session", params.requestId), first.session.sessionId);
    } finally {
      await restored.close();
    }
  } finally {
    frame.resolve();
    await new Promise<void>(resolve => server.close(() => resolve()));
    memory.close();
    await rm(root, { recursive: true, force: true });
  }
});
