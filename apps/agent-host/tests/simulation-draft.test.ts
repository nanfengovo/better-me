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

test("repair tells a source-complete simulation every mismatched numeric field together, not just the first error", async()=>{
  const request="仅使用以下虚构且完整的数据，设计一个可播放的库存模拟。起始12，每轮默认新增4，可调1~9，最多4轮。";
  const {simulationSourceGuidance}=await import("../src/kernel/simulation-source.js");
  const {presentationReplyGuidance}=await import("../src/kernel/reply-document-acceptance.js");
  const incorrect=compileSimulationDraft(SimulationDraftSchema.parse({...sorting,steps:4,series:undefined,
    inputs:[{id:"cap",label:"每轮新增",min:1,max:9,defaultValue:9,step:1}],
    state:[{id:"queue",initial:"4",next:"queue+cap"}],
    metrics:[{id:"backlog",label:"库存",formula:"queue"}],visuals:[{metric:"backlog",style:"bar"}],
  }))!;
  assert.ok(incorrect);
  assert.throws(()=>validateExplicitPresentation(request,{content:"库存模拟",blocks:[incorrect]}),error=>{
    assert.ok(error instanceof Error && "feedback" in error);
    const feedback=String(error.feedback);
    assert.match(feedback,/state\[0\]\.initial.*12.*4/s);
    assert.match(feedback,/defaultValue[=: ]+4.*min[=: ]+1.*max[=: ]+9/s);
    assert.match(feedback,/actual.*defaultValue[=: ]+9/s);
    assert.doesNotMatch(feedback,/queue\+cap/,"never echo model formula text");
    return true;
  });
  const guidance=simulationSourceGuidance(request);
  assert.match(guidance,/state\[0\]\.initial=.*12.*inputs.*defaultValue=4/s);
  assert.doesNotMatch(presentationReplyGuidance("simulation"),/"steps":4|"defaultValue":2/,"no competing example literals in the small-model prompt");
});

test("explicit same-unit single-state benchmarks verify default and changed-input trajectories without inferring ambiguous metrics",()=>{
  const request="仅使用以下虚构且完整的数据，设计一个可播放的库存模拟。起始12件，每轮默认新增4件，可调1~9，最多4轮。默认4轮后28件；改为9件每轮，4轮后48件。";
  const make=(next:string,unit="件",additionalState=false)=>compileSimulationDraft(SimulationDraftSchema.parse({
    ...sorting,steps:4,series:undefined,
    inputs:[{id:"cap",label:"新增",min:1,max:9,defaultValue:4,step:1,unit}],
    state:[{id:"queue",initial:"12",next},...(additionalState?[{id:"other",initial:"0",next:"other+1"}]:[])],
    metrics:[{id:"backlog",label:"库存",formula:"queue",unit}],visuals:[{metric:"backlog",style:"bar"}],
  }))!;
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[make("queue+cap")]}));
  assert.throws(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[make("min(40,queue+cap)")]}),error=>{
    assert.ok(error instanceof Error && "feedback" in error);
    assert.match(error.message,/simulation_source_benchmark/);
    assert.match(String(error.feedback),/9.*4.*48.*40/s);
    return true;
  });
  assert.throws(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[make("queue+cap*2")]}),/simulation_source_benchmark/);
  // Auxiliary states cannot skip explicit unit-bound benchmarks. An incompatible
  // unit cannot establish that the user's explicit benchmark has been fulfilled.
  assert.throws(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[make("queue+cap*2","件",true)]}),/simulation_source_benchmark/);
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[make("queue+cap","件",true)]}));
  assert.throws(()=>validateExplicitPresentation(request,{content:"模拟",blocks:[make("queue+cap*2","箱")]}),/simulation_source_benchmark/);
  const water="仅使用以下虚构数据，设计一个可播放的实验。起始0L，每轮默认进水3L，可调0~15L，最多10轮；默认10轮后30L；改为10L每轮，10轮后100L。";
  const waterBlock=(next:string)=>compileSimulationDraft(SimulationDraftSchema.parse({...sorting,steps:10,series:undefined,
    inputs:[{id:"cap",label:"每轮输入",min:0,max:15,defaultValue:3,step:1,unit:"L"}],state:[{id:"queue",initial:"0",next}],
    metrics:[{id:"backlog",label:"累计",formula:"queue",unit:"L"}],visuals:[{metric:"backlog",style:"bar"}]}))!;
  assert.doesNotThrow(()=>validateExplicitPresentation(water,{content:"模拟",blocks:[waterBlock("min(100,queue+cap)")]}));
  assert.throws(()=>validateExplicitPresentation(water,{content:"模拟",blocks:[waterBlock("min(80,queue+cap)")]}),/simulation_source_benchmark/);
});

test("recorded fictional Gemma multi-state draft cannot bypass explicit source benchmarks or capacity",()=>{
  const request="仅使用以下虚构且完整的数据，设计一个简洁有质感、可直接在当前对话中操作的交互式水箱模拟器。水箱容量100L，起始0L，每轮默认进水3L，可调0~15L，最多10轮；达到容量停止。必须有可调进水量、播放/暂停、单步、重置、当前水量和剩余容量、随轮次变化的折线图，以及清晰的水位视觉。初始3L，默认10轮后30L；改为10L每轮，10轮后100L。不要只给代码或文字说明。无需读取简历或调用外部工具。";
  // Public final semantics of the fictional Gemma run, no raw inference.
  const make=(initial:string,next:string,unit?:string)=>compileSimulationDraft(SimulationDraftSchema.parse({
    kind:"simulation",steps:10,assumptions:"虚构的容量实验。",
    inputs:[{id:"inflow_rate",label:"每轮进水量 (L)",min:0,max:15,defaultValue:3,...(unit?{unit}:{})}],
    state:[{id:"water_level",initial,next},{id:"round",initial:"0",next:"round+1"}],
    metrics:[{id:"current_volume",label:"当前水量 (L)",formula:"water_level",unit:"L"},{id:"remaining_capacity",label:"剩余容量 (L)",formula:"100-water_level",unit:"L"}],
    visuals:[{metric:"current_volume",style:"dot"},{metric:"remaining_capacity",style:"bar"}],
  }))!;
  const verify=(block:ReturnType<typeof make>)=>validateExplicitPresentation(request,{content:"模拟",blocks:[block]});
  assert.throws(()=>verify(make("3","water_level+inflow_rate")),/simulation_source_/);
  assert.throws(()=>verify(make("3","water_level+inflow_rate","L")),/simulation_source_/);
  assert.throws(()=>verify(make("0","water_level+inflow_rate","L")),/simulation_source_capacity/);
  assert.doesNotThrow(()=>verify(make("0","min(100,water_level+inflow_rate)","L")));
  // A false model may reach the capacity, then drain and refill it. Endpoint
  // matching is not enough; the user explicitly requested stopping.
  assert.throws(()=>verify(make("0","choose(gte(water_level,100),90,min(100,water_level+inflow_rate))","L")),/simulation_source_capacity/);
  // Do not combine one state's initial/default with another's counterfactual.
  const mixed=make("0","choose(eq(inflow_rate,3),min(100,water_level+inflow_rate),0)","L");
  mixed.state[1]={id:"round",initial:"0",next:"choose(eq(inflow_rate,10),min(100,round+inflow_rate),0)"};
  mixed.metrics.push({id:"other_volume",label:"其他状态",formula:"round",unit:"L"});
  assert.throws(()=>verify(mixed),/simulation_source_benchmark/);
});
