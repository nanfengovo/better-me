import { createHash } from "node:crypto";
import {
 BmuiAuthorStream, BMUI_CATALOG_VERSION, BMUI_GRAMMAR_VERSION,
 type BmuiStaticPreviewFields, type BmuiAuthorUpdate,
} from "@better-me/agent-contracts";

export type BmuiAuthorMode={
 source:"model-presentation";
 /** Caller attests the existing Host privacy gate approved a source-free reply. */
 sourceFree:true;
 grammarVersion:typeof BMUI_GRAMMAR_VERSION;
 catalogVersion:typeof BMUI_CATALOG_VERSION;
};
export type BmuiAuthorRevocation=Extract<BmuiStaticPreviewFields["reason"],"stream_budget"|"superseded"|"lease_invalid"|"model_finished"|"task_finished"|"final_mismatch"|"provider_error">;
type Scope=Pick<BmuiStaticPreviewFields,"turnRevision"|"attemptId"|"responseId"|"surfaceId"|"grammarVersion"|"catalogVersion">;
type CurrentUnit=Pick<BmuiStaticPreviewFields,"unitId"|"unitRevision"|"status"|"projectionDigest">;
const MAX_WIRE_CHARS=256_000;
const MAX_PUBLISHED_UPDATES=128;

/** A Host-issued, lease-scoped, append-only *static* author adapter. Only the
 * dedicated provider presentation callback may call observe; generic text,
 * user/tool wire, thought, and existing ReplyDocument JSON never enter it.
 * Caller must await each fragment (no unbounded asynchronous queue).
 * No pending/final source, JS, or projection is written to durable task state. */
export class BmuiAuthorAttempt {
 private readonly parser:BmuiAuthorStream;
 private readonly hash=createHash("sha256");
 private readonly units=new Map<string,CurrentUnit>();
 private seenChars=0;
 private updates=0;
 private busy=false;
 private closed=false;
 private finalized=false;

 constructor(
  readonly session:string,
  private readonly scope:Scope,
  private readonly current:()=>boolean,
  private readonly validLease:()=>Promise<boolean>,
  private readonly publish:(update:BmuiStaticPreviewFields)=>void,
  private readonly invalidate:(reason:BmuiAuthorRevocation)=>void,
 ){
  this.parser=new BmuiAuthorStream({source:"model-presentation",grammarVersion:scope.grammarVersion,catalogVersion:scope.catalogVersion,responseId:scope.responseId,surfaceId:scope.surfaceId});
 }

 private async allowed():Promise<boolean>{
  if(this.closed||this.finalized||!this.current())return false;
  let valid=false;
  try{valid=await this.validLease();}catch{/* No preview on a failed lease lookup. */}
  if(!this.current()||this.closed||this.finalized)return false;
  if(!valid)this.invalidate("lease_invalid");
  return valid;
 }

 async observe(delta:string):Promise<boolean>{
  if(this.busy||this.closed||this.finalized||!delta)return false;
  if(this.seenChars+delta.length>MAX_WIRE_CHARS){this.invalidate("stream_budget");return false;}
  this.busy=true;
  try{
   if(!await this.allowed())return false;
   // UTF-16LE binds exact JS code units even when a model splits an astral
   // character's surrogate pair across two provider chunks.
   this.hash.update(delta,"utf16le");
   this.seenChars+=delta.length;
   return this.apply(this.parser.push(delta));
  }finally{this.busy=false;}
 }

 /** Compare the dedicated provider *final author wire* against the exact
  * transient stream. A match is a lexical receipt only, never task commit.
  * The task terminal path still retracts it until a durable manifest adapter
  * independently verifies and accepts the same artifact in future work. */
 async finish(finalWire:string):Promise<boolean>{
  if(this.busy||this.closed||this.finalized)return false;
  this.busy=true;
  try{
   if(!await this.allowed())return false;
   if(finalWire.length!==this.seenChars||finalWire.length>MAX_WIRE_CHARS||
     this.hash.digest("hex")!==createHash("sha256").update(finalWire,"utf16le").digest("hex")){
    this.invalidate("final_mismatch");return false;
   }
   if(!this.apply(this.parser.finish()))return false;
   this.finalized=true;
   if(!this.units.size||[...this.units.values()].some(unit=>unit.status!=="sealed")){
    this.invalidate("final_mismatch");return false;
   }
   return true;
  }finally{this.busy=false;}
 }

 owns(update:Pick<BmuiStaticPreviewFields,"attemptId"|"responseId"|"surfaceId"|"turnRevision">):boolean{
  return !this.closed&&update.attemptId===this.scope.attemptId&&update.responseId===this.scope.responseId&&
    update.surfaceId===this.scope.surfaceId&&update.turnRevision===this.scope.turnRevision;
 }
 private apply(updates:BmuiAuthorUpdate[]):boolean{
  if(this.closed||!this.current())return false;
  if(updates.some(update=>update.kind==="stream_error")||this.updates+updates.length>MAX_PUBLISHED_UPDATES){
   this.invalidate("stream_budget");return false;
  }
  for(const update of updates){
   if(this.closed||!this.current())return false;
   this.updates++;
   const digest=update.projection?createHash("sha256").update(JSON.stringify(update.projection)).digest("hex"):undefined;
   const unit={unitId:update.unitId,unitRevision:update.revision,status:update.status,projectionDigest:digest};
   this.units.set(update.unitId,unit);
   this.publish({...this.scope,...unit,...(update.projection?{projection:update.projection}:{}),...(update.reason?{reason:update.reason}:{})});
  }
  return !this.closed;
 }

 /** Hub owns revocation and scrubs the prior projections from ring replay.
  * Always higher revision for the same unit, never reusing another attempt. */
 revoke(reason:BmuiAuthorRevocation):BmuiStaticPreviewFields[]{
  if(this.closed)return [];
  this.closed=true;this.parser.abort();
  const updates=[...this.units.values()].filter(unit=>unit.status!=="degraded").map(unit=>({
   ...this.scope,unitId:unit.unitId,unitRevision:unit.unitRevision+1,status:"revoked" as const,reason,
  }));
  this.units.clear();
  return updates;
 }
}
