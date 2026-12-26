import assert from "node:assert/strict";
import test from "node:test";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtemp,rm} from "node:fs/promises";
import {careerRuntimeBinding,FreeChatReplyDecisionSchema,FreeChatTaskSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {acceptResumeShareInterruption,decideChatStep,inspectChatCards,missingVisualSource} from "../src/kernel/chat-decision.js";
import {explicitPresentationKind,presentationReplyGuidance,validateExplicitPresentation} from "../src/kernel/reply-document-acceptance.js";
import {acceptsSelfContainedPresentation,asksForExternalEvidence} from "../src/kernel/presentation-coverage.js";
import {freeChatActions,withTurnSourceScope} from "../src/kernel/free-chat.js";

const math="用交互图形教我斜率和切线。函数 y=x²，x 可调 -3 到 3，默认 1；拖动后标记点和切线随 x 变化，展示当前斜率；提供可快速切换到 x=2、x=-2 的本地按钮。请自由设计布局和视觉层次，直接在当前对话中操作，不要只给文字或代码。无需读取简历或调用外部工具。";
const color="使用可交互的图形解释颜色混合。参数默认2，范围0到10。不需要使用我的简历。";
const eng="Use an interactive diagram to explore color. Default 3, range 0 to 10. Do not read my resume or call external tools.";
test("optional themed paint is offered only in the larger composition authoring profile",()=>{
 assert.match(presentationReplyGuidance("canvas",8192),/strokeWidth/);
 assert.doesNotMatch(presentationReplyGuidance("canvas",4096),/strokeWidth/);
});
test("large-budget authoring checks geometry against common coordinates without widening the compact profile",()=>{
 const rich=presentationReplyGuidance("composition",8192);
 for(const requirement of ["coordinate mapping","axis directions","control bounds","geometric relationships","metric alone"]) assert.ok(rich.includes(requirement),requirement);
 assert.doesNotMatch(presentationReplyGuidance("canvas",4096),/coordinate mapping/);
});
const ordinary="只根据这里的描述解释为什么海水有潮汐。无需读取简历或调用外部工具。";
const inferred={operation:"请求授权当前简历",action:"resume_share_request",count:0,skills:[],languages:["zh"],criteria:["回答问题"],topics:[],layout:"literal",question:""};
const share=FreeChatReplyDecisionSchema.parse({kind:"reply",content:"需要简历",actions:[{type:"resume_share_request",title:"共享简历",reason:"需要共享",continuePrompt:"继续"}]});
test("positive teaching instructions request a real interactive graphic, not a domain or an inferred consent dialog",()=>{
 for(const brief of [math,color,eng]){
  assert.equal(explicitPresentationKind(brief),"canvas",brief);
  assert.equal(acceptsSelfContainedPresentation(brief,"canvas"),true,brief);
  assert.throws(()=>validateExplicitPresentation(brief,share),/presentation_unrelated_resume_request|resume_source_excluded/);
 }
 for(const brief of ["不要用交互图形。只解释原理。","什么是交互图形？","不要使用可交互的图形解释原理。","Do not use an interactive diagram. Explain in text."]){assert.equal(explicitPresentationKind(brief),undefined,brief);}
 assert.equal(asksForExternalEvidence(math+"但需要检查本机服务。"),true);
 assert.equal(asksForExternalEvidence("按我的简历生成个人技能图。"),true);
 assert.equal(asksForExternalEvidence("不用读取简历，但要查询实际数据。"),true);
});

test("excluded current-turn resume cannot be requested or injected by a mistaken planner even outside presentation",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"bm-synthetic-source-exclusion-"));const kernel=new AgentTaskKernel({ownerId:"fictional-owner",directory:dir});
 const access={session:"synthetic-session",valid:async()=>true};
 try{
  const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"scope",objective:"解释普通问题",consent:true,idempotencyKey:"source-scope-1",runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{context:{resumeSummary:{headline:"PRIVATE_SYNTHETIC_SHOULD_NOT_REACH_MODEL",skills:["example"]}},messages:[{id:"u",role:"user",content:ordinary}]}},access));
  assert.equal(explicitPresentationKind(ordinary),undefined);
  const decided=decideChatStep(task,inferred,{loaded:[],canLoad:false});
  assert.equal(decided.next?.kind,"chat_conversation");assert.equal(decided.reply,undefined);
  assert.equal(acceptResumeShareInterruption(task,share,"clarification_bundle"),undefined);
  assert.throws(()=>inspectChatCards(task,share),/resume_source_excluded/);
  assert.throws(()=>freeChatActions(task,share),/resume_source_excluded/);
  const positive={...task,conversation:{messages:[{id:"u",role:"user" as const,content:"请按实际简历评价我的经历。"}]}};
  assert.equal(decideChatStep(positive,inferred,{loaded:[],canLoad:false}).reply?.actions?.[0]?.type,"resume_share_request");
  const contradictory={...task,conversation:{messages:[{id:"u",role:"user" as const,content:"请用我的简历画有证据的技能图。不要读取我的简历。",requestedAction:"visual_artifact" as const}]}};
  assert.equal(missingVisualSource(contradictory)?.actions?.[0]?.type,"clarification_bundle");
  const otherSource={...task,conversation:{messages:[{id:"u",role:"user" as const,content:"需要实际调查本地文件。无需读取简历。"}]}};
  assert.equal(decideChatStep(otherSource,{...inferred,operation:"索取缺失原始资料",action:"text",question:"哪些本地文件需要检查？"},{loaded:[],canLoad:false}).reply?.actions?.[0]?.type,"clarification_bundle");
  const observed:string[]=[];
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{runtimeFingerprint:"fixture-only",supportsChatPlanning:true,directFreeChatFastPath:false,reasoner:async(prompt)=>{observed.push(prompt);return JSON.stringify(observed.length===1?inferred:observed.length===2?share:{kind:"reply",content:"潮汐主要由月球和太阳引力产生。"});}},access);
  let done=task;for(let i=0;i<300;i++){done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));if(done.status!=="running")break;await new Promise(r=>setTimeout(r,8));}
  assert.equal(done.status,"awaiting_answer",done.error);assert.match(done.reply?.content??"",/潮汐/);assert.equal(done.reply?.actions,undefined);
  assert.equal(observed.length,3);assert.equal(done.usage.toolCalls,0);
  assert.ok(!observed.some(p=>p.includes("PRIVATE_SYNTHETIC_SHOULD_NOT_REACH_MODEL")));
  assert.equal(done.conversation.context?.resumeSummary?.headline,"PRIVATE_SYNTHETIC_SHOULD_NOT_REACH_MODEL","turn exclusion is not destructive revocation of the stored workspace");
 }finally{await kernel.close();await rm(dir,{recursive:true,force:true});}
});

test("local interaction wording and coordinated negative source exclusions do not become requests for a résumé",async()=>{
 const {excludesResumeSource}=await import("../src/kernel/presentation-coverage.js");
 const {shouldUseDirectFreeChat}=await import("../src/kernel/conversation-preparation.js");
 for(const brief of [
  "设计一个能在当前对话里播放的虚构教学实验。参数可选0.5、1、2，默认1，初始15。播放、暂停、重置；改变参数后轨迹同步变化。可在此对话操作。不读取简历或外部工具。",
  "给我一个能在这次对话内操作的配色练习。默认5，允许选择1、5、9，改变后显示色块。无需查阅我的简历和外部资料。",
  "设计一个可以在此对话操作的虚构网络排队小游戏。选择1、2或3个节点并重置。不读简历，也不用外部工具。",
  "Create an experiment playable here in this chat. Starting value 3; select 1, 3, or 5, reset from the interface. Do not read my resume or external tools.",
 ]){
  assert.equal(excludesResumeSource(brief),true,brief);
  assert.equal(asksForExternalEvidence(brief),false,brief);
  assert.equal(explicitPresentationKind(brief),"canvas",brief);
  assert.equal(acceptsSelfContainedPresentation(brief,"canvas"),true,brief);
  const task={kind:"free_chat",turn:1,events:[],conversation:{context:{resumeSummary:{headline:"SYNTHETIC_PRIVATE",skills:[]}},messages:[{id:"u",role:"user",content:brief}]}} as unknown as import("@better-me/agent-contracts").FreeChatTask;
  const scoped=withTurnSourceScope(task);
  assert.equal(scoped.conversation.context?.resumeSummary,undefined);
  assert.equal(shouldUseDirectFreeChat(scoped,scoped.conversation.messages[0],undefined),true,brief);
  const mistaken=decideChatStep(scoped,{...inferred,operation:"直接交付",action:"visual_artifact"},{loaded:[],canLoad:false});
  assert.equal(mistaken.next?.kind,"chat_conversation",brief);assert.equal(mistaken.reply,undefined);
  assert.throws(()=>inspectChatCards(scoped,share),/presentation_requires_reply_document|resume_source_excluded/);
 }
 // An explicit positive source request elsewhere remains a planning obligation.
 for(const brief of ["设计一个在当前对话里播放的实验，默认1，调整至3。不读取简历或外部工具，但要查询官网数据。","Build an interactive diagram in this chat, default 2. Do not read my resume or external tools, but fetch live data.","不读取简历；使用我的本地文件做交互画布。","不用读取简历，但访问 https://example.invalid/data。","不读简历而是查阅指定本地文件。","不读取简历但请读取指定资料。"]){
  assert.equal(excludesResumeSource(brief),true,brief);assert.equal(asksForExternalEvidence(brief),true,brief);
  assert.equal(acceptsSelfContainedPresentation(brief,explicitPresentationKind(brief)),false,brief);
 }
 assert.equal(excludesResumeSource("读取我的简历并生成交互技能图。"),false);
 assert.equal(asksForExternalEvidence("读取我的简历并生成交互技能图。"),true);
});

test("source-free natural playback wording is eligible for Program sealing, without relaxing external or private source gates",async()=>{
 const {sealProgramReplyBlocks}=await import("../src/kernel/program-reply.js");
 const {ProgramUiBlockSchema}=await import("@better-me/agent-contracts");
 const content="设计一个能在当前对话里播放的虚构实验。默认1，选择1或2，播放、暂停、单步、重置。不读取简历或外部工具。";
 const task={kind:"free_chat",turn:1,id:"synthetic-affordance",runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content}]}} as unknown as import("@better-me/agent-contracts").FreeChatTask;
 const wire={kind:"reply",content:"Result",blocks:[{kind:"program",runtime:"quickjs-ui-v1",initialStateJson:'{"v":1}',source:`({state,event})=>{const v=event.type==='press'?2:state.v;return {state:{v},view:{root:'root',nodes:[{id:'root',kind:'stack',direction:'column',children:['button','value']},{id:'button',kind:'button',label:'Step'},{id:'value',kind:'metric',label:'Value',value:String(v)}]},draw:[]}}`}]};
 const signal=new AbortController().signal;
 const out=await sealProgramReplyBlocks(wire,task,signal) as {blocks:unknown[]};
 assert.equal(ProgramUiBlockSchema.parse(out.blocks[0]).receipt.buttonChanged,true);
 await assert.rejects(sealProgramReplyBlocks(wire,{...task,conversation:{messages:[{id:"u",role:"user",content:content+"但先查询官网最新数据。"}]}},signal),/program_ui_not_available/);
 await assert.rejects(sealProgramReplyBlocks(wire,{...task,conversation:{...task.conversation,context:{resumeSummary:{headline:"PRIVATE",skills:[]}}}},signal),/program_ui_not_available/);
});

test("an independent local surface with an external-only exclusion never invents a résumé prerequisite",async()=>{
 const {excludesCurrentResume}=await import("../src/kernel/free-chat.js");
 const {isIndependentPresentation}=await import("../src/kernel/chat-decision.js");
 const content="制作一个能在当前对话里操作的虚构组装练习。选择1、2、3个部件，点击重置。无需外部资料。";
 const task={kind:"free_chat",turn:1,conversation:{messages:[{id:"u",role:"user",content}]}} as unknown as import("@better-me/agent-contracts").FreeChatTask;
 assert.equal(excludesCurrentResume(task),false,"an external-only exclusion is not an actual resume revocation");
 assert.equal(isIndependentPresentation(task),true);
 assert.equal(decideChatStep(task,inferred,{loaded:[],canLoad:false}).next?.kind,"chat_conversation");
 assert.throws(()=>inspectChatCards(task,share),/presentation_requires_reply_document/);
});

test("repeated explicit negation in coordinated source clauses is not positive access, but mixed clauses remain guarded",async()=>{
 const {excludesResumeSource,excludesExternalSource}=await import("../src/kernel/presentation-coverage.js");
 for(const text of ["不读取简历、不调用外部工具。","不要读取简历且不要调用外部工具。","Do not read my resume and do not call external tools.","不读取简历、也不使用外部资料。"]){
  assert.equal(excludesResumeSource(text),true,text);assert.equal(excludesExternalSource(text),true,text);assert.equal(asksForExternalEvidence(text),false,text);
 }
 for(const text of ["不读取简历、读取本地文件。","Do not read my resume and fetch live data.","不读取简历、调用外部工具后展示。","不读取简历、读取我的履历。"]){assert.equal(asksForExternalEvidence(text),true,text);assert.equal(acceptsSelfContainedPresentation(text,"canvas"),false,text);}
});


test("explicit no-application clauses do not manufacture an external action",()=>{
 for(const clause of ["不自动投递。","不要自动投递。","不实际投递。","不替人投递。","不投递简历。"]){
  assert.equal(asksForExternalEvidence(clause),false,clause);
 }
 for(const clause of ["不自动投递，但请代我投递。","不自动投递；随后实际投递简历。","不投递简历，并查询官网最新数据。","先生成材料再自动投递。","不自动投递并发送邮件。"]){
  assert.equal(asksForExternalEvidence(clause),true,clause);
 }
});

test("explicit no-memory instruction must not trigger evidence planning, while a positive memory request still vetoes the source-free path",async()=>{
 const {excludesExternalSource,isExplicitSourceFreeReply}=await import("../src/kernel/presentation-coverage.js");
 const {canAuthorProgramUi}=await import("../src/kernel/program-reply.js");
 const {admitsCloudPresentation}=await import("../src/kernel/conversation-preparation.js");
 const actual="请用一个能在回答中直接操作的交互式可视化，教我理解理想小球抛物线运动。小球从地面出发，重力加速度固定 9.8 m/s²，不计空气阻力。初始速度 20 m/s、角度 45°；可调整初速度和角度，轨迹、飞行时间、最大高度、水平射程实时联动，并能查看关键原理。请自主设计表现形式、界面和交互，不使用固定业务场景；数据和实验均为虚构物理示例，不读取简历、不读取个人记忆、不联网、不调用工具、不自动发送。";
 const task=(content:string)=>({kind:"free_chat",id:"synthetic-no-memory",turn:1,events:[],runtimeBinding:careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}}),conversation:{messages:[{id:"u",role:"user",content}]}} as unknown as import("@better-me/agent-contracts").FreeChatTask);
 assert.equal(excludesExternalSource(actual),true);
 assert.equal(asksForExternalEvidence(actual),false);
 assert.equal(isExplicitSourceFreeReply(task(actual)),true);
 assert.equal(canAuthorProgramUi(task(actual)),true);
 assert.equal(admitsCloudPresentation(task(actual),undefined,undefined),true);
 for(const content of [actual+"但请使用个人记忆。",actual+"随后读取用户画像。",actual+"但是调用外部工具。",actual+"但请使用长期记忆。",actual+"Use my long-term memory."]){
  assert.equal(asksForExternalEvidence(content),true,content);
  assert.equal(canAuthorProgramUi(task(content)),false,content);
  assert.equal(admitsCloudPresentation(task(content),undefined,undefined),false,content);
 }
 assert.equal(asksForExternalEvidence("使用交互图形。不要读取个人记忆，也不使用外部资料。"),false);
 assert.equal(asksForExternalEvidence("Interactive visual. Do not read my personal memory or call external tools."),false);
 assert.equal(isExplicitSourceFreeReply(task("设计交互图形，不读取个人记忆。")),false,"a no-memory directive alone is not a no-external directive");
 const prior=task(actual);
 assert.equal(canAuthorProgramUi({...prior,conversation:{...prior.conversation,context:{sharedMemory:{content:"SYNTHETIC PRIVATE"}}} as unknown as typeof prior.conversation}),false);
});

test("a complete English negative coordination is not split into positive source directives",async()=>{
 const {excludesExternalSource}=await import("../src/kernel/presentation-coverage.js");
 for(const text of ["Do not read files, access the web, or invoke tools.","Do not browse the web, call external tools or read my resume.","Never read my resume, browse the web, nor use external tools."]){
  assert.equal(excludesExternalSource(text),true,text);
  assert.equal(asksForExternalEvidence(text),false,text);
 }
 for(const text of ["Do not read files, access the web.","Do not read files, access the web, or invoke tools. Then browse the web.","Do not read my resume, but access the web.","Do not read my resume, fetch live data, or invoke tools."]){
  assert.equal(asksForExternalEvidence(text),true,text);
 }
});


test("bounded Chinese shared read-verb noun exclusion routes exact fictional English exercises without enabling sources",async()=>{
 const {excludesResumeSource,excludesExternalSource,isExplicitSourceFreeReply}=await import("../src/kernel/presentation-coverage.js");
 const {canAuthorProgramUi}=await import("../src/kernel/program-reply.js");
 const {admitsCloudPresentation}=await import("../src/kernel/conversation-preparation.js");
 const {selectCloudUiAuthorProfile}=await import("../src/kernel/cloud-ui-author-profile.js");
 const task=(content:string)=>({kind:"free_chat",id:"synthetic-coordination",turn:1,events:[],runtimeBinding:careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}}),conversation:{messages:[{id:"u",role:"user",content}]}} as unknown as import("@better-me/agent-contracts").FreeChatTask);
 // Exact synthetic live matrix prompts (E01/E02/E03), not normalized/written around the defect.
 const exactMatrixPrompts=[
  "我做 .NET 开发，正在学习职场英文。请在回答中设计一个能直接操作的阅读理解练习，使用以下虚构 PR 说明：During Tuesday's code review, Maya noticed that the cache key did not include the tenant ID. The team postponed the release until Thursday to add a regression test. No production data was affected. 围绕这个短文出 3 道英文理解题，让我先作答再得到正确/错误反馈、定位原文依据，并显示练习进度。界面与交互由你设计。不要预先把答案全部展开，不读取简历或个人记忆、不联网、不调用工具、不自动发送。",
  "我想在真实感的 .NET API 团队沟通情境中学会 rollback、deprecate、idempotent 这三个词，不想背孤立单词。请在回答中直接提供可操作的英文词汇练习，给出简短的虚构工作语境，让我选择合适的词并在作答后看到中文含义、英文搭配和用法解释；可查看学习进度，允许复习。词义和语境必须准确。自主设计交互和界面，不读取简历或个人记忆、不联网、不调用工具、不自动发送。",
  "我正在练习用英语给国际研发团队发更新通知。以下是我自己写的虚构练习原稿：The deployment was postpone to Friday because we need more test. This change don't affect existing clients. Please let me know if you has any concerns. 请在回答中直接提供可操作的英文修改评审：逐处显示改前/改后和中文理由，我可以接受或拒绝建议，最终英文随选择更新；保留周五、需要更多测试、现有客户不受影响的事实。不要推断英语等级，不读取简历或个人记忆、不联网、不调用工具、不自动发送。"
] as const;
 for(const [index,content] of exactMatrixPrompts.entries()){
  assert.equal(excludesResumeSource(content),true,content);
  assert.equal(excludesExternalSource(content),true,content);
  assert.equal(asksForExternalEvidence(content),false,content);
  assert.equal(isExplicitSourceFreeReply(task(content)),true,content);
  if(index<2){
   assert.equal(canAuthorProgramUi(task(content)),true,content);
   assert.equal(admitsCloudPresentation(task(content),undefined,undefined),true,content);
   assert.equal(selectCloudUiAuthorProfile(task(content),true,"program-region-experiment"),"program-region-experiment");
  }
 }
 for(const clause of [
  "不读取简历或个人记忆。",
  "请本次不要查阅指定文档及用户画像。",
  "不访问我的本地文件、长期记忆以及外部资料。",
  "不参考当前简历和个人画像或外部数据。",
  "不使用任何资料或记忆库且不联网。",
 ]){
  assert.equal(asksForExternalEvidence(clause),false,clause);
 }
 for(const clause of [
  "不读取简历或个人记忆，但要读取用户画像。",
  "不读取简历或个人记忆而是查看我的本地文件。",
  "不读取简历或个人记忆、读取我的履历。",
  "不读取简历或个人记忆并查询官网。",
  "不读取简历或网上的实际新闻。",
  "不读取简历或个人记忆和查询官网数据。",
  "不自动发送或个人记忆。",
  "不读取简历或个人记忆之外的所有文件。",
  "读取简历或个人记忆。",
  "不读取简历或个人记忆或未经授权的任意内容。",
 ]){
  assert.equal(asksForExternalEvidence(clause),true,clause);
  const content="用回答中可直接操作的虚构图形显示默认1的状态。不联网。"+clause;
  assert.equal(isExplicitSourceFreeReply(task(content)),false,content);
  assert.equal(canAuthorProgramUi(task(content)),false,content);
 }
});


test("English event nouns in fictional handoff evidence do not become external operations",async()=>{
 const {isExplicitSourceFreeReply}=await import("../src/kernel/presentation-coverage.js");
 const {canAuthorProgramUi}=await import("../src/kernel/program-reply.js");
 const {selectCloudUiAuthorProfile}=await import("../src/kernel/cloud-ui-author-profile.js");
 const handoff="请在回答中直接提供一个可操作的国际研发团队英语阅读训练工具，用以下两段完全虚构的任务交接作为练习。场景一：The warehouse task is queued, but it hasn’t been assigned to a vehicle. Dispatch will retry after the route check at 15:00 UTC. 场景二：The task is assigned to A2 but hasn’t started. The operator will review it at 15:30 UTC. 让我先选择正确的英文理解，再看到中文反馈及对应英文原句；允许选错后重练，显示练习进度，下一场景不提前揭晓答案。最终让我区分 queued、assigned、started，独立设计清晰且有质感的交互界面；可以先展示可操作练习，再渐进补充解释，已有答案状态不能被重置。不读取简历或个人记忆、不联网、不调用工具、不自动发送。";
 const task=(content:string)=>({kind:"free_chat",id:"synthetic-handoff",turn:1,events:[],runtimeBinding:careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}}),conversation:{messages:[{id:"u",role:"user",content}]}} as unknown as import("@better-me/agent-contracts").FreeChatTask);
 assert.equal(asksForExternalEvidence(handoff),false);
 assert.equal(isExplicitSourceFreeReply(task(handoff)),true);
 assert.equal(canAuthorProgramUi(task(handoff)),true);
 assert.equal(selectCloudUiAuthorProfile(task(handoff),true,"program-region-experiment"),"program-region-experiment");
 for(const text of [
  "We meet after the safety check at 09:00.",
  "We prepare before the quality check.",
  "The meeting is during a routine check at noon.",
 ])assert.equal(asksForExternalEvidence(text),false,text);
 for(const text of [
  "Check server logs.",
  "After the route check, check my files.",
  "After the quality check at noon, inspect current logs.",
  "After the route check, but fetch live data.",
  "Never browse the web; after the route check, check the live status.",
  handoff+"But check my files.",
 ])assert.equal(asksForExternalEvidence(text),true,text);
});

test("the user can keep control of a staged message without granting external delivery", async()=>{
 const {asksForExternalEvidence}=await import("../src/kernel/presentation-coverage.js");
 for(const text of [
  "用虚构项目练习英文代码评审。给我可编辑的多行写作区，允许我写好后把内容放到聊天草稿，再由我手动发送给你。",
  "给我准备一段草稿，最后我自己点击发送给你。",
  "先留在当前输入框，由我手动确认后发送下一条消息。",
 ])assert.equal(asksForExternalEvidence(text),false,text);
 for(const text of ["请替我发送给你。","再由我手动发送给客户。","再由我手动发送给你并上传到网站。","再由我手动发送给你，但请先读取简历。","请直接发送邮件。","再由我手动发送给你，然后请上传到网站。","请将草稿上传到网站。","再由我手动发送给你，但请先查阅我的个人资料。","I will send the reply, but upload the draft to our portal."])
  assert.equal(asksForExternalEvidence(text),true,text);
});

test("a resume exclusion also scopes editable facts and linked project evidence for that turn only", () => {
 const context = { resumeSummary: { headline: "private" }, resumeEditContext: { experiences: [] },
  harvestedProjects: [{ name: "private project" }], sharedMemory: "allowed", currentJob: { title: "allowed" } };
 const messages = [{ id: "1", role: "user", content: "这轮请不要读取我的简历，但请使用我的个人记忆。" }];
 const task = { conversation: { context, messages } } as unknown as import("@better-me/agent-contracts").FreeChatTask;
 assert.deepEqual(withTurnSourceScope(task).conversation.context, { sharedMemory: "allowed", currentJob: context.currentJob });
 messages.push({ id: "2", role: "user", content: "现在请根据简历回答。" });
 assert.equal(withTurnSourceScope(task).conversation.context, context);
 assert.equal(context.harvestedProjects.length, 1);
});

test("each model attempt honours independent résumé and memory exclusions", async () => {
 const dir = await mkdtemp(join(tmpdir(), "bm-private-turn-"));
 const kernel = new AgentTaskKernel({ ownerId: "fictional-owner", directory: dir });
 const access = { session: "synthetic-session", valid: async () => true };
 const context = { resumeSummary: { headline: "RESUME_MARKER", skills: ["example"] }, sharedMemory: "MEMORY_MARKER" };
 const cases = [
  ["请解释潮汐。这轮请不要读取我的简历。", false, true],
  ["请解释潮汐。不要查看我的个人记忆。", true, false],
  ["请解释潮汐。不读取简历或个人记忆。", false, false],
  ["这轮请不要读取简历或使用个人记忆，解释潮汐。", false, false],
  ["This time don’t read my résumé or use my personal memory. Explain tides.", false, false],
  ["Explain tides. Please do not read my resume or personal memory.", false, false],
  ["Explain tides. Do not use my personal memory.", true, false],
  ["请解释潮汐。", true, true],
 ] as const;
 try {
  for (const [index, [content, resume, memory]] of cases.entries()) {
   const task = FreeChatTaskSchema.parse(await kernel.createTask({
    kind: "free_chat", workspaceKey: "scope", objective: "解释普通问题", consent: true,
    idempotencyKey: "turn-scope-" + index, runtimeBinding: careerRuntimeBinding({ kind: "native", runtimeId: "codex" }),
    conversation: { context, messages: [{ id: "u", role: "user", content }] },
   }, access));
   const prompts: string[] = [];
   await kernel.run(task.id, "start", { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding: task.runtimeBinding, consent: true }, {
    runtimeFingerprint: "fixture-only", supportsChatPlanning: true, directFreeChatFastPath: false,
    reasoner: async prompt => {
     prompts.push(prompt);
     return JSON.stringify(prompts.length === 1
      ? { ...inferred, operation: "对话交互", action: "text", criteria: [], languages: [], layout: "without_headings" }
      : { kind: "reply", content: "潮汐主要由月球和太阳引力产生。" });
    },
   }, access);
   let done = task;
   for (let i = 0; i < 300; i++) {
    done = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    if (done.status !== "running") break;
    await new Promise(resolve => setTimeout(resolve, 10));
   }
   assert.equal(done.status, "awaiting_answer", done.error);
   assert.equal(prompts.length, 2);
   assert.deepEqual(prompts.map(p => [p.includes("RESUME_MARKER"), p.includes("MEMORY_MARKER")]),
    [[false, false], [resume, memory]], content);
   assert.deepEqual(done.conversation.context, context);
  }
 } finally {
  await kernel.close();
  await rm(dir, { recursive: true, force: true });
 }
});
