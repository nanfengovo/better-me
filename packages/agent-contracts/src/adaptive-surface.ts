import { field } from "./adaptive-field.js";
import { AdaptivePlotSchema } from "./adaptive-plot.js";
import { z } from "zod";

// A model describes a view. A view cannot grant itself a capability. The only
// executable variant is separately probed, committed and mounted in QuickJS.
export const AdaptiveTypeSchema = z.enum(["text", "speech", "draft", "choice", "checklist", "calculator", "goal", "app", "plot"]);
const title = field(140);
const input = z.strictObject({ name:z.string().regex(/^\p{L}[\p{L}\p{M}0-9_]{0,22}$/u), label:title, value:z.number().finite().min(-1e12).max(1e12) });
const calculator = z.strictObject({type:z.literal("calculator"), title,inputs:z.array(input).min(1).max(8),expression:field(260),unit:z.string().max(36).refine(v=>!/[<>\p{Cc}]/u.test(v))});
type Calculator = z.infer<typeof calculator>;

/** Compile only decimal arithmetic. No eval, property access, calls, comments,
 * implicit multiplication or untrusted identifiers reach the guest. */
export function compileAdaptiveExpression(block:Calculator):string|undefined {
  const names = block.inputs.map(item=>item.name);
  if (!names.length || names.length>8 || new Set(names).size!==names.length || block.expression.length>260) return;
  const tokens = block.expression.match(/\p{L}[\p{L}\p{M}0-9_]*|(?:0|[1-9]\d*)(?:\.\d+)?|\S/gu) ?? [];
  const result:string[]=[];
  let operand=true,depth=0;
  for(const token of tokens){
    if(operand){
      if(token==="("){ if(++depth>10)return; }
      else if(token!=="-" || result.at(-1)==="-"){
        const index=names.indexOf(token);
        if(index>=0 && /^\p{L}[\p{L}\p{M}0-9_]*$/u.test(token)){result.push("v"+index); operand=false;continue;}
        if(!/^\d+(?:\.\d+)?$/u.test(token) || Number(token)>1e12)return;
        operand=false;
      }
    }else if(token===")"){if(--depth<0)return;}
    else if(["+","-","*","/"].includes(token))operand=true;
    else return;
    result.push(token);
  }
  if(operand || depth || !names.every((_,i)=>result.includes("v"+i)))return;
  // Probe only the normalized arithmetic tokens. A syntactically valid
  // expression can still divide by zero or cancel all uses of an input.
  function evaluate(values:number[]){
    let index=0;
    function atom():number{
      const token=result[index++]!;
      if(token==="-")return -atom();
      if(token==="("){const value=sum();index++;return value;}
      return token.startsWith("v") ? values[Number(token.slice(1))]! : Number(token);
    }
    function term(){
      let value=atom();
      while(result[index]==="*"||result[index]==="/"){
        value=result[index++]==="*" ? value*atom() : value/atom();
      }
      return value;
    }
    function sum(){
      let value=term();
      while(result[index]==="+"||result[index]==="-"){
        value=result[index++]==="+" ? value+term() : value-term();
      }
      return value;
    }
    return sum();
  }
  const initial=block.inputs.map(i=>i.value);
  if(!Number.isFinite(evaluate(initial)))return;
  const probes=[initial,initial.map((_,i)=>i+2),initial.map((_,i)=>7-i*0.5)];
  if(!names.every((_,index)=>probes.some(values=>{
    const before=evaluate(values);
    const after=evaluate(values.map((x,i)=>i===index?x+1:x));
    return Number.isFinite(before)&&Number.isFinite(after)&&before!==after;
  })))return;
  return result.join(" ");
}
export const AdaptiveBlockSchema = z.discriminatedUnion("type",[
  z.strictObject({type:z.literal("text"),text:field(6000)}),
  z.strictObject({type:z.literal("speech"),text:field(2200),lang:z.string().regex(/^[a-z]{2,3}(?:-[a-zA-Z]{2,4})?$/u)}),
  z.strictObject({type:z.literal("draft"),label:title,hint:field(1000)}),
  z.strictObject({type:z.literal("choice"),question:field(800),options:z.array(field(260)).min(2).max(8),answer:field(260),explanation:field(900)}),
  z.strictObject({type:z.literal("checklist"),title,items:z.array(field(280)).min(1).max(16)}),
  calculator,
  AdaptivePlotSchema,
  z.strictObject({type:z.literal("goal"),title,objective:field(400),next:field(240),target:z.number().int().min(1).max(365)}),
  z.strictObject({type:z.literal("app"),title,source:z.string().trim().min(5).max(8000)}),
]).refine(block=>{
  switch(block.type){
    case "calculator":return !!compileAdaptiveExpression(block);
    case "choice":return block.options.includes(block.answer)&&new Set(block.options).size===block.options.length;
    case "checklist":return new Set(block.items).size===block.items.length;
    default:return true;
  }
});
export type AdaptiveBlock=z.infer<typeof AdaptiveBlockSchema>;
export const AdaptiveBlocksSchema=z.array(AdaptiveBlockSchema).min(1).max(6);

// A visible, user-confirmed request, never an authorization to replay actions.
export function buildAdaptiveRepairPrompt(positions:string,request?:string){
  if(!request)return `请仅补齐上一条回复中未通过校验的第 ${positions} 个交互组件，保留已通过的内容，不要重复已完成的正文，并且不要再次执行任何外部工具或业务操作。如果无法生成可校验的组件，请直接说明限制。`;
  return `请根据下方原问题，只补齐未通过校验的第 ${positions} 个交互组件。保留已通过的部分，不要重复正文，不要再次执行任何外部工具或业务操作。\n\n[UI repair]\n`+
    JSON.stringify({request});
}
