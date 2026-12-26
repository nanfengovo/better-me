import assert from "node:assert/strict";
import test from "node:test";
import {createReplyBlockRepairReceipt,applyReplyBlockRepair,applySameRunReplyBlockRepair,planReplyBlockRepair} from "../src/kernel/reply-block-repair.js";
const scope={taskId:"synthetic",turn:1,generation:2,sourceFingerprint:"synthetic-source"};
const chart={kind:"chart",chartType:"bar",series:[{name:"Counts",data:[{label:"A",value:3}]}]};
const table={kind:"comparison",columns:[{key:"number",label:"Number"}],rows:[{label:"A",values:{number:4}}]};
const invalid={kind:"chart",chartType:"line",series:[{name:"bad",data:[{label:"A",value:"bad"}]}]};
const document={kind:"reply",content:"Original prose remains fixed.",blocks:[chart,invalid,table],documentOrder:[{kind:"text",text:"Original prose remains fixed."},{kind:"block",index:0},{kind:"block",index:1},{kind:"block",index:2}]};
test("local patch preserves original siblings and prose; rejected block index remains stable across checkpoint serialization",()=>{
  const receipt=createReplyBlockRepairReceipt(document,scope)!;assert.ok(receipt);
  const recovered=JSON.parse(JSON.stringify(receipt)) as typeof receipt;
  assert.deepEqual(recovered.frozen.accepted.map(x=>x.index),[0,2]);assert.deepEqual(recovered.frozen.rejected.map(x=>x.index),[1]);
  const patch={repairId:recovered.id,replacements:[{index:1,block:{...chart,chartType:"line"}}]};
  const result=applyReplyBlockRepair(recovered,scope,patch);assert.ok(result.ok);
  assert.equal(result.wire.content,document.content);assert.deepEqual(result.wire.blocks[0],receipt.frozen.accepted[0]!.block);assert.deepEqual(result.wire.blocks[2],receipt.frozen.accepted[1]!.block);assert.deepEqual(result.wire.documentOrder,document.documentOrder);
  assert.deepEqual(applyReplyBlockRepair(recovered,scope,patch),result);
  for(const candidate of [{...patch,content:"changed"},{...patch,replacements:[{index:0,block:chart}]},{...patch,replacements:[...patch.replacements,...patch.replacements]},{...patch,replacements:[{index:1,block:invalid}]},{...patch,repairId:"1".repeat(64)}]){
    const failure=applyReplyBlockRepair(recovered,scope,candidate);assert.equal(failure.ok,false);if(!failure.ok)assert.deepEqual(failure.partial,receipt.partial);
  }
  assert.equal(applyReplyBlockRepair(recovered,{...scope,turn:2},patch).ok,false);
  assert.equal(applyReplyBlockRepair(recovered,{...scope,generation:3},patch).ok,false);
  assert.equal(applyReplyBlockRepair(recovered,{...scope,sourceFingerprint:"other"},patch).ok,false);
  const edited=structuredClone(recovered);edited.frozen.content="changed";assert.deepEqual(applyReplyBlockRepair(edited,scope,patch),{ok:false,reason:"stale_repair_receipt"});
  assert.deepEqual(recovered,receipt);
});
test("does not overlap special program/text review or business actions; no accepted sibling means no local repair",()=>{
  assert.equal(createReplyBlockRepairReceipt({...document,actions:[{type:"resume_share_request"}]},scope),undefined);
  assert.equal(createReplyBlockRepairReceipt({...document,blocks:[invalid,invalid],documentOrder:undefined},scope),undefined);
  assert.equal(createReplyBlockRepairReceipt({...document,blocks:[chart,invalid,{kind:"program"}]},scope),undefined);
  assert.equal(createReplyBlockRepairReceipt({...document,blocks:[chart,invalid,{kind:"textReview"}]},scope),undefined);
});

test("explicit owner-scoped v2 extracts real rejected slots even if none passed",()=>{
  const scoped={...scope,ownerId:"owner-a"};
  const original={...document,blocks:[invalid,invalid],documentOrder:[{kind:"text",text:"A real request."},{kind:"block",index:1},{kind:"block",index:0}]};
  const receipt=createReplyBlockRepairReceipt(original,scoped,{allowZeroAccepted:true})!;
  assert.ok(receipt);assert.equal(receipt.protocolVersion,2);assert.deepEqual(receipt.frozen.accepted,[]);
  assert.deepEqual(receipt.frozen.rejected.map(x=>x.index),[0,1]);assert.deepEqual(receipt.partial.blocks,[]);
  assert.notEqual(receipt.partial.content,original.content);assert.equal(receipt.partial.documentOrder,undefined);
  const patch={repairId:receipt.id,replacements:[{index:0,block:chart},{index:1,block:table}]};
  const checkpoint=JSON.parse(JSON.stringify(receipt)) as typeof receipt;
  const result=applyReplyBlockRepair(checkpoint,scoped,patch);assert.ok(result.ok);
  assert.deepEqual(result.wire.documentOrder,original.documentOrder);assert.deepEqual(result.wire.blocks.map(b=>b.kind),["chart","comparison"]);
  assert.equal(applyReplyBlockRepair(checkpoint,{...scoped,ownerId:"owner-b"},patch).ok,false);
  assert.equal(applyReplyBlockRepair(checkpoint,{...scoped,generation:3},patch).ok,false);
  assert.equal(applyReplyBlockRepair(checkpoint,{...scoped,taskId:"other"},patch).ok,false);
  assert.equal(applyReplyBlockRepair(checkpoint,scoped,{...patch,replacements:[patch.replacements[0]]}).ok,false);
  const oldVersion=structuredClone(checkpoint);delete oldVersion.protocolVersion;
  assert.equal(applyReplyBlockRepair(oldVersion,scoped,patch).ok,false);
});
test("v2 refuses unproven slots, empty or malformed envelopes, and missing owner; one genuine rejected slot works",()=>{
  const scoped={...scope,ownerId:"owner-a"};const opt={allowZeroAccepted:true};
  const single={kind:"reply",content:"A genuine candidate.",blocks:[invalid]};
  assert.ok(createReplyBlockRepairReceipt(single,scoped,opt));
  assert.equal(createReplyBlockRepairReceipt(single,scope,opt),undefined);
  assert.equal(createReplyBlockRepairReceipt(single,scoped),undefined);
  for(const candidate of [null,"bad JSON",{...single,blocks:[]},{...single,blocks:[null]},
    {...single,blocks:[{kind:"unknown"}]},{...single,partialDocument:[0]},
    {kind:"reply",content:"A text fallback",documentFailure:{partialDocument:[0]}},
    {...single,documentOrder:[{kind:"block",index:9}]},{...single,actions:[]},
    {...single,blocks:[{kind:"program"}]},{...single,blocks:[{kind:"textReview"}]}]){
    assert.equal(createReplyBlockRepairReceipt(candidate,scoped,opt),undefined);
  }
});


test("model-facing repair projection contains only actual slot and Host guidance, never original source or candidate values",()=>{
  const secret="PRIVATE_SENTINEL_never_return";
  const scoped={...scope,ownerId:secret,sourceFingerprint:secret};
  const raw={...document,content:secret,blocks:[{...chart,series:[{name:secret,data:[{label:secret,value:3}]}]},
    {...invalid,series:[{name:secret,data:[{label:secret,value:secret,[secret]:secret}]}]}],documentOrder:undefined};
  const plan=planReplyBlockRepair(raw,scoped)!;
  assert.ok(plan);assert.ok(plan.receipt.id);
  assert.deepEqual(plan.request.rejected.map(x=>[x.index,x.kind]),[[1,"chart"]]);
  assert.ok(plan.request.rejected[0]!.feedback.includes("blocks"));
  assert.ok(plan.request.rejected[0]!.feedback.includes("value"));
  assert.ok(!JSON.stringify(plan.request).includes(secret));
  assert.deepEqual(Object.keys(plan.request).sort(),["rejected"]);
  assert.equal(plan.maxModelCalls,1);assert.equal(plan.maxToolCalls,0);
  assert.equal(planReplyBlockRepair(raw,{...scope}),undefined);
  assert.equal(planReplyBlockRepair({...raw,blocks:[chart,{kind:"program_invalid"}]},scoped),undefined);
  assert.equal(planReplyBlockRepair({...raw,blocks:[chart,{kind:"textReview"}]},scoped),undefined);
  assert.equal(planReplyBlockRepair({...raw,blocks:[chart,{kind:"unknown"}]},scoped),undefined);
  assert.equal(planReplyBlockRepair({...raw,blocks:[chart],documentOrder:undefined},scoped),undefined);
});

test("actual scene relation feedback names failing typed operands and geometry without echoing author IDs",()=>{
  const scoped={...scope,ownerId:"synthetic-owner"};
  const hiddenId="PRIVATE_SENTINEL_DO_NOT_RETURN";
  const make=(edge:{kind:"line";x1:number;y1:number;x2:number;y2:number}|{kind:"path";d:string},cx:number)=>({
    kind:"composition",root:"root",nodes:[
      {kind:"stack",id:"root",children:["scene"]},
      {kind:"scene",id:"scene",shapes:[{...edge,id:hiddenId},{kind:"circle",id:"marker",cx,cy:10,r:1}],
        relations:[{kind:"pointOnSegment",point:"marker",segment:hiddenId},...(edge.kind==="path"?[{kind:"insideViewBox",shape:hiddenId}]:[])]}]
  });
  const original=(block:unknown)=>({kind:"reply",content:"Synthetic geometric example.",blocks:[block]});
  const wrongOperand=make({kind:"path",d:"M 0 10 L 10 10"},5);
  const first=planReplyBlockRepair(original(wrongOperand),scoped)!;
  assert.ok(first);
  const feedback=first.request.rejected[0]!.feedback;
  assert.match(feedback,/relations\[0\]/);assert.match(feedback,/pointOnSegment/);
  assert.match(feedback,/segment.*line.*path/i);assert.match(feedback,/relations\[1\].*insideViewBox.*observed path/);assert.doesNotMatch(feedback,/PRIVATE_SENTINEL|M 0 10/);
  const offSegment=make({kind:"line",x1:0,y1:10,x2:10,y2:10},15);
  const failed=applySameRunReplyBlockRepair(first.receipt,scoped,{replacements:[{index:0,block:offSegment}]});
  assert.equal(failed.ok,false);if(failed.ok)throw Error("must not accept invalid geometry");
  assert.equal(failed.diagnostic?.code,"invalid_reply_document_semantics");
  assert.match(failed.diagnostic?.feedback??"",/circle center.*finite line segment/i);
  assert.doesNotMatch(JSON.stringify(failed.diagnostic),/PRIVATE_SENTINEL/);
  const fixed=applySameRunReplyBlockRepair(first.receipt,scoped,{replacements:[{index:0,block:make({kind:"line",x1:0,y1:10,x2:10,y2:10},5)}]});
  assert.ok(fixed.ok);
});


test("same-run model response has no authority token; Host binds its trusted receipt after strict envelope validation",()=>{
  const scoped={...scope,ownerId:"owner-a"}; const plan=planReplyBlockRepair(document,scoped)!;
  const patch={replacements:[{index:1,block:chart}]};
  assert.equal(Object.hasOwn(plan.request,"repairId"),false);
  const result=applySameRunReplyBlockRepair(plan.receipt,scoped,patch);assert.ok(result.ok);
  assert.deepEqual(result.wire.blocks[0],plan.receipt.frozen.accepted[0]!.block);
  assert.deepEqual(result.wire.blocks[2],plan.receipt.frozen.accepted[1]!.block);
  for(const invalidPatch of [{...patch,repairId:plan.receipt.id},{...patch,repairId:"1".repeat(64)},{...patch,actions:[]},{replacements:[{block:chart}]},
    {replacements:[{index:0,block:chart}]},{replacements:[{index:1,block:invalid}]}]){
    assert.equal(applySameRunReplyBlockRepair(plan.receipt,scoped,invalidPatch).ok,false);
  }
  for(const stale of [{...scoped,ownerId:"other"},{...scoped,taskId:"other"},{...scoped,turn:9},{...scoped,generation:9},{...scoped,sourceFingerprint:"other"}]){
    assert.deepEqual(applySameRunReplyBlockRepair(plan.receipt,stale,patch),{ok:false,reason:"stale_repair_receipt"});
    assert.deepEqual(applySameRunReplyBlockRepair(plan.receipt,stale,{}),{ok:false,reason:"stale_repair_receipt"});
  }
  const legacy=createReplyBlockRepairReceipt(document,scope)!;
  assert.deepEqual(applySameRunReplyBlockRepair(legacy,scope,patch),{ok:false,reason:"stale_repair_receipt"});
  assert.equal(applyReplyBlockRepair(plan.receipt,scoped,patch).ok,false);
  assert.equal(applyReplyBlockRepair(plan.receipt,scoped,{...patch,repairId:"1".repeat(64)}).ok,false);
  assert.deepEqual(applyReplyBlockRepair(plan.receipt,scoped,{...patch,repairId:plan.receipt.id}),result);
});
