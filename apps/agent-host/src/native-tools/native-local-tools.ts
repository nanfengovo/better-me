/** Separate native-local lane. No NativeAccountTools credential/slot storage.
 * All selection/daemon leases are ephemeral, authenticated owner scoped. */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import type {RuntimeRegistry} from "../runtime/registry.js";
import {CareerTaskError} from "../tasks/evidence.js";
import {memoryPressure} from "../tasks/local-resource-policy.js";
import {nativeLaunch,NativeOutput,type NativeId} from "./adapters.js";
import {IsolatedNativeProcess,NativeToolError,type NativeProcessRunner} from "./process.js";
import {assertNativeReplySafe,NativeReplyObservation} from "./reply-observation.js";
import {NativeDispatchClock} from "./dispatch-timeline.js";
import {watchRelayText} from "./relay-preview.js";
import type {NativeDispatchTimeline} from "../tasks/provider-observation.js";
import {isLocalRelayFailureCode,createNativeLocalRelayPlan,createNativeLocalRelay,nativeLocalRelayEndpoint,listInstalledLocalOllamaModels,type LocalExecutionProtocol,type LocalLimits,type NativeLocalRelayPlan,type LocalRelayReceipt} from "./local-ollama-relay.js";
import {startEphemeralLocalDaemon,type EphemeralLocalDaemonLease,IsolatedOllamaError} from "./local-ollama-daemon.js";

export type NativeLocalSelection={kind:"native-local";executorId:LocalExecutionProtocol;leaseId:string;model:string};
type AuthLease={session:string;valid:()=>Promise<boolean>};
type PublicLease={id:string;model:string;expiresAt:number};
type InstalledModel={model:string;digest:string};
type StartRequest={model:string;expectedDigest:string;consent:true};
type Status={available:boolean;models:InstalledModel[];lease?:PublicLease};
type LocalDependencies={
 listModels(signal?:AbortSignal):Promise<InstalledModel[]>;
 start:typeof startEphemeralLocalDaemon;
 directRelayFixture?:import("./local-ollama-relay.js").LocalRelayOptions["fixture"];
};
const EXECUTORS:readonly LocalExecutionProtocol[]=["codex","claude-code","opencode","gemini-cli","os-agent"];
function modelName(value:unknown):value is string{return typeof value==="string"&&/^[A-Za-z0-9_.:/-]{1,120}$/.test(value)&&value.includes(":")&&!value.includes("..")&&!value.startsWith("/")&&!value.endsWith(":")&&!/(?:-cloud|:cloud)(?:$|[:/])/i.test(value);}
const digest=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9A-F]{64}$/.test(value);
const publicLease=(value:EphemeralLocalDaemonLease):PublicLease=>({id:value.id,model:value.model,expiresAt:value.expiresAt});
function guard(value:unknown,code:string,status=403):asserts value{if(!value)throw new NativeToolError(code,status);}
function translateError(error:unknown):never{
 if(error instanceof NativeToolError)throw error;
 if(error instanceof CareerTaskError&&isLocalRelayFailureCode(error.code))throw new NativeToolError(error.code,error.status);
 if(error instanceof IsolatedOllamaError)throw new NativeToolError(error.code,error.code==="isolated_ollama_busy"?409:403);
 if(error instanceof Error&&error.name==="AbortError")throw new NativeToolError("cancelled",409);
 throw new NativeToolError("native_local_failed",502);
}
export type LocalNativeDispatch={text:string;finishReason:"stop"|"length";relayReceipt:LocalRelayReceipt;providerSessionObserved:boolean;dispatchId:string;timeline?:NativeDispatchTimeline};
export class NativeLocalTools {
 private readonly runner:NativeProcessRunner;
 private readonly deps:LocalDependencies;
 private current?:{session:string;digest:string;lease:EphemeralLocalDaemonLease;timer:ReturnType<typeof setTimeout>};
 private watchers=new Map<string,{session:string;cancel:()=>Promise<unknown>}>();
 private pending?:{session:string;controller:AbortController;done:Promise<PublicLease>};
 private closed=false;
 private dispatches=new Set<Promise<unknown>>();
 constructor(private readonly options:{ownerId:string;registry:RuntimeRegistry;enabled:boolean;runner?:NativeProcessRunner;fixture?:LocalDependencies}){
  this.runner=options.runner??new IsolatedNativeProcess();
  this.deps=options.fixture??{listModels:listInstalledLocalOllamaModels,start:startEphemeralLocalDaemon};
 }
 private async resources(signal:AbortSignal):Promise<LocalLimits|undefined>{
  if(this.options.fixture)return undefined;
  const pressure=await memoryPressure(signal);
  const available=process.availableMemory?.();
  guard(pressure!=="critical"&&!(typeof available==="number"&&Number.isFinite(available)&&available<512*1024*1024),"native_local_memory_critical",503);
  // Physical RAM ceiling, not an arbitrary warning-state denial. This is a
  // fixed maximum; Ollama must reject overlong context, never truncate/shift.
  const gib=os.totalmem()/1024**3;
  const contextTokens=gib<12?4096:gib<16?8192:gib<24?12288:16384;
  return {contextTokens,outputTokens:Math.min(4096,contextTokens-512),maxActiveMs:180000};
 }
 private async authorize(lease:AuthLease){
  guard(!this.closed&&this.options.enabled,"native_local_unavailable",503);
  guard(lease.session&&await lease.valid(),"native_local_session_invalid",403);
 }
 private managerOwner(lease:AuthLease){return {ownerId:this.options.ownerId,sessionId:lease.session,valid:lease.valid};}
 async status(lease:AuthLease):Promise<Status>{
  await this.authorize(lease);
  try{
   const models=await this.deps.listModels();
   await this.authorize(lease);
   const current=this.current;
   return {available:true,models,...(current?.session===lease.session&&current.lease.expiresAt>Date.now()&&current.lease.isActive?.()!==false?{lease:publicLease(current.lease)}:{})};
  }catch(error){
   if(error instanceof NativeToolError)throw error;
   const current=this.current;
   return {available:false,models:[],...(current?.session===lease.session&&current.lease.expiresAt>Date.now()&&current.lease.isActive?.()!==false?{lease:publicLease(current.lease)}:{})};
  }
 }
 async start(raw:StartRequest,lease:AuthLease):Promise<PublicLease>{
  await this.authorize(lease);
  guard(raw.consent===true&&modelName(raw.model)&&digest(raw.expectedDigest),"native_local_invalid_selection",422);
  guard(!this.pending,"isolated_ollama_busy",409);
  if(this.current){
   if(this.current.lease.expiresAt<=Date.now()||this.current.lease.isActive?.()===false){await this.invalidateSession(this.current.session);}
   else {guard(this.current.session===lease.session&&this.current.lease.model===raw.model,"isolated_ollama_busy",409);guard(this.current.digest===raw.expectedDigest,"native_local_model_changed",409);return publicLease(this.current.lease);}
  }
  const controller=new AbortController(),session=lease.session,model=raw.model,expectedDigest=raw.expectedDigest;
  const done=(async()=>{
   let daemon:EphemeralLocalDaemonLease|undefined;
   try{
    await this.resources(controller.signal);
    const installed=await this.deps.listModels(controller.signal);
    guard(installed.some(item=>item.model===model&&item.digest===expectedDigest),"native_local_model_changed",409);
    await this.authorize(lease);controller.signal.throwIfAborted();
    daemon=await this.deps.start({owner:this.managerOwner(lease),model,expectedDigest,consent:true,signal:controller.signal});
    await this.authorize(lease);controller.signal.throwIfAborted();
    const timer=setTimeout(()=>void this.invalidateSession(session).catch(()=>{}),Math.max(1,daemon.expiresAt-Date.now()));timer.unref();
    this.current={session,digest:expectedDigest,lease:daemon,timer};
    return publicLease(daemon);
   }catch(error){if(daemon)await daemon.close();translateError(error);}
  })();
  const pending={session,controller,done};this.pending=pending;
  try{return await done;}finally{if(this.pending===pending)this.pending=undefined;}
 }
 async stop(lease:AuthLease):Promise<void>{
  await this.authorize(lease);try{await this.invalidateSession(lease.session);}catch(error){translateError(error);}
 }
 async invalidateSession(session:string):Promise<void>{
  const pending=this.pending;
  if(pending?.session===session){pending.controller.abort();await pending.done.catch(()=>undefined);}
  const current=this.current;
  const cancellations:Promise<unknown>[]=[];
  for(const [id,watch] of this.watchers)if(watch.session===session){this.watchers.delete(id);cancellations.push(Promise.resolve().then(watch.cancel).catch(()=>undefined));}
  if(current?.session===session){clearTimeout(current.timer);this.current=undefined;await Promise.all([current.lease.close(),Promise.all(cancellations)]);}
  else await Promise.all(cancellations);
 }
 async assertSelection(selection:NativeLocalSelection,lease:AuthLease):Promise<EphemeralLocalDaemonLease>{
  await this.authorize(lease);
  const active=this.current;
  guard(EXECUTORS.includes(selection.executorId)&&modelName(selection.model)&&active?.session===lease.session&&active.lease.id===selection.leaseId&&active.lease.model===selection.model&&active.lease.expiresAt>Date.now()&&active.lease.isActive?.()!==false,"native_local_binding_changed",409);
  return active.lease;
 }
 async watch(selection:NativeLocalSelection,lease:AuthLease,id:string,cancel:()=>Promise<unknown>):Promise<()=>void>{
  await this.assertSelection(selection,lease);
  const key=`${lease.session}:${id}`;
  if(this.watchers.has(key))return ()=>{};
  const entry={session:lease.session,cancel};this.watchers.set(key,entry);
  return ()=>{if(this.watchers.get(key)===entry)this.watchers.delete(key);};
 }
 dispatch(selection:NativeLocalSelection,lease:AuthLease,prompt:string,signal:AbortSignal,onReplyDelta?: (delta:string)=>void):Promise<LocalNativeDispatch>{
  const run=this.run(selection,lease,prompt,signal,onReplyDelta).catch(error=>{
   if(error instanceof NativeToolError||error instanceof CareerTaskError||error instanceof IsolatedOllamaError||error instanceof Error&&error.name==="AbortError")return translateError(error);
   return translateError(new NativeToolError("native_local_admission_failed",502));
  });
  this.dispatches.add(run);void run.finally(()=>this.dispatches.delete(run)).catch(()=>{});return run;
 }
 private async run(selection:NativeLocalSelection,lease:AuthLease,prompt:string,signal:AbortSignal,onReplyDelta?: (delta:string)=>void):Promise<LocalNativeDispatch>{
  signal.throwIfAborted();
  const active=await this.assertSelection(selection,lease);
  guard(typeof prompt==="string"&&prompt.trim()&&Buffer.byteLength(prompt)<=48*1024,"native_local_prompt_limit",413);
  const direct=selection.executorId==="os-agent";
  if(!direct)guard(await this.runner.isolation(),"sandbox_unavailable",503);
  const command=direct?undefined:this.options.registry.get(selection.executorId)?.resolvedCommand;
  if(!direct)guard(command,"native_local_cli_unavailable",503);
  const acquisition=await active.acquire(this.managerOwner(lease),selection.model).catch(translateError);
  const controller=new AbortController();
  const combined=AbortSignal.any([signal,acquisition.signal,controller.signal]);
  let directory:string|undefined,observation:NativeReplyObservation|undefined,plan:NativeLocalRelayPlan|undefined;
  const timeline=new NativeDispatchClock(onReplyDelta?"accepted_fragments":"not_requested");
  const emit=(text:string)=>{timeline.hostReplyReleased();onReplyDelta?.(text);};
  try{
   combined.throwIfAborted();const limits=await this.resources(combined);
   if(selection.executorId==="os-agent"){
    const check=async()=>{combined.throwIfAborted();guard(await this.assertSelection(selection,lease)===active,"native_local_binding_changed",409);combined.throwIfAborted();};
    let answer="";
    if(onReplyDelta)observation=new NativeReplyObservation({check,signal:combined,secrets:[],emit,abort:error=>controller.abort(error)});
    const directRelay=createNativeLocalRelay("os-agent",acquisition.pin,{fixture:this.deps.directRelayFixture,limits});
    await check();
    timeline.start();
    const receipt=await directRelay.dispatch({model:selection.model,stream:true,messages:[{role:"system",content:"Follow the Host output contract exactly. No tools, external evidence or business actions are available."},{role:"user",content:prompt}]},combined,delta=>{answer+=delta;},()=>{
     timeline.observeFrame("provider_stream_started");
     timeline.observeFrame("text_frame");
     observation?.observe(answer);
    });
    timeline.observeFrame("terminal_frame");
    timeline.runnerReturned();
    guard(receipt.providerModelVerified&&receipt.model===acquisition.pin.model&&receipt.digest===acquisition.pin.digest&&receipt.fingerprint===acquisition.pin.fingerprint,"native_local_relay_unverified",502);
    guard(answer.trim(),"native_local_relay_unverified",502);await check();observation?.observe(answer,true);await observation?.flush();
    return {text:answer,finishReason:receipt.finishReason,relayReceipt:receipt,providerSessionObserved:false,dispatchId:randomUUID(),timeline:timeline.snapshot()};
   }
   guard(command,"native_local_cli_unavailable",503);
   directory=await fs.mkdtemp(path.join(os.tmpdir(),"bm-native-local-"));
   plan=createNativeLocalRelayPlan(selection.executorId,acquisition.pin,limits);
   // Synthetic one-run nonce only. No actual credential or account profile.
   const launch=await nativeLaunch(selection.executorId as NativeId,{generation:randomUUID(),mode:"api-key",model:selection.model,apiKey:plan.nonce,endpoint:nativeLocalRelayEndpoint(selection.executorId)},directory);
   if(selection.executorId==="codex"){
    launch.args.splice(launch.args.length-1,0,"--no-subagents","-c","analytics.enabled=false","-c","features.statsig_gates=false","-c","model_providers.betterme.supports_websockets=false");
   }
   if(selection.executorId==="gemini-cli"){
    const settingsPath=launch.environment.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
    guard(settingsPath,"native_local_cli_unavailable",503);
    const settings=JSON.parse(await fs.readFile(settingsPath,"utf8"));
    settings.general={...settings.general,maxAttempts:1,retryFetchErrors:false,plan:{modelRouting:false},enableAutoUpdateNotification:false};
    settings.privacy={usageStatisticsEnabled:false};
    settings.experimental={...settings.experimental,extensionManagement:false,extensionConfig:false,extensionRegistry:false};
    await fs.writeFile(settingsPath,JSON.stringify(settings),{mode:0o600});
   }
   const decoder=new NativeOutput(selection.executorId as NativeId,{allowPartialLength:selection.executorId==="opencode",onAcceptedFrame:progress=>timeline.observeFrame(progress)}),check=async()=>{
    combined.throwIfAborted();guard(await this.assertSelection(selection,lease)===active,"native_local_binding_changed",409);combined.throwIfAborted();
   };
   if(onReplyDelta)observation=new NativeReplyObservation({check,signal:combined,secrets:[plan.nonce],emit,abort:error=>controller.abort(error)});
   await check();
   const runInput={...launch,command,directory,hosts:[],localRelay:plan as NativeLocalRelayPlan,stdin:prompt,signal:combined,timeoutMs:180000,noProgressTimeoutMs:60000,progressVersion:()=>decoder.progressVersion,onOutput:(chunk:string)=>{
    decoder.feed(chunk);observation?.append("",decoder.dispatchStarted);
   }};
   const unwatch=watchRelayText(plan,delta=>{
    timeline.observeFrame("provider_stream_started");
    timeline.observeFrame("text_frame");
    observation?.append(delta,decoder.dispatchStarted);
   });
   try{
    timeline.start();
    await this.runner.run(runInput);
    timeline.runnerReturned();
   }finally{unwatch();}
   const answer=decoder.finish();
   const receipt=plan.receipt;
   guard(receipt?.providerModelVerified&&receipt.model===acquisition.pin.model&&receipt.digest===acquisition.pin.digest&&receipt.fingerprint===acquisition.pin.fingerprint,"native_local_relay_unverified",502);
   assertNativeReplySafe(answer,[plan.nonce]);await check();observation?.observe(answer,true);await observation?.flush();
   return {text:answer,finishReason:receipt.finishReason,relayReceipt:receipt,providerSessionObserved:decoder.providerSessionObserved,dispatchId:randomUUID(),timeline:timeline.snapshot()};
  }catch(error){
   observation?.stop();
   if(combined.aborted&&signal.aborted)return translateError(new NativeToolError("cancelled",409));
   if(observation?.error){
    if(observation.error instanceof NativeToolError)return translateError(observation.error);
    return translateError(new NativeToolError("native_local_progress_observation_failed",502));
   }
   // Only the authenticated relay writes this finite diagnostic. CLI HTTP
   // wrapper errors must not conceal the actual local contract/proof failure.
   if(plan?.failure&&!combined.aborted)return translateError(new NativeToolError(plan.failure.code,plan.failure.status));
   if(error instanceof NativeToolError||error instanceof IsolatedOllamaError||error instanceof CareerTaskError||error instanceof Error&&error.name==="AbortError")return translateError(error);
   return translateError(new NativeToolError(plan?.receipt?"native_local_terminal_failed":plan?"native_local_cli_dispatch_failed":"native_local_prepare_failed",502));
  }
  finally{
   acquisition.release();
   if(directory)await fs.rm(directory,{recursive:true,force:true,maxRetries:3,retryDelay:100}).catch(()=>{
    throw new NativeToolError("native_local_cleanup_failed",502);
   });
  }
 }
 async close(){
  this.closed=true;
  const pending=this.pending;if(pending){pending.controller.abort();await pending.done.catch(()=>undefined);}
  const current=this.current;if(current)await this.invalidateSession(current.session);
  await Promise.allSettled(this.dispatches);
 }
}
