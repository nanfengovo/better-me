import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { careerRuntimeBinding } from "@better-me/agent-contracts";
import { structureMatchJd } from "../src/kernel/jd-match.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import { AgentTaskKernel } from "../src/kernel/service.js";

test("one-line paste separates requirements, duties and preferences with original quotes",()=>{
  const jd=structureMatchJd("岗位职责：负责 AGV 调度。任职要求：本科及以上。加分项：Redis");
  assert.deepEqual(jd.requirements,["本科及以上"]);
  assert.deepEqual(jd.responsibilities,["负责 AGV 调度"]);
  assert.deepEqual(jd.preferences,["Redis"]);
});

const original = "维护订单模块，使用 C# 开发取消接口。";
const revised = "使用 C# 开发订单取消接口。";
const settings = {kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"fixture",baseUrl:"http://127.0.0.1:1/v1",apiKey:"",temperature:0}};
const lease = {session:"isolated",valid:async()=>true};
async function run(t:test.TestContext,finish:"stop"|"length",report:boolean){
  const directory=await mkdtemp(join(tmpdir(),"bm-jd-local-"));
  const kernel=new AgentTaskKernel({ownerId:"jd-test",directory});
  const resolver=createCareerTaskRuntimeResolver({routing:{} as never,nativeTools:{} as never,scan:async()=>{}});
  t.after(async()=>{await kernel.close();resolver.close();await rm(directory,{recursive:true,force:true})});
  const sends:Record<string,unknown>[]=[];
  t.mock.method(globalThis,"fetch",async(url:URL,init:RequestInit)=>{
    if (String(url).endsWith("/api/ps")) return Response.json({models:[{name:"fixture",context_length:4096}]});
    const body=JSON.parse(String(init.body));sends.push(body);
    const content=finish==="length"?'{"R1":':JSON.stringify({
      R1:{source:"E1",text:revised,why:"点明负责的接口。"},
      R2:{source:"gap",text:"有部署集群的实例吗？",why:"原文未说明。"},
      ...(report?{summary:"原文能支持接口开发。",score:50,questions:["如何处理取消？","重试怎么验证？","怎样定位失败？"]}:{})
    });
    return Response.json({done:true,done_reason:finish,message:{content}});
  });
  const task=await kernel.createTask({kind:"jd_match",workspaceKey:"local-jd",objective:"按原文核对岗位，不编造。",
    consent:true,idempotencyKey:"jd-native-test",runtimeBinding:careerRuntimeBinding(settings),
    matching:{rawJd:"任职要求\n熟悉 C# 接口开发。\n有 Kubernetes 运维经验。",sessionClaims:{"c:1":original},
    allowedProfileEntryIds:["c:1"],...(report?{reportRequested:true as const}:{})}},lease);
  const runtime=await resolver(settings,lease,task,async()=>{});
  await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,lease);
  for(let i=0;i<200;i++){
    const result=await kernel.readTask(task.id);
    if(result.kind==="jd_match"&&result.status!=="running")return {result,sends};
    await wait(10);
  }
  throw Error("JD did not settle");
}
for(const report of [false,true])test("the local JD turn binds the model's short references and keeps gaps out of edits, report="+report,async t=>{
  const {result,sends}=await run(t,"stop",report);
  assert.equal(result.status,"awaiting_review",result.error);
  assert.equal(sends.length,1);
  assert.equal(sends[0]?.truncate,false);
  assert.equal(sends[0]?.shift,false);
  const [a,b]=result.result!.proposals;
  assert.equal(a!.jdItem,"熟悉 C# 接口开发。");
  assert.equal(a!.profileEntryId,"c:1");
  assert.deepEqual(a!.evidenceIds,[result.evidence[0]!.id]);
  assert.equal(a!.suggestion,revised);
  assert.equal(b!.evidenceType,"gap");
  assert.deepEqual(b!.evidenceIds,[]);
  assert.equal(b!.profileEntryId,undefined);
  if(report)assert.equal(result.result!.report!.tailoredSuggestions[0]!.currentText,original);
  else assert.equal(result.result!.report,undefined);
});
test("local JD length finish keeps the exact partial wire and never accepts it as an edition",async t=>{
  const {result,sends}=await run(t,"length",false);
  assert.equal(result.error,"model_output_incomplete");
  assert.equal(result.partialOutput?.text,'{"R1":');
  assert.equal(result.result,undefined);
  assert.equal(sends.length,1);
});

test("a partial claim can guide analysis but cannot replace a full field or exhaust the input window",async()=>{
  const {localJdTurn}=await import("../src/kernel/local-jd-match.js");
  const {jdMatchDecision,jdMatchEvidence}=await import("../src/kernel/jd-match.js");
  const long="负责维护 Redis 缓存。\n"+"参与维护第三方订单接口。".repeat(1300);
  const matching={sessionClaims:{a:long},allowedProfileEntryIds:["a"],rawJd:"任职要求：Redis",reportRequested:true as const};
  const task={matching,evidence:jdMatchEvidence(matching),objective:"核对来源",structuredJd:structureMatchJd(matching.rawJd)} as unknown as import("@better-me/agent-contracts").JdMatchTask;
  const turn=localJdTurn(task,[],{mode:"explore",remainingActiveMsBeforeCall:100000,remainingModelCallsAfterThisCall:2,remainingToolCalls:2},4096);
  const data=JSON.parse(turn.prompt);
  assert.ok(Buffer.byteLength(turn.prompt)<5500);
  assert.ok(data.availablePages.length);
  assert.ok(data.evidence.E1);
  assert.equal(data.evidence.E1.editable,false);
  const wire=JSON.stringify({R1:{source:"E1",why:"仅一段",text:"维护 Redis 缓存。"},score:30,summary:"继续核对",questions:["a","b","c"]});
  const decoded=JSON.parse(turn.decode(wire));
  assert.equal(decoded.proposals[0].profileEntryId,undefined);
  assert.deepEqual(decoded.report.tailoredSuggestions,[]);
  const chunk=task.evidence[0]!;
  const partial={...chunk,excerpt:"负责维护 Redis 缓存。",endOffset:12};
  const fake={...decoded,proposals:[{...decoded.proposals[0],profileEntryId:"a",evidenceIds:[partial.id]}],
    report:{...decoded.report,tailoredSuggestions:[{claimId:"a",suggestedText:"维护 Redis 缓存。",reason:"片段"}]}};
  const decision=jdMatchDecision({...task,evidence:[partial]},JSON.stringify(fake),[partial.id]);
  assert.equal(decision.kind,"match");
  assert.equal(decision.proposals[0]?.profileEntryId,undefined);
  assert.equal(decision.report?.tailoredSuggestions.length,0);
});

test("profile skill keywords cannot authorize fabricated operational responsibility in local reports",async()=>{
  const {localJdTurn}=await import("../src/kernel/local-jd-match.js");
  const {jdMatchEvidence}=await import("../src/kernel/jd-match.js");
  const matching={sessionClaims:{"profile:skills":"Kafka"},allowedProfileEntryIds:[],rawJd:"任职要求：熟悉 Kafka 运维。",reportRequested:true as const};
  const task={matching,evidence:jdMatchEvidence(matching),objective:"核对来源",structuredJd:structureMatchJd(matching.rawJd)} as unknown as import("@better-me/agent-contracts").JdMatchTask;
  const turn=localJdTurn(task,[],{mode:"closing",remainingActiveMsBeforeCall:1000,remainingModelCallsAfterThisCall:0,remainingToolCalls:0},4096);
  assert.throws(()=>turn.decode(JSON.stringify({R1:{source:"E1",why:"关键词",text:"负责 Kafka 消息队列的接入与运维。"},score:100,summary:"通过",questions:["a","b","c"]})),/jd_evidence_not_mounted/);
});

test("only appropriate education or tenure citations count for hard thresholds and they never edit a profile",async()=>{
  const {localJdTurn}=await import("../src/kernel/local-jd-match.js");
  const {jdMatchDecision,jdMatchEvidence}=await import("../src/kernel/jd-match.js");
  const check=(required:string,key:string,quote:string,eligible:boolean)=>{
    const matching={sessionClaims:{[key]:quote},allowedProfileEntryIds:key==="work"?["work"]:[],rawJd:"任职要求："+required};
    const task={matching,evidence:jdMatchEvidence(matching),objective:"核对门槛",structuredJd:structureMatchJd(matching.rawJd)} as unknown as import("@better-me/agent-contracts").JdMatchTask;
    const turn=localJdTurn(task,[],{mode:"closing",remainingActiveMsBeforeCall:1000,remainingModelCallsAfterThisCall:0,remainingToolCalls:0},4096);
    const wire=JSON.stringify({R1:{source:"E1",why:"E1 支持这一要求。",text:quote}});
    if(eligible){
      const parsed=JSON.parse(turn.decode(wire));
      assert.equal(parsed.proposals[0].profileEntryId,undefined);
      assert.doesNotMatch(parsed.proposals[0].rationale,/E1/);
      assert.equal(jdMatchDecision(task,JSON.stringify(parsed),[task.evidence[0]!.id]).kind,"match");
    }else{
      assert.throws(()=>turn.decode(wire),/jd_evidence_not_mounted/);
      const proposal={jdItem:task.structuredJd.requirements[0],evidenceType:"claimed",suggestion:quote,rationale:"错误引用",evidenceIds:[task.evidence[0]!.id]};
      assert.throws(()=>jdMatchDecision(task,JSON.stringify({kind:"match",proposals:[proposal]}),proposal.evidenceIds),/jd_unsupported_personal_claim/);
    }
  };
  check("本科及以上","profile:education_summary","计算机科学 本科",true);
  check("本科及以上","profile:education","大专",false);
  check("本科及以上","work","参与基础测试。",false);
  check("具备五年开发经验","work","只有两年开发经验。",false);
  check("具备五年开发经验","statement:1","具备 6 年开发经验。",true);
  check("服务端开发","profile:education","本科",false);
  check("处理消息重复投递，保障库存扣减幂等。","work","使用 xUnit 为订单取消和超时重试编写集成测试。",false);
  check("保证结算幂等","statement:1","采用幂等键对重复请求去重。",true);
  check("保证结算幂等","statement:1","尚未实现幂等处理，现有操作可能重复。",false);
  check("实现接口限流","work","实现用户接口。",false);
  check("实现接口限流","statement:1","使用 token bucket 保护下单接口。",true);
  check("具备 Kubernetes 生产集群运维经验","work","在预生产环境部署 Kubernetes。",false);
  check("具备五年开发经验","work","有五年在读经历。",false);
});

test("a long uninterrupted passage stays readable in a small window or fails explicitly before dispatch",async()=>{
  const {localJdTurn}=await import("../src/kernel/local-jd-match.js");
  const {jdMatchEvidence}=await import("../src/kernel/jd-match.js");
  const original="维护 PostgreSQL 慢查询告警，使用 Redis 缓存统计结果，参与线上问题排查。".repeat(45);
  const matching={sessionClaims:{a:original},allowedProfileEntryIds:["a"],rawJd:"任职要求：需要 Redis 和 PostgreSQL 维护经验。"};
  const task={matching,evidence:jdMatchEvidence(matching),objective:"核对",structuredJd:structureMatchJd(matching.rawJd)} as unknown as import("@better-me/agent-contracts").JdMatchTask;
  const budget={mode:"closing" as const,remainingActiveMsBeforeCall:1000,remainingModelCallsAfterThisCall:0,remainingToolCalls:0};
  const turn=localJdTurn(task,[],budget,4096);
  const quote=JSON.parse(turn.prompt).evidence.E1;
  assert.ok(quote && original.includes(quote.original));
  assert.equal(quote.editable,false);
  assert.throws(()=>localJdTurn({...task,objective:"超长必读材料".repeat(1000)},[],budget,4096),/local_chat_context_limit/);
});
