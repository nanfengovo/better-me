import {createHash} from "node:crypto";
import {z} from "zod";
import {rawReplyDocumentBlocksSafe,ReplyDocumentBlocksSchema,ReplyDocumentOrderSchema,type ReplyUiBlock,type ReplyDocumentOrder} from "@better-me/agent-contracts";
import {normalizeReplyDocumentDraft,validateReplyDocumentCandidate,ReplyDocumentValidationError} from "./reply-document-acceptance.js";
import {checkOrderedWire,preparePartialReplyDocument,partialPresentationStatus} from "./ordered-reply.js";

/** Internal, Host-owned checkpoint. A model only gets the rejected
 * slots; it cannot supply/replace this receipt. Digest detects stale/cross-turn
 * reuse and corruption, not authentication of arbitrary untrusted checkpoints. */
export type ReplyBlockRepairScope={taskId:string;turn:number;generation:number;sourceFingerprint:string;ownerId?:string};
type RepairSlot={index:number;code:string;feedback:string};
type RepairWire={kind:"reply";content:string;blocks:ReplyUiBlock[];documentOrder?:ReplyDocumentOrder};
export type ReplyBlockRepairReceipt={protocolVersion?:2;scope:ReplyBlockRepairScope;id:string;frozen:{content:string;blockCount:number;documentOrder?:ReplyDocumentOrder;accepted:{index:number;block:ReplyUiBlock}[];rejected:RepairSlot[]};partial:RepairWire};
const digest=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const record=(value:unknown):value is Record<string,unknown>=>Boolean(value&&typeof value==="object"&&!Array.isArray(value));
const declarativeKinds=["comparison","chart","timeline","calculator","composition","simulation"] as const;
type DeclarativeKind=(typeof declarativeKinds)[number];
const declarativeKind=(block:unknown):DeclarativeKind|undefined=>record(block)&&
  declarativeKinds.includes(block.kind as DeclarativeKind)?block.kind as DeclarativeKind:undefined;
export const ReplyBlockRepairPatchSchema=z.object({repairId:z.string().regex(/^[a-f0-9]{64}$/),replacements:z.array(z.object({index:z.number().int().min(0).max(5),block:z.unknown()}).strict()).min(1).max(6)}).strict();
// This envelope is only for the response of the synchronously dispatched
// same-run author. External/checkpoint patches still require the exact ID.
export const SameRunReplyBlockRepairPatchSchema=ReplyBlockRepairPatchSchema.omit({repairId:true}).strict();
function acceptedBlock(raw:unknown):ReplyUiBlock{
  // First version admits only declarative blocks. Program and text-review
  // outputs carry separate sealing/source identities and must not be moved or
  // accepted by the generic repair path. Existing business routes are excluded.
  if(record(raw)&&(raw.kind==="program"||raw.kind==="textReview")) throw new ReplyDocumentValidationError("repair_requires_specialized_receipt","Use the existing specialized reply path.");
  const singleton=normalizeReplyDocumentDraft({kind:"reply",blocks:[raw]});
  validateReplyDocumentCandidate(singleton);
  return ReplyDocumentBlocksSchema.parse((singleton as {blocks:unknown}).blocks)[0]!;
}
/** Legacy callers retain the sibling requirement and existing checkpoint hash.
 * Version 2 explicitly opts into real, typed failed slots with an owner scope.
 * A fallback status notice or synthetic failed index is not an author candidate. */
export function createReplyBlockRepairReceipt(wire:unknown,scope:ReplyBlockRepairScope,options:{allowZeroAccepted?:boolean}={}):ReplyBlockRepairReceipt|undefined{
  if(!record(wire)||!Array.isArray(wire.blocks)||wire.blocks.some(b=>record(b)&&(b.kind==="program"||b.kind==="textReview")))return;
  const allowZero=options.allowZeroAccepted===true&&Boolean(scope.ownerId?.trim());
  const partial=preparePartialReplyDocument(wire,{allowTextOnly:allowZero});
  if(!partial)return;
  const zero=partial.wire.blocks.length===0;
  if(zero&&(!allowZero||wire.blocks.some(b=>!declarativeKind(b))))return;
  const rejected:RepairSlot[]=[];const accepted:ReplyBlockRepairReceipt["frozen"]["accepted"]=[];
  for(const [index,raw] of wire.blocks.entries()){
    try{accepted.push({index,block:acceptedBlock(raw)});}
    catch(error){if(!(error instanceof ReplyDocumentValidationError))throw error;rejected.push({index,code:error.message.slice(0,120),feedback:error.feedback.slice(0,800)});}
  }
  if((!accepted.length&&!zero)||!rejected.length||JSON.stringify(rejected.map(x=>x.index))!==JSON.stringify(partial.rejected))return;
  const frozen={content:partial.wire.content,blockCount:wire.blocks.length,accepted,rejected,...(wire.documentOrder===undefined?{}:{documentOrder:ReplyDocumentOrderSchema.parse(wire.documentOrder)})};
  const cleanScope=structuredClone(scope);
  const cleanPartial:RepairWire=zero?{kind:"reply",content:partialPresentationStatus(partial.wire.content,0)!,blocks:[]}:structuredClone(partial.wire);
  const checkpoint={scope:cleanScope,frozen,partial:cleanPartial,...(zero?{protocolVersion:2 as const}:{})};
  return structuredClone({...checkpoint,id:digest(checkpoint)});
}
/** Model-facing projection of a fresh, trusted same-run candidate. The caller
 * supplies the already-authorized original request separately; never serialize
 * the receipt, raw candidate, accepted siblings, scope or provider metadata.
 * These budgets are an integration contract, not a model admission mechanism. */
export function planReplyBlockRepair(wire:unknown,scope:ReplyBlockRepairScope):{
  receipt:ReplyBlockRepairReceipt;request:{rejected:(RepairSlot&{kind:DeclarativeKind})[]};
  maxModelCalls:1;maxToolCalls:0;
}|undefined{
  if(!scope.ownerId?.trim()||!record(wire)||!Array.isArray(wire.blocks)||!wire.blocks.every(b=>declarativeKind(b)))return;
  const receipt=createReplyBlockRepairReceipt(wire,scope,{allowZeroAccepted:true});
  if(!receipt)return;
  // Only audited declarative validation paths: schema feedback emits known
  // structural fields and fixed issue classes, semantic checks emit fixed
  // rule descriptions with bounded numeric indices. Never expose diagnostics
  // from the special program-invalid marker or provider transport.
  const allowedCodes=new Set(["invalid_reply_document_blocks","invalid_reply_document_semantics",
    "invalid_simulation_draft","invalid_comparison_cells","requested_surface_invalid_state",
    "requested_surface_relation_failed","requested_surface_relation_unobserved"]);
  if(receipt.frozen.rejected.some(slot=>!allowedCodes.has(slot.code)))return;
  const rejected=receipt.frozen.rejected.map(({index,code,feedback})=>({index,code,feedback,kind:declarativeKind((wire.blocks as unknown[])[index])!}));
  return {receipt,request:{rejected},maxModelCalls:1,maxToolCalls:0};
}
/** Model can replace exactly the rejected indices, nothing else. Reassemble in
 * original positions and run the canonical validator again. Caller MUST run all
 * original request/source semantics and authorization before publishing. A
 * failed patch leaves the original receipt and its validated partial intact. */
type RepairDiagnostic={code:string;feedback:string;index?:number};
function patchSchemaFeedback(issues:readonly z.core.$ZodIssue[],sameRun=false):string{
  const fields=new Set(["repairId","replacements","index","block"]);
  return issues.slice(0,4).map(issue=>{
    const path=issue.path.map(key=>typeof key==="number"?String(key):typeof key==="string"&&fields.has(key)?key:"<field>").join(".")||"patch";
    return path+": "+issue.code+(sameRun?"; return only replacements[{index,block}]; no repairId or extra fields.":"; use only the declared repairId and replacements[{index,block}] fields.");
  }).join("; ").slice(0,800);
}
const validationDiagnostic=(error:ReplyDocumentValidationError,index?:number):RepairDiagnostic=>({
  // Only Host-generated, bounded canonical validation feedback, never raw
  // provider issues, values or arbitrary error messages.
  code:error.code,feedback:error.feedback.slice(0,800),...(index!==undefined?{index}:{})
});
function isBoundRepairReceipt(receipt:ReplyBlockRepairReceipt,scope:ReplyBlockRepairScope):boolean{
  return digest(scope)===digest(receipt.scope)&&
    (receipt.protocolVersion===undefined||receipt.protocolVersion===2)&&
    (receipt.frozen.accepted.length>0||receipt.protocolVersion===2&&Boolean(scope.ownerId?.trim()))&&
    digest({scope:receipt.scope,frozen:receipt.frozen,partial:receipt.partial,...(receipt.protocolVersion===2?{protocolVersion:2}:{})})===receipt.id;
}
type RepairResult={ok:true;wire:RepairWire}|{ok:false;reason:string;partial?:RepairWire;diagnostic?:RepairDiagnostic};
/** Only the checked in-memory synchronous author path uses this helper. The
 * caller owns the dispatch lease, runtime binding and exact current scope.
 * Validate the envelope strictly before stamping the Host's private receipt
 * ID, then run the unchanged canonical external-ID and slot validators. */
export function applySameRunReplyBlockRepair(receipt:ReplyBlockRepairReceipt,scope:ReplyBlockRepairScope,wire:unknown):RepairResult{
  if(!scope.ownerId?.trim()||!isBoundRepairReceipt(receipt,scope))return {ok:false,reason:"stale_repair_receipt"};
  const patch=SameRunReplyBlockRepairPatchSchema.safeParse(wire);
  if(!patch.success)return {ok:false,reason:"invalid_repair_patch",partial:structuredClone(receipt.partial),
    diagnostic:{code:"invalid_repair_patch_schema",feedback:patchSchemaFeedback(patch.error.issues,true)}};
  return applyReplyBlockRepair(receipt,scope,{repairId:receipt.id,...patch.data});
}
export function applyReplyBlockRepair(receipt:ReplyBlockRepairReceipt,scope:ReplyBlockRepairScope,wire:unknown):RepairResult{
  const partial=()=>structuredClone(receipt.partial);
  const fail=(reason:string,diagnostic?:RepairDiagnostic)=>({ok:false as const,reason,partial:partial(),...(diagnostic?{diagnostic}:{})});
  if(!isBoundRepairReceipt(receipt,scope))return {ok:false,reason:"stale_repair_receipt"};
  const patch=ReplyBlockRepairPatchSchema.safeParse(wire);
  if(!patch.success)return fail("invalid_repair_patch",{code:"invalid_repair_patch_schema",feedback:patchSchemaFeedback(patch.error.issues)});
  if(patch.data.repairId!==receipt.id)return fail("invalid_repair_patch",{code:"invalid_repair_identity",feedback:"repairId: use the exact Host-issued repair ID."});
  const expected=new Set(receipt.frozen.rejected.map(x=>x.index));const replacements=patch.data.replacements;
  if(replacements.length!==expected.size||new Set(replacements.map(x=>x.index)).size!==expected.size||replacements.some(x=>!expected.has(x.index)))return fail("invalid_repair_slots",{code:"invalid_repair_slots",feedback:"replacements: replace each rejected index exactly once and no accepted index."});
  if(!rawReplyDocumentBlocksSafe(replacements.map(x=>x.block)))return fail("invalid_repair_blocks",{code:"invalid_repair_blocks",feedback:"replacements: use bounded safe declarative blocks only; no executable or reserved keys."});
  const blocks:ReplyUiBlock[]=new Array(receipt.frozen.blockCount);
  try{
    for(const {index,block} of receipt.frozen.accepted)blocks[index]=structuredClone(block);
    for(const {index,block} of replacements){
      try{blocks[index]=acceptedBlock(block);}
      catch(error){if(!(error instanceof ReplyDocumentValidationError))throw error;return fail("repair_validation_failed",validationDiagnostic(error,index));}
    }
    const merged:RepairWire={kind:"reply",content:receipt.frozen.content,blocks,...(receipt.frozen.documentOrder?{documentOrder:structuredClone(receipt.frozen.documentOrder)}:{})};
    validateReplyDocumentCandidate(merged);checkOrderedWire(merged);
    for(const {index,block} of receipt.frozen.accepted)if(digest(merged.blocks[index])!==digest(block))return fail("changed_accepted_slot");
    return {ok:true,wire:merged};
  }catch(error){if(!(error instanceof ReplyDocumentValidationError))throw error;return fail("repair_validation_failed",validationDiagnostic(error));}
}
