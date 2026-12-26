import assert from "node:assert/strict";
import test from "node:test";
import { CompositionBlockSchema, LOCAL_CHAT_ESTIMATE_MARGIN } from "@better-me/agent-contracts";
import { explicitPresentationKind, presentationReplySchema, presentationReplyGuidance, normalizeReplyDocumentDraft, validateExplicitPresentation, validateReplyDocumentCandidate } from "../src/kernel/reply-document-acceptance.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { acceptsSelfContainedPresentation } from "../src/kernel/presentation-coverage.js";

const object=(title:string,dimension:string,draw:"circle"|"rect")=>({kind:"composition" as const,title,root:"p",inputs:[{id:"v",label:dimension,min:1,max:10,defaultValue:3}],nodes:[
 {id:"p",kind:"grid",columns:2,columnWidths:[2,1],children:["h","plot","press"]},{id:"h",kind:"heading",text:title},
 {id:"plot",kind:"scene",shapes:[draw==="circle"?{id:"point",kind:"circle",cx:"v*5",cy:30,r:3}:{id:"swatch",kind:"rect",x:10,y:10,width:"v*5",height:12}]},
 {id:"press",kind:"localButton",label:"＋",updates:[{input:"v",formula:"min(10,v+1)"}]}
]});
const doc=(block:unknown)=>({kind:"reply",content:"可在当前界面观察变化。",blocks:[block]});
test("general requests specify an interaction, not a business template or compulsory simulation",()=>{
 const brief="用以下虚构数据设计一个交互画布，参数默认3、范围1至10。样式由你决定。";
 assert.equal(explicitPresentationKind(brief),"canvas");assert.equal(acceptsSelfContainedPresentation(brief,"canvas"),true);
 assert.equal(explicitPresentationKind("设计一个可播放的互动界面，用本地按钮切换唱片封面，没有逐步推演。"),"canvas");
 assert.equal(explicitPresentationKind("设计一个可播放的实验。起始0，每轮增加2，持续8轮。"),"simulation");
 assert.equal(explicitPresentationKind("只用文字说明如何设计一个可交互画布，不要做页面。"),undefined);
 assert.equal(acceptsSelfContainedPresentation("读取我的文件后生成这个交互画布。","canvas"),false);
 assert.throws(()=>validateExplicitPresentation(brief,{content:"我可以为你做"}),/requested_presentation_missing/);
 for(const [title,dimension,shape] of [["调色练习","色带宽度","rect"],["排队示意","节点位置","circle"]] as const){
  const block=CompositionBlockSchema.parse(object(title,dimension,shape));
  const reply={kind:"reply",content:"现在可调整",blocks:[block]};
  assert.deepEqual(normalizeReplyDocumentDraft(reply),reply);
  assert.doesNotThrow(()=>validateReplyDocumentCandidate(reply));
  assert.doesNotThrow(()=>validateExplicitPresentation(brief,reply));
  assert.doesNotThrow(()=>validateExplicitPresentation("设计联动工作台，使控件与画面联动。",reply));
 }
});
test("authoring profiles choose a protocol budget, not scene-specific shapes or provider names",()=>{
 const canonical=doc(object("视图","值","rect"));
 const compact=doc({kind:"composition",inputs:[{id:"v",label:"x",min:1,max:10,defaultValue:3}],outputs:[{label:"计算值",formula:"v*2"}]});
 assert.ok(presentationReplySchema("composition",4096).safeParse(compact).success);
 assert.ok(!presentationReplySchema("composition",4096).safeParse(canonical).success);
 for(const presentation of ["composition","canvas"] as const){
   const protocol=careerTaskProtocol("free_chat",undefined,{mode:"local_free_chat_budget",plainReply:true,retry:false,presentation,nativeWindow:8192,replyTokens:768});
   assert.ok(protocol.schema.safeParse(canonical).success);assert.match(protocol.instructions,/localButton/);
 }
 const placeholder={kind:"chart" as const,chartType:"bar" as const,series:[{name:"样例",data:[{label:"x",value:1}]}]};assert.throws(()=>validateExplicitPresentation("设计一个交互画布，给我两个本地按钮调整位置。",{content:"已经实现按钮",blocks:[placeholder]}),/requested_surface_control_missing/);
 const cloud=careerTaskProtocol("free_chat");assert.ok(cloud.schema.safeParse(canonical).success);assert.ok(cloud.schema.safeParse({kind:"reply",content:"普通问题直接回答。"}).success);
 const sim=doc({kind:"simulation",steps:4,assumptions:"Synthetic",inputs:[{id:"x",label:"Input",min:1,max:3,defaultValue:2}],state:[{id:"s",initial:"0",next:"s+x"}],metrics:[{id:"m",label:"Output",formula:"s"}],scene:[{id:"dot",kind:"circle",x:"s",y:10,radius:3}],charts:[]});
 assert.ok(presentationReplySchema("simulation",8192).safeParse(sim).success,"rich measured models can construct scene geometry directly");
 assert.ok(!presentationReplySchema("simulation",4096).safeParse(sim).success,"4K wire still uses the smaller checked draft");
 assert.doesNotMatch(presentationReplyGuidance("composition",8192),/do not hand-build root/i);
 const bad=object("候选","参数","circle");Object.assign(bad.nodes.at(-1)!,{url:"https://example.invalid/write"});
 assert.throws(()=>validateReplyDocumentCandidate(doc(bad)),/invalid_reply_document_blocks/);
 const explicit="生成交互柱状图：甲2、乙5";const noBar=CompositionBlockSchema.parse(object("非柱图","x","circle"));assert.throws(()=>validateExplicitPresentation(explicit,{content:"任意界面",blocks:[noBar]}),/requested_presentation_missing/);
});

test("real Host and isolated Ollama-compatible wire store the two different canonical scenes without business templates or tool calls",async()=>{
 const {mkdtemp,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");const {join}=await import("node:path");const {createServer}=await import("node:http");
 const {careerRuntimeBinding,FreeChatTaskSchema}=await import("@better-me/agent-contracts");
 const {AgentTaskKernel}=await import("../src/kernel/service.js");const {createCareerTaskRuntimeResolver}=await import("../src/tasks/runtime.js");
 const dir=await mkdtemp(join(tmpdir(),"bm-free-surface-"));
 const kernel=new AgentTaskKernel({directory:dir,ownerId:"synthetic-canvas"});
 let runnerWindow=8192,current=object("A","A","rect");const requests:Array<{options:{num_ctx:number;num_predict:number};messages:{role:string;content:string}[];format:{properties:Record<string,unknown>}}>=[];
 const server=createServer(async(req,res)=>{
   res.setHeader("Content-Type","application/json");
   if(req.url==="/api/ps"){res.end(JSON.stringify({models:[{name:"synthetic-surface",context_length:runnerWindow}]}));return;}
   if(req.url!=="/api/chat"){res.statusCode=404;res.end();return;}
   let body="";for await(const part of req)body+=part;
   requests.push(JSON.parse(body));
   res.end(JSON.stringify({done:true,done_reason:"stop",message:{role:"assistant",content:JSON.stringify(doc(current))},prompt_eval_count:550,eval_count:250}));
 });
 try{
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const cfg={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-surface",baseUrl:"http://127.0.0.1:"+address.port+"/v1",apiKey:""}};
  const access={session:"synthetic-owner",valid:async()=>true};
  const getRuntime=createCareerTaskRuntimeResolver({nativeTools:{} as import("../src/native-tools/service.js").NativeAccountTools,routing:{} as import("../src/routing/service.js").AgentRouting,scan:async()=>{}});
  for(const [i,[label,unit,shape]] of ([["调色演示","宽度","rect"],["队列示意","位置","circle"]] as const).entries()){
   runnerWindow=i===0?4096:8192; current=object(label,unit,shape);const before=requests.length;
   const content="用虚构数据设计一个交互画布解释"+label+"，可调参数默认3，范围1至10。加一个本地按钮。";
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"surface-"+i,objective:"synthetic canvas",idempotencyKey:"synthetic-canvas-"+i,consent:true,runtimeBinding:careerRuntimeBinding(cfg),conversation:{messages:[{id:"u",role:"user",content}]}},access));
   const runtime=await getRuntime(cfg,access,task,async()=>{});
   await kernel.run(task.id,"start",{expectedRevision:task.revision,runtimeBinding:task.runtimeBinding,sourceFingerprint:task.sourceFingerprint,consent:true},runtime,access);
   let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));for(let n=0;n<250&&done.status==="running";n++){await new Promise(r=>setTimeout(r,15));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
   assert.equal(done.status,"awaiting_answer",done.error);assert.equal(requests.length-before,1);
   assert.equal(done.usage.toolCalls,0);assert.deepEqual(done.reply?.blocks,[CompositionBlockSchema.parse(current)]);
   const wire=requests.at(-1)!;assert.ok(wire.format.properties.blocks);assert.equal(wire.format.properties.operation,undefined);assert.match(wire.messages[0]!.content,/localButton/);assert.equal(wire.options.num_ctx,runnerWindow);
   const receipt=done.events.find(e=>e.trace?.context?.budget)?.trace?.context?.budget;assert.ok(receipt);
   assert.equal(receipt.replyTokens,wire.options.num_predict);
   const {estimatedInputTokens,inputLimit}=receipt;
   assert.ok(typeof estimatedInputTokens==="number" && typeof inputLimit==="number","budget receipt must contain numeric input estimate and limit");
   assert.ok(estimatedInputTokens<=inputLimit);
   const margin=Math.min(LOCAL_CHAT_ESTIMATE_MARGIN,Math.floor(runnerWindow/16));
   const ceiling=runnerWindow===4096?2048:3072;
   assert.equal(wire.options.num_predict,Math.min(ceiling,runnerWindow-margin-estimatedInputTokens),
     "explicit canvases use all available output space after the admitted prompt and safety margin");
   assert.equal(inputLimit+wire.options.num_predict+margin,runnerWindow);
   if(runnerWindow===8192)assert.equal(wire.options.num_predict,3072);
  }
 }finally{await kernel.close();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(dir,{recursive:true,force:true});}
});
