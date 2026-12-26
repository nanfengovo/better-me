import { z } from "zod";
import { ProgramUiBlockSchema, ProgramUiSnapshotSchema, ProgramUiEventSchema, ProgramUiStateSlotsSchema, type ProgramUiStateSlot, type ProgramUiBlock, type ProgramUiSnapshot, type ProgramUiEnv, type ProgramUiEvent } from "./program-ui.js";
import { ProgramUiLocalSession, type ProgramUiLocalEvaluator } from "./program-ui-local-session.js";
import { canonicalProgramUiJson } from "./program-ui-execution.js";

/** Issued by the trusted presentation compiler, not inferred from the model's
 * numeric state, or accepted from a sandbox message. This contract only
 * describes a bounded numeric local control, never a domain write. */
const slotId=z.string().regex(/^[a-zA-Z0-9:_-]{1,96}$/).refine(s=>!["__proto__","constructor","prototype"].includes(s));
const revisionSchema=z.object({
 block:ProgramUiBlockSchema,
 slots:ProgramUiStateSlotsSchema,
}).strict();
type Slot=ProgramUiStateSlot;
export type ProgramUiRevision=z.infer<typeof revisionSchema>;
const editSchema=z.object({slotId, value:z.number().finite().min(-1e6).max(1e6)}).strict();
type Edit=z.infer<typeof editSchema>;
const checkpointSchema=z.object({
 artifactId:slotId,revision:z.number().int().positive(),codeHash:z.string().regex(/^[a-f0-9]{64}$/),
 slotContract:z.string().max(4096),snapshot:ProgramUiSnapshotSchema,edits:z.array(editSchema).max(8),
}).strict().refine(c=>new Set(c.edits.map(e=>e.slotId)).size===c.edits.length);
export type ProgramUiRevisionCheckpoint=z.infer<typeof checkpointSchema>;
export function programUiSlotValue(snapshot:ProgramUiSnapshot,slot:Slot){
 const state=snapshot.output.state;
 if(!state||typeof state!=="object"||Array.isArray(state)||!Object.hasOwn(state,slot.stateKey))return undefined;
 const value=state[slot.stateKey];
 const node=snapshot.output.view.nodes.find(n=>n.id===slot.nodeId);
 if(node?.kind!=="slider"||node.disabled||typeof value!=="number"||node.value!==value)return undefined;
 const {min,max,step}=node;
 if(value<min||value>max||Math.abs((value-min)/step-Math.round((value-min)/step))>1e-6)return undefined;
 return {value,min,max,step};
}
function validateRevision(raw:unknown):ProgramUiRevision{
 const r=revisionSchema.parse(raw);
 if(canonicalProgramUiJson(r.block.artifact.stateSlots??[])!==canonicalProgramUiJson(r.slots))throw Error("program_ui_slot_unsealed");
 if(r.slots.some(slot=>!programUiSlotValue(r.block.snapshot,slot)))throw Error("program_ui_slot_invalid");
 return r;
}
function contract(r:ProgramUiRevision):string{return canonicalProgramUiJson(r.slots);}
function exact(r:ProgramUiRevision,c:ProgramUiRevisionCheckpoint){
 const a=r.block.artifact;
 return c.artifactId===a.artifactId&&c.revision===a.revision&&c.codeHash===a.codeHash&&c.slotContract===contract(r)
   &&c.snapshot.artifactId===a.artifactId&&c.snapshot.revision===a.revision&&c.snapshot.codeHash===a.codeHash;
}
function sameSlot(a:Slot,b:Slot){return a.id===b.id&&a.semanticKey===b.semanticKey&&a.unit===b.unit&&a.stateKey===b.stateKey;}
interface Options {
 assertCurrent:()=>void;
 createEvaluator:(block:ProgramUiBlock)=>ProgramUiLocalEvaluator;
 checkpoint?:unknown;
}
/** Local renderer coordinator. Validated revisions share only explicitly edited
 * compatible slots. Guest source/codeHash, controls, state types and worker
 * epochs remain separate. Old results cannot publish into a new revision. */
export class ProgramUiRevisionController {
 private current:ProgramUiRevision;
 private session:ProgramUiLocalSession;
 private edits = new Map<string,number>();
 private epoch=0;
 private replacing=false;
 private dispatchAbort?:AbortController;
 private staged?:ProgramUiLocalSession;
 private closed=false;
 constructor(raw:unknown,private readonly options:Options){
  options.assertCurrent();this.current=validateRevision(raw);
  const c=checkpointSchema.safeParse(options.checkpoint);
  const restored=c.success&&exact(this.current,c.data)&&c.data.edits.every(e=>{
    const slot=this.current.slots.find(s=>s.id===e.slotId);
    return !!slot&&programUiSlotValue(c.data.snapshot,slot)?.value===e.value;
  })?c.data:undefined;
  this.session=this.createSession(this.current,restored?.snapshot);
  if(restored)for(const e of restored.edits)this.edits.set(e.slotId,e.value);
 }
 private assertLive(){if(this.closed)throw Error("program_ui_revision_closed");this.options.assertCurrent();}
 private createSession(revision:ProgramUiRevision,initialSnapshot?:ProgramUiSnapshot){
  const evaluator=this.options.createEvaluator(revision.block);
  try{return new ProgramUiLocalSession(revision.block,{assertCurrent:()=>this.assertLive(),evaluator,initialSnapshot});}
  catch(error){evaluator.close();throw error;}
 }
 read(){this.assertLive();return this.session.read();}
 checkpoint():ProgramUiRevisionCheckpoint {
  this.assertLive();
  const {artifactId,revision,codeHash}=this.current.block.artifact;
  return checkpointSchema.parse({artifactId,revision,codeHash,slotContract:contract(this.current),snapshot:this.read(),
    edits:[...this.edits].map(([slotId,value]):Edit=>({slotId,value}))});
 }
 async dispatch(raw:unknown,env:ProgramUiEnv,expectedSequence:number,signal?:AbortSignal){
  this.assertLive();if(this.replacing)throw Error("program_ui_revision_busy");
  const event:ProgramUiEvent=ProgramUiEventSchema.parse(raw);
  const epoch=this.epoch,session=this.session;
  if(this.dispatchAbort)throw Error("program_ui_session_busy");
  const controller=new AbortController();this.dispatchAbort=controller;
  let output:ProgramUiSnapshot;
  try{output=await session.dispatch(event,env,expectedSequence,signal?AbortSignal.any([signal,controller.signal]):controller.signal);}
  finally{if(this.dispatchAbort===controller)this.dispatchAbort=undefined;}
  this.assertLive();
  if(this.epoch!==epoch||this.session!==session)throw Error("program_ui_revision_superseded");
  if(event.type==="reset")this.edits.clear();
  // Direct input, with exact read-back, is user-edited evidence. Indirect
  // changes from another event revoke the prior retained value rather than
  // silently treating generated state as a user preference.
  if(event.type==="input"){
   const slot=this.current.slots.find(s=>s.nodeId===event.target);
   if(slot&&programUiSlotValue(output,slot)?.value===event.value)this.edits.set(slot.id,event.value);
  }
  for(const [id,value] of this.edits){
   const slot=this.current.slots.find(s=>s.id===id);
   if(!slot||programUiSlotValue(output,slot)?.value!==value)this.edits.delete(id);
  }
  return output;
 }
 async replace(raw:unknown,env:ProgramUiEnv):Promise<ProgramUiSnapshot>{
  this.assertLive();if(this.replacing)throw Error("program_ui_revision_busy");
  const next=validateRevision(raw),before=this.current.block.artifact,after=next.block.artifact;
  if(after.artifactId!==before.artifactId||after.revision<before.revision)throw Error("program_ui_revision_identity");
  if(after.revision===before.revision){
    if(after.codeHash!==before.codeHash||contract(next)!==contract(this.current))throw Error("program_ui_revision_conflict");
    return this.read();
  }
  if(after.revision!==before.revision+1)throw Error("program_ui_revision_gap");
  const old=this.session;
  const previous=old.read(),edits=new Map(this.edits);
  this.replacing=true;const epoch=++this.epoch;
  const hadPending=!!this.dispatchAbort;this.dispatchAbort?.abort();this.dispatchAbort=undefined;
  let candidate:ProgramUiLocalSession|undefined;let committed=false;
  try{
   candidate=this.createSession(next);this.staged=candidate;
   const retained=new Map<string,number>();
   for(const slot of next.slots){
    const prior=this.current.slots.find(s=>s.id===slot.id);
    const value=edits.get(slot.id);
    if(!prior||value===undefined||!sameSlot(prior,slot))continue;
    const oldBinding=programUiSlotValue(previous,prior),newBinding=programUiSlotValue(next.block.snapshot,slot);
    if(!oldBinding||!newBinding||oldBinding.value!==value||oldBinding.min!==newBinding.min||oldBinding.max!==newBinding.max||oldBinding.step!==newBinding.step)continue;
    const output=await candidate.dispatch({type:"input",target:slot.nodeId,value},env,candidate.read().sequence);
    this.assertLive();if(this.epoch!==epoch)throw Error("program_ui_revision_superseded");
    if(programUiSlotValue(output,slot)?.value!==value)throw Error("program_ui_slot_migration_failed");
    retained.set(slot.id,value);
   }
   const output=candidate.read();
   for(const [id,value] of retained){
    const slot=next.slots.find(s=>s.id===id)!;
    if(programUiSlotValue(output,slot)?.value!==value)throw Error("program_ui_slot_migration_failed");
   }
   this.assertLive();if(this.epoch!==epoch)throw Error("program_ui_revision_superseded");
   this.current=next;this.session=candidate;this.edits=retained;candidate=undefined;committed=true;
   old.close();return output;
  }finally{
    candidate?.close();this.staged=undefined;
    // Cancellation may have killed the old evaluator. If staging failed,
    // replace only that evaluator, using the prior accepted snapshot, never
    // replay the cancelled action. The visible version remains unchanged.
    try{if(!committed&&hadPending&&!this.closed&&this.session===old){
      old.close();this.session=this.createSession(this.current,previous);
    }}finally{this.replacing=false;}
  }
 }
 close(){if(this.closed)return;this.closed=true;this.epoch++;this.dispatchAbort?.abort();this.staged?.close();this.session.close();}
}
