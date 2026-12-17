import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { careerRuntimeBinding, type AgentTask, type MockInterviewTask } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";

const lease = {session:"practice-test",valid:async()=>true};
const config = {kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"fixture",baseUrl:"http://127.0.0.1:1/v1",apiKey:"",temperature:0}};
const base = {runtimeBinding:careerRuntimeBinding(config),consent:true as const,objective:"核对项目与本人贡献",workspaceKey:"isolated-practice"};
const claim = "参与文件导入功能开发。";
const answer = "我在本地编写了导入金额校验的测试，没有负责部署。";
type Request = {messages:{content:string}[];truncate?:boolean;shift?:boolean;options?:{num_predict:number;num_ctx:number}};
async function fixture(t:test.TestContext, script:(body:Request,n:number)=>unknown){
  const directory=await mkdtemp(join(tmpdir(),"practice-kernel-"));
  const kernel=new AgentTaskKernel({ownerId:"isolated",directory:join(directory,"tasks")});
  const resolver=createCareerTaskRuntimeResolver({routing:{} as never,nativeTools:{} as never,scan:async()=>{}});
  const sends:Request[]=[];
  t.after(async()=>{await kernel.close();resolver.close();await rm(directory,{recursive:true,force:true});});
  t.mock.method(globalThis,"fetch",async(url:URL,init:RequestInit)=>{
    if(String(url).endsWith("/api/ps"))return Response.json({models:[{name:"fixture",context_length:4096}]});
    const body=JSON.parse(String(init.body)) as Request;sends.push(body);
    return Response.json({done:true,done_reason:"stop",message:{content:JSON.stringify(script(body,sends.length))}});
  });
  async function run(task:AgentTask,action:"start"|"answer",extra:Record<string,unknown>={}){
    if(!("sourceFingerprint" in task))throw Error("unexpected test task");
    const runtime=await resolver(config,lease,task,async()=>{});
    await kernel.run(task.id,action,{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,
      runtimeBinding:task.runtimeBinding,consent:true,...extra},runtime,lease);
    for(let n=0;n<350;n++){
      const next=await kernel.readTask(task.id);
      if(next.status!=="running")return next;
      await delay(12);
    }
    throw Error("practice did not settle");
  }
  return {directory,kernel,run,sends};
}

async function startInterview(kernel:AgentTaskKernel) {
  const parent=await kernel.createTask({...base,kind:"jd_match",idempotencyKey:"practice-parent",rootScopeKey:"r3",
    matching:{rawJd:"岗位职责：处理文件导入校验。",allowedProfileEntryIds:["claim"],sessionClaims:{claim}}},lease);
  return kernel.createTask({...base,kind:"mock_interview",idempotencyKey:"practice-interview",rootScopeKey:"r3",
    parentTaskId:parent.id,parentSourceFingerprint:parent.sourceFingerprint,
    focus:{question:"请说明你本人参与的工作？",gapItem:"导入校验",corePoints:["本人动作"]}},lease);
}
const nextAnswer={interviewAction:"answer",message:{id:"my-answer",role:"user",content:answer}};
const first={basis:"C1",question:"导入流程中你实际做过哪一步？"};
const followUp={basis:"A1",question:"你如何验证无效金额的处理结果？"};
const assessment={summary:"进一步说明异常覆盖范围。",A1:{basis:"C1",assessment:"partial",
  gap:"没有交代具体断言。",improvedExpression:"我在本地编写导入金额校验的测试，未参与部署。"},nextSteps:["补充一例失败场景。"]};

test("native interview keeps a full answer and real resume citation, and only evaluates after finish",async t=>{
  const {kernel,run,sends}=await fixture(t,(_,n)=>[first,followUp,assessment][n-1]);
  let task=await run(await startInterview(kernel),"start") as MockInterviewTask;
  assert.equal(task.status,"awaiting_answer",task.error);
  task=await run(task,"answer",nextAnswer) as MockInterviewTask;
  assert.equal(task.reply?.content,followUp.question);
  assert.equal(task.interview.receipt,undefined);
  task=await run(task,"answer",{interviewAction:"finish"}) as MockInterviewTask;
  assert.equal(task.status,"completed",task.error);
  const row=task.interview.receipt!.answers[0]!;
  assert.equal(row.answerId,"my-answer");assert.equal(row.quote,answer);
  assert.deepEqual(row.evidenceIds.map(id=>task.evidence.find(item=>item.id===id)?.sourceId).sort(),["answer:my-answer","claim:claim"]);
  assert.equal(sends.length,3);
  for(const request of sends){
    assert.equal(request.truncate,false);assert.equal(request.shift,false);
    assert.equal(request.options?.num_ctx,4096);
    assert.ok(Buffer.byteLength(request.messages.map(m=>m.content).join(""))<5400);
  }
  assert.ok(sends[1]!.messages[1]!.content.includes(answer));
});

test("local interview repairs an invented reference, cannot count an early receipt or omit answers", async t=>{
  const {kernel,run,sends}=await fixture(t,(_,n)=>[assessment,{...first,basis:"C99"},first,followUp,
    {summary:"未评估",nextSteps:[]},assessment][n-1]);
  let task=await run(await startInterview(kernel),"start");
  assert.equal(task.status,"awaiting_answer",task.error);
  task=await run(task,"answer",nextAnswer);
  task=await run(task,"answer",{interviewAction:"finish"});
  assert.equal(task.status,"completed",task.error);assert.equal(sends.length,6);
});

test("local project review lists an authorized directory, chooses implementation and test, and asks for ownership",async t=>{
  const {directory,kernel,run,sends}=await fixture(t,(body,n)=>{
    const data=JSON.parse(body.messages[1]!.content);
    if(n===1)return {read:["F1"]};
    if(n===2)return {read:Object.keys(data.available).filter(key=>data.available[key].path.startsWith("validate"))};
    const key=Object.keys(data.sources).find(k=>data.sources[k].path==="validate.js");
    return {summary:"导入代码会校验金额。",observations:[{source:key,finding:"校验不合法的金额。"}],
      boundary:"没有生产数据。",topic:"金额校验",basis:key,question:"金额校验这一步你实际做了什么？",ready:true};
  });
  const repo=join(directory,"source");await mkdir(repo);
  await writeFile(join(repo,"validate.js"),"export const valid = cents => cents > 0;");
  for(let i=0;i<81;i++)await writeFile(join(repo,"other"+i+".js"),"// unrelated");
  await writeFile(join(repo,"validate.test.js"),"assert.equal(valid(-1), false);");
  const task=await kernel.createTask({...base,kind:"project_understanding",idempotencyKey:"practice-project",project:{projectKey:"r3",label:"导入",sourceText:claim}},lease);
  const granted=await kernel.grantProject(task.id,task.revision,repo,lease);
  const result=await run(granted,"start",{projectTurn:{expectedRevision:granted.revision,idempotencyKey:"practice-turn",answer:"分析该项目并追问。",selectedOptionIds:[],consentToSend:true}});
  assert.equal(result.kind,"project_understanding");
  if(result.kind!=="project_understanding")return;
  assert.equal(result.status,"awaiting_answer",result.error);
  assert.equal(sends.length,3);
  assert.ok(sends.every(body=>body.truncate===false&&body.shift===false&&!JSON.stringify(body.messages).includes(directory)));
  const lead=result.project.understanding!.contributionLeads![0]!;
  assert.equal(lead.question,result.project.question!.text);
  assert.equal(result.project.evidence.find(item=>item.id===lead.evidenceIds[0])!.path,"validate.js");
  assert.equal(result.project.confirmation,undefined);
});

test("local refinement can only select exact confirmed evidence and drops invented handles before delivery", async t=>{
  const {kernel,run,sends}=await fixture(t,(_,n)=>({basis:n===1?["S99"]:["S1"],proposedText:"在本地编写导入金额校验测试。",
    question:"",rationale:"仅保留本人动作。"}));
  const task=await kernel.createTask({...base,kind:"experience_refine",idempotencyKey:"test-refine",supplementConfirmed:true,
    refinement:{source:{targetRef:{kind:"claim_text",experienceId:"exp",claimId:"claim",locale:"zh"},text:claim,label:"导入"}},
    conversation:{messages:[{role:"user",id:"answer",content:answer}]}},lease);
  const result=await run(task,"start");
  assert.equal(result.kind,"experience_refine");
  if(result.kind!=="experience_refine")return;
  assert.equal(result.status,"awaiting_answer",result.error);
  assert.equal(sends.length,2);
  assert.equal(sends[0]?.truncate,false);
  assert.deepEqual(result.refinementReply?.evidenceQuotes,[answer]);
  assert.equal(result.refinementReply?.proposedText,"在本地编写导入金额校验测试。");
  assert.deepEqual(result.refinementReply?.questions,[]);
});

test("a local interviewer recovers from an embellished draft by retaining only the original and new feedback",async t=>{
  const {kernel,run,sends}=await fixture(t,(_,n)=>[first,followUp,
    {...assessment,A1:{...assessment.A1,improvedExpression:"我独立主导上线，性能提升 99%。"}},
    {...assessment,A1:{basis:"C1",assessment:"partial",gap:"测试的期望值是什么？"}}][n-1]);
  let task=await run(await startInterview(kernel),"start");
  task=await run(task,"answer",nextAnswer);
  task=await run(task,"answer",{interviewAction:"finish"});
  assert.equal(task.status,"completed",task.error);
  assert.equal(sends.length,4);
  assert.equal((task as MockInterviewTask).interview.receipt!.answers[0]!.improvedExpression,answer);
});


test("a long local interview reserves room for every answer before producing a receipt",async t=>{
  const body="在本地逐条核对输入记录和预期输出。".repeat(13);
  const rows=Object.fromEntries(Array.from({length:6},(_,i)=>["A"+(i+1),{...assessment.A1,improvedExpression:body}]));
  const {kernel,run,sends}=await fixture(t,(_,n)=>n<=7?{basis:n===1?"C1":"A"+(n-1),question:"核对样例 "+n+" 时会检查哪些结果？"}
    :{summary:"请区分测试与部署。",...rows,nextSteps:["补充反例。"]});
  let task=await run(await startInterview(kernel),"start");
  for(let i=0;i<6;i++){
    assert.equal(task.status,"awaiting_answer",task.error);
    task=await run(task,"answer",{interviewAction:"answer",message:{id:"long-"+i,role:"user",content:body}});
  }
  task=await run(task,"answer",{interviewAction:"finish"});
  assert.equal(task.status,"completed",task.error);
  const final=sends.at(-1)!;
  assert.equal(final.truncate,false);
  assert.ok(final.options!.num_ctx>4096&&final.options!.num_ctx<=16384);
  const receipt=(task as MockInterviewTask).interview.receipt!;
  assert.equal(receipt.answers.length,6);
  assert.ok(receipt.answers.every(item=>item.quote===body));
});
