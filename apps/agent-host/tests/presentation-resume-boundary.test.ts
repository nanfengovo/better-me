import assert from "node:assert/strict";
import test from "node:test";
import { careerRuntimeBinding, FreeChatReplyDecisionSchema, FreeChatTaskSchema } from "@better-me/agent-contracts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { acceptResumeShareInterruption, decideChatStep, inspectChatCards, missingVisualSource } from "../src/kernel/chat-decision.js";
import { shouldUseDirectFreeChat } from "../src/kernel/conversation-preparation.js";
import { validateExplicitPresentation, explicitPresentationKind } from "../src/kernel/reply-document-acceptance.js";
import { acceptsSelfContainedPresentation, asksForExternalEvidence } from "../src/kernel/presentation-coverage.js";

const water="根据以下虚构数据生成一个可播放的交互模拟：容量100升的水箱，初始0升，10轮每轮流入3升，调节1到10升。无需读取简历或调用外部工具。";
const comparison="生成一个交互对比表：甲成本10；乙成本20。无需读取简历。";
const intent={operation:"直接交付",action:"visual_artifact",count:1,skills:[],languages:["zh"],criteria:["制作图表"],topics:[],layout:"literal",question:""};
const share=FreeChatReplyDecisionSchema.parse({kind:"reply",content:"需要简历。",actions:[{type:"resume_share_request",title:"共享简历",reason:"需要经历",continuePrompt:water}]});
const artifact=FreeChatReplyDecisionSchema.parse({kind:"reply",content:"生成视觉。",actions:[{type:"visual_artifact",title:"示例",chart:{kind:"bar",metric:"resume_evidence_count",axes:[{label:"示例",evidenceIds:["r1"]}]}}]});
test("self-contained visual requests do not acquire an unrelated resume requirement from an inferred action", async()=>{
 const dir=await mkdtemp(join(tmpdir(),"bm-presentation-consent-boundary-"));
 const kernel=new AgentTaskKernel({ownerId:"synthetic-presentation-owner",directory:dir});
 try{
  const access={session:"synthetic",valid:async()=>true};
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic-presentation",objective:"Synthetic presentation",consent:true,idempotencyKey:"water-fixture",runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u1",role:"user",content:water}]}},access));
  assert.equal(explicitPresentationKind(water),"simulation");
  assert.equal(asksForExternalEvidence(water),false);
  assert.equal(acceptsSelfContainedPresentation(water,"simulation"),true);
  assert.equal(shouldUseDirectFreeChat(task,task.conversation.messages[0],undefined),true);
  assert.equal(missingVisualSource(task),undefined);
  const misclassified=decideChatStep(task,intent,{loaded:[],canLoad:false});
  assert.equal(misclassified.next?.kind,"chat_conversation");
  assert.equal(misclassified.next?.kind==="chat_conversation"&&misclassified.next.action,undefined);
  assert.equal(acceptResumeShareInterruption(task,share,"clarification_bundle"),undefined);
  assert.throws(()=>inspectChatCards(task,artifact),/presentation_requires_reply_document/);
  assert.throws(()=>validateExplicitPresentation(water,share),/presentation_unrelated_resume_request/);
  const personal={...task,conversation:{messages:[{id:"u2",role:"user" as const,content:"请用当前简历画个人技能图，每项要有经历依据。"}]}};
  assert.equal(missingVisualSource(personal)?.actions?.[0]?.type,"resume_share_request");
  assert.equal(decideChatStep(personal,intent,{loaded:[],canLoad:false}).reply?.actions?.[0]?.type,"resume_share_request");
 }finally{await kernel.close();await rm(dir,{recursive:true,force:true});}
});
test("negated source mentions do not block supplied data, but positive follow-up tool requests remain operations",()=>{
 assert.equal(asksForExternalEvidence(comparison),false);
 assert.equal(asksForExternalEvidence(water+"但检查本机9999端口。"),true);
 assert.equal(asksForExternalEvidence(water+"同时调用 GitHub API。"),true);
 assert.equal(asksForExternalEvidence("用简历绘制图表"),true);
});

test("planned and direct free-chat paths recover an inferred resume artifact, preserve actual presentation and reserve no tool",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"bm-presentation-repair-"));
 const kernel=new AgentTaskKernel({ownerId:"fixture-owner",directory:dir});
 try{
  const access={session:"fixture-session",valid:async()=>true};
  const block={kind:"simulation",steps:10,assumptions:"虚构：容量100L，每轮流入可调。",inputs:[{id:"q",label:"每轮流入",min:1,max:10,defaultValue:3,step:1,unit:"L"}],state:[{id:"water",initial:"0",next:"min(100,water+q)"}],metrics:[{id:"amount",label:"当前水量",formula:"water",unit:"L"}],scene:[{id:"outline",kind:"rect",x:20,y:10,width:60,height:80},{id:"level",kind:"rect",x:22,y:"88-water*0.76",width:56,height:"water*0.76"}]};
  for(const direct of [false,true]){
   const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"fixture-water",objective:"Synthetic presentation",consent:true,idempotencyKey:"water-repair-"+direct,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u1",role:"user",content:water}]}},access));
   let calls=0;
   await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{
    runtimeFingerprint:"synthetic-water",supportsChatPlanning:true,directFreeChatFastPath:direct,
    reasoner:async()=>{
      calls++;
      if(calls===1)return JSON.stringify(direct ? {kind:"plan_delivery",action:"visual_artifact",count:1,criteria:["图表"]}:intent);
      return JSON.stringify({kind:"reply",content:"虚构水箱推演。",blocks:[block]});
    }
   },access);
   let done=task;
   for(let i=0;i<300;i++){done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));if(done.status!=="running")break;await new Promise(resolve=>setTimeout(resolve,5));}
   assert.equal(done.status,"awaiting_answer",done.error);
   assert.equal(done.reply?.blocks?.[0]?.kind,"simulation");
   assert.equal(done.reply?.actions,undefined);
   assert.equal(done.usage.toolCalls,0);
   assert.equal(calls,2);
  }
 }finally{await kernel.close();await rm(dir,{recursive:true,force:true});}
});

const actualWater="仅使用以下虚构且完整的数据，设计一个简洁有质感、可直接在当前对话中操作的交互式水箱模拟器。水箱容量100L，起始0L，每轮默认进水3L，可调0~15L，最多10轮；达到容量停止。必须有可调进水量、播放/暂停、单步、重置、当前水量和剩余容量、随轮次变化的折线图，以及清晰的水位视觉。初始3L，默认10轮后30L；改为10L每轮，10轮后100L。不要只给代码或文字说明。无需读取简历或调用外部工具。";
test("exact source-complete interactive simulation request cannot be classified as a form, skill interview, or prose-only answer",async()=>{
 const { simulationSourceFacts }=await import("../src/kernel/simulation-source.js");
 const { ReplyDocumentBlocksSchema }=await import("@better-me/agent-contracts");
 const { parseFreeChatWire }=await import("../src/kernel/free-chat.js");
 const dir=await mkdtemp(join(tmpdir(),"bm-water-matrix-repro-"));
 const kernel=new AgentTaskKernel({ownerId:"synthetic",directory:dir});
 try{
  const access={session:"synthetic",valid:async()=>true};
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:"Synthetic presentation",consent:true,idempotencyKey:"matrix-water",runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u1",role:"user",content:actualWater}]}},access));
  assert.equal(explicitPresentationKind(actualWater),"simulation");
  assert.equal(explicitPresentationKind("不要设计交互式模拟器。只讨论原理。"),undefined);
  assert.equal(acceptsSelfContainedPresentation(actualWater,"simulation"),true);
  for(const model of [{...intent,operation:"对话交互",action:"a2ui",skills:["ag-ui"],count:1},{...intent,operation:"对话交互",action:"text",skills:["grill-me"],count:0}]){
    const next=decideChatStep(task,model,{loaded:[],canLoad:true});
    assert.equal(next.next?.kind,"chat_conversation");
    assert.equal(next.next?.kind==="chat_conversation"&&next.next.action,undefined);
    assert.deepEqual(next.load,[]);
  }
  const explicitForm={...task,conversation:{messages:[{id:"form",role:"user" as const,content:actualWater,requestedAction:"a2ui" as const}]}};
  const form=decideChatStep(explicitForm,{...intent,operation:"对话交互",action:"a2ui",skills:["ag-ui"],count:1},{loaded:[],canLoad:true});
  assert.equal(form.next?.kind==="chat_conversation"&&form.next.action,"a2ui");
  assert.throws(()=>validateExplicitPresentation(actualWater,{content:"Here is how to build the water tank."}),/requested_presentation_missing/);
  assert.deepEqual(simulationSourceFacts(actualWater).defaultRange,{defaultValue:3,min:0,max:15});
  const block={kind:"simulation",steps:10,assumptions:"虚构：容量100L，每轮流入可调。",inputs:[{id:"q",label:"每轮流入",min:0,max:15,defaultValue:3,step:1,unit:"L"}],state:[{id:"water",initial:"0",next:"min(100,water+q)"}],metrics:[{id:"amount",label:"当前水量",formula:"water",unit:"L"},{id:"remaining",label:"余量",formula:"100-water",unit:"L"}],scene:[{id:"outline",kind:"rect",x:20,y:10,width:60,height:80}],charts:[{title:"水量",metrics:["amount"]}]};
  assert.doesNotThrow(()=>validateExplicitPresentation(actualWater,{content:"模拟",blocks:ReplyDocumentBlocksSchema.parse([block])}));
  assert.throws(()=>validateExplicitPresentation(actualWater,{content:"模拟",blocks:ReplyDocumentBlocksSchema.parse([{...block,steps:9}])}),/simulation_step_count/);
  assert.throws(()=>validateExplicitPresentation(actualWater,{content:"模拟",blocks:ReplyDocumentBlocksSchema.parse([{...block,state:[{...block.state[0],initial:"3"}]}])}),/simulation_source_initial/);
  assert.throws(()=>parseFreeChatWire({kind:"reply",content:null,["PRIVATE_KEY_DO_NOT_ECHO"]:"PRIVATE_VALUE_DO_NOT_ECHO"}),error=>{
    assert.ok(error instanceof Error && "feedback" in error);
    assert.match(String(error.feedback),/content/);
    assert.doesNotMatch(String(error.feedback),/PRIVATE_/);
    return true;
  });
 }finally{await kernel.close();await rm(dir,{recursive:true,force:true});}
});
