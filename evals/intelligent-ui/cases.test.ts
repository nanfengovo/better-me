import test from "node:test";
import assert from "node:assert/strict";
import { intelligentUiCases } from "./cases.js";
test("100 distinct fictional scenarios across 20 domains and five presentation types",()=>{
  assert.equal(intelligentUiCases.length,100);
  assert.equal(new Set(intelligentUiCases.map(c=>c.id)).size,100);
  assert.equal(new Set(intelligentUiCases.map(c=>c.request)).size,100);
  for(const type of ["comparison","line","donut","calculator","composition"])assert.equal(intelligentUiCases.filter(c=>c.expected===type).length,20);
});
import { intelligentUiHoldout } from "./cases.js";
import { gradeReply } from "./grade.js";
test("holdout includes negative, paraphrased and revision cases outside baseline",()=>{
  assert.equal(new Set([...intelligentUiCases,...intelligentUiHoldout].map(c=>c.id)).size,100+intelligentUiHoldout.length);
  assert.ok(intelligentUiHoldout.some(c=>c.expected==="text"&&c.requireUncertainty));
  assert.ok(intelligentUiHoldout.some(c=>c.followUp?.expected==="text"));
  assert.ok(intelligentUiHoldout.some(c=>c.interaction));
});
test("grading rejects gratuitous UI, extra model calls, fabricated zero and code fences",()=>{
  const evidence={status:"awaiting_answer",content:"Temperature",modelCalls:1};
  const good={kind:"chart" as const,chartType:"line" as const,series:[{name:"values",data:[{label:"a",value:-2},{label:"b",value:null,status:"missing" as const},{label:"c",value:0}]}]};
  const criteria={expected:"line" as const,numbers:[-2,0],missing:true};
  assert.equal(gradeReply(criteria,{...evidence,blocks:[good]}).pass,true);
  assert.equal(gradeReply(criteria,{...evidence,blocks:[{...good,series:[{name:"values",data:[{label:"a",value:-2},{label:"b",value:0}]}]}]}).pass,false);
  assert.equal(gradeReply(criteria,{...evidence,blocks:[good],modelCalls:2}).pass,false);
  assert.equal(gradeReply({expected:"text"},{...evidence,blocks:[good]}).pass,false);
  assert.equal(gradeReply(criteria,{...evidence,blocks:[good],content:"\x60\x60\x60json\n[{}]"}).pass,false);
});
test("grading exercises actual safe formula after a control changes",()=>{
  const block={kind:"calculator" as const,inputs:[{id:"x",label:"units",min:1,max:20,defaultValue:3}],outputs:[{label:"total",formula:"x*12"}]};
  const evidence={status:"awaiting_answer",content:"locally adjustable",modelCalls:1,blocks:[block]};
  const criteria={expected:"calculator" as const,numbers:[3,36],interaction:{initial:3,changed:4,results:[48]}};
  assert.equal(gradeReply(criteria,evidence).pass,true);
  assert.equal(gradeReply(criteria,{...evidence,blocks:[{...block,outputs:[{label:"total",formula:"36"}]}]}).pass,false);
});
test("missing or locally degraded components cannot silently pass; recovery is independently scored",()=>{
  const evidence={status:"awaiting_answer",content:"Verified text retained",modelCalls:1};
  const chart={kind:"chart" as const,chartType:"line" as const,series:[{name:"measurements",data:[{label:"a",value:-2},{label:"b",value:null,status:"missing" as const},{label:"c",value:0}]}]};
  const criteria={expected:"line" as const,numbers:[-2,0],orderedSeries:[-2,null,0]};
  assert.equal(gradeReply(criteria,{...evidence,blocks:[chart],documentFailure:{kind:"partial",rejected:[1]}}).completeDelivery,false);
  assert.equal(gradeReply(criteria,{...evidence,blocks:[chart],documentFailure:{kind:"partial",rejected:[1]}}).pass,false);
  assert.equal(gradeReply(criteria,{...evidence,blocks:[chart]}).pass,true);
  assert.equal(gradeReply({...criteria,orderedSeries:[0,null,-2]},{...evidence,blocks:[chart]}).pass,false);
});
