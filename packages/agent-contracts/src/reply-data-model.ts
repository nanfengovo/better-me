import { z } from "zod";
import {
  deriveReplyDonut, evaluateSafeFormula, type CalculatorBlock, type ChartBlock,
  type CompositionBlock, type ReplyBlockInteractionState, type ReplyUiBlock,
} from "./reply-document.js";

const blockIndex = z.number().int().min(0).max(5);
const pointIndex = z.number().int().min(0).max(63);
const nodeId = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/).refine(id => !["__proto__", "constructor", "prototype"].includes(id));

/** References address accepted data, not model-provided copies or expressions. */
export const ReplyDataReferenceSchema = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("chartPoint"),blockIndex,seriesIndex:z.number().int().min(0).max(5),pointIndex,field:z.enum(["value","share"])}).strict(),
  z.object({kind:z.literal("calculatorOutput"),blockIndex,outputIndex:z.number().int().min(0).max(11)}).strict(),
  z.object({kind:z.literal("compositionMetric"),blockIndex,nodeId}).strict(),
  z.object({kind:z.literal("comparisonCell"),blockIndex,rowIndex:pointIndex,columnKey:z.string().min(1).max(48)}).strict(),
]);
export type ReplyDataReference = z.infer<typeof ReplyDataReferenceSchema>;
export type ReplyDataValue =
 | {status:"value";value:number|string;display:string;unit?:string}
 | {status:"missing"|"na"|"invalid";display:string};
export type ReplyDataStateByBlockIndex = Readonly<Record<number, ReplyBlockInteractionState | undefined>>;

export function formatReplyNumber(value: number, precision = 4): string {
  if (!Number.isFinite(value)) return "不可计算";
  if ((Math.abs(value) > 0 && Math.abs(value) < 10 ** -precision) || Math.abs(value) >= 1e12) return value.toExponential(Math.min(precision,4));
  return value.toLocaleString("en-US", { maximumFractionDigits: Math.max(0,Math.min(4,precision)) });
}

function absent(status: "missing"|"na"|"invalid"): ReplyDataValue {
  return {status,display:status==="missing"?"缺失":status==="na"?"不适用":"无法验证"};
}
function numeric(value: number|null, unit?: string, precision = 4): ReplyDataValue {
  if(value===null||!Number.isFinite(value)) return absent("invalid");
  return {status:"value",value,unit,display:formatReplyNumber(value,precision)+(unit??"")};
}

export function resolveReplyInputValues(inputs: CalculatorBlock["inputs"]|undefined, state?: ReplyBlockInteractionState): Record<string, number> {
  return Object.fromEntries((inputs??[]).map(input=>{
    const saved=state?.inputs && Object.hasOwn(state.inputs,input.id) ? state.inputs[input.id] : undefined;
    return [input.id,Math.min(input.max,Math.max(input.min,saved!==undefined && Number.isFinite(saved)?saved:input.defaultValue))];
  }));
}

export function resolveReplyFormula(formula: string, variables: Readonly<Record<string,number>>, unit?: string, precision=4): ReplyDataValue {
  return numeric(evaluateSafeFormula(formula,variables),unit,precision);
}

export function resolveReplyChartPoint(block: ChartBlock, seriesIndex: number, pointIndex: number, field:"value"|"share"="value"): ReplyDataValue {
  const point=block.series[seriesIndex]?.data[pointIndex];
  if(!point)return absent("invalid");
  if(point.value===null)return absent(point.status==="na"?"na":"missing");
  if(field==="value")return numeric(point.value,block.unit);
  const segment=deriveReplyDonut(block);
  if(!segment||seriesIndex!==0)return absent("invalid");
  if(segment.total===0)return absent("na");
  const share=point.value/segment.total*100;
  const resolved=numeric(share,"%",2);
  if(resolved.status==="value"&&segment.partial)return {...resolved,display:resolved.display+"（已知合计）"};
  return resolved;
}
export function resolveReplyCalculatorOutput(block: CalculatorBlock, index:number, state?: ReplyBlockInteractionState): ReplyDataValue {
  const output=block.outputs[index];
  return output ? resolveReplyFormula(output.formula,resolveReplyInputValues(block.inputs,state),output.unit,output.precision??1):absent("invalid");
}
export function resolveReplyCompositionMetric(block: CompositionBlock, id:string,state?:ReplyBlockInteractionState):ReplyDataValue {
  const node=block.nodes.find(node=>node.id===id);
  return node?.kind==="metric"?resolveReplyFormula(node.formula,resolveReplyInputValues(block.inputs,state),node.unit):absent("invalid");
}

export function resolveReplyDataReference(blocks:readonly ReplyUiBlock[],reference:ReplyDataReference,stateByBlockIndex?:ReplyDataStateByBlockIndex):ReplyDataValue {
  const parsed=ReplyDataReferenceSchema.safeParse(reference);
  if(!parsed.success)return absent("invalid");
  const ref=parsed.data;
  const block=blocks[ref.blockIndex];
  const state=stateByBlockIndex?.[ref.blockIndex];
  switch(ref.kind){
    case "chartPoint": return block?.kind==="chart"?resolveReplyChartPoint(block,ref.seriesIndex,ref.pointIndex,ref.field):absent("invalid");
    case "calculatorOutput": return block?.kind==="calculator"?resolveReplyCalculatorOutput(block,ref.outputIndex,state):absent("invalid");
    case "compositionMetric": return block?.kind==="composition"?resolveReplyCompositionMetric(block,ref.nodeId,state):absent("invalid");
    case "comparisonCell": {
      if(block?.kind!=="comparison"||!block.columns.some(column=>column.key===ref.columnKey)||!block.rows[ref.rowIndex])return absent("invalid");
      const values=block.rows[ref.rowIndex]!.values;
      if(!Object.hasOwn(values,ref.columnKey)) return absent("missing");
      const value=values[ref.columnKey]!;
      return typeof value==="number"?numeric(value):{status:"value",value,display:value};
    }
  }
}
