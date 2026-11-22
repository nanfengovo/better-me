import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { careerRuntimeBinding, ProjectUnderstandingTaskSchema } from "../../packages/agent-contracts/src/index.ts";
import { AgentTaskKernel } from "../../apps/agent-host/src/kernel/service.ts";
import { DEFAULT_PROJECT_CONTEXT_BUDGET } from "../../apps/agent-host/src/kernel/project-context-compiler.ts";
import { gradeProjectEvidence } from "./project-evidence-live.mjs";
import { compareProjectContextRuns, summarizeProjectContextEfficiency } from "./project-context-efficiency.mjs";

type Gold = {id:string; query:string; sources:{id:string;text:string}[]; expectedFacts:{sourceId:string;quote:string}[];
  expectedInference?:{basisSourceId:string;termGroups:string[][]}; expectedUnknown?:{terms:string[]}};
type Entry = {path:string;kind:string};
type Reference = {grantId:string;path:string;version:string};
type Evidence = {id:string;path:string;excerpt:string};
type Prompt = {grants:{id:string}[]; directoryObservations?: (Reference & {entries:Entry[];truncated:boolean})[];
  recentToolResults:{operation:string;result:{entries?:Entry[];directoryObservation?:Reference;truncated:boolean}}[]; context:{evidence:Evidence[]}};
const access={session:"synthetic-context-efficiency",valid:async()=>true};
const binding=careerRuntimeBinding({kind:"native",runtimeId:"codex"});

async function runFixture(gold:Gold, mode:"compact"|"expanded") {
  const tmp=await mkdtemp(path.join(os.tmpdir(),"betterme-context-efficiency-"));
  const tasks=path.join(tmp,"tasks"),materials=path.join(tmp,"notes");
  const kernel=new AgentTaskKernel({ownerId:"synthetic-evaluation",directory:tasks});
  let calls=0;
  try {
    await mkdir(materials);
    for(const source of gold.sources)await writeFile(path.join(materials,source.id+".md"),"历史项目记录\n"+source.text);
    for(let n=0;n<60;n++)await writeFile(path.join(materials,`unrelated-historical-office-inventory-${String(n).padStart(3,"0")}.md`),"合成目录占位，不是项目证据。");
    let task=ProjectUnderstandingTaskSchema.parse(await kernel.createTask({kind:"project_understanding",workspaceKey:"fixture",objective:gold.query,
      project:{projectKey:gold.id,label:"合成历史项目材料",sourceText:"核对已授权的测试记录。"},runtimeBinding:binding,consent:true,
      idempotencyKey:gold.id+"-context",budget:{maxModelCalls:5,maxToolCalls:20,maxActiveMs:60_000}},access));
    task=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(task.id,task.revision,materials,access));
    await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true,
      projectTurn:{expectedRevision:task.revision,idempotencyKey:"context-test-turn",answer:"请先列出授权资料，再选择相关材料并区分事实、推断及未知。",selectedOptionIds:[],consentToSend:true}},
    {runtimeFingerprint:"scripted-context-regression",projectContextBudget:{...DEFAULT_PROJECT_CONTEXT_BUDGET,directoryReceipts:mode},reasoner:async prompt=>{
      calls++;
      const payload=JSON.parse(prompt.split("\n\n").find(part=>part.startsWith('{"project":'))!) as Prompt;
      const grantId=payload.grants[0]!.id;
      if(calls===1)return JSON.stringify({kind:"read",requests:[{grantId,operation:"list",path:""}]});
      if(calls===2){
        const list=payload.recentToolResults.find(row=>row.operation==="list")!.result;
        const ref=list.directoryObservation;
        assert.equal(Boolean(ref),mode==="compact");
        const inventory=ref?payload.directoryObservations?.find(item=>item.grantId===ref.grantId&&item.path===ref.path&&item.version===ref.version):undefined;
        const entries=ref?inventory?.entries:list.entries;
        assert.ok(entries);assert.equal(entries.length,63);assert.equal(list.truncated,false);
        if(inventory)assert.equal(inventory.truncated,list.truncated);
        const requests=gold.expectedFacts.map(fact=>{
          const entry=entries.find(item=>item.path===fact.sourceId+".md");assert.ok(entry);
          return {grantId,operation:"read",path:entry.path};
        });
        return JSON.stringify({kind:"read",requests});
      }
      assert.equal(calls,3);
      const claims=gold.expectedFacts.map((fact,index)=>{
        const evidence=payload.context.evidence.find(item=>item.path===fact.sourceId+".md"&&item.excerpt.includes(fact.quote));assert.ok(evidence);
        return {id:`fact-${index}`,kind:"documentation",text:fact.quote,evidenceIds:[evidence.id]};
      });
      const premise=gold.expectedInference?.basisSourceId??"warehouse-dedup";
      const premiseId=claims[gold.expectedFacts.findIndex(fact=>fact.sourceId===premise)]!.evidenceIds[0]!;
      const inference=(gold.expectedInference?.termGroups??[["重复"],["减少"]]).map(group=>group[0]).join("，");
      return JSON.stringify({kind:"reply",message:"合成资料核对完成，等待确认。",readyForConfirmation:true,understanding:{summary:"材料中的测试记录，不代表生产采用。",terms:[],boundaries:["未确认生产效果"],claims:[...claims,
        {id:"possible",kind:"inference",text:`可能有关：${inference}`,evidenceIds:[premiseId]},
        {id:"unknown",kind:"unknown",text:`${gold.expectedUnknown?.terms[0]??"上线收益"}未知。`,evidenceIds:[]}],unknowns:["真实生产结果未知"]}});
    }},access);
    for(let i=0;i<500;i++){task=ProjectUnderstandingTaskSchema.parse(await kernel.readTask(task.id));if(task.status!=="running")break;await delay(5);}
    assert.equal(task.status,"awaiting_review",task.error);assert.equal(calls,3);
    const journal=JSON.parse(await readFile(path.join(tasks,task.id+".json"),"utf8")).recent;
    const grade=gradeProjectEvidence(gold,task);
    assert.equal(grade.passed,true);assert.equal(journal.find((row:{operation?:string})=>row.operation==="list").result.entries.length,63,"full inventory remains in the original audit");
    return {grade,usage:task.usage,context:summarizeProjectContextEfficiency(task,journal),claims:task.project.understanding!.claims.map(({kind,text})=>({kind,text}))};
  } finally {await kernel.close();await rm(tmp,{recursive:true,force:true});}
}

for(const name of ["warehouse-replay-v1","interface-scope-holdout-v2","inventory-verify-holdout-v2"])test(`scripted paired project context: ${name}`,async t=>{
  const gold=JSON.parse(await readFile(new URL(`./gold/${name}.json`,import.meta.url),"utf8")) as Gold;
  const expanded=await runFixture(gold,"expanded"),compact=await runFixture(gold,"compact");
  assert.deepEqual(compact.grade,expanded.grade);assert.deepEqual(compact.claims,expanded.claims);
  assert.equal(compact.usage.modelCalls,expanded.usage.modelCalls);assert.equal(compact.usage.toolCalls,expanded.usage.toolCalls);
  assert.equal(expanded.context.savedTextBytes,0);assert.equal(compact.context.measuredCalls,3);assert.equal(compact.context.callsWithSavings,2);
  assert.ok(compact.context.savedTextBytes!>5000);assert.ok(compact.context.promptTextBytes!<expanded.context.promptTextBytes!);
  t.diagnostic(JSON.stringify({caseId:gold.id,execution:"scripted",grade:compact.grade,modelCalls:compact.usage.modelCalls,toolCalls:compact.usage.toolCalls,context:compact.context}));
});

test("context reporting excludes unplanned, legacy, duplicate and contradictory receipts",()=>{
  const row={kind:"project_context_receipt",planned:true,modelCall:1,fits:true,version:"host-context-v2",promptHash:"a".repeat(64),textBytes:100,expandedTextBytes:160,savedTextBytes:60};
  const summary=summarizeProjectContextEfficiency({usage:{modelCalls:4}},[row,{...row,modelCall:2},{...row,modelCall:2},
    {...row,modelCall:3,version:"host-context-v1"},{...row,modelCall:4,savedTextBytes:99},{...row,planned:false}]);
  assert.equal(summary.measuredCalls,1);assert.equal(summary.missingCalls,3);assert.equal(summary.savedTextBytes,60);assert.equal(summary.reductionPercent,37.5);
});

test("paired archive comparison requires two independent runs of the same qualified model, case and code",()=>{
  const fixture=(mode:"compact"|"expanded")=>{
    const revision="a".repeat(64),caseId="synthetic-case",model="local-fixture",scenario="investigation",calls=3;
    const coverage={numerator:calls,denominator:calls,percent:100},expanded=mode==="expanded",bytes=expanded?1000:800;
    return {plan:{protocol:"live-project-evidence-v3",caseId,goldSha256:"b".repeat(64),model,revision,endpoint:"http://127.0.0.1:11434",scenario,contextMode:mode,question:"synthetic",budget:{maxModelCalls:5},distractorCount:60,sources:{file:"c".repeat(64)},
      projectContextBudget:{...DEFAULT_PROJECT_CONTEXT_BUDGET,directoryReceipts:mode}},result:{caseId,model,revision,endRevision:revision,scenario,contextMode:mode,taskId:mode+"-task",passed:true,status:"awaiting_review",grade:{passed:true},usage:{modelCalls:calls,toolCalls:5,activeMs:25},
      telemetry:{tools:{charged:5,succeeded:5,failed:0,coverageComplete:true},provider:{tokenCoverage:coverage,timingCoverage:coverage,inputTokens:bytes,outputTokens:100,hostWaitMs:{observedSum:20},cachedInputTokenCoverage:{numerator:0,denominator:calls},cachedInputTokens:null,cacheCoveredInputTokens:null},
        context:{modelCharges:calls,measuredCalls:calls,missingCalls:0,promptTextBytes:bytes,expandedSameRowsTextBytes:1000,savedTextBytes:1000-bytes}}}};
  };
  const baseline=fixture("expanded"),optimized=fixture("compact");
  const comparison=compareProjectContextRuns(baseline,optimized);
  assert.equal(comparison.comparable,true);assert.equal(comparison.metrics?.inputTokens.reductionPercent,20);assert.equal(comparison.metrics?.cachedInputTokens,null);
  const changed=structuredClone(optimized);changed.plan.sources.file="d".repeat(64);
  assert.equal(compareProjectContextRuns(baseline,changed).comparable,false);
  const reused=structuredClone(optimized);reused.result.taskId=baseline.result.taskId;
  assert.equal(compareProjectContextRuns(baseline,reused).comparable,false);
  const partial=structuredClone(optimized);partial.result.telemetry.provider.tokenCoverage.numerator=2;
  assert.equal(compareProjectContextRuns(baseline,partial).metrics,null);
  const failed=structuredClone(optimized);failed.result.grade.passed=false;
  assert.equal(compareProjectContextRuns(baseline,failed).metrics,null);
});
