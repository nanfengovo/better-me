import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { TaskExecutionJournal } from "../src/tasks/execution-journal.js";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";

const task = "task-\u6d4b\u8bd5";
const frames = (text: string) => text.split("\n\n").flatMap(frame =>
  frame.startsWith("event: execution") ? [JSON.parse(frame.match(/^data: (.*)$/m)![1]!)] : []);

test("an execution socket detaches without stopping its run and replays only unseen events", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "execution-replay-"));
  const hub = new TaskExecutionStreamHub({ journal: new TaskExecutionJournal("owner-a", directory) });
  const server = createServer((req, res) => hub.attachSse({ taskId: task, res, taskRunning: true,
    session: "test", afterSeq: Number(req.headers["last-event-id"] ?? 0), isValidLease: async () => true }));
  t.after(async () => {
    hub.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  hub.prepareTurn(task, 1);
  const record = hub.beginTurn(task);
  record.phase("thinking");
  const response = await fetch(url);
  const reader = response.body!.getReader();
  let seen = "";
  const decoder = new TextDecoder();
  for (let attempt = 0; attempt < 3 && !frames(seen).length; attempt++) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    seen += decoder.decode(chunk.value, { stream: true });
  }
  assert.deepEqual(frames(seen).map(event => event.seq), [1]);
  await reader.cancel();
  record.toolCall({ toolCallId: "tool-1", name: "safe read", kind: "read", status: "completed" });
  record.complete();
  hub.finishTurn({ id: task, revision: 2, status: "completed" });
  const attached = await fetch(url, { headers: { "Last-Event-ID": "1" } });
  const replay = frames(await attached.text());
  assert.deepEqual(replay.map(event => event.seq), [2, 3, 4, 5, 6]);
  assert.equal(replay.filter(event => event.type === "tool_call").length, 1);
  assert.equal(replay.at(-1).type, "completed");
});

test("process restart restores structural events, excludes sensitive previews, and never reuses a live cursor", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "execution-restore-"));
  const hub = new TaskExecutionStreamHub({ journal: new TaskExecutionJournal("owner-a", directory) });
  const isolated = new TaskExecutionJournal("owner-b", path.join(directory, "owner-b"));
  t.after(async () => {
    hub.close();
    isolated.close();
    await rm(directory, { recursive: true, force: true });
  });
  const journalUrl = new URL("../src/tasks/execution-journal.ts", import.meta.url);
  const hubUrl = new URL("../src/tasks/execution-stream.ts", import.meta.url);
  const fixture = `
    import { TaskExecutionJournal } from ${JSON.stringify(journalUrl.href)};
    import { TaskExecutionStreamHub } from ${JSON.stringify(hubUrl.href)};
    const hub = new TaskExecutionStreamHub({ journal: new TaskExecutionJournal("owner-a", ${JSON.stringify(directory)}) });
    const id = ${JSON.stringify(task)};
    hub.prepareTurn(id, 1);
    const record = hub.beginTurn(id);
    record.thoughtDelta("never-save-thought");
    record.textDelta("never-save-delta");
    record.toolCall({ toolCallId: "never-save-provider-call-id", name: "never-save-arg", kind: "read", rawInput: { key: "never-save-token" },
      locations: [{ path: "never-save-path" }] });
    record.toolCallUpdate({ toolCallId: "never-save-provider-call-id", status: "failed", rawOutput: "never-save-result" });
    console.log(hub.replay(id).latestSeq);
    // Intentionally exit with the run still active and no hub shutdown callback.
  `;
  const { stdout } = await promisify(execFile)(process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", fixture],
    { cwd: path.dirname(fileURLToPath(journalUrl)) });
  const lastSeen = Number(stdout.trim());
  assert.ok(lastSeen > 0);
  const recovered = hub.replay(task);
  assert.equal(recovered.settled, false);
  assert.ok(recovered.latestSeq >= lastSeen);
  assert.deepEqual(recovered.events.filter(event => event.type.startsWith("tool_call")).map(event => event.type),
    ["tool_call", "tool_call_update"]);
  const started = recovered.events.find(event => event.type === "tool_call");
  const updated = recovered.events.find(event => event.type === "tool_call_update");
  assert.equal(started?.toolCall.toolCallId, updated?.toolCallId);
  assert.equal(JSON.stringify(recovered).includes("never-save-"), false);
  assert.equal((await readFile(path.join(directory, "events.sqlite"))).includes("never-save-"), false);
  const wrongOwner = new TaskExecutionJournal("owner-b", directory);
  assert.throws(() => wrongOwner.restore(task), /execution_owner_mismatch/);
  assert.equal(isolated.restore(task), undefined);

  hub.prepareTurn(task, 3);
  const next = hub.publish(task, { type: "phase", phase: "reading" });
  assert.ok(next && next.seq > lastSeen);
  assert.deepEqual(hub.replay(task, lastSeen).events.map(event => event.seq), [next.seq]);
});

test("first observed fragments are measured separately per dispatch and journaled without content", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "execution-fragment-timing-"));
  let clock = Date.UTC(2026, 11, 24);
  const journal = new TaskExecutionJournal("owner-timing", directory);
  const hub = new TaskExecutionStreamHub({ journal, now: () => new Date(clock) });
  t.after(async () => { hub.close(); journal.close(); await rm(directory, { recursive: true, force: true }); });
  hub.prepareTurn(task, 1);
  const first = hub.beginTurn(task);
  first.textDelta(""); // Empty callback is not a fragment.
  clock += 30;
  first.thoughtDelta("private-content-timing-thought");
  clock += 10;
  first.observeReplyWire("private-content-timing-wire");
  clock += 15;
  first.textDelta("private-content-timing-raw-text");
  clock += 5;
  first.textDelta("private-content-timing-prose", true);
  clock += 20;
  first.thoughtDelta("private-content-timing-next-thought");
  clock += 20;
  const one = first.complete();
  assert.deepEqual(one.fragmentTiming, {
    recorderStartedAt: new Date(Date.UTC(2026, 11, 24)).toISOString(), recorderElapsedMs: 100,
    firstObservedFragmentMs: 30, firstObservedTextMs: 55, firstObservedProvisionalProseMs: 60,
    firstObservedReplyWireMs: 40, firstObservedThoughtMs: 30,
  });
  const second = hub.beginTurn(task);
  clock += 10;
  second.usageUpdate({ usedTokens: 30, contextWindow: 4096, thoughtTokens: 20 });
  clock += 20;
  second.textDelta("private-content-timing-prose-2", true);
  clock += 10;
  const two = second.fail("fixture", "private-content-timing-failure");
  assert.deepEqual(two.fragmentTiming, {
    recorderStartedAt: new Date(Date.UTC(2026, 11, 24)+100).toISOString(), recorderElapsedMs: 40,
    firstObservedFragmentMs: 30, firstObservedTextMs: 30, firstObservedProvisionalProseMs: 30,
  });
  assert.equal(two.thoughtDurationMs, undefined, "token use alone has no observed duration");
  const result = journal.restore(task);
  assert.deepEqual(result?.events.filter(event=>event.type==="model_finished").map(event=>({ok:event.ok, timing:event.fragmentTiming})), [
    {ok:true,timing:one.fragmentTiming},{ok:false,timing:two.fragmentTiming},
  ]);
  assert.ok(!JSON.stringify(result).includes("private-content-timing-"));
  assert.ok(!(await readFile(path.join(directory,"events.sqlite"))).includes("private-content-timing-"));
});
