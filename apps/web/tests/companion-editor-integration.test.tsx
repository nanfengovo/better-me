import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {registerHooks} from "node:module";
import {after,test} from "node:test";
import {Window} from "happy-dom";
import type {AgentChatRequest,ChatMessage} from "../src/services/agent-client";
registerHooks({load(url,context,nextLoad){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:nextLoad(url,context);}});
const dom=new Window({url:"http://j02-editor-qa.invalid"});
for(const key of ["window","document","HTMLElement","HTMLTextAreaElement","HTMLButtonElement","HTMLInputElement","Event","MouseEvent","KeyboardEvent","CustomEvent","Node","localStorage","sessionStorage","MutationObserver","getComputedStyle","requestAnimationFrame","cancelAnimationFrame"] as const)Object.defineProperty(globalThis,key,{value:(dom as unknown as Record<string,unknown>)[key],configurable:true,writable:true});
Object.defineProperty(globalThis,"navigator",{value:dom.navigator,configurable:true,writable:true});
Object.defineProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT",{value:true,configurable:true,writable:true});
const React=await import("react");Object.defineProperty(globalThis,"React",{value:React,configurable:true,writable:true});
const h=React.createElement,{createRoot}=await import("react-dom/client");
const {UiPreferencesProvider}=await import("../src/lib/ui-preferences");
const {AgentSidebarProvider}=await import("../src/components/AgentSidebar");
const {BetterMeAgentProvider}=await import("../src/lib/betterme-agent/react");
const {createMemoryAgentRepository}=await import("../src/lib/betterme-agent/storage");
const {AgentCompanion}=await import("../src/components/AgentCompanion");
const {activatePrincipal}=await import("../src/lib/identity");
const {ReplyDocumentBlocksSchema}=await import("@better-me/agent-contracts");
const block=ReplyDocumentBlocksSchema.parse([JSON.parse(readFileSync(new URL("./fixtures/j02-editor-composition.json",import.meta.url),"utf8"))])[0]!;
const now="2026-12-23T00:00:00.000Z",firstOwner="11111111-1111-4111-8111-111111111111",secondOwner="22222222-2222-4222-8222-222222222222";
const hostId="ct_"+"b".repeat(32),replyId="fixture-j02-committed";
let networkPosts=0;
const originalFetch=globalThis.fetch;
globalThis.fetch=async(_input,init)=>{if(init?.method==="POST")networkPosts++;if(String(_input).endsWith("/api/v1/agent/routing"))return Response.json({policy:{revision:0,mode:"legacy",preferred:"fixture",backups:[],allowApiBackups:false}});return Response.json({runtimes:[]});};
after(()=>{globalThis.fetch=originalFetch;activatePrincipal(undefined);});
async function flush(work?:()=>void){await React.act(async()=>{work?.();await Promise.resolve();await new Promise(resolve=>setTimeout(resolve,15));});}
function button(text:string){const b=[...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(x=>x.textContent?.trim()===text);assert.ok(b,"missing button "+text);return b;}
const composer=()=>dom.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="发送给 Agent"]')!;
const editor=(name:string)=>dom.document.querySelector<HTMLTextAreaElement>('[data-editor-node="'+name+'Draft"] textarea')!;
async function type(area:HTMLTextAreaElement,value:string){assert.ok(area);await flush(()=>{Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype,"value")!.set!.call(area,value);area.dispatchEvent(new dom.Event("input",{bubbles:true}));});}
const counts=(name:string)=>[...dom.document.querySelectorAll('[data-editor-check="'+name+'Draft"] li')].map(x=>x.getAttribute("data-passed"));
test("J02 actual companion local editor, isolated drafts, explicit stage and ordinary send",async()=>{
 const requests:AgentChatRequest[]=[];
 let releaseFeedback:((reply:ChatMessage)=>void)|undefined;
 const meta={source:"agent-host" as const,status:"ready" as const,provider:"ollama" as const,providerLabel:"fixture",model:"fixture",taskId:hostId,observedAt:now};
 function mount(owner:string){
  activatePrincipal({id:owner,username:"fixture",displayName:"Fixture"});
  const repo=createMemoryAgentRepository();
  dom.document.body.innerHTML='<div id="root"></div>';
  const root=createRoot(dom.document.querySelector("#root")! as unknown as Element);
  return {root,render:()=>root.render(h(UiPreferencesProvider,null,h(BetterMeAgentProvider,{workspaceKey:"j02-qa",repository:repo},h(AgentSidebarProvider,null,h(AgentCompanion,{workspaceKey:"j02-qa",llmConfig:{provider:"ollama",baseUrl:"http://127.0.0.1:11434/v1",apiKey:"fixture-key",model:"fixture",temperature:0},resume:null,onOpenWorkspace:()=>{},onOpenAiConfig:()=>{},sendChat:async request=>{requests.push(request);return requests.length===1||requests.at(-1)?.messages.at(-1)?.content==="合成训练夹具"?{id:replyId,role:"assistant",content:"合成测试答复，不是真实模型",blocks:[block],meta,createdAt:now}:await new Promise<ChatMessage>(resolve=>{releaseFeedback=resolve;});}})))))};
 }
 let app=mount(firstOwner);
 try{
  await flush(app.render);
  await type(composer(),"合成训练夹具");
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
  await flush();
  assert.equal(requests.length,1,dom.document.body.textContent??"");
  assert.ok(editor("fms")&&!editor("fms").readOnly,"verified committed latest reply has real editor");
  await type(editor("fms"),"API v2 is delayed.");
  assert.deepEqual(counts("fms"),["false","true"]);
  editor("fms").focus();editor("fms").setSelectionRange(editor("fms").value.length,editor("fms").value.length);
  await flush(()=>button("插入 FMS 词块").click());
  assert.equal(editor("fms").value,"API v2 is delayed. postponed from Wednesday to Friday");
  assert.deepEqual(counts("fms"),["true","true"]);
  await flush(()=>button("SQL 性能日报").click());
  await type(editor("sql"),"Latency rose from 800 ms to 2.4 s.");
  assert.deepEqual(counts("sql"),["true","true"]);
  await flush(()=>button("FMS 延期通知").click());
  assert.match(editor("fms").value,/Friday/);
  await type(composer(),"已经存在的独立未发送草稿");
  await flush(()=>button("将 FMS 草稿放入输入框").click());
  assert.equal(composer().value,"已经存在的独立未发送草稿","stage must not overwrite existing composer");
  await type(composer(),"");
  await flush(()=>button("将 FMS 草稿放入输入框").click());
  assert.ok(composer().value.endsWith(editor("fms").value));assert.match(composer().value,/FMS 延期通知/);assert.doesNotMatch(composer().value,/2\.4 s/);
  assert.equal(requests.length,1);assert.equal(networkPosts,0,"stage/local edit zero requests");
  // User edits the staged composer before explicit Send. This value, not
  // stale draft or default sample, must be the user message.
  const edited=composer().value+" (user edited)";
  await type(composer(),edited);
  await flush(()=>dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());
  await flush();
  assert.equal(requests.length,2);assert.equal(requests[1]!.messages.at(-1)?.content,edited);
  assert.ok(releaseFeedback,"the next reply is deliberately still running");
  assert.equal(composer().disabled,false);
  await type(composer(),"正在运行也能编辑下一轮草稿");
  const enter=new dom.KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true});
  await flush(()=>composer().dispatchEvent(enter));
  assert.equal(enter.defaultPrevented,false,"busy Enter is a newline, never silently swallowed");
  assert.equal(requests.length,2,"no duplicate model call");
  assert.ok(button("将 FMS 草稿放入输入框").disabled,"active task forbids staging into composer");
  const localBefore=editor("fms").value;
  await type(editor("fms"),localBefore+" Local exercise edit.");
  assert.match(editor("fms").value,/Local exercise edit/,"committed local editor stays usable while another reply runs");
  assert.equal(networkPosts,0);
  await flush(()=>releaseFeedback!({id:"fixture-feedback",role:"assistant",content:"合成批改回执，不代表英语等级",meta,createdAt:now}));
  await flush();
  assert.equal(composer().value,"正在运行也能编辑下一轮草稿","completion keeps the independent unsent draft");
  assert.equal(requests[1]!.context,undefined,"no real resume or other materials shared");
  assert.ok(button("将 FMS 草稿放入输入框").disabled,"historical committed reply cannot stage a new turn");
  // The local editor draft remains independently saved for the old reply.
  assert.match(editor("fms").value,/Friday/);
  await flush(()=>app.root.unmount());
  app=mount(firstOwner);await flush(app.render);
  assert.match(editor("fms").value,/Friday/,"same owner+reply draft restored on remount");
  await flush(()=>button("SQL 性能日报").click());assert.match(editor("sql").value,/2\.4 s/);
  await flush(()=>app.root.unmount());
  app=mount(secondOwner);await flush(app.render);
  assert.equal(dom.document.querySelector('[data-editor-node="fmsDraft"]'),null,"another owner cannot restore original chat");
  await type(composer(),"合成训练夹具");await flush(()=>dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());await flush();
  assert.equal(editor("fms").value,"","same reply ID and workspace for another owner do not restore prior draft");
  await type(editor("fms"),"other owner text");
  await flush(()=>app.root.unmount());app=mount(firstOwner);await flush(app.render);
  if(!editor("fms")&&!editor("sql")){await type(composer(),"合成训练夹具");await flush(()=>dom.document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')!.click());await flush();}
  if(editor("sql"))await flush(()=>button("FMS 延期通知").click());
  assert.match(editor("fms").value,/Friday/,"another owner's edits cannot overwrite original account draft");
 }finally{await flush(()=>app.root.unmount());activatePrincipal(undefined);}
});
