import assert from "node:assert/strict";
import test from "node:test";
import {startEphemeralLocalDaemon,isolatedOllamaEnvironment} from "../src/native-tools/local-ollama-daemon.js";
import {ISOLATED_OLLAMA_ORIGIN} from "../src/native-tools/local-ollama-relay.js";
const model="gemma4:e2b-it-qat",digest="a".repeat(64),fingerprint="b".repeat(64),owner={ownerId:"fixture-owner",sessionId:"fixture-session",valid:async()=>true};
const input={owner,model,expectedDigest:digest,consent:true as const};
function fixture(){
 let launches=0,stops=0,portFree=true,alive=true,pidMatches=true,proofDigest=digest,proofFingerprint=fingerprint;
 const deps={
  portFree:async()=>portFree,
  launch:async(_signal:AbortSignal)=>{launches++;return {pid:12345,alive:()=>alive,stop:async()=>{stops++;alive=false;}};},
  ownsListener:async(pid:number)=>pid===12345&&pidMatches,
  proof:async(requested:string)=>({model:requested,digest:proofDigest,fingerprint:proofFingerprint,origin:ISOLATED_OLLAMA_ORIGIN} as const)
 };
 return {deps,launches:()=>launches,stops:()=>stops,portBusy:()=>{portFree=false;},wrongPid:()=>{pidMatches=false;},digestChanged:()=>{proofDigest="c".repeat(64);},proofChanged:()=>{proofFingerprint="d".repeat(64);}};
}
test("explicit owner lease, isolated port only, serial acquisitions and bounded cleanup",async()=>{
 const f=fixture(),lease=await startEphemeralLocalDaemon(input,f.deps);
 try{
  assert.equal(f.launches(),1);assert.equal(lease.model,model);
  await assert.rejects(startEphemeralLocalDaemon(input,fixture().deps),/isolated_ollama_busy/);
  await assert.rejects(lease.acquire({...owner,ownerId:"other"},model),/isolated_ollama_not_authorized/);
  await assert.rejects(lease.acquire(owner,"other:latest"),/isolated_ollama_not_authorized/);
  const run=await lease.acquire(owner,model);assert.equal(run.pin.origin,ISOLATED_OLLAMA_ORIGIN);assert.equal(run.pin.digest,digest);
  await assert.rejects(lease.acquire(owner,model),/isolated_ollama_busy/);
  run.release();run.release();
  const active=await lease.acquire(owner,model);await lease.close();assert.ok(active.signal.aborted);
  await lease.close();assert.equal(f.stops(),1);
 }finally{await lease.close();}
});
test("no adoption of occupied port or unproved model digest",async()=>{
 const occupied=fixture();occupied.portBusy();
 await assert.rejects(startEphemeralLocalDaemon(input,occupied.deps),/isolated_ollama_port_in_use/);assert.equal(occupied.launches(),0);assert.equal(occupied.stops(),0);
 const changed=fixture();changed.digestChanged();
 await assert.rejects(startEphemeralLocalDaemon(input,changed.deps),/isolated_ollama_binding_changed/);assert.equal(changed.launches(),1);assert.equal(changed.stops(),1);
});
test("listener PID or fingerprint drift closes our lease before use",async()=>{
 for(const failure of ["wrongPid","proofChanged"] as const){
  const f=fixture(),lease=await startEphemeralLocalDaemon(input,f.deps);
  f[failure]();
  await assert.rejects(lease.acquire(owner,model),/isolated_ollama_binding_changed/);assert.equal(f.stops(),1);
  await lease.close();assert.equal(f.stops(),1);
 }
});
test("unapproved, cloud alias and cancelled start never launch",async()=>{
 const f=fixture();
 await assert.rejects(startEphemeralLocalDaemon({...input,consent:false} as unknown as typeof input,f.deps),/isolated_ollama_not_authorized/);
 await assert.rejects(startEphemeralLocalDaemon({...input,model:"gemma4:31b-cloud"},f.deps),/isolated_ollama_not_authorized/);
 await assert.rejects(startEphemeralLocalDaemon({...input,owner:{...owner,valid:async()=>false}},f.deps),/isolated_ollama_not_authorized/);
 const abort=new AbortController();abort.abort();await assert.rejects(startEphemeralLocalDaemon({...input,signal:abort.signal},f.deps),/isolated_ollama_cancelled/);assert.equal(f.launches(),0);
});
test("cancellation while child launch is pending never leaks process or releases reservation prematurely",async()=>{
 const f=fixture();let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});const original=f.deps.launch;
 f.deps.launch=async signal=>{const child=await original(signal);await gate;return child;};
 const abort=new AbortController(),pending=startEphemeralLocalDaemon({...input,signal:abort.signal},f.deps);
 while(!f.launches())await new Promise(r=>setTimeout(r,1));abort.abort();
 await assert.rejects(startEphemeralLocalDaemon(input,fixture().deps),/isolated_ollama_busy/);release();
 await assert.rejects(pending,/isolated_ollama_cancelled/);assert.equal(f.stops(),1);
 const next=fixture(),lease=await startEphemeralLocalDaemon(input,next.deps);await lease.close();assert.equal(next.stops(),1);
});

test("isolated launch environment uses fixed port, cloud-disabled mode and no pruning or ambient credentials",()=>{
 const env=isolatedOllamaEnvironment("/fixture/private","/fixture/existing/models");
 assert.equal(env.OLLAMA_HOST,"127.0.0.1:11435");assert.equal(env.OLLAMA_NO_CLOUD,"1");assert.equal(env.OLLAMA_NOPRUNE,"1");assert.equal(env.HOME,"/fixture/private");assert.equal(env.OLLAMA_MODELS,"/fixture/existing/models");
 assert.ok(!Object.keys(env).some(key=>/KEY|TOKEN|PASSWORD|^HTTP_PROXY$|^HTTPS_PROXY$/.test(key)));
});
