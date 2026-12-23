import test from "node:test";
import assert from "node:assert/strict";
import { runReplySimulation, SimulationBlockSchema, replyDocumentSemanticIssues } from "@better-me/agent-contracts";
import { normalizeReplyDocumentDraft, presentationReplySchema, validateExplicitPresentation } from "../src/kernel/reply-document-acceptance.js";
import { compileSimulationDraft, SimulationDraftSchema } from "../src/kernel/simulation-draft.js";

const sorting={
  kind:"simulation",title:"分拣台实验",steps:4,assumptions:"虚构。每轮先到达后处理，初始空队列。",
  inputs:[{id:"cap",label:"处理上限",min:1,max:2,defaultValue:1,step:1,unit:"件"}],
  series:[{id:"arrivals",values:[2,0,3,0]}],
  state:[{id:"queue",initial:"0",next:"max(0,queue+arrivals-cap)"},{id:"completed",initial:"0",next:"completed+min(queue+arrivals,cap)"}],
  metrics:[{id:"backlog",label:"积压",formula:"queue",unit:"件"},{id:"total",label:"累计完成",formula:"completed",unit:"件"}],
  visuals:[{metric:"backlog",style:"bar"},{metric:"total",style:"dot"}],
};
test("compact simulation compiles generic semantic metrics into dynamic scene and chart, with immutable input series",()=>{
  const draft=SimulationDraftSchema.parse(sorting);
  const block=compileSimulationDraft(draft);assert.ok(block);assert.deepEqual(replyDocumentSemanticIssues([block]),[]);
  assert.deepEqual(block.series,[{id:"arrivals",values:[2,0,3,0]}]);
  assert.deepEqual(block.inputs.map(x=>x.id),["cap"]);
  const a=runReplySimulation(block),b=runReplySimulation(block,{cap:2,arrivals:99});
  assert.ok(a.ok&&b.ok);
  assert.deepEqual(a.frames.slice(1).map(f=>[f.metrics.backlog,f.metrics.total]),[[1,1],[0,2],[2,3],[1,4]]);
  assert.deepEqual(b.frames.slice(1).map(f=>[f.metrics.backlog,f.metrics.total]),[[0,2],[0,2],[1,4],[0,5]]);
  assert.deepEqual({...a.frames[3]!.metrics},{backlog:2,total:3});
  assert.deepEqual({...b.frames[3]!.metrics},{backlog:1,total:4});
  assert.notDeepEqual(a.frames[3]!.scene,b.frames[3]!.scene);
  assert.deepEqual(block.charts?.[0]?.metrics,["backlog","total"]);
  const wire=normalizeReplyDocumentDraft({kind:"reply",content:"仅教学模拟",blocks:[draft]}) as {blocks:unknown[]};
  assert.deepEqual(wire.blocks,[block]);
  assert.equal(presentationReplySchema("simulation").safeParse({kind:"reply",content:"experiment",blocks:[draft]}).success,true);
});
test("time-series inputs cannot collide with state, be padded or be edited through local parameters",()=>{
  const draft=SimulationDraftSchema.parse(sorting);
  assert.equal(compileSimulationDraft({...draft,series:[{id:"cap",values:[2,0,3,0]}]}),null);
  assert.equal(compileSimulationDraft({...draft,series:[{id:"arrivals",values:[2,0]}]}),null);
  assert.equal(compileSimulationDraft({...draft,visuals:[{metric:"unknown",style:"bar"}]}),null);
  assert.equal(compileSimulationDraft({...draft,visuals:[{metric:"backlog",style:"bar"},{metric:"backlog",style:"dot"}]}),null);
});
test("full scene declaration remains valid and unchanged for rich generation",()=>{
  const {visuals:_,...rest}=sorting;
  const rich=SimulationBlockSchema.parse({...rest,scene:[{id:"ball",kind:"circle",x:"10+queue*10",y:30,radius:3}]});
  assert.equal(rich.kind,"simulation");
  const wire={kind:"reply",content:"Experiment",blocks:[rich]};
  assert.deepEqual(normalizeReplyDocumentDraft(wire),wire);
});

test("independent explicit counterfactual rejects wrong immutable input values and wrong allowed control",()=>{
  const request="生成一个可播放的交互模拟。第1～4轮到达量分别是2、0、3、0。处理上限初始为每轮1件，只允许把这个上限改为2件。全部是虚构教学数据。";
  const block=compileSimulationDraft(SimulationDraftSchema.parse(sorting));assert.ok(block);
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[block]}));
  const wrong=SimulationBlockSchema.parse({...block,series:[{id:"arrivals",values:[2,1,3,0]}]});
  assert.throws(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[wrong]}),/simulation_source_series/);
  const wrongDefault=SimulationBlockSchema.parse({...block,inputs:[{...block.inputs[0]!,defaultValue:2}]});
  assert.throws(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[wrongDefault]}),/simulation_source_input/);
  const wrongStep=SimulationBlockSchema.parse({...block,inputs:[{...block.inputs[0]!,step:0.5}]});
  assert.throws(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[wrongStep]}),/simulation_source_input/);
});
test("Host binds literal source series to its registered ID without asking the model to copy values",async()=>{
  const {bindSimulationSourceSeries,simulationSourceFacts}=await import("../src/kernel/simulation-source.js");
  const request="生成一个可播放的交互模拟。第1～4轮到达量分别是2、0、3、0。处理上限初始为每轮1件，只允许把这个上限改为2件。全部是虚构教学数据。";
  assert.deepEqual(simulationSourceFacts(request).series,[{id:"source_series_1",values:[2,0,3,0]}]);
  const {series:_,...base}=sorting;
  const draft={...base,state:base.state.map(rule=>({...rule,next:rule.next.replaceAll("arrivals","source_series_1")}))};
  const wire={kind:"reply",content:"教学实验",blocks:[draft]};
  const bound=bindSimulationSourceSeries(wire,request);
  const compiled=normalizeReplyDocumentDraft(bound) as {blocks:import("@better-me/agent-contracts").SimulationBlock[]};
  const block=compiled.blocks[0]!;
  assert.deepEqual(block.series,[{id:"source_series_1",values:[2,0,3,0]}]);
  const result=runReplySimulation(block,{cap:2});
  assert.ok(result.ok);assert.deepEqual({...result.frames[3]!.metrics},{backlog:1,total:4});
  assert.deepEqual(bindSimulationSourceSeries(wire,"没有给出任何数据"),wire);
  const maliciousCopy={...wire,blocks:[{...draft,series:[{id:"source_series_1",values:[99,99,99,99]}]}]};
  const safe=normalizeReplyDocumentDraft(bindSimulationSourceSeries(maliciousCopy,request)) as {blocks:import("@better-me/agent-contracts").SimulationBlock[]};
  assert.deepEqual(safe.blocks[0]!.series,[{id:"source_series_1",values:[2,0,3,0]}]);
});
