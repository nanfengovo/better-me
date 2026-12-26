/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {Window} from "happy-dom";
import {AgentExecutionEventSchema,OfflineHtmlAppBlockSchema,OfflineHtmlAppPreviewBlockSchema,OfflineHtmlPreviewReadIdentitySchema,TaskAgUiProjectionSchema,offlineHtmlAppDigest,offlineHtmlAppPreviewDigest,serializeOfflineHtmlStaticPreview,type OfflineHtmlStaticPreview,type AgentExecutionEvent} from "@better-me/agent-contracts";

const dom=new Window({url:"https://offline-preview-fixture.invalid/?offlineHtmlPreview=static"});
const React=await import("react");
for(const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,Event:dom.Event,React,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const {createRoot}=await import("react-dom/client");
const {activatePrincipal,invalidateIdentity}=await import("../src/lib/identity");
const {OfflineHtmlAppPreview,OfflineHtmlAppPreviewSurface}=await import("../src/components/agent-workspace/OfflineHtmlAppPreview");
const owner={id:"11111111-1111-4111-8111-111111111111",username:"fixture",displayName:"Fixture"};
const scope={ownerId:owner.id,taskId:"ct_"+"a".repeat(32),turn:1,attemptId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",artifactId:"offline_fixture",revision:1};
const staticPreview:OfflineHtmlStaticPreview={roots:["heading","body"],nodes:[
  {id:"heading",kind:"element" as const,tag:"h2",attrs:{},style:{},children:["headingText"]},
  {id:"headingText",kind:"text" as const,text:"Offline visual"},
  {id:"body",kind:"element" as const,tag:"p",attrs:{},style:{},children:["bodyText"]},
  {id:"bodyText",kind:"text" as const,text:"<img src=https://example.invalid/no />"},
]};
const content:ArtifactContent={...scope,version:"offline-html-app-v1" as const,title:"Visual experiment",html:'<!doctype html><script>/* RAW_SOURCE_ONLY_MARKER */</script><h2>Original bundle</h2>',staticPreview,
  requiredIsolation:"network-and-resource-isolated-browser" as const,resources:[] as [],capabilities:[] as []};
type ArtifactContent=Parameters<typeof offlineHtmlAppDigest>[0];
const makePrivateBlock=(candidate:ArtifactContent=content)=>{
  const codeHash=offlineHtmlAppDigest(candidate);
  const {artifactId,ownerId,taskId,turn,attemptId,revision}=candidate;
  return {kind:"offline_html_app",artifact:{...candidate,codeHash},receipt:{artifactId,ownerId,taskId,turn,attemptId,revision,codeHash,version:"offline-html-app-v1",status:"static_checked",execution:"blocked_pending_isolation",preview:"static_admitted"}};
};
const makeBlock=(candidate:ArtifactContent=content)=>{
  const privateBlock=makePrivateBlock(candidate);
  const {html,...unsigned}=privateBlock.artifact;
  const publicUnsigned={...unsigned,sourceHash:createHash("sha256").update(html,"utf8").digest("hex")};
  const previewHash=offlineHtmlAppPreviewDigest(publicUnsigned);
  return {kind:"offline_html_app",artifact:{...publicUnsigned,previewHash},receipt:{...privateBlock.receipt,previewHash}};
};
const privateBlock=makePrivateBlock();
const block=makeBlock();
const authorityFor=(preview:ReturnType<typeof makeBlock>)=>{
  const {artifactId,ownerId,taskId,turn,attemptId,revision,codeHash,previewHash}=preview.artifact;
  return {artifactId,ownerId,taskId,turn,attemptId,revision,codeHash,previewHash,scopeKey:"disposable-source-free",sourceFree:true};
};
const authority=authorityFor(block);

test("static preview mounts only the renderer-serialized typed tree in an opaque, scriptless, no-bridge frame",async()=>{
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const fetchBefore=globalThis.fetch;let requests=0;
  globalThis.fetch=async()=>{requests++;throw Error("no fetch expected");};
  try{
    assert.ok(OfflineHtmlAppPreviewBlockSchema.safeParse(block).success);
    assert.equal("html" in block.artifact,false);
    await React.act(async()=>{activatePrincipal(owner);root.render(<OfflineHtmlAppPreviewSurface block={block} authority={authority} active devEnabled/>);});
    const iframe=el.querySelector("iframe")!;
    assert.ok(iframe,"authorized static preview creates a real native iframe");
    assert.equal(iframe.getAttribute("sandbox"),"","no allow-scripts, allow-same-origin, forms, popups or top navigation permission");
    assert.equal(iframe.getAttribute("src"),null,"there is no external navigation destination");
    assert.equal(iframe.getAttribute("referrerpolicy"),"no-referrer");
    const doc=iframe.getAttribute("srcdoc")!;
    assert.equal(doc,serializeOfflineHtmlStaticPreview(staticPreview));
    assert.match(doc,/default-src 'none'/);assert.match(doc,/script-src 'none'/);
    assert.match(doc,/Offline visual/);assert.match(doc,/&lt;img/);
    assert.doesNotMatch(doc,/RAW_SOURCE_ONLY_MARKER|<script\b|Original bundle/);
    assert.doesNotMatch(el.innerHTML,/RAW_SOURCE_ONLY_MARKER/);
    assert.match(el.textContent??"",/静态预览.*未运行模型脚本/s);
    const before=iframe.getAttribute("srcdoc");
    const message=new dom.MessageEvent("message",{data:{method:"workspace/runTool",params:{tool:"unknown"}},origin:"null"});
    await React.act(async()=>{dom.dispatchEvent(message);});
    assert.equal(el.querySelector("iframe")?.getAttribute("srcdoc"),before);assert.equal(requests,0);
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();globalThis.fetch=fetchBefore;}
});

test("static preview rejects mismatched identity, altered content, unsafe typed projections, default runtime and source-bearing tasks",async()=>{
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  try{
    await React.act(async()=>activatePrincipal(owner));
    // Every case mounts from a fresh explicitly owned surface. No dynamic bundle
    // is exposed even when a synthetic producer recomputes its public hash.
    const denied=async(candidate:unknown,scopeAuthority=authority,active=true,devEnabled=true)=>{
      await React.act(async()=>root.render(null));
      await React.act(async()=>root.render(<OfflineHtmlAppPreviewSurface block={candidate} authority={scopeAuthority} active={active} devEnabled={devEnabled}/>));
      assert.equal(el.querySelector("iframe"),null);
      assert.doesNotMatch(el.innerHTML,/RAW_SOURCE_ONLY_MARKER/);
    };
    await denied(block,{...authority,taskId:"ct_"+"b".repeat(32)});
    await denied(block,{...authority,attemptId:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"});
    await denied(block,{...authority,codeHash:"b".repeat(64)});
    await denied(block,{...authority,previewHash:"b".repeat(64)});
    assert.ok(OfflineHtmlAppBlockSchema.safeParse(privateBlock).success);
    await denied(privateBlock); // even the legitimate private Host block is not a browser projection.
    await denied(block,{...authority,sourceFree:false});
    await denied(block,authority,false);
    await denied(block,authority,true,false);
    const altered={...block,artifact:{...block.artifact,html:"RAW_SOURCE_ONLY_MARKER"}};
    await denied(altered);
    const tampered=structuredClone(block);const changed=tampered.artifact.staticPreview.nodes[1]!;
    if(changed.kind!=="text")throw Error("fixture");changed.text="changed preview";
    await denied(tampered);
    await denied({...block,artifact:{...block.artifact,sourceHash:"b".repeat(64)}});
    const {previewHash:_prior,...changedPublic}=tampered.artifact;
    const changedHash=offlineHtmlAppPreviewDigest(changedPublic);
    const selfSealed={...tampered,artifact:{...changedPublic,previewHash:changedHash},receipt:{...tampered.receipt,previewHash:changedHash}};
    await denied(selfSealed); // a public rehash cannot change the trusted authority.
    for(const key of ["onclick","src","href"]){
      const invalidContent=structuredClone(content);
      const evil=invalidContent.staticPreview.nodes[0]!;
      if(evil.kind!=="element")throw Error("fixture");
      evil.attrs[key]="https://example.invalid/leak";
      const forged=makeBlock(invalidContent);
      await denied(forged,authorityFor(forged));
    }
    const cssContent=structuredClone(content);
    const evilStyle=cssContent.staticPreview.nodes[0]!;
    if(evilStyle.kind!=="element")throw Error("fixture");
    evilStyle.style["background-color"]="url(https://example.invalid/leak)";
    const cssForged=makeBlock(cssContent);await denied(cssForged,authorityFor(cssForged));
    const oversized={...content,staticPreview:{roots:["heading"],nodes:Array.from({length:301},(_,i)=>({id:`node-${i}`,kind:"text" as const,text:"x"}))}};
    const tooMany=makeBlock(oversized);await denied(tooMany,authorityFor(tooMany));
    const executable={...block,receipt:{...block.receipt,execution:"admitted"}};
    await denied(executable);
    const unverified={...block,receipt:{...block.receipt,status:"pending"}};
    await denied(unverified);
    await React.act(async()=>root.render(<OfflineHtmlAppPreview block={block} authority={authority} active/>));
    assert.equal(el.querySelector("iframe"),null,"URL query alone must not enable the production entry");
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});

test("owner/epoch, active lease and scope changes remove the mounted static document; stale admission cannot restore it",async()=>{
  const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
  const render=(currentAuthority=authority,active=true)=>root.render(<OfflineHtmlAppPreviewSurface block={block} authority={currentAuthority} active={active} devEnabled/>);
  try{
    await React.act(async()=>{activatePrincipal(owner);render();});assert.ok(el.querySelector("iframe"));
    await React.act(async()=>render(authority,false));assert.equal(el.querySelector("iframe"),null);
    await React.act(async()=>render());assert.equal(el.querySelector("iframe"),null,"revoked mount cannot implicitly restart");
    await React.act(async()=>root.render(null));await React.act(async()=>render());assert.ok(el.querySelector("iframe"));
    await React.act(async()=>render({...authority,scopeKey:"new-scope"}));assert.equal(el.querySelector("iframe"),null,"authority may not be rebound within a mounted surface");
    await React.act(async()=>render());assert.equal(el.querySelector("iframe"),null,"old scope restore requires a separately admitted mount");
    await React.act(async()=>{root.render(null);});await React.act(async()=>render());assert.ok(el.querySelector("iframe"));
    await React.act(async()=>invalidateIdentity());assert.equal(el.querySelector("iframe"),null);
    await React.act(async()=>activatePrincipal(owner));assert.equal(el.querySelector("iframe"),null,"same-account re-auth does not revive prior lease");
    await React.act(async()=>root.render(null));await React.act(async()=>render());assert.ok(el.querySelector("iframe"));
    await React.act(async()=>activatePrincipal({...owner,id:"22222222-2222-4222-8222-222222222222"}));assert.equal(el.querySelector("iframe"),null);
  }finally{await React.act(async()=>{root.unmount();activatePrincipal(undefined);});el.remove();}
});


const liveBlock=makeBlock({...content,revision:3});
const liveAuthority=(ttl=15000)=>OfflineHtmlPreviewReadIdentitySchema.parse({...authorityFor(liveBlock),expiresAt:Date.now()+ttl});
const liveProgress=(revision=3)=>TaskAgUiProjectionSchema.parse({taskId:scope.taskId,status:"running",revision,usage:{modelCalls:1,toolCalls:0,activeMs:1},cursor:0,action:"answer"});
const liveUserId="fixture-user";
const liveScope={taskId:scope.taskId,turn:scope.turn,ownerId:owner.id,rootScopeKey:authority.scopeKey,latestUserId:liveUserId};
const event=(fields:Record<string,unknown>,seq=1)=>AgentExecutionEventSchema.parse({taskId:scope.taskId,seq,timestamp:new Date().toISOString(),...fields});
const waitFor=async(fn:()=>boolean)=>{for(let n=0;n<100&&!fn();n++)await React.act(async()=>{await new Promise(r=>setTimeout(r,10));});assert.ok(fn(),"condition timeout");};

for(const end of ["model-finish","disconnect"] as const)test("only a real authenticated SSE ready token causes one exact read pair, then "+end+" retires it",async()=>{
 const {OfflineHtmlAppLiveSurface,OfflineHtmlAppLivePreview}=await import("../src/components/agent-workspace/OfflineHtmlAppLivePreview");
 const {identityGenerationSnapshot}=await import("../src/lib/identity");
 const {createInitialExecutionState,applyExecutionEvent}=await import("../src/components/agent-visualizer/execution-state");
 const {streamTaskExecutionEvents}=await import("../src/services/acp-client");
 const fetchBefore=globalThis.fetch,verifiedAuthority=liveAuthority();
 const calls:Array<{path:string;params:URLSearchParams;method:string;owner:string|null;cache?:RequestCache}>=[];
 globalThis.fetch=async(input,init)=>{
   const url=new URL(String(input));calls.push({path:url.pathname,params:url.searchParams,method:init?.method??"",owner:new Headers(init?.headers).get("X-BetterMe-Owner"),cache:init?.cache});
   return Response.json(url.searchParams.has("previewHash")?{block:liveBlock,authority:verifiedAuthority}:{identity:verifiedAuthority});
 };
 const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
 activatePrincipal(owner);
 let state={...createInitialExecutionState({taskId:scope.taskId,phase:"drafting"}),previewPrincipalId:owner.id,previewIdentityGeneration:identityGenerationSnapshot()};
 let progress=liveProgress(2);
 const render=(dev=true,generating=true)=>root.render(<React.StrictMode>{dev?<OfflineHtmlAppLiveSurface scopeKey={authority.scopeKey} latestUserId={liveUserId} stream={state} progress={progress} generating={generating}/>:<OfflineHtmlAppLivePreview scopeKey={authority.scopeKey} latestUserId={liveUserId} stream={state} progress={progress} generating={generating}/>}</React.StrictMode>);
 const sseAbort=new AbortController(),started=Promise.withResolvers<void>();let sse:ReadableStreamDefaultController<Uint8Array>|undefined;
 const body=new ReadableStream<Uint8Array>({start(controller){sse=controller;}});
 const observation=streamTaskExecutionEvents(scope.taskId,observed=>{state=applyExecutionEvent(state,observed) as typeof state;render();},{
   signal:sseAbort.signal,offlineHtmlPreview:liveScope,fetch:async()=>{started.resolve();return new Response(body,{headers:{"Content-Type":"text/event-stream"}});},
 });
 const send=(e:AgentExecutionEvent)=>sse!.enqueue(new TextEncoder().encode("data: "+JSON.stringify(e)+"\n\n"));
 try{
   await started.promise;
   await React.act(async()=>render(false));assert.equal(calls.length,0,"production entry remains off");
   await React.act(async()=>{root.render(null);});await React.act(async()=>render());
   // A raw record outside the authenticated transport is not authority.
   await React.act(async()=>{state=applyExecutionEvent(state,event({type:"offline_html_preview",status:"ready",identity:verifiedAuthority})) as typeof state;render();});
   assert.equal(calls.length,0);assert.equal(state.offlineHtmlPreview,undefined);
   await React.act(async()=>send(event({type:"offline_html_preview",status:"ready",identity:verifiedAuthority})));
   await waitFor(()=>Boolean(state.offlineHtmlPreview?.active));assert.equal(calls.length,0,"ready revision3 cannot read the stale start2 revision");
   await React.act(async()=>{progress=liveProgress(3);render();});await waitFor(()=>Boolean(el.querySelector("iframe")));
   assert.equal(calls.length,2,"only a single metadata discovery and exact read, despite StrictMode");
   for(const call of calls){
     assert.equal(call.path,`/api/v1/agent/tasks/${scope.taskId}/offline-html-preview`);assert.equal(call.method,"GET");assert.equal(call.owner,owner.id);assert.equal(call.cache,"no-store");
     assert.equal(call.params.get("turn"),String(scope.turn));assert.equal(call.params.get("revision"),"3");
   }
   assert.equal(calls[0]!.params.has("codeHash"),false);
   for(const field of ["attemptId","artifactId","codeHash","previewHash"] as const)assert.equal(calls[1]!.params.get(field),verifiedAuthority[field]);
   assert.match(el.textContent??"",/临时安全静态预览.*未提交/);assert.equal(dom.localStorage.length,0);assert.doesNotMatch(el.innerHTML,/RAW_SOURCE_ONLY_MARKER/);
   if(end==="disconnect"){
     await React.act(async()=>{sse!.close();await observation;});
     assert.equal(el.querySelector("iframe"),null,"actual SSE EOF immediately retracts a shown preview without new props");
   }else{
     // The task is still running and its TTL is unexpired, but model_finished
     // is an attempt boundary and must immediately remove the visible iframe.
     await React.act(async()=>send(event({type:"model_finished",ok:true},2)));
     await waitFor(()=>el.querySelector("iframe")===null);
     await React.act(async()=>send(event({type:"offline_html_preview",status:"ready",identity:verifiedAuthority},3)));
     await React.act(async()=>{await new Promise(r=>setTimeout(r,30));});
   }
   assert.equal(el.querySelector("iframe"),null);assert.equal(calls.length,2,"no static preview survives a finished attempt or disconnected SSE");
 }finally{await React.act(async()=>{sseAbort.abort();try{sse?.close();}catch{/* Already cancelled. */}await observation;root.unmount();activatePrincipal(undefined);});el.remove();globalThis.fetch=fetchBefore;dom.localStorage.clear();}
});

for(const scenario of ["late-owner","late-terminal","late-revision","late-retry","late-revoke","late-disconnect","wrong-authority","expired","discovery-404","revoked-read","wrong-content-type","oversize","disconnect-after-display"] as const)test("live preview exact ready lease: "+scenario,{timeout:7000},async()=>{
 const {OfflineHtmlAppLiveSurface}=await import("../src/components/agent-workspace/OfflineHtmlAppLivePreview");
 const {identityGenerationSnapshot}=await import("../src/lib/identity");
 const {createInitialExecutionState,applyExecutionEvent}=await import("../src/components/agent-visualizer/execution-state");
 const {beginOfflineHtmlPreviewTransport}=await import("../src/lib/offline-html-preview-transport");
 const transport=await (async()=>{activatePrincipal(owner);return beginOfflineHtmlPreviewTransport(liveScope)!;})();
 const verifiedAuthority=liveAuthority(scenario==="expired"?350:15000);
 let calls=0,secondSignal:AbortSignal|undefined,oversizeCancelled=false;
 const response=Promise.withResolvers<Response>(),started=Promise.withResolvers<void>();
 const fetchBefore=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
   calls++;const url=new URL(String(input));
   if(!url.searchParams.has("previewHash")){
     if(scenario==="discovery-404")return Response.json({error:"not_available"},{status:404});
     if(scenario==="wrong-content-type")return new Response(JSON.stringify({identity:verifiedAuthority}),{headers:{"Content-Type":"text/plain"}});
     if(scenario==="oversize")return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(65*1024));},cancel(){oversizeCancelled=true;}}),{headers:{"Content-Type":"application/json"}});
     return Response.json({identity:verifiedAuthority});
   }
   secondSignal=init?.signal??undefined;started.resolve();
   if(scenario.startsWith("late-"))return response.promise;
   if(scenario==="wrong-authority")return Response.json({block:liveBlock,authority:{...verifiedAuthority,scopeKey:"other-scope"}});
   if(scenario==="revoked-read")return Response.json({error:"not_available"},{status:404});
   return Response.json({block:liveBlock,authority:verifiedAuthority});
 };
 const el=dom.document.createElement("div");dom.document.body.append(el);const root=createRoot(el as unknown as HTMLElement);
 let state={...createInitialExecutionState({taskId:scope.taskId,phase:"drafting"}),previewPrincipalId:owner.id,previewIdentityGeneration:identityGenerationSnapshot()};
 const ready=event({type:"offline_html_preview",status:"ready",identity:verifiedAuthority});
 if(ready.type!=="offline_html_preview")throw Error("fixture");
 assert.ok(transport.bind(ready));state=applyExecutionEvent(state,ready) as typeof state;
 let progress=liveProgress(),generating=true;
 const render=()=>root.render(<OfflineHtmlAppLiveSurface scopeKey={authority.scopeKey} latestUserId={liveUserId} stream={state} progress={progress} generating={generating}/>);
 try{
   await React.act(async()=>render());
   if(scenario.startsWith("late-")){
     await started.promise;
     await React.act(async()=>{
       if(scenario==="late-owner")activatePrincipal({...owner,id:"22222222-2222-4222-8222-222222222222"});
       if(scenario==="late-terminal"){progress={...progress,status:"awaiting_answer"};generating=false;}
       if(scenario==="late-revision")progress=liveProgress(4);
       if(scenario==="late-retry")state=applyExecutionEvent(state,event({type:"phase",phase:"thinking"},2)) as typeof state;
       if(scenario==="late-revoke"){
         const revoked=event({type:"offline_html_preview",status:"revoked"},2);
         if(revoked.type!=="offline_html_preview")throw Error("fixture");assert.ok(transport.bind(revoked));state=applyExecutionEvent(state,revoked) as typeof state;
       }
       if(scenario==="late-disconnect")transport.close();
       render();
     });
     assert.ok(secondSignal?.aborted,"exact read cancels with current scope/connection");
     await React.act(async()=>response.resolve(Response.json({block:liveBlock,authority:verifiedAuthority})));
     assert.equal(el.querySelector("iframe"),null);assert.equal(calls,2);return;
   }
   if(["wrong-authority","revoked-read","wrong-content-type","oversize","discovery-404"].includes(scenario)){
     await waitFor(()=>calls===(["wrong-authority","revoked-read"].includes(scenario)?2:1));
     await React.act(async()=>{await new Promise(r=>setTimeout(r,50));});
     assert.equal(el.querySelector("iframe"),null);assert.equal(calls,["wrong-authority","revoked-read"].includes(scenario)?2:1,"failed ready lease is never polled or retried");
     if(scenario==="oversize")assert.ok(oversizeCancelled,"oversized streaming response is cancelled before buffering");
     return;
   }
   await waitFor(()=>Boolean(el.querySelector("iframe")));
   if(scenario==="expired")await waitFor(()=>el.querySelector("iframe")===null);
   else{
     // Close the real local transport without a new React prop/terminal status.
     await React.act(async()=>transport.close());
     assert.equal(el.querySelector("iframe"),null,"connection lifetime alone immediately revokes the visible projection");
     const second=beginOfflineHtmlPreviewTransport(liveScope)!;
     const replay=event({type:"offline_html_preview",status:"ready",identity:verifiedAuthority},2);
     if(replay.type!=="offline_html_preview")throw Error("fixture");second.bind(replay);
     await React.act(async()=>{state=applyExecutionEvent(state,replay) as typeof state;render();});
     assert.equal(el.querySelector("iframe"),null,"reconnect replay does not restore old attempt");await React.act(async()=>second.close());
   }
   assert.equal(calls,2);
 }finally{await React.act(async()=>{response.resolve(Response.json({block:liveBlock,authority:verifiedAuthority}));transport.close();root.unmount();activatePrincipal(undefined);});el.remove();globalThis.fetch=fetchBefore;dom.localStorage.clear();}
});
