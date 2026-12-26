/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { applyReplyInteractionPatch, emptyReplyInteractionSnapshot, ReplyInteractionSnapshotSchema } from "@better-me/agent-contracts";
import { observeTaskAgUi } from "../src/services/task-ag-ui-events";

const dom = new Window({ url: "https://presentation-fixture.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Event: dom.Event, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createRoot } = await import("react-dom/client");
const { useReplyBlockStates, useReplyBlockState, loadReplyBlockStates, saveReplyBlockState, clearReplyBlockStateMemoryForTests } = await import("../src/lib/reply-block-state");
const { activatePrincipal } = await import("../src/lib/identity");

test("local presentation patches reject stale or duplicate sequences and cannot overwrite a user-edited state", () => {
  const initial = emptyReplyInteractionSnapshot();
  const patch = { blockId: "reply:structured:0:v1_0", documentRevision: 1, source: "presentation" as const, expectedSequence: 0, patch: { inputs: { n: 3 } } };
  const seeded = applyReplyInteractionPatch(initial, patch);
  assert.equal(seeded.sequence, 1);
  assert.equal(applyReplyInteractionPatch(seeded, patch), seeded);
  const user = applyReplyInteractionPatch(seeded, { ...patch, source: "user", expectedSequence: 1, patch: { inputs: { n: 8 } } });
  assert.equal(applyReplyInteractionPatch(user, { ...patch, expectedSequence: 2 }), user);
  const newer = applyReplyInteractionPatch(user, { ...patch, documentRevision: 2, expectedSequence: 2 });
  assert.deepEqual(newer.entries[patch.blockId]?.state.inputs, { n: 3 });
  assert.equal(applyReplyInteractionPatch(newer, { ...patch, expectedSequence: 3, source: "user" }), newer);
  assert.ok(ReplyInteractionSnapshotSchema.safeParse(newer).success);
});

test("two real React consumers share local changes, reload and owner/scope changes remain isolated", async () => {
  const principalA = { id: "11111111-1111-4111-8111-111111111111", username: "a", displayName: "A" };
  const principalB = { id: "22222222-2222-4222-8222-222222222222", username: "b", displayName: "B" };
  const blockId = "fixture:structured:0:v1_0";
  const el = dom.document.createElement("div");
  dom.document.body.append(el);
  const root = createRoot(el as unknown as HTMLElement);
  let write: (n: number) => void = () => undefined;
  function Slider({ scope }: { scope: string }) {
    const [state, update] = useReplyBlockState(scope, blockId);
    write = n => update({ inputs: { n } });
    return <span id="slider">{state.inputs?.n ?? 2}</span>;
  }
  function Readout({ scope, owner }: { scope: string; owner?: string }) {
    const states = useReplyBlockStates(scope, owner);
    return <span id="readout">{states.blocks[blockId]?.inputs?.n ?? 2}</span>;
  }
  const mount = (scope: string) => <><Slider scope={scope}/><Readout scope={scope}/></>;
  const verify = (value: number) => assert.equal(el.textContent, String(value) + String(value));
  try {
    await React.act(async () => { activatePrincipal(principalA); root.render(mount("session:一")); });
    verify(2);
    await React.act(async () => write(9));
    verify(9);
    const oldOwnerWrite = write;
    await React.act(async () => activatePrincipal(principalB));
    verify(2);
    await React.act(async () => oldOwnerWrite(12));
    verify(2);
    await React.act(async () => write(7));
    verify(7);
    await React.act(async () => { activatePrincipal(principalA); root.render(mount("session:_")); });
    verify(2);
    const oldScopeWrite = write;
    await React.act(async () => root.render(mount("session:一")));
    verify(9);
    await React.act(async () => oldScopeWrite(55));
    assert.equal(loadReplyBlockStates("session:_").blocks[blockId], undefined);
    clearReplyBlockStateMemoryForTests();
    assert.equal(loadReplyBlockStates("session:一").blocks[blockId]?.inputs?.n, 9);
    assert.equal(loadReplyBlockStates("session:一", principalB.id).blocks[blockId]?.inputs?.n, 7);
    await React.act(async () => saveReplyBlockState("session:一", blockId, { inputs: { n: 15 } }, principalA.id));
    verify(15);
    await React.act(async () => root.render(<Readout scope="session:一" owner={principalA.id}/>));
    assert.equal(el.textContent, "15");
    await React.act(async () => activatePrincipal(undefined));
    assert.equal(el.textContent, "2", "explicit previous owner is hidden after logout");
  } finally {
    await React.act(async () => { root.unmount(); activatePrincipal(undefined); });
    el.remove();
    dom.localStorage.clear();
    clearReplyBlockStateMemoryForTests();
  }
});

test("observer drops stale state/dedupes identical frames while preserving phone counters", async () => {
  const base = { taskId: "one", status: "running", revision: 3, cursor: 4, action: null, usage: { modelCalls: 1, toolCalls: 0, activeMs: 0 } };
  const current = { ...base, status: "awaiting_answer", revision: 4, cursor: 5, presentation: { version: 1, phase: "committed", replyId: "ready", documentRevision: 1, sequence: 5, blockCount: 1 } };
  const states = [base, current, base, current, { ...current, phoneCollection: { scanned: 1, matched: 0, reviewable: 0 } }];
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    for (const snapshot of states) controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ type: "STATE_SNAPSHOT", snapshot }) + "\n\n"));
    controller.close();
  } });
  const seen: number[] = [];
  await observeTaskAgUi(stream, "one", () => undefined, async state => { seen.push(state.revision); });
  assert.deepEqual(seen, [3, 4, 4]);
});

test("legacy preferences migrate only for an authenticated owner and a verified canonical Host block", async () => {
  const principal = { id: "33333333-3333-4333-8333-333333333333", username: "test", displayName: "test" };
  const block = "msg_0123456789abcdef0123456789ab:structured:0:v1_0";
  const legacyKey = "betterme.replyBlocks.v1:" + principal.id + ":canonical";
  dom.localStorage.setItem(legacyKey, JSON.stringify({ version: "1.0", blocks: { [block]: { inputs: { n: 6 } }, "not-host": { inputs: { n: 99 } } } }));
  const el = dom.document.createElement("div"); dom.document.body.append(el);
  const root = createRoot(el as unknown as HTMLElement);
  function State({ id, enabled = true }: { id: string; enabled?: boolean }) {
    const [state] = useReplyBlockState("canonical", id, enabled);
    return <span>{state.inputs?.n ?? 2}</span>;
  }
  try {
    await React.act(async () => { activatePrincipal(principal); root.render(<State id={block} enabled={false}/>); });
    assert.equal(el.textContent, "2");
    await React.act(async () => root.render(<State id={block}/>));
    assert.equal(el.textContent, "6");
    assert.equal(loadReplyBlockStates("canonical").blocks[block]?.inputs?.n, 6);
    await React.act(async () => root.render(<State id="not-host"/>));
    assert.equal(el.textContent, "2");
    assert.equal(loadReplyBlockStates("canonical").blocks["not-host"], undefined);
  } finally {
    await React.act(async () => { root.unmount(); activatePrincipal(undefined); });
    el.remove(); dom.localStorage.clear(); clearReplyBlockStateMemoryForTests();
  }
});

test("committed presentation identities bind exact ordered content, task and revision, and never include raw block data",async()=>{
  const {committedReplyManifest,matchesCommittedReplyManifest,ReplyPresentationReceiptSchema}=await import("@better-me/agent-contracts");
  const reply={id:"durable",role:"assistant",content:"Private synthetic prose",blocks:[{kind:"calculator" as const,title:"Synthetic test",inputs:[{id:"x",label:"X",min:0,max:10,defaultValue:2}],outputs:[{label:"Y",formula:"x*2"}]}]};
  const manifest=committedReplyManifest("task-a",2,reply);
  const receipt=ReplyPresentationReceiptSchema.parse({version:1,phase:"committed",replyId:reply.id,documentRevision:2,sequence:7,blockCount:1,manifest});
  assert.ok(matchesCommittedReplyManifest(receipt,"task-a",2,reply));
  assert.equal(matchesCommittedReplyManifest(receipt,"task-b",2,reply),false);
  assert.equal(matchesCommittedReplyManifest(receipt,"task-a",3,reply),false);
  assert.equal(matchesCommittedReplyManifest(receipt,"task-a",2,{...reply,blocks:[{...reply.blocks[0]!,title:"changed"}]}),false);
  assert.equal(matchesCommittedReplyManifest(receipt,"task-a",2,{...reply,content:"changed"}),false);
  assert.equal(matchesCommittedReplyManifest({...receipt,manifest:undefined},"task-a",2,reply),false);
  assert.doesNotMatch(JSON.stringify(receipt),/Private synthetic|Synthetic test|x\*2/);
  assert.equal(ReplyPresentationReceiptSchema.safeParse({...receipt,manifest:{...manifest,blocks:[{...manifest.blocks[0]!,index:1}]}}).success,false);
  const base={taskId:"task-a",status:"awaiting_answer",revision:4,cursor:7,action:null,usage:{modelCalls:1,toolCalls:0,activeMs:0}};
  const changed=committedReplyManifest("task-a",2,{...reply,content:"different"});
  const stream=new ReadableStream<Uint8Array>({start(controller){
    for(const presentation of [receipt,{...receipt,manifest:changed}]) controller.enqueue(new TextEncoder().encode("data: "+JSON.stringify({type:"STATE_SNAPSHOT",snapshot:{...base,presentation}})+"\n\n"));
    controller.close();
  }});
  const seen:string[]=[];
  await assert.rejects(()=>observeTaskAgUi(stream,"task-a",()=>undefined,async state=>{seen.push(state.presentation!.manifest!.documentDigest);}),/ag_ui_conflicting_presentation_receipt/);
  assert.deepEqual(seen,[manifest.documentDigest]);
});
