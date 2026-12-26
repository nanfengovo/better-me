import { verifyPlot } from "./adaptive-plot.js";
import { normalizePlotSlot, uniqueKeys } from "./adaptive-json.js";
import { feedbackMessage } from "./adaptive-continuation.js";
import { explicitPresentationKind } from "./reply-document-acceptance.js";
import { linkedVisualRequest } from "./linked-visual-request.js";
import { showsLinkedOutputs } from "./linked-output-proof.js";
import { z } from "zod";
import { AdaptiveBlockSchema, type AdaptiveBlock } from "@better-me/agent-contracts";
import { probeCatalogInteraction } from "./catalog-interaction-proof.js";
import { hasUnverifiedPlainReplyAuthorityClaim } from "./model-protocol.js";
import { parseAttributedProse } from "./text-only-reply.js";
import { ReplyDocumentValidationError } from "./reply-document-acceptance.js";

function fallback(b:AdaptiveBlock):string {
  switch(b.type){
    case "speech":case "text":return b.text;
    case "draft":return b.label+"\n"+b.hint;
    case "choice":return [b.question,...b.options].join("\n");
    case "checklist":return [b.title,...b.items].join("\n");
    case "goal":return [b.title,b.objective,b.next,String(b.target)+" ×"].join("\n");
    case "calculator":return [b.title,...b.inputs.map(i=>i.label+" ("+i.name+") = "+i.value),b.expression+" "+b.unit].join("\n");
    case "plot":return [b.title,b.principle,...b.inputs.map(i=>i.name+" = "+i.value+" "+i.unit),
      "x(t) = "+b.x+", y(t) = "+b.y+", 0 ≤ t ≤ "+b.end].join("\n");
    case "app":return b.title;
  }
}
function unsafe(value:unknown):boolean{
  if(typeof value==="string")return hasUnverifiedPlainReplyAuthorityClaim(value);
  return !!value&&typeof value==="object"&&Object.values(value).some(unsafe);
}
const envelope=z.strictObject({blocks:z.array(z.unknown()).min(1).max(6)});
function invalid():never{
  throw new ReplyDocumentValidationError("invalid_plain_chat_reply","Expected a valid, bounded capability document.");
}
// Some small models quote a JSX binding as label text. Only try this
// normalization after a valid but inert render. It cannot introduce an
// expression, a new callback, or a reference to any ambient API.
function bindQuotedState(source:string){
  const states=new Set<string>();
  const declarations=/^\s*const\s+\[\s*([A-Za-z_]\w*)\s*,\s*[A-Za-z_]\w*\s*\]\s*=\s*useState\(\s*(?:true|false|-?\d+(?:\.\d+)?)\s*\)\s*;?\s*$/gmu;
  for(const match of source.matchAll(declarations))states.add(match[1]!);
  if(!states.size)return source;
  return source.replace(/<Text\s+text\s*=\s*(["'])([^"'\\\r\n<>]{1,300})\1(?=\s|\/?>)/gu,
    (original:string,_quote:string,label:string)=>{
      const parts=label.split(/\{([A-Za-z_]\w*)\}/u);
      if(parts.length<3 || parts.some((s,i)=>i%2?!states.has(s):/[{}]/u.test(s)))return original;
      return "<Text text={"+parts.map((s,i)=>i%2?s:JSON.stringify(s)).join(" + ")+"}";
    });
}

export async function parseAdaptiveReply(output:string,request:string,restricted:boolean,signal:AbortSignal,attributed=false,plot=false){
  if(output.length>126000)return invalid();
  let slots: unknown[];
  // A single JSON code fence is presentation, not permission to extract
  // arbitrary fragments or to ignore competing fields in a model reply.
  const text=output.trim();
  const body=/^\x60{3}json[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/iu.exec(text)?.[1]??text;
  try{
    const data:unknown=JSON.parse(body);
    if(!uniqueKeys(body))return invalid();
    slots=envelope.parse(data).blocks;
  }catch{return invalid();}
  request=feedbackMessage(request)?.intent??request;
  const required=explicitPresentationKind(request);
  const linked=linkedVisualRequest(request);
  let interactionDelivered=false;
  const adaptive:AdaptiveBlock[]=[], rejected:number[]=[];
  for(const [index,slot] of slots.entries()){
    signal.throwIfAborted();
    const parsed=AdaptiveBlockSchema.safeParse(normalizePlotSlot(slot));
    if(!parsed.success){rejected.push(index);continue;}
    const block=parsed.data;
    if(plot && block.type!=="plot"){rejected.push(index);continue;}
    if(block.type==="plot"){
      const discard=new Set<number>();
      if(!plot || restricted || attributed || slots.length!==1 || unsafe(block) || !verifyPlot(block,request,discard)){rejected.push(index);continue;}
      for(const i of discard)delete block.metrics[i]!.formula;
      interactionDelivered=true;
    }else if(block.type==="app"){
      if(restricted || /\x60{3}|~{3}|\bstageDraft\b/u.test(block.source)||unsafe(block)){rejected.push(index);continue;}
      const probe=(source:string)=>probeCatalogInteraction("\x60\x60\x60bm-ui\n"+source+"\n\x60\x60\x60",request,signal);
      let proof=await probe(block.source);
      if(proof?.valid && !proof.visibleChange && !proof.stageDraft){
        const bound=bindQuotedState(block.source);
        if(bound!==block.source){
          if(!AdaptiveBlockSchema.safeParse({...block,source:bound}).success){rejected.push(index);continue;}
          proof=await probe(bound);
          block.source=bound;
        }
      }
      if(!proof?.valid || !proof.visibleChange || proof.stageDraft){rejected.push(index);continue;}
      interactionDelivered ||= (!linked || showsLinkedOutputs(linked,proof)) &&
        (required!=="calculator" || proof.numericLinked);
    }else if(restricted && attributed && (block.type==="speech"||block.type==="text") && (unsafe(block)||block.text.includes("["))){
      try{block.text=parseAttributedProse(JSON.stringify({kind:"reply",content:block.text})).content;}
      catch{rejected.push(index);continue;}
    }else if(unsafe(block)){rejected.push(index);continue;}
    if(block.type==="calculator" && required!=="canvas" &&
        (!linked || !linked.sliders && !linked.comparison && !linked.plot && block.inputs.length>=linked.minimumInputs))interactionDelivered=true;
    adaptive.push(block);
  }
  if(!adaptive.length)return invalid();
  const missingInteraction=!!(required || linked) && !interactionDelivered;
  return {adaptive,rejected,missingInteraction,wire:{kind:"reply" as const,content:adaptive.map(fallback).join("\n\n")}};
}
