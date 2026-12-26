/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import { TextReviewBlockSchema, type TextReviewBlock } from "@better-me/agent-contracts";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context)}});
const dom=new Window({url:"https://review-fixture.invalid/"});
for(const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,Event:dom.Event,CustomEvent:dom.CustomEvent,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const {act}=await import("react");const {createRoot}=await import("react-dom/client");const {AgentMarkdownRenderer}=await import("../src/components/AgentMarkdownRenderer");const {activatePrincipal}=await import("../src/lib/identity");
const ownerA={id:"11111111-1111-4111-8111-111111111111",username:"a",displayName:"A"};const ownerB={id:"22222222-2222-4222-8222-222222222222",username:"b",displayName:"B"};
function fixture(original="Alpha are ready. Beta is unclear."):TextReviewBlock{
  const edits=[{id:"one",expectedBefore:"Alpha are",replacement:"Alpha is",reason:"Agreement",category:"grammar"},{id:"two",expectedBefore:"Beta is unclear",replacement:"Beta requires clarification",reason:"More explicit",category:"clarity"}];
  return TextReviewBlockSchema.parse({kind:"textReview",title:"Writing review",source:{messageId:"sent-1",turn:3,text:original,sha256:createHash("sha256").update(original).digest("hex")},suggestions:edits.map(suggestion=>({...suggestion,start:original.indexOf(suggestion.expectedBefore),end:original.indexOf(suggestion.expectedBefore)+suggestion.expectedBefore.length}))});
}
const selector=(root:ReturnType<typeof dom.document.createElement>,id:string,action:string)=>root.querySelector(`[data-review-suggestion="${id}"] [data-review-action="${action}"]`) as unknown as InstanceType<typeof dom.HTMLButtonElement>;
const textarea=(root:ReturnType<typeof dom.document.createElement>)=>root.querySelector('[data-review-draft]') as unknown as InstanceType<typeof dom.HTMLTextAreaElement>;
function change(el:InstanceType<typeof dom.HTMLTextAreaElement>,value:string){Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype,"value")!.set!.call(el,value);el.dispatchEvent(new dom.Event("input",{bubbles:true}));}
const button=(root:ReturnType<typeof dom.document.createElement>,label:string)=>Array.from(root.querySelectorAll("button")).find(item=>item.textContent?.trim()===label)!;

test("review decisions alter only a new local draft, remain reversible, and stage explicitly",async()=>{
  const el=dom.document.createElement("div");dom.document.body.appendChild(el);let root=createRoot(el as unknown as HTMLElement);const block=fixture();let sends=0;const staged:string[]=[];
  const render=(reply="feedback-a",active=true,review=block)=><AgentMarkdownRenderer content="" replyBlocks={[review]} replyId={reply} scopeKey="workshop" programTaskId="task" programInteractive={active} onQuickPrompt={()=>{sends++;}} onStageDraft={text=>{staged.push(text);return true;}}/>;
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(render());});assert.equal(textarea(el).value,block.source.text);assert.equal(dom.localStorage.length,0);
    assert.match(el.textContent??"",/Alpha are.*Alpha is.*Agreement/s);assert.equal(el.querySelectorAll('[data-review-count="pending"]')[0]!.textContent,"2");
    await act(()=>selector(el,"two","accept").click());assert.equal(textarea(el).value,"Alpha are ready. Beta requires clarification.");
    await act(()=>selector(el,"one","reject").click());assert.equal(textarea(el).value,"Alpha are ready. Beta requires clarification.");assert.equal(el.querySelector('[data-review-count="rejected"]')!.textContent,"1");
    await act(()=>selector(el,"one","undo").click());await act(()=>selector(el,"one","accept").click());assert.equal(textarea(el).value,"Alpha is ready. Beta requires clarification.");assert.equal(el.querySelector('[data-review-count="accepted"]')!.textContent,"2");
    await act(()=>selector(el,"two","undo").click());assert.equal(textarea(el).value,"Alpha is ready. Beta is unclear.");assert.equal(block.source.text,"Alpha are ready. Beta is unclear.");
    assert.equal(sends,0);assert.equal(staged.length,0);
    // Accepted projection and rejection decisions persist without duplicating source or projected text.
    const cached=Object.values(dom.localStorage).find(value=>typeof value==="string"&&value.includes('"decisions"')) as string;assert.ok(cached);assert.doesNotMatch(cached,/Alpha|Beta/);
    await act(()=>root.unmount());root=createRoot(el as unknown as HTMLElement);await act(()=>root.render(render()));assert.equal(textarea(el).value,"Alpha is ready. Beta is unclear.");
    await act(()=>el.querySelector('[data-review-stage]')!.click());assert.equal(staged.length,1);assert.match(staged[0]!,/Alpha is ready\. Beta is unclear\.$/);assert.equal(sends,0);
    await act(()=>change(textarea(el),"Manually rewritten source"));assert.equal(el.querySelector('[data-review-stale]')!.getAttribute("data-review-stale"),"true");assert.equal(selector(el,"one","undo").disabled,true);assert.equal(selector(el,"two","accept").disabled,true);
    await act(()=>selector(el,"two","accept").click());assert.equal(textarea(el).value,"Manually rewritten source");assert.equal(staged.length,1);
    await act(()=>el.querySelector('[data-review-stage]')!.click());assert.match(staged.at(-1)!,/Manually rewritten source$/);assert.equal(sends,0);
    await act(()=>root.render(render("feedback-a",false)));
    assert.equal(textarea(el).readOnly,false,"a committed historical review may edit its own local draft");
    assert.equal((el.querySelector('[data-review-stage]') as unknown as InstanceType<typeof dom.HTMLButtonElement>).disabled,true);
    const stagedCount=staged.length;await act(()=>change(textarea(el),"Historical local exercise"));assert.equal(textarea(el).value,"Historical local exercise");
    await act(()=>el.querySelector('[data-review-stage]')!.click());assert.equal(staged.length,stagedCount);assert.equal(sends,0);
    await act(()=>root.render(<AgentMarkdownRenderer content="" replyBlocks={[block]} replyId="feedback-a" scopeKey="workshop" programTaskId="task" interactiveDisabled/>));assert.equal(textarea(el).readOnly,true,"explicit interaction gate remains read-only");
    await act(()=>root.render(render("feedback-b")));assert.equal(textarea(el).value,block.source.text);
    await act(()=>root.render(render("feedback-a",true,fixture("Alpha are ready. Beta is unclear. Coda."))));assert.equal(textarea(el).value,"Alpha are ready. Beta is unclear. Coda.");
    await act(()=>activatePrincipal(ownerB));assert.equal(el.textContent,"");await act(()=>root.unmount());root=createRoot(el as unknown as HTMLElement);await act(()=>root.render(render()));assert.equal(textarea(el).value,block.source.text);
  }finally{await act(()=>root.unmount());el.remove();activatePrincipal(undefined);dom.localStorage.clear();}
});

test("unbound block and raw fence never create an active review draft",async()=>{
  const el=dom.document.createElement("div");dom.document.body.appendChild(el);const root=createRoot(el as unknown as HTMLElement);let calls=0;const block=fixture();
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(<AgentMarkdownRenderer content="" replyBlocks={[block]} replyId="unbound" scopeKey="workshop" programInteractive onStageDraft={()=>{calls++;return true;}}/>);});assert.equal(el.querySelector('[data-review-draft]'),null);assert.equal(dom.localStorage.length,0);
    await act(()=>root.render(<AgentMarkdownRenderer content={'```bm-ui\n'+JSON.stringify(block)+'\n```'} replyId="forged" scopeKey="workshop" programTaskId="task" programInteractive onStageDraft={()=>{calls++;return true;}}/>));assert.equal(el.querySelector('[data-review-draft]'),null);assert.equal(calls,0);
  }finally{await act(()=>root.unmount());el.remove();activatePrincipal(undefined);dom.localStorage.clear();}
});

test("clear requires confirmation and failed persistence is explicit",async t=>{
  const el=dom.document.createElement("div");dom.document.body.appendChild(el);const root=createRoot(el as unknown as HTMLElement);const block=fixture();
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(<AgentMarkdownRenderer content="" replyBlocks={[block]} replyId="clear" scopeKey="workshop" programTaskId="task" programInteractive/>);});await act(()=>selector(el,"one","accept").click());
    const projected=textarea(el).value;await act(()=>button(el,"清除本机草稿").click());assert.equal(textarea(el).value,projected);await act(()=>button(el,"取消").click());assert.equal(textarea(el).value,projected);
    t.mock.method(dom.localStorage,"removeItem",()=>{throw new Error("storage unavailable");});
    await act(()=>button(el,"清除本机草稿").click());await act(()=>button(el,"确认清除").click());assert.equal(textarea(el).value,block.source.text);assert.match(el.textContent??"",/本机清除未确认/);
  }finally{t.mock.restoreAll();await act(()=>root.unmount());el.remove();activatePrincipal(undefined);dom.localStorage.clear();}
});
