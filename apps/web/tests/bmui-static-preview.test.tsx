/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createHash } from "node:crypto";
import test from "node:test";
import { Window } from "happy-dom";
import { AgentExecutionEventSchema,BmuiAuthorStream,BMUI_GRAMMAR_VERSION,BMUI_CATALOG_VERSION,bmuiStaticProjectionDigest,type AgentExecutionEvent,type ProgramUiOutput,type TaskAgUiProjection } from "@better-me/agent-contracts";

registerHooks({load(url,context,nextLoad){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:nextLoad(url,context);}});
const dom=new Window({url:"https://bmui-fixture.invalid"});
const React=await import("react");
for(const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,Event:dom.Event,React,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const {createRoot}=await import("react-dom/client");
const {activatePrincipal,identityGenerationSnapshot}=await import("../src/lib/identity");
const {streamTaskExecutionEvents}=await import("../src/services/acp-client");
const {createInitialExecutionState,applyExecutionEvent}=await import("../src/components/agent-visualizer/execution-state");
const {LiveStreamingReplyPreview}=await import("../src/components/agent-workspace/LiveStreamingReplyPreview");

const owner={id:"11111111-1111-4111-8111-111111111111",username:"fixture",displayName:"Fixture"};
const ownerB={...owner,id:"22222222-2222-4222-8222-222222222222"};
const scope={taskId:"fixture-task",turnRevision:3,ownerId:owner.id,rootScopeKey:"fixture-conversation"};
const uuid=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
function authored(value:string):ProgramUiOutput{
 const parser=new BmuiAuthorStream({source:"model-presentation",grammarVersion:BMUI_GRAMMAR_VERSION,catalogVersion:BMUI_CATALOG_VERSION,responseId:"response",surfaceId:"surface"});
 const unit=parser.push('\x60\x60\x60bmui-view\n<Stack key="root"><Heading key="title" text="可交互前置结构"/><Grid key="metrics" columns={2}><Metric key="metric" label="结果" value="'+value+'"/><Text key="literal" text="<img src=x onerror=alert(1)>"/></Grid></Stack>\n\x60\x60\x60\n').at(-1);
 assert.equal(unit?.status,"sealed");assert.ok(unit?.projection);
 return unit.projection;
}
type StaticEvent=Extract<AgentExecutionEvent,{type:"bmui_static_preview"}>;
function event(seq:number,unitRevision:number,projection?:ProgramUiOutput,extra:Partial<StaticEvent>={}):StaticEvent{
 return AgentExecutionEventSchema.parse({type:"bmui_static_preview",seq,timestamp:new Date().toISOString(),taskId:scope.taskId,turnRevision:scope.turnRevision,
  attemptId:uuid(1),responseId:uuid(1),surfaceId:uuid(2),grammarVersion:BMUI_GRAMMAR_VERSION,catalogVersion:BMUI_CATALOG_VERSION,
  unitId:"unit-1",unitRevision,status:"preview",projectionDigest:createHash("sha256").update(JSON.stringify(projection??authored("metadata only"))).digest("hex"),projection,...extra}) as StaticEvent;
}
const lifecycle=(seq:number,type:"model_finished"|"phase"):AgentExecutionEvent=>type==="model_finished"
 ?{type,seq,taskId:scope.taskId,timestamp:new Date().toISOString(),ok:true}
 :{type,seq,taskId:scope.taskId,timestamp:new Date().toISOString(),phase:"thinking"};
const pause=()=>new Promise<void>(resolve=>setTimeout(resolve,0));

test("actual execution SSE parser → companion React static preview is opt-in, scoped, read-only and revoked on revisions, reconnect, terminal and identity change",async()=>{
 const mount=dom.document.createElement("div");dom.document.body.append(mount);
 const root=createRoot(mount as unknown as HTMLElement);
 let state={...createInitialExecutionState({taskId:scope.taskId,phase:"thinking"}),previewPrincipalId:owner.id,previewIdentityGeneration:""};
 let progress:TaskAgUiProjection={taskId:scope.taskId,status:"running",revision:3,cursor:0,action:null,usage:{modelCalls:0,toolCalls:0,activeMs:0}};
 let rootScope=scope.rootScopeKey;
 let received=0,requests=0;
 const closers:Array<()=>Promise<void>>=[];
 const render=()=>root.render(<><textarea aria-label="composer" defaultValue="draft"/><LiveStreamingReplyPreview variant="companion" state={state} progress={progress} scopeKey={rootScope} isDark={false} t={z=>z}/></>);
 const preview=()=>mount.querySelector('[data-testid="bmui-static-preview"]');
 const text=()=>preview()?.textContent??"";
 async function connect(enabled=true,boundScope=scope){
  let streamController!:ReadableStreamDefaultController<Uint8Array>;
  const stream=new ReadableStream<Uint8Array>({start(controller){streamController=controller;}});
  const abort=new AbortController();
  let connected=false;
  const done=streamTaskExecutionEvents(scope.taskId,e=>{received++;state=applyExecutionEvent(state,e) as typeof state;render();},{
   baseUrl:"https://bmui-fixture.invalid",signal:abort.signal,
   bmuiStaticPreview:enabled?boundScope:undefined,
   fetch:async (url,init)=>{
    requests++;
    assert.match(String(url),/fixture-task\/stream/);
    assert.equal(new Headers(init?.headers).get("X-BetterMe-Owner"),owner.id);
    connected=true;
    return new Response(stream,{headers:{"Content-Type":"text/event-stream"}});
   },
  });
  for(let i=0;i<10&&!connected;i++)await pause();
  assert.equal(connected,true);
  const write=async(raw:string,expectedDelivery?:boolean)=>{
   const prior=received;
   await React.act(async()=>{
    // Fragment even the JSON/SSE framing to exercise the actual decoder.
    const bytes=new TextEncoder().encode(raw);
    streamController.enqueue(bytes.slice(0,Math.floor(bytes.length/2)));
    streamController.enqueue(bytes.slice(Math.floor(bytes.length/2)));
    for(let i=0;i<10&&received===prior;i++)await pause();
   });
   if(expectedDelivery!==undefined)assert.equal(received>prior,expectedDelivery);
  };
  let closed=false;
  const close=async()=>{if(closed)return;closed=true;await React.act(async()=>{try{streamController.close();}catch{/* Already closed by decoder. */}abort.abort();await done;});};
  closers.push(close);
  return {write,send:(e:AgentExecutionEvent,delivery=true)=>write("event: execution\nid: "+e.seq+"\ndata: "+JSON.stringify(e)+"\n\n",delivery),close};
 }
 try{
  await React.act(async()=>{activatePrincipal(owner);state.previewIdentityGeneration=identityGenerationSnapshot();render();});
  const composer=mount.querySelector("textarea")!;
  composer.focus();composer.setSelectionRange(2,2);
  const disabled=await connect(false);
  await disabled.send(event(1,1,authored("disabled")),false);
  assert.equal(preview(),null);await disabled.close();

  // Fabricated/ordinary in-process event has no SSE authority association.
  const forged=event(1,1,authored("forged"));
  assert.equal(bmuiStaticProjectionDigest(forged.projection!),forged.projectionDigest,"browser digest agrees with Host's Node digest");
  assert.equal(applyExecutionEvent(state,forged),state);
  const first=await connect();
  await first.send(event(1,1,authored("1")));
  assert.match(text(),/结果1/);assert.match(text(),/<img src=x onerror=alert\(1\)>/);
  assert.equal(preview()?.querySelector("img,script,iframe,button,input,a"),null);
  assert.equal(dom.document.activeElement,composer);assert.equal(composer.selectionStart,2);assert.equal(composer.value,"draft");
  await React.act(async()=>{rootScope="other-scope";render();});assert.equal(preview(),null);
  await React.act(async()=>{rootScope=scope.rootScopeKey;render();});assert.match(text(),/结果1/);
  await first.send(event(2,2,authored("2")));assert.match(text(),/结果2/);
  await first.send(event(3,1,authored("old")));assert.doesNotMatch(text(),/old/);
  await first.send(event(4,3,authored("bad-digest"),{projectionDigest:"0".repeat(64)}));assert.equal(preview(),null);
  await first.send(event(5,4,authored("resurrect")));assert.equal(preview(),null);
  await first.send(event(6,1,authored("other-unit"),{unitId:"unit-2"}));assert.match(text(),/other-unit/);
  await first.send(event(7,2,undefined,{unitId:"unit-2",status:"revoked",projectionDigest:undefined,reason:"lease_invalid"}));assert.equal(preview(),null);
  const newer={attemptId:uuid(3),responseId:uuid(3),surfaceId:uuid(4)};
  await first.send(event(8,1,authored("new-attempt"),newer));assert.match(text(),/new-attempt/);
  await first.send(event(9,1,authored("old-attempt"),{unitId:"unit-3"}));assert.doesNotMatch(text(),/old-attempt/);
  await first.write("event: history_reset\ndata: {}\n\n",false);assert.equal(preview(),null);
  await first.close();

  const second=await connect();
  await second.send(event(10,1,authored("stale-reconnect"),newer));assert.equal(preview(),null);
  await second.send(event(11,2,authored("fresh-revision"),newer));assert.match(text(),/fresh-revision/);
  await second.send(event(12,3,authored("wrong-turn"),{...newer,turnRevision:4}),false);assert.doesNotMatch(text(),/wrong-turn/);
  await second.send(lifecycle(13,"model_finished"));assert.equal(preview(),null);
  await second.send(event(14,3,authored("model-finished-replay"),newer));assert.equal(preview(),null);
  await second.send(lifecycle(15,"phase"));
  const next={attemptId:uuid(5),responseId:uuid(5),surfaceId:uuid(6)};
  await second.send(event(16,1,authored("terminal-old"),next));assert.match(text(),/terminal-old/);
  await React.act(async()=>{progress={...progress,status:"completed",revision:4};render();});assert.equal(preview(),null);
  await React.act(async()=>{progress={...progress,status:"running"};render();});assert.equal(preview(),null);
  await second.close();

  // A new connection cannot render earlier units from a closed token; even
  // the same signed-in account logging out/in invalidates old authority.
  const third=await connect();
  await third.send(event(17,1,authored("terminal-reconnect"),{attemptId:uuid(7),responseId:uuid(7),surfaceId:uuid(8)}));
  assert.equal(preview(),null,"same terminal turn cannot revive through a newer connection");
  await third.close();
  await React.act(async()=>{
   state={...createInitialExecutionState({taskId:scope.taskId,phase:"thinking"}),previewPrincipalId:owner.id,previewIdentityGeneration:identityGenerationSnapshot()};
   progress={...progress,status:"running",revision:5};render();
  });
  const fourth=await connect(true,{...scope,turnRevision:5});
  await fourth.send(event(18,1,authored("account-A"),{turnRevision:5,attemptId:uuid(9),responseId:uuid(9),surfaceId:uuid(10)}));
  assert.match(text(),/account-A/);
  await React.act(async()=>activatePrincipal(ownerB));assert.equal(preview(),null);
  await React.act(async()=>activatePrincipal(owner));assert.equal(preview(),null);
  await fourth.close();
  assert.equal(requests,5,"only observation GETs; no action or model request");
  assert.equal(composer.value,"draft");
 }finally{for(const close of closers)await close();await React.act(async()=>{root.unmount();activatePrincipal(undefined);});mount.remove();}
});
