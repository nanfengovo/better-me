import { TEXT_REVIEW_PREFIX,TEXT_REVIEW_CONTEXT,TEXT_REVIEW_MARKER } from "./text-review.js";
import { z } from "zod";
import type { CompositionBlock, CompositionNode } from "./reply-document.js";

export const MAX_COMPOSITION_EDITOR_LENGTH=4000;
export const MAX_COMPOSITION_EDITORS=4;
const Id=z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/).refine(id=>!["__proto__","constructor","prototype"].includes(id));
const Label=z.string().trim().min(1).max(64);
const literal=(limit:number)=>z.string().min(1).max(limit).refine(text=>text.trim().length>0);
export const compositionEditorFields={
  label:Label,initial:z.string().max(MAX_COMPOSITION_EDITOR_LENGTH).optional(),
  maxLength:z.number().int().min(1).max(MAX_COMPOSITION_EDITOR_LENGTH).optional(),
  placeholder:z.string().max(240).optional(),rows:z.number().int().min(3).max(12).optional(),
};
export const compositionTextInsertFields={target:Id,label:Label,text:literal(600),separator:z.enum(["none","space","newline"]).optional()};
export const compositionTextResetFields={target:Id.optional(),targets:z.array(Id).min(1).max(MAX_COMPOSITION_EDITORS).optional(),label:Label,mode:z.enum(["empty","initial"]).optional(),resetInputs:z.array(Id).min(1).max(12).optional()};
const CheckBase={id:Id,label:Label};
export const compositionTextCheckFields={target:Id,checks:z.array(z.discriminatedUnion("kind",[
  z.object({...CheckBase,kind:z.literal("contains"),text:literal(120)}).strict(),
  z.object({...CheckBase,kind:z.literal("wordCountMin"),count:z.number().int().min(1).max(1000)}).strict(),
  z.object({...CheckBase,kind:z.literal("wordCountMax"),count:z.number().int().min(1).max(1000)}).strict(),
])).min(1).max(8)};
export const compositionDraftButtonFields={target:Id,label:Label,context:literal(800).optional()};

type Editor=Extract<CompositionNode,{kind:"editor"}>;
type Insert=Extract<CompositionNode,{kind:"textInsert"}>;
type Reset=Extract<CompositionNode,{kind:"textReset"}>;
type Check=Extract<CompositionNode,{kind:"textCheck"}>;
type DraftButton=Extract<CompositionNode,{kind:"draftButton"}>;
export const compositionEditorLimit=(editor:Editor)=>editor.maxLength??MAX_COMPOSITION_EDITOR_LENGTH;
export const hasCompositionTextEditor=(block:CompositionBlock)=>block.nodes.some(node=>node.kind==="editor");
function admittedEditor(block:CompositionBlock,target:string):Editor|undefined{
  return block.nodes.find((node):node is Editor=>node.kind==="editor"&&node.id===target);
}
function validValue(editor:Editor|undefined,value:string):editor is Editor{
  return !!editor&&typeof value==="string"&&value.length<=compositionEditorLimit(editor);
}
function splitsSurrogate(value:string,index:number){
  return index>0&&index<value.length&&/[\uD800-\uDBFF]/u.test(value.charAt(index-1))&&/[\uDC00-\uDFFF]/u.test(value.charAt(index));
}
/** Returns a new local string only. Resolve the admitted node by ID, never
 * trust caller-provided text, target, update formula or continuation payload. */
export function applyCompositionTextInsert(block:CompositionBlock,node:Insert,value:string,selectionStart:number,selectionEnd:number):string|null{
  const admitted=block.nodes.find((item):item is Insert=>item.kind==="textInsert"&&item.id===node.id);if(!admitted)return null;
  const editor=admittedEditor(block,admitted.target);if(!validValue(editor,value))return null;
  if(!Number.isInteger(selectionStart)||!Number.isInteger(selectionEnd)||selectionStart<0||selectionEnd<selectionStart||selectionEnd>value.length||splitsSurrogate(value,selectionStart)||splitsSurrogate(value,selectionEnd))return null;
  const before=value.slice(0,selectionStart),after=value.slice(selectionEnd);
  const separator=admitted.separator==="newline"?"\n":admitted.separator==="space"?" ":"";
  const left=separator&&before&&!/\s$/u.test(before)&&!/^\s/u.test(admitted.text)?separator:"";
  const right=separator&&after&&!/^\s/u.test(after)&&!/\s$/u.test(admitted.text)?separator:"";
  const next=before+left+admitted.text+right+after;
  return next.length<=compositionEditorLimit(editor)?next:null;
}
export function compositionTextResetTargets(node:Reset):string[]{
  if(node.target!==undefined&&node.targets!==undefined)return [];
  return node.target!==undefined?[node.target]:(node.targets??[]).slice();
}
/** Resolve a locally atomic reset proposal using only admitted targets and
 * declared numeric defaults. Caller must explicitly confirm nonempty group
 * drafts before applying it; this never performs I/O or mutates state. */
export function applyCompositionTextResetGroup(block:CompositionBlock,node:Reset):{drafts:Record<string,string>;inputs:Record<string,number>}|null{
  const admitted=block.nodes.find((item):item is Reset=>item.kind==="textReset"&&item.id===node.id);if(!admitted)return null;
  const targets=compositionTextResetTargets(admitted);
  if(!targets.length||targets.length>MAX_COMPOSITION_EDITORS||new Set(targets).size!==targets.length)return null;
  const drafts:Array<[string,string]>=[];
  for(const id of targets){
    const editor=admittedEditor(block,id);if(!editor)return null;
    const value=admitted.mode==="initial"?editor.initial??"":"";
    if(!validValue(editor,value))return null;
    drafts.push([id,value]);
  }
  const resetInputs=admitted.resetInputs??[];
  if(resetInputs.length>12||new Set(resetInputs).size!==resetInputs.length)return null;
  const inputs:Array<[string,number]>=[];
  for(const id of resetInputs){
    const input=block.inputs?.find(candidate=>candidate.id===id);
    if(!input||!Number.isFinite(input.defaultValue)||input.defaultValue<input.min||input.defaultValue>input.max)return null;
    inputs.push([id,input.defaultValue]);
  }
  return {drafts:Object.fromEntries(drafts),inputs:Object.fromEntries(inputs)};
}
/** Legacy single-editor helper. Groups use applyCompositionTextResetGroup. */
export function applyCompositionTextReset(block:CompositionBlock,node:Reset):string|null{
  const result=applyCompositionTextResetGroup(block,node);if(!result)return null;
  const values=Object.values(result.drafts);
  return values.length===1?values[0]!:null;
}
/** Transparent deterministic hints only: literal normalized substring and
 * whitespace-delimited token counts. They are not grammar or competence grades. */
export function evaluateCompositionTextChecks(block:CompositionBlock,node:Check,value:string):{id:string;label:string;passed:boolean}[]|null{
  const admitted=block.nodes.find((item):item is Check=>item.kind==="textCheck"&&item.id===node.id);if(!admitted||!validValue(admittedEditor(block,admitted.target),value))return null;
  const normalize=(input:string)=>input.normalize("NFKC").toLocaleLowerCase("en-US");
  const normalized=normalize(value);const words=value.trim()?value.trim().split(/\s+/u).length:0;
  return admitted.checks.map(check=>({id:check.id,label:check.label,passed:check.kind==="contains"?normalized.includes(normalize(check.text)):check.kind==="wordCountMin"?words>=check.count:words<=check.count}));
}
/** This constructs only a proposed, visible composer draft. It is NOT a
 * send event, permission, or proof of user authorship/consent. The explicit
 * ordinary composer Send is the sole path to the conversation. */
export function buildCompositionDraftPrompt(block:CompositionBlock,node:DraftButton,value:string):string|null{
  const admitted=block.nodes.find((item):item is DraftButton=>item.kind==="draftButton"&&item.id===node.id);if(!admitted||!validValue(admittedEditor(block,admitted.target),value)||!value.trim())return null;
  return TEXT_REVIEW_PREFIX+(admitted.context?TEXT_REVIEW_CONTEXT+admitted.context+"\n":"")+TEXT_REVIEW_MARKER+value;
}
