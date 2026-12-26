import assert from "node:assert/strict";
import test from "node:test";
import {buildModel,streamConfiguredTaskReply} from "../src/model.js";
import {providerDispatchIdentity,providerJournalFields,recordProviderObservation} from "../src/tasks/provider-observation.js";

const frame=(value:unknown)=>"data: "+JSON.stringify(value)+"\n\n";
const reply=(model:unknown)=>({id:"test",object:"chat.completion",created:1,model,choices:[{index:0,message:{role:"assistant",content:"Fixture"},finish_reason:"stop"}]});
const settings={baseUrl:"https://api.deepseek.com",model:"deepseek-fixture",apiKey:"synthetic-only",reasoningEffort:"max" as const};

test("direct dispatch receipt distinguishes real outbound model and overridden wire effort from provider-reported top-level model",async t=>{
 let calls=0;
 t.mock.method(globalThis,"fetch",async (_url:Parameters<typeof fetch>[0],init?:Parameters<typeof fetch>[1])=>{
  calls++;const request=JSON.parse(String(init?.body));assert.equal(request.model,"deepseek-fixture");assert.equal(request.reasoning_effort,"none");
  return new Response(frame({model:"deepseek-fixture-revision",choices:[{index:0,delta:{content:'{"model":"FORGED_BY_REPLY"}'}}]})+
   frame({model:"deepseek-fixture-revision",choices:[{index:0,delta:{},finish_reason:"stop"}]})+"data: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
 });
 const result=await streamConfiguredTaskReply(buildModel(settings),"System","Synthetic",new AbortController().signal,()=>{},{reasoning_effort:"none"});
 assert.ok(result);assert.equal(calls,1);
 const identity=providerDispatchIdentity(result);
 assert.deepEqual(identity,{version:1,executorId:"os-agent",adapter:"deepseek-chat-completions-v1",transport:"sse",requestedModel:"deepseek-fixture",requestedEffort:"none",reportedModel:"deepseek-fixture-revision",modelEvidence:"protocol_reported"});
 const output={text:result.text};recordProviderObservation(output,{wallMs:10},result);
 const journal=providerJournalFields(output,1);
 assert.deepEqual(providerDispatchIdentity(journal.providerObservation),identity);
 assert.doesNotMatch(JSON.stringify(journal),/deepseek-fixture|FORGED_BY_REPLY|synthetic-only|https:/);
 assert.equal(providerDispatchIdentity(structuredClone(journal.providerObservation)),undefined);
});

test("direct stream receipt marks inconsistent, invalid, and absent provider model as unknown without rejecting valid prose",async t=>{
 const examples=[
  {a:"synthetic-a",b:"synthetic-b",evidence:"conflicting"},
  {a:"https://secret.invalid/model",b:"synthetic-b",evidence:"invalid"},
  {a:undefined,b:undefined,evidence:"not_reported"},
 ] as const;
 let calls=0;
 t.mock.method(globalThis,"fetch",async ()=>{
  const example=examples[calls++]!;
  return new Response(frame({model:example.a,choices:[{index:0,delta:{content:"OK"}}]})+
   frame({model:example.b,choices:[{index:0,delta:{},finish_reason:"stop"}]})+"data: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
 });
 for(const example of examples){
  const result=await streamConfiguredTaskReply(buildModel({baseUrl:"https://compatible.invalid/v1",model:"synthetic-request",apiKey:"synthetic-only"}),"System","Synthetic",new AbortController().signal,()=>{});
  assert.ok(result);assert.equal(result.text,"OK");
  const receipt=providerDispatchIdentity(result);assert.equal(receipt?.modelEvidence,example.evidence);assert.equal(receipt?.reportedModel,null);assert.equal(receipt?.requestedEffort,null);
 }
 assert.equal(calls,3);
});

test("direct JSON response and DeepSeek nonstream decoder preserve real model evidence independently",async t=>{
 let calls=0;
 t.mock.method(globalThis,"fetch",async (_url:Parameters<typeof fetch>[0],init?:Parameters<typeof fetch>[1])=>{
  calls++;const request=JSON.parse(String(init?.body));assert.equal(request.model,settings.model);assert.equal(request.reasoning_effort,"max");
  return Response.json(reply("deepseek-fixture-revision"));
 });
 const streamed=await streamConfiguredTaskReply(buildModel(settings),"System","Synthetic",new AbortController().signal,()=>{});
 assert.equal(providerDispatchIdentity(streamed)?.transport,"json");
 assert.equal(providerDispatchIdentity(streamed)?.reportedModel,"deepseek-fixture-revision");
 const nonstream=await buildModel(settings).invoke([{role:"user",content:"Synthetic"}]);
 assert.equal(providerDispatchIdentity(nonstream)?.transport,"json");
 assert.equal(providerDispatchIdentity(nonstream)?.requestedEffort,"max");
 assert.equal(providerDispatchIdentity(nonstream)?.reportedModel,"deepseek-fixture-revision");
 assert.equal(calls,2);
});
