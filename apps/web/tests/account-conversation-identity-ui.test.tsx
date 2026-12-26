/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import {registerHooks} from "node:module";
import {Window} from "happy-dom";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context);}});
const dom=new Window({url:"https://account-conversation-race.invalid"});
for(const key of ["window","document","navigator","localStorage","sessionStorage","HTMLElement","HTMLTextAreaElement","HTMLButtonElement","HTMLInputElement","Element","Node","Event","CustomEvent","KeyboardEvent","MouseEvent","MutationObserver","requestAnimationFrame","cancelAnimationFrame","getComputedStyle"] as const)Object.defineProperty(globalThis,key,{value:(dom as unknown as Record<string,unknown>)[key],configurable:true,writable:true});
Object.defineProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT",{value:true,configurable:true,writable:true});
const React=await import("react");Object.defineProperty(globalThis,"React",{value:React,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {activatePrincipal}=await import("../src/lib/identity");
const {useAccountConversationDirectory}=await import("../src/components/agent-workspace/useAccountConversationDirectory");
const {AgentCompanion}=await import("../src/components/AgentCompanion");
const {BetterMeAgentProvider}=await import("../src/lib/betterme-agent/react");
const {createMemoryAgentRepository}=await import("../src/lib/betterme-agent/storage");
const {UiPreferencesProvider}=await import("../src/lib/ui-preferences");
const {AgentSidebarProvider,useAgentSidebar}=await import("../src/components/AgentSidebar");
const alice={id:"11111111-1111-4111-8111-111111111111",username:"fixture-a",displayName:"A"};
const bob={id:"22222222-2222-4222-8222-222222222222",username:"fixture-b",displayName:"B"};
const at="2026-12-24T01:00:00Z";
function page(owner:string,summary:boolean){
 const isA=owner===alice.id,title=isA?"A-private-title":"B-title";
 return {ownerId:owner,revision:1,viewRevision:"revision:"+owner,summaryOnly:summary,total:1,nextOffset:null,deletedIds:[],threads:[{id:isA?"legacy-a":"legacy-b",scopeTag:"companion",title,updatedAt:at,source:"legacy",restricted:false,messageCount:2,truncatedMessages:false,contentHash:"a".repeat(64),messages:summary?[]:[{id:"u",role:"user",content:isA?"A-private-user-body":"B-user-body"},{id:"r",role:"assistant",content:isA?"A-private-reply-body":"B-reply-body"}],inputMessage:"",pendingReferences:[],pendingAttachments:[]}]};
}
const originalFetch=globalThis.fetch;
async function flush(action?:()=>void){await React.act(async()=>{action?.();await Promise.resolve();await new Promise(resolve=>setTimeout(resolve,15));});}
function ownerAndSummary(input:RequestInfo|URL,init?:RequestInit){const url=new URL(String(input));return {url,owner:new Headers(init?.headers).get("X-BetterMe-Owner")??"",summary:url.searchParams.get("summary")==="1"};}
test("same mounted directory hook ignores late valid A headers after auth generation changes to B",async()=>{
 const node=document.createElement("div");document.body.append(node);const root=createRoot(node);
 let releaseA:((response:Response)=>void)|undefined;let oldSignal:AbortSignal|undefined;
 const writes:string[]=[];
 globalThis.fetch=async(input,init)=>{const {owner,summary}=ownerAndSummary(input,init);if(init?.method!=="GET")writes.push(String(init?.method));if(owner===alice.id){oldSignal=init?.signal??undefined;return new Promise(resolve=>{releaseA=resolve;});}return Response.json(page(owner,summary));};
 function Directory(){const state=useAccountConversationDirectory("fixture","fixture",true);return <div>{state.directory?.threads.map(thread=>thread.title).join(",")??"pending"}</div>;}
 try{
  await flush(()=>{activatePrincipal(alice);root.render(<Directory/>);});assert.ok(releaseA);assert.equal(node.textContent,"pending");
  await flush(()=>activatePrincipal(bob));assert.equal(node.textContent,"B-title");assert.equal(oldSignal?.aborted,true);
  await flush(()=>releaseA!(Response.json(page(alice.id,true))));
  assert.equal(node.textContent,"B-title");assert.doesNotMatch(node.textContent??"",/A-private/);assert.deepEqual(writes,[]);
 }finally{await flush(()=>root.unmount());node.remove();globalThis.fetch=originalFetch;activatePrincipal(undefined);dom.localStorage.clear();}
});
test("same browser companion selection/detail cannot display delayed A contents after switching to B",async()=>{
 const node=document.createElement("div");document.body.append(node);const root=createRoot(node);
 let releaseDetail:((response:Response)=>void)|undefined;let oldSignal:AbortSignal|undefined;const writes:string[]=[];
 let sends=0;
 globalThis.fetch=async(input,init)=>{const {url,owner,summary}=ownerAndSummary(input,init);
  if(url.pathname.endsWith("/conversations")){
   assert.equal(init?.method,"GET");
   if(owner===alice.id&&!summary){oldSignal=init?.signal??undefined;return new Promise(resolve=>{releaseDetail=resolve;});}
   return Response.json(page(owner,summary));
  }
  if(init?.method==="POST")writes.push(url.pathname);
  if(url.pathname.endsWith("/routing"))return Response.json({policy:{revision:0,mode:"legacy",preferred:"fixture",backups:[],allowApiBackups:false}});
  return Response.json({runtimes:[]});
 };
 const repositories=new Map([[alice.id,createMemoryAgentRepository()],[bob.id,createMemoryAgentRepository()]]);
 function OpenCompanion(){const sidebar=useAgentSidebar();const show=sidebar?.show;React.useEffect(()=>show?.("conversation","companion"),[show]);return null;}
 const render=(owner:typeof alice)=>root.render(<UiPreferencesProvider><BetterMeAgentProvider key={owner.id} workspaceKey="fixture" repository={repositories.get(owner.id)} deferInitialRouting><AgentSidebarProvider><OpenCompanion/><AgentCompanion workspaceKey="fixture" llmConfig={{provider:"ollama",baseUrl:"http://127.0.0.1:11434/v1",apiKey:"fixture-key",model:"fixture",temperature:0}} resume={null} onOpenWorkspace={()=>{}} onOpenAiConfig={()=>{}} sendChat={async()=>{sends++;throw Error("Unexpected model request");}}/></AgentSidebarProvider></BetterMeAgentProvider></UiPreferencesProvider>);
 const history=()=>node.querySelector<HTMLButtonElement>('[data-testid="agent-companion-thread-history"]')!;
 const row=(id:string)=>node.querySelector<HTMLButtonElement>(`[data-testid="thread-history-item-${id}"]`)!;
 try{
  await flush(()=>{activatePrincipal(alice);render(alice);});await flush();
  assert.ok(history());await flush(()=>history().click());await flush();
  assert.ok(row("legacy-a"),node.textContent??"");
  await flush(()=>row("legacy-a").click());assert.ok(releaseDetail,"A detail GET is in flight");
  await flush(()=>{activatePrincipal(bob);render(bob);});await flush();
  assert.equal(oldSignal?.aborted,true);
  await flush(()=>releaseDetail!(Response.json(page(alice.id,false))));
  assert.doesNotMatch(node.textContent??"",/A-private/);
  await flush(()=>history().click());await flush();assert.ok(row("legacy-b"));assert.equal(row("legacy-a"),null);
  await flush(()=>row("legacy-b").click());await flush();
  assert.match(node.textContent??"",/B-reply-body/);assert.doesNotMatch(node.textContent??"",/A-private/);
  assert.ok(node.querySelector(".bm-account-conversation-preview"));
  assert.equal(sends,0);assert.deepEqual(writes.filter(path=>/\/conversations$|\/tasks(?:\/|$)/.test(path)),[]);
 }finally{await flush(()=>root.unmount());node.remove();globalThis.fetch=originalFetch;activatePrincipal(undefined);dom.localStorage.clear();}
});
