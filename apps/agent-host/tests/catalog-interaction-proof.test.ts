import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {careerRuntimeBinding,FreeChatTaskSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {probeCatalogInteraction,independentlyValidCatalogSiblings} from "../src/kernel/catalog-interaction-proof.js";
import {explicitTextInteractionRequirements,validateExplicitPresentation} from "../src/kernel/reply-document-acceptance.js";
const markdown=(code:string)=>"A fictional example.\n\n```bm-ui\n"+code+"\n```";
async function check(code:string,request:string){const content=markdown(code),proof=await probeCatalogInteraction(content,request,new AbortController().signal);assert.ok(proof);return {proof,validate:()=>validateExplicitPresentation(request,{content},proof)};}
test("real guest distinguishes static text, no-op controls, unlinked state and working local selection/calculation",async()=>{
 const surface="Build an interactive workspace using only fictional data.";
 const staticText=await check('return <Text text="A useful answer"/>;',surface);assert.equal(staticText.proof.valid,true);assert.throws(staticText.validate,/requested_presentation_missing/);
 const hidden=await check('const [x,setX]=useState(0);return <Button label="Next" onClick={()=>setX(x+1)}/>;',surface);assert.equal(hidden.proof.visibleChange,false);assert.throws(hidden.validate,/requested_presentation_missing/);
 const unbound=await check('return <Radio label="Choose" options={["A","B"]} value="A" onChange={()=>{}}/>;',"Create an interactive tool where I can choose an option.");assert.equal(unbound.proof.selection,false);assert.throws(unbound.validate,/requested_surface_control_missing/);
 const choice=await check('const [v,setV]=useState("A");return <Stack><Radio options={["A","B"]} value={v} onChange={setV}/><Text text={v==="A"?"First explanation":"Second explanation"}/></Stack>;',"Create an interactive tool where I can choose an option.");assert.equal(choice.proof.selection,true);assert.doesNotThrow(choice.validate);
 const unlinked=await check('const [v,setV]=useState(2);return <Stack><Slider min={1} max={10} value={v} onChange={setV}/><Metric label="Total" value={4}/></Stack>;',"Create an interactive calculator; change the slider and update the result.");assert.equal(unlinked.proof.numeric,true);assert.equal(unlinked.proof.numericLinked,false);assert.throws(unlinked.validate,/requested_presentation_missing/);
 const linked=await check('const [v,setV]=useState(2);return <Stack><Slider min={1} max={10} value={v} onChange={setV}/><Metric label="Total" value={v*2}/></Stack>;',"Create an interactive calculator; change the slider and update the result.");assert.equal(linked.proof.numericLinked,true);assert.doesNotThrow(linked.validate);
});
test("natural cross-domain open editing requires real controlled input and explicit staged review, not local keyword grade",async()=>{
 const cases=["请设计一个练习，让我输入自己的回答并获得点评。","Create a workspace; let me enter my draft and get feedback on its quality."];
 for(const request of cases){
  assert.equal(explicitTextInteractionRequirements(request).editor,true);
  const good=await check('const [d,setD]=useState("");return <Stack><Textarea label="Draft" value={d} onChange={setD}/><Text text={d.length+" characters"}/><Button label="Prepare review" disabled={!d.trim()||d.length>3900} stageDraft={"Review reasoning and context: "+d}/></Stack>;',request);
  assert.equal(good.proof.edited,1);assert.equal(good.proof.stageDraft,true);assert.doesNotThrow(good.validate);
  const fake=await check('const [d,setD]=useState("");return <Stack><Textarea label="Draft" value={d} onChange={setD}/><Metric label="Quality" value={d.includes("could")?100:0}/></Stack>;',request);
  assert.equal(fake.proof.edited,1);assert.equal(fake.proof.stageDraft,false);assert.throws(fake.validate,/requested_text_control_missing/);
  const staticDraft=await check('const [d,setD]=useState("");return <Stack><Textarea value={d} onChange={setD}/><Button label="Prepare review" stageDraft="A fixed answer"/></Stack>;',request);assert.equal(staticDraft.proof.stageDraft,false);assert.throws(staticDraft.validate,/requested_text_control_missing/);
 }
});
test("invalid ViewIR and hidden editable content do not certify a successful surface",async()=>{
 const request="Build an interactive workspace.";
 const unknown=await check('return <Unknown/>;',request);assert.equal(unknown.proof.valid,false);assert.throws(unknown.validate,/requested_surface_invalid_state/);
 const collapsed=await check('const [d,setD]=useState("");return <Accordion title="Hidden"><Textarea value={d} onChange={setD}/></Accordion>;',request);assert.equal(collapsed.proof.edited,0);assert.throws(collapsed.validate,/requested_presentation_missing/);
});
test("actual Host Kernel preserves safe prose and does not replay raw or legacy envelope catalog false success",async()=>{
 const folder=await mkdtemp(join(tmpdir(),"bm-catalog-proof-"));const kernel=new AgentTaskKernel({directory:folder,ownerId:"synthetic-catalog-proof"});const access={session:"synthetic",valid:async()=>true};const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 try{for(const format of ["raw","legacy"]){const content="请设计一个交互工作台，用虚构数据进行练习，不需要任何外部信息。";const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:content,idempotencyKey:"catalog-proof-"+format,consent:true,runtimeBinding:binding,budget:{maxModelCalls:3,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content,uiMode:"interactive"}]}},access));const candidate=markdown('return <Text text="Static"/>;');let calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"catalog-fixture",supportsChatPlanning:true,directFreeChatFastPath:true,reasoner:async()=>{calls++;return {text:format==="raw"?candidate:JSON.stringify({kind:"reply",content:candidate}),finishReason:"stop"};}},access);
  let result=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&result.status==="running";i++){await new Promise(r=>setTimeout(r,10));result=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(calls,1);assert.equal(result.usage.toolCalls,0);assert.equal(result.status,"awaiting_answer",result.error);assert.equal(result.reply?.meta?.completeness,"partial");assert.ok(result.reply?.content.includes("A fictional example."));assert.doesNotMatch(result.reply?.content??"",/<Text|```/);
 }}finally{await kernel.close();await rm(folder,{recursive:true,force:true});}
});

test("untrusted catalog worker is bounded, cancellation terminates it, and a fresh proof remains healthy",{timeout:12000},async()=>{
 const request="Build an interactive workspace.";
 for(const code of ['while(true){} return <Text text="never"/>;','const a=new Array(50000000).fill(1); return <Text text={a.length}/>;']){
  const bad=await check(code,request);assert.equal(bad.proof.valid,false);assert.throws(bad.validate,/requested_surface_invalid_state/);
 }
 const controller=new AbortController();const pending=probeCatalogInteraction(markdown('while(true){} return <Text text="never"/>;'),request,controller.signal);
 setTimeout(()=>controller.abort(),60);await assert.rejects(pending,/abort/i);
 const good=await check('const [v,setV]=useState(0); return <Stack><Button label="Next" onClick={()=>setV(v+1)}/><Text text={v}/></Stack>;',request);
 assert.equal(good.proof.valid,true);assert.equal(good.proof.localAction,true);assert.doesNotThrow(good.validate);
});


test("failed authored region retains balanced inert code and independently verified sibling, never fabricates an editor",async()=>{
 const folder=await mkdtemp(join(tmpdir(),"bm-catalog-partial-fictional-"));const kernel=new AgentTaskKernel({directory:folder,ownerId:"synthetic-catalog-partial-fictional"});
 const access={session:"synthetic",valid:async()=>true};const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 const request="请设计一个可输入草稿并获得语义反馈的虚构工程练习，不需要外部信息。";
 const candidate="## Fictional exercise\nInspect the given function.\n\n```python\ndef rate(x):\n    return x * 2\n```\n\n```bm-ui\n<Stack><Textarea value={missingDraft} onChange={missingSetter}/><Button label=\"Send\" onClick={()=>setMissing(true)}/></Stack>\n```\n\n```bm-ui\n<Accordion title=\"Reference\"><Text text=\"A factual fictional reference.\"/></Accordion>\n```";
 try{
  const proof=await probeCatalogInteraction(candidate,request,new AbortController().signal);assert.ok(proof);assert.equal(proof.valid,false);assert.deepEqual(proof.issues,[{index:0,kind:"undeclared_reference"}]);assert.deepEqual(proof.initialValidIndices,[1]);assert.doesNotMatch(JSON.stringify(proof),/missingDraft/);
  assert.deepEqual([...await independentlyValidCatalogSiblings(candidate,request,proof,new AbortController().signal)],[1]);
  for(const format of ["raw","legacy"] as const){
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:request,idempotencyKey:"catalog-mixed-"+format,consent:true,runtimeBinding:binding,budget:{maxModelCalls:3,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content:request,uiMode:"interactive"}]}},access));let calls=0;
   await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"catalog-fixture",supportsChatPlanning:true,directFreeChatFastPath:true,reasoner:async()=>{calls++;return {text:format==="raw"?candidate:JSON.stringify({kind:"reply",content:candidate}),finishReason:"stop"};}},access);
   let result=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let i=0;i<300&&result.status==="running";i++){await new Promise(r=>setTimeout(r,10));result=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
   assert.equal(calls,1);assert.equal(result.usage.toolCalls,0);assert.equal(result.status,"awaiting_answer",result.error);assert.equal(result.reply?.meta?.completeness,"partial");
   assert.deepEqual(result.reply?.documentFailure,{kind:"partial",rejected:[0]});assert.match(result.reply?.content??"",/def rate\(x\):/);assert.match(result.reply?.content??"",/A factual fictional reference/);assert.doesNotMatch(result.reply?.content??"",/missingDraft|missingSetter|未交付可操作组件/);
  }
 }finally{await kernel.close();await rm(folder,{recursive:true,force:true});}
});

test("declared hooks followed by unambiguous final standalone JSX and multiline JSX quoted props use genuine guest semantics",async()=>{
 const result=await check('const [answer,setAnswer]=useState("");\n<Stack><Input value={answer} onChange={setAnswer}/><Text text="Line one\nLine two"/></Stack>',"Create an interactive editor where I can enter my draft.");
 assert.equal(result.proof.valid,true);assert.equal(result.proof.edited,1);
 const missing=await check('const [x,setX]=useState(""); return <Input value={unbound} onChange={setX}/>;', "Create an interactive editor.");
 assert.equal(missing.proof.valid,false);assert.equal(missing.proof.issues?.[0]?.kind,"undeclared_reference");
});

test("versioned numeric Metric remains accepted ViewIR only through actual Host interaction proof",async()=>{
 const request="Build an interactive workspace using fictional approved numeric values.";
 const code='const [v,setV]=useState(10.25); return <Stack><Metric label="Value" value={v} numericDisplay="intl-v1" motion="auto" fractionDigits={2}/><Button label="Apply" onClick={()=>setV(20.5)}/></Stack>;';
 const candidate=await check(code,request);assert.equal(candidate.proof.valid,true);assert.equal(candidate.proof.visibleChange,true);assert.doesNotThrow(candidate.validate);
 const passive=await check('return <Metric label="Value" value={10.25} numericDisplay="intl-v1" motion="auto" fractionDigits={2}/>;',request);assert.equal(passive.proof.valid,true);assert.throws(passive.validate,/requested_presentation_missing/);
});
