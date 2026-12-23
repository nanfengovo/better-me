/** Opt-in actual local model evaluation, not a mock. Run from repo root:
 * node --import tsx evals/intelligent-ui/run-local.mts --model <installed-ollama-model> --limit 10
 * The isolated Host ledger is deleted after each run. JSONL contains fictional prompts and receipts only.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { careerRuntimeBinding, FreeChatTaskSchema } from "../../packages/agent-contracts/src/index.js";
import { AgentTaskKernel } from "../../apps/agent-host/src/kernel/service.js";
import { createCareerTaskRuntimeResolver } from "../../apps/agent-host/src/tasks/runtime.js";
import { intelligentUiCases, intelligentUiHoldout, type HoldoutCase } from "./cases.js";
import { gradeReply } from "./grade.js";

const { values } = parseArgs({ options:{model:{type:"string"},limit:{type:"string",default:"100"},start:{type:"string",default:"0"},suite:{type:"string",default:"holdout"}} });
if (!values.model) throw Error("--model must identify an installed local Ollama model");
const startIndex = Number(values.start), limit = Number(values.limit);
if (!Number.isInteger(startIndex) || startIndex < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw Error("invalid range");
const cfg = {kind:"model" as const,modelSettings:{provider:"ollama" as const,model:values.model,baseUrl:"http://127.0.0.1:11434/v1",apiKey:"ollama-key",temperature:0}};
const cases: readonly HoldoutCase[] = values.suite === "baseline"
  ? intelligentUiCases.map(c=>({...c,missing:c.expected==="line"}))
  : values.suite === "holdout" ? intelligentUiHoldout : [];
if(!cases.length) throw Error("--suite must be baseline or holdout");
const directory=await mkdtemp(path.join(os.tmpdir(),"bm-intelligent-ui-eval-"));
const kernel=new AgentTaskKernel({ownerId:"synthetic-ui-eval",directory});
const access={session:"synthetic-ui-eval",valid:async()=>true};
const resolver=createCareerTaskRuntimeResolver({nativeTools:{} as never,routing:{} as never,scan:async()=>{}});
async function settled(id:string) {
  let done=FreeChatTaskSchema.parse(await kernel.readTask(id));
  for(let i=0;i<600 && done.status==="running";i++){
    await new Promise(resolve=>setTimeout(resolve,200));
    done=FreeChatTaskSchema.parse(await kernel.readTask(id));
  }
  return done;
}
let passed=0,total=0;
try{
  for(const c of cases.slice(startIndex,startIndex+limit)){
    const start=Date.now();total++;
    try{
      const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"ui-eval-"+c.id,objective:c.request,idempotencyKey:"ui-eval-"+c.id,consent:true,runtimeBinding:careerRuntimeBinding(cfg),conversation:{messages:[{id:"user-"+c.id,role:"user",content:c.request}]}},access));
      const runtime=await resolver(cfg,access,task,async()=>{});
      await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
      let done=await settled(task.id);
      const gradeTurn=(criteria:HoldoutCase, before:number)=>gradeReply(criteria,{
        status:done.status,modelCalls:done.usage.modelCalls-before,blocks:done.reply?.blocks??[],
        content:done.reply?.content,actions:done.reply?.actions?.map(action=>action.type),documentFailure:done.reply?.documentFailure,
      });
      const first=gradeTurn(c,0);
      console.log(JSON.stringify({id:c.id,turn:1,status:done.status,error:done.error,ms:Date.now()-start,...first,blocks:done.reply?.blocks,content:done.reply?.content,rejections:done.events.filter(event=>event.detail.includes("Rejected conversational output")).map(event=>event.detail)}));
      let pass=first.pass;
      if(c.followUp && done.status==="awaiting_answer"){
        const before=done.usage.modelCalls;
        const followRuntime=await resolver(cfg,access,done,async()=>{});
        await kernel.run(done.id,"answer",{expectedRevision:done.revision,sourceFingerprint:done.sourceFingerprint,runtimeBinding:done.runtimeBinding,consent:true,message:{id:"follow-"+c.id,role:"user",content:c.followUp.request}},followRuntime,access);
        done=await settled(done.id);
        const second=gradeTurn({...c.followUp,id:c.id},before);
        console.log(JSON.stringify({id:c.id,turn:2,status:done.status,...second,blocks:done.reply?.blocks,content:done.reply?.content}));
        pass=pass&&second.pass;
      } else if(c.followUp) pass=false;
      console.log(JSON.stringify({id:c.id,caseResult:pass}));
      if(pass)passed++;
      if(done.status==="running")break; // Do not start another model call when completion is unknown.
    }catch(error){console.log(JSON.stringify({id:c.id,pass:false,error:String(error),ms:Date.now()-start}));}
  }
  console.log(JSON.stringify({total,passed,model:values.model,suite:values.suite,mode:"real-local-host-eval"}));
}finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
