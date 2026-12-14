import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile, appendFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withVerifiedLocal } from "./local-eval-daemon.mjs";
import { ChatMessageSchema, ChatInvestigationSchema, FreeChatTaskCreateSchema, FreeChatTaskSchema,
  ProjectUnderstandingTaskSchema, careerRuntimeBinding } from "../../../packages/agent-contracts/src/index.ts";
import { EvidenceBroker } from "../../../apps/agent-host/src/understanding/evidence-broker.ts";

import { selectCases } from "./reading-club-cases.mjs";
import { tmpdir } from "node:os";
import { realpath, readFile } from "node:fs/promises";

process.umask(0o077);
const repo=resolve(import.meta.dirname,"../../..");
const lab=join(repo,"output/investigation-v2-evals");
await mkdir(lab,{recursive:true});
const {live, selected, subset}=selectCases(process.argv.slice(2));
const hash=buf=>createHash("sha256").update(buf).digest("hex");
const started=Date.now();
const root=await mkdtemp(join(lab,live?"reading-":"check-"));
console.log("results",root);
const sourceFiles=["chat-investigation", "chat-investigation-context", "chat-investigation-sources", "chat-investigation-protocol", "model-protocol"];
const codeAtStart=Object.fromEntries(await Promise.all(sourceFiles.map(async name=>[name, hash(await readFile(join(repo, "apps/agent-host/src/kernel",name+".ts")))])));
const reportAll={live,subset,requested:selected.map(c=>c.name),started:new Date(started).toISOString(),cases:[],codeAtStart};
const save=()=>writeFile(join(root,"report.json"),JSON.stringify(reportAll,null,2)+"\n");
const access={session:"synthetic-local",valid:async()=>true};
const workspaceKey="isolated-book-club";
const failure=e=>String(e.code??e.message??"unknown").split("\n")[0].replace(/[^a-zA-Z0-9_ :.-]/g,"_").slice(0,120);
const projectDir=join(await mkdtemp(join(await realpath(tmpdir()),"betterme-book-club-")),"ReadingClub");

async function one(session,subject) {
  const {name,prompt:userText,docs,key}=subject;
  for(const [file,contents] of Object.entries(docs)) await writeFile(join(projectDir,file), contents);
  const references=[];
  const {model,origin,proof,verifyLocalOllama,http,verifications}=session;
  const before=http.length;
  const started=Date.now();
  const dir=join(root,name);
  await mkdir(dir);
  const journal=join(dir,"journal");
  const report={name,calls:[],tools:[],given:subject.given, fixture:Object.fromEntries(Object.entries(docs).map(([name,contents])=>[name,hash(contents)]))};
  reportAll.cases.push(report);
  console.log("case",name);
  const emit=async record=>appendFile(join(dir,"events.jsonl"),JSON.stringify(record)+"\n");
  const paths=[projectDir],deny=[journal];
  const message=ChatMessageSchema.parse({role:"user",id:"request-1",content:userText,references});

  const broker=new EvidenceBroker({forbiddenRoots:deny});
  const execute=broker.execute.bind(broker);
  broker.execute=async(grant,request,signal)=>{
    const project=paths.indexOf(grant.path);
    assert.ok(project>=0,"source_not_selected");
    const record={type:"tool",root:"R"+(project+1),operation:request.sample?"survey":request.operation,t:Date.now()-started,
      path:request.path,startLine:request.startLine,endLine:request.endLine};
    try{
      const result=await execute(grant,request,signal);
      Object.assign(record,{hits:result.evidence.length,entries:result.entries?.length,truncated:result.truncated,
        sources:result.evidence.map(e=>({path:e.path,from:e.startLine,to:e.endLine,hash:e.hash}))});
      record.keyVisible=result.evidence.some(e=>e.excerpt.includes(key));
      return result;
    }catch(e){record.error=failure(e);throw e;}
    finally {report.tools.push(record);await emit(record);}
  };

  try{
    const {AgentTaskKernel} = await import("../../../apps/agent-host/src/kernel/service.ts");
    const {createCareerTaskRuntimeResolver} = await import("../../../apps/agent-host/src/tasks/runtime.ts");
    const {providerObservation} = await import("../../../apps/agent-host/src/tasks/provider-observation.ts");
    const {careerTaskProtocol} = await import("../../../apps/agent-host/src/kernel/model-protocol.ts");
    const {planLocalWindow} = await import("../../../apps/agent-host/src/tasks/local-resource-policy.ts");
    const config={kind:"model",modelSettings:{provider:"ollama",model,baseUrl:origin+"/v1",temperature:0,apiKey:""}};
    const runtimeBinding=careerRuntimeBinding(config);
    assert.equal(runtimeBinding.location,"local");
    const kernel=new AgentTaskKernel({ownerId:"local-investigation-qa",directory:journal,broker});
    const resolver=createCareerTaskRuntimeResolver({nativeTools:{},routing:{},scan:async()=>{throw Error("native_unauthorized")},verifyLocalOllama});
    let runtime;
    try {
      const projects=[],allGrants=[];
      for(const [i,folder] of paths.entries()) {
        const key="selected-project-"+(i+1);
        const label=basename(folder);
        const project=ProjectUnderstandingTaskSchema.parse(await kernel.createTask({
          kind:"project_understanding",workspaceKey,objective:userText,consent:true,idempotencyKey:key,
          project:{projectKey:key,label,sourceText:label},
        },access));
        const granted=ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(project.id,project.revision,folder,access));
        assert.equal(granted.status,"ready");
        assert.equal(granted.revision,granted.project.revision);
        assert.equal(granted.project.grants.length,1);
        const grant=granted.project.grants[0];
        assert.equal(grant.path,folder);
        allGrants.push(grant);
        projects.push({sessionId:granted.id,revision:granted.revision,grantIds:[grant.id]});
      }
      const investigation=ChatInvestigationSchema.parse({messageId:message.id,projects});
      const creation=FreeChatTaskCreateSchema.parse({
        kind:"free_chat",workspaceKey,objective:userText,runtimeBinding,consent:true,idempotencyKey:"local-synthetic-investigation",
        conversation:{messages:[message],context:{investigation}},
      });
      const task=FreeChatTaskSchema.parse(await kernel.createTask(creation,access));
      assert.deepEqual(task.conversation.context?.investigation,investigation);
      assert.deepEqual(task.conversation.messages[0].references,references);
      runtime=await resolver(config,access,task,async()=>{});
      assert.equal(typeof runtime.checkEgress,"function");
      const signal = AbortSignal.timeout(10_000);
      await runtime.checkEgress(allGrants.map(g=>({...g,visibility:"private",contentEgressPolicy:{mode:"local_only"}})),signal);
      const resources=await runtime.readChatResources(signal);
      const counter=await runtime.resolveLocalTokenCounter(signal);

      report.profile=planLocalWindow(task,resources,counter);
      report.budget=task.budget;
      if (!live) {
        assert.equal(http.length,0);
        assert.equal(report.tools.length,0);
        report.status="preflight_only";
        return;
      }
      let bound=false;
      report.egressChecks=0;
      const measured={...runtime,
        checkEgress:async(grants,sig)=>{
          if(grants.length>0) {
            assert.deepEqual(new Set(grants.map(g=>g.id)),new Set(allGrants.map(g=>g.id)));
            assert.ok(grants.every(g=>g.visibility==="private" && g.contentEgressPolicy?.mode==="local_only"),"non_private_project_grant");
            await runtime.checkEgress(grants,sig); bound=true; report.egressChecks++;
          } else {
            await runtime.checkEgress(grants,sig); bound=false;
          }
        },
        reasoner:async(...args)=>{
          assert.ok(bound,"investigation_egress_check_missing");
          const [, , phase, , candidate,contract]=args;
          const protocol=careerTaskProtocol(phase,candidate,contract);
          const step={type:"model",n:report.calls.length+1,t:Date.now()-started,phase,protocol:protocol.name,window:contract?.nativeWindow,replyLimit:contract?.replyTokens};

          const payload=JSON.parse(args[0]);
          assert.equal(payload.latestRequest,userText);
          assert.deepEqual(payload.roots,[{id:"R1",label:"ReadingClub"}]);
          step.promptHash=hash(JSON.stringify([protocol.instructions,args[0]]));
          step.materials=payload.materials.map(p=>p.id);
          step.visible=payload.evidence.map(([id,path,start,end,excerpt])=>({id,path,start,end,hash:hash(excerpt),key:excerpt.includes(key),index:excerpt.includes("设备 QX73")}));
          step.sawKey=args[0].includes(key);
          try{
            const result=await runtime.reasoner(...args);
            const wire=typeof result==="string"?result:result.text;
            try {
              const parsed=JSON.parse(wire);
              step.output={action:parsed.action, target:parsed.target, gap:parsed.gap,
                query: ["search","survey","read"].includes(parsed.action) ? parsed.input : undefined};
            } catch { step.output={malformed:true}; }
            step.finish=result.finishReason;
            const obs=providerObservation(result)??{};
            for(const key of ["inputTokens","outputTokens","cachedInputTokens","wallMs","localTiming"]) step[key]=obs[key];
            return result;
          }catch(e){step.error=failure(e); throw e;}
          finally{
            step.elapsedMs=Date.now()-started-step.t;
            report.calls.push(step);
            await emit(step);
            console.log(JSON.stringify({n:step.n,protocol:step.protocol,action:step.output?.action,error:step.error,elapsedMs:step.elapsedMs,toolReads:report.tools.length}));
          }
        },
      };
      await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding,consent:true},measured,access);
      const deadline=Date.now()+Math.min(task.budget.maxActiveMs,120_000);
      let state;
      do{
        await delay(350);
        state=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      }while(state.status==="running" && Date.now()<deadline);
      report.status=state.status;report.error=state.error;report.usage=state.usage;
      report.ready=state.reply?.meta?.status==="ready";
      report.answer=state.reply?.content;
      report.localInvestigation=state.reply?.meta?.localInvestigation;
      if(report.answer) await writeFile(join(dir,"answer.md"), report.answer+"\n");
      assert.ok(report.ready && report.answer && report.calls.length>0 && http.length>before,"no_verified_final_reply");
    }finally{
      report.verifications=verifications();
      await kernel.close();
      runtime?.release?.(); resolver.close();
      await rm(journal,{recursive:true,force:true});
    }

  } catch(e) {
    report.failure=failure(e);
    report.at=e.stack?.split("\n").filter(v=>/^\s+at /.test(v)).slice(0,4).map(v=>v.replaceAll(repo,"<repo>"));
    console.error(name,report.failure,report.at);
    process.exitCode ||= 1;
  } finally {
    report.http=http.slice(before);
    report.elapsedMs=Date.now()-started;
    const first=report.calls.find(c=>c.visible?.length);
    report.checks={
      firstPrompt: report.calls[0]?.promptHash,
      firstEvidence: first?.visible.map(e=>e.path),
      keyInFirstEvidence: first?.visible.some(e=>e.key),
      keySeen: report.calls.some(c=>c.sawKey),
      noReads: report.tools.length===0,
    };
    console.log(JSON.stringify({name,status:report.status,ready:report.ready,toolCalls:report.tools.length,elapsedMs:report.elapsedMs,...report.checks}));
    await save();
  }
}
try {
  await mkdir(projectDir);
  await withVerifiedLocal(root,live,async session=>{
    reportAll.model=session.model;
    reportAll.local={verified:session.proof.verifiedLocal,digest:session.proof.digest,source:session.proof.cloudDisabledSource};
    for(const c of selected) {
      await one(session,c);
      if(process.exitCode===130 || reportAll.cases.at(-1).http.some(hit=>hit.status>=500)) break;
    }
    reportAll.verifications=session.verifications();
    reportAll.inferenceRequests=session.http.length;
  });
  if(live){
    const firstFour=reportAll.cases.filter(c=>["A","B","C","D"].includes(c.name));
    assert.equal(reportAll.cases.length,selected.length,"batch interrupted");
    assert.ok(new Set(firstFour.map(r=>r.checks.firstPrompt)).size<=1,"different first model prompts");
    assert.ok(firstFour.every(r=>!r.calls[0]?.sawKey && !r.checks.keyInFirstEvidence),"blind material leakage");
  }
} catch (e) {
  reportAll.failure=failure(e);
  console.error(reportAll.failure);
  process.exitCode ||= 1;
} finally {
  await rm(resolve(projectDir,".."),{recursive:true,force:true});
  reportAll.elapsedMs=Date.now()-started;
  await save();
  console.log(JSON.stringify({live,model:reportAll.model,requests:reportAll.inferenceRequests,verified:reportAll.local?.verified,elapsedMs:reportAll.elapsedMs}));
}
