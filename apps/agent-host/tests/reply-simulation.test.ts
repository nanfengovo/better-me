import assert from "node:assert/strict";
import test from "node:test";
import {once} from "node:events";
import { evaluateSafeFormula, SimulationBlockSchema, runReplySimulation, projectSimulationScene, replyDocumentSemanticIssues, ReplyDocumentBlocksSchema, riskTierForReplyUiBlock, parseReplyUiBlock } from "@better-me/agent-contracts";
import { explicitPresentationKind, presentationReplySchema, validateExplicitPresentation, validateReplyDocumentCandidate } from "../src/kernel/reply-document-acceptance.js";

const cache = {
  kind:"simulation",title:"Illustrative cache compression",steps:18,assumptions:"Fictional constant 12k per turn; compact to 50k when exceeding threshold.",
  inputs:[{id:"threshold",label:"Threshold",min:100,max:180,defaultValue:180,step:10},{id:"mode",label:"Mode",min:0,max:1,defaultValue:0,options:[{label:"append",value:0},{label:"invalidate",value:1}]}],
  state:[{id:"used",initial:"20",next:"choose(gte(used+12,threshold),50,used+12)"},{id:"cost",initial:"0",next:"cost+choose(eq(mode,0),used*0.0003+12*0.003, (used+12)*0.003)"}],
  metrics:[{id:"tokens",label:"Used",formula:"used",unit:"k"},{id:"money",label:"Cost",formula:"cost",unit:"USD"}],
  scene:[{id:"fill",kind:"rect",x:5,y:35,width:"used/2",height:18,tone:"success"},{id:"limit",kind:"line",x:"threshold/2+5",y:25,x2:"threshold/2+5",y2:65,tone:"warning"}],
  charts:[{title:"Context",metrics:["tokens"]},{title:"Cost",metrics:["money"]}],
};
test("cache threshold parameter changes the full history and both metric/shape projections",()=>{
  const block=SimulationBlockSchema.parse(cache);const a=runReplySimulation(block),b=runReplySimulation(block,{threshold:100,mode:1});
  assert.ok(a.ok&&b.ok);assert.equal(a.frames.length,19);assert.equal(a.frames[0]!.metrics.tokens,20);
  assert.equal(a.frames[14]!.metrics.tokens,50);assert.equal(b.frames[7]!.metrics.tokens,50);
  assert.ok(b.frames[18]!.metrics.money!>a.frames[18]!.metrics.money!);
  assert.equal(projectSimulationScene(block,a.frames[14]!)?.[0]?.width,25);
  assert.deepEqual(runReplySimulation(block),a);
  assert.equal(riskTierForReplyUiBlock(block),"local_only");
  assert.equal(parseReplyUiBlock(JSON.stringify(block),false,"message:0").status,"placeholder");
  validateReplyDocumentCandidate({blocks:[block]});
});
test("same runtime models queue state with simultaneous updates, no domain-specific logic",()=>{
  const block=SimulationBlockSchema.parse({kind:"simulation",steps:8,assumptions:"Illustrative backlog; two jobs arrive, one leaves.",inputs:[],state:[{id:"queue",initial:"3",next:"queue+2-1"},{id:"previous",initial:"0",next:"queue"}],metrics:[{id:"length",label:"Queue",formula:"queue"},{id:"prior",label:"Previous",formula:"previous"}],scene:[{id:"queueBar",kind:"rect",x:10,y:30,width:"queue*5",height:10},{id:"machine",kind:"circle",x:"queue*3",y:75,radius:4}],charts:[{title:"Queue",metrics:["length","prior"]}]});
  const result=runReplySimulation(block);assert.ok(result.ok);assert.equal(result.frames[8]!.metrics.length,11);assert.equal(result.frames[8]!.metrics.prior,10);
});
test("same runtime computes compound growth with zero model or tool calls",()=>{
  const block=SimulationBlockSchema.parse({kind:"simulation",steps:5,assumptions:"Hypothetical constant 10% return, not a forecast.",inputs:[{id:"rate",label:"Rate",min:0,max:20,defaultValue:10}],state:[{id:"balance",initial:"100",next:"balance*(1+rate/100)"}],metrics:[{id:"total",label:"Balance",formula:"balance",unit:"USD"}],scene:[{id:"dot",kind:"circle",x:"balance/3",y:50,radius:5},{id:"caption",kind:"text",x:10,y:10,value:"balance",unit:"USD"}],charts:[{title:"Balance",metrics:["total"]}]});
  const result=runReplySimulation(block,{rate:0});assert.ok(result.ok);assert.equal(result.frames[5]!.metrics.total,100);
  const growth=runReplySimulation(block);assert.ok(growth.ok);assert.ok(Math.abs(growth.frames[5]!.metrics.total!-161.051)<1e-6);
});
test("conditional guards evaluate only the selected branch while validating both",()=>{
  assert.equal(evaluateSafeFormula("choose(gt(x,0),1/x,0)",{x:0}),0);
  assert.equal(evaluateSafeFormula("choose(gt(x,0),1/x,0)",{x:2}),0.5);
  assert.equal(evaluateSafeFormula("choose(0,1/0,2)",{}),2);
  assert.equal(evaluateSafeFormula("choose(0,secret,2)",{}),null);
  assert.equal(evaluateSafeFormula("choose(1,1/0,2)",{}),null);
});
test("reject unsafe formulas, duplicate IDs, invalid charts and geometry; fail closed on changed parameter",()=>{
  for(const bad of [
    {...cache,state:[{id:"used",initial:"0",next:"globalThis.fetch(1)"}]},
    {...cache,state:[{id:"used",initial:"0",next:"used+1"},{id:"used",initial:"1",next:"used"}]},
    {...cache,scene:[{id:"fill",kind:"rect",x:0,y:0,width:10,height:10,onClick:"alert(1)"}]},
    {...cache,charts:[{title:"Mixed units",metrics:["tokens","money"]}]},
    {...cache,steps:81},
    {...cache,inputs:[{id:"threshold",label:"Threshold",min:0,max:10,step:3,defaultValue:2},cache.inputs[1]]},
    {...cache,scene:Array.from({length:24},(_,i)=>({id:"shape"+i,kind:"rect",x:"1+".repeat(100)+"1",y:"1+".repeat(100)+"1",width:"1+".repeat(100)+"1",height:"1+".repeat(100)+"1"})),steps:80},
  ])assert.equal(ReplyDocumentBlocksSchema.safeParse([bad]).success,false);
  const unused=SimulationBlockSchema.parse({...cache,inputs:[...cache.inputs,{id:"unused",label:"Unused",min:0,max:1,defaultValue:0}]});
  assert.match(replyDocumentSemanticIssues([unused]).join(" "),/control must influence/);
  for(const shape of [{id:"invisible",kind:"circle",x:-1,y:-1,radius:1},{id:"invisible",kind:"line",x:-10,y:5,x2:5,y2:-10}]){
    const empty=SimulationBlockSchema.parse({...cache,scene:[shape]});
    assert.match(replyDocumentSemanticIssues([empty]).join(" "),/no visible scene geometry/);
  }
  const badGeometry=SimulationBlockSchema.parse({...cache,scene:[{id:"fill",kind:"rect",x:0,y:0,width:"-used",height:10}]});
  assert.match(replyDocumentSemanticIssues([badGeometry]).join(" "),/geometry/);
  const danger=SimulationBlockSchema.parse({...cache,state:[{id:"used",initial:"20",next:"1/(threshold-100)"},{id:"cost",initial:"0",next:"cost+1"}]});
  assert.equal(runReplySimulation(danger).ok,true);
  const invalid=runReplySimulation(danger,{threshold:100});assert.equal(invalid.ok,false);
  if(!invalid.ok)assert.equal(invalid.step,1);
});
test("explicit playback request is a presentation requirement, not a prose promise",()=>{
  const request="请生成一个可播放的交互式模拟，演示前缀缓存。";
  assert.equal(explicitPresentationKind(request),"simulation");
  assert.equal(explicitPresentationKind("不要生成可播放的动画，只用文字。"),undefined);
  assert.throws(()=>validateExplicitPresentation(request,{content:"I will build it"}));
  const block=SimulationBlockSchema.parse(cache);
  assert.doesNotThrow(()=>validateExplicitPresentation(request,{content:"Simulation",blocks:[block]}));
  const {scene:_,...draft}=block;
  assert.equal(presentationReplySchema("simulation").safeParse({kind:"reply",content:"Simulation",blocks:[draft]}).success,true);
  // Full arbitrary canvas remains a canonical block; compact local inference
  // no longer asks a small model to generate its SVG geometry.
  assert.equal(ReplyDocumentBlocksSchema.safeParse([block]).success,true);
});

test("real Host publishes a synthetic model response simulation and recovers the exact scene after restart",async()=>{
  const {mkdtemp,rm}=await import("node:fs/promises");
  const {createServer}=await import("node:http");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const {careerRuntimeBinding,FreeChatTaskSchema}=await import("@better-me/agent-contracts");
  const {AgentTaskKernel}=await import("../src/kernel/service.js");
  const {createCareerTaskRuntimeResolver}=await import("../src/tasks/runtime.js");
  const flags=["BETTERME_DIRECT_FREE_CHAT","BETTERME_NATIVE_CHAT_MESSAGES"] as const;
  const old=flags.map(key=>process.env[key]);
  const directory=await mkdtemp(join(tmpdir(),"bm-simulation-receipt-"));
  const ownerId="simulation-contract-fixture";
  const kernel=new AgentTaskKernel({ownerId,directory});
  let calls=0;
  const server=createServer(async(req,res)=>{
    for await(const chunk of req){void chunk;}
    calls++;
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({id:"sim-fixture",object:"chat.completion",model:"fixture",choices:[{index:0,finish_reason:"stop",message:{role:"assistant",content:JSON.stringify({kind:"reply",content:"Illustrative model assumptions are included.",blocks:[cache]})}}]}));
  });
  try{
    for(const key of flags)process.env[key]="1";
    server.listen(0,"127.0.0.1");await once(server,"listening");
    const addr=server.address();assert.ok(addr&&typeof addr==="object");
    const cfg={kind:"model" as const,modelSettings:{provider:"openai-compatible" as const,model:"fixture",apiKey:"synthetic",baseUrl:"http://127.0.0.1:"+addr.port+"/v1"}};
    const access={session:"simulation-contract",valid:async()=>true};
    const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"simulation-test",objective:"Illustrate a fictional cache",idempotencyKey:"simulation-test",consent:true,runtimeBinding:careerRuntimeBinding(cfg),conversation:{messages:[{id:"u1",role:"user",content:"生成一个可播放的交互模拟：虚构缓存初始20k，每轮新增12k，压缩阈值默认180k，可调100至180k，模拟18轮。使用教学假设，展示占用与费用趋势。"}]}},access));
    const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as import("../src/native-tools/service.js").NativeAccountTools,routing:{} as import("../src/routing/service.js").AgentRouting,scan:async()=>{}});
    const runtime=await resolve(cfg,access,task,async()=>{});
    await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
    let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    for(let i=0;i<500&&done.status==="running";i++){await new Promise(r=>setTimeout(r,20));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
    assert.equal(done.status,"awaiting_answer",done.error);assert.equal(calls,1);
    assert.deepEqual(done.reply?.blocks,[cache]);
    await kernel.close();
    const reopened=new AgentTaskKernel({ownerId,directory});
    try{
      const recovered=FreeChatTaskSchema.parse(await reopened.readTask(task.id));assert.equal(recovered.reply?.id,done.reply?.id);
      assert.deepEqual(recovered.reply?.blocks,[cache]);assert.equal(calls,1);
    }finally{await reopened.close();}
  }finally{
    for(const [i,key] of flags.entries()){if(old[i]===undefined)delete process.env[key];else process.env[key]=old[i];}
    try{await kernel.close();}finally{if(server.listening)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));await rm(directory,{recursive:true,force:true});}
  }
});
