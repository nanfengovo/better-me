/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { Window } from "happy-dom";
import type { AdaptiveBlock } from "@better-me/agent-contracts";
import type { ChatMessage } from "../src/services/agent-client";
import type { CompanionVoiceController } from "../src/components/AgentVoiceInput";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});
const dom = new Window({ url: "https://voice-chat.invalid/" });
const React = await import("react");
function property(target: object, name: string, value: unknown) {
  Object.defineProperty(target, name, { value, configurable: true, writable: true });
}
for (const [name, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
  Element: dom.Element, Node: dom.Node, Event: dom.Event, React, IS_REACT_ACT_ENVIRONMENT: true,
})) property(globalThis, name, value);
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { activatePrincipal } = await import("../src/lib/identity");
const { AgentVoiceTray, useCompanionVoiceInput } = await import("../src/components/AgentVoiceInput");
const { useAgentSpeech, useSessionAutoSpeech } = await import("../src/components/AgentSpeechControl");

const principal = {id:"11111111-1111-4111-8111-111111111111", username:"speaker", displayName:"Speaker"};
const prompt = (id: string, adaptive: AdaptiveBlock[], content = "Fallback text"): ChatMessage => ({
  id, role: "assistant", content, adaptive,
  meta: {provider:"ollama", providerLabel:"Local", model:"fixture", source:"agent-host", status:"ready",
    taskId:"ct_" + "b".repeat(32), observedAt:"2026-12-26T00:00:00Z", completeness:"complete"},
});

// These tests observe TTS selection, lifecycle and failure boundaries. The real
// recognizer is exercised separately by scripts/voice-chat-smoke.mjs.
async function mount(t: TestContext) {
  activatePrincipal(principal);
  const utterances: SpeechSynthesisUtterance[] = [];
  const media = t.mock.fn(() => { throw new Error("Unexpected microphone"); });
  const send = t.mock.fn(async () => true);
  const cancel = t.mock.fn();
  property(dom.navigator, "mediaDevices", {getUserMedia:media});
  property(dom, "isSecureContext", false);
  property(dom, "speechSynthesis", {
    getVoices: () => [
      {lang:"en-US",localService:false,default:true}, {lang:"en-US",localService:true},
      {lang:"fr-FR",localService:true}, {lang:"zh-CN",localService:true},
    ],
    speak(utterance: SpeechSynthesisUtterance) {
      utterances.push(utterance);
      utterance.onstart?.call(utterance, {} as SpeechSynthesisEvent);
    }, cancel,
  });
  property(dom, "SpeechSynthesisUtterance", class {constructor(readonly text:string){}});
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  let controls: CompanionVoiceController;
  let auto: ReturnType<typeof useSessionAutoSpeech>;
  function Session({scope,messages}:{scope:string;messages:ChatMessage[]}) {
    const speech = useAgentSpeech(scope,true);
    auto = useSessionAutoSpeech(messages,speech,true,scope);
    controls = useCompanionVoiceInput({active:true,scope,speech,autoSpeech:auto,
      disabled:false,onInsert:()=>{},canSend:true,onSend:send});
    return <AgentVoiceTray voice={controls} t={zh=>zh} disabled={false}/>;
  }
  const render = (messages:ChatMessage[], scope="one") => act(async () => {
    root.render(<Session scope={scope} messages={messages}/>);
  });
  const start = async () => {
    await act(async () => controls.toggle());
    await act(async () => controls.startConversation());
    assert.ok(controls.conversation);
  };
  const drain = () => act(async () => {
    for (const u of utterances) u.onend?.call(u, {} as SpeechSynthesisEvent);
  });
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
    activatePrincipal(undefined);
  });
  await render([]);
  return {render,start,drain,host,utterances,cancel,media,send,voice:()=>controls,auto:()=>auto};
}

test("voice mode prefers each speech block's declared local language, skips history, and preserves the ordinary toggle", async t => {
  const f = await mount(t);
  const history = prompt("saved",[{type:"speech",lang:"en-US",text:"Old reply"}]);
  await f.render([history]);
  await act(async () => f.auto().toggle());
  await f.start();
  assert.equal(f.utterances.length,0);
  const reply = prompt("live",[
    {type:"text",text:"Skip the commentary"},
    {type:"speech",text:"Bonjour",lang:"fr-FR"},
    {type:"speech",text:"How are you?",lang:"en-US"},
    {type:"goal",title:"Plan",objective:"Do not read",next:"Step",target:3},
  ]);
  await f.render([history,reply]);
  await f.drain();
  assert.deepEqual(f.utterances.map(u=>[u.text,u.lang,u.voice?.localService]),[
    ["Bonjour","fr-FR",true],["How are you?","en-US",true],
  ]);
  await act(async () => f.voice().close());
  assert.equal(f.auto().enabled,true);
  await f.render([history,reply,{...reply,id:"ordinary"}]);
  assert.equal(f.utterances.at(-1)?.text,"Fallback text");
});

test("a tools-only reply speaks visible prompts without answer keys, draft text, app source or numeric settings", async t => {
  const f = await mount(t);
  await f.start();
  const blocks: AdaptiveBlock[] = [
    {type:"choice",question:"Which option?",options:["Secret A","Secret B"],answer:"Secret A",explanation:"Secret explanation"},
    {type:"draft",label:"Write here",hint:"Secret draft"},
    {type:"calculator",title:"Budget",expression:"price",inputs:[{name:"price",label:"Secret amount",value:12345}],unit:"Secret unit"},
    {type:"app",title:"Counter",source:"Secret application"},
    {type:"checklist",title:"Prepare",items:["Listen","Repeat","Review","Secret extra"]},
    {type:"goal",title:"Daily reading",objective:"Secret objective",next:"Read a page",target:99},
  ];
  const replies: ChatMessage[] = [];
  for (const [i,block] of blocks.entries()) {
    replies.push(prompt(String(i),[block],""));
    await f.render([...replies]);
    await f.drain();
  }
  const text = f.utterances.map(u=>u.text).join(" ");
  for (const phrase of ["Which option?","Write here","Budget","Counter","Listen","Read a page"]) assert.ok(text.includes(phrase));
  assert.doesNotMatch(text,/Secret|12345|99/u);
  await f.render([...replies,prompt("text",[{type:"text",text:"Just this"},...blocks.slice(0,1)])]);
  assert.equal(f.utterances.at(-1)?.text,"Just this");
});

test("conversation, owner and tab boundaries stop playback and cannot submit a stale transcript", async t => {
  const f = await mount(t);
  await f.start();
  const a = prompt("live",[{type:"speech",text:"One",lang:"en-US"}]);
  await f.render([a]);
  assert.equal(f.utterances.length,1);
  await f.render([{...a,id:"restored"}],"two");
  assert.ok(f.cancel.mock.callCount());
  assert.equal(f.voice().open,false);
  assert.equal(f.auto().enabled,false);
  assert.equal(f.utterances.length,1);
  await f.start();
  const obsolete = f.voice();
  await act(async () => activatePrincipal({...principal,id:"22222222-2222-4222-8222-222222222222"}));
  assert.equal(f.voice().open,false);
  await act(async () => obsolete.send());
  await f.start();
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  assert.equal(f.voice().open,false);
  assert.equal(f.auto().enabled,false);
  assert.equal(f.send.mock.callCount(),0);
  assert.equal(f.media.mock.callCount(),0);
});

test("preparing a model in an unsupported environment never opens the mic or triggers a remote fallback", async t => {
  const f = await mount(t);
  await act(async () => f.voice().toggle());
  await act(async () => f.voice().changeLanguage("en-US"));
  await act(async () => f.voice().startConversation());
  assert.equal(f.voice().state.phase,"error");
  assert.match(f.host.textContent ?? "",/pack-english-speech.py --download/);
  await act(async () => f.voice().press());
  assert.equal(f.media.mock.callCount(),0);
  assert.equal(f.send.mock.callCount(),0);
  await act(async () => f.voice().close());
  assert.equal(f.auto().enabled,false);
});
