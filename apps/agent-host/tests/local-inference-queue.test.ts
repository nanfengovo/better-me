import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { getEventListeners } from "node:events";
import test from "node:test";
import { withLocalInferenceSlot } from "../src/tasks/local-inference-queue.js";

test("local inference is serial and FIFO with independent results and caller context", async () => {
  const account = new AsyncLocalStorage<string>();
  const gate = Promise.withResolvers<void>();
  const started: string[] = [];
  let active = 0;
  const submit = (name: string) => account.run(name, () => withLocalInferenceSlot(
    new AbortController().signal,
    async queuedMs => {
      assert.equal(active++, 0);
      assert.equal(account.getStore(), name);
      started.push(name);
      if (name === "first") {
        assert.equal(queuedMs, 0);
        await gate.promise;
      } else {
        assert.ok(Number.isInteger(queuedMs) && queuedMs >= 0);
      }
      assert.equal(account.getStore(), name);
      active--;
      return name + " result";
    },
  ));

  const first = submit("first");
  const second = submit("second");
  const third = submit("third");
  assert.deepEqual(started, ["first"]);
  gate.resolve();
  const fourth = first.then(() => submit("fourth"));
  assert.deepEqual(await Promise.all([first, second, third, fourth]),
    ["first result", "second result", "third result", "fourth result"]);
  assert.deepEqual(started, ["first", "second", "third", "fourth"]);
});

test("cancelled waiters leave immediately and never dispatch or take a later caller's slot", async () => {
  const gate = Promise.withResolvers<void>();
  const first = withLocalInferenceSlot(new AbortController().signal, () => gate.promise);
  const queued = new AbortController();
  const final = new AbortController();
  const never = async () => assert.fail("cancelled inference started");
  const second = withLocalInferenceSlot(queued.signal, never);
  const third = withLocalInferenceSlot(final.signal, async () => "last");
  const reason = new Error("cancel pending");
  queued.abort(reason);
  await assert.rejects(second, error => error === reason);
  await assert.rejects(withLocalInferenceSlot(queued.signal, never), error => error === reason);
  assert.equal(getEventListeners(queued.signal, "abort").length, 0);
  gate.resolve();
  await first;
  assert.equal(await third, "last");
  assert.equal(getEventListeners(final.signal, "abort").length, 0);
});

test("an abort between reservation and dispatch releases the slot", async () => {
  const pending = new AbortController();
  const first = withLocalInferenceSlot(new AbortController().signal, async () => "ready");
  const next = withLocalInferenceSlot(pending.signal, async () => assert.fail("late dispatch"));
  const last = withLocalInferenceSlot(new AbortController().signal, async () => "done");
  queueMicrotask(() => pending.abort());
  await first;
  await assert.rejects(next, { name: "AbortError" });
  assert.equal(await last, "done");
});

test("an active cancellation waits for provider cleanup, failures always release the device", async () => {
  const operation = new AbortController();
  const cleanup = Promise.withResolvers<void>();
  const error = new Error("failed dispatch");
  const first = withLocalInferenceSlot(operation.signal, async () => {
    await cleanup.promise;
    operation.signal.throwIfAborted();
  });
  const sequence: string[] = [];
  const second = withLocalInferenceSlot(new AbortController().signal, () => {
    sequence.push("second");
    throw error;
  });
  const last = withLocalInferenceSlot(new AbortController().signal, async () => sequence.push("last"));
  operation.abort();
  await Promise.resolve();
  assert.deepEqual(sequence, []);
  cleanup.resolve();
  await assert.rejects(first, { name: "AbortError" });
  await assert.rejects(second, failure => failure === error);
  await last;
  assert.deepEqual(sequence, ["second", "last"]);
});

test("nested inference fails fast instead of waiting on its own slot", { timeout: 2_000 }, async () => {
  const signal = new AbortController().signal;
  await assert.rejects(withLocalInferenceSlot(signal, async () => {
    await Promise.resolve();
    return withLocalInferenceSlot(new AbortController().signal, async () => "unreachable");
  }), /local_inference_reentrant/);
  assert.equal(await withLocalInferenceSlot(signal, async () => "ready"), "ready");
});
