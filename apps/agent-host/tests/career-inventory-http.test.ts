import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { MemorySaver } from "@langchain/langgraph";
import { careerRuntimeBinding, makeInventorySource, inventoryKey } from "@better-me/agent-contracts";
import { createAgentServer } from "../src/server.js";
import { registerTestIdentity } from "./fixtures/identity.js";

test("owner-only inventory API resumes read-only; optional interviewer charges one bounded kernel call and cannot approve a statement",async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),"betterme-inventory-api-")), token="synthetic-inventory-only";
  let calls=0;
  const host=createAgentServer({host:"127.0.0.1",port:0,authToken:token,allowedOrigins:[],runtimeDefinitions:[],identityDirectory:path.join(dir,"accounts"),runsDirectory:path.join(dir,"runs"),understandingDirectory:path.join(dir,"understanding"),checkpointer:new MemorySaver() as never,
    careerTaskReasoner:async()=>async(prompt,_sig,phase)=>{calls++;assert.equal(phase,"career_inventory");assert.match(prompt,/测试回放器/);assert.doesNotMatch(prompt,/PRIVATE_RAW_SENTINEL/);
      return JSON.stringify({question:"你在测试回放器里亲自验证了哪一步？"});}});
  try{
    await once(host,"listening");const addr=host.address();assert.ok(addr && typeof addr!=="string");const origin="http://127.0.0.1:"+addr.port;
    const a=await registerTestIdentity(origin,token,"inventory-anna"), b=await registerTestIdentity(origin,token,"inventory-bob");
    const call=(headers:Record<string,string>,suffix:string,body?:unknown)=>fetch(origin+"/api/v1/agent"+suffix,{method:body===undefined?"GET":"POST",headers:{...headers,Authorization:"Bearer "+token,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const source=makeInventorySource({documentId:"d",resumeId:"v",groups:[]}), url="/inventory/sessions/"+inventoryKey(source);
    assert.equal((await call({},"/inventory/profile")).status,401);
    const opened=await (await call(a.headers,"/inventory/start",source)).json();assert.equal(opened.ownerId,a.principal.id);
    assert.equal((await (await call(b.headers,url)).json()).view,null);
    const runtime={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}},runtimeBinding=careerRuntimeBinding(runtime);
    const payload={kind:"career_inventory",workspaceKey:"inventory-http",rootScopeKey:"d",objective:"提一个盘点追问",runtimeBinding,consent:true,idempotencyKey:randomUUID(),
      request:{sessionId:opened.view.session.id,revision:1,target:"current",prompt:"现在在做什么？",priorAnswer:"测试回放器"}};
    const created=await call(a.headers,"/tasks",payload);assert.equal(created.status,201,await created.clone().text());
    let task=(await created.json()).task;assert.equal(calls,0);
    assert.equal((await call(a.headers,"/tasks/"+task.id+"/start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding,runtime,consent:true})).status,202);
    for(let i=0;i<150 && task.status!=="completed";i++){await new Promise(r=>setTimeout(r,15));task=(await(await call(a.headers,"/tasks/"+task.id)).json()).task;}
    assert.equal(task.result?.question,"你在测试回放器里亲自验证了哪一步？");assert.equal(task.usage.modelCalls,1);assert.equal(task.usage.toolCalls,0);
    assert.equal((await call(b.headers,"/tasks/"+task.id)).status,404);
    assert.deepEqual((await(await call(a.headers,url)).json()).view,opened.view);assert.equal(calls,1);
  }finally{await new Promise<void>(r=>{host.close(()=>r());host.closeIdleConnections();});await rm(dir,{recursive:true,force:true});}
});

test("clearing confirmed inventory preferences requires consent, exact revision and the owner",async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),"betterme-inventory-clear-api-")), token="synthetic-inventory-clear-only";
  let modelCalls=0;
  const host=createAgentServer({host:"127.0.0.1",port:0,authToken:token,allowedOrigins:[],runtimeDefinitions:[],
    identityDirectory:path.join(dir,"accounts"),runsDirectory:path.join(dir,"runs"),understandingDirectory:path.join(dir,"understanding"),
    checkpointer:new MemorySaver() as never,pricingSyncEnabled:false,
    careerTaskReasoner:async()=>async()=>{modelCalls++;throw Error("inventory cleanup must never call a model");}});
  try{
    await once(host,"listening");const addr=host.address();assert.ok(addr && typeof addr!=="string");
    const origin="http://127.0.0.1:"+addr.port;
    const a=await registerTestIdentity(origin,token,"inventory-clear-anna"), b=await registerTestIdentity(origin,token,"inventory-clear-bob");
    const call=(headers:Record<string,string>,suffix:string,body?:unknown)=>fetch(origin+"/api/v1/agent/inventory"+suffix,{
      method:body===undefined?"GET":"POST",headers:{...headers,Authorization:"Bearer "+token,"Content-Type":"application/json"},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),
    });
    const source=makeInventorySource({documentId:"fixture-doc",resumeId:"fixture-view",groups:[]});
    const sessionPath="/sessions/"+inventoryKey(source);
    async function seed(headers:Record<string,string>,text:string){
      let {view}=await (await call(headers,"/start",source)).json();
      const act=async(op:Record<string,unknown>)=>{
        const command={...op,expectedRevision:view.session.revision,fingerprint:source.fingerprint,commandId:randomUUID()};
        const response=await call(headers,sessionPath+"/commands",command);
        assert.equal(response.status,200,await response.clone().text());
        ({view}=await response.json());return command;
      };
      for(const target of ["baseline","current","new","style","like","atmosphere","avoid"])await act({kind:"skip",target});
      await act({kind:"answer",target:"redline",text,uses:["jd"],matchTerm:"驻场"});
      await act({kind:"review"});
      const confirmation=await act({kind:"confirm",selected:view.session.answers.map((row:{id:string})=>row.id),reviewHash:view.reviewHash});
      return {view,confirmation};
    }
    const alice=await seed(a.headers,"合成偏好：不接受全月驻场");
    const bob=await seed(b.headers,"另一账号合成偏好：仅短期驻场");
    const revision=alice.view.profile.revision;
    assert.equal(alice.view.profile.entries.length,1);
    assert.equal((await call({},"/profile/clear",{expectedRevision:revision,consent:true})).status,401);
    assert.equal((await call(a.headers,"/profile/clear",{expectedRevision:revision,consent:false})).status,400);
    assert.equal((await call(a.headers,"/profile/clear",{expectedRevision:revision,targetOwnerId:b.principal.id,consent:true})).status,400);
    assert.equal((await call(a.headers,"/profile/clear",{expectedRevision:revision-1,consent:true})).status,409);
    const cleared=await call(a.headers,"/profile/clear",{expectedRevision:revision,consent:true});
    assert.equal(cleared.status,200);
    assert.deepEqual(await cleared.json(),{ownerId:a.principal.id,profile:{revision:revision+1,entries:[]}});
    assert.equal((await call(a.headers,"/profile/clear",{expectedRevision:revision,consent:true})).status,409);
    const recovered=(await (await call(a.headers,sessionPath)).json()).view;
    assert.deepEqual(recovered.session,alice.view.session,"keep original answers and historical receipt");
    assert.notEqual(recovered.reviewHash,alice.view.reviewHash,"pre-clear reviews cannot silently reauthorize preferences");
    const replay=await call(a.headers,sessionPath+"/commands",alice.confirmation);
    assert.equal(replay.status,200);
    assert.deepEqual((await replay.json()).view.profile.entries,[]);
    assert.deepEqual((await(await call(b.headers,"/profile")).json()).profile,bob.view.profile);
    assert.equal(modelCalls,0);
  }finally{host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));await rm(dir,{recursive:true,force:true});}
});
