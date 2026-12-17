import assert from "node:assert/strict";
import test from "node:test";
import type { HarvestCheckpoint, HarvestCheckpointSnapshot, HarvestJournal, HarvestRunInput, HarvestRunState } from "../src/components/atlas/harvest-checkpoint.ts";
import { HarvestRecoveryController, type HarvestRecoveryState } from "../src/components/atlas/harvest-recovery-controller.ts";

const input: HarvestRunInput = { keyword: "合成工程师", depth: "quick", view: { mode: "domestic", country: "CN", region: "", regionText: "" } };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(state: HarvestRunState = "running", id = "synthetic-run") {
  let closed = 0, created = 0, acquired = 0, released = 0;
  const states: HarvestRunState[] = [];
  const published: HarvestRecoveryState[] = [];
  const run = { schemaVersion: 1 as const, id, scope: "synthetic-scope", input, state,
    createdAt: "2026-10-28T00:00:00.000Z", updatedAt: "2026-10-28T00:00:00.000Z" };
  const snapshot: HarvestCheckpointSnapshot = { run, batches: [], providers: [] };
  const checkpoint: HarvestCheckpoint = {
    id: run.id, read: async () => structuredClone(snapshot), resume: async () => { run.state = "running"; }, initialize: async () => {},
    capture: async () => {}, prepare: async () => {}, confirm: async () => {}, recordProvider: async () => {},
    settle: async next => { run.state = next; states.push(next); },
  };
  const journal: HarvestJournal = {
    scope: run.scope, findResumable: async () => run.state === "running" ? checkpoint : undefined,
    findRecoverable: async () => ["running", "cancelled", "needs-attention"].includes(run.state) ? checkpoint : undefined,
    create: async () => { created++; return checkpoint; }, close: () => { closed++; },
  };
  const controller = new HarvestRecoveryController({ endpoint: "http://127.0.0.1:5178", token: "synthetic-secret" }, {
    open: async () => journal,
    acquire: async () => { acquired++; return { release: () => { released++; } }; },
  }, next => published.push(next));
  return { controller, checkpoint, journal, run, states, snapshot, published, counts: () => ({ closed, created, acquired, released }) };
}

test("a refresh resumes the existing run without creating a second journal", async () => {
  const f = fixture(); let calls = 0;
  await f.controller.resume(async (saved, checkpoint, signal) => {
    calls++; assert.deepEqual(saved, input); assert.equal(checkpoint, f.checkpoint); assert.equal(signal.aborted, false);
  });
  assert.equal(calls, 1);
  assert.deepEqual(f.counts(), { closed: 0, created: 0, acquired: 1, released: 1 });
  await f.controller.dispose();
  assert.equal(f.counts().closed, 1);
});

test("a refresh after a durable verification gate waits for an explicit continuation", async () => {
  const f = fixture();
  f.snapshot.providers = [{ term: input.keyword, capturedAt: f.run.createdAt, result: {
    provider: "boss", platform: "BOSS直聘", pageUrl: "https://www.zhipin.com/web/geek/job", status: "verification_required",
    rawCardCount: 0, cards: [], warnings: [],
    coverage: { pagesVisited: 0, scrollLimit: 2, scrollSteps: 0, pageLimit: 1, cardLimit: 2, stopReason: "gate", partial: true },
  } }];
  let executions = 0;
  await f.controller.resume(async () => { executions++; });
  assert.equal(executions, 0);
  assert.equal(f.run.state, "needs-attention");
  await f.controller.resume(async () => { executions++; });
  assert.match(f.published.at(-1)?.message ?? "", /验证/);
  await f.controller.continue(async (_saved, checkpoint) => { executions++; await checkpoint.settle("needs-attention"); });
  assert.equal(executions, 1);
  assert.match(f.published.at(-1)?.message ?? "", /验证/);
  assert.equal(f.published.at(-1)?.canResume, true);
  f.snapshot.providers = [];
  await f.controller.continue(async (_saved, checkpoint) => { await checkpoint.settle("completed"); });
  assert.equal(f.run.state, "completed");
  for (const state of f.published) assert.doesNotMatch(state.message ?? "", /原提交|入库回执|后台补全/);
  await f.controller.dispose();
});

test("only prepared batches without receipts call for a receipt check", async () => {
  const f = fixture("needs-attention");
  const capture = { provider: "liepin" as const, pageUrl: "https://www.liepin.com/zhaopin/", capturedAt: f.run.createdAt, cards: [] };
  f.snapshot.batches.push({ ...capture, id: "batch", platform: "猎聘" });
  const refresh = () => f.controller.resume(async () => assert.fail("attention requires explicit continuation"));
  await refresh();
  assert.doesNotMatch(f.published.at(-1)?.message ?? "", /提交|回执|后台补全/);
  f.snapshot.batches[0]!.command = { idempotencyKey: "same-key",
    input: { ...capture, expectedRevision: 1, previewFingerprint: "a".repeat(64), reviewed: true } };
  await refresh();
  assert.match(f.published.at(-1)?.message ?? "", /核对.*回执/);
  await f.controller.continue(async (_saved, checkpoint) => {
    assert.match(f.published.at(-1)?.message ?? "", /核对.*回执/);
    f.snapshot.batches[0]!.receipt = { ok: true, revision: 2, jobIds: [], snapshotIds: [],
      counts: { newJobs: 0, updatedJobs: 0, unchangedJobs: 0, newListings: 0, newObservations: 0, newSnapshots: 0 } };
    await checkpoint.settle("needs-attention");
  });
  assert.equal(f.published.at(-1)?.canResume, true);
  assert.doesNotMatch(f.published.at(-1)?.message ?? "", /原提交|核对.*回执|后台补全/);
  await f.controller.dispose();
});

test("unmount aborts capture, drains ownership, and leaves a recoverable run", async () => {
  const f = fixture(); const started = deferred<AbortSignal>(); const drain = deferred<void>();
  const running = f.controller.resume(async (_input, _checkpoint, signal) => { started.resolve(signal); await drain.promise; });
  const signal = await started.promise;
  const disposed = f.controller.dispose();
  assert.equal(signal.aborted, true);
  assert.equal(f.counts().released, 0, "the cross-tab lock is held until the writer drains");
  assert.equal(f.counts().closed, 0, "in-flight confirmations may still need the journal");
  drain.resolve(); await running; await disposed;
  assert.equal(f.run.state, "running"); assert.deepEqual(f.states, []);
  assert.deepEqual(f.counts(), { closed: 1, created: 0, acquired: 1, released: 1 });
});

test("explicit cancellation persists a terminal state and will not auto-resume", async () => {
  const f = fixture(); const started = deferred<AbortSignal>(); const drain = deferred<void>();
  const running = f.controller.start(input, async (_checkpoint, signal) => { started.resolve(signal); await drain.promise; });
  const signal = await started.promise;
  const cancelled = f.controller.cancel();
  assert.equal(signal.aborted, true); assert.equal(f.run.state, "running");
  assert.equal(f.counts().released, 0);
  drain.resolve(); await cancelled; await running;
  assert.equal(f.run.state, "cancelled");
  let resumed = false;
  await f.controller.resume(async () => { resumed = true; });
  assert.equal(resumed, false); assert.deepEqual(f.states, ["cancelled"]);
  await f.controller.dispose();
});

test("a new click waits for a cancelled writer to durably drain and release the original lease", async () => {
  const f = fixture(); const entered = deferred<void>(); const drain = deferred<void>();
  const first = f.controller.start(input, async () => { entered.resolve(); await drain.promise; });
  await entered.promise;
  const stopped = f.controller.cancel();
  let nextEntered = false;
  const next = f.controller.start(input, async () => { nextEntered = true; });
  await Promise.resolve();
  assert.equal(nextEntered, false);
  assert.equal(f.counts().released, 0);
  drain.resolve();
  await stopped; await next; await first;
  assert.equal(nextEntered, true);
  assert.equal(f.counts().released, 2);
  await f.controller.dispose();
});

test("an execution failure becomes needs-attention rather than an infinite auto-resume loop", async () => {
  const f = fixture();
  await assert.rejects(f.controller.start(input, async () => { throw new Error("synthetic failure"); }), /synthetic failure/);
  assert.equal(f.run.state, "needs-attention");
  assert.equal(f.published.at(-1)?.recoveryId, f.checkpoint.id);
  let resumed = false; await f.controller.resume(async () => { resumed = true; }); assert.equal(resumed, false);
  assert.equal(f.counts().released, 2); await f.controller.dispose();
});

test("an observer error after completion does not reopen a terminal run", async () => {
  const f = fixture();
  await assert.rejects(f.controller.start(input, async checkpoint => {
    await checkpoint.settle("completed");
    throw new Error("observer failed");
  }), /observer failed/);
  assert.deepEqual(f.states, ["completed"]);
  assert.equal(f.published.at(-1)?.phase, "error");
  assert.equal(f.published.at(-1)?.canResume, false);
  assert.equal(f.published.at(-1)?.recoveryId, undefined);
  await f.controller.dispose();
});

test("an external abort drains the writer and exposes a stopped run for explicit continuation", async () => {
  const f = fixture(), external = new AbortController(), started = deferred<void>(), drain = deferred<void>();
  const pending = f.controller.start(input, async (_checkpoint, signal) => {
    started.resolve();
    await drain.promise;
    signal.throwIfAborted();
  }, external.signal);
  await started.promise;
  external.abort();
  assert.equal(f.counts().released, 0);
  drain.resolve();
  await pending;
  assert.equal(f.counts().released, 1);
  assert.equal(f.published.at(-1)?.phase, "ready");
  assert.equal(f.published.at(-1)?.recoveryId, f.checkpoint.id);
  assert.doesNotMatch(f.published.at(-1)?.message ?? "", /原提交|入库回执|后台补全/);
  await f.controller.resume(async () => assert.fail("the interrupted search must not start on refresh"));
  await f.controller.dispose();
});

for (const stop of ["before disposal", "during cleanup", "never"] as const) {
  test(`remount respects the original shutdown intent (external abort: ${stop})`, async () => {
    const f = fixture(), external = new AbortController(), started = deferred<void>(), drain = deferred<void>();
    const pending = f.controller.start(input, async (_checkpoint, signal) => {
      started.resolve();
      await drain.promise;
      signal.throwIfAborted();
    }, external.signal);
    await started.promise;
    if (stop === "before disposal") external.abort();
    const disposed = f.controller.dispose();
    if (stop === "during cleanup") external.abort();
    assert.equal(f.counts().released, 0);
    assert.equal(f.counts().closed, 0);
    drain.resolve();
    await Promise.all([pending, disposed]);
    assert.deepEqual(f.counts(), { acquired: 1, released: 1, created: 1, closed: 1 });
    const next = new HarvestRecoveryController({ endpoint: "http://127.0.0.1:5178", token: "synthetic-secret" }, {
      open: async () => f.journal, acquire: async () => ({ release() {} }),
    });
    let resumed = 0;
    await next.resume(async () => { resumed++; });
    assert.equal(resumed, stop === "before disposal" ? 0 : 1);
    assert.equal(f.run.state, stop === "before disposal" ? "cancelled" : "running");
    await next.dispose();
  });
}

test("abort before acquiring the lease clears checking and preserves the prior recovery", async () => {
  const f = fixture("needs-attention");
  await f.controller.start(input, async () => assert.fail("aborted"), AbortSignal.abort());
  assert.equal(f.counts().acquired, 0);
  assert.equal(f.counts().created, 0);
  assert.deepEqual(f.states, []);
  assert.equal(f.published.at(-1)?.phase, "ready");
  assert.equal(f.published.at(-1)?.recoveryId, f.checkpoint.id);
  await f.controller.dispose();
});

test("a replacement search waits for an externally aborted writer", async () => {
  const f = fixture(), external = new AbortController(), started = deferred<void>(), drain = deferred<void>();
  const pending = f.controller.start(input, async () => { started.resolve(); await drain.promise; }, external.signal);
  await started.promise;
  external.abort();
  const next = f.controller.start(input, async () => f.counts().released);
  drain.resolve();
  await pending;
  assert.equal(await next, 1);
  await f.controller.dispose();
});

test("continuing a vanished recovery clears its action without a new execution", async () => {
  const f = fixture("cancelled");
  await f.controller.resume(async () => assert.fail("stopped"));
  const displayed = f.published.at(-1)?.recoveryId;
  f.run.state = "completed";
  await f.controller.continue(async () => assert.fail("already completed"), displayed);
  assert.equal(f.published.at(-1)?.canResume, false);
  assert.equal(f.published.at(-1)?.recoveryId, undefined);
  assert.match(f.published.at(-1)?.message ?? "", /更新|变化|失效/);
  await f.controller.dispose();
});

test("a caller omitting the recovery ID is still bound to the last offered run", async () => {
  const f = fixture("cancelled"), replacement = fixture("cancelled", "new-run");
  await f.controller.resume(async () => assert.fail("stopped"));
  f.journal.findRecoverable = async () => {
    assert.equal(f.counts().acquired - f.counts().released, 1, "resolve the run under the lease");
    return replacement.checkpoint;
  };
  await f.controller.continue(async () => assert.fail("another tab replaced this recovery"));
  assert.equal(replacement.run.state, "cancelled");
  assert.equal(f.published.at(-1)?.recoveryId, replacement.run.id);
  await f.controller.dispose();
});

test("a lock owned by another tab does not create, resume or cancel its task", async () => {
  const f = fixture(); let ran = false;
  const controller = new HarvestRecoveryController({ endpoint: "http://127.0.0.1:5178", token: "synthetic-secret" }, {
    open: async () => f.journal, acquire: async () => undefined,
  });
  await controller.resume(async () => { ran = true; });
  await assert.rejects(controller.start(input, async () => { ran = true; }), /另一个标签页/);
  assert.equal(ran, false); assert.equal(f.counts().created, 0); assert.deepEqual(f.states, []);
  await controller.dispose();
});

test("an explicit continuation reuses the original stopped run without automatically restarting it", async () => {
  const f = fixture("cancelled"); let executions = 0;
  await f.controller.resume(async () => { executions++; });
  assert.equal(executions, 0);
  await f.controller.continue(async (saved, checkpoint) => {
    executions++; assert.deepEqual(saved, input); assert.equal(checkpoint.id, f.checkpoint.id);
    assert.equal(f.run.state, "running"); await checkpoint.settle("completed");
  });
  assert.equal(executions, 1); assert.equal(f.counts().created, 0);
  await f.controller.continue(async () => { executions++; });
  assert.equal(executions, 1, "completed work cannot be reopened");
  await f.controller.dispose();
});

test("disposing during database open closes the late handle without running a request", async () => {
  const f = fixture(); const opened = deferred<HarvestJournal>(); let ran = false;
  const controller = new HarvestRecoveryController({ endpoint: "http://127.0.0.1:5178", token: "synthetic-secret" }, {
    open: () => opened.promise, acquire: async () => ({ release() {} }),
  });
  const resumed = controller.resume(async () => { ran = true; });
  const disposed = controller.dispose(); opened.resolve(f.journal); await resumed; await disposed;
  assert.equal(ran, false); assert.equal(f.counts().closed, 1);
});
