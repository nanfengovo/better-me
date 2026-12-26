import assert from "node:assert/strict";
import test from "node:test";
import { getQuickJS } from "quickjs-emscripten";
import {
  handleInteractiveUiWorkerMessage,
  type InteractiveUiWorkerRequestMessage,
  type InteractiveUiWorkerResponseMessage,
} from "@better-me/agent-contracts/interactive-ui-worker";
import { InteractiveUiReplyController, loadPersistedInteractiveUiState } from "../src/services/interactive-ui-session";

const engine = await getQuickJS();
const env = { locale: "en", theme: "light", reducedMotion: false } as const;
const code = [
  'const [n,setN]=useValue("n",20); const [log,setLog]=useValue("log",[]);',
  'const [peak,setPeak]=useValue("peak",20);',
  'return <Stack>',
  '<Slider label="Amount" min={0} max={100} value={n} onChange={v=>{setN(v);setPeak(Math.max(peak,v));setLog([...log,v]);if(v===99)throw Error("rejected");}}/>',
  '<Button label="Observe" onClick={()=>setLog([...log,"observe:"+n])}/>',
  '<Slider label="Other" min={0} max={100} value={n} onChange={v=>setLog([...log,"other:"+v])}/>',
  '</Stack>;',
].join("\n");
const linked = 'const [log]=useValue("log",[]); const [peak]=useValue("peak",20); return <Text text={JSON.stringify({log,peak})}/>';
const blocks = [{ blockIndex: 0, closed: true, code }, { blockIndex: 1, closed: true, code: linked }];

/** The browser port and real QuickJS run unchanged. Control only message delivery. */
async function fixture(t: test.TestContext, options: { dropFirstTail?: boolean; drafts?: typeof blocks; partial?: boolean } = {}) {
  const sends: InteractiveUiWorkerRequestMessage[] = [];
  const first = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  class WorkerPort extends EventTarget {
    postMessage(data: InteractiveUiWorkerRequestMessage) {
      const message = structuredClone(data);
      const hold = message.request.action && !sends.length;
      if (message.request.action) sends.push(message);
      void handleInteractiveUiWorkerMessage(message, async () => engine).then(async response => {
        if (hold) {
          first.resolve();
          await release.promise;
          if (options.dropFirstTail && response) delete response.sliderTail;
          if (options.partial && response) response.response.blocks[0] = { blockIndex: 0, ok: false, error: "invalid_view_ir_tree" };
        }
        this.dispatchEvent(new MessageEvent<InteractiveUiWorkerResponseMessage>("message", { data: response! }));
      });
    }
    terminate() { /* the fixture has no background thread */ }
  }
  const old = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", { value: WorkerPort, configurable: true });
  const session = new InteractiveUiReplyController({ storageKey: t.name });
  t.after(() => {
    release.resolve();
    session.dispose();
    if (old) Object.defineProperty(globalThis, "Worker", old);
    else Reflect.deleteProperty(globalThis, "Worker");
  });
  const ready = Promise.withResolvers<void>();
  const unsubscribe = session.subscribe(() => {
    if (session.getBlockView(1).status === "ready") ready.resolve();
  });
  session.sync(options.drafts ?? blocks, env);
  await ready.promise;
  unsubscribe();
  const revision = session.getSourceRevision();
  const drag = (payload: number, callbackId = "cb_0") => session.dispatch({ blockIndex: 0, callbackId, payload }, revision);
  const state = () => JSON.parse(String(session.getBlockView(1).tree?.props.text));
  return { session, sends, first, release, drag, state };
}

test("slider backlog shares bounded worker trips while preserving each callback, discrete barriers and linked state", async t => {
  const f = await fixture(t);
  const start = f.drag(25);
  await f.first.promise;
  const values = [80, 30, 46, 2, 21, 13, 74, 25, 20, 32, 8, 28];
  const updates = values.map(value => f.drag(value));
  const observe = f.session.dispatch({ blockIndex: 0, callbackId: "cb_1" });
  const last = [f.drag(0), f.drag(65), f.drag(40, "cb_2"), f.drag(44)];
  assert.ok(f.session.isStageBlocked());
  assert.equal(f.sends.length, 1);
  f.release.resolve();
  const receipts = await Promise.all([start, ...updates, observe, ...last]);
  assert.ok(receipts.every(r => r === "accepted"));
  assert.deepEqual(f.state(), { log: [25, ...values, "observe:28", 0, 65, "other:40", 44], peak: 80 });
  assert.equal(f.session.isStageBlocked(), false);
  assert.ok(f.sends.length < receipts.length, "reduce trips, never reduce callback count");
  assert.ok(f.sends.every(message => (message.sliderTail?.length ?? 0) < 6));
  assert.deepEqual(f.sends.slice(-4).map(m => [m.request.action?.callbackId, m.sliderTail]), [
    ["cb_1", undefined], ["cb_0", [65]], ["cb_2", undefined], ["cb_0", undefined],
  ]);
});

test("failed samples roll back in isolation; the last failure still prevents staging until a valid edit", async t => {
  const f = await fixture(t);
  const receipts = [80, 99, 30, 99].map(value => f.drag(value));
  f.release.resolve();
  assert.deepEqual(await Promise.all(receipts), ["accepted", "rejected", "accepted", "rejected"]);
  assert.equal(f.sends.length, 1);
  assert.deepEqual(f.state(), { log: [80, 30], peak: 80 });
  assert.equal(f.session.isStageBlocked(), true);
  assert.equal(await f.drag(22), "accepted");
  assert.equal(f.session.isStageBlocked(), false);
  assert.deepEqual(f.state(), { log: [80, 30, 22], peak: 80 });
});

function numericDrafts(body: string) {
  const hooks = 'const [n,setN]=useValue("n",20); const [pressed,setPressed]=useValue("pressed",0);';
  return [
    { blockIndex: 0, closed: true, code: hooks + body },
    { blockIndex: 1, closed: true, code: hooks + 'return <Text text={JSON.stringify({n,pressed})}/>;' },
  ];
}

const amount = '<Slider label={"Amount "+n} min={0} max={100} value={n} onChange={setN}/>';
for (const split of [false, true]) {
  const mode = split ? "separate trips" : "one batch";
  for (const failure of ['throw Error("render failed")', 'return <InvalidRoot/>']) {
    test(`a bad projection (${failure}) cannot reach linked views, storage or later samples in ${mode}`, async t => {
      const f = await fixture(t, { drafts: numericDrafts(`if(n===99) ${failure}; return ${amount};`) });
      const seen: unknown[] = [];
      f.session.subscribe(() => seen.push(f.state().n, loadPersistedInteractiveUiState(t.name)?.shared.n));
      const start = f.drag(99);
      if (split) await f.first.promise;
      const next = f.drag(30);
      f.release.resolve();
      assert.deepEqual(await Promise.all([start, next]), ["rejected", "accepted"]);
      assert.ok(!seen.includes(99));
      assert.equal(f.session.getBlockView(0).tree?.props.value, 30);
      assert.deepEqual(f.state(), { n: 30, pressed: 0 });
      assert.equal(loadPersistedInteractiveUiState(t.name)?.shared.n, 30);
      assert.equal(f.session.isStageBlocked(), false);
    });
  }

  for (const [kind, body] of [
    ["button reuse", `return <Stack>{n>50?<Button label="Reset" onClick={()=>{setN(20);setPressed(pressed+1)}}/>:null}${amount}</Stack>;`],
    ["different slider", `return n>50?<Slider label="Other" value={pressed} onChange={setPressed}/>: ${amount};`],
    ["disabled", `return ${amount.replace("<Slider", "<Slider disabled={n>50}")};`],
    ["lost callback", `return ${amount.replace("onChange={setN}", "onChange={n>50?undefined:setN}")};`],
    ["changed key", `return ${amount.replace("<Slider", '<Slider key={n>50?"B":"A"}')};`],
    ["changed setter", `return ${amount.replace("onChange={setN}", "onChange={n>50?setPressed:setN}")};`],
    ["updated label", `return ${amount};`],
  ] as const) {
    test(`range callback checks its original control in ${mode} despite ${kind}`, async t => {
      const f = await fixture(t, { drafts: numericDrafts(body) });
      const start = f.drag(80);
      if (split) await f.first.promise;
      const next = f.drag(30);
      f.release.resolve();
      const valid = kind === "updated label";
      assert.deepEqual(await Promise.all([start, next]), ["accepted", valid ? "accepted" : "rejected"]);
      assert.deepEqual(f.state(), { n: valid ? 30 : 80, pressed: 0 });
      assert.equal(f.session.isStageBlocked(), !valid);
      if (kind === "button reuse") {
        assert.equal(await f.drag(35, "cb_1"), "accepted");
        assert.deepEqual(f.state(), { n: 35, pressed: 0 });
        assert.equal(f.session.isStageBlocked(), false);
      }
    });
  }
}

test("a partial success from a worker cannot publish or persist a failed action target", async t => {
  const f = await fixture(t, { drafts: numericDrafts(`return ${amount};`), partial: true });
  f.release.resolve();
  assert.equal(await f.drag(99), "rejected");
  assert.equal(f.state().n, 20);
  assert.equal(loadPersistedInteractiveUiState(t.name)?.shared.n, 20);
  assert.ok(f.session.isStageBlocked());
});

test("direct worker batches bind the first rendered range, including a callback-less replacement", async () => {
  for (const [body, value, expected, last] of [
    [`if(n===99) throw Error("render"); return ${amount};`, 99, [false, true], 30],
    [`return <Stack>{n>50?<Button label="Reset" onClick={()=>setPressed(1)}/>:null}${amount}</Stack>;`, 80, [true, false], 80],
    [`return n>50?<Text text="Done"/>:${amount};`, 80, [true, false], 80],
    [`return ${amount.replace("Slider", "range")};`, 80, [true, true], 30],
  ] as const) {
    const source = numericDrafts(body)[0]!.code;
    const result = await handleInteractiveUiWorkerMessage({
      kind: "interactive-ui-eval", id: 1, sliderTail: [30],
      request: { blocks: [{ blockIndex: 0, source }], env, action: { blockIndex: 0, callbackId: "cb_0", payload: value } },
    }, async () => engine);
    assert.ok(result?.sliderTail?.[0]);
    assert.deepEqual([result.response.ok, result.sliderTail[0].ok], expected);
    assert.deepEqual(result.sliderTail[0].state.shared, { n: last, pressed: 0 });
  }
});

test("a keyed reusable range cannot be confused with another instance after a reorder", async t => {
  const f = await fixture(t, { drafts: numericDrafts(`
    function RowSlider({id}) { return <Slider label={id} value={n} onChange={v=>id==="A"?setN(v):setPressed(v)}/>; }
    return <Stack>{(n>50?["B","A"]:["A","B"]).map(id=><RowSlider key={id} id={id}/>)}</Stack>;
  `) });
  const edits = [f.drag(80), f.drag(30)];
  f.release.resolve();
  assert.deepEqual(await Promise.all(edits), ["accepted", "rejected"]);
  assert.deepEqual(f.state(), { n: 80, pressed: 0 });
});

test("a replacement source invalidates the entire outstanding batch and waiting samples", async t => {
  const f = await fixture(t);
  const updates = [21, 40, 90].map(value => f.drag(value));
  await f.first.promise;
  updates.push(f.drag(44));
  const replaced = Promise.withResolvers<void>();
  const done = f.session.subscribe(() => {
    if (f.session.getBlockView(1).sourceRevision === 2) replaced.resolve();
  });
  f.session.sync([{ ...blocks[0]!, code: code.replace('label="Amount"', 'label="Replacement"') }, blocks[1]!], env);
  f.release.resolve();
  assert.deepEqual(await Promise.all(updates), ["stale", "stale", "stale", "stale"]);
  await replaced.promise;
  done();
  assert.deepEqual(f.state(), { log: [], peak: 20 });
  assert.equal(f.session.isStageBlocked(), false, "stale inputs cannot reject a replacement projection");
  assert.equal(f.sends.length, 1);
  assert.equal(await f.drag(100), "stale");
  assert.equal(await f.session.dispatch({ blockIndex: 0, callbackId: "cb_0", payload: 31 }, 2), "accepted");
  assert.deepEqual(f.state(), { log: [31], peak: 31 });
  assert.equal(f.session.isStageBlocked(), false);
});

test("a late slider receipt cannot enable the old draft or permanently block a new source without a slider", async t => {
  const f = await fixture(t);
  const updates = [26, 42].map(value => f.drag(value));
  await f.first.promise;
  const ready = Promise.withResolvers<void>();
  const staleStages: boolean[] = [];
  const unsubscribe = f.session.subscribe(() => {
    if (f.session.getBlockView(0).sourceRevision === 2) ready.resolve();
    else staleStages.push(f.session.isStageBlocked());
  });
  f.session.sync([{ blockIndex: 0, closed: true, code: 'return <Button label="Ready" stageDraft="New draft"/>;' }], env);
  f.release.resolve();
  assert.deepEqual(await Promise.all(updates), ["stale", "stale"]);
  await ready.promise;
  unsubscribe();
  assert.ok(staleStages.length && staleStages.every(Boolean), "stage stays disabled until the new tree is actually accepted");
  assert.equal(f.session.getBlockView(0).tree?.props.stageDraft, "New draft");
  assert.equal(f.session.isStageBlocked(), false);
});

test("a missing batch reply rejects every sample without replay; the next edit uses the last accepted state", async t => {
  const f = await fixture(t, { dropFirstTail: true });
  const updates = [80, 30, 60].map(value => f.drag(value));
  f.release.resolve();
  assert.deepEqual(await Promise.all(updates), ["rejected", "rejected", "rejected"]);
  assert.equal(f.sends.length, 1);
  assert.deepEqual(f.state(), { log: [], peak: 20 });
  assert.ok(f.session.isStageBlocked());
  assert.equal(await f.drag(26), "accepted");
  assert.deepEqual(f.state(), { log: [26], peak: 26 });
  assert.equal(f.session.isStageBlocked(), false);
});

test("a synchronous subscriber adding input cannot overtake the edit that triggered it", async t => {
  const f = await fixture(t);
  const nested = Promise.withResolvers<string>();
  const unsubscribe = f.session.subscribe(() => {
    unsubscribe();
    void f.drag(24).then(nested.resolve);
  });
  const start = f.drag(73);
  f.release.resolve();
  assert.deepEqual(await Promise.all([start, nested.promise]), ["accepted", "accepted"]);
  assert.deepEqual(f.state(), { log: [73, 24], peak: 73 });
});

test("disposal invalidates a delayed worker reply without publishing intermediate results", async t => {
  const f = await fixture(t);
  const updates = [30, 90, 50].map(value => f.drag(value));
  await f.first.promise;
  f.session.dispose();
  f.release.resolve();
  assert.deepEqual(await Promise.all(updates), ["stale", "stale", "stale"]);
  assert.deepEqual(f.state(), { log: [], peak: 20 });
  assert.equal(f.sends.length, 1);
});

test("malformed or excessive slider batches never enter QuickJS", async () => {
  let loads = 0;
  for (const sliderTail of [[], [1, 2, 3, 4, 5, 6], [Infinity], [NaN], ["3"], null, {}]) {
    const result = await handleInteractiveUiWorkerMessage({
      id: 1, kind: "interactive-ui-eval", sliderTail,
      request: { blocks: [], env, action: { blockIndex: 0, callbackId: "cb_0", payload: 20 } },
    }, async () => { loads++; return engine; });
    assert.equal(result, undefined);
  }
  assert.equal(loads, 0);
});
