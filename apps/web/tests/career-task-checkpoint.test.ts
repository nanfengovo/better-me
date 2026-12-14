import assert from "node:assert/strict";
import test from "node:test";
import type { CareerTask } from "@better-me/agent-contracts";
import { dispatchWithCareerCheckpoint, updateCheckpointPin, type CareerCheckpointCommand } from "../src/lib/career-task-checkpoint";
import { CareerTaskError } from "../src/services/career-task-client";

function fixture(patch: Partial<CareerCheckpointCommand<string, string>> = {}) {
  const events: string[] = [];
  const command: CareerCheckpointCommand<string, string> = {
    key: "fixture", retry: false,
    assertOwner: () => {},
    isCurrent: () => true,
    retain: async (reference, register) => {
      events.push("retain " + reference);
      register(async () => { events.push("release " + reference); });
      return "snapshot";
    },
    prepare: id => id ?? "shared",
    dispatch: async request => { events.push("dispatch " + request); return "ack"; },
    onRejected: () => events.push("forget"),
    ...patch,
  };
  return { events, run: () => dispatchWithCareerCheckpoint(command) };
}

test("successful creation and a shared branch dispatch once without releasing their source", async () => {
  const local = fixture();
  assert.equal(await local.run(), "ack");
  assert.deepEqual(local.events, ["retain career:fixture", "dispatch snapshot"]);
  const shared = fixture({ retain: undefined });
  assert.equal(await shared.run(), "ack");
  assert.deepEqual(shared.events, ["dispatch shared"]);
});

test("a provisional reference is released if preparation fails or its scope goes stale", async () => {
  const stale = fixture({ isCurrent: () => false });
  assert.equal(await stale.run(), undefined);
  const invalid = fixture({ prepare: () => { throw Error("invalid snapshot id"); } });
  await assert.rejects(invalid.run(), /invalid snapshot/);
  let current = true;
  const changed = fixture({ assertOwner: () => {
    if (!current) throw Error("identity changed");
    current = false;
  } });
  await assert.rejects(changed.run(), /identity changed/);
  for (const { events } of [stale, invalid, changed]) {
    assert.deepEqual(events, ["retain career:fixture", "release career:fixture"]);
  }
  let released = 0;
  const interrupted = fixture({ retain: async (_reference, register) => {
    register(async () => { released++; });
    throw Error("owner changed after write");
  } });
  await assert.rejects(interrupted.run(), /owner changed/);
  assert.equal(released, 1);
});

test("only a definite rejection of a fresh write may discard its retry key and checkpoint", async () => {
  const failure = new CareerTaskError("invalid", 422, "invalid_task_request");
  for (const error of [failure, new CareerTaskError("revision", 409, "task_revision_conflict")]) {
    const fresh = fixture({ dispatch: async () => { throw error; } });
    await assert.rejects(fresh.run(), error);
    assert.deepEqual(fresh.events, ["retain career:fixture", "forget", "release career:fixture"]);
  }
  for (const patch of [{ isCurrent: () => false }, { dispatch: async () => { throw failure; } }]) {
    const retry = fixture({ retry: true, ...patch });
    if (patch.dispatch) await assert.rejects(retry.run(), failure);
    else assert.equal(await retry.run(), undefined);
    assert.deepEqual(retry.events, ["retain career:fixture"]);
  }
});

test("lost or mismatched acknowledgements keep the same reference for reconciliation", async () => {
  for (const error of [
    Error("offline"), new CareerTaskError("timeout", undefined, "outcome_unknown"),
    new CareerTaskError("response", 200, "invalid_response"), new CareerTaskError("wrong", 409, "wrong_task"),
    new CareerTaskError("conflict", 409, "idempotency_conflict"), new CareerTaskError("server", 503, "unavailable"),
  ]) {
    const attempt = fixture({ dispatch: async () => { throw error; } });
    await assert.rejects(attempt.run(), error);
    assert.deepEqual(attempt.events, ["retain career:fixture"]);
  }
});

test("a delayed unpin response cannot remove another window's newer pin", async () => {
  const task = { id: "task", revision: 1, ownerId: "owner", sourceHistoryId: "snapshot", pinnedCheckpoints: [1] } as CareerTask;
  const unpinned = { ...task, revision: 2, pinnedCheckpoints: [] };
  const lease = { ownerId: task.ownerId, assert() {}, signal: new AbortController().signal };
  const firstStarted = Promise.withResolvers<void>();
  const response = Promise.withResolvers<CareerTask>();
  const writes: boolean[] = [];
  const client = {
    get: async () => unpinned,
    async pinCheckpoint(_id: string, _rev: number, _seq: number, pinned: boolean) {
      if (pinned) return { ...task, revision: 3 };
      firstStarted.resolve();
      return response.promise;
    },
  };
  const protect = async (_task: CareerTask, _reference: string, retain: boolean) => { writes.push(retain); };
  const first = updateCheckpointPin(task, 1, false, lease, client, protect);
  await firstStarted.promise;
  const second = updateCheckpointPin(unpinned, 1, true, lease, client, protect);
  await new Promise(resolve => setImmediate(resolve));
  response.resolve(unpinned);
  await Promise.all([first, second]);
  assert.deepEqual(writes, [false, true]);
});
