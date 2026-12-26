import assert from "node:assert/strict";
import test from "node:test";
import { explicitPresentationKind, normalizeReplyDocumentDraft, validateExplicitPresentation } from "../src/kernel/reply-document-acceptance.js";
import { localPresentationReplyReserve, compileLocalChatContext, stripTrailingPresentationFragment } from "@better-me/agent-contracts";
import { LocalChatAnalysisSchema } from "../src/kernel/model-protocol.js";
import { acceptsSelfContainedPresentation } from "../src/kernel/presentation-coverage.js";

test("simulation reserves more output only inside a measured 4K window; ordinary, small or unknown windows keep original caps",()=>{
 assert.equal(localPresentationReplyReserve(4096,"simulation"),1536);
 assert.equal(localPresentationReplyReserve(4096,"comparison"),768);assert.equal(localPresentationReplyReserve(2048,"simulation"),512);
 const compile=(windowTokens?:number)=>compileLocalChatContext({referenceDate:"2026-12-23",messages:[{id:"a",role:"user",content:"Simulate a short sequence."}],plainReply:true,presentation:"simulation",windowTokens});
 const sim=compile(4096);assert.equal(sim.budget.replyTokens,1536);assert.ok(sim.budget.estimatedInputTokens<=sim.budget.inputLimit);assert.ok(sim.budget.inputLimit+sim.budget.replyTokens+256===4096);
 assert.ok(compile().budget.replyTokens<=768);
 const base={mode:"local_free_chat_budget",retry:false,plainReply:true,presentation:"simulation",replyTokens:1536,nativeWindow:4096};
 assert.ok(LocalChatAnalysisSchema.safeParse(base).success);assert.ok(!LocalChatAnalysisSchema.safeParse({...base,replyTokens:1537}).success);
 assert.ok(!LocalChatAnalysisSchema.safeParse({...base,presentation:undefined}).success);
});
test("layout sentences or input counts do not request a reviewed prose delivery; no external evidence shortcut",()=>{
 for(const [text,kind] of [
  ["先解释关系，再放一个可操作工作台：速率默认8。实时联动显示2小时和5小时的结果。最后写一句假设。","composition"],
  ["先说明负值，再用交互柱状图展示净额：甲-17、乙0、丙24。图后写一句总结。","bar"],
  ["把虚构样本做成环形图：甲70、乙30。图后用一句话指出最大值。","donut"],
 ] as const) {
   assert.equal(explicitPresentationKind(text),kind);assert.equal(acceptsSelfContainedPresentation(text,kind),true);
 }
 for(const text of ["查询官网最新价格后做成环形图：甲、乙。","画柱状图：读取我的简历后对比两项证据。","生成两个独立文档，每个附环形图。","只用文字，不要生成柱状图。"])assert.equal(acceptsSelfContainedPresentation(text,explicitPresentationKind(text)),false);
});
test("partial transport residue is not prose, but actual requested source and unrelated JSON are preserved",()=>{
 const bad='{"simulation":{"steps":7,"state":[{"id":"a"}]],';
 assert.equal(stripTrailingPresentationFragment(bad,"生成交互式模拟"),"");
 assert.equal(stripTrailingPresentationFragment(bad,"同时给我原始 JSON"),bad);
 assert.equal(stripTrailingPresentationFragment('{"custom":"explanation"}',"展示柱状图"),'{"custom":"explanation"}');
});
test("normalize grounded positional comparison data; do not drop the second option or invent missing cells",()=>{
 const prompt="两项虚构候选：第一项20,000元、30分钟；第二项18,000元、15分钟。提供可排序的交互对比表。";
 const make=(rows:unknown[])=>normalizeReplyDocumentDraft({kind:"reply",content:"Takeaway",blocks:[{kind:"comparison",columns:["金额","用时"],rows}],after:"权衡用时与金额。"} ) as Parameters<typeof validateExplicitPresentation>[1];
 const one=make([{label:"第一项",cells:[20000,30]}]);
 assert.throws(()=>validateExplicitPresentation(prompt,one),/comparison_source_coverage/);
 const two=make([{label:"第一项",cells:[20000,30]},{label:"第二项",cells:[18000,15]}]);
 assert.doesNotThrow(()=>validateExplicitPresentation(prompt,two)); assert.ok("documentOrder" in two);
 assert.throws(()=>make([{label:"第一项",cells:[30]}]));
});
test("explicitly requesting one trend cannot be fulfilled by the same series twice, and legitimate multi-chart requests keep both",()=>{
 const chart={kind:"chart" as const,chartType:"line" as const,series:[{name:"Alpha",data:[{label:"A",value:2},{label:"B",value:null}]}]};
 const two={content:"Text",blocks:[chart,{...chart,series:[{...chart.series[0]!,name:"Trend explanation"}]}]};
 assert.throws(()=>validateExplicitPresentation("画出两个时点的趋势图，展示真实值与缺失。",two),/duplicate_presentation_view/);
 assert.doesNotThrow(()=>validateExplicitPresentation("生成两张独立的折线图，分别显示",two));
});

test("bare ports, years and action counts are not data authorization; incomplete source requests must still plan",async()=>{
 const { shouldUseDirectFreeChat }=await import("../src/kernel/conversation-preparation.js");
 for(const text of ["检查本机服务在9999、5173端口健康并生成交互对比表","调用 GitHub API 比较2025和2026提交数，生成柱状图","删除3个临时目录并展示柱状图比较2类回收空间","生成柱状图比较2025和2026的月度营收","生成柱状图，等待核实后填写。","根据虚构数据甲=2、乙=3，先调用服务，再画柱状图"]){
  assert.equal(acceptsSelfContainedPresentation(text,explicitPresentationKind(text)),false,text);
  const user={id:"synthetic",role:"user" as const,content:text};
  const task={kind:"free_chat",conversation:{messages:[user]},events:[]} as unknown as Parameters<typeof shouldUseDirectFreeChat>[0];
  assert.equal(shouldUseDirectFreeChat(task,user,undefined),false,text);
 }
});
test("published comparison binds explicit alternative and dimension labels incl transposition; reject excess and missing positional cells",async()=>{
 const {ComparisonDraftSchema}=await import("../src/kernel/presentation-coverage.js");
 const source="提供一个交互对比表。A成本10延迟20；B成本30延迟40。";
 const table=(columns:string[],rows:{label:string,cells:number[]}[])=>({kind:"comparison",columns,rows});
 const valid=table(["成本","延迟"],[{label:"A",cells:[10,20]},{label:"B",cells:[30,40]}]);
 const parsed=(block:unknown)=>normalizeReplyDocumentDraft({kind:"reply",content:"结论",blocks:[block]}) as Parameters<typeof validateExplicitPresentation>[1];
 assert.doesNotThrow(()=>validateExplicitPresentation(source,parsed(valid)));
 assert.doesNotThrow(()=>validateExplicitPresentation(source,parsed(table(["A","B"],[{label:"延迟",cells:[20,40]},{label:"成本",cells:[10,30]}]))));
 for(const wrong of [table(["延迟","成本"],valid.rows),table(valid.columns,[{label:"B",cells:[10,20]},{label:"A",cells:[30,40]}])])assert.throws(()=>validateExplicitPresentation(source,parsed(wrong)),/comparison_source_coverage/);
 for(const cells of [[10],[10,20,99]])assert.equal(ComparisonDraftSchema.safeParse(table(valid.columns,[{label:"A",cells}])).success,false);
});
test("explicit count counts the requested kind, not unrelated blocks",()=>{
 const prompt="生成2张柱状图，分别表示两个实验，A=10，B=20。";
 const chart={kind:"chart" as const,chartType:"bar" as const,series:[{name:"sample",data:[{label:"A",value:10}]}]};
 const run=(blocks:Parameters<typeof validateExplicitPresentation>[1]["blocks"])=>validateExplicitPresentation(prompt,{content:"结果",blocks});
 assert.throws(()=>run([chart]),/requested_presentation_count/);
 assert.throws(()=>run([chart,{...chart,chartType:"line"}]),/requested_presentation_count/);
 assert.doesNotThrow(()=>run([chart,{...chart,series:[{name:"sample",data:[{label:"B",value:20}]}]}]));
});

test("requested simulation step count is checked only for an unambiguous step horizon",()=>{
 const scene={kind:"simulation" as const,steps:10,assumptions:"Synthetic state",inputs:[],state:[],metrics:[],scene:[]};
 for(const r of ["做一个可播放的模拟：初始3、每轮2，共8轮。","生成交互式模拟，初始x=2，for 8 steps."]){
  assert.throws(()=>validateExplicitPresentation(r,{content:"模拟就绪",blocks:[scene]}),/simulation_step_count/);
  assert.doesNotThrow(()=>validateExplicitPresentation(r,{content:"模拟就绪",blocks:[{...scene,steps:8}]}));
 }
 for(const nonHorizon of ["生成可播放的模拟：初始8个计数，每轮增加1。","生成可播放的模拟：在第8轮切换阈值。","生成可播放的模拟：每隔8轮显示标记。","生成可播放的模拟：每轮步长8，不指定总时间。"])assert.doesNotThrow(()=>validateExplicitPresentation(nonHorizon,{content:"模拟就绪",blocks:[scene]}));
});

test("all delivered simulation shells honor the explicit transition horizon, including a canvas and an initial frame",()=>{
 const simulation={kind:"simulation" as const,steps:7,assumptions:"Synthetic",inputs:[],state:[{id:"v",initial:"2",next:"v+1"}],metrics:[{id:"m",label:"Value",formula:"v"}],scene:[{id:"dot",kind:"circle" as const,x:"v",y:30,radius:2}]};
 const request="在当前对话中生成可操作的交互界面，初始2，每次增加1，每代一个步进，最大6代。";
 const run=(text:string,steps:number)=>validateExplicitPresentation(text,{content:"Result",blocks:[{...simulation,steps}]});
 assert.throws(()=>run(request,7),/simulation_step_count/);assert.doesNotThrow(()=>run(request,6));
 // At most is an upper bound, not a mandatory total length.
 assert.doesNotThrow(()=>run(request,5));
 for(const text of ["设计交互式模拟，初始2，运行6回合。","Build an interactive simulation for 6 generations.","生成可播放的模拟，共6次迭代。"]){
  assert.throws(()=>run(text,7),/simulation_step_count/,text);assert.throws(()=>run(text,5),/simulation_step_count/,text);assert.doesNotThrow(()=>run(text,6),text);
 }
 // Ambiguous or control thresholds are not a global terminal step request.
 for(const text of ["生成可播放的模拟，第6代切换参数，上限64个。","设计可播放的模拟，每代增加6个。","生成可播放的模拟，第一场运行6代，第二场运行8代。","生成可播放的模拟，不要运行6代。","生成可播放的模拟，在第6回合改变颜色。"]){assert.doesNotThrow(()=>run(text,7),text);}
});
