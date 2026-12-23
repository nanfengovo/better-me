import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { careerRuntimeBinding, FreeChatTaskSchema } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";

test("synthetic Gemini-compatible and custom-compatible adapters share adaptive declarative guidance", async()=>{
  const prevFast=process.env.BETTERME_DIRECT_FREE_CHAT;
  const prevNative=process.env.BETTERME_NATIVE_CHAT_MESSAGES;
  process.env.BETTERME_DIRECT_FREE_CHAT="1";
  process.env.BETTERME_NATIVE_CHAT_MESSAGES="1";
  const directory=await mkdtemp(path.join(os.tmpdir(),"bm-p3-provider-"));
  const kernel=new AgentTaskKernel({ownerId:"fixture",directory});
  const wires:Array<{model:string;messages:Array<{role:string;content:string}>}>=[];
  const server=createServer(async(req,res)=>{
    let body="";
    for await(const chunk of req)body+=chunk;
    wires.push(JSON.parse(body));
    res.writeHead(200,{"Content-Type":"application/json"});
    res.end(JSON.stringify({id:"fixture",object:"chat.completion",model:"fixture",choices:[{index:0,finish_reason:"stop",message:{role:"assistant",content:JSON.stringify({kind:"reply",content:"Use plain text when enough."})}}]}));
  });
  server.listen(0,"127.0.0.1");
  try{
    await once(server,"listening");
    const addr=server.address();
    assert.ok(addr&&typeof addr==="object");
    const access={session:"fixture",valid:async()=>true};
    const resolver=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:async()=>{}});
    for(const provider of ["gemini","custom"] as const){
      const cfg={kind:"model" as const,modelSettings:{provider,model:"synthetic-"+provider,apiKey:"synthetic",baseUrl:`http://127.0.0.1:${addr.port}/v1`}};
      const task=FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:provider,objective:"Explain transactions without any UI.",idempotencyKey:"p3-"+provider,consent:true,runtimeBinding:careerRuntimeBinding(cfg),conversation:{messages:[{id:"u1",role:"user",content:"Explain transactions without any UI."}]}},access));
      const before=wires.length;
      const runtime=await resolver(cfg,access,task,async()=>{});
      await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},runtime,access);
      let done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      for(let i=0;i<300&&done.status==="running";i++){
        await new Promise(resolve=>setTimeout(resolve,10));
        done=FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      }
      assert.equal(done.status,"awaiting_answer",done.error);
      assert.equal(done.usage.modelCalls,1);
      assert.equal(wires.length-before,1);
      const wire=wires.at(-1)!;
      assert.equal(wire.model,"synthetic-"+provider);
      assert.match(wire.messages[0]!.content,/默认文字优先|默认文字|text by default/i);
      assert.match(wire.messages[0]!.content,/documentOrder/);
      assert.equal(done.reply?.blocks?.length??0,0);
    }
  }finally{
    if(prevFast===undefined)delete process.env.BETTERME_DIRECT_FREE_CHAT; else process.env.BETTERME_DIRECT_FREE_CHAT=prevFast;
    if(prevNative===undefined)delete process.env.BETTERME_NATIVE_CHAT_MESSAGES; else process.env.BETTERME_NATIVE_CHAT_MESSAGES=prevNative;
    await kernel.close();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(directory,{recursive:true,force:true});
  }
});
