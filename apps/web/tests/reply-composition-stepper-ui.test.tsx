/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context);}});
const dom=new Window({url:"https://stepper-qa.invalid"});
for(const key of ["window","document","navigator","localStorage","HTMLElement","HTMLTextAreaElement","HTMLButtonElement","Event","KeyboardEvent","Element","Node","CustomEvent"] as const)Object.defineProperty(globalThis,key,{value:(dom as unknown as Record<string,unknown>)[key],configurable:true,writable:true});
const React=await import("react");Object.defineProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT",{value:true,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {ReplyDocumentBlock}=await import("../src/components/agent-workspace/ReplyDocumentBlock");
const {AgentMarkdownRenderer}=await import("../src/components/AgentMarkdownRenderer");
const {activatePrincipal}=await import("../src/lib/identity");
const {CompositionBlockSchema}=await import("@better-me/agent-contracts");
const owner={id:"11111111-1111-4111-8111-111111111111",username:"fixture",displayName:"Fixture"};
const numeric={
 kind:"composition",title:"Equipment inspection",root:"steps",inputs:[{id:"x",label:"Voltage check",min:0,max:2,defaultValue:0},{id:"y",label:"Pressure check",min:0,max:1,defaultValue:0}],
 nodes:[
 {id:"steps",kind:"stepper",title:"Inspection sequence",children:["voltage","pressure"],completion:[{child:"voltage",condition:{kind:"formula",formula:"x"}},{child:"pressure",condition:{kind:"formula",formula:"y"}}]},
 {id:"voltage",kind:"section",title:"Voltage",children:["set_x","invalid_x"]},
 {id:"pressure",kind:"section",title:"Pressure",children:["set_y"]},
 {id:"set_x",kind:"localButton",label:"Mark voltage check",updates:[{input:"x",formula:"1"}]},
 {id:"invalid_x",kind:"localButton",label:"Set invalid condition",updates:[{input:"x",formula:"2"}]},
 {id:"set_y",kind:"localButton",label:"Mark pressure check",updates:[{input:"y",formula:"1"}]},
 ]};
const textFixture={
 kind:"composition",title:"Short notice review",root:"steps",nodes:[
 {id:"steps",kind:"stepper",children:["write","review"],completion:[{child:"write",condition:{kind:"textCheck",target:"firstCheck"}},{child:"review",condition:{kind:"textCheck",target:"secondCheck"}}]},
 {id:"write",kind:"section",title:"Draft notice",children:["firstEditor","firstCheck"]},
 {id:"review",kind:"section",title:"Draft feedback",children:["secondEditor","secondCheck"]},
 {id:"firstEditor",kind:"editor",label:"First draft",initial:"",maxLength:300},
 {id:"secondEditor",kind:"editor",label:"Second draft",initial:"",maxLength:300},
 {id:"firstCheck",kind:"textCheck",title:"Notice rules",target:"firstEditor",checks:[{id:"one",label:"Mentions Friday",kind:"contains",text:"Friday"}]},
 {id:"secondCheck",kind:"textCheck",title:"Feedback rules",target:"secondEditor",checks:[{id:"two",label:"Mentions impact",kind:"contains",text:"impact"}]},
 ]};
const readProgress=(host:HTMLElement)=>host.querySelector("progress")?.getAttribute("value");
const byText=(host:HTMLElement,label:string)=>[...host.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===label)!;
const step=(host:HTMLElement,id:string)=>host.querySelector<HTMLButtonElement>(`[data-step-id="${id}"]`)!;
const edit=(host:HTMLElement,value:string)=>{const area=host.querySelector("textarea")!;Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype,"value")!.set!.call(area,value);area.dispatchEvent(new dom.Event("input",{bubbles:true}));};

test("committed equipment stepper navigation never fabricates completion; actual local inputs, keyboard, invalid values, and inert preview",async()=>{
 const data=CompositionBlockSchema.parse(numeric),host=document.createElement("div");document.body.append(host);
 const root=createRoot(host);const calls:string[]=[];
 const render=(verificationState:"verified"|"provisional"="verified",disabled=false)=>React.act(()=>root.render(<ReplyDocumentBlock blockId="step-fixture" code={JSON.stringify(data)} closed isDark scopeKey="equipment" verificationState={verificationState} interactiveDisabled={disabled} onQuickPrompt={p=>calls.push(p)}/>));
 try{
  await render("provisional");assert.equal(host.querySelector("[data-stepper]"),null);
  await render();assert.equal(readProgress(host),"0");
  assert.equal(step(host,"voltage").getAttribute("aria-current"),"step");assert.equal(step(host,"voltage").dataset.stepStatus,"pending");
  await React.act(()=>step(host,"pressure").click());assert.equal(readProgress(host),"0");assert.equal(step(host,"pressure").getAttribute("aria-current"),"step");
  await React.act(()=>byText(host,"Mark pressure check").click());assert.equal(readProgress(host),"1");
  await React.act(()=>step(host,"pressure").dispatchEvent(new dom.KeyboardEvent("keydown",{key:"Home",bubbles:true,cancelable:true})));
  assert.equal(step(host,"voltage").getAttribute("aria-current"),"step");
  await React.act(()=>byText(host,"Mark voltage check").click());assert.equal(readProgress(host),"2");
  assert.equal(step(host,"voltage").dataset.stepStatus,"met");
  await React.act(()=>byText(host,"Set invalid condition").click());assert.equal(readProgress(host),undefined);assert.match(host.textContent??"",/无法核验完成条件/);assert.equal(step(host,"voltage").dataset.stepStatus,"unknown");
  await render("verified",true);assert.equal(step(host,"pressure").disabled,true);assert.deepEqual(calls,[]);
 }finally{await React.act(()=>root.unmount());host.remove();}
});

test("unbound editor completion unknown; committed wording workflow derives local rule status and preserves independent drafts",async()=>{
 const data=CompositionBlockSchema.parse(textFixture),host=document.createElement("div");document.body.append(host);
 let root=createRoot(host);const calls:string[]=[];
 const render=(binding:boolean)=>React.act(()=>root.render(<AgentMarkdownRenderer content="" replyId="msg_fixture" replyBlocks={[data]} scopeKey="writing" programTaskId={binding?"ct_fixture":undefined} programInteractive onQuickPrompt={p=>calls.push(p)}/>));
 try{
  await React.act(()=>activatePrincipal(owner));
  await render(false);assert.equal(readProgress(host),undefined);assert.equal(step(host,"write").dataset.stepStatus,"unknown");
  // Fresh mounted verified reply with authentic local editor binding.
  await React.act(()=>root.unmount());root=createRoot(host);await render(true);assert.equal(readProgress(host),"0");
  await React.act(()=>edit(host,"Delivery moves to Friday."));assert.equal(readProgress(host),"1");assert.equal(step(host,"write").dataset.stepStatus,"met");
  await React.act(()=>step(host,"review").click());assert.equal(readProgress(host),"1");assert.equal(host.querySelector("textarea")?.value,"");
  await React.act(()=>edit(host,"Confirm impact."));assert.equal(readProgress(host),"2");
  await React.act(()=>step(host,"write").click());assert.equal(host.querySelector("textarea")?.value,"Delivery moves to Friday.");
  await React.act(()=>edit(host,"No date."));assert.equal(readProgress(host),"1");
  await React.act(()=>step(host,"review").click());assert.equal(host.querySelector("textarea")?.value,"Confirm impact.");
  await React.act(()=>root.unmount());root=createRoot(host);await render(true);
  assert.equal(step(host,"review").getAttribute("aria-current"),"step","selected view survives remount");
  assert.equal(readProgress(host),"1","actual criterion state survives remount");
  assert.equal(host.querySelector("textarea")?.value,"Confirm impact.");
  assert.deepEqual(calls,[]);
 }finally{await React.act(()=>{root.unmount();activatePrincipal(undefined);});host.remove();}
});

test("three-stage keyboard navigation and independent criterion change do not advance selection or fake progress; readonly cannot navigate",async()=>{
 const data=CompositionBlockSchema.parse({kind:"composition",title:"Readiness dashboard",root:"root",inputs:[
  {id:"one",label:"Fixture A",min:0,max:1,defaultValue:0},{id:"two",label:"Fixture B",min:0,max:1,defaultValue:0},{id:"three",label:"Fixture C",min:0,max:1,defaultValue:0}],
  nodes:[{id:"root",kind:"stack",children:["sequence","controls"]},
   {id:"sequence",kind:"stepper",title:"Validation stages",children:["stageA","stageB","stageC"],completion:[{child:"stageA",condition:{kind:"formula",formula:"one"}},{child:"stageB",condition:{kind:"formula",formula:"two"}},{child:"stageC",condition:{kind:"formula",formula:"three"}}]},
   {id:"stageA",kind:"text",title:"A",text:"First checkpoint"},{id:"stageB",kind:"text",title:"B",text:"Second checkpoint"},{id:"stageC",kind:"text",title:"C",text:"Third checkpoint"},
   {id:"controls",kind:"stack",direction:"row",children:["markA","markB","markC"]},
   {id:"markA",kind:"localButton",label:"Meet first criterion",updates:[{input:"one",formula:"1"}]},
   {id:"markB",kind:"localButton",label:"Meet second criterion",updates:[{input:"two",formula:"1"}]},
   {id:"markC",kind:"localButton",label:"Meet third criterion",updates:[{input:"three",formula:"1"}]},
  ]});
 const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
 const calls:string[]=[];
 const render=(disabled=false)=>React.act(()=>root.render(<ReplyDocumentBlock blockId="three-step-usability" code={JSON.stringify(data)} closed isDark scopeKey="three-stage" interactiveDisabled={disabled} onQuickPrompt={p=>calls.push(p)}/>));
 try{
  await render();assert.equal(readProgress(host),"0");assert.equal(host.querySelector("progress")?.getAttribute("max"),"3");
  await React.act(()=>step(host,"stageA").dispatchEvent(new dom.KeyboardEvent("keydown",{key:"End",bubbles:true,cancelable:true})));
  assert.equal(step(host,"stageC").getAttribute("aria-current"),"step");assert.equal(readProgress(host),"0");
  await React.act(()=>byText(host,"Meet second criterion").click());
  assert.equal(readProgress(host),"1");assert.equal(step(host,"stageB").dataset.stepStatus,"met");assert.equal(step(host,"stageC").dataset.stepStatus,"pending");
  assert.equal(step(host,"stageC").getAttribute("aria-current"),"step","criterion update cannot auto-switch current stage");
  await render(true);
  assert.equal(step(host,"stageA").disabled,true);assert.equal(byText(host,"Meet first criterion").disabled,true);
  await React.act(()=>{step(host,"stageA").click();byText(host,"Meet first criterion").click();});
  assert.equal(step(host,"stageC").getAttribute("aria-current"),"step");assert.equal(readProgress(host),"1");
  assert.deepEqual(calls,[]);
 }finally{await React.act(()=>root.unmount());host.remove();}
});
