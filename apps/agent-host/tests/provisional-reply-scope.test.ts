import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {careerRuntimeBinding,FreeChatTaskSchema,type FreeChatTask} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";

const binding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}});
const access={session:"test-only",valid:async()=>true};
const question={id:"u",role:"user" as const,content:"Give a short greeting.",uiMode:"auto" as const};
const reference={type:"resume_text" as const,text:"FICTIONAL_REFERENCE",sourceLabel:"Example"};
const attachment={name:"fixture.png",mimeType:"image/png" as const,dataUrl:"data:image/png;base64,AAAA"};
const history=[{id:"prior",role:"assistant" as const,content:"Example."},question];
const cases: [string, FreeChatTask["conversation"],boolean][]=[
  ["clean",{messages:[question]},true],
  ["shared memory",{messages:[question],context:{sharedMemory:"FICTIONAL_MEMORY"}},false],
  ["workspace note",{messages:[question],context:{workspaceSignals:{localMarketNote:"FICTIONAL_NOTE"}}},false],
  ["selected job",{messages:[question],context:{currentJob:{title:"FICTIONAL_ROLE"}}},false],
  ["attachment",{messages:[{...question,attachments:[attachment]}]},false],
  ["previous reference",{messages:[{id:"first",role:"user",content:"First",references:[reference]},...history]},false],
  ["previous attachment",{messages:[{id:"first",role:"user",content:"First",attachments:[attachment]},...history]},false],
  ["narrowed context",{messages:[{...question,content:"只回复你好，不要读取个人资料，不要使用外部工具。"}],context:{sharedMemory:"FICTIONAL_MEMORY"}},false],
];
test("the original turn and history gate preview before the streaming adapter sees any bytes",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"bm-preview-scope-"));
  const kernel=new AgentTaskKernel({directory,ownerId:"synthetic-preview-scope"});
  try{
    const observed: Record<string,boolean[]>={};
    for(const [index,[name,conversation]] of cases.entries()){
      const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:question.content,idempotencyKey:"preview-gate-"+index,consent:true,runtimeBinding:binding,budget:{maxModelCalls:1,maxToolCalls:1,maxActiveMs:60000},conversation},access));
      const flags:boolean[]=[];
      await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:binding,consent:true},{runtimeFingerprint:"fixture",supportsImages:true,supportsChatPlanning:false,directFreeChatFastPath:true,reasoner:async(_prompt,_signal,_phase,_images,_source,_contract,_report,_before,_observe,allow)=>{
        flags.push(allow===true);
        return JSON.stringify({kind:"reply",content:"Hello."});
      }},access);
      assert.equal(await kernel.waitForIdle(),true);
      observed[name]=flags;
    }
    assert.deepEqual(observed,Object.fromEntries(cases.map(([name,,expected])=>[name,[expected]])));
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});
