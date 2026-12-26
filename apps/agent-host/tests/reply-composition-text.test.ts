import assert from "node:assert/strict";
import test from "node:test";
import {
  CompositionBlockSchema, riskTierForReplyUiBlock, ReplyBlockInteractionStateSchema,
  ReplyDocumentModelBlocksSchema, ReplyDocumentBlocksSchema,
} from "../../../packages/agent-contracts/src/reply-document.js";
import {
  applyCompositionTextInsert, applyCompositionTextReset, evaluateCompositionTextChecks, buildCompositionDraftPrompt, compositionEditorLimit,
} from "../../../packages/agent-contracts/src/reply-composition-text.js";

const source={kind:"composition",root:"root",nodes:[
  {kind:"stack",id:"root",children:["editor","other","phrase","reset","checks","review"]},
  {kind:"editor",id:"editor",label:"Draft",initial:"Start",maxLength:120,rows:5},
  {kind:"editor",id:"other",label:"Independent",initial:"Other"},
  {kind:"textInsert",id:"phrase",target:"editor",label:"Phrase",text:"next phrase",separator:"space"},
  {kind:"textReset",id:"reset",target:"editor",label:"Reset",mode:"initial"},
  {kind:"textCheck",id:"checks",target:"editor",checks:[{id:"c1",label:"Contains",kind:"contains",text:"next"},{id:"c2",label:"At least two",kind:"wordCountMin",count:2}]},
  {kind:"draftButton",id:"review",target:"editor",label:"Review",context:"Fictional status update"},
]};
const fixture=()=>CompositionBlockSchema.parse(source);
test("generic editable blocks are model-declared, structured and commit-only; private draft text is not in numeric UI state",()=>{
 const block=fixture();assert.equal(riskTierForReplyUiBlock(block),"continue_turn");assert.ok(ReplyDocumentBlocksSchema.safeParse([source]).success);assert.ok(ReplyDocumentModelBlocksSchema.safeParse([source]).success);
 assert.equal(ReplyBlockInteractionStateSchema.safeParse({drafts:{editor:"PRIVATE_DRAFT"}}).success,false);
 const editor=block.nodes.find(n=>n.kind==="editor"&&n.id==="other")!;assert.equal(editor.kind,"editor");assert.equal(compositionEditorLimit(editor),4000);
});
test("text primitives accept only canonical admitted node IDs and bounded local editor targets",()=>{
 const block=fixture();const insert=block.nodes.find(n=>n.kind==="textInsert")!;const reset=block.nodes.find(n=>n.kind==="textReset")!;
 assert.equal(insert.kind,"textInsert");assert.equal(reset.kind,"textReset");
 assert.equal(applyCompositionTextInsert(block,insert,"one two",3,3),"one next phrase two");
 assert.equal(applyCompositionTextInsert(block,insert,"one two",4,7),"one next phrase");
 assert.equal(applyCompositionTextInsert(block,{...insert,target:"other",text:"forged"},"a",1,1),"a next phrase");
 assert.equal(applyCompositionTextInsert(block,{...insert,id:"forged"},"a",1,1),null);
 assert.equal(applyCompositionTextInsert(block,insert,"x".repeat(120),120,120),null);
 assert.equal(applyCompositionTextInsert(block,insert,"😀",1,1),null);
 assert.equal(applyCompositionTextReset(block,reset),"Start");
});
test("literal self-check and stage-only review prompt use actual text without hidden instruction or authorization",()=>{
 const block=fixture();const checks=block.nodes.find(n=>n.kind==="textCheck")!;const review=block.nodes.find(n=>n.kind==="draftButton")!;
 assert.equal(checks.kind,"textCheck");assert.equal(review.kind,"draftButton");
 assert.deepEqual(evaluateCompositionTextChecks(block,checks,"ＮＥＸＴ text")?.map(c=>c.passed),[true,true]);
 assert.deepEqual(evaluateCompositionTextChecks(block,checks,"wrong")?.map(c=>c.passed),[false,false]);
 const raw="User's actual draft\nline 2";const staged=buildCompositionDraftPrompt(block,{...review,context:"forged"},raw)!;
 assert.ok(staged.includes("Fictional status update"));assert.ok(staged.endsWith(raw));assert.ok(!staged.includes("forged"));
 assert.equal(buildCompositionDraftPrompt(block,review," \n "),null);
 assert.equal(buildCompositionDraftPrompt(block,review,"x".repeat(121)),null);
});
test("invalid target, oversized initial, duplicate check IDs, forged executable data and too many editors fail closed",()=>{
 for(const change of [
  {kind:"textInsert",id:"phrase",target:"root",label:"Invalid",text:"x"},
  {kind:"textInsert",id:"phrase",target:"editor",label:"Invalid",text:"x",url:"https://example.invalid"},
  {kind:"editor",id:"phrase",label:"Invalid",initial:"five!",maxLength:2},
  {kind:"editor",id:"phrase",label:"Invalid",maxLength:4001},
  {kind:"textCheck",id:"phrase",target:"editor",checks:[{id:"x",kind:"contains",label:"One",text:"a"},{id:"x",kind:"contains",label:"Two",text:"b"}]},
  {kind:"textCheck",id:"phrase",target:"editor",checks:[{id:"x",kind:"regex",label:"Injected",text:".*"}]},
  {kind:"draftButton",id:"phrase",target:"editor",label:"Bad",autoSubmit:true},
 ])assert.equal(CompositionBlockSchema.safeParse({...source,nodes:source.nodes.map(n=>n.id==="phrase"?change:n)}).success,false,JSON.stringify(change));
 const editors=Array.from({length:5},(_,i)=>({kind:"editor",id:`e${i}`,label:"Draft"}));
 assert.equal(CompositionBlockSchema.safeParse({kind:"composition",root:"root",nodes:[{kind:"stack",id:"root",children:editors.map(n=>n.id)},...editors]}).success,false);
});

test("open-ended editable UI intent accepts editor-only native blocks and requires explicitly requested controls",async()=>{
 const {explicitPresentationKind,validateExplicitPresentation,validateReplyDocumentCandidate,presentationReplyGuidance}=await import("../src/kernel/reply-document-acceptance.js");
 const {acceptsSelfContainedPresentation}=await import("../src/kernel/presentation-coverage.js");
 const request="设计一个可在当前对话中操作的练习界面，提供草稿编辑区；点击词块插入，清空重练，关键词自检，然后把草稿提交给Agent批改。只用虚构内容，不读取简历、不调用外部工具。";
 const block=fixture();assert.equal(explicitPresentationKind(request),"canvas");assert.equal(acceptsSelfContainedPresentation(request,"canvas"),true);
 assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"Ready",blocks:[block]}));
 assert.throws(()=>validateExplicitPresentation(request,{content:"请自己写",blocks:[{kind:"comparison",columns:[{key:"x",label:"Example"}],rows:[{label:"A",values:{x:"sample"}}]}]}),/requested_text_editor_missing/);
 const missing=CompositionBlockSchema.parse({...source,nodes:source.nodes.filter(n=>n.id!=="phrase").map(n=>n.id==="root"?{...n,children:n.children?.filter(id=>id!=="phrase")}:n)});
 assert.throws(()=>validateExplicitPresentation(request,{content:"Ready",blocks:[missing]}),/requested_text_control_missing/);
 assert.throws(()=>validateReplyDocumentCandidate({kind:"reply",content:"```bm-ui\n"+JSON.stringify(block)+"\n```"}),/requested_text_editor_structured_required/);
 assert.doesNotThrow(()=>validateReplyDocumentCandidate({kind:"reply",content:"Ready",blocks:[block]}));
 assert.match(presentationReplyGuidance("canvas",8192),/draftButton/);
 assert.match(presentationReplyGuidance("canvas",4096),/editor/);
});

test("editor scope rejects private/evidence contexts, attachments, investigation and tool requests without reading sources",async()=>{
 const {verifyReplyDocumentScope}=await import("../src/kernel/free-chat.js");
 const task={kind:"free_chat",conversation:{messages:[{role:"user",id:"u",content:"制作一个可在当前对话中使用的文本编辑器。不读取简历、不调用外部工具。"}]}} as unknown as import("@better-me/agent-contracts").FreeChatTask;
 const decision={kind:"reply" as const,content:"Ready",blocks:[fixture()]};
 assert.doesNotThrow(()=>verifyReplyDocumentScope(task,decision));
 for(const context of [{resumeSummary:{headline:"Fictional private"}},{selectedText:"Fictional evidence"},{currentJob:{title:"Fictional"}},{sharedMemory:"Fictional"},{workspaceSignals:{localMarketNote:"Fictional external"}}]){
  assert.throws(()=>verifyReplyDocumentScope({...task,conversation:{...task.conversation,context}},decision),/requested_text_editor_source_scope/);
 }
 const attachment={name:"synthetic.png",mimeType:"image/png",dataUrl:"data:image/png;base64,AAAA"};
 assert.throws(()=>verifyReplyDocumentScope({...task,conversation:{messages:[{id:"attached",role:"user",content:"Synthetic",attachments:[attachment]},...task.conversation.messages]}},decision),/requested_text_editor_source_scope/);
 const external={...task,conversation:{messages:[{role:"user" as const,id:"u",content:"读取我的简历后制作编辑器"}]}};
 assert.throws(()=>verifyReplyDocumentScope(external,decision),/requested_text_editor_source_scope/);
});

test("supplied measurement nouns and explicitly user-gated ordinary continuation do not request external tools",async()=>{
 const {asksForExternalEvidence,acceptsSelfContainedPresentation}=await import("../src/kernel/presentation-coverage.js");
 const {explicitPresentationKind,explicitTextInteractionRequirements}=await import("../src/kernel/reply-document-acceptance.js");
 const text="做一个可直接操作的练习界面：某查询耗时从200ms升至1.5s，待核实原因。点击词块插入实际可编辑输入框，本地要点检查，整体重置，提交当前文本给Agent批改；仅用户明确点击才发送下一轮，不能自动发送或读取真实简历。不调用外部工具。";
 assert.equal(asksForExternalEvidence(text),false);assert.equal(explicitPresentationKind(text),"canvas");
 assert.equal(acceptsSelfContainedPresentation(text,"canvas"),true);
 assert.deepEqual(explicitTextInteractionRequirements(text),{editor:true,insert:true,reset:true,checks:true,stage:true});
 for(const positive of ["查询实际系统的耗时","某查询耗时从2s升至3s，随后查询官网最新数据。","只有用户确认才发送邮件。","不能读取真实简历，但读取指定资料。"])assert.equal(asksForExternalEvidence(positive),true,positive);
});

test("past ordinary form answer does not imply an active permission or prevent a new source-free editor",async()=>{
 const {verifyReplyDocumentScope}=await import("../src/kernel/free-chat.js");
 const task={kind:"free_chat",conversation:{messages:[{id:"old",role:"user",content:"Synthetic past wording",a2ui:{synthetic:true}},{id:"current",role:"user",content:"设计交互文本编辑器，不读取简历。"}]}} as unknown as import("@better-me/agent-contracts").FreeChatTask;
 const decision={kind:"reply" as const,content:"Ready",blocks:[fixture()]};
 assert.doesNotThrow(()=>verifyReplyDocumentScope(task,decision));
 const currentForm={...task,conversation:{messages:[task.conversation.messages[0]!]}};
 assert.throws(()=>verifyReplyDocumentScope(currentForm,decision),/requested_text_editor_source_scope/);
});

test("explicitly separate task drafts require independent editors and control bindings, not one shared draft",async()=>{
 const {validateExplicitPresentation}=await import("../src/kernel/reply-document-acceptance.js");
 const request="设计一个可直接操作的交互界面，两个练习使用实际可编辑输入框，点击词块插入，清空重练，关键词自检，提交草稿给Agent批改；切换后分别保留。";
 const single=fixture();assert.throws(()=>validateExplicitPresentation(request,{content:"Partial",blocks:[single]}),/requested_text_editor_independent_count/);
 const nodes:unknown[]=source.nodes.map(node=>node.id==="root"?{...node,children:[...(node.children??[]),"phrase2","reset2","checks2","review2"]}:node);
 for(const id of ["phrase","reset","checks","review"]){const node=source.nodes.find(n=>n.id===id)!;nodes.push({...node,id:id+"2",target:"other"});}
 const both=CompositionBlockSchema.parse({...source,inputs:[],nodes});
 assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"Ready",blocks:[both]}));
 assert.throws(()=>validateExplicitPresentation(request+"整体重置。",{content:"Partial",blocks:[both]}),/requested_text_group_reset_missing/);
 const group=CompositionBlockSchema.parse({...both,nodes:[...both.nodes.map(node=>node.id==="root"&&node.kind==="stack"?{...node,children:[...node.children,"all"]}:node),{kind:"textReset",id:"all",label:"Reset all",targets:["editor","other"]}]});
 assert.doesNotThrow(()=>validateExplicitPresentation(request+"整体重置。",{content:"Ready",blocks:[group]}));
});

test("an explicit whole-workspace reset is a bounded local atomic proposal over admitted targets and input defaults",async()=>{
 const {applyCompositionTextResetGroup,compositionTextResetTargets}=await import("../../../packages/agent-contracts/src/reply-composition-text.js");
 const group={kind:"textReset",id:"all",label:"Reset all",targets:["editor","other"],mode:"initial",resetInputs:["progress"]};
 const candidate={...source,inputs:[{id:"progress",label:"Progress",min:0,max:2,defaultValue:0}],nodes:[...source.nodes.map(node=>node.id==="root"?{...node,children:[...(node.children??[]),"all"]}:node),group]};
 const block=CompositionBlockSchema.parse(candidate);const reset=block.nodes.find(node=>node.kind==="textReset"&&node.id==="all")!;assert.equal(reset.kind,"textReset");
 assert.deepEqual(compositionTextResetTargets(reset),["editor","other"]);
 assert.deepEqual(applyCompositionTextResetGroup(block,reset),{drafts:{editor:"Start",other:"Other"},inputs:{progress:0}});
 assert.deepEqual(applyCompositionTextResetGroup(block,{...reset,targets:["forged"],resetInputs:["forged"]}),{drafts:{editor:"Start",other:"Other"},inputs:{progress:0}});
 assert.equal(applyCompositionTextResetGroup(block,{...reset,id:"forged"}),null);
 for(const invalid of [{...group,target:"editor"},{...group,targets:["editor","editor"]},{...group,targets:["editor","outside"]},{...group,resetInputs:["outside"]},{...group,resetInputs:["progress","progress"]}]){
  assert.equal(CompositionBlockSchema.safeParse({...candidate,nodes:candidate.nodes.map(node=>node.id==="all"?invalid:node)}).success,false);
 }
});

test("streamed editor declaration never exports a live preview; model wire can only author structured blocks",async()=>{
 const {progressiveReplyBlocks}=await import("../../../packages/agent-contracts/src/progressive-reply.js");
 const {careerTaskProtocol}=await import("../src/kernel/model-protocol.js");
 const {z}=await import("zod");
 const wire={kind:"reply",content:"Ready",blocks:[source]};
 assert.deepEqual(progressiveReplyBlocks(JSON.stringify(wire)),[{blockIndex:0,status:"awaiting_commit"}]);
 const protocol=careerTaskProtocol("free_chat");
 assert.ok(protocol.schema.safeParse(wire).success);
 assert.doesNotThrow(()=>z.toJSONSchema(protocol.schema,{target:"draft-7"}));
 assert.match(protocol.instructions,/draftButton/);
});
