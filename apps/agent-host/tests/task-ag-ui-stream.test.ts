import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import type { AgentTask, TaskAgUiProjection } from "@better-me/agent-contracts";
import { TaskCommitSignal } from "../src/kernel/task-commit-signal.js";
import { attachAgUiObservation } from "../src/tasks/ag-ui-stream.js";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";

function fixture(status: TaskAgUiProjection["status"] = "running") {
  const threadId = "synthetic-ag-ui-task";
  const state: TaskAgUiProjection = {
    taskId: threadId, status, revision: 1, cursor: 0, action: null,
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
  };
  const events: AgentTask["events"] = [];
  const hub = new TaskExecutionStreamHub();
  const commits = new TaskCommitSignal();
  const recorder = () => hub.beginTurn(threadId);
  let lease = true;
  const read = () => ({ state: { ...state, cursor: events.length }, events: [...events] });
  const server = http.createServer((req, res) => {
    void attachAgUiObservation({ res, first: read(), read, replySource: hub, isValidLease: async () => lease,
      runId: "ag-ui-fixture-run",
      after: Number(new URL(req.url ?? "", "http://127.0.0.1").searchParams.get("after") ?? 0),
      waitForCommit: (revision, signal) => commits.wait(threadId, revision, signal) });
  });
  return { server, hub, threadId, state, events, recorder, commit: () => commits.publish(threadId, state.revision), stopLease: () => { lease = false; }, finish: () => {
    state.status = "completed";
    state.revision++;
    hub.finishTurn({ id: threadId, status: state.status, revision: state.revision });
    commits.publish(threadId, state.revision);
  } };
}

async function serve<T>(server: http.Server, use: (baseUrl: string) => Promise<T>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try { return await use("http://127.0.0.1:" + address.port); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}
function frames(wire: string): Record<string, unknown>[] {
  return wire.split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
}

test("AG-UI sends only explicitly projected host tool arguments, correlated to a committed call and cursor", async () => {
  const f = fixture("completed");
  const at = new Date().toISOString();
  f.events.push({ sequence: 1, at, kind: "created", detail: "private creator text" });
  f.events.push({ sequence: 2, at, kind: "tool_call", detail: "secret-file.txt secret-query secret-id", trace: {
    generation: 1, call: 1, phase: "tool", sourceIds: ["secret-id"], digest: { input: "secret-query", output: "secret-file.txt" },
    publicTool: { name: "read_project_source", args: { operation: "search", sample: true } },
  } });
  f.events.push({ sequence: 3, at, kind: "tool_result", detail: "private tool output", trace: { generation: 1, resultOf: 2, outcome: "ok" } });
  f.events.push({ sequence: 4, at, kind: "tool_call", detail: "unclassified tool secrets", trace: { generation: 1, call: 2 } });
  await serve(f.server, async base => {
    const wire = await (await fetch(base + "?after=1")).text();
    const full = frames(wire);
    const [start, args, end] = full.filter(event => String(event.type).startsWith("TOOL_CALL_"));
    assert.equal(full.filter(event => String(event.type).startsWith("TOOL_CALL_")).length, 3);
    assert.equal(start?.type, "TOOL_CALL_START");
    assert.equal(start.toolCallName, "betterme.observe.read_project_source");
    assert.equal(start.toolCallId, f.threadId + ":tool:2");
    assert.equal(args?.type, "TOOL_CALL_ARGS");
    assert.deepEqual(JSON.parse(String(args.delta)), { operation: "search", sample: true });
    assert.equal(end?.type, "TOOL_CALL_END");
    assert.equal(end.toolCallId, start.toolCallId);
    assert.equal(args.toolCallId, start.toolCallId);
    const progress = full.filter(event => event.name === "betterme.task.progress").map(event => event.value);
    assert.deepEqual(progress.map(entry => (entry as { sequence: number }).sequence), [2, 3, 4]);
    assert.match(wire, /"resultOf":2/);
    assert.doesNotMatch(wire, /secret-|private |unclassified|publicTool|TOOL_CALL_RESULT/);
    const resumed = frames(await (await fetch(base + "?after=2")).text());
    assert.ok(!resumed.some(event => String(event.type).startsWith("TOOL_CALL_")), "a replay cursor never duplicates tools");
  });
});

test("AG-UI discards unknown text and cannot emit a draft after the lease is revoked", async () => {
  const f = fixture();
  f.hub.prepareTurn(f.threadId, 1);
  const rec = f.recorder();
  rec.thoughtDelta("PRIVATE_THOUGHT");
  rec.textDelta("PRIVATE_UNCLASSIFIED_OUTPUT");
  await serve(f.server, async base => {
    const res = await fetch(base, { signal: AbortSignal.timeout(7000) });
    f.stopLease();
    rec.textDelta("AUTHORIZED_BUT_NOW_REVOKED", true);
    const wire = await res.text();
    assert.doesNotMatch(wire, /PRIVATE_|REVOKED|TEXT_MESSAGE_|RUN_FINISHED/);
  });
});

test("AG-UI does not invent a full message when the volatile ring discarded its beginning", async () => {
  const f = fixture();
  f.hub.prepareTurn(f.threadId, 1);
  for (let i = 0; i < 300; ++i) f.hub.publish(f.threadId, { type: "text_delta", text: "PART-" + i, provisionalProse: true });
  await serve(f.server, async base => {
    const res = await fetch(base, { signal: AbortSignal.timeout(7000) });
    f.finish();
    const wire = await res.text();
    assert.match(wire, /betterme.task.reply_reset/);
    assert.doesNotMatch(wire, /PART-|TEXT_MESSAGE_/);
    assert.equal(frames(wire).at(-1)?.type, "RUN_FINISHED");
  });
});

test("AG-UI does not concatenate provisional text from separate model attempts", async () => {
  const f = fixture();
  f.hub.prepareTurn(f.threadId, 1);
  const first = f.recorder();
  first.textDelta("合成第一稿", true);
  first.fail("synthetic_failure", "private failure reason");
  const second = f.recorder();
  second.textDelta("合成第二稿", true);
  second.complete();
  await serve(f.server, async base => {
    const res = await fetch(base, { signal: AbortSignal.timeout(7000) });
    f.finish();
    const wire = await res.text();
    const text = frames(wire).filter(event => String(event.type).startsWith("TEXT_MESSAGE_"));
    assert.deepEqual(text.map(event => event.type), [
      "TEXT_MESSAGE_START","TEXT_MESSAGE_CONTENT","TEXT_MESSAGE_END",
      "TEXT_MESSAGE_START","TEXT_MESSAGE_CONTENT","TEXT_MESSAGE_END",
    ]);
    assert.notEqual(text[0]?.messageId, text[3]?.messageId);
    assert.equal(text[1]?.delta, "合成第一稿");
    assert.equal(text[4]?.delta, "合成第二稿");
    const resets = frames(wire).filter(event => event.name === "betterme.task.reply_reset");
    assert.deepEqual(resets.map(event => event.value), [{ messageId: text[0]?.messageId, reason: "model_failed" }]);
    assert.ok(wire.indexOf("betterme.task.reply_reset") < wire.indexOf("合成第二稿"));
    assert.doesNotMatch(wire, /private failure reason/);
  });
});

test("a committed tool dispatch exposes its public args while its result is still pending", async () => {
  const f = fixture();
  const at = new Date().toISOString();
  f.events.push({ sequence: 1, at, kind: "started", detail: "private start detail" });
  f.hub.prepareTurn(f.threadId, 1);
  await serve(f.server, async base => {
    const res = await fetch(base, { signal: AbortSignal.timeout(7000) });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    try {
      f.events.push({ sequence: 2, at, kind: "tool_call", detail: "private tool detail", trace: {
        generation: 1, phase: "tool", call: 1, publicTool: { name: "read_resume", args: { scope: "selected" } },
      } });
      f.state.revision = 2;
      f.state.usage.toolCalls = 1;
      f.commit();
      let wire = "";
      while (!wire.includes("TOOL_CALL_END")) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false, "args must arrive while the task remains running");
        wire += decoder.decode(chunk.value, { stream: true });
      }
      const args = frames(wire).find(event => event.type === "TOOL_CALL_ARGS");
      assert.deepEqual(JSON.parse(String(args?.delta)), { scope: "selected" });
      assert.doesNotMatch(wire, /RUN_FINISHED|"resultOf":2|private tool detail/);
      f.events.push({ sequence: 3, at, kind: "tool_result", detail: "private result", trace: { generation: 1, resultOf: 2, outcome: "ok" } });
      f.finish();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        wire += decoder.decode(chunk.value, { stream: true });
      }
      assert.match(wire, /"resultOf":2/);
      assert.equal(frames(wire).at(-1)?.type, "RUN_FINISHED");
      assert.doesNotMatch(wire, /private result/);
    } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
  });
});

test("AG-UI reconnect replays committed presentation identity only, with no component contents or tool dispatch", async () => {
  const f = fixture("awaiting_answer");
  f.state.presentation = { version: 1, phase: "committed", replyId: "fixture-reply", documentRevision: 2, sequence: 0, blockCount: 2 };
  await serve(f.server, async base => {
    for (let visit = 0; visit < 2; visit++) {
      const wire = await (await fetch(base + "?after=0")).text();
      const parsed = frames(wire);
      const receipts = parsed.filter(frame => frame.name === "betterme.reply.presentation_committed");
      assert.deepEqual(receipts.map(frame => frame.value), [f.state.presentation]);
      assert.ok(!parsed.some(frame => String(frame.type).startsWith("TOOL_CALL_")));
      assert.doesNotMatch(wire, /"blocks":|"content":|"inputs":/);
    }
  });
});

test("AG-UI projects block progress while reply is still running, with no raw block payload", async()=>{
 const f=fixture();f.hub.prepareTurn(f.threadId,1);
 await serve(f.server,async base=>{
   const res=await fetch(base,{signal:AbortSignal.timeout(7000)});const reader=res.body!.getReader(),dec=new TextDecoder();
   const r=f.recorder();r.observeReplyWire('{"kind":"reply","blocks":[');
   r.observeReplyWire(JSON.stringify({kind:"calculator",title:"uncommitted-private-fixture",inputs:[{id:"x",label:"X",min:0,max:5,defaultValue:2}],outputs:[{label:"Y",formula:"x*2"}]})+']}');
   let wire="";
   while(!wire.includes('"status":"ready"')){
     const read=await reader.read();assert.equal(read.done,false);wire+=dec.decode(read.value);
   }
   assert.equal(f.state.status,"running");
   const events=frames(wire).filter(e=>e.name==="betterme.reply.block_progress");
   assert.deepEqual(events.map(e=>(e.value as {status:string}).status),["declared","ready"]);
   assert.doesNotMatch(wire,/uncommitted-private-fixture|"code":/);
   await reader.cancel();
 });
});
