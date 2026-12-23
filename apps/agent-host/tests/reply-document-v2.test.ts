import assert from 'node:assert/strict';
import test from 'node:test';
import { ReplyDocumentBlocksSchema } from '@better-me/agent-contracts';
import { parseFreeChatWire } from '../src/kernel/free-chat.js';
const comparison = { kind: 'comparison', columns: [{key:'cost',label:'Cost'}],rows:[{label:'A',values:{cost:10}}] };
const wrap = (block: unknown) => ({kind:'reply',content:'Result',blocks:[block]});
test('new model candidates reject duplicate columns, orphan cells, invalid sorting and ambiguous donut; historical blocks remain readable',()=>{
  const duplicate = {...comparison,columns:[...comparison.columns,...comparison.columns]};
  assert.ok(ReplyDocumentBlocksSchema.safeParse([duplicate]).success);
  for(const block of [duplicate,{...comparison,rows:[{label:'A',values:{unknown:10}}]},{...comparison,defaultSort:{key:'missing'}},{kind:'chart',chartType:'donut',series:[{name:'A',data:[{label:'a',value:1}]},{name:'B',data:[{label:'b',value:2}]}]}]) {
    assert.throws(()=>parseFreeChatWire(wrap(block)),/invalid_reply_document_semantics/);
  }
  assert.doesNotThrow(()=>parseFreeChatWire(wrap(comparison)));
});
const composition = {kind:'composition',title:'Capacity',root:'layout',inputs:[{id:'rate',label:'Rate',min:1,max:10,defaultValue:5}],nodes:[{id:'layout',kind:'grid',children:['control','metric','table']},{id:'control',kind:'slider',input:'rate'},{id:'metric',kind:'metric',label:'Total',formula:'rate*3'},{id:'table',kind:'block',block:comparison}]};
test('composition supports reusable local numeric input, reference binding and existing components; refuses cycles, unknown links and executable attributes',()=>{
  assert.ok(ReplyDocumentBlocksSchema.safeParse([composition]).success);
  for(const nodes of [
    [{id:'layout',kind:'grid',children:['layout']}],
    [{id:'layout',kind:'grid',children:['missing']}],
    [{id:'layout',kind:'grid',children:['x','x']},{id:'x',kind:'text',text:'hello'}],
    [{id:'layout',kind:'metric',label:'Bad',formula:'unknown*3'}],
    [{id:'layout',kind:'text',text:'hello',html:'<script/>'}],
    [{id:'layout',kind:'slider',input:'unknown'}],
  ]) assert.equal(ReplyDocumentBlocksSchema.safeParse([{...composition,nodes}]).success,false);
});

test("explicit requested presentation rejects a promise or ordinary code fence, but leaves unrelated code requests alone", async () => {
  const { validateExplicitPresentation } = await import("../src/kernel/reply-document-acceptance.js");
  assert.throws(()=>validateExplicitPresentation("请做一个交互计算器",{content:"I will create one"}),/requested_presentation_missing/);
  assert.throws(()=>validateExplicitPresentation("做成环形图，不要分成多系列",{content:"```json\n{}\n```"}),/requested_presentation_missing/);
  assert.doesNotThrow(()=>validateExplicitPresentation("交互计算器的源码怎么写",{content:"code"}));
  assert.doesNotThrow(()=>validateExplicitPresentation("你好",{content:"plain"}));
  assert.doesNotThrow(()=>validateExplicitPresentation("不要画环形图",{content:"plain"}));
  assert.doesNotThrow(()=>validateExplicitPresentation("交互计算器",{content:"Result",blocks:ReplyDocumentBlocksSchema.parse([composition])}));
});

test("invalid chart candidate returns bounded Host repair guidance without model-supplied text", async()=>{
  const { ReplyDocumentValidationError, validateReplyDocumentCandidate } = await import("../src/kernel/reply-document-acceptance.js");
  const privateFixture="PRIVATE_FIXTURE_DO_NOT_ECHO";
  assert.throws(()=>validateReplyDocumentCandidate(wrap({kind:"chart",chartType:"bar",series:[{name:privateFixture,data:[{label:privateFixture,value:-5,status:"na"}]}]})), error=>{
    assert.ok(error instanceof ReplyDocumentValidationError);
    assert.match(error.feedback,/blocks\.0\.series\.0\.data\.0/);
    assert.match(error.feedback,/NO status/);
    assert.doesNotMatch(error.feedback,/PRIVATE_FIXTURE/);
    return true;
  });
});

test("compact model-facing composition compiles to the same bounded tree without model-assigned layout IDs", async()=>{
  const { presentationReplySchema }=await import("../src/kernel/reply-document-acceptance.js");
  const draft={kind:"composition",layout:"grid",inputs:[{id:"x",label:"Rate",min:1,max:10,defaultValue:5}],items:[{kind:"slider",input:"x"},{kind:"metric",label:"Total",formula:"x*8"}]};
  assert.ok(presentationReplySchema("composition").safeParse(wrap({kind:"composition",layout:"grid",inputs:draft.inputs,outputs:[{label:"Total",formula:"x*8"}]})).success);
  assert.equal(presentationReplySchema("composition").safeParse({kind:"reply",content:"I will create it"}).success,false);
  const reply=parseFreeChatWire(wrap(draft));
  assert.equal(reply.kind,"reply");
  if(reply.kind!=="reply")return;
  const block=reply.blocks?.[0];
  assert.equal(block?.kind,"composition");
  if(block?.kind!=="composition")return;
  assert.equal(block.root,"layout");
  assert.deepEqual(block.nodes[0],{id:"layout",kind:"grid",children:["n0","n1"]});
  assert.throws(()=>parseFreeChatWire(wrap({...draft,items:[{kind:"metric",label:"Broken",formula:"missing*8"}]})),/invalid_reply_document_blocks/);
});

test("linked dashboard request requires an actual shared input-to-formula binding, not text placeholders", async()=>{
  const { validateExplicitPresentation }=await import("../src/kernel/reply-document-acceptance.js");
  const request="设计一个产能工作台，滑杆调产量并联动显示指标";
  const valid=ReplyDocumentBlocksSchema.parse([composition]);
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"Result",blocks:valid}));
  const fake=ReplyDocumentBlocksSchema.parse([{kind:"composition",root:"text",nodes:[{kind:"text",id:"text",text:"Will display results"}]}]);
  assert.throws(()=>validateExplicitPresentation(request,{content:"Result",blocks:fake}),/requested_presentation_missing/);
});


test("numeric workbench constructor derives generic slider/metric nodes from declared formulas",()=>{
 const wire=wrap({kind:"composition",layout:"grid",inputs:[{id:"rate",label:"Rate",min:1,max:10,defaultValue:5}],outputs:[{label:"Daily",formula:"rate*8"},{label:"Weekly",formula:"rate*40"}]});
 const reply=parseFreeChatWire(wire);assert.equal(reply.kind,"reply");
 if(reply.kind!=="reply")return;
 const block=reply.blocks?.[0];assert.equal(block?.kind,"composition");
 if(block?.kind!=="composition")return;
 assert.deepEqual(block.nodes.map(node=>node.kind),["grid","slider","metric","metric"]);
 assert.deepEqual(block.nodes.filter(node=>node.kind==="metric").map(node=>node.formula),["rate*8","rate*40"]);
});

test("verified UI removes redundant declarative JSON from prose but preserves explicit code requests",async()=>{
 const {cleanPresentationProse}=await import("../src/kernel/reply-document-acceptance.js");
 const blocks=ReplyDocumentBlocksSchema.parse([{kind:"chart",chartType:"bar",series:[{name:"income",data:[{label:"Jan",value:-3000}]}]}]);
 const declaration=JSON.stringify([{type:"chart",data:[{month:"Jan",net_income:-3000}]}]);
 const content="```json\n"+declaration+"\n```\n"+declaration;
 assert.doesNotMatch(cleanPresentationProse("展示交互柱状图",{content,blocks}),/json|net_income/);
 assert.equal(cleanPresentationProse("展示交互柱状图的JSON代码",{content,blocks}),content);
 assert.equal(cleanPresentationProse("展示交互柱状图",{content:"具体解释",blocks}),"具体解释");
 assert.equal(cleanPresentationProse("展示交互柱状图",{content:"说明\n\n```json\n[{",blocks}),"说明");
 assert.equal(cleanPresentationProse("展示交互柱状图的JSON代码",{content:"```json\n[{",blocks}),"```json\n[{");
 assert.equal(cleanPresentationProse("展示交互柱状图",{content:"```json\n{\"example\": ",blocks}),"```json\n{\"example\":");
});

test("compact numeric constructor drops controls unused by every output and generic visual trend requires a chart", async()=>{
 const {validateExplicitPresentation}=await import("../src/kernel/reply-document-acceptance.js");
 const draft=wrap({kind:"composition",inputs:[{id:"x",label:"Rate",min:1,max:10,defaultValue:5},{id:"unused",label:"Unused",min:1,max:10,defaultValue:5}],outputs:[{label:"Total",formula:"x*8"}]});
 const reply=parseFreeChatWire(draft);
 assert.equal(reply.kind,"reply");
 if(reply.kind!=="reply")return;
 const block=reply.blocks?.[0];
 assert.equal(block?.kind,"composition");
 if(block?.kind==="composition")assert.deepEqual(block.inputs?.map(input=>input.id),["x"]);
 assert.throws(()=>validateExplicitPresentation("画出仓库工单趋势：一月1、二月无记录、三月0",{content:"{"}),/requested_presentation_missing/);
});

test("a donut candidate cannot attach a contradictory calculated percentage note",()=>{
 const block={kind:"chart",chartType:"donut",series:[{name:"Budget",data:[{label:"A",value:3000,note:"37.5%"},{label:"B",value:3000,note:"50%"}]}]};
 assert.throws(()=>parseFreeChatWire(wrap(block)),/invalid_reply_document_semantics/);
 assert.ok(ReplyDocumentBlocksSchema.safeParse([block]).success,"historical documents remain readable");
});
