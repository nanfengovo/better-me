/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import type { ProgramUiSnapshot, ProgramUiBlock } from "@better-me/agent-contracts";

registerHooks({load(url,context,nextLoad){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:nextLoad(url,context);}});
const dom=new Window({url:"https://program-ui-fixture.invalid"});
const React=await import("react");
for(const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,Event:dom.Event,React,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const {createRoot}=await import("react-dom/client");
const {activatePrincipal}=await import("../src/lib/identity");
const {ProgramUiRenderer}=await import("../src/components/agent-workspace/ProgramUiRenderer");
const identity={artifactId:"fixture_artifact",revision:1,codeHash:"a".repeat(64)};
const receipt:ProgramUiBlock["receipt"]={...identity,runtime:"quickjs-ui-v1",status:"init_checked"};
const snapshot:ProgramUiSnapshot={
  ...identity,sequence:0,
  output:{state:{secret:"not rendered in output"},
    view:{root:"root",nodes:[
      {id:"root",kind:"stack",direction:"column",children:["text","grid","scene"]},
      {id:"text",kind:"text",text:"<img src=x onerror=alert(1)>",variant:"caption"},
      {id:"grid",kind:"grid",columns:3,children:["metric","run","slider"]},
      {id:"metric",kind:"metric",label:"Points",value:"3"},
      {id:"run",kind:"button",label:"Advance",tone:"accent"},
      {id:"slider",kind:"slider",label:"Amount",min:0,max:10,step:1,value:3},
      {id:"scene",kind:"scene",label:"Geometry"},
    ]},
    draw:[{sceneId:"scene",viewBox:[0,0,100,100],commands:[
      {id:"box",kind:"rect",x:10,y:5,width:50,height:25,fill:"#12ab34"},
      {id:"dot",kind:"circle",cx:50,cy:50,r:5,stroke:"#ffffff"},
      {id:"ray",kind:"line",x1:0,y1:0,x2:30,y2:30,stroke:"#afa"},
      {id:"tri",kind:"polygon",points:[[1,1],[10,1],[5,10]],fill:"none"},
      {id:"label",kind:"text",x:5,y:80,text:"Point"},
    ]}]}
};
test("verified IR renders only visible data and defaults to read-only; no source execution, remote content or automatic events",async()=>{
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  try{
    await React.act(async()=>root.render(<ProgramUiRenderer receipt={receipt} snapshot={snapshot} isDark={false}/>));
    assert.ok(el.querySelector('[data-program-validation="init-checked"]'));
    assert.match(el.textContent??"",/not connected|尚未连接|仅预览/);
    assert.match(el.textContent??"",/<img src=x onerror=alert\(1\)>/);
    assert.equal(el.querySelector("img,script,iframe,foreignObject"),null);
    assert.doesNotMatch(el.textContent??"",/not rendered in output/);
    assert.ok(el.querySelector("button")?.disabled);assert.ok(el.querySelector("input")?.disabled);
    assert.equal(el.querySelector('[data-program-shape="box"]')?.getAttribute("fill"),"#12ab34");
    assert.equal(el.querySelector('[data-program-shape="tri"]')?.getAttribute("points"),"1,1 10,1 5,10");
    assert.equal(el.querySelector('[data-program-grid]')?.getAttribute("data-columns"),"3");
  }finally{await React.act(async()=>root.unmount());el.remove();}
});

test("snapshot receipt identity and IR validation fail closed; event callback is user-triggered and stamped with the exact snapshot",async()=>{
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const owner={id:"11111111-1111-4111-8111-111111111111",username:"fixture",displayName:"Fixture"};
  const events:unknown[]=[];
  try{
    await React.act(async()=>activatePrincipal(owner));
    const render=(state:unknown=snapshot,proof:unknown=receipt)=>root.render(<ProgramUiRenderer receipt={proof} snapshot={state} isDark onEvent={e=>events.push(e)}/>);
    await React.act(async()=>render({...snapshot,codeHash:"b".repeat(64)}));
    assert.equal(el.querySelector("svg,input,button"),null);assert.match(el.textContent??"",/无法校验/);
    const unsafe=structuredClone(snapshot);(unsafe.output.draw[0]!.commands[0] as {fill?:string}).fill="url(https://invalid.example/image)";
    await React.act(async()=>render(unsafe));
    assert.equal(el.querySelector("svg,input,button"),null);
    await React.act(async()=>render());assert.equal(events.length,0);
    await React.act(async()=>el.querySelector("button")!.click());
    assert.deepEqual(events,[{...identity,expectedSequence:0,snapshot,event:{type:"press",target:"run"}}]);
    const next=structuredClone(snapshot);next.sequence=1;
    const metric=next.output.view.nodes.find(node=>node.id==="metric");if(metric?.kind==="metric")metric.value="4";
    await React.act(async()=>render(next));
    assert.equal(el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence"),"1");
    await React.act(async()=>render(snapshot));
    assert.equal(el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence"),"1","late snapshot must not rewind accepted state");
    assert.match(el.querySelector(".bm-program-metric")?.textContent??"",/4/);
    await React.act(async()=>el.querySelector("button")!.click());
    assert.deepEqual(events.at(-1),{...identity,expectedSequence:1,snapshot:next,event:{type:"press",target:"run"}});
    await React.act(async()=>activatePrincipal({...owner,id:"22222222-2222-4222-8222-222222222222"}));
    assert.equal(el.querySelector("button,input"),null);assert.equal(events.length,2);
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});

test("committed program block sends exact owner-bound events, waits for receipt, preserves local projection across remount and never sends source",async()=>{
  const {AgentMarkdownRenderer}=await import("../src/components/AgentMarkdownRenderer");
  const el=dom.document.createElement("div");dom.document.body.append(el);let root=createRoot(el as unknown as HTMLElement);
  const owner={id:"33333333-3333-4333-8333-333333333333",username:"fixture",displayName:"Fixture"};
  const block:ProgramUiBlock={kind:"program",title:"Generated interaction",artifact:{...identity,kind:"program",runtime:"quickjs-ui-v1",source:"SOURCE_MARKER_MUST_NOT_LEAVE",initialState:null,resources:[],capabilities:[]},snapshot,receipt};
  const next=structuredClone(snapshot);next.sequence=1;const metric=next.output.view.nodes.find(node=>node.id==="metric");if(metric?.kind==="metric")metric.value="4";
  const pending=Promise.withResolvers<Response>();const calls:Array<{url:string;body:Record<string,unknown>;owner:string|null}>=[];
  const previousFetch=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    calls.push({url:String(input),body:JSON.parse(String(init?.body)),owner:new Headers(init?.headers).get("X-BetterMe-Owner")});
    return pending.promise;
  };
  const render=(interactive=true,task=true)=><AgentMarkdownRenderer content="生成界面" replyBlocks={[block]} replyId="reply_program" scopeKey="fixture" programTaskId={task?"ct_fixture":undefined} programInteractive={interactive}/>;
  try{
    await React.act(async()=>{activatePrincipal(owner);root.render(render());});
    const button=()=>el.querySelector<HTMLButtonElement>('[data-program-node="run"] button')!;
    assert.ok(button()&&!button().disabled);assert.doesNotMatch(el.textContent??"",/SOURCE_MARKER_MUST_NOT_LEAVE/);
    await React.act(async()=>button().click());
    assert.equal(calls.length,1);assert.equal(calls[0]!.owner,owner.id);
    assert.match(calls[0]!.url,/\/tasks\/ct_fixture\/program-ui$/);
    assert.equal(calls[0]!.body.replyId,"reply_program");assert.equal(calls[0]!.body.blockIndex,0);
    assert.equal(calls[0]!.body.expectedSequence,0);assert.doesNotMatch(JSON.stringify(calls[0]!.body),/SOURCE_MARKER_MUST_NOT_LEAVE/);
    assert.ok(button().disabled);assert.match(el.querySelector(".bm-program-metric")?.textContent??"",/3/);
    await React.act(async()=>pending.resolve(Response.json({snapshot:next})));
    assert.equal(el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence"),"1");
    assert.match(el.querySelector(".bm-program-metric")?.textContent??"",/4/);
    await React.act(async()=>root.unmount());root=createRoot(el as unknown as HTMLElement);
    await React.act(async()=>root.render(render(false)));
    assert.match(el.querySelector(".bm-program-metric")?.textContent??"",/4/);assert.ok(button().disabled);
    assert.equal(calls.length,1,"remount is not a model or runtime call");
    await React.act(async()=>root.unmount());root=createRoot(el as unknown as HTMLElement);
    await React.act(async()=>{activatePrincipal({...owner,id:"44444444-4444-4444-8444-444444444444"});root.render(render(false));});
    assert.match(el.querySelector(".bm-program-metric")?.textContent??"",/3/,"different owner cannot restore another snapshot");
    await React.act(async()=>root.render(render(false,false)));
    assert.equal(el.querySelector("[data-program-validation]"),null);
    await React.act(async()=>root.render(<AgentMarkdownRenderer content={'```bm-ui\n'+JSON.stringify(block)+'\n```'} isDark={false}/>));
    assert.equal(el.querySelector("[data-program-validation]"),null,"legacy fence cannot manufacture a Host-bound program UI");
    assert.doesNotMatch(el.textContent??"",/SOURCE_MARKER_MUST_NOT_LEAVE/);
  }finally{pending.resolve(Response.json({snapshot:next}));await React.act(async()=>{root.unmount();activatePrincipal(undefined);});globalThis.fetch=previousFetch;dom.localStorage.clear();el.remove();}
});

test("program UI client rejects a wrong sequence or late owner receipt and issues no automatic retry",async()=>{
  const {runOwnedProgramUiEvent}=await import("../src/services/program-ui-client");
  const owner={id:"55555555-5555-4555-8555-555555555555",username:"fixture",displayName:"Fixture"};
  const binding={taskId:"ct_fixture",replyId:"reply_program",blockIndex:1};
  const request={...identity,expectedSequence:0,snapshot,event:{type:"press" as const,target:"run"},env:{logicalTimeMs:0,deltaMs:0,seed:1,viewport:{width:400,height:300,pixelRatio:1},theme:"light" as const}};
  let calls=0;
  try{
    activatePrincipal(owner);
    await assert.rejects(runOwnedProgramUiEvent(binding,request,{fetcher:async()=>{calls++;return Response.json({snapshot});}}),/序列不一致/);
    assert.equal(calls,1);
    const response=Promise.withResolvers<Response>();const started=Promise.withResolvers<void>();
    const sending=runOwnedProgramUiEvent(binding,request,{fetcher:async()=>{calls++;started.resolve();return response.promise;}});
    await started.promise;activatePrincipal({...owner,id:"66666666-6666-4666-8666-666666666666"});
    response.resolve(Response.json({snapshot:{...snapshot,sequence:1}}));
    await assert.rejects(sending,/身份已失效|身份/);
    assert.equal(calls,2,"unknown response is never replayed");
  }finally{activatePrincipal(undefined);}
});

test("unmount aborts the exact owner event and a late response cannot persist state or trigger a second request",async()=>{
  const {AgentMarkdownRenderer}=await import("../src/components/AgentMarkdownRenderer");
  const el=dom.document.createElement("div");dom.document.body.append(el);let root=createRoot(el as unknown as HTMLElement);
  const owner={id:"77777777-7777-4777-8777-777777777777",username:"fixture",displayName:"Fixture"};
  const block:ProgramUiBlock={kind:"program",title:"Pending response",artifact:{...identity,kind:"program",runtime:"quickjs-ui-v1",source:"pure source placeholder",initialState:null,resources:[],capabilities:[]},snapshot,receipt};
  const response=Promise.withResolvers<Response>();let calls=0,signal:AbortSignal|undefined;
  const previousFetch=globalThis.fetch;
  globalThis.fetch=async(_input,init)=>{calls++;signal=init?.signal??undefined;return response.promise;};
  const render=()=>root.render(<AgentMarkdownRenderer content="Pending" replyBlocks={[block]} replyId="reply_pending" programTaskId="ct_pending" programInteractive/>);
  try{
    await React.act(async()=>{activatePrincipal(owner);render();});
    const button=el.querySelector<HTMLButtonElement>('[data-program-node="run"] button')!;
    await React.act(async()=>{button.click();button.click();});
    assert.equal(calls,1);assert.ok(signal&&!signal.aborted);
    await React.act(async()=>root.unmount());assert.ok(signal.aborted,"unmount cancels pending owner-bound HTTP event");
    await React.act(async()=>response.resolve(Response.json({snapshot:{...snapshot,sequence:1}})));
    root=createRoot(el as unknown as HTMLElement);
    await React.act(async()=>render());
    assert.equal(el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence"),"0");
    assert.equal(calls,1);
  }finally{response.resolve(Response.json({snapshot}));await React.act(async()=>{root.unmount();activatePrincipal(undefined);});globalThis.fetch=previousFetch;dom.localStorage.clear();el.remove();}
});

test("program scene has nonshrinking flow, explicit bounded viewport height, and no unadvertised pointer affordance",async()=>{
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const owner={id:"88888888-8888-4888-8888-888888888888",username:"fixture",displayName:"Fixture"};
  const events:unknown[]=[];
  try{
    await React.act(async()=>{activatePrincipal(owner);root.render(<ProgramUiRenderer receipt={receipt} snapshot={snapshot} onEvent={e=>events.push(e)}/>);});
    const figure=el.querySelector(".bm-program-scene")!,svg=figure.querySelector("svg")!;
    assert.match(figure.getAttribute("style")??"",/--program-scene-ratio:\s*1/);
    assert.equal(svg.getAttribute("tabindex"),null,"scene without declared pointer event is a static graphic");
    assert.equal(svg.getAttribute("role"),"img");
    assert.doesNotMatch(figure.textContent??"",/点击或方向键/);
    assert.equal(events.length,0);
    const css=readFileSync(new URL("../src/components/agent-workspace/program-ui.css",import.meta.url),"utf8");
    assert.match(css,/\.bm-program-column\s*\{[^}]*display:\s*block/);
    assert.match(css,/\.bm-program-column\s*>\s*\.bm-program-node\s*\+\s*\.bm-program-node/);
    assert.match(css,/\.bm-program-scene\s*\{[^}]*container-type:\s*inline-size/);
    assert.match(css,/\.bm-program-vector\s*\{[^}]*height:\s*clamp\(/);
    await React.act(async()=>root.render(<ProgramUiRenderer receipt={receipt} snapshot={snapshot} onEvent={e=>events.push(e)} pending interactiveDisabled/>));
    assert.equal(el.querySelector("[data-program-validation]")?.getAttribute("data-program-connection"),"pending");
    assert.match(el.querySelector(".bm-program-receipt")?.textContent??"",/等待 Host 交互回执/);
    assert.doesNotMatch(el.querySelector(".bm-program-receipt")?.textContent??"",/尚未连接/);
    assert.ok(el.querySelector("button")?.disabled);
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});


test("accepted curved geometry renders numeric SVG attributes and malformed path projection fails closed",async()=>{
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const curved=structuredClone(snapshot);
  curved.output.draw[0]!.commands.push({id:"wave",kind:"path",segments:[["M",1,2],["Q",3,4,5,6],["C",7,8,9,10,11,12],["Z"]],stroke:"#abc",strokeWidth:3},
    {id:"rounded",kind:"rect",x:0,y:0,width:30,height:20,cornerRadius:4});
  try{
    await React.act(async()=>root.render(<ProgramUiRenderer receipt={receipt} snapshot={curved}/>));
    const path=el.querySelector('[data-program-shape="wave"]');const rectangle=el.querySelector('[data-program-shape="rounded"]');
    assert.equal(path?.tagName.toLowerCase(),"path");assert.equal(path?.getAttribute("d"),"M 1 2 Q 3 4 5 6 C 7 8 9 10 11 12 Z");
    assert.equal(path?.getAttribute("stroke-width"),"3");assert.equal(rectangle?.getAttribute("rx"),"4");
    assert.equal(el.querySelector("img,script,iframe,foreignObject"),null);
    const bad=structuredClone(curved) as unknown as {output:{draw:{commands:{id:string;segments?:unknown}[]}[]}};
    bad.output.draw[0]!.commands.find(shape=>shape.id==="wave")!.segments=[["M",0,0],["L","injection",1]];
    await React.act(async()=>root.render(<ProgramUiRenderer receipt={receipt} snapshot={bad}/>));
    assert.equal(el.querySelector("svg,button,input"),null);
  }finally{await React.act(async()=>root.unmount());el.remove();}
});

test("preview client reads metadata then exact authenticated artifact; refuses stale owner, attempt or code",async()=>{
  const {readOwnedProgramUiPreview}=await import("../src/services/program-ui-client");
  const {programUiArtifactDigest}=await import("@better-me/agent-contracts");
  const owner={id:"99999999-9999-4999-8999-999999999999",username:"fixture",displayName:"Fixture"};
  const key={taskId:"ct_"+"9".repeat(32),turn:1,attemptId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",blockIndex:0,candidateDigest:"c".repeat(64)};
  const base={artifactId:`program:${key.taskId}:1:0`,revision:1};
  const draft={kind:"program" as const,runtime:"quickjs-ui-v1" as const,source:"({state})=>state",initialState:null,resources:[] as [],capabilities:[] as [],modelDraftDigest:key.candidateDigest};
  const codeHash=programUiArtifactDigest(draft,base),id={...key,codeHash};
  const block:ProgramUiBlock={kind:"program",artifact:{...draft,...base,codeHash},snapshot:{...snapshot,...base,codeHash},receipt:{...receipt,...base,codeHash,interactionChecked:true,testedEvents:1,changedEvents:1}};
  let calls=0,current=true;
  const assertCurrent=()=>{if(!current)throw Error("superseded");};
  const good:typeof fetch=async(input,init)=>{
    const url=new URL(String(input));calls++;
    assert.equal(init?.method,"GET");assert.equal(init?.cache,"no-store");
    assert.equal(new Headers(init?.headers).get("X-BetterMe-Owner"),owner.id);
    assert.equal(url.searchParams.get("candidateDigest"),key.candidateDigest);
    if(calls===1){assert.equal(url.searchParams.get("codeHash"),null);return Response.json({identity:id});}
    assert.equal(url.searchParams.get("codeHash"),codeHash);return Response.json({identity:id,block});
  };
  try{
    activatePrincipal(owner);
    assert.deepEqual(await readOwnedProgramUiPreview(key,{assertCurrent,fetcher:good}),{identity:id,block});
    assert.equal(calls,2);
    calls=0;assert.equal(await readOwnedProgramUiPreview(key,{assertCurrent,fetcher:async()=>{calls++;return new Response(null,{status:404});}}),undefined);assert.equal(calls,1);
    calls=0;await assert.rejects(readOwnedProgramUiPreview(key,{assertCurrent,fetcher:async()=>{calls++;return Response.json({identity:{...id,blockIndex:1}});}}));assert.equal(calls,1);
    calls=0;await assert.rejects(readOwnedProgramUiPreview(key,{assertCurrent,fetcher:async()=>{calls++;return Response.json(calls===1?{identity:id}:{identity:id,block:{...block,artifact:{...block.artifact,source:"tampered"}}});}}));assert.equal(calls,2);
    calls=0;await assert.rejects(readOwnedProgramUiPreview(key,{assertCurrent,fetcher:async()=>{calls++;current=false;return Response.json({identity:id});}}),/superseded/);assert.equal(calls,1);
    current=true;calls=0;const cancel=new AbortController();await assert.rejects(readOwnedProgramUiPreview(key,{assertCurrent,signal:cancel.signal,fetcher:async()=>{calls++;cancel.abort();return Response.json({identity:id});}}));assert.equal(calls,1);
    calls=0;await assert.rejects(readOwnedProgramUiPreview(key,{assertCurrent,fetcher:async()=>{calls++;activatePrincipal({...owner,id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"});return Response.json({identity:id});}}),/身份/);assert.equal(calls,1);
  }finally{activatePrincipal(undefined);}
});

test("conversation preview controller transfers the local edit only from a fresh exact durable task read",async()=>{
  const {ProgramUiPreviewController}=await import("../src/services/program-ui-preview-controller");
  const {programUiArtifactDigest,FreeChatTaskSchema,FREE_CHAT_DEFAULT_BUDGET}=await import("@better-me/agent-contracts");
  const owner={id:"99999999-9999-4999-8999-999999999999",username:"fixture",displayName:"Fixture"};
  const scopeKey="preview-fixture",key={taskId:"ct_"+"e".repeat(32),turn:1,attemptId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",blockIndex:0,candidateDigest:"c".repeat(64)};
  const base={artifactId:`program:${key.taskId}:1:0`,revision:1};
  const draft={kind:"program" as const,runtime:"quickjs-ui-v1" as const,source:"({state})=>state",initialState:null,resources:[] as [],capabilities:[] as [],modelDraftDigest:key.candidateDigest};
  const codeHash=programUiArtifactDigest(draft,base),id={...key,codeHash};
  const block:ProgramUiBlock={kind:"program",artifact:{...draft,...base,codeHash},snapshot:{...snapshot,...base,codeHash},receipt:{...receipt,...base,codeHash,interactionChecked:true,testedEvents:1,changedEvents:1}};
  const user={id:"fixture-user",role:"user",content:"Synthetic task"};
  const reply={id:"fixture-reply",role:"assistant",content:"Synthetic answer",blocks:[block]};
  const now=new Date().toISOString();
  const done=FreeChatTaskSchema.parse({id:key.taskId,ownerId:owner.id,kind:"free_chat",workspaceKey:"companion:"+scopeKey,rootScopeKey:scopeKey,objective:user.content,status:"awaiting_answer",revision:3,createdAt:now,updatedAt:now,sourceFingerprint:"synthetic",turn:key.turn,events:[],budget:FREE_CHAT_DEFAULT_BUDGET,usage:{modelCalls:1,toolCalls:0,activeMs:1},runtimeBinding:{id:"synthetic",label:"fixture",location:"local"},reply,conversation:{messages:[user,reply]}});
  const env={logicalTimeMs:0,deltaMs:0,seed:1,viewport:{width:400,height:300,pixelRatio:1},theme:"light"};
  const output=structuredClone(block.snapshot.output);output.state={value:9};
  const slider=output.view.nodes.find(n=>n.id==="slider");if(slider?.kind==="slider")slider.value=9;
  let reads=0,calls=0,evaluations=0,closes=0,current=true,nextTask=done;
  activatePrincipal(owner);
  const controller=new ProgramUiPreviewController({scopeKey,assertCurrent:()=>{if(!current)throw Error("superseded");},
    fetcher:async(input)=>{calls++;return Response.json(new URL(String(input)).searchParams.has("codeHash")?{identity:id,block}:{identity:id});},
    readTask:async()=>{reads++;return nextTask;},
    createEvaluator:()=>({evaluate:async()=>{evaluations++;return output;},close:()=>{closes++;}})});
  try{
    assert.ok(await controller.load(key));assert.equal(calls,2);
    await controller.dispatch({type:"input",target:"slider",value:9},env,0);
    assert.deepEqual(controller.read().output.state,{value:9});
    assert.equal(dom.localStorage.length,0,"uncommitted state must not persist");
    nextTask={...done,rootScopeKey:"wrong-scope"};
    await assert.rejects(controller.promote(reply.id),/commit_mismatch/);
    nextTask={...done,status:"running"};
    await assert.rejects(controller.promote(reply.id),/commit_mismatch/);
    const altered=structuredClone(done);const changed=altered.reply!.blocks![0];
    if(changed?.kind==="program")changed.snapshot.output.state={value:88};
    altered.conversation.messages[1]=structuredClone(altered.reply!);
    nextTask=altered;
    await assert.rejects(controller.promote(reply.id),/commit_mismatch/);
    nextTask=done;
    const promoted=await controller.promote(reply.id);
    assert.equal(promoted.snapshot.sequence,1);assert.deepEqual(promoted.snapshot.output.state,{value:9});
    assert.equal(promoted.binding.replyId,reply.id);
    assert.equal(reads,4);assert.equal(evaluations,1);assert.equal(calls,2);
    await assert.rejects(controller.dispatch({type:"input",target:"slider",value:8},env,1),/not_ready/);
    assert.equal(dom.localStorage.length,0,"controller only returns exact authoritative promotion");
    current=false;assert.throws(()=>controller.read(),/superseded/);
  }finally{controller.close();activatePrincipal(undefined);}
  assert.equal(closes,1);
});

for(const scenario of ["commit","new-attempt","new-user","scope","owner","failed","cancelled","late-metadata","late-commit","commit-remount","existing-snapshot","local-reject","worker-failure"] as const)test("live chat program lifecycle: "+scenario, {timeout:15000},async t=>{
  const {Worker:NodeWorker}=await import("node:worker_threads");
  const {ActiveBridge}=await import("../src/components/agent-workspace/ProgramUiPreviewBridge");
  const {LiveStreamingReplyPreview}=await import("../src/components/agent-workspace/LiveStreamingReplyPreview");
  const {ProgramUiHostView}=await import("../src/components/agent-workspace/ProgramUiHostView");
  const {defaultFreeChatTaskClient}=await import("../src/services/free-chat-task-client");
  const {identityGenerationSnapshot}=await import("../src/lib/identity");
  const {programUiArtifactDigest,FreeChatTaskSchema,FREE_CHAT_DEFAULT_BUDGET,freeChatAgUiProjection}=await import("@better-me/agent-contracts");
  const {createInitialExecutionState}=await import("../src/components/agent-visualizer/execution-state");
  const owner={id:"99999999-9999-4999-8999-999999999999",username:"fixture",displayName:"Fixture"};
  const scopeKey="bridge-fixture",taskId="ct_"+"f".repeat(32),attemptId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",candidateDigest="d".repeat(64);
  const base={artifactId:`program:${taskId}:1:0`,revision:1};
  const source="({state,event})=>{"+(scenario==="worker-failure"?"if(event.type==='input')throw Error('fixture failure');":"")+"const value=event.type==='press'?state.value+1:state.value;return {state:{value},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['metric','run','slider']},{id:'metric',kind:'metric',label:'Points',value:String(value)},{id:'run',kind:'button',label:'Advance'},{id:'slider',kind:'slider',label:'Amount',min:0,max:10,step:1,value}]},draw:[]}}";
  const draft={kind:"program" as const,runtime:"quickjs-ui-v1" as const,source,initialState:{value:3},resources:[] as [],capabilities:[] as [],modelDraftDigest:candidateDigest};
  const codeHash=programUiArtifactDigest(draft,base),id={taskId,turn:1,attemptId,blockIndex:0,candidateDigest,codeHash};
  const block:ProgramUiBlock={kind:"program",artifact:{...draft,...base,codeHash},snapshot:{...base,codeHash,sequence:0,output:{state:{value:3},view:{root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:["metric","run","slider"]},{id:"metric",kind:"metric",label:"Points",value:"3"},{id:"run",kind:"button",label:"Advance"},{id:"slider",kind:"slider",label:"Amount",min:0,max:10,step:1,value:3}]},draw:[]}},receipt:{...receipt,...base,codeHash,interactionChecked:true,buttonChanged:true,testedEvents:1,changedEvents:1}};
  const user={id:"fixture-user",role:"user" as const,content:"Synthetic task"},reply={id:"fixture-reply",role:"assistant" as const,content:"Synthetic answer",blocks:[block]};
  const now=new Date().toISOString();
  const running=FreeChatTaskSchema.parse({id:taskId,ownerId:owner.id,kind:"free_chat",workspaceKey:"companion:"+scopeKey,rootScopeKey:scopeKey,objective:user.content,status:"running",revision:2,createdAt:now,updatedAt:now,sourceFingerprint:"synthetic",turn:1,events:[],budget:FREE_CHAT_DEFAULT_BUDGET,usage:{modelCalls:1,toolCalls:0,activeMs:1},runtimeBinding:{id:"synthetic",label:"fixture",location:"local"},conversation:{messages:[user]}});
  const done=FreeChatTaskSchema.parse({...running,revision:3,status:"awaiting_answer",reply,conversation:{messages:[user,reply]}});
  let current=running,taskReads=0,previewReads=0,workerCount=0,workerClosed=0;
  const metadataStarted=Promise.withResolvers<void>(),metadataRelease=Promise.withResolvers<void>();
  const commitStarted=Promise.withResolvers<void>(),commitRelease=Promise.withResolvers<void>();
  const fetchBefore=globalThis.fetch,workerBefore=globalThis.Worker;
  t.mock.method(defaultFreeChatTaskClient,"get",async()=>{
    taskReads++;
    if((scenario==="late-commit"||scenario==="commit-remount")&&current.status==="awaiting_answer"){commitStarted.resolve();await commitRelease.promise;}
    return current;
  });
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));assert.equal(init?.method,"GET");assert.match(url.pathname,/program-ui-preview$/);
    previewReads++;
    if(scenario==="late-metadata"&&previewReads===1){metadataStarted.resolve();await metadataRelease.promise;}
    return Response.json(url.searchParams.has("codeHash")?{identity:id,block}:{identity:id});
  };
  class FixtureWorker{
    private worker:InstanceType<typeof NodeWorker>;
    private handlers=new Map<unknown,(data:unknown)=>void>();
    constructor(){workerCount++;this.worker=new NodeWorker(new URL("../../agent-host/tests/fixtures/program-ui-local-worker.ts",import.meta.url),{execArgv:["--import","tsx"],env:{}});}
    postMessage(value:unknown){this.worker.postMessage(value);}
    addEventListener(type:string,handler:(e:unknown)=>void){const wrapped=(data:unknown)=>handler(type==="message"?{data}:data);this.handlers.set(handler,wrapped);this.worker.on(type,wrapped);}
    removeEventListener(type:string,handler:unknown){const wrapped=this.handlers.get(handler);if(wrapped)this.worker.off(type,wrapped);}
    terminate(){workerClosed++;void this.worker.terminate();}
  }
  Object.defineProperty(globalThis,"Worker",{configurable:true,writable:true,value:FixtureWorker});
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const binding={taskId,replyId:reply.id,blockIndex:0};
  activatePrincipal(owner);
  const stream={...createInitialExecutionState({taskId,phase:"drafting"}),previewPrincipalId:owner.id,previewIdentityGeneration:identityGenerationSnapshot(),progressiveBlocks:[{type:"reply_block_progress" as const,taskId,attemptId,blockIndex:0,status:"awaiting_commit" as const,programCandidateDigest:candidateDigest,seq:1,timestamp:now}]};
  const render=(final=false,variant?:string)=>{
    const latestUserId=variant==="new-user"?"other-user":user.id;
    const scope=variant==="scope"?"another-scope":scopeKey;
    const candidate=variant==="new-attempt"?{...stream,progressiveBlocks:[{...stream.progressiveBlocks[0]!,attemptId:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}]}:stream;
    const progress=freeChatAgUiProjection(final?done:running);
    if(variant==="failed")progress.status="failed";
    if(variant==="cancelled")progress.status="paused";
    root.render(<ActiveBridge scopeKey={scope} latestUserId={latestUserId} stream={final?null:candidate} progress={progress} generating={!final} final={final?{taskId,replyId:reply.id}:undefined}>
    {final?<ProgramUiHostView key={variant==="remount"?"final-renderer":"typing-renderer"} block={block} binding={binding} isDark={false} interactive interactiveDisabled={false} scopeKey={scopeKey}/>:
      <LiveStreamingReplyPreview variant="companion" state={candidate} isDark={false} t={z=>z} scopeKey={scopeKey}/>}
    <textarea data-testid="composer" defaultValue="disposable draft"/>
  </ActiveBridge>);};
  async function waitFor(predicate:()=>boolean){for(let n=0;n<150;n++){if(predicate())return;await React.act(async()=>{await new Promise(r=>setTimeout(r,20));});}assert.ok(predicate(),"condition timeout");}
  try{
    await React.act(async()=>render());
    if(scenario==="late-metadata"){
      await metadataStarted.promise;
      await React.act(async()=>activatePrincipal({...owner,id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}));
      await React.act(async()=>metadataRelease.resolve());
      assert.equal(previewReads,1);assert.equal(workerCount,0);assert.equal(dom.localStorage.length,0);
      assert.equal(el.querySelector('[data-testid="program-local-live-preview"]'),null);return;
    }
    await waitFor(()=>Boolean(el.querySelector('[data-testid="program-local-live-preview"] button')));
    const button=el.querySelector<HTMLButtonElement>('[data-testid="program-local-live-preview"] button')!;
    assert.match(el.querySelector(".bm-program-receipt")?.textContent??"",/本地交互/);
    await React.act(async()=>button.click());
    await waitFor(()=>el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence")==="1");
    assert.match(el.querySelector(".bm-program-metric")?.textContent??"",/4/);
    assert.equal(dom.localStorage.length,0);assert.equal(previewReads,2);assert.equal(taskReads,1);assert.equal(workerCount,1);
    if(scenario==="local-reject"||scenario==="worker-failure"){
      const control=el.querySelector<HTMLInputElement>('[data-program-node="slider"] input')!;
      await React.act(async()=>{Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype,"value")!.set!.call(control,"7");control.dispatchEvent(new dom.Event("input",{bubbles:true}));});
      await waitFor(()=>Boolean(el.querySelector(".bm-program-error")));
      assert.equal(el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence"),"1");
      const nextButton=el.querySelector<HTMLButtonElement>('[data-program-node="run"] button')!;
      assert.equal(nextButton.disabled,scenario==="worker-failure");
      if(scenario==="local-reject"){
       await React.act(async()=>nextButton.click());await waitFor(()=>el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence")==="2");
      }
      assert.equal(dom.localStorage.length,0);assert.equal(taskReads,1);assert.equal(previewReads,2);
      return;
    }
    const composer=el.querySelector("textarea")!;composer.focus();composer.setSelectionRange(4,4);
    if(["new-attempt","new-user","scope","owner","failed","cancelled"].includes(scenario)){
      if(scenario==="owner")await React.act(async()=>activatePrincipal({...owner,id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}));
      else await React.act(async()=>render(false,scenario));
      await waitFor(()=>workerClosed===1);
      assert.equal(el.querySelector('[data-testid="program-local-live-preview"]'),null);
      assert.equal(dom.localStorage.length,0);
      assert.equal(el.querySelector("textarea"),composer);assert.equal(dom.document.activeElement,composer);assert.equal(composer.selectionStart,4);
      // Even a retained old DOM reference cannot dispatch into another attempt.
      await React.act(async()=>button.click());assert.equal(workerCount,1);return;
    }
    current=done;
    if(scenario==="existing-snapshot"){
      const existing={...block.snapshot,sequence:2,output:{...block.snapshot.output,state:{value:7},view:{...block.snapshot.output.view,nodes:block.snapshot.output.view.nodes.map(n=>n.kind==="metric"?{...n,value:"7"}:n)}}};
      const storageKey="betterme.program-ui.snapshot.v1:"+JSON.stringify([owner.id,taskId,reply.id,0,base.artifactId,1,codeHash]);
      dom.localStorage.setItem(storageKey,JSON.stringify(existing));
      await React.act(async()=>render(true));
      assert.equal(el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence"),"2");
      assert.match(el.querySelector(".bm-program-metric")?.textContent??"",/7/);
      assert.equal(JSON.parse(dom.localStorage.getItem(storageKey)!).sequence,2);
      assert.equal(taskReads,1,"committed existing state must not start a promotion");return;
    }
    await React.act(async()=>render(true));
    if(scenario==="commit-remount"){
      await commitStarted.promise;
      await React.act(async()=>render(true,"remount"));
      await React.act(async()=>commitRelease.resolve());
    }
    if(scenario==="late-commit"){
      await commitStarted.promise;
      await React.act(async()=>render(true,"new-user"));
      await React.act(async()=>commitRelease.resolve());
      await waitFor(()=>workerClosed===1);
      assert.equal(dom.localStorage.length,0);
      assert.equal(el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence"),"0");
      return;
    }
    await waitFor(()=>el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence")==="1");
    assert.match(el.querySelector(".bm-program-metric")?.textContent??"",/4/);
    assert.equal(el.querySelector("textarea"),composer);assert.equal(dom.document.activeElement,composer);assert.equal(composer.selectionStart,4);
    assert.equal(composer.value,"disposable draft");composer.setRangeText("X",composer.selectionStart,composer.selectionEnd,"end");
    assert.equal(composer.value,"dispXosable draft");
    assert.equal(previewReads,2);assert.equal(taskReads,2);assert.equal(workerCount,1);assert.equal(workerClosed,1);
    assert.equal(dom.localStorage.length,1);
  }finally{
    metadataRelease.resolve();commitRelease.resolve();
    await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();dom.localStorage.clear();
    globalThis.fetch=fetchBefore;Object.defineProperty(globalThis,"Worker",{configurable:true,writable:true,value:workerBefore});
  }
});

test("native timeline has no autoplay, one-flight receipts, explicit pause, seek and local-only gating",async()=>{
 const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
 const owner={id:"11111111-1111-4111-8111-111111111111",username:"fixture",displayName:"Fixture"};
 const {advanceProgramTimeline}=await import("../src/components/agent-workspace/ProgramUiTimeline");
 assert.equal(advanceProgramTimeline(100,1000,80,2),260);assert.equal(advanceProgramTimeline(900,1000,5000,1),1000);
 assert.equal(advanceProgramTimeline(100,1000,5000,1),350);assert.equal(advanceProgramTimeline(100,1000,NaN,1),100);
 const image=(positionMs:number,sequence:number):ProgramUiSnapshot=>({...identity,sequence,output:{state:{positionMs},view:{root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:["time","scene"]},{id:"time",kind:"timeline",label:"Motion",durationMs:1000,positionMs},{id:"scene",kind:"scene",label:"Scene"}]},draw:[{sceneId:"scene",viewBox:[0,0,1000,10],commands:[{id:"dot",kind:"circle",cx:positionMs,cy:5,r:2}]}]}});
 const checked={...receipt,interactionChecked:true as const,timelineChecked:true as const,timelineId:"time",geometryChanged:true as const,scenePresent:true as const,testedEvents:1,changedEvents:1,failedEvents:0};
 const requests:Array<import("../src/components/agent-workspace/ProgramUiRenderer").ProgramUiInteractionRequest>=[];let stops=0;
 const render=(s:ProgramUiSnapshot,mode:"host"|"local"="local",p:unknown=checked)=>root.render(<ProgramUiRenderer receipt={p} snapshot={s} executionMode={mode} onEvent={e=>requests.push(e)} onPlaybackStop={()=>stops++}/>);
 const pause=()=>new Promise(r=>setTimeout(r,110));
 const button=(label:string)=>el.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
 try{
  await React.act(async()=>activatePrincipal(owner));await React.act(async()=>render(image(0,0),"host"));assert.equal(button("播放动画").disabled,true);
  await React.act(async()=>render(image(0,0),"local",receipt));assert.equal(button("播放动画").disabled,true);
  await React.act(async()=>render(image(0,0)));await React.act(pause);assert.equal(requests.length,0);
  await React.act(async()=>button("播放动画").click());await React.act(pause);
  assert.equal(requests.length,1);const first=requests[0]!.event;assert.equal(first.type,"seek");if(first.type!=="seek")throw Error("seek expected");assert.equal(first.origin,"playback");assert.ok(first.positionMs>0&&first.positionMs<=250);assert.equal(requests[0]!.expectedSequence,0);
  await React.act(pause);assert.equal(requests.length,1,"no acknowledgement must not produce a second event");
  await React.act(async()=>render(image(first.positionMs,1)));await React.act(pause);assert.equal(requests.length,2);const next=requests[1]!.event;if(next.type!=="seek")throw Error("seek expected");assert.ok(next.positionMs>first.positionMs);assert.equal(requests[1]!.expectedSequence,1);
  await React.act(async()=>button("暂停动画").click());assert.ok(stops>0);await React.act(async()=>render(image(next.positionMs,2)));await React.act(pause);assert.equal(requests.length,2);
  const step=Array.from(el.querySelectorAll("button")).find(b=>b.textContent==="单步");assert.ok(step);await React.act(async()=>step.click());assert.equal(requests.length,3);assert.equal(requests[2]!.expectedSequence,2);assert.deepEqual(requests[2]!.event,{type:"seek",target:"time",positionMs:Math.min(1000,next.positionMs+100),origin:"manual"});
  await React.act(async()=>render(image(next.positionMs,2),"host"));await React.act(pause);assert.equal(requests.length,3);assert.equal(button("播放动画").disabled,true);
 }finally{await React.act(async()=>root.unmount());el.remove();}
});

for(const declaredBounds of [false,true])test("verified spatial handle maps native coordinates, coalesces a single in-flight gesture and commits release without a legacy scene click: "+(declaredBounds?"declared bounds":"legacy box"),async()=>{
 const el=dom.document.createElement("div"),composer=dom.document.createElement("textarea");dom.document.body.append(el,composer);const root=createRoot(el as unknown as HTMLElement);
 const owner={id:"11111111-1111-4111-8111-111111111111",username:"fixture",displayName:"Fixture"};
 const requests:Array<import("../src/components/agent-workspace/ProgramUiRenderer").ProgramUiInteractionRequest>=[];let stops=0;
 const image=(x:number,y:number,sequence:number):ProgramUiSnapshot=>{
   const result=structuredClone(snapshot);result.sequence=sequence;
   const stack=result.output.view.nodes.find(n=>n.id==="root");if(stack?.kind==="stack")stack.children.push("time");
   result.output.view.nodes.push({id:"time",kind:"timeline",label:"Motion",positionMs:0,durationMs:1000});
   result.output.draw[0]!.drag={shapeId:"dot",label:"Move the point",x,y,...(declaredBounds?{bounds:[10,10,80,80] as [number,number,number,number]}:{})};
   const dot=result.output.draw[0]!.commands.find(command=>command.id==="dot");if(dot?.kind==="circle"){dot.cx=x;dot.cy=y;}
   return result;
 };
 const checked={...receipt,interactionChecked:true as const,dragChecked:true as const,dragSceneId:"scene",dragShapeId:"dot",timelineChecked:true as const,timelineId:"time",scenePresent:true as const,geometryChanged:true as const,testedEvents:2,changedEvents:2,failedEvents:0};
 const render=(s:ProgramUiSnapshot,mode:"local"|"host"="local",p:unknown=checked,pending=false,disabled=false)=>root.render(<ProgramUiRenderer receipt={p} snapshot={s} executionMode={mode} onEvent={e=>requests.push(e)} pending={pending} interactiveDisabled={disabled} onDragStop={()=>stops++}/>);
 // HappyDOM doesn't implement browser SVG screen CTM and pointer capture.
 // Explicit affine fixture: local (50,50) maps to client (150,120).
 function wire(){
   const svg=el.querySelector("svg")!,handle=el.querySelector('[data-program-drag-handle="dot"]')!;
   Object.defineProperties(svg,{
    getScreenCTM:{configurable:true,value:()=>({inverse:()=>({})})},createSVGPoint:{configurable:true,value:()=>({x:0,y:0,matrixTransform(){return {x:(this.x-50)/2,y:(this.y-20)/2};}})},
   });
   let captured:number|null=null;
   Object.defineProperties(handle,{setPointerCapture:{configurable:true,value:(id:number)=>{captured=id;}},hasPointerCapture:{configurable:true,value:(id:number)=>captured===id},releasePointerCapture:{configurable:true,value:(id:number)=>{if(captured===id)captured=null;}}});
   return handle;
 }
 const pointer=(element:ReturnType<typeof wire>,type:string,x:number,y:number,id=7)=>{
   const event=new dom.Event(type,{bubbles:true,cancelable:true});
   Object.assign(event,{pointerId:id,button:0,isPrimary:true,clientX:x,clientY:y});
   element.dispatchEvent(event);
 };
 const wait=()=>new Promise(r=>setTimeout(r,75));
 try{
   await React.act(async()=>{activatePrincipal(owner);render(image(50,50,0),"local",receipt);});
   assert.equal(el.querySelector("[data-program-drag-handle]"),null,"a declared but unproved handle is not a native control");
   await React.act(async()=>render(image(50,50,0),"local",{...checked,dragShapeId:"other"}));
   assert.equal(el.querySelector("[data-program-drag-handle]"),null,"unmatched proof is inert");
   await React.act(async()=>render(image(50,50,0),"host"));
   let handle=wire();
   assert.equal(handle.getAttribute("data-pointer-enabled"),"false");
   composer.value="existing draft";composer.focus();composer.setSelectionRange(4,4);
   await React.act(async()=>{pointer(handle,"pointerdown",150,120);pointer(handle,"pointermove",170,130);pointer(handle,"pointerup",170,130);});
   assert.equal(requests.length,0,"continuous pointer input is strictly local");
   assert.equal(dom.document.activeElement,composer,"unsupported pointer action must not steal composer focus");
   await React.act(async()=>{handle.dispatchEvent(new dom.KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true,cancelable:true}));});
   assert.deepEqual(requests.map(r=>r.event),[{type:"drag",target:"scene",shapeId:"dot",x:51,y:50,origin:"manual"}]);
   await React.act(async()=>render(image(51,50,1)));
   handle=wire();
   assert.equal(dom.document.activeElement,composer,"render should not steal focus");
   await React.act(async()=>{pointer(handle,"pointerdown",152,120);});
   assert.equal(dom.document.activeElement,handle,"explicit native gesture must transfer keyboard control to the handle");
   assert.match(handle.getAttribute("aria-description")??"",/51.*50.*方向键.*Esc/);
   assert.equal(composer.value,"existing draft");assert.equal(composer.selectionStart,4);
   const escape=new dom.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true});
   await React.act(async()=>{dom.dispatchEvent(escape);});
   assert.equal(escape.defaultPrevented,true);assert.equal(handle.getAttribute("data-program-dragging"),"false");
   assert.equal(requests.length,1,"Escape for a held handle cancels without synthesizing an event");
   const unrelated=new dom.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true});dom.dispatchEvent(unrelated);
   assert.equal(unrelated.defaultPrevented,false,"inactive handles never consume chat Escape or keyboard input");
   await React.act(async()=>el.querySelector<HTMLButtonElement>('button[aria-label="播放动画"]')!.click());
   assert.equal(el.querySelector("[data-program-timeline]")?.getAttribute("data-program-playing"),"true");
   await React.act(async()=>{pointer(handle,"pointerdown",152,120);pointer(handle,"pointermove",162,130);pointer(handle,"pointermove",172,140);pointer(handle,"pointermove",192,160);});
   assert.equal(handle.getAttribute("data-program-dragging"),"true");assert.equal(requests.length,2);
   assert.equal(el.querySelector("[data-program-timeline]")?.getAttribute("data-program-playing"),"false","a pointer gesture stops playback");
   assert.equal(el.querySelector<HTMLButtonElement>('button[aria-label="播放动画"]')?.disabled,true,"playback cannot compete with a live drag");
   assert.deepEqual(requests[1]!.event,{type:"drag",target:"scene",shapeId:"dot",x:56,y:55,origin:"pointer"});
   await React.act(wait);assert.equal(requests.length,2,"no second event without the exact acknowledgement");
   await React.act(async()=>render(image(56,55,2),"local",checked,true));
   await React.act(async()=>{pointer(handle,"pointermove",232,180);pointer(handle,"pointerup",350,240);});
   assert.equal(requests.length,2,"release must not bypass pending");
   await React.act(async()=>render(image(56,55,2)));await React.act(wait);
   assert.equal(requests.length,3);assert.equal(requests[2]!.expectedSequence,2);
   assert.deepEqual(requests[2]!.event,{type:"drag",target:"scene",shapeId:"dot",x:declaredBounds?90:100,y:declaredBounds?90:100,origin:"pointer"},"only the newest bounded point survives");
   await React.act(async()=>render(image(declaredBounds?90:100,declaredBounds?90:100,3)));await React.act(wait);
   assert.equal(handle.getAttribute("data-program-dragging"),"false");assert.equal(stops,1);assert.equal(requests.length,3);
   assert.equal(el.querySelector<HTMLButtonElement>('button[aria-label="播放动画"]')?.disabled,false,"playback remains available after drag completes");
   // A canceled gesture drops unsent samples and ignores its late acknowledgement.
   await React.act(async()=>{pointer(handle,"pointerdown",declaredBounds?230:250,declaredBounds?200:220);pointer(handle,"pointermove",210,180);pointer(handle,"pointermove",190,160);pointer(handle,"pointercancel",190,160);});
   assert.equal(requests.length,4);assert.equal(handle.getAttribute("data-program-dragging"),"false");
   await React.act(async()=>render(image(80,80,4)));await React.act(wait);assert.equal(requests.length,4);assert.equal(stops,2);
   // A wrong coordinate on the next sequence is not an acknowledgement.
   await React.act(async()=>{pointer(handle,"pointerdown",210,180);pointer(handle,"pointermove",190,160);pointer(handle,"pointermove",170,140);});
   assert.equal(requests.length,5);
   await React.act(async()=>render(image(71,71,5)));await React.act(wait);
   assert.equal(handle.getAttribute("data-program-dragging"),"false");assert.equal(requests.length,5);assert.equal(stops,3);
   // Disabled/scope revocation must clear capture, queued events, and future sends.
   await React.act(async()=>{pointer(handle,"pointerdown",192,162);pointer(handle,"pointermove",172,142);pointer(handle,"pointermove",152,122);});
   assert.equal(requests.length,6);
   await React.act(async()=>render(image(71,71,5),"local",checked,false,true));await React.act(wait);
   assert.equal(handle.getAttribute("data-program-dragging"),"false");assert.equal(requests.length,6);assert.equal(stops,4);
   await React.act(async()=>activatePrincipal({...owner,id:"22222222-2222-4222-8222-222222222222"}));
   assert.equal(el.querySelector("[data-program-drag-handle]"),null);assert.equal(requests.length,6);
 }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();composer.remove();}
});

for(const scenario of ["remount","unmount","pagehide","owner","same-owner-revoked","stale-cache","permission-revoked"] as const)test("continuous accepted checkpoint lifecycle: "+scenario,{timeout:15000},async()=>{
  const {Worker:NodeWorker}=await import("node:worker_threads");
  const {OwnedProgramUiView}=await import("../src/components/agent-workspace/ProgramUiHostView");
  const {programUiArtifactDigest}=await import("@better-me/agent-contracts");
  const {identityGenerationSnapshot,invalidateIdentity}=await import("../src/lib/identity");
  const owner={id:"44444444-4444-4444-8444-444444444444",username:"fixture",displayName:"Fixture"};
  const base={artifactId:"checkpoint_fixture",revision:1};
  const source="({state,event})=>{const t=event.type==='seek'?event.positionMs:state.t;return {state:{t},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['time','scene']},{id:'time',kind:'timeline',label:'Clock',durationMs:10000,positionMs:t},{id:'scene',kind:'scene',label:'Moving point'}]},draw:[{sceneId:'scene',viewBox:[0,0,10000,10],commands:[{id:'dot',kind:'circle',cx:t,cy:5,r:2}]}]}}";
  const draft={kind:"program" as const,runtime:"quickjs-ui-v1" as const,source,initialState:{t:0},resources:[] as [],capabilities:[] as []};
  const codeHash=programUiArtifactDigest(draft,base);
  const initial:ProgramUiSnapshot={...base,codeHash,sequence:0,output:{state:{t:0},view:{root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:["time","scene"]},{id:"time",kind:"timeline",label:"Clock",durationMs:10000,positionMs:0},{id:"scene",kind:"scene",label:"Moving point"}]},draw:[{sceneId:"scene",viewBox:[0,0,10000,10],commands:[{id:"dot",kind:"circle",cx:0,cy:5,r:2}]}]}};
  const block:ProgramUiBlock={kind:"program",artifact:{...draft,...base,codeHash},snapshot:initial,receipt:{...receipt,...base,codeHash,interactionChecked:true,timelineChecked:true,timelineId:"time",scenePresent:true,geometryChanged:true,testedEvents:1,changedEvents:1}};
  const storageKey="betterme.program-ui.snapshot.v1:"+JSON.stringify([owner.id,"ct_checkpoint","reply_checkpoint",0,base.artifactId,1,codeHash]);
  const binding={taskId:"ct_checkpoint",replyId:"reply_checkpoint",blockIndex:0};
  let issued=0,closed=0;const workerBefore=globalThis.Worker;
  class FixtureWorker{
    private worker=new NodeWorker(new URL("../../agent-host/tests/fixtures/program-ui-local-worker.ts",import.meta.url),{execArgv:["--import","tsx"],env:{}});
    private handlers=new Map<unknown,(data:unknown)=>void>();
    postMessage(value:unknown){issued++;if(issued<=2)this.worker.postMessage(value); /* hold any third request: it has no receipt */}
    addEventListener(type:string,handler:(e:unknown)=>void){const wrapped=(data:unknown)=>handler(type==="message"?{data}:data);this.handlers.set(handler,wrapped);this.worker.on(type,wrapped);}
    removeEventListener(type:string,handler:unknown){const wrapped=this.handlers.get(handler);if(wrapped)this.worker.off(type,wrapped);}
    terminate(){closed++;void this.worker.terminate();}
  }
  Object.defineProperty(globalThis,"Worker",{configurable:true,writable:true,value:FixtureWorker});
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const render=(scope="baseline",interactive=true)=>root.render(<OwnedProgramUiView key={identityGenerationSnapshot()+":"+scope} block={block} binding={binding} isDark={false}
    interactive={interactive} interactiveDisabled={!interactive} storageKey={storageKey} owner={owner.id} enableLocalRuntime/>);
  const saved=()=>JSON.parse(dom.localStorage.getItem(storageKey)??"null") as ProgramUiSnapshot|null;
  const seq=()=>el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence");
  const waitFor=async(fn:()=>boolean)=>{for(let n=0;n<80&&!fn();n++)await React.act(async()=>{await new Promise(r=>setTimeout(r,10));});assert.ok(fn(),"condition timeout");};
  try{
    await React.act(async()=>{activatePrincipal(owner);render();});
    await React.act(async()=>Array.from(el.querySelectorAll("button")).find(b=>b.textContent==="单步")!.click());
    await waitFor(()=>seq()==="1");assert.equal(saved()?.sequence,1,"explicit manual seek is immediately saved");
    await React.act(async()=>el.querySelector<HTMLButtonElement>('button[aria-label="播放动画"]')!.click());
    await waitFor(()=>seq()==="2");assert.equal(saved()?.sequence,1,"confirmed continuous frame is not yet checkpointed");
    if(scenario==="pagehide"){
      await waitFor(()=>issued===3);assert.equal(seq(),"2","third frame is deliberately unconfirmed");
      await React.act(async()=>{dom.dispatchEvent(new dom.Event("pagehide"));});
      assert.equal(saved()?.sequence,2,"pagehide saves only last acknowledged sequence");
      assert.equal(closed,1,"leave the page cancels the unconfirmed local runtime flight");
      assert.equal(el.querySelector("[data-program-timeline]")?.getAttribute("data-program-playing"),"false");
      await React.act(async()=>{await new Promise(r=>setTimeout(r,75));});assert.equal(issued,3);assert.equal(saved()?.sequence,2);
      return;
    }
    if(scenario==="stale-cache"){
      const newer={...initial,sequence:5};
      dom.localStorage.setItem(storageKey,JSON.stringify(newer));
      await React.act(async()=>el.querySelector<HTMLButtonElement>('button[aria-label="暂停动画"]')!.click());
      assert.equal(saved()?.sequence,5,"explicit stop cannot regress a newer checkpoint");
      await React.act(async()=>root.render(null));
      assert.equal(saved()?.sequence,5,"an older mounted surface cannot overwrite a newer checkpoint");
      return;
    }
    if(scenario==="unmount"){await React.act(async()=>root.render(null));assert.equal(saved()?.sequence,2);return;}
    if(scenario==="owner")await React.act(async()=>{activatePrincipal({...owner,id:"55555555-5555-4555-8555-555555555555"});root.render(null);});
    else if(scenario==="same-owner-revoked")await React.act(async()=>{invalidateIdentity();root.render(null);});
    else if(scenario==="permission-revoked"){await React.act(async()=>render("baseline",false));await React.act(async()=>root.render(null));}
    else{
      // An immediate replacement renders before the old effect cleanup.
      // The new instance must adopt the acknowledged state before its first paint.
      await React.act(async()=>render("new-scope"));
      assert.equal(seq(),"2","same owner scope remount restores the flushed accepted projection");
      assert.equal(saved()?.sequence,2);
      assert.equal(el.querySelector("[data-program-timeline]")?.getAttribute("data-program-playing"),"false","scope remount never restarts clock");
      return;
    }
    assert.equal(saved()?.sequence,1,"revocation cannot flush old-scope accepted data");
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});dom.localStorage.clear();el.remove();Object.defineProperty(globalThis,"Worker",{configurable:true,writable:true,value:workerBefore});}
});

test("native catalog uses trusted button primitive, semantic layout, and only exact-proof toggle interaction",async()=>{
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const owner={id:"94444444-4444-4444-8444-444444444444",username:"fixture",displayName:"Fixture"};
  const initial=structuredClone(snapshot);initial.output.view.nodes[0]={id:"root",kind:"stack",direction:"column",children:["text","grid","scene","legend","unproved"]};
  initial.output.view.nodes.push({id:"legend",kind:"toggle",label:"Show comparison",checked:false},{id:"unproved",kind:"toggle",label:"Hidden layer",checked:true});
  const proof={...receipt,interactionChecked:true as const,toggleIds:["legend"],testedEvents:1,changedEvents:1,failedEvents:0};
  const requests:unknown[]=[];
  const render=(value:ProgramUiSnapshot=initial,pending=false,enabled=true)=>root.render(<ProgramUiRenderer receipt={proof} snapshot={value} pending={pending} interactiveDisabled={!enabled} onEvent={request=>requests.push(request)}/>);
  const checked=()=>el.querySelector<HTMLInputElement>('input[aria-label="Show comparison"]')!;
  try{
    await React.act(async()=>{activatePrincipal(owner);render();});
    const button=el.querySelector<HTMLButtonElement>('[data-program-kind="button"] button');assert.equal(button?.classList.contains("bm-btn"),true);assert.equal(button?.dataset.variant,"tinted");
    assert.ok(el.querySelector('[data-program-kind="metric"] .bm-program-metric'));
    assert.ok(checked()&&!checked().checked&&!checked().disabled);assert.equal(el.querySelector('input[aria-label="Hidden layer"]'),null);
    await React.act(async()=>checked().click());assert.deepEqual(requests,[{...identity,expectedSequence:0,snapshot:initial,event:{type:"toggle",target:"legend",checked:true}}]);
    // Browser change cannot set the semantic control until the exact result is received.
    assert.equal(checked().checked,false);
    await React.act(async()=>render(initial,true));assert.equal(checked().disabled,true);
    await React.act(async()=>checked().click());assert.equal(requests.length,1);
    const next=structuredClone(initial);next.sequence=1;const toggle=next.output.view.nodes.find(n=>n.id==="legend");if(toggle?.kind==="toggle")toggle.checked=true;
    next.output.draw[0]!.commands.push({id:"comparison",kind:"line",x1:10,y1:20,x2:90,y2:20});
    await React.act(async()=>render(next));assert.equal(checked().checked,true);assert.ok(el.querySelector('[data-program-shape="comparison"]'));
    await React.act(async()=>render(next,false,false));assert.equal(checked().disabled,true);
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});

// Source guard only; browser-level motion/contrast and responsive paint still require real QA.
test("catalog skin retains model order and keeps motion brief, gated and reduced-motion safe",()=>{
  const css=readFileSync(new URL("../src/components/agent-workspace/program-ui.css",import.meta.url),"utf8");
  assert.match(css,/\.bm-program-column\s*\{[^}]*display:\s*block/);
  assert.match(css,/data-program-kind="metric"/);
  assert.match(css,/\.bm-program-toggle:has\(input:checked\)/);
  assert.match(css,/prefers-reduced-motion:no-preference/);
  const motion=readFileSync(new URL("../src/components/agent-workspace/ProgramUiSceneMotion.ts",import.meta.url),"utf8");
  assert.match(motion,/data-program-playing="true"[^\n]*data-program-dragging="true"/);
  assert.match(motion,/animateMini\(\[shape\],\{opacity:\[0.86,1\]\},entrance\)/);
  assert.match(motion,/import\("motion\/mini"\)/);
  assert.doesNotMatch(motion,/import\("motion\/react"\)/);
  const vite=readFileSync(new URL("../vite.config.ts",import.meta.url),"utf8");
  assert.match(vite,/include:\s*\[[^\]]*"motion\/mini"/);
  assert.match(vite,/dedupe:\s*\["react", "react-dom"\]/);
  assert.match(motion,/prefers-reduced-motion: reduce/);
  assert.match(css,/prefers-reduced-motion:reduce[^}]*transition:none;transform:none/);
  assert.doesNotMatch(css,/transition:\s*all\b/);
});

test("installed Motion drives only newly admitted layer opacity, cancels on removal and obeys a reduced-motion preference",async()=>{
  const owner={id:"94444444-4444-4444-8444-444444444445",username:"fixture",displayName:"Fixture"};
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const originalMatchMedia=dom.matchMedia;
  const nativeAnimate=dom.SVGElement.prototype.animate;
  let reduced=false;
  const calls:{id:string|null;keyframes:unknown;options:unknown;animation:ReturnType<typeof nativeAnimate>}[]=[];
  // Capture the real Motion→WAAPI delegation in the existing HappyDOM runtime,
  // without stubbing the library. This is not a browser-paint timing claim.
  dom.matchMedia=((query:string)=>{
    const result=originalMatchMedia.call(dom,query);
    Object.defineProperty(result,"matches",{configurable:true,get:()=>reduced});
    return result;
  }) as typeof dom.matchMedia;
  dom.SVGElement.prototype.animate=function(this:InstanceType<typeof dom.SVGElement>,...args:Parameters<typeof nativeAnimate>){
    const animation=nativeAnimate.call(this,...args);
    calls.push({id:this.getAttribute("data-program-shape"),keyframes:args[0],options:args[1],animation});return animation;
  };
  const first=structuredClone(snapshot);
  const next=(ids:string[],sequence:number)=>{const state=structuredClone(first);state.sequence=sequence;for(const id of ids)state.output.draw[0]!.commands.push({id,kind:"line",x1:10,y1:20,x2:90,y2:20});return state;};
  const render=(state:ProgramUiSnapshot)=>root.render(<ProgramUiRenderer receipt={receipt} snapshot={state} onEvent={()=>undefined}/>);
  try{
    // Import the actual installed package; the product uses a dynamic chunk.
    const runtime=await import("motion/mini");assert.equal(typeof runtime.animate,"function");
    await React.act(async()=>{activatePrincipal(owner);render(first);});assert.equal(calls.length,0);
    await React.act(async()=>{render(next(["layer"],1));await new Promise(resolve=>setTimeout(resolve,0));});
    for(let attempt=0;attempt<20&&!calls.length;attempt++)await React.act(async()=>{await new Promise(resolve=>setTimeout(resolve,10));});
    assert.equal(calls.length,1);assert.equal(calls[0]!.id,"layer");
    assert.deepEqual((calls[0]!.keyframes as {opacity:number[]}).opacity,[0.86,1]);
    assert.equal((calls[0]!.options as {duration:number}).duration,180);
    assert.equal(el.querySelector('[data-program-shape="layer"]')?.getAttribute("x2"),"90");
    await React.act(async()=>render(next([],2)));assert.equal(el.querySelector('[data-program-shape="layer"]'),null);
    reduced=true;
    await React.act(async()=>{render(next(["static_layer"],3));await new Promise(resolve=>setTimeout(resolve,20));});
    assert.ok(el.querySelector('[data-program-shape="static_layer"]'));assert.equal(calls.length,1);
  }finally{
    await React.act(async()=>{root.unmount();activatePrincipal(undefined);});
    dom.matchMedia=originalMatchMedia;dom.SVGElement.prototype.animate=nativeAnimate;el.remove();
  }
});

test("program chrome follows account locale, theme and stricter motion preference without changing model text or accepted state",async()=>{
  const {UiPreferencesProvider,useUiPreferences,UI_PREFERENCES_KEY,applyUiAppearance,readUiPreferences}=await import("../src/lib/ui-preferences");
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const owner={id:"94444444-4444-4444-8444-844444444446",username:"fixture",displayName:"Fixture"};
  const initial=structuredClone(snapshot);
  initial.output.view.nodes[0]={id:"root",kind:"stack",direction:"column",children:["text","grid","scene","time"]};
  initial.output.view.nodes.push({id:"time",kind:"timeline",label:"Measured 时间",positionMs:250,durationMs:1000});
  initial.output.draw[0]!.drag={shapeId:"dot",label:"控制点 / Control",x:50,y:50};
  const proof={...receipt,interactionChecked:true as const,dragChecked:true as const,dragSceneId:"scene",dragShapeId:"dot",timelineChecked:true as const,timelineId:"time",scenePresent:true as const,geometryChanged:true as const,testedEvents:2,changedEvents:2,failedEvents:0};
  const requests:unknown[]=[];
  let update:ReturnType<typeof useUiPreferences>|undefined;
  function Harness(){update=useUiPreferences();return <ProgramUiRenderer receipt={proof} snapshot={initial} executionMode="local" onEvent={request=>requests.push(request)}/>;}
  const saved=dom.localStorage.getItem(UI_PREFERENCES_KEY);
  try{
    await React.act(async()=>{activatePrincipal(owner);root.render(<UiPreferencesProvider initialPreferences={{locale:"zh",theme:"light",reduceMotion:false}}><Harness/></UiPreferencesProvider>);});
    assert.equal(el.querySelector("button[aria-label='播放动画']")?.getAttribute("disabled"),null);
    const timeline=el.querySelector<HTMLInputElement>("[data-program-timeline] input")!;
    const acceptedNode=el.querySelector("[data-program-node='time']");
    await React.act(async()=>{update?.setLocale("en");update?.setTheme("dark");update?.setDesktopPreferences({reduceMotion:true});});
    assert.ok(el.querySelector(".bm-program-ui.is-dark[data-program-reduced-motion='true']"));
    assert.ok(el.querySelector<HTMLInputElement>("button[aria-label='Play animation']")?.disabled);
    assert.equal(timeline.getAttribute("aria-label"),"Measured 时间 timeline");
    assert.equal(timeline.value,"250");
    assert.equal(el.querySelector("[data-program-node='time']"),acceptedNode);
    assert.equal(el.querySelector("[data-program-drag-handle]")?.getAttribute("aria-roledescription"),"2D control point");
    assert.match(el.textContent??"",/Keyboard arrows move the control point|Drag the control point/);
    assert.match(el.textContent??"",/Measured 时间/);
    assert.match(el.textContent??"",/Reduced motion/);
    assert.equal(requests.length,0);
  }finally{
    await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();
    if(saved===null)dom.localStorage.removeItem(UI_PREFERENCES_KEY);else dom.localStorage.setItem(UI_PREFERENCES_KEY,saved);
    applyUiAppearance(readUiPreferences());
  }
});

test("native presentation semantics are task-neutral, preserve model order, typed content and control state",async()=>{
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const owner={id:"94444444-4444-4444-8444-844444444447",username:"fixture",displayName:"Fixture"};
  const initial=structuredClone(snapshot);
  initial.output.view.nodes=[
    {id:"root",kind:"stack",direction:"column",role:"section",gap:"spacious",align:"stretch",children:["title","feature","formula","controls","notes"]},
    {id:"title",kind:"text",variant:"section",text:"Inventory audit | 库存"},
    {id:"feature",kind:"grid",layout:"feature",gap:"compact",columns:2,children:["scene","metric"]},
    {id:"scene",kind:"scene",label:"Capacity 持续趋势"},
    {id:"metric",kind:"metric",label:"Remaining",value:"12.8",unit:"kg",emphasis:"strong",tone:"success"},
    {id:"formula",kind:"text",variant:"formula",tone:"accent",text:"remaining = <script>12.8</script>"},
    {id:"controls",kind:"stack",direction:"row",role:"toolbar",gap:"compact",align:"center",children:["run","slider"]},
    {id:"run",kind:"button",label:"Advance / 输入一个非常长的双语操作标签",tone:"accent"},
    {id:"slider",kind:"slider",label:"Amount",min:0,max:10,step:1,value:3},
    {id:"notes",kind:"stack",direction:"row",role:"cluster",gap:"normal",children:["text"]},
    {id:"text",kind:"text",variant:"caption",tone:"warning",text:"Unverified sample"},
  ];
  const requests:unknown[]=[];
  try{
    await React.act(async()=>{activatePrincipal(owner);root.render(<ProgramUiRenderer receipt={receipt} snapshot={initial} onEvent={r=>requests.push(r)}/>);});
    const layout=el.querySelector("[data-program-node='root'] > [data-layout-role='section']")!;
    assert.equal(layout.getAttribute("data-gap"),"spacious");assert.equal(layout.getAttribute("data-align"),"stretch");
    assert.deepEqual(Array.from(layout.children).map(n=>n.getAttribute("data-program-node")),["title","feature","formula","controls","notes"]);
    const grid=el.querySelector("[data-program-grid][data-layout='feature']")!;assert.equal(grid.getAttribute("data-gap"),"compact");
    assert.deepEqual(Array.from(grid.children).map(n=>n.getAttribute("data-program-node")),["scene","metric"]);
    assert.equal(el.querySelector("[data-program-node='metric'] dl")?.getAttribute("data-emphasis"),"strong");
    assert.equal(el.querySelector("[data-program-node='metric'] dd .bm-program-metric-unit")?.textContent?.trim(),"kg");
    assert.equal(el.querySelector("[data-program-node='title'] h6")?.textContent,"Inventory audit | 库存");
    assert.equal(el.querySelector("[data-program-node='formula'] [data-variant='formula']")?.textContent,"remaining = <script>12.8</script>");
    assert.equal(el.querySelector("script"),null);
    const toolbar=el.querySelector("[data-layout-role='toolbar']")!;assert.equal(toolbar.getAttribute("data-align"),"center");
    assert.equal(toolbar.getAttribute("role"),null,"visual toolbar must not falsely advertise ARIA toolbar keyboard rules");
    assert.equal(el.querySelector("[data-layout-role='cluster']")?.getAttribute("data-gap"),"normal");
    await React.act(async()=>el.querySelector<HTMLButtonElement>("[data-program-node='run'] button")?.click());
    assert.deepEqual(requests,[{...identity,expectedSequence:0,snapshot:initial,event:{type:"press",target:"run"}}]);
    const css=readFileSync(new URL("../src/components/agent-workspace/program-ui.css",import.meta.url),"utf8");
    assert.match(css,/@container\s*\(max-width:\s*640px\)[\s\S]*?data-layout="feature"[^}]*grid-template-columns:minmax\(0,1fr\)/);
    assert.match(css,/@media\s*\(pointer:\s*coarse\)/);assert.match(css,/data-program-reduced-motion="true"/);
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});

test("presentation environment measures the inner native container only on interaction and passes finite preference tokens",async()=>{
  const {programUiInteractionEnvironment}=await import("../src/components/agent-workspace/ProgramUiPresentationEnv");
  const container=dom.document.createElement("div");const program=dom.document.createElement("section");program.className="bm-program-ui";container.append(program);
  let width=360;
  program.getBoundingClientRect=()=>new dom.DOMRect(0,0,width,420);
  container.getBoundingClientRect=()=>new dom.DOMRect(0,0,2048,900);
  const request={...identity,expectedSequence:0,snapshot,event:{type:"press" as const,target:"run"}};
  for(const [w,containerClass] of [[360,"compact"],[480,"compact"],[640,"medium"],[768,"wide"],[1600,"wide"]] as const){
    width=w;
    const result=programUiInteractionEnvironment(container as unknown as HTMLElement,request,"dark","en",true);
    assert.equal(result.viewport.width,w);assert.equal(result.viewport.height,420);
    assert.deepEqual(result.presentation,{version:"1.0",theme:"dark",chromeLocale:"en",container:containerClass,density:w<=480?"compact":"comfortable",motion:"reduced"});
    assert.doesNotMatch(JSON.stringify(result.presentation),/fixture|codeHash|source|owner|secret/);
  }
});

test("native range keeps an immediate thumb draft and sends latest absolute value only after one receipt",async()=>{
 const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
 const owner={id:"94444444-4444-4444-8444-444444444448",username:"fixture",displayName:"Fixture"};
 const requests:{request:import("../src/components/agent-workspace/ProgramUiRenderer").ProgramUiInteractionRequest;continuous?:boolean}[]=[];
 const view=(value:number,sequence:number)=>{const s=structuredClone(snapshot);s.sequence=sequence;const node=s.output.view.nodes.find(n=>n.id==="slider");if(node?.kind==="slider")node.value=value;return s;};
 let current=view(3,0),pending=false,mode:"local"|"host"="local";
 const render=()=>root.render(<ProgramUiRenderer receipt={receipt} snapshot={current} pending={pending} executionMode={mode}
   onEvent={(request,continuous)=>requests.push({request,continuous})}/>);
 const input=()=>el.querySelector<HTMLInputElement>("[data-program-node='slider'] input")!;
 const change=(value:number)=>{const control=input();Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype,"value")!.set!.call(control,String(value));control.dispatchEvent(new dom.Event("input",{bubbles:true}));};
 const pointer=(type:string)=>{const e=new dom.Event(type,{bubbles:true,cancelable:true});Object.assign(e,{pointerId:9,button:0,isPrimary:true});input().dispatchEvent(e);};
 try{
  await React.act(async()=>{activatePrincipal(owner);render();});
  await React.act(async()=>{pointer("pointerdown");change(4);});
  assert.equal(requests.length,1);assert.equal(requests[0]!.continuous,true);
  pending=true;await React.act(async()=>render());
  assert.equal(input().disabled,false,"own native gesture must survive an in-flight request");
  await React.act(async()=>{change(6);change(9);});
  assert.equal(input().value,"9");assert.equal(el.querySelector(".bm-program-slider strong")?.textContent,"3");
  assert.match(el.querySelector(".bm-program-range-intent")?.textContent??"",/9/);
  assert.equal(requests.length,1);assert.equal(el.querySelector("button")?.disabled,true);
  await React.act(async()=>pointer("pointerup"));assert.equal(requests.length,1);
  current=view(4,1);pending=false;await React.act(async()=>render());
  assert.equal(requests.length,2);assert.deepEqual(requests[1]!.request.event,{type:"input",target:"slider",value:9});
  assert.equal(requests[1]!.request.expectedSequence,1);assert.equal(requests[1]!.continuous,false);
  current=view(9,2);await React.act(async()=>render());assert.equal(input().value,"9");assert.equal(el.querySelector(".bm-program-range-intent"),null);
  mode="host";await React.act(async()=>render());
  await React.act(async()=>{pointer("pointerdown");change(7);change(2);});
  assert.equal(requests.length,2,"Host must not send drag frames");assert.equal(input().value,"2");
  await React.act(async()=>pointer("pointerup"));assert.equal(requests.length,3);
  assert.deepEqual(requests[2]!.request.event,{type:"input",target:"slider",value:2});
  current=view(2,3);await React.act(async()=>render());
  await React.act(async()=>{pointer("pointerdown");change(8);pointer("pointercancel");});
  assert.equal(requests.length,3);assert.equal(input().value,"2");
 }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});

test("manual timeline scrub keeps the confirmed geometry separate; mismatch, cancellation and identity revoke do not replay",async()=>{
 const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
 const owner={id:"94444444-4444-4444-8444-444444444449",username:"fixture",displayName:"Fixture"};
 const events:import("../src/components/agent-workspace/ProgramUiRenderer").ProgramUiInteractionRequest[]=[];
 const proof={...receipt,interactionChecked:true as const,timelineChecked:true as const,timelineId:"time",geometryChanged:true as const,scenePresent:true as const,testedEvents:1,changedEvents:1,failedEvents:0};
 const view=(positionMs:number,sequence:number):ProgramUiSnapshot=>({...identity,sequence,output:{state:{positionMs},view:{root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:["time","scene"]},{id:"time",kind:"timeline",label:"Motion",durationMs:1000,positionMs},{id:"scene",kind:"scene",label:"Scene"}]},draw:[{sceneId:"scene",viewBox:[0,0,1000,10],commands:[{id:"dot",kind:"circle",cx:positionMs,cy:5,r:2}]}]}});
 let current=view(0,0),pending=false;
 const render=()=>root.render(<ProgramUiRenderer receipt={proof} snapshot={current} pending={pending} executionMode="local" onEvent={request=>events.push(request)}/>);
 const input=()=>el.querySelector<HTMLInputElement>("[data-program-timeline] input")!;
 const change=(value:number)=>{const control=input();Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype,"value")!.set!.call(control,String(value));control.dispatchEvent(new dom.Event("input",{bubbles:true}));};
 const pointer=(type:string)=>{const e=new dom.Event(type,{bubbles:true,cancelable:true});Object.assign(e,{pointerId:10,button:0,isPrimary:true});input().dispatchEvent(e);};
 try{
  await React.act(async()=>{activatePrincipal(owner);render();});
  await React.act(async()=>{pointer("pointerdown");change(100);});
  assert.equal(events.length,1);pending=true;await React.act(async()=>render());
  await React.act(async()=>{change(550);change(900);pointer("pointerup");});
  assert.equal(input().value,"900");assert.equal(el.querySelector("[data-program-shape='dot']")?.getAttribute("cx"),"0");
  assert.equal(events.length,1);
  current=view(100,1);pending=false;await React.act(async()=>render());
  assert.equal(events.length,2);assert.deepEqual(events[1]!.event,{type:"seek",target:"time",positionMs:900,origin:"manual"});
  // Different admitted value must not trigger an unbounded automatic replay.
  current=view(850,2);await React.act(async()=>render());assert.equal(input().value,"850");assert.equal(events.length,2);assert.equal(el.querySelector("[data-program-range-draft='true']"),null);
  await React.act(async()=>{change(750);});assert.equal(events.length,3,"keyboard/native input is one explicit seek");
  pending=true;await React.act(async()=>render());await React.act(async()=>change(600));
  await React.act(async()=>activatePrincipal({...owner,id:"94444444-4444-4444-8444-444444444450"}));
  assert.equal(el.querySelector("input"),null);
  current=view(750,3);pending=false;await React.act(async()=>render());
  assert.equal(events.length,3,"revoked queued seek is never replayed");
 }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});

test("native scene uses actual theme contrast for legacy neutral labels only, preserving authored geometry and colored data",async()=>{
 const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
 const state=structuredClone(snapshot);const draw=state.output.draw[0]!;
 draw.commands.push({id:"dark_label",kind:"text",x:10,y:12,text:"Axis",fill:"#475569"},{id:"data_label",kind:"text",x:15,y:30,text:"Series",fill:"#ff2200"},{id:"neutral_geom",kind:"rect",x:1,y:1,width:2,height:2,fill:"#475569"});
 const {getWorkspaceTheme}=await import("../src/themes/workspace-theme");
 const {programUiLabelPaint}=await import("../src/components/agent-workspace/program-ui-paint");
 try{
   await React.act(async()=>root.render(<ProgramUiRenderer receipt={receipt} snapshot={state} isDark/>));
   const palette=getWorkspaceTheme().dark;
   assert.equal(el.querySelector("[data-program-shape='dark_label']")?.getAttribute("fill"),programUiLabelPaint("#475569",palette));
   assert.equal(el.querySelector("[data-program-shape='dark_label']")?.getAttribute("fill"),palette.text);
   assert.equal(el.querySelector("[data-program-shape='data_label']")?.getAttribute("fill"),"#ff2200");
   assert.equal(el.querySelector("[data-program-shape='neutral_geom']")?.getAttribute("fill"),"#475569");
   await React.act(async()=>root.render(<ProgramUiRenderer receipt={receipt} snapshot={state} isDark={false}/>));
   assert.equal(el.querySelector("[data-program-shape='dark_label']")?.getAttribute("fill"),"#475569");
 }finally{await React.act(async()=>root.unmount());el.remove();}
});

test("continuous derived range value remains distinct from native step; no event on render",async()=>{
 const {programUiNearestRangeStep,formatProgramUiRangeValue}=await import("../src/components/agent-workspace/ProgramUiRangeControl");
 assert.equal(programUiNearestRangeStep(4.38,0,10,1),4);
 assert.equal(programUiNearestRangeStep(9.9,0,10,3),9);
 assert.equal(formatProgramUiRangeValue(4.380000000000003),"4.38");
 const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
 const s=structuredClone(snapshot);const node=s.output.view.nodes.find(n=>n.id==="slider");assert.ok(node?.kind==="slider");node.value=4.38;node.step=1;
 let calls=0;
 try{
   await React.act(async()=>{activatePrincipal({id:"94444444-4444-4444-8444-444444444445",username:"fixture",displayName:"Fixture"});root.render(<ProgramUiRenderer receipt={receipt} snapshot={s} executionMode="local" onEvent={()=>calls++}/>);});
   const input=el.querySelector<HTMLInputElement>("[data-program-node='slider'] input")!;
   assert.equal(input.value,"4");assert.match(input.getAttribute("aria-valuetext")??"",/4\.38/);
   assert.equal(el.querySelector(".bm-program-slider strong")?.textContent,"4.38");
   assert.equal(calls,0);assert.equal(node.value,4.38);
 }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});

test("local rejected drag keeps last acknowledged state and independent controls; no replay", {timeout:15000},async()=>{
 const {Worker:NodeWorker}=await import("node:worker_threads");
 const {OwnedProgramUiView}=await import("../src/components/agent-workspace/ProgramUiHostView");
 const {programUiArtifactDigest}=await import("@better-me/agent-contracts");
 const owner={id:"74444444-4444-4444-8444-444444444444",username:"fixture",displayName:"Fixture"};
 const base={artifactId:"drag_rejection_fixture",revision:1};
 const source="({state,event})=>{const x=event.type==='drag'?Math.max(10,event.x):state.x;const n=event.type==='press'?state.n+1:state.n;return {state:{x,n},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['add','metric','scene']},{id:'add',kind:'button',label:'Add'},{id:'metric',kind:'metric',label:'Count',value:String(n)},{id:'scene',kind:'scene',label:'Point'}]},draw:[{sceneId:'scene',viewBox:[0,0,100,100],commands:[{id:'dot',kind:'circle',cx:x,cy:40,r:2}],drag:{shapeId:'dot',label:'Move point',x,y:40}}]}}";
 const draft={kind:"program" as const,runtime:"quickjs-ui-v1" as const,source,initialState:{x:10,n:0},resources:[] as [],capabilities:[] as []};
 const codeHash=programUiArtifactDigest(draft,base);
 const initial:ProgramUiSnapshot={...base,codeHash,sequence:0,output:{state:{x:10,n:0},view:{root:"root",nodes:[{id:"root",kind:"stack",direction:"column",children:["add","metric","scene"]},{id:"add",kind:"button",label:"Add"},{id:"metric",kind:"metric",label:"Count",value:"0"},{id:"scene",kind:"scene",label:"Point"}]},draw:[{sceneId:"scene",viewBox:[0,0,100,100],commands:[{id:"dot",kind:"circle",cx:10,cy:40,r:2}],drag:{shapeId:"dot",label:"Move point",x:10,y:40}}]}};
 const block:ProgramUiBlock={kind:"program",artifact:{...draft,...base,codeHash},snapshot:initial,receipt:{...receipt,...base,codeHash,interactionChecked:true,buttonChanged:true,dragChecked:true,dragSceneId:"scene",dragShapeId:"dot",scenePresent:true,geometryChanged:true,testedEvents:2,changedEvents:2}};
 const binding={taskId:"ct_drag_rejection",replyId:"reply_drag",blockIndex:0};
 const storageKey="betterme.program-ui.snapshot.v1:"+JSON.stringify([owner.id,binding.taskId,binding.replyId,0,base.artifactId,1,codeHash]);
 let issued=0;const workerBefore=globalThis.Worker;
 class FixtureWorker{
   private worker=new NodeWorker(new URL("../../agent-host/tests/fixtures/program-ui-local-worker.ts",import.meta.url),{execArgv:["--import","tsx"],env:{}});
   private handlers=new Map<unknown,(data:unknown)=>void>();
   postMessage(value:unknown){issued++;this.worker.postMessage(value);}
   addEventListener(type:string,handler:(e:unknown)=>void){const wrapped=(data:unknown)=>handler(type==="message"?{data}:data);this.handlers.set(handler,wrapped);this.worker.on(type,wrapped);}
   removeEventListener(type:string,handler:unknown){const wrapped=this.handlers.get(handler);if(wrapped)this.worker.off(type,wrapped);}
   terminate(){void this.worker.terminate();}
 }
 Object.defineProperty(globalThis,"Worker",{configurable:true,writable:true,value:FixtureWorker});
 const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
 const seq=()=>el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence");
 const waitFor=async(fn:()=>boolean)=>{for(let n=0;n<130&&!fn();n++)await React.act(async()=>{await new Promise(r=>setTimeout(r,10));});assert.ok(fn(),"condition timeout");};
 const add=()=>Array.from(el.querySelectorAll("button")).find(b=>b.textContent==="Add")!;
 try{
   await React.act(async()=>{activatePrincipal(owner);root.render(<OwnedProgramUiView block={block} binding={binding} isDark={false} interactive interactiveDisabled={false} storageKey={storageKey} owner={owner.id} enableLocalRuntime/>);});
   await React.act(async()=>add().click());await waitFor(()=>seq()==="1");
   await React.act(async()=>el.querySelector('[data-program-drag-handle="dot"]')!.dispatchEvent(new dom.KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true,cancelable:true})));
   await waitFor(()=>Boolean(el.querySelector(".bm-program-error")));
   assert.equal(seq(),"1");assert.equal(issued,2);assert.equal(add().disabled,false);
   assert.equal(JSON.parse(dom.localStorage.getItem(storageKey)!).sequence,1);
   await React.act(async()=>add().click());await waitFor(()=>seq()==="2");
   assert.equal(issued,3);assert.equal(JSON.parse(dom.localStorage.getItem(storageKey)!).output.state.n,2);
 }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});dom.localStorage.removeItem(storageKey);el.remove();Object.defineProperty(globalThis,"Worker",{configurable:true,writable:true,value:workerBefore});}
});

for(const scenario of ["append","invalid-append","final-append","revoked-append"] as const)test("verified progressive region preserves accepted shared state: "+scenario,{timeout:15000},async t=>{
 const {Worker:NodeWorker}=await import("node:worker_threads");
 const {ActiveBridge}=await import("../src/components/agent-workspace/ProgramUiPreviewBridge");
 const {LiveStreamingReplyPreview}=await import("../src/components/agent-workspace/LiveStreamingReplyPreview");
 const {ProgramUiHostView}=await import("../src/components/agent-workspace/ProgramUiHostView");
 const {defaultFreeChatTaskClient}=await import("../src/services/free-chat-task-client");
 const {identityGenerationSnapshot}=await import("../src/lib/identity");
 const c=await import("@better-me/agent-contracts");
 const {createInitialExecutionState,applyExecutionEvent}=await import("../src/components/agent-visualizer/execution-state");
 const owner={id:"86666666-6666-4666-8666-666666666666",username:"fixture",displayName:"Fixture"},scopeKey="region-fixture";
 const taskId="ct_"+"8".repeat(32),attemptId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",base={artifactId:`program:${taskId}:1:0`,revision:1};
 const body=(count:number,bad=false)=>`({state,event})=>{const n=event.type==='press'?state.n+1:state.n;return {state:{n},tree:{kind:'stack',direction:'column',children:[{kind:'stack',direction:'column',key:'primary',children:[{kind:'button',key:'add',label:'Add'},{kind:'metric',key:'count',label:'Count',value:String(n${bad?'+1':''})}]}${count>=2?",{kind:'metric',key:'double',label:'Double',value:String(n*2)}":""}${count>=3?",{kind:'metric',key:'triple',label:'Triple',value:String(n*3)}":""}]}};}`;
 const initialTree=(count:number,bad=false)=>({kind:"stack",direction:"column",children:[
   {kind:"stack",direction:"column",key:"primary",children:[{kind:"button",key:"add",label:"Add"},{kind:"metric",key:"count",label:"Count",value:String(bad?4:3)}]},
   ...(count>=2?[{kind:"metric",key:"double",label:"Double",value:"6"}]:[]),
   ...(count>=3?[{kind:"metric",key:"triple",label:"Triple",value:"9"}]:[])
 ]});
 const make=(count:number,bad=false)=>{
   const candidateDigest=String(count).repeat(64),draft={kind:"program" as const,runtime:"quickjs-ui-v1" as const,projection:"tree-v1" as const,
     source:body(count,bad),initialState:{n:3},resources:[] as [],capabilities:[] as [],modelDraftDigest:candidateDigest,
     regionManifest:{coreHash:"a".repeat(64),regions:Array.from({length:count},(_,i)=>({key:"region"+i,hash:String(i+1).repeat(64)}))}};
   const codeHash=c.programUiArtifactDigest(draft,base);
   const block=c.ProgramUiBlockSchema.parse({kind:"program",artifact:{...draft,...base,codeHash},snapshot:{...base,codeHash,sequence:0,output:c.lowerProgramUiTree({state:{n:3},tree:initialTree(count,bad)})},
     receipt:{...receipt,...base,codeHash,interactionChecked:true,buttonChanged:true,testedEvents:1,changedEvents:1}});
   return {block,identity:{taskId,turn:1,attemptId,blockIndex:0,candidateDigest,codeHash}};
 };
 const first=make(1),second=make(2,scenario==="invalid-append"),third=make(3);
 const finalBlock=scenario==="invalid-append"?first.block:third.block;
 const user={id:"region-user",role:"user" as const,content:"Synthetic region task"},reply={id:"region-reply",role:"assistant" as const,content:"Synthetic answer",blocks:[finalBlock]};
 const now=new Date().toISOString();
 const running=c.FreeChatTaskSchema.parse({id:taskId,ownerId:owner.id,kind:"free_chat",workspaceKey:"companion:"+scopeKey,rootScopeKey:scopeKey,objective:user.content,status:"running",revision:2,createdAt:now,updatedAt:now,sourceFingerprint:"synthetic",turn:1,events:[],budget:c.FREE_CHAT_DEFAULT_BUDGET,usage:{modelCalls:1,toolCalls:0,activeMs:1},runtimeBinding:{id:"synthetic",label:"fixture",location:"local"},conversation:{messages:[user]}});
 const done=c.FreeChatTaskSchema.parse({...running,revision:3,status:"awaiting_answer",reply,conversation:{messages:[user,reply]}});
 let current=running,available=first,workerCount=0,workerClosed=0;const invocations:string[]=[];
 const fetchBefore=globalThis.fetch,workerBefore=globalThis.Worker;
 t.mock.method(defaultFreeChatTaskClient,"get",async()=>current);
 globalThis.fetch=async(input,init)=>{
   const url=new URL(String(input));assert.equal(init?.method,"GET");assert.match(url.pathname,/program-ui-preview$/);
   if(url.searchParams.get("candidateDigest")!==available.identity.candidateDigest)return new Response(null,{status:404});
   return Response.json(url.searchParams.has("codeHash")?available:{identity:available.identity});
 };
 class FixtureWorker{
   private worker:InstanceType<typeof NodeWorker>;private handlers=new Map<unknown,(data:unknown)=>void>();
   constructor(){workerCount++;this.worker=new NodeWorker(new URL("../../agent-host/tests/fixtures/program-ui-local-worker.ts",import.meta.url),{execArgv:["--import","tsx"],env:{}});}
   postMessage(value:unknown){const v=value as {input?:{event?:{type?:string}}};invocations.push(v.input?.event?.type??"unknown");if(scenario==="revoked-append"&&v.input?.event?.type==="init")return;this.worker.postMessage(value);}
   addEventListener(type:string,handler:(e:unknown)=>void){const wrapped=(data:unknown)=>handler(type==="message"?{data}:data);this.handlers.set(handler,wrapped);this.worker.on(type,wrapped);}
   removeEventListener(type:string,handler:unknown){const wrapped=this.handlers.get(handler);if(wrapped)this.worker.off(type,wrapped);}
   terminate(){workerClosed++;void this.worker.terminate();}
 }
 Object.defineProperty(globalThis,"Worker",{configurable:true,writable:true,value:FixtureWorker});
 const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
 const binding={taskId,replyId:reply.id,blockIndex:0};
 activatePrincipal(owner);
 const streamFor=(count:number,frame:typeof first)=>({...createInitialExecutionState({taskId,phase:"drafting"}),previewPrincipalId:owner.id,previewIdentityGeneration:identityGenerationSnapshot(),progressiveBlocks:[{type:"reply_block_progress" as const,taskId,attemptId,blockIndex:0,status:"awaiting_commit" as const,programCandidateDigest:frame.identity.candidateDigest,programRegionCount:count,seq:count,timestamp:now}]});
 const render=(count:number,frame:typeof first,committed=false)=>{const stream=streamFor(count,frame);root.render(<ActiveBridge scopeKey={scopeKey} latestUserId={user.id} stream={committed?null:stream} progress={c.freeChatAgUiProjection(committed?done:running)} generating={!committed} final={committed?{taskId,replyId:reply.id}:undefined}>
   {committed?<ProgramUiHostView block={finalBlock} binding={binding} isDark={false} interactive interactiveDisabled={false} scopeKey={scopeKey}/>:<LiveStreamingReplyPreview variant="companion" state={stream} isDark={false} t={z=>z} scopeKey={scopeKey}/>}
   <textarea defaultValue="retained draft"/>
 </ActiveBridge>);};
 const seq=()=>el.querySelector("[data-program-sequence]")?.getAttribute("data-program-sequence");
 const metric=(key:string)=>el.querySelector('[data-program-node="'+key+'"] dd')?.textContent;
 const button=()=>el.querySelector<HTMLButtonElement>('[data-program-node="add"] button')!;
 async function until(fn:()=>boolean){for(let i=0;i<180&&!fn();i++)await React.act(async()=>{await new Promise(r=>setTimeout(r,20));});assert.ok(fn(),"condition timeout");}
 try{
   // Web state reducer permits only a monotonic verified prefix, not stale or duplicate progress.
   const s1=streamFor(1,first),event2=streamFor(2,second).progressiveBlocks[0]!;
   const s2=applyExecutionEvent(s1,event2);assert.equal(s2.progressiveBlocks?.[0]?.programRegionCount,2);
   assert.equal(applyExecutionEvent(s2,{...s1.progressiveBlocks[0]!,seq:3}).progressiveBlocks?.[0]?.programRegionCount,2);
   assert.equal(applyExecutionEvent(s2,{...event2,seq:4,programCandidateDigest:"f".repeat(64)}).progressiveBlocks?.[0]?.programCandidateDigest,second.identity.candidateDigest);
   await React.act(async()=>render(1,first));await until(()=>Boolean(button()));
   await React.act(async()=>button().click());await until(()=>seq()==="1");assert.equal(metric("count"),"4");
   const oldButton=button(),draftBox=el.querySelector("textarea")!;draftBox.focus();draftBox.setSelectionRange(3,3);
   if(scenario!=="final-append"){
     available=second;await React.act(async()=>render(2,second));
     if(scenario==="revoked-append"){
       await until(()=>invocations.includes("init"));
       await React.act(async()=>activatePrincipal({...owner,id:"96666666-6666-4666-8666-666666666666"}));
       await until(()=>workerClosed>=2);assert.equal(el.querySelector('[data-testid="program-local-live-preview"]'),null);
       assert.equal(dom.localStorage.length,0);assert.deepEqual(invocations,["press","init"]);return;
     }
     if(scenario==="invalid-append"){
       await until(()=>Boolean(el.querySelector(".bm-program-error")));assert.equal(metric("double"),undefined);assert.equal(metric("count"),"4");assert.equal(seq(),"1");
       assert.equal(button().disabled,false);await React.act(async()=>button().click());await until(()=>seq()==="2");assert.equal(metric("count"),"5");
     }else{
       await until(()=>metric("double")==="8");assert.equal(seq(),"1");assert.equal(metric("count"),"4");
       assert.equal(button(),oldButton,"accepted region DOM remains mounted");assert.equal(dom.document.activeElement,draftBox);assert.equal(draftBox.selectionStart,3);
       await React.act(async()=>button().click());await until(()=>seq()==="2");assert.equal(metric("double"),"10");
     }
   }
   assert.equal(dom.localStorage.length,0,"uncommitted regional edits never persist");
   current=done;await React.act(async()=>render(3,third,true));
   await until(()=>seq()===(scenario==="final-append"?"1":"2"));assert.equal(metric("count"),scenario==="final-append"?"4":"5");
   if(scenario!=="invalid-append"){assert.equal(metric("triple"),scenario==="final-append"?"12":"15");assert.equal(metric("double"),scenario==="final-append"?"8":"10");}
   assert.equal(draftBox.value,"retained draft");
   assert.equal(invocations.filter(e=>e==="press").length,scenario==="final-append"?1:2,"never replay user event");
   assert.equal(invocations.filter(e=>e==="init").length,scenario==="append"?2:1);
   assert.ok(workerCount>=2);assert.ok(workerClosed>=1);
 }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});globalThis.fetch=fetchBefore;dom.localStorage.clear();el.remove();Object.defineProperty(globalThis,"Worker",{configurable:true,writable:true,value:workerBefore});}
});

test("semantic choices have stable keyboard semantics and selected state only from accepted sequence; progress and evidence are native",async()=>{
  const {lowerProgramUiTree}=await import("@better-me/agent-contracts");
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const owner={id:"99999999-9999-4999-8999-999999999999",username:"fixture",displayName:"Fixture"};
  const events:unknown[]=[];
  const output=(selected:string)=>lowerProgramUiTree({state:null,tree:{kind:"stack",direction:"column",children:[{kind:"stack",key:"mode",role:"choice",label:"Deployment mode",direction:"column",children:[{kind:"button",key:"canary",label:"Canary",selected:selected==="canary"},{kind:"button",key:"rolling",label:"Rolling",selected:selected==="rolling"},{kind:"button",key:"paused",label:"Paused",selected:false,disabled:true}]},{kind:"progress",label:"Checks complete",value:2,max:5,unit:"items"},{kind:"text",variant:"status",text:"Ready"},{kind:"text",variant:"evidence",language:"en-US",text:"Trace evidence."}]}});
  const initial={...identity,sequence:0,output:output("canary")};
  const next={...identity,sequence:1,output:output("rolling")};
  const render=(state:unknown=initial,pending=false)=>root.render(<ProgramUiRenderer receipt={receipt} snapshot={state} isDark pending={pending} onEvent={e=>events.push(e)}/>);
  try{
    await React.act(async()=>{activatePrincipal(owner);render();});
    const group=()=>el.querySelector('[role="radiogroup"]')!;
    const radio=(id:string)=>el.querySelector<HTMLButtonElement>(`[data-program-node="${id}"] [role="radio"]`)!;
    assert.equal(group().getAttribute("aria-label"),"Deployment mode");
    assert.equal(group().getAttribute("data-slot"),"radio-group");
    assert.equal(radio("canary").getAttribute("data-slot"),"radio-group-item");
    assert.ok(radio("canary").querySelector('[data-slot="radio-group-indicator"]'));
    assert.equal(radio("canary").getAttribute("aria-checked"),"true");assert.equal(radio("canary").tabIndex,0);
    assert.equal(radio("rolling").getAttribute("aria-checked"),"false");assert.equal(radio("rolling").tabIndex,-1);
    assert.equal(el.querySelector("progress")?.getAttribute("aria-label"),"Checks complete");
    assert.equal(el.querySelector("progress")?.getAttribute("value"),"2");
    assert.equal(el.querySelector("blockquote")?.textContent,"Trace evidence.");assert.equal(el.querySelector("blockquote")?.getAttribute("lang"),"en-US");assert.equal(el.querySelector("blockquote")?.getAttribute("role"),null);
    assert.match(el.querySelector('[role="status"]')?.textContent??"",/Ready/);
    await React.act(async()=>{radio("canary").focus();radio("canary").dispatchEvent(new dom.KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));});
    assert.equal(dom.document.activeElement,radio("rolling"));
    assert.deepEqual(events,[{...identity,expectedSequence:0,snapshot:initial,event:{type:"press",target:"rolling"}}]);
    assert.equal(radio("rolling").getAttribute("aria-checked"),"false");
    await React.act(async()=>render(initial,true));
    assert.equal(dom.document.activeElement,radio("rolling"));
    await React.act(async()=>radio("rolling").click());assert.equal(events.length,1);
    await React.act(async()=>render(next));
    assert.equal(radio("rolling").getAttribute("aria-checked"),"true");assert.equal(radio("rolling").tabIndex,0);
    await React.act(async()=>radio("rolling").click());assert.equal(events.length,1);
    // Disabled "paused" is skipped, and selection remains authoritative
    // until the next accepted Host projection.
    await React.act(async()=>radio("rolling").dispatchEvent(new dom.KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true})));
    assert.equal(dom.document.activeElement,radio("canary"));
    assert.equal(radio("rolling").getAttribute("aria-checked"),"true");
    assert.deepEqual(events[1],{...identity,expectedSequence:1,snapshot:next,event:{type:"press",target:"canary"}});
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});
