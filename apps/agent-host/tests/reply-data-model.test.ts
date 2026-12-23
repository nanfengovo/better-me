import assert from "node:assert/strict";
import test from "node:test";
import { ReplyDocumentBlocksSchema, replyDocumentSemanticIssues } from "../../../packages/agent-contracts/src/reply-document.js";
import { ReplyDataReferenceSchema, resolveReplyDataReference } from "../../../packages/agent-contracts/src/reply-data-model.js";

test("ring shares use accepted numeric payload, distinguish missing, zero and undefined totals", () => {
  const blocks = ReplyDocumentBlocksSchema.parse([{kind:"chart", chartType:"donut",unit:"元",series:[{name:"Budget",data:[{label:"a",value:3000},{label:"b",value:1500},{label:"c",value:500},{label:"d",value:1000},{label:"zero",value:0},{label:"unknown",value:null},{label:"n/a",value:null,status:"na"}]}]}]);
  const share = (pointIndex:number) => resolveReplyDataReference(blocks,{kind:"chartPoint",blockIndex:0,seriesIndex:0,pointIndex,field:"share"});
  assert.equal(share(0).status,"value");
  assert.equal(share(0).display,"50%（已知合计）");
  assert.equal(share(4).display,"0%（已知合计）");
  assert.equal(share(5).status,"missing");
  assert.equal(share(6).status,"na");
  assert.equal(share(7).status,"invalid");
  assert.equal(ReplyDataReferenceSchema.safeParse({kind:"chartPoint",blockIndex:0,seriesIndex:0,pointIndex:0,field:"share",override:50}).success,false);
  const zeros = ReplyDocumentBlocksSchema.parse([{kind:"chart",chartType:"donut",series:[{name:"A",data:[{label:"a",value:0}]}]}]);
  assert.equal(resolveReplyDataReference(zeros,{kind:"chartPoint",blockIndex:0,seriesIndex:0,pointIndex:0,field:"share"}).status,"na");
});

test("numeric references derive from validated formulas and the same clamped input state", () => {
 const blocks = ReplyDocumentBlocksSchema.parse([{kind:"calculator",inputs:[{id:"x",label:"Rate",min:1,max:10,defaultValue:5}],outputs:[{label:"Total",formula:"x*8",unit:"h"}]}]);
 const ref = {kind:"calculatorOutput",blockIndex:0,outputIndex:0} as const;
 assert.equal(resolveReplyDataReference(blocks,ref).display,"40h");
 assert.equal(resolveReplyDataReference(blocks,ref,{0:{inputs:{x:99}}}).display,"80h");
 assert.equal(resolveReplyDataReference(blocks,{...ref,outputIndex:3}).status,"invalid");
});
test("non-finite chart domains, totals and initial formulas fail candidate acceptance without corrupting history", () => {
 const cases = [
   {kind:"chart",chartType:"bar",series:[{name:"A",data:[{label:"a",value:-1e308},{label:"b",value:1e308}]}]},
   {kind:"chart",chartType:"donut",series:[{name:"A",data:[{label:"a",value:1e308},{label:"b",value:1e308}]}]},
   {kind:"calculator",inputs:[{id:"x",label:"Rate",min:0,max:10,defaultValue:0}],outputs:[{label:"invalid",formula:"1/x"}]}
 ];
 for(const raw of cases) assert.ok(replyDocumentSemanticIssues(ReplyDocumentBlocksSchema.parse([raw])).length>0);
});

test("reference comparison cells and composition metrics without inventing missing values",()=>{
 const blocks=ReplyDocumentBlocksSchema.parse([
  {kind:"comparison",columns:[{key:"cost",label:"Cost"},{key:"note",label:"Note"}],rows:[{label:"A",values:{cost:0}},{label:"B",values:{note:"not supplied"}}]},
  {kind:"composition",root:"root",inputs:[{id:"x",label:"Rate",min:1,max:9,defaultValue:2}],nodes:[{id:"root",kind:"stack",children:["slider","metric"]},{id:"slider",kind:"slider",input:"x"},{id:"metric",kind:"metric",label:"Y",formula:"x*2"}]}
 ]);
 const cost={kind:"comparisonCell",blockIndex:0,rowIndex:0,columnKey:"cost"} as const;
 assert.equal(resolveReplyDataReference(blocks,cost).display,"0");
 assert.equal(resolveReplyDataReference(blocks,{...cost,rowIndex:1}).status,"missing");
 assert.equal(resolveReplyDataReference(blocks,{...cost,columnKey:"other"}).status,"invalid");
 const metric={kind:"compositionMetric",blockIndex:1,nodeId:"metric"} as const;
 assert.equal(resolveReplyDataReference(blocks,metric).display,"4");
 assert.equal(resolveReplyDataReference(blocks,metric,{1:{inputs:{x:3}}}).display,"6");
 assert.equal(resolveReplyDataReference(blocks,{...metric,nodeId:"slider"}).status,"invalid");
 const invalid=ReplyDocumentBlocksSchema.parse([{...blocks[1],nodes:[{id:"root",kind:"stack",children:["slider","metric"]},{id:"slider",kind:"slider",input:"x"},{id:"metric",kind:"metric",label:"Y",formula:"2"}]}]);
 assert.match(replyDocumentSemanticIssues(invalid).join(),/control must feed/);
});
