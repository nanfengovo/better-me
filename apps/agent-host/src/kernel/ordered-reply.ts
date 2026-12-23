import {
  rawReplyDocumentBlocksSafe, ReplyDocumentOrderSchema, ReplyDocumentBlocksSchema, validateReplyDocumentOrder,
  type ReplyDocumentOrder, type ReplyUiBlock,
} from "@better-me/agent-contracts";
import { normalizeReplyDocumentDraft, validateReplyDocumentCandidate, ReplyDocumentValidationError } from "./reply-document-acceptance.js";

function isRecord(x:unknown):x is Record<string,unknown> { return x!==null && typeof x==="object" && !Array.isArray(x); }

export {stripTrailingPresentationFragment} from "@better-me/agent-contracts";

export function checkOrderedWire(wire:unknown):void {
  if (!isRecord(wire)||wire.documentOrder===undefined) return;
  const order=ReplyDocumentOrderSchema.safeParse(wire.documentOrder);
  const blocks=ReplyDocumentBlocksSchema.safeParse(wire.blocks??[]);
  const issue=order.success && blocks.success ? validateReplyDocumentOrder(order.data,blocks.data) : "invalid document order";
  if (issue) throw new ReplyDocumentValidationError("invalid_reply_document_order","documentOrder: "+issue+". Use each block index exactly once and only declared data references.");
}

/** Partial only for action-free, bounded display replies; never allow a failed artifact to
 * grant authorization, rerun any action, or become a business receipt. The caller scopes this lane. */
export function preparePartialReplyDocument(wire:unknown, options:{allowTextOnly?:boolean}={}):{wire:{kind:"reply";content:string;blocks:ReplyUiBlock[];documentOrder?:ReplyDocumentOrder};rejected:number[]}|undefined {
  if(!isRecord(wire)||wire.kind!=="reply"||typeof wire.content!=="string"||!wire.content.trim()||
     Object.keys(wire).some(k=>!["kind","content","blocks","documentOrder"].includes(k))||
     !Array.isArray(wire.blocks)||wire.blocks.length<(options.allowTextOnly?1:2)||!rawReplyDocumentBlocksSafe(wire.blocks)) return;
  const accepted:ReplyUiBlock[]=[],rejected:number[]=[],remap=new Map<number,number>();
  for(const [i,raw] of wire.blocks.entries()) {
    try {
      const one=normalizeReplyDocumentDraft({kind:"reply",blocks:[raw]});
      validateReplyDocumentCandidate(one);
      const parsed=ReplyDocumentBlocksSchema.parse((one as {blocks:unknown}).blocks)[0]!;
      remap.set(i,accepted.length); accepted.push(parsed);
    }catch(error){ if(!(error instanceof ReplyDocumentValidationError)) throw error; rejected.push(i); }
  }
  if(!rejected.length)return;
  if(!accepted.length && (!options.allowTextOnly || wire.content.trim().length<8 ||
     /(?:^\s*[[{]|`{3}|~{3}|^\s*<|"(?:blocks|kind|documentOrder)"\s*:)/m.test(wire.content)))return;
  let order:ReplyDocumentOrder|undefined;
  if(wire.documentOrder!==undefined){
    const orig=ReplyDocumentOrderSchema.safeParse(wire.documentOrder);
    if(!orig.success)return;
    const blockCount=wire.blocks.length;
    const indices=orig.data.filter(part=>part.kind==="block").map(part=>part.index);
    if(indices.length!==wire.blocks.length||new Set(indices).size!==indices.length||indices.some(i=>i>=blockCount))return;
    order=[];
    for(const part of orig.data) {
      if(part.kind==="text")order.push(part);
      else{
        const original=part.kind==="block"?part.index:part.ref.blockIndex;
        if(original>=indices.length)return;
        const index=remap.get(original);
        if(index!==undefined)order.push(part.kind==="block"?{...part,index}:{...part,ref:{...part.ref,blockIndex:index}});
      }
    }
    if(validateReplyDocumentOrder(order,accepted))return;
  }
  return {wire:{kind:"reply",content:wire.content,blocks:accepted,...(order?.length?{documentOrder:order}:{})},rejected};
}
