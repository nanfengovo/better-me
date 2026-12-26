import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import type { LlmConfig } from "@better-me/core";
import { activatePrincipal, privateStorage } from "../src/lib/identity";
import { readSavedLlmConfig, hydrateSavedLlmConfig, migrateLegacyLlmConfig, saveActiveLlmConfig, LLM_CONFIG_KEY, persistAndBroadcastLlmConfig } from "../src/lib/llm-config";
import { listModelProfiles, resolveModelProfile, readAccountModelDefault, setAccountModelDefault } from "../src/services/model-profiles-client";

test("active pointer retains owner's saved connections without browser plaintext and never crosses identity",async()=>{
  const dom=new Window({url:"http://localhost:5173"});
  const keys=["window","localStorage","Event","CustomEvent","fetch"] as const;
  const descriptors=new Map(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  const define=(key:string,value:unknown)=>Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
  define("window",dom);define("localStorage",dom.localStorage);define("Event",dom.Event);define("CustomEvent",dom.CustomEvent);
  const alice={id:"aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",username:"alice",displayName:"Alice"},bob={id:"bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",username:"bob",displayName:"Bob"};
  const data=new Map<string,{ownerId:string;config:LlmConfig}>();
  const synthetic={provider:"openai-compatible" as const,baseUrl:"https://api.openai.com/v1",model:"synthetic-gpt",temperature:0.3,apiKey:"fictional-gpt-secret"};
  const ds={...synthetic,baseUrl:"https://api.deepseek.com",model:"synthetic-ds",apiKey:"fictional-ds-secret"};
  const defaults=new Map<string,{profileId:string|null;revision:number;status:"unset"|"ready"|"unavailable"}>();
  let rejectSave=false,requests=0;
  define("fetch",async(url:RequestInfo|URL,init?:RequestInit)=>{
    requests++;const ownerId=new Headers(init?.headers).get("X-BetterMe-Owner")!;
    const suffix=new URL(String(url)).pathname;
    const make=(id:string,c:LlmConfig)=>({id,provider:c.provider,baseUrl:c.baseUrl,model:c.model,hasKey:Boolean(c.apiKey),updatedAt:"2026-12-23",encryptionBackend:"fixture"});
    if(suffix.endsWith("/default")){
      const prior=defaults.get(ownerId)??{profileId:null,revision:0,status:"unset"};
      if(init?.method==="POST"){
        const {profileId,expectedRevision}=JSON.parse(String(init.body));
        if(expectedRevision!==prior.revision)return Response.json({error:"model_default_revision_conflict"},{status:409});
        if(profileId!==null&&data.get(profileId)?.ownerId!==ownerId)return Response.json({error:"model_profile_not_found"},{status:404});
        const next={profileId,revision:prior.revision+1,status:profileId===null?"unset" as const:"ready" as const};
        defaults.set(ownerId,next);return Response.json({ownerId,accountDefault:next});
      }
      return Response.json({ownerId,accountDefault:prior});
    }
    if(init?.method==="POST"&&suffix.endsWith("/resolve")){
      const id=JSON.parse(String(init.body)).id;const record=data.get(id);
      return record?.ownerId===ownerId?Response.json({ownerId,config:record.config}):Response.json({error:"not_found"},{status:404});
    }
    if(init?.method==="POST"){
      if(rejectSave)return Response.json({error:"unavailable"},{status:503});
      const config=JSON.parse(String(init.body)) as LlmConfig;
      const id="mp_"+(config.model==="synthetic-gpt"?"a":"b").repeat(32);data.set(id,{ownerId,config});
      return Response.json({ownerId,profile:make(id,config)});
    }
    return Response.json({ownerId,available:true,profiles:[...data].filter(([,entry])=>entry.ownerId===ownerId).map(([id,entry])=>make(id,entry.config))});
  });
  try{
    activatePrincipal(alice);
    privateStorage.setItem(LLM_CONFIG_KEY,JSON.stringify(synthetic));
    assert.deepEqual(readSavedLlmConfig(),synthetic,"preserve the preexisting scoped config before explicit save");
    rejectSave=true;
    await assert.rejects(migrateLegacyLlmConfig());
    assert.deepEqual(readSavedLlmConfig(),synthetic,"failed migration must retain original owner-scoped credential");
    const failedCalls=requests;
    await migrateLegacyLlmConfig();
    assert.equal(requests,failedCalls,"automatic retry is throttled after failure");
    rejectSave=false;
    await migrateLegacyLlmConfig({retry:true});
    assert.ok(!privateStorage.getItem(LLM_CONFIG_KEY)!.includes(synthetic.apiKey));
    const migratedCalls=requests;await migrateLegacyLlmConfig();assert.equal(requests,migratedCalls,"encrypted pointer never remigrates");
    await saveActiveLlmConfig(ds);assert.deepEqual(readSavedLlmConfig(),ds);
    const list=await listModelProfiles();assert.equal(list.profiles.length,2);
    const gpt=list.profiles.find(p=>p.model===synthetic.model)!;assert.deepEqual(await resolveModelProfile(gpt.id),synthetic);
    assert.deepEqual(readSavedLlmConfig(),ds,"loading a profile into the form is not activation");
    assert.equal((await readAccountModelDefault()).status,"unset");
    const selectedDefault=await setAccountModelDefault(gpt.id,0);
    assert.equal(selectedDefault.profileId,gpt.id);
    assert.deepEqual(await hydrateSavedLlmConfig(),ds,"explicit client choice is not silently overwritten by account default");
    await assert.rejects(setAccountModelDefault(null,0),/刷新/);

    // The same account in a fresh browser has no client-side pointer but can
    // enumerate both owner-scoped encrypted connections and select either.
    const original=privateStorage.getItem(LLM_CONFIG_KEY)!;
    privateStorage.removeItem(LLM_CONFIG_KEY);
    assert.equal(readSavedLlmConfig(),undefined);
    assert.equal((await listModelProfiles()).profiles.length,2);
    assert.deepEqual(await resolveModelProfile(gpt.id),synthetic);
    assert.deepEqual(await hydrateSavedLlmConfig(),synthetic,"fresh browser adopts ready account default");
    assert.ok(!privateStorage.getItem(LLM_CONFIG_KEY)!.includes(synthetic.apiKey));
    defaults.set(alice.id,{...selectedDefault,status:"unavailable"});
    privateStorage.removeItem(LLM_CONFIG_KEY);
    await assert.rejects(hydrateSavedLlmConfig(),/不可用/);
    assert.equal(privateStorage.getItem(LLM_CONFIG_KEY),null);
    defaults.set(alice.id,selectedDefault);
    privateStorage.setItem(LLM_CONFIG_KEY,original);
    assert.deepEqual(await hydrateSavedLlmConfig(),ds);
    rejectSave=true;await assert.rejects(saveActiveLlmConfig(synthetic));assert.deepEqual(readSavedLlmConfig(),ds);rejectSave=false;
    activatePrincipal(bob);assert.equal(readSavedLlmConfig(),undefined);assert.equal((await listModelProfiles()).profiles.length,0);
    assert.equal(await hydrateSavedLlmConfig(),undefined);await assert.rejects(resolveModelProfile(gpt.id));
    activatePrincipal(alice);assert.equal(readSavedLlmConfig(),undefined);
    assert.deepEqual(await hydrateSavedLlmConfig(),ds);
    assert.deepEqual(readSavedLlmConfig(),ds);
    const before=requests;persistAndBroadcastLlmConfig({...ds,apiKey:"",provider:"ollama",baseUrl:"http://127.0.0.1:11434/v1",model:"local"});
    assert.equal(requests,before);assert.equal(readSavedLlmConfig()?.model,"local");
    assert.equal((await listModelProfiles()).profiles.length,2,"switching local does not erase cloud credentials");
    assert.throws(()=>persistAndBroadcastLlmConfig(synthetic));
  }finally{
    activatePrincipal(undefined);dom.localStorage.clear();
    for(const key of keys){const descriptor=descriptors.get(key);if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}
    await dom.happyDOM.close();
  }
});
