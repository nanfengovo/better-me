import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { careerRuntimeBinding, type FreeChatTaskCreate } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";

const access={session:"journal-benchmark",valid:async()=>true};
const binding=careerRuntimeBinding({kind:"native",runtimeId:"codex"});
const input=(key:string,bytes:number):FreeChatTaskCreate=>({kind:"free_chat",workspaceKey:`bench-${key}`,objective:"Synthetic storage benchmark",runtimeBinding:binding,consent:true,idempotencyKey:`bench-${key}`,budget:{maxModelCalls:3,maxToolCalls:6,maxActiveMs:60000},conversation:{messages:[{id:"u1",role:"user",content:"x".repeat(bytes)}]}});
const ms=(n:number)=>Math.round(n*100)/100;
const measure=async(run:()=>Promise<unknown>,count:number)=>{const samples:number[]=[];for(let i=0;i<count;i++){const start=performance.now();await run();samples.push(performance.now()-start);}samples.sort((a,b)=>a-b);return {p50:ms(samples[Math.floor(samples.length/2)]!),p95:ms(samples[Math.ceil(samples.length*.95)-1]!)};};

async function scenario(history:number,bytes:number){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"betterme-journal-benchmark-"));
  let kernel=new AgentTaskKernel({ownerId:"bench-owner",directory});
  const rename=fs.rename,readFile=fs.readFile;let mirrorWrites=0,mirrorBytes=0,mirrorReads=0,mirrorReadBytes=0;
  let resolveModel:((result:string)=>void)|undefined;
  try{
    for(let i=0;i<history;i++)await kernel.createTask(input(`history-${i}`,1024),access);
    const task=await kernel.createTask(input("target",bytes),access);await kernel.close();
    const opened=performance.now();kernel=new AgentTaskKernel({ownerId:"bench-owner",directory});await kernel.readTask(task.id);const reopenMs=ms(performance.now()-opened);
    const filename=path.join(directory,task.id+".json"),archiveBytes=(await fs.stat(filename)).size;
    const reads=await measure(()=>kernel.readTask(task.id),20),summary=await measure(()=>kernel.listTaskSummary(),20);
    let dispatched!:()=>void;const started=new Promise<void>(resolve=>{dispatched=resolve;});
    await kernel.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{runtimeFingerprint:"journal-benchmark-runtime",reasoner:async()=>{dispatched();return new Promise<string>(resolve=>{resolveModel=resolve;});}},access);
    await started;
    // Instrument actual compatibility archive I/O only, not logical SQLite
    // bytes or physical disk writes (the OS may buffer/coalesce those).
    fs.rename=(async(from,to)=>{if(to===filename){mirrorWrites++;mirrorBytes+=(await fs.stat(from)).size;}return rename(from,to);}) as typeof fs.rename;
    fs.readFile=(async(file:unknown,...args:unknown[])=>{const result=await Reflect.apply(readFile,fs,[file,...args]);if(file===filename){mirrorReads++;mirrorReadBytes+=Buffer.byteLength(result);}return result;}) as typeof fs.readFile;
    const before=await kernel.readTask(task.id),begin=performance.now();let latest=before;const samples:number[]=[];
    while(latest.usage.activeMs-before.usage.activeMs<5800){await delay(100);const start=performance.now();latest=await kernel.readTask(task.id);samples.push(performance.now()-start);if(performance.now()-begin>10000)throw Error("heartbeat timeout");}
    assert.equal(latest.status,"running");assert.equal(latest.revision,before.revision);assert.equal(latest.usage.modelCalls,1);
    const heartbeat={elapsedMs:ms(performance.now()-begin),chargedMs:latest.usage.activeMs-before.usage.activeMs,mirrorWrites,mirrorBytes,mirrorReads,mirrorReadBytes,readP95Ms:ms(samples.sort((a,b)=>a-b)[Math.ceil(samples.length*.95)-1]!)};
    fs.rename=rename;fs.readFile=readFile;
    await kernel.stop(task.id,latest.revision,false,access);resolveModel?.(JSON.stringify({kind:"reply",content:"Synthetic reply"}));
    await kernel.close();kernel=new AgentTaskKernel({ownerId:"bench-owner",directory});const recovered=await kernel.readTask(task.id);
    assert.equal(recovered.status,"paused");assert.equal(recovered.usage.modelCalls,1);assert.ok(recovered.usage.activeMs>=latest.usage.activeMs);
    return {history,archiveBytes,reopenMs,reads,summary,heartbeat};
  }finally{fs.rename=rename;fs.readFile=readFile;resolveModel?.(JSON.stringify({kind:"reply",content:"Synthetic reply"}));await kernel.close();await fs.rm(directory,{recursive:true,force:true});}
}

for(const [history,bytes] of [[0,4096],[24,256*1024],[100,768*1024]] as const)console.log(JSON.stringify(await scenario(history,bytes)));
