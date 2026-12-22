import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { queryJobPage } from "@better-me/opportunities";
import { startAtlasComputeWorker } from "../src/components/atlas/compute-worker.ts";
import type { ComputeRequest, ComputeResponse } from "../src/components/atlas/compute-protocol.ts";
import { syntheticAtlas } from "../../job-service/tests/synthetic-atlas.ts";

test("a superseded browse request releases its connection only after the last observer leaves", async t => {
  const calls: AbortSignal[] = [];
  const result = await queryJobPage(syntheticAtlas(0), {});
  const hold = Promise.withResolvers<void>();
  t.after(() => hold.resolve());
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    calls.push(init.signal!);
    await hold.promise;
    return Response.json({ ok: true, requestId: "test", value: result });
  });
  const completions = Array.from({ length: 8 }, () => Promise.withResolvers<ComputeResponse>());
  const port: Parameters<typeof startAtlasComputeWorker>[0] = {
    onmessage: null,
    postMessage(message) {
      if (message.type === "result" || message.type === "error") completions[message.id]!.resolve(message);
    },
  };
  startAtlasComputeWorker(port);
  const send = (data: ComputeRequest) => port.onmessage!({ data });
  const snapshot = "test";
  send({ type: "install", snapshot, id: 0, header: { schemaVersion: 1, revision: 0, view: "browse" },
    browseBinding: { endpoint: "http://127.0.0.1:5178", token: "fixture", id: "a".repeat(32) } });
  send({ type: "installed", snapshot, id: 0 });
  const run = (id: number, now: string, publication?: "3d") => send({ type: "run", id,
    operation: { kind: "page", snapshot, query: { publication }, options: { now }, page: {} } });
  const morning = "2026-12-21T08:00:00.000Z", evening = "2026-12-21T20:00:00.000Z";
  run(1, morning);
  run(2, morning);
  await delay(0); // Both worker operations yield to the task queue before fetching.
  assert.equal(calls.length, 1);
  send({ type: "cancel", id: 1 });
  assert.equal(calls[0]!.aborted, false);
  send({ type: "cancel", id: 2 });
  assert.equal(calls[0]!.aborted, true);
  hold.resolve();
  run(3, morning);
  run(4, evening);
  for (const id of [3, 4]) assert.equal((await completions[id]!.promise).type, "result");
  assert.equal(calls.length, 2, "a cancelled fetch is never reused, same UTC day can share its replacement");
  run(5, morning, "3d");
  run(6, evening, "3d");
  run(7, "2026-12-22T08:00:00.000Z");
  for (const id of [5, 6, 7]) assert.equal((await completions[id]!.promise).type, "result");
  assert.equal(calls.length, 5, "rolling publication windows and different UTC days remain distinct");
});
