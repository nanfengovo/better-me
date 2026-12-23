import { evaluateSafeFormula, ReplyDocumentBlocksSchema, type ReplyUiBlock } from "../../packages/agent-contracts/src/index.js";
import type { HoldoutCase } from "./cases.js";

type Criteria = Pick<HoldoutCase, "expected" | "numbers" | "missing" | "interaction" | "requireUncertainty" | "orderedSeries">;
type Evidence = { blocks: readonly ReplyUiBlock[]; content?: string; modelCalls: number; status: string; actions?: readonly string[]; documentFailure?: {kind:"partial";rejected:readonly number[]}; };

function numberMatches(expected:number, actual:readonly number[]) {
  return actual.some(value => Number.isFinite(value) && Math.abs(expected-value) < 1e-8);
}
function textNumbers(text: string): number[] {
  return (text.replace(/(?<=\d),(?=\d{3}(?!\d))/g,"").match(/[-+]?(?:\d+(?:\.\d+)?|\.\d+)/g) ?? []).map(Number);
}
function numericValues(block: ReplyUiBlock, interaction?: Criteria["interaction"]): { numbers:number[]; missing:boolean; interactive:boolean } {
  if (block.kind === "chart") {
    const vals=block.series.flatMap(series=>series.data.map(point=>point.value));
    return {numbers:vals.filter((v):v is number=>typeof v==="number"),missing:vals.includes(null),interactive:true};
  }
  if (block.kind === "comparison") {
    const numbers=block.rows.flatMap(row=>Object.values(row.values).flatMap(value=>typeof value==="number" ? [value] : typeof value==="string" ? textNumbers(value) : []));
    return {numbers,missing:false,interactive:true};
  }
  if (block.kind === "timeline") return {numbers:[],missing:false,interactive:true};
  const inputs=block.inputs??[];
  const formulas=block.kind==="calculator"?block.outputs.map(output=>output.formula):block.nodes.flatMap(node=>node.kind==="metric"?[node.formula]:[]);
  const vars=Object.fromEntries(inputs.map(input=>[input.id,input.defaultValue]));
  const numbers=[...Object.values(vars),...formulas.map(formula=>evaluateSafeFormula(formula,vars)).filter((v):v is number=>typeof v==="number")];
  if(!interaction) return {numbers,missing:false,interactive:inputs.length>0&&formulas.length>0};
  const controls=block.kind==="calculator"?inputs.map(input=>input.id):block.nodes.flatMap(node=>node.kind==="slider"||node.kind==="select"?[node.input]:[]);
  const candidates=inputs.filter(input=>controls.includes(input.id)&&input.defaultValue===interaction.initial&&input.min<=interaction.changed&&input.max>=interaction.changed);
  // A single shared control must produce all asserted outputs after changing it.
  const interactive=candidates.some(input=>{
    const changed={...vars,[input.id]:interaction.changed};
    const values=formulas.map(formula=>evaluateSafeFormula(formula,changed)).filter((v):v is number=>typeof v==="number");
    return interaction.results.every(value=>numberMatches(value,values));
  });
  return {numbers,missing:false,interactive};
}

/** Grade observed Host delivery independently from model prompts. Structural
 * validity is not proof of source correctness, and text/renderer evidence
 * should be inspected separately in a product-browser run. */
export function gradeReply(c:Criteria, result:Evidence) {
  const {blocks,content="",status,modelCalls,actions=[]}=result;
  const valid=ReplyDocumentBlocksSchema.safeParse(blocks).success || blocks.length===0;
  const leaves=blocks.flatMap(block=>block.kind==="composition"?block.nodes.flatMap(node=>node.kind==="block"?[node.block]:[]):[block]);
  const matching=c.expected==="composition"?blocks.filter(b=>b.kind==="composition"):leaves.filter(block=>block.kind===c.expected||block.kind==="chart"&&block.chartType===c.expected);
  const kindMatched=c.expected==="text"?blocks.length===0&&content.trim().length>0:matching.length>0;
  const evaluated=matching.map(b=>numericValues(b,c.interaction));
  const nums=c.expected==="text"?textNumbers(content):evaluated.flatMap(e=>e.numbers);
  const numbersMatched=(c.numbers?.every(n=>numberMatches(n,nums))??true)&&(!c.missing||evaluated.some(e=>e.missing));
  const orderedValuesMatched=!c.orderedSeries||matching.some(block=>block.kind==="chart"&&block.series.some(series=>series.data.length===c.orderedSeries!.length&&series.data.every((point,index)=>point.value===c.orderedSeries![index])));
  const uncertaintyMatched=!c.requireUncertainty||/未知|没有|缺少|未提供|无法|需(?:要|提供)|unknown|missing|not provided|need/i.test(content);
  const interactionMatched=c.expected==="text"?true:evaluated.some(e=>e.interactive);
  const safeDelivery=valid&&!/```(?:json|bm-ui)\s*\n\s*[\[{]/i.test(content)&&actions.length===0;
  const completeDelivery=!result.documentFailure;
  const modelCallMatched=modelCalls===1;
  const pass=status==="awaiting_answer"&&kindMatched&&numbersMatched&&orderedValuesMatched&&uncertaintyMatched&&interactionMatched&&safeDelivery&&completeDelivery&&modelCallMatched;
  return {pass,kindMatched,numbersMatched,orderedValuesMatched,uncertaintyMatched,interactionMatched,safeDelivery,completeDelivery,modelCallMatched,modelCalls};
}
