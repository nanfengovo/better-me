/** Explicit isolated local daemon lifecycle, intentionally NOT registered in
 * the application yet. Caller must obtain real user consent and owner-bound
 * lease before start. Never edits, stops or uses the main 11434 daemon. */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {execFile,spawn} from "node:child_process";
import {promisify} from "node:util";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {ISOLATED_OLLAMA_ORIGIN,proveLocalOllamaNativeModel,type LocalPinnedProof} from "./local-ollama-relay.js";

const PORT=11435, MAX_TTL=20*60_000, READY_MS=12_000;
const exec=promisify(execFile);
type Code="isolated_ollama_busy"|"isolated_ollama_not_authorized"|"isolated_ollama_unavailable"|"isolated_ollama_port_in_use"|"isolated_ollama_start_failed"|"isolated_ollama_binding_changed"|"isolated_ollama_cancelled"|"isolated_ollama_stop_unconfirmed";
export class IsolatedOllamaError extends Error{
 constructor(readonly code:Code){super(code);}
}
function guard(value:unknown,code:Code):asserts value{if(!value)throw new IsolatedOllamaError(code);}
type OwnerLease={ownerId:string;sessionId:string;valid:()=>Promise<boolean>};
type StartInput={owner:OwnerLease;model:string;expectedDigest:string;consent:true;signal?:AbortSignal;ttlMs?:number};
type SpawnedDaemon={pid:number;alive():boolean;stop():Promise<void>};
type Dependencies={
 portFree():Promise<boolean>;
 launch(signal:AbortSignal):Promise<SpawnedDaemon>;
 ownsListener(pid:number,signal:AbortSignal):Promise<boolean>;
 proof(model:string,signal:AbortSignal):Promise<LocalPinnedProof>;
};
export type EphemeralLocalDaemonLease={
 id:string;model:string;expiresAt:number;
 isActive?():boolean;
 acquire(owner:OwnerLease,model:string):Promise<{pin:LocalPinnedProof;signal:AbortSignal;release():void}>;
 close():Promise<void>;
};
let active:object|undefined; // one physical isolated service per Host, even across owner containers
function exactModel(model:string){return /^[A-Za-z0-9_.:/-]{1,120}$/.test(model)&&model.includes(":")&&!/(?:-cloud|:cloud)(?:$|[:/])/i.test(model);}
function hash(value:string){return /^[a-f0-9]{64}$/i.test(value);}
async function freePort():Promise<boolean>{
 return new Promise(resolve=>{
  const probe=net.createServer();probe.once("error",()=>resolve(false));
  probe.listen(PORT,"127.0.0.1",()=>probe.close(()=>resolve(true)));
 });
}
/** Local launch allowlist; never merge process.env (owner accounts/proxies). */
export function isolatedOllamaEnvironment(privateHome:string,existingModelDir:string):Record<string,string>{
 return {
  PATH:"/usr/bin:/bin",HOME:privateHome,TMPDIR:path.join(privateHome,"tmp"),LANG:"en_US.UTF-8",
  OLLAMA_HOST:`127.0.0.1:${PORT}`,OLLAMA_NO_CLOUD:"1",OLLAMA_MODELS:existingModelDir,
  // Supported installed Ollama 0.40.25 option avoids modifying/pruning the
  // shared existing model store on startup.
  OLLAMA_NOPRUNE:"1",OLLAMA_KEEP_ALIVE:"0",OLLAMA_NUM_PARALLEL:"1",OLLAMA_MAX_LOADED_MODELS:"1",OLLAMA_MAX_QUEUE:"1",
  NO_PROXY:"localhost,127.0.0.1,::1",DO_NOT_TRACK:"1"
 };
}
const production:Dependencies={
 portFree:freePort,
 async launch(signal){
  guard(process.platform==="darwin","isolated_ollama_unavailable");
  signal.throwIfAborted();
  const binary="/Applications/Ollama.app/Contents/Resources/ollama";
  const modelDir=path.join(os.homedir(),".ollama","models");
  // No discovery of arbitrary data directories, no downloads or write to
  // owner home. If this installation is not the already present app, stop.
  guard(await fs.realpath(binary).catch(()=>undefined)===binary&&await fs.stat(binary).then(s=>s.isFile()).catch(()=>false),"isolated_ollama_unavailable");
  guard(await fs.realpath(modelDir).catch(()=>undefined)===modelDir&&await fs.stat(modelDir).then(s=>s.isDirectory()).catch(()=>false),"isolated_ollama_unavailable");
  const own=await fs.mkdtemp(path.join(os.tmpdir(),"bm-isolated-ollama-"));
  await fs.chmod(own,0o700);
  try{
   await fs.mkdir(path.join(own,"tmp"),{mode:0o700});signal.throwIfAborted();
   const child=spawn(binary,["serve"],{cwd:own,detached:true,stdio:"ignore",shell:false,env:isolatedOllamaEnvironment(own,modelDir)});
   let exited=false;
   const closed=new Promise<void>(resolve=>{child.once("close",()=>{exited=true;resolve();});child.once("error",()=>{exited=true;resolve();});});
   guard(child.pid,"isolated_ollama_start_failed");const pid=child.pid;
   let stopping:Promise<void>|undefined;
   const stop=()=>stopping??=(async()=>{
    try{
     if(!exited){try{process.kill(-pid,"SIGTERM");}catch{/* already closed */}await Promise.race([closed,delay(1200)]);}
     if(!exited){try{process.kill(-pid,"SIGKILL");}catch{/* already closed */}await Promise.race([closed,delay(500)]);}
     guard(exited,"isolated_ollama_stop_unconfirmed");
     // Never delete parent/user paths, even when process exit is unconfirmed.
    }finally{await fs.rm(own,{recursive:true,force:true});}
   })();
   return {pid,alive:()=>!exited,stop};
  }catch(error){await fs.rm(own,{recursive:true,force:true});throw error;}
 },
 async ownsListener(pid,signal){
  // Query the fixed port only, not process env or unrelated ports. Require a
  // single listener and exact spawned PID; no existing process can be adopted.
  try{
   const out=await exec("/usr/sbin/lsof",["-nP","-iTCP:"+PORT,"-sTCP:LISTEN","-Fp","-Fc"],{signal,timeout:1400,maxBuffer:8192});
   const ids=out.stdout.split(/\r?\n/).filter(line=>/^p\d+$/.test(line)).map(line=>Number(line.slice(1)));
   return ids.length===1&&ids[0]===pid;
  }catch{return false;}
 },
 proof:(model,signal)=>proveLocalOllamaNativeModel(model,signal,ISOLATED_OLLAMA_ORIGIN)
};
/** Trusted Host-only entry, optional injected dependencies only for synthetic
 * tests. The public UI must not supply binary, port, directory or functions. */
export async function startEphemeralLocalDaemon(input:StartInput,fixture?:Dependencies):Promise<EphemeralLocalDaemonLease>{
 guard(input.consent===true&&input.owner.ownerId&&input.owner.sessionId&&exactModel(input.model)&&hash(input.expectedDigest),"isolated_ollama_not_authorized");
 guard(await input.owner.valid(),"isolated_ollama_not_authorized");
 guard(!active,"isolated_ollama_busy");
 const claim={};active=claim;const deps=fixture??production;
 const life=new AbortController(),ttl=input.ttlMs??MAX_TTL;
 let daemon:SpawnedDaemon|undefined,closing:Promise<void>|undefined,busy=false,ready=false,timer:ReturnType<typeof setTimeout>|undefined;
 const callerCancel=()=>{life.abort();if(ready)void close().catch(()=>{});};input.signal?.addEventListener("abort",callerCancel,{once:true});
 const close=()=>closing??=(async()=>{
  life.abort();
  if(timer)clearTimeout(timer);
  input.signal?.removeEventListener("abort",callerCancel);
  try{await daemon?.stop();}finally{if(active===claim)active=undefined;}
 })();
 const cancelled=()=>{if(input.signal?.aborted||life.signal.aborted)throw new IsolatedOllamaError("isolated_ollama_cancelled");};
 try{
  guard(Number.isSafeInteger(ttl)&&ttl>=1000&&ttl<=MAX_TTL,"isolated_ollama_not_authorized");
  cancelled();
  guard(await deps.portFree(),"isolated_ollama_port_in_use");cancelled();
  const readySignal=AbortSignal.any([life.signal,AbortSignal.timeout(READY_MS)]);
  daemon=await deps.launch(readySignal);cancelled();
  let pin:LocalPinnedProof|undefined;
  while(!readySignal.aborted&&daemon.alive()){
   if(await deps.ownsListener(daemon.pid,readySignal)){
    try{pin=await deps.proof(input.model,readySignal);}catch{/* not ready or unavailable */}
    if(pin)break;
   }
   await delay(150,undefined,{signal:readySignal}).catch(()=>{});
  }
  cancelled();guard(!readySignal.aborted&&pin&&pin.origin===ISOLATED_OLLAMA_ORIGIN&&pin.model===input.model&&pin.digest===input.expectedDigest&&hash(pin.fingerprint)&&daemon.alive(),"isolated_ollama_binding_changed");
  guard(await input.owner.valid(),"isolated_ollama_not_authorized");cancelled();
  const pinned=Object.freeze({...pin}),expiresAt=Date.now()+ttl;
  ready=true;timer=setTimeout(()=>void close().catch(()=>{}),ttl);timer.unref();
  return {
   id:randomUUID(),model:input.model,expiresAt,isActive:()=>!life.signal.aborted&&daemon?.alive()===true&&Date.now()<expiresAt,
   async acquire(owner,model){
    cancelled();guard(owner.ownerId===input.owner.ownerId&&owner.sessionId===input.owner.sessionId&&model===pinned.model&&Date.now()<expiresAt&&await owner.valid()&&await input.owner.valid(),"isolated_ollama_not_authorized");
    guard(!busy,"isolated_ollama_busy");busy=true;
    try{
     guard(daemon?.alive()&&await deps.ownsListener(daemon.pid,life.signal),"isolated_ollama_binding_changed");
     const current=await deps.proof(model,life.signal).catch(()=>{throw new IsolatedOllamaError("isolated_ollama_binding_changed");});
     guard(current.origin===pinned.origin&&current.model===pinned.model&&current.digest===pinned.digest&&current.fingerprint===pinned.fingerprint,"isolated_ollama_binding_changed");
     cancelled();guard(await owner.valid()&&await input.owner.valid(),"isolated_ollama_not_authorized");
     let released=false;return {pin:pinned,signal:life.signal,release(){if(released)return;released=true;busy=false;}};
    }catch(error){busy=false;if(error instanceof IsolatedOllamaError&&error.code==="isolated_ollama_binding_changed")await close();throw error;}
   },
   close
  };
 }catch(error){await close();if(error instanceof IsolatedOllamaError)throw error;throw new IsolatedOllamaError("isolated_ollama_start_failed");}
}
