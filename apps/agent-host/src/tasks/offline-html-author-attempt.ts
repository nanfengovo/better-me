import {
 OfflineHtmlAppDraftSchema, OfflineHtmlPreviewReadIdentitySchema, OfflineHtmlPreviewReadKeySchema, OfflineHtmlPreviewReadResponseSchema,
 type FreeChatTask, type OfflineHtmlPreviewReadIdentity, type OfflineHtmlAppScope, type OfflineHtmlPreviewReadKey, type OfflineHtmlPreviewReadResponse,
} from "@better-me/agent-contracts";
import {admitOfflineHtmlAppForTask,createOfflineHtmlAppPreview} from "../sandbox/offline-html-admission.js";
import {isExplicitSourceFreeReply} from "../kernel/presentation-coverage.js";

const modeToken=Symbol("host-offline-html-author-v1");
export type OfflineHtmlAuthorMode={
 readonly [modeToken]:true; readonly kind:"offline_html_author_v1";
 readonly task:FreeChatTask;readonly localDevOptIn:true;
};
/** Only a dedicated Host presentation adapter may mint this in-process
 * capability. No request or model wire can recreate the symbol. The hub still
 * checks independent local server configuration, owner/turn and live lease. */
export function createOfflineHtmlAuthorMode(task:FreeChatTask,options:{
 localDevOptIn:boolean;runtimeCapability:"dedicated-static-preview";
}):OfflineHtmlAuthorMode|undefined{
 if(options.localDevOptIn!==true||options.runtimeCapability!=="dedicated-static-preview"
    ||task.kind!=="free_chat"||task.status!=="running"||!task.rootScopeKey||!isExplicitSourceFreeReply(task))return;
 return {[modeToken]:true,kind:"offline_html_author_v1",task:structuredClone(task),localDevOptIn:true};
}
export function isOfflineHtmlAuthorMode(mode:OfflineHtmlAuthorMode|undefined):mode is OfflineHtmlAuthorMode{
 return mode?.[modeToken]===true&&mode.kind==="offline_html_author_v1"&&mode.localDevOptIn===true;
}
const TTL_MS=30_000;
const MAX_AUTHOR_WIRE_BYTES=96*1024;
/** One bounded draft per current attempt, even on malformed input. All source
 * is temporary stack data only; this object stores only the public projection.
 * Never put its draft or private sealed block in the journal or SSE. */
export class OfflineHtmlAuthorAttempt{
 private used=false;
 private closed=false;
 private projection?:OfflineHtmlPreviewReadResponse;
 private timer?:ReturnType<typeof setTimeout>;
 constructor(
  readonly session:string,
  private readonly task:FreeChatTask,
  private readonly attemptId:string,
  private readonly isCurrent:()=>boolean,
  private readonly validLease:()=>Promise<boolean>,
  private readonly now:()=>number=Date.now,
  private readonly onReady?:(identity:OfflineHtmlPreviewReadIdentity)=>void,
  private readonly onRevoked?:()=>void,
 ){}
 private assertCurrent=()=>{
  if(this.closed||!this.isCurrent())throw Error("offline_html_attempt_invalid");
 };
 private async allowed():Promise<boolean>{
  if(this.closed||!this.isCurrent())return false;
  let authorized=false;try{authorized=await this.validLease();}catch{/* fail closed */}
  if(!authorized){this.revoke();return false;}
  return !this.closed&&this.isCurrent();
 }
 async admit(wire:unknown):Promise<boolean>{
  if(this.used||this.closed||!this.isCurrent())return false;
  this.used=true; // consume before awaiting: no concurrent or blind retry
  if(!await this.allowed())return false;
  // Dedicated complete provider wire only. Bound before JSON.parse so even
  // an invalid envelope cannot allocate an unbounded source draft here.
  if(typeof wire!=="string"||wire.length>MAX_AUTHOR_WIRE_BYTES||Buffer.byteLength(wire,"utf8")>MAX_AUTHOR_WIRE_BYTES){this.revoke();return false;}
  let raw:unknown;try{raw=JSON.parse(wire);}catch{this.revoke();return false;}
  const draft=OfflineHtmlAppDraftSchema.safeParse(raw);
  if(!draft.success){this.revoke();return false;}
  try{
   const task=this.task;
   const scope:OfflineHtmlAppScope={artifactId:"offline-app:"+task.id+":"+task.turn+":0",ownerId:task.ownerId,
     taskId:task.id,turn:task.turn,revision:task.revision,attemptId:this.attemptId};
   const sealed=admitOfflineHtmlAppForTask(draft.data,task,{
    localDevOptIn:true,attemptId:this.attemptId,blockIndex:0,assertCurrent:this.assertCurrent,
   });
   // Exact lease read again after bounded synchronous static verification;
   // once this method returns no reference to private source is retained.
   if(!await this.allowed())return false;
   const block=createOfflineHtmlAppPreview(sealed,{expectedScope:scope,assertCurrent:this.assertCurrent});
   const expiresAt=this.now()+TTL_MS;
   const authority=OfflineHtmlPreviewReadIdentitySchema.parse({...scope,codeHash:block.artifact.codeHash,
     previewHash:block.artifact.previewHash,sourceFree:true,scopeKey:task.rootScopeKey,expiresAt});
   const projection=OfflineHtmlPreviewReadResponseSchema.parse({authority,block});
   if(!await this.allowed())return false;
   this.projection=projection;
   this.timer=setTimeout(()=>this.revoke(),Math.max(0,expiresAt-this.now()));this.timer.unref();
   if(this.now()>=expiresAt){this.revoke();return false;}
   this.onReady?.(structuredClone(authority));
   return true;
  }catch{this.revoke();return false;}
 }
 async read(rawKey:OfflineHtmlPreviewReadKey,session:string):Promise<OfflineHtmlPreviewReadResponse|undefined>{
  if(session!==this.session)return;
  const projection=this.projection;
  if(!projection||!await this.allowed()||projection!==this.projection)return;
  return this.snapshot(rawKey,session);
 }
 /** Synchronous final publication fence, usable only AFTER both async leases
  * have been checked. Never call this as a replacement for read(). */
 snapshot(rawKey:OfflineHtmlPreviewReadKey,session:string):OfflineHtmlPreviewReadResponse|undefined{
  if(session!==this.session||this.closed||!this.isCurrent())return;
  const key=OfflineHtmlPreviewReadKeySchema.safeParse(rawKey);
  const projection=this.projection;
  if(!key.success||!projection)return;
  const id=projection.authority;
  if(this.now()>=id.expiresAt){this.revoke();return;}
  if(id.taskId!==key.data.taskId||id.turn!==key.data.turn||id.revision!==key.data.revision)return;
  if(key.data.attemptId!==undefined&&[
   id.attemptId!==key.data.attemptId,id.artifactId!==key.data.artifactId,id.codeHash!==key.data.codeHash,id.previewHash!==key.data.previewHash,
  ].some(Boolean))return;
  return structuredClone(projection);
 }
 /** Metadata projection is synchronous and cannot itself publish events. */
 ownsIdentity(identity:OfflineHtmlPreviewReadIdentity,session:string):boolean{
  const id=this.projection?.authority;
  return Boolean(session===this.session&&!this.closed&&this.isCurrent()&&id&&this.now()<id.expiresAt&&
    id.attemptId===identity.attemptId&&id.artifactId===identity.artifactId&&id.codeHash===identity.codeHash&&id.previewHash===identity.previewHash&&
    id.revision===identity.revision&&id.turn===identity.turn&&id.taskId===identity.taskId&&id.scopeKey===identity.scopeKey&&id.ownerId===identity.ownerId&&id.expiresAt===identity.expiresAt);
 }
 revoke():void{
  const hadProjection=Boolean(this.projection);
  this.closed=true;this.projection=undefined;if(this.timer)clearTimeout(this.timer);this.timer=undefined;
  if(hadProjection)this.onRevoked?.();
 }
}
