import { z } from "zod";
import { evaluateSafeFormula, type CompositionBlock, type CompositionNode } from "./reply-document.js";
import { evaluateCompositionTextChecks } from "./reply-composition-text.js";

const Id=z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/).refine(id=>!["__proto__","constructor","prototype"].includes(id));
export const compositionStepperFields={
  children:z.array(Id).min(2).max(8),
  completion:z.array(z.object({child:Id,condition:z.discriminatedUnion("kind",[
    z.object({kind:z.literal("formula"),formula:z.string().trim().min(1).max(256)}).strict(),
    z.object({kind:z.literal("textCheck"),target:Id}).strict(),
  ])}).strict()).min(2).max(8).optional(),
};
export type CompositionStepperProjection={steps:{id:string;title:string;status:"met"|"pending"|"unknown"}[];completed:number;total:number;allBound:boolean};
type Stepper=Extract<CompositionNode,{kind:"stepper"}>;
/** No completion state is stored by the model or navigation. Only admitted
 * numeric input values and locally available editor drafts determine conditions.
 * A missing draft is unknown, rather than an inferred empty or completed draft. */
export function projectCompositionStepper(block:CompositionBlock,node:Stepper,values:Readonly<Record<string,number>>,drafts:Readonly<Record<string,string>>):CompositionStepperProjection|null{
  const admitted=block.nodes.find((item):item is Stepper=>item.kind==="stepper"&&item.id===node.id);
  if(!admitted)return null;
  const steps:CompositionStepperProjection["steps"]=[];
  for(const child of admitted.children){
    const section=block.nodes.find(item=>item.id===child);if(!section?.title)return null;
    const condition=admitted.completion?.find(item=>item.child===child)?.condition;
    let status:"met"|"pending"|"unknown"="unknown";
    if(condition?.kind==="formula"){
      const result=evaluateSafeFormula(condition.formula,values);
      if(result!==0&&result!==1)return null;
      status=result===1?"met":"pending";
    }else if(condition?.kind==="textCheck"){
      const check=block.nodes.find(item=>item.id===condition.target);
      if(check?.kind!=="textCheck")return null;
      if(Object.hasOwn(drafts,check.target)){
        const value=drafts[check.target]!;
        const results=evaluateCompositionTextChecks(block,check,value);
        if(!results)return null;
        // Even an upper-bound-only check cannot claim an empty draft meets a
        // task condition. This is still a literal rule check, not a skill grade.
        status=value.trim()&&results.every(result=>result.passed)?"met":"pending";
      }
    }
    steps.push({id:child,title:section.title,status});
  }
  return {steps,completed:steps.filter(step=>step.status==="met").length,total:steps.length,allBound:steps.every(step=>step.status!=="unknown")};
}
