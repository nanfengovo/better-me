import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { careerRuntimeBinding, FreeChatTaskSchema, type FreeChatTask } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { canAuthorProgramUi } from "../src/kernel/program-reply.js";
import { explicitPresentationKind } from "../src/kernel/reply-document-acceptance.js";
import { admitsCloudPresentation } from "../src/kernel/conversation-preparation.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";

const prompt="仅用虚构且完整的参数，在当前对话中设计可操作的交互图形。小圆沿水平轴移动，位置默认3、范围1至10。改变参数时真实图形联动。无需读取简历或调用外部工具。";
const block={kind:"composition",root:"layout",inputs:[{id:"v",label:"Value",min:1,max:10,defaultValue:3,step:1}],nodes:[
 {id:"layout",kind:"stack",children:["control","scene","metric"]},
 {id:"control",kind:"slider",input:"v"},
 {id:"scene",kind:"scene",shapes:[{id:"shape",kind:"circle",cx:"v*5",cy:30,r:3}]},
 {id:"metric",kind:"metric",label:"Value",formula:"v"},
]};
const reply={kind:"reply",content:"虚构示例，可滑动控制圆点位置。",blocks:[block]};
const intent={operation:"直接交付",action:"text",count:0,skills:[],languages:["zh"],criteria:[],topics:[],layout:"literal",question:""};
const schemaChars=(mode?:Record<string,unknown>)=>{
 const p=careerTaskProtocol("free_chat",undefined,mode);return JSON.stringify(p.jsonSchema??toJsonSchema(p.schema)).length;
};

test("source-free cloud presentation saves an actual kernel routing round-trip; canonical validation remains",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-cloud-presentation-fast-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"synthetic-cloud"});
 const access={session:"synthetic-session",valid:async()=>true};
 const before=process.env.BETTERME_DIRECT_FREE_CHAT;
 const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 async function create(id:string,content=prompt,budget?:FreeChatTask["budget"]){return FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:"synthetic",idempotencyKey:"synthetic-"+id,consent:true,runtimeBinding:binding,...(budget?{budget}:{}),conversation:{messages:[{id:"u",role:"user",content}]}},access));}
 async function run(initial:FreeChatTask, flag:string|undefined, value:unknown=reply){
  if(flag===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=flag;
  const calls:Array<{mode:string|undefined;program:unknown;size:number;payload:string;instructions:number;schema:number}>=[];
  await kernel.run(initial.id,"start",{expectedRevision:initial.revision,sourceFingerprint:initial.sourceFingerprint,runtimeBinding:initial.runtimeBinding,consent:true},{runtimeFingerprint:"synthetic-cloud",supportsChatPlanning:true,directFreeChatFastPath:false,
   reasoner:async(p,_signal,_phase,_images,_candidate,contract)=>{
    const protocol=careerTaskProtocol("free_chat",undefined,contract);const mode=typeof contract?.mode==="string"?contract.mode:undefined;
    calls.push({mode,program:contract?.program,size:p.length,payload:p,instructions:protocol.instructions.length,schema:schemaChars(contract)});
    return JSON.stringify(mode==="chat_intent"?intent:value);
   }},access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(initial.id));
  for(let i=0;i<400&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(initial.id));}
  return {done,calls};
 }
 try{
  const task=await create("fast");
  assert.equal(admitsCloudPresentation(task,undefined,undefined),true);
  assert.equal(admitsCloudPresentation(task,undefined,"0"),false);
  const withLatest=(content:string):FreeChatTask=>({...task,conversation:{messages:[{id:"u",role:"user",content}]}});
  for(const content of [prompt+"但是读取我的简历。",prompt+"但是发送邮件。",prompt+"另生成3份报告。",prompt+"并查询线上状态。"]){assert.equal(admitsCloudPresentation(withLatest(content),undefined,undefined),false,content);}
  const workspace={...task,conversation:{...task.conversation,context:{currentJob:{title:"PRIVATE-FIXTURE"}}}};
  assert.equal(admitsCloudPresentation(workspace,undefined,undefined),false);
  const action={...task,conversation:{messages:[{...task.conversation.messages[0]!,requestedAction:"a2ui" as const}]}};
  assert.equal(admitsCloudPresentation(action,undefined,undefined),false);
  const fast=await run(task,undefined);const planned=await run(await create("planned"),"0");
  for(const r of [fast,planned]){assert.equal(r.done.status,"awaiting_answer",r.done.error);assert.equal(r.done.reply?.blocks?.[0]?.kind,"composition");assert.equal(r.done.usage.toolCalls,0);}
  assert.deepEqual(fast.calls.map(c=>c.mode),["cloud_presentation"]);
  assert.deepEqual(fast.done.events.filter(e=>e.chatActivity?.stage==="generating").map(e=>e.chatActivity?.skillCatalog),[undefined],"intentional source-free direct dispatch must not claim a budget limit");
  assert.equal(fast.calls[0]?.program,true);
  assert.equal(planned.calls.length,2);assert.equal(planned.calls[0]?.mode,"chat_intent");
  assert.ok(fast.calls[0]!.schema<planned.calls[1]!.schema*0.85);
  assert.ok(fast.calls[0]!.size<planned.calls[1]!.size*0.4);
  console.log("Synthetic model requests: old",JSON.stringify(planned.calls.map(({payload,...c})=>c)),"new",JSON.stringify(fast.calls.map(({payload,...c})=>c)));
  const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true});
  assert.ok(protocol.schema.safeParse(reply).success);
  const programReply={kind:"reply",content:"A different surface",blocks:[{kind:"program",runtime:"quickjs-ui-v1",source:"(input)=>({state:input.state,view:{root:'t',nodes:[{id:'t',kind:'text',text:'World'}]},draw:[]})",initialStateJson:"{}"}]};
  assert.ok(protocol.schema.safeParse(programReply).success);
  const plainTask=await create("plain-comparison","生成柱状图：甲10，乙20。无需读取简历。");
  assert.equal(admitsCloudPresentation(plainTask,undefined,undefined),true);
  assert.equal(canAuthorProgramUi(plainTask),false);
  const declarative=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:false});
  assert.equal(declarative.schema.safeParse(programReply).success,false);
  assert.doesNotMatch(declarative.instructions,/quickjs-ui-v1/);
  assert.match(declarative.instructions,/editor \{/);
  const chart=await run(plainTask,undefined,{kind:"reply",content:"图示。",blocks:[{kind:"chart",chartType:"bar",series:[{name:"数量",data:[{label:"甲",value:10},{label:"乙",value:20}]}]}]});
  assert.equal(chart.done.status,"awaiting_answer",chart.done.error);assert.equal(chart.done.reply?.blocks?.[0]?.kind,"chart");
  assert.deepEqual(chart.calls.map(c=>[c.mode,c.program]),[["cloud_presentation",false]]);
  assert.equal(protocol.schema.safeParse({...reply,actions:[{type:"resume_share_request"}]}).success,false);
  // Completely new wording. The user asks for actual behavior without
  // naming a particular UI format or requiring a canvas/domain template.
  const novel="让读者选择1至10的水平位置，初始3。显示对应的小圆与数值，移动位置会改变圆的位置；不需要联网或读取任何文件。";
  const novelTask=await create("novel-untyped",novel);
  assert.equal(explicitPresentationKind(novel),undefined);
  assert.equal(admitsCloudPresentation(novelTask,undefined,undefined),true);
  assert.equal(canAuthorProgramUi(novelTask),true);
  const novelRun=await run(novelTask,undefined);
  assert.equal(novelRun.done.reply?.blocks?.[0]?.kind,"composition");
  assert.deepEqual(novelRun.calls.map(c=>[c.mode,c.program]),[["cloud_presentation",true]]);
  assert.match(novelRun.calls[0]!.payload,/No forced block for ordinary text/);
  // The real Sol run exposed a false external-evidence result for an explicit
  // no-memory clause. It must retain the exact same one-pass, source-free route.
  const noMemoryTask=await create("novel-no-memory",novel+"不读取个人记忆。");
  const noMemoryRun=await run(noMemoryTask,undefined);
  assert.equal(noMemoryRun.done.status,"awaiting_answer",noMemoryRun.done.error);
  assert.equal(noMemoryRun.done.usage.toolCalls,0);
  assert.deepEqual(noMemoryRun.calls.map(c=>[c.mode,c.program]),[["cloud_presentation",true]]);
  const proseTask=await create("plain-no-file","请简要解释为什么石头下沉。不要求任何外部资料。");
  assert.equal(admitsCloudPresentation(proseTask,undefined,undefined),true);
  assert.equal(canAuthorProgramUi(proseTask),false);
  const proseRun=await run(proseTask,undefined,{kind:"reply",content:"密度高于水时会下沉。"});
  assert.equal(proseRun.done.status,"awaiting_answer",proseRun.done.error);
  assert.equal(proseRun.done.reply?.blocks?.length??0,0);
  assert.deepEqual(proseRun.calls.map(c=>[c.mode,c.program]),[["cloud_presentation",false]]);
  const english=await create("plain-english","Explain this familiar concept. Do not use any external data.");
  assert.equal(admitsCloudPresentation(english,undefined,undefined),true);
  assert.equal(canAuthorProgramUi(english),false);
  const conceptOnly=withLatest("如何制作交互界面？只用文字说明。无需联网。");
  assert.equal(admitsCloudPresentation(conceptOnly,undefined,undefined),true);
  assert.equal(canAuthorProgramUi(conceptOnly),false);
  assert.equal(canAuthorProgramUi(withLatest("做一个可操作的交互工作台。")),true);
  for(const content of ["你好","解释一下 HTTP 缓存。","帮我练习职场英语。","做一个可以调整参数的交互图形。"]){
    assert.equal(admitsCloudPresentation(withLatest(content),undefined,undefined),true,content);
  }
  assert.equal(canAuthorProgramUi(withLatest("你好")),false);
  assert.equal(canAuthorProgramUi(withLatest("帮我练习职场英语。")),true);
  const naturalRun=await run(await create("ordinary-hello","你好"),undefined,{kind:"reply",content:"你好！"});
  assert.equal(naturalRun.done.status,"awaiting_answer",naturalRun.done.error);
  assert.equal(naturalRun.done.usage.toolCalls,0);
  assert.equal(naturalRun.done.reply?.blocks?.length??0,0);
  assert.deepEqual(naturalRun.calls.map(c=>[c.mode,c.program]),[["cloud_presentation",false]]);
  const practiceRun=await run(await create("ordinary-practice","帮我练习职场英语。"),undefined,{kind:"reply",content:"先做一个小练习。"});
  assert.equal(practiceRun.done.status,"awaiting_answer",practiceRun.done.error);
  assert.equal(practiceRun.done.usage.toolCalls,0);
  assert.equal(practiceRun.done.reply?.blocks?.length??0,0,"plain text remains valid for optional UI");
  assert.deepEqual(practiceRun.calls.map(c=>[c.mode,c.program]),[["cloud_presentation",true]]);
  for(const content of ["Check server logs.", "Send a message to Alex.", "读取我的简历并修改。", "使用长期记忆规划学习。"]) {
    assert.equal(admitsCloudPresentation(withLatest(content),undefined,undefined),false,content);
    assert.equal(canAuthorProgramUi(withLatest(content)),false,content);
  }
  for(const request of [
    "不需要联网或读取任何文件，但是访问官网。",
    "不要求任何外部资料，但替我投递简历。",
    "无需联网，并查询官网。",
    "无需联网。列出3条建议。",
    "给我 3 条独立建议",
    "请生成两份不同的报告。",
    "List three independent suggestions.",
    "Provide two distinct documents.",
    "输出2份报告。无需联网。",
    "Give me three suggestions. No need to use any external data.",
  ])assert.equal(admitsCloudPresentation(withLatest(request),undefined,undefined),false,request);
  const safeHistory={...task,conversation:{messages:[{id:"prior",role:"user" as const,content:"你好"},{id:"prior-reply",role:"assistant" as const,content:"你好！"},{id:"u",role:"user" as const,content:"帮我练习英语。"}]}};
  assert.equal(admitsCloudPresentation(safeHistory,undefined,undefined),true);
  const investigated={...safeHistory,conversation:{messages:[safeHistory.conversation.messages[0]!,{...safeHistory.conversation.messages[1]!,meta:{localInvestigation:true as const,provider:"custom" as const,model:"fixture",source:"agent-host" as const,status:"ready" as const}},safeHistory.conversation.messages[2]!]}};
  const priorSource={...safeHistory,conversation:{messages:[{...safeHistory.conversation.messages[0]!,content:"读取我的简历。"},...safeHistory.conversation.messages.slice(1)]}};
  const priorToolUsed={...safeHistory,usage:{...safeHistory.usage,toolCalls:1}};
  for(const protectedHistory of [investigated,priorSource,priorToolUsed]){
    assert.equal(admitsCloudPresentation(protectedHistory,undefined,undefined),false);
    assert.equal(canAuthorProgramUi(protectedHistory),false);
  }
  const oldReference={...novelTask,conversation:{messages:[{id:"old",role:"user" as const,content:"historic source",references:[{id:"test-ref"}]} as unknown as FreeChatTask["conversation"]["messages"][number],...novelTask.conversation.messages]}};
  const oldAttachment={...novelTask,conversation:{messages:[{id:"old",role:"user" as const,content:"historic attachment",attachments:[{id:"test-attachment"}]} as unknown as FreeChatTask["conversation"]["messages"][number],...novelTask.conversation.messages]}};
  assert.equal(admitsCloudPresentation(oldReference,undefined,undefined),false);
  assert.equal(canAuthorProgramUi(oldReference),false);
  assert.equal(admitsCloudPresentation(oldAttachment,undefined,undefined),false);
  assert.equal(canAuthorProgramUi(oldAttachment),false);
  const oldAction={...novelTask,conversation:{messages:[{id:"old",role:"assistant" as const,content:"old action",actions:[{type:"resume_share_request"}]} as unknown as FreeChatTask["conversation"]["messages"][number],...novelTask.conversation.messages]}};
  assert.equal(admitsCloudPresentation(oldAction,undefined,undefined),false);
  assert.equal(canAuthorProgramUi(oldAction),false);
  assert.equal(admitsCloudPresentation({...novelTask,runtimeBinding:{...novelTask.runtimeBinding,location:"local"}},undefined,undefined),false);
  assert.equal(admitsCloudPresentation({...novelTask,runtimeBinding:{...novelTask.runtimeBinding,location:"unknown"}},undefined,undefined),false);
  // Original private workspace must stay in the ordinary route, regardless of
  // the user's wording about not reading external files.
  assert.equal(canAuthorProgramUi({...novelTask,conversation:{...novelTask.conversation,context:{currentJob:{title:"PRIVATE-FIXTURE"}}}}),false);
  // A repair still has to reserve within the same root budget. With one model
  // call allowed, an invalid reply cannot be regenerated on this shortcut.
  const budgetTask=await create("one-charge",novel,{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000});
  const budgetRun=await run(budgetTask,undefined,{kind:"reply",content:"bad",blocks:[{kind:"unknown"}]});
  assert.equal(budgetRun.calls.length,1);assert.equal(budgetRun.done.usage.modelCalls,1);assert.equal(budgetRun.done.usage.toolCalls,0);
  assert.notEqual(budgetRun.done.reply?.meta?.completeness,"complete");
  const forbidden=await run(await create("forbidden"),undefined,{...reply,actions:[{type:"resume_share_request",title:"not allowed",reason:"irrelevant",continuePrompt:prompt}]});
  assert.equal(forbidden.done.usage.toolCalls,0);assert.equal(forbidden.done.reply?.actions?.length??0,0);assert.notEqual(forbidden.done.reply?.meta?.completeness,"complete");
 }finally{if(before===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=before;await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("general verb-object scoping and passive next_steps preserve the 1-call cloud_presentation fast path",async()=>{
 const {asksForExternalEvidence,hasSourceFreeReplyMetadata}=await import("../src/kernel/presentation-coverage.js");
 const {buildCompactUiCatalogPrompt}=await import("@better-me/agent-contracts");
 const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 const base=(messages:FreeChatTask["conversation"]["messages"]):FreeChatTask=>({
  kind:"free_chat",id:"synthetic-general",ownerId:"synthetic",workspaceKey:"synthetic",objective:"synthetic",
  status:"running",revision:1,createdAt:"2026-12-25T00:00:00.000Z",updatedAt:"2026-12-25T00:00:00.000Z",
  sourceFingerprint:"0".repeat(64),turn:messages.filter(m=>m.role==="user").length,runtimeBinding:binding,
  budget:{maxModelCalls:10,maxToolCalls:10,maxActiveMs:60000},usage:{modelCalls:0,toolCalls:0,activeMs:0},
  events:[],conversation:{messages},
 });
 // Ordinary writing/language phrasing must not be misclassified as external/system mutations
 for(const text of [
  "帮我改写润色这段英文",
  "讲解英文连接词用法",
  "如何礼貌请求对方延期",
  "练习自由写作、改写润色、英文简历/面试沟通表达",
  "Please also check the tone of my question.",
  "Check my grammar and spelling.",
  "Check the wording of this paragraph.",
 ]){
  assert.equal(asksForExternalEvidence(text),false,text);
  assert.equal(admitsCloudPresentation(base([{id:"u",role:"user",content:text}]),undefined,undefined),true,text);
 }
 // Real external/system targets must still veto the source-free fast path
 for(const text of [
  "改写我的简历",
  "改写本地配置文件",
  "连接线上数据库",
  "请求外部API",
  "Check the tone of my question and check the live status.",
  "Check the grammar of my resume.",
  "Check the tone of the remote document.",
  "Check this file for spelling.",
 ]){
  assert.equal(asksForExternalEvidence(text),true,text);
  assert.equal(admitsCloudPresentation(base([{id:"u",role:"user",content:text}]),undefined,undefined),false,text);
 }
 // Passive next_steps follow-up chips on an earlier assistant message do not poison subsequent turns
 const withNextSteps=base([
  {id:"u1",role:"user",content:"我打算练习一下书面英语"},
  {id:"a1",role:"assistant",content:"我们可以先确认方向。",actions:[{type:"next_steps",title:"选择方向",options:[{label:"职场邮件",prompt:"我想练职场邮件"}]}]} as unknown as FreeChatTask["conversation"]["messages"][number],
  {id:"u2",role:"user",content:"那先帮我出一道 2 题的职场英文改写润色微练习"},
 ]);
 assert.equal(hasSourceFreeReplyMetadata(withNextSteps),true);
 assert.equal(admitsCloudPresentation(withNextSteps,undefined,undefined),true);
 // Stateful authorization actions still strictly veto
 const withShareRequest=base([
  {id:"u1",role:"user",content:"你好"},
  {id:"a1",role:"assistant",content:"需要共享吗？",actions:[{type:"resume_share_request",title:"共享简历",reason:"需要",continuePrompt:"继续"}]} as unknown as FreeChatTask["conversation"]["messages"][number],
  {id:"u2",role:"user",content:"那先帮我练改写润色"},
 ]);
 assert.equal(hasSourceFreeReplyMetadata(withShareRequest),false);
 assert.equal(admitsCloudPresentation(withShareRequest,undefined,undefined),false);
 // Verify compact catalog prompt stays strictly under 3200 chars and guards quiz initial state
 const catalogPrompt=buildCompactUiCatalogPrompt("auto");
 console.log("buildCompactUiCatalogPrompt('auto').length =", catalogPrompt.length);
 assert.ok(catalogPrompt.includes("start unanswered"), "Expected unanswered-initial-state quiz rule");
 assert.ok(catalogPrompt.length < 3200, `Expected < 3200 chars, got ${catalogPrompt.length}`);
});

test("per-turn model call ceiling stops runaway multi-step free_chat loops at max 5 calls",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-turn-call-cap-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"synthetic-turn-cap"});
 const access={session:"synthetic-session",valid:async()=>true};
 const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 const before=process.env.BETTERME_DIRECT_FREE_CHAT;
 process.env.BETTERME_DIRECT_FREE_CHAT="0";
 try{
  const task=FreeChatTaskSchema.parse(await kernel.createTask({
   kind:"free_chat",workspaceKey:"synthetic",objective:"synthetic",idempotencyKey:"turn-cap-loop",consent:true,runtimeBinding:binding,
   conversation:{messages:[{id:"u",role:"user",content:"请查一下我的简历并给出详细建议"}]},
  },access));
  let calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{
   runtimeFingerprint:"synthetic-cloud",supportsChatPlanning:true,directFreeChatFastPath:false,
   reasoner:async()=>{
    calls++;
    // Repeatedly request loading skills to simulate a non-terminating multi-step loop
    return JSON.stringify({kind:"load_skills",skills:["ag-ui"]});
   },
  },access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  for(let i=0;i<200&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  assert.equal(done.status,"failed");
  assert.ok(done.usage.modelCalls<=5,`Expected <= 5 calls per turn, got ${done.usage.modelCalls}`);
  assert.ok(calls<=5,`Expected <= 5 reasoner dispatches, got ${calls}`);
 }finally{
  if(before===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT;else process.env.BETTERME_DIRECT_FREE_CHAT=before;
  await kernel.close();
  await rm(directory,{recursive:true,force:true});
 }
});

test("repairFreeChatJsonEnvelope strips leading <channel|> and </think> drafts without corrupting prose mentions",async()=>{
 const {repairFreeChatJsonEnvelope}=await import("../src/kernel/free-chat.js");
 // Exact Gemma 4 `<channel|>` + unescaped newline double-envelope shape
 const gemmaRaw='{"kind":"reply","content":"Hello!\nLet me know.<channel|>{"kind":"reply","content":"Hello!\nLet me know."}';
 const repairedGemma=JSON.parse(repairFreeChatJsonEnvelope(gemmaRaw)) as {kind:string;content:string};
 assert.equal(repairedGemma.kind,"reply");
 assert.equal(repairedGemma.content,"Hello!\nLet me know.");
 assert.ok(!repairedGemma.content.includes("<channel|>"));

 // Leading </think> reasoning tag followed by fenced JSON envelope
 const thinkRaw='<think>Drafting answer...</think>\n```json\n{"kind":"reply","content":"Ready."}\n```';
 const repairedThink=JSON.parse(repairFreeChatJsonEnvelope(thinkRaw)) as {kind:string;content:string};
 assert.deepEqual(repairedThink,{kind:"reply",content:"Ready."});

 // Legitimate JSON envelope mentioning <channel|> inside prose must remain untouched
 const proseMention=JSON.stringify({kind:"reply",content:"Gemma sometimes emits <channel|> inside drafts."});
 assert.deepEqual(JSON.parse(repairFreeChatJsonEnvelope(proseMention)),{kind:"reply",content:"Gemma sometimes emits <channel|> inside drafts."});

 // Exact Gemma 4 unescaped English quotation marks + raw newlines inside `"content"`
 const unescapedQuotes='{"kind":"reply","content":"### Exercise 1\n\n**Original Sentence:** "I think maybe we should do this, if okay."\n\nSay "hello", then finish."}';
 const repairedQuotes=JSON.parse(repairFreeChatJsonEnvelope(unescapedQuotes)) as {kind:string;content:string};
 assert.equal(repairedQuotes.kind,"reply");
 assert.match(repairedQuotes.content,/"I think maybe we should do this, if okay\."/);
 assert.match(repairedQuotes.content,/Say "hello", then finish\./);

 // Prose quotes separated by comma + space + quote must still repair cleanly
 const proseList='{"kind":"reply","content":"Compare "A", "B", and "C"."}';
 const repairedList=JSON.parse(repairFreeChatJsonEnvelope(proseList)) as {kind:string;content:string};
 assert.equal(repairedList.kind,"reply");
 assert.equal(repairedList.content,'Compare "A", "B", and "C".');

 // A broken `","bm-ui fence...` fragment must fail closed.
 const brokenBmUiLeak='{"kind":"reply","content":"Question 2: When can QA begin regression testing?","bm-ui fence\n<Stack gap="md">\n  <Heading level="2">Practice Questions</Heading>\n</Stack>\n</bm-ui}"}';
 assert.throws(()=>JSON.parse(repairFreeChatJsonEnvelope(brokenBmUiLeak)),SyntaxError);

 // Multi-field valid JSON objects and string arrays must remain untouched
 const multiField=JSON.stringify({kind:"reply",content:"Use \"active\" voice.",blocks:[{kind:"table",columns:["A","B"],rows:[["1","2"]]}]});
 assert.deepEqual(JSON.parse(repairFreeChatJsonEnvelope(multiField)),JSON.parse(multiField));
});

test("cloud_presentation recovers clean plain Markdown in 1 call while still rejecting malformed/tool-claiming prose",async()=>{
 const directory=await mkdtemp(join(tmpdir(),"bm-cloud-prose-fallback-"));
 const kernel=new AgentTaskKernel({directory,ownerId:"synthetic-cloud-prose"});
 const access={session:"synthetic-session",valid:async()=>true};
 const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
 async function runOne(id:string,replyText:string){
  const task=FreeChatTaskSchema.parse(await kernel.createTask({
   kind:"free_chat",workspaceKey:"synthetic",objective:"synthetic",idempotencyKey:"prose-"+id,consent:true,runtimeBinding:binding,
   conversation:{messages:[{id:"u",role:"user",content:"我打算练习一下书面英语",uiMode:"auto"}]},
  },access));
  let calls=0;
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{
   runtimeFingerprint:"synthetic-cloud",supportsChatPlanning:true,directFreeChatFastPath:false,
   reasoner:async()=>{calls++;return replyText;},
  },access);
  let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
  for(let i=0;i<200&&done.status==="running";i++){await new Promise(r=>setTimeout(r,10));done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));}
  return {done,calls};
 }
 try{
  const okRun=await runOne("clean","没问题，我们可以先确认两件事：\n1. 你目前最常写的英文场景是什么？\n2. 你更希望先练短句还是完整邮件？");
  assert.equal(okRun.done.status,"awaiting_answer",okRun.done.error);
  assert.equal(okRun.calls,1);
  assert.equal(okRun.done.usage.modelCalls,1);
  assert.match(okRun.done.reply?.content??"",/最常写的英文场景/);

  const badRun=await runOne("tool-claim","我已经读取了你的简历并保存了修改。");
  assert.notEqual(badRun.done.status,"awaiting_answer");
 }finally{
  await kernel.close();
  await rm(directory,{recursive:true,force:true});
 }
});
