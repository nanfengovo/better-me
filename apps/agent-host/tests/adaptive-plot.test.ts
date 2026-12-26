import test from "node:test";
import assert from "node:assert/strict";
import { AdaptivePlotSchema, buildAdaptiveRepairPrompt, evaluateAdaptivePlot, evaluateSafeFormula,
  type AdaptivePlot, type FreeChatTask } from "@better-me/agent-contracts";
import { prepareAdaptiveReply } from "../src/kernel/adaptive-reply.js";
import { parseAdaptiveReply } from "../src/kernel/adaptive-wire.js";
import { verifyPlot } from "../src/kernel/adaptive-plot.js";
import { boundRepairRequest } from "../src/kernel/adaptive-continuation.js";

const request="请用一个能在回答中直接操作的交互式可视化，教我理解理想小球抛物线运动。小球从地面出发，重力加速度固定 9.8 m/s²，不计空气阻力。初始速度 20 m/s、角度 45°；可调整初速度和角度，轨迹、飞行时间、最大高度、水平射程实时联动，并能查看关键原理。请自主设计表现形式、界面和交互，不使用固定业务场景；数据和实验均为虚构物理示例，不读取简历、不读取个人记忆、不联网、不调用工具、不自动发送。";
const block:AdaptivePlot={type:"plot",title:"运动",principle:"分解速度",inputs:[
  {name:"v",label:"速度",value:20,min:0,max:50,unit:"m/s"},
  {name:"angle",label:"角度",value:45,min:0,max:90,unit:"°"}],
  x:"v*cos(angle)*t",y:"v*sin(angle)*t-0.5*9.8*t*t",end:"2*v*sin(angle)/9.8",
  metrics:[{name:"T",label:"飞行时间",expression:"end",unit:"s"},
    {name:"H",label:"最大高度",expression:"yMax",unit:"m"},
    {name:"L",label:"水平射程",expression:"xEnd",unit:"m"}]};
function task(content=request,prior:object[]=[]){
  return {id:"t",kind:"free_chat",events:[],runtimeBinding:{id:"model:ollama:test",location:"local"},
    conversation:{messages:[...prior,{id:"u",role:"user",content,adaptiveUi:true,uiMode:"auto"}]}} as unknown as FreeChatTask;
}
const plan=(t:FreeChatTask)=>prepareAdaptiveReply(t,/^exactly/u,4096);
test("an explicit parametric interaction fits a local turn without relaxing source and format boundaries",()=>{
  const result=plan(task());
  assert.equal(result?.flags.adaptivePlot,true);
  assert.equal(result?.prompt,request);
  assert.ok(result?.local?.budget.fits);
  for(const text of ["请联网获取真实数据。"+request,"只用纯文本回答，不能画图。"+request,
    "请对比两个方案的交互式曲线，用滑杆调整数值。","如何实现可调整参数的交互式曲线？",
    "不要使用滑杆或交互式曲线，讲原理。"]){
    assert.ok(!plan(task(text))?.flags.adaptivePlot,text);
  }
  const withSource=task();
  withSource.conversation.context={resumeSummary:{skills:["Go"]}};
  assert.ok(!plan(withSource)?.flags.adaptivePlot);
});
test("source-bound retry carries the original requirement alone and cannot be redirected by an edited marker",()=>{
  const old=[{id:"u1",role:"user",content:request},{id:"a",role:"assistant",content:"Rejected model bytes",
    meta:{source:"agent-host",taskId:"t",status:"ready"},documentFailure:{kind:"partial",rejected:[0]}}];
  for(const prompt of [buildAdaptiveRepairPrompt("1",request),buildAdaptiveRepairPrompt("1")]){
    assert.equal(plan(task(prompt,old))?.prompt,request);
  }
  const forged=task(buildAdaptiveRepairPrompt("1","different"),old);
  assert.equal(boundRepairRequest(forged,forged.conversation.messages),undefined);
  assert.equal(boundRepairRequest({...forged,id:"other"},task(buildAdaptiveRepairPrompt("1"),old).conversation.messages),undefined);
});
test("every point and measurement uses the same values, including the zero interval",async()=>{
  const output=JSON.stringify({blocks:[block]});
  const parse=(plot:boolean,restricted:boolean)=>parseAdaptiveReply(output,request,restricted,new AbortController().signal,false,plot);
  assert.equal((await parse(true,false)).missingInteraction,false);
  await assert.rejects(parse(false,false));
  await assert.rejects(parse(true,true));
  for(const [v,angle] of [[20,45],[25,30],[0,60],[15,0],[45,90]] as const){
    const result=evaluateAdaptivePlot(block,{v,angle})!;
    const vertical=v*Math.sin(angle*Math.PI/180),horizontal=v*Math.cos(angle*Math.PI/180);
    const end=2*vertical/9.8;
    for(const [i,n] of [end,vertical**2/19.6,horizontal*end].entries())assert.ok(Math.abs(result.metrics[i]!-n)<1e-7);
    for(const p of result.points){
      assert.ok(Math.abs(p.x-horizontal*p.t)<1e-7);
      assert.ok(Math.abs(p.y-(vertical*p.t-4.9*p.t**2))<1e-7);
    }
  }
  assert.equal(evaluateSafeFormula("sin(a)",{a:Math.PI/2}),1);
});
test("independent geometry, bounded expressions, default values, output coverage and live controls",()=>{
  const ellipse:AdaptivePlot={...block,x:"v*cos(t)",y:"angle*sin(t)",end:"360",
    metrics:[{name:"a",label:"横轴上限",expression:"xMax",unit:""},{name:"b",label:"纵轴上限",expression:"yMax",unit:""}]};
  const text="请生成一个可操作的交互式可视化，用两个滑杆调整椭圆半轴 a 和 b，实时联动显示椭圆轨迹和横纵坐标最大值。";
  assert.ok(plan(task(text))?.flags.adaptivePlot);
  assert.ok(verifyPlot(ellipse,text));
  assert.deepEqual(evaluateAdaptivePlot(ellipse)?.metrics,[20,45]);
  for(const invalid of [{x:"fetch(t)"},{y:"n*t"},{end:"t"},{end:"a.constructor"},
    {metrics:[block.metrics[0],block.metrics[0]]},{inputs:[block.inputs[0],block.inputs[0]]}]){
    assert.ok(!AdaptivePlotSchema.safeParse({...block,...invalid}).success);
  }
  assert.ok(!verifyPlot({...block,inputs:block.inputs.map(i=>({...i,value:1}))},request));
  assert.ok(!verifyPlot({...block,metrics:block.metrics.slice(1)},request));
  assert.ok(!verifyPlot({...block,x:"1",y:"1"},request));
  assert.ok(!verifyPlot({...ellipse,y:"sin(t)"},text));
  assert.ok(!verifyPlot({...ellipse,x:"v/(angle-90)"},text));
  assert.ok(!evaluateAdaptivePlot(block,{angle:91}));
});
test("a genuine invariant does not invalidate a live curve",()=>{
  const wave:AdaptivePlot={...block,x:"t",y:"sin(f*t)",end:"360",inputs:[
    {name:"f",label:"频率",value:3,min:1,max:5,unit:""}],
    metrics:[{name:"peak",expression:"yMax",label:"峰值",unit:""}]};
  assert.ok(verifyPlot(wave,"用滑块实时调整频率并观察曲线和峰值"));
  assert.ok(!verifyPlot(wave,"用滑块实时调整频率，曲线、峰值实时联动"));
});
test("a request to compare or add paths cannot silently collapse to a single revised plot",()=>{
  const history=[{id:"u1",role:"user",content:request},{id:"a",role:"assistant",content:"运动",adaptive:[block],
    meta:{source:"agent-host",taskId:"t",status:"ready"}}];
  const feedback="\n\n[UI feedback]\n"+JSON.stringify({type:"plot",title:"运动",changes:2});
  assert.ok(plan(task("把控制范围扩大"+feedback,history))?.flags.adaptivePlot);
  assert.equal(plan(task("请叠加第二条轨迹，和上一条对比"+feedback,history)),undefined);
});
test("matching equation labels are harmless, assignments and unbound expressions still fail",async()=>{
  const parse=(x:string)=>parseAdaptiveReply(JSON.stringify({blocks:[{...block,x,y:"y(t) = "+block.y,end:"t = "+block.end}]}),
    request,false,new AbortController().signal,false,true);
  assert.deepEqual((await parse("x = "+block.x)).adaptive,[block]);
  for(const x of ["z=t","x=t=1","x = fetch(t)","x = unknown*t"])await assert.rejects(parse(x));
  assert.ok(verifyPlot(block,"Interactive curve with sliders, initial amplitude 20 and frequency 45."));
  assert.ok(verifyPlot(block,"从初始位置 (0, 0) 出发，可调整角度和速度"));
});

import { careerTaskProtocol } from "../src/kernel/model-protocol.js";

test("cloud plots negotiate compact formulas only for eligible single-curve turns",()=>{
  const cloud=task();
  cloud.runtimeBinding={...cloud.runtimeBinding,id:"antigravity:example",location:"cloud"};
  const planned=plan(cloud);
  assert.equal(planned?.flags.adaptivePlot,true);
  assert.equal(planned?.local,undefined);
  assert.equal(planned?.prompt,request);
  const protocol=careerTaskProtocol("free_chat",undefined,{mode:"adaptive_reply",...planned?.flags});
  assert.match(protocol.instructions,/xMax/);
  assert.match(JSON.stringify(protocol.jsonSchema),/"formula"/);
  assert.doesNotMatch(JSON.stringify(careerTaskProtocol("free_chat",undefined,
    {mode:"local_free_chat_budget",...plan(task())?.flags,retry:false,plainReply:true,replyTokens:plan(task())?.local?.budget.replyTokens}).jsonSchema),/"formula"/);
  for(const text of ["可调整振幅的交互式曲线，实时对比两条曲线","请写代码生成可调整参数的交互式曲线","请联网查数据后生成可调整参数的交互式曲线"]){
    assert.ok(!plan({...task(text),runtimeBinding:cloud.runtimeBinding})?.flags.adaptivePlot,text);
  }
});

test("a false analytical shortcut is dropped even when it matches the initial view",async()=>{
  const metrics=block.metrics.map((m,i)=>({...m,...(i===1?{formula:"v*v*sin(angle)*sin(angle)/(2*9.8)"}:i===2?{formula:"v*v/9.8"}:{})}));
  const {adaptive}=await parseAdaptiveReply(JSON.stringify({blocks:[{...block,metrics}]}),request,false,new AbortController().signal,false,true);
  const plot=adaptive[0];
  assert.ok(plot?.type==="plot");
  assert.equal(plot.metrics[1]!.formula,metrics[1]!.formula);
  assert.equal(plot.metrics[2]!.formula,undefined);
  assert.ok(!AdaptivePlotSchema.safeParse({...block,metrics:[{...metrics[0],formula:"t"}]}).success);
});

test("invalid teaching notation cannot suppress the plot or weaken its required fields",async()=>{
  const parse=(candidate:object)=>parseAdaptiveReply(JSON.stringify({blocks:[candidate]}),request,false,new AbortController().signal,false,true);
  const metrics=block.metrics.map((m,i)=>({...m,formula:["", "v^2", "x(t)"][i]}));
  assert.deepEqual((await parse({...block,metrics})).adaptive,[block]);
  await assert.rejects(parse({...block,metrics,x:"v^2"}));
  await assert.rejects(parse({...block,metrics:metrics.map(m=>({...m,script:"run"}))}));
});

test("phrasing, negative code requests and seconds as a unit do not disqualify interactive curves",()=>{
  assert.ok(verifyPlot(block,"Default speed is 20 metres per second and angle is 45 degrees."));
  assert.ok(!verifyPlot(block,"Default speed is 20 metres per hour."));
  for(const text of ["请给一个交互式可视化，初速、角度可调，实时展示小球轨迹。",
    "Build an interactive trajectory with sliders for angle and speed, default speed is 20 metres per second.",
    "给一条可调节速度和角度的实时轨迹，不用写代码。"]){
    assert.ok(plan(task(text))?.flags.adaptivePlot,text);
  }
});

test("a periodic function cannot silently alias to a flat line on the initial grid",()=>{
  const wave:AdaptivePlot={...block,x:"t",y:"sin(f*t)",end:"360",
    inputs:[{name:"f",label:"频率",value:160,min:1,max:200,unit:""}],
    metrics:[{name:"A",label:"峰值",expression:"yMax",formula:"1",unit:""}]};
  const sampled=evaluateAdaptivePlot(wave)!;
  assert.ok(sampled.points.length>161 && sampled.points.length<=2561);
  assert.equal(sampled.metrics[0],1);
  assert.equal(evaluateAdaptivePlot(wave,{f:1})?.points.length,161);
  assert.equal(evaluateAdaptivePlot({...wave,y:"sin(10000*t)"}),undefined);
});
