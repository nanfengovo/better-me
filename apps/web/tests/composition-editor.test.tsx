/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import { CompositionBlockSchema } from "@better-me/agent-contracts";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context)}});
const dom=new Window({url:"https://editor-fixture.invalid/"});
for(const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,Event:dom.Event,CustomEvent:dom.CustomEvent,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const {act}=await import("react");const {createRoot}=await import("react-dom/client");
const {AgentMarkdownRenderer}=await import("../src/components/AgentMarkdownRenderer");
const {activatePrincipal,identityGenerationSnapshot}=await import("../src/lib/identity");
const {saveCompositionEditorDraft,readCompositionEditorDraft}=await import("../src/lib/composition-editor-drafts");
const ownerA={id:"11111111-1111-4111-8111-111111111111",username:"a",displayName:"A"};const ownerB={id:"22222222-2222-4222-8222-222222222222",username:"b",displayName:"B"};
const block=CompositionBlockSchema.parse({kind:"composition",title:"Generic workshop",root:"root",nodes:[
  {id:"root",kind:"stack",children:["left","right","insert","reset","check","stage"]},
  {id:"left",kind:"editor",label:"First draft",initial:"Alpha beta",maxLength:100,rows:4},
  {id:"right",kind:"editor",label:"Second draft",initial:"Original two",maxLength:100},
  {id:"insert",kind:"textInsert",target:"left",label:"Insert gamma",text:"gamma",separator:"space"},
  {id:"reset",kind:"textReset",target:"left",label:"Restore original",mode:"initial"},
  {id:"check",kind:"textCheck",target:"left",checks:[{id:"contains",label:"Keyword",kind:"contains",text:"gamma"},{id:"wordcount",label:"Minimum words",kind:"wordCountMin",count:3}]},
  {id:"stage",kind:"draftButton",target:"left",label:"Prepare feedback",context:"Review the draft for clarity."}
]});
const input=(element:ReturnType<typeof dom.document.createElement>,label:string)=>element.querySelector(`textarea[aria-label="${label}"]`) as unknown as InstanceType<typeof dom.HTMLTextAreaElement>;
const button=(element:ReturnType<typeof dom.document.createElement>,label:string)=>Array.from(element.querySelectorAll("button")).find(item=>item.textContent?.trim()===label)!;
function change(textarea:InstanceType<typeof dom.HTMLTextAreaElement>,value:string){
  Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype,"value")!.set!.call(textarea,value);
  textarea.dispatchEvent(new dom.Event("input",{bubbles:true}));
}

test("committed editors preserve independent drafts, native selection, deterministic checks and stage only once on explicit click",async()=>{
  const el=dom.document.createElement("div");dom.document.body.appendChild(el);let root=createRoot(el as unknown as HTMLElement);
  const staged:string[]=[];let automatic=0;
  const view=(replyId="reply-a",trusted=true,active=true)=><AgentMarkdownRenderer content="" replyBlocks={[block]} replyId={replyId} scopeKey="workshop" programTaskId={trusted?"task-a":undefined} programInteractive={active} onStageDraft={text=>{staged.push(text);return true;}} onQuickPrompt={()=>{automatic++;}}/>;
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(view());});
    assert.equal(input(el,"First draft").value,"Alpha beta");assert.equal(input(el,"Second draft").value,"Original two");
    assert.equal(Object.keys(dom.localStorage).filter(key=>key.startsWith("betterme.composition-editor-draft")).length,0);
    await act(()=>change(input(el,"First draft"),"Alpha beta end"));assert.equal(input(el,"First draft").value,"Alpha beta end");
    await act(()=>{input(el,"First draft").setSelectionRange(6,10);button(el,"Insert gamma").click();});
    assert.equal(input(el,"First draft").value,"Alpha gamma end");assert.equal(input(el,"First draft").selectionStart,11);assert.equal(dom.document.activeElement,input(el,"First draft"));
    assert.equal(input(el,"Second draft").value,"Original two");assert.equal(el.querySelectorAll('[data-editor-check="left"] [data-passed="true"]').length,2);
    await act(()=>change(input(el,"Second draft"),"Independent text"));assert.equal(automatic,0);assert.equal(staged.length,0);
    await act(()=>button(el,"Prepare feedback").click());assert.equal(staged.length,1);assert.match(staged[0]!,/Alpha gamma end$/);assert.doesNotMatch(staged[0]!,/Independent text/);assert.equal(automatic,0);
    await act(()=>root.unmount());root=createRoot(el as unknown as HTMLElement);await act(()=>root.render(view()));
    assert.equal(input(el,"First draft").value,"Alpha gamma end");assert.equal(input(el,"Second draft").value,"Independent text");
    await act(()=>root.render(view("reply-a",true,false)));assert.equal(button(el,"Prepare feedback").disabled,true);assert.equal(input(el,"First draft").readOnly,false);
    await act(()=>button(el,"Restore original").click());assert.equal(input(el,"First draft").value,"Alpha beta");assert.equal(input(el,"Second draft").value,"Independent text");
    await act(()=>el.querySelector('button[aria-label="清除本机草稿：Second draft"]')!.click());assert.equal(input(el,"Second draft").value,"Original two");assert.equal(Object.keys(dom.localStorage).filter(key=>key.startsWith("betterme.composition-editor-draft")).length,0);
    // A different committed reply cannot inherit these local text drafts.
    await act(()=>root.render(view("reply-b")));assert.equal(input(el,"First draft").value,"Alpha beta");assert.equal(input(el,"Second draft").value,"Original two");
    await act(()=>activatePrincipal(ownerB));assert.equal(el.textContent,"");
    await act(()=>root.unmount());root=createRoot(el as unknown as HTMLElement);await act(()=>root.render(view()));
    assert.equal(input(el,"Second draft").value,"Original two");
  }finally{await act(()=>root.unmount());el.remove();activatePrincipal(undefined);dom.localStorage.clear();}
});

test("untrusted fenced or unbound documents are read-only and never stage",async()=>{
  const el=dom.document.createElement("div");dom.document.body.appendChild(el);const root=createRoot(el as unknown as HTMLElement);let stages=0;
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(<AgentMarkdownRenderer content="" replyBlocks={[block]} replyId="unbound" scopeKey="workshop" programInteractive onStageDraft={()=>{stages++;return true;}}/>);});
    assert.equal(input(el,"First draft").readOnly,true);assert.equal(button(el,"Prepare feedback").disabled,true);assert.equal(stages,0);
    await act(()=>root.render(<AgentMarkdownRenderer content={'```bm-ui\n'+JSON.stringify(block)+'\n```'} replyId="fenced" scopeKey="workshop" programTaskId="task-a" programInteractive onStageDraft={()=>{stages++;return true;}}/>));
    const editor=input(el,"First draft");if(editor)assert.equal(editor.readOnly,true);assert.equal(stages,0);assert.equal(dom.localStorage.length,0);
  }finally{await act(()=>root.unmount());el.remove();activatePrincipal(undefined);dom.localStorage.clear();}
});

test("owner-scoped editor draft cache is bounded and stale lease cannot change it",()=>{
  activatePrincipal(ownerA);const a={owner:ownerA.id,generation:identityGenerationSnapshot(),scopeKey:"scope",taskId:"task",replyId:"reply",blockId:"block",revision:"1.0"};
  try{
    for(let i=0;i<32;i++)assert.equal(saveCompositionEditorDraft(a,"editor"+i,"draft"+i,50),true);
    assert.equal(saveCompositionEditorDraft(a,"overflow","unsaved",50),false);assert.equal(readCompositionEditorDraft(a,"editor0",50),"draft0");
    assert.equal(saveCompositionEditorDraft(a,"editor0","changed",50),true);assert.equal(saveCompositionEditorDraft(a,"editor0",undefined,50),true);
    assert.equal(saveCompositionEditorDraft(a,"overflow","saved",50),true);
    activatePrincipal(ownerB);assert.equal(readCompositionEditorDraft(a,"overflow",50),undefined);assert.equal(saveCompositionEditorDraft(a,"overflow","stale",50),false);
    const b={...a,owner:ownerB.id,generation:identityGenerationSnapshot()};assert.equal(readCompositionEditorDraft(b,"overflow",50),undefined);assert.equal(saveCompositionEditorDraft(b,"overflow","other",50),true);
  }finally{activatePrincipal(undefined);dom.localStorage.clear();}
});

test("multi-target reset names its scope, confirms changed drafts, resets selected numeric progress only and reports failed local erasure",async t=>{
  const all=CompositionBlockSchema.parse({...block,inputs:[{id:"progress",label:"Progress",min:1,max:5,defaultValue:1,step:1},{id:"other",label:"Separate setting",min:1,max:9,defaultValue:2,step:1}],nodes:[
    {id:"root",kind:"stack",children:["left","right","insert","reset","check","stage","forward","metric","otherMetric","resetAll"]},...block.nodes.slice(1),
    {id:"forward",kind:"localButton",label:"Advance both",updates:[{input:"progress",formula:"4"},{input:"other",formula:"6"}]},
    {id:"metric",kind:"metric",label:"Progress",formula:"progress"},
    {id:"otherMetric",kind:"metric",label:"Separate setting",formula:"other"},
    {id:"resetAll",kind:"textReset",targets:["left","right"],label:"Reset exercise",mode:"initial",resetInputs:["progress"]}
  ]});
  const el=dom.document.createElement("div");dom.document.body.appendChild(el);const root=createRoot(el as unknown as HTMLElement);let staged=0,sent=0;
  const metric=(id:string)=>el.querySelector(`[data-composition-metric="${id}"] strong`)?.textContent;
  const snapshot=()=>Object.fromEntries(Object.keys(dom.localStorage).map(key=>[key,dom.localStorage.getItem(key)]));
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(<AgentMarkdownRenderer content="" replyBlocks={[all]} replyId="multi-reset" scopeKey="workshop" programTaskId="task-a" programInteractive onStageDraft={()=>{staged++;return true;}} onQuickPrompt={()=>{sent++;}}/>);});
    await act(()=>{change(input(el,"First draft"),"First edited");change(input(el,"Second draft"),"Second edited");button(el,"Advance both").click();});
    assert.equal(metric("metric"),"4");assert.equal(metric("otherMetric"),"6");const prior=snapshot();
    await act(()=>button(el,"Reset exercise").click());assert.match(el.querySelector('[aria-label="确认重置范围"]')!.textContent??"",/First draft.*Second draft.*Progress/);
    assert.equal(input(el,"First draft").value,"First edited");assert.deepEqual(snapshot(),prior);
    await act(()=>button(el,"取消").click());assert.deepEqual(snapshot(),prior);assert.equal(metric("metric"),"4");
    await act(()=>button(el,"Reset exercise").click());await act(()=>change(input(el,"First draft"),"Changed after confirmation"));
    await act(()=>button(el,"确认重置").click());assert.equal(input(el,"First draft").value,"Changed after confirmation");assert.match(el.textContent??"",/请重新确认/);
    await act(()=>button(el,"确认重置").click());assert.equal(input(el,"First draft").value,"Alpha beta");assert.equal(input(el,"Second draft").value,"Original two");assert.equal(metric("metric"),"1");assert.equal(metric("otherMetric"),"6");
    assert.equal(Object.keys(dom.localStorage).filter(key=>key.startsWith("betterme.composition-editor-draft")).length,0);
    await act(()=>change(input(el,"First draft"),"Cannot clear storage"));
    t.mock.method(dom.localStorage,"removeItem",()=>{throw new Error("storage failure");});
    await act(()=>el.querySelector('button[aria-label="清除本机草稿：First draft"]')!.click());
    assert.equal(input(el,"First draft").value,"Alpha beta");assert.match(el.textContent??"",/本机清除未确认/);assert.equal(staged,0);assert.equal(sent,0);
  }finally{t.mock.restoreAll();await act(()=>root.unmount());el.remove();activatePrincipal(undefined);dom.localStorage.clear();}
});

test("adjacent same-target checks share a heading, phrase preview and stage context do not send, equivalent reset has one control",async()=>{
  const compact=CompositionBlockSchema.parse({kind:"composition",title:"Incident note",root:"root",nodes:[
    {id:"root",kind:"stack",children:["editor","insert","check1","check2","check3","different","reset","stage"]},
    {id:"editor",kind:"editor",label:"Note",initial:"",maxLength:100},
    {id:"insert",kind:"textInsert",target:"editor",label:"Suggestion",text:"Could we verify the timeout?",separator:"space"},
    {id:"check1",kind:"textCheck",target:"editor",checks:[{id:"same",label:"One",kind:"contains",text:"timeout"}]},
    {id:"check2",kind:"textCheck",target:"editor",checks:[{id:"same",label:"Two",kind:"wordCountMin",count:3}]},
    {id:"check3",kind:"textCheck",target:"editor",checks:[{id:"three",label:"Three",kind:"wordCountMax",count:20}]},
    {id:"different",kind:"textCheck",target:"editor",title:"Separate requirement",checks:[{id:"other",label:"Four",kind:"contains",text:"verify"}]},
    {id:"reset",kind:"textReset",target:"editor",label:"Reset note",mode:"empty"},
    {id:"stage",kind:"draftButton",target:"editor",label:"Prepare review",context:"Review for clarity."}
  ]});
  const el=dom.document.createElement("div");dom.document.body.appendChild(el);const root=createRoot(el as unknown as HTMLElement);
  const staged:string[]=[];let sent=0;
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(<AgentMarkdownRenderer content="" replyBlocks={[compact]} replyId="compact" scopeKey="workshop" programTaskId="task-a" programInteractive onStageDraft={p=>{staged.push(p);return true;}} onQuickPrompt={()=>{sent++;}}/>);});
    assert.equal(el.querySelectorAll('.bm-compose-editor-checks').length,2);
    assert.equal(el.querySelectorAll('.bm-compose-editor-checks li').length,4);
    assert.equal(el.querySelectorAll('.bm-compose-editor-checks [data-check-node]').length,4);
    assert.equal(el.querySelectorAll('button.bm-compose-editor-clear').length,0);
    assert.ok(button(el,"Reset note"));
    assert.match(el.querySelector('[data-editor-insert-preview]')?.textContent??"",/Could we verify the timeout\?/);
    const context=el.querySelector('.bm-compose-editor-stage details') as unknown as HTMLDetailsElement;
    assert.ok(context);assert.equal(context.open,false);
    assert.match(context.textContent??"",/Review for clarity/);
    await act(()=>button(el,"Suggestion").click());
    assert.equal(input(el,"Note").value,"Could we verify the timeout?");
    assert.equal(el.querySelectorAll('.bm-compose-editor-checks [data-passed="true"]').length,4);
    assert.equal(staged.length,0);assert.equal(sent,0);
    await act(()=>button(el,"Prepare review").click());assert.equal(staged.length,1);assert.match(staged[0]!,/Review for clarity[\s\S]*Could we verify the timeout\?$/);
    await act(()=>button(el,"Reset note").click());assert.equal(input(el,"Note").value,"");
    assert.equal(sent,0);
  }finally{await act(()=>root.unmount());el.remove();activatePrincipal(undefined);dom.localStorage.clear();}
});
