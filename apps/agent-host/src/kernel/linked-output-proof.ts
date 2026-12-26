import type {InteractiveUiElementNode} from "@better-me/agent-contracts";
import type {LinkedVisualRequest} from "./linked-visual-request.js";

/** Counts are observations of one surface, never author-supplied assertions.
 * A numeric field which drives another control but no result is not linked. */
export type LinkedOutputProof = {
  linkedNumbers:number;
  linkedSliders:number;
  plottedNumbers:number;
  plottedSliders:number;
  comparison:boolean;
};
export const emptyLinkedOutputs=():LinkedOutputProof=>({
  linkedNumbers:0, linkedSliders:0, plottedNumbers:0, plottedSliders:0, comparison:false,
});
export function recordLinkedInput(proof:LinkedOutputProof, slider:boolean, plotted:boolean) {
  proof.linkedNumbers++;
  if(slider)proof.linkedSliders++;
  if(plotted){
    proof.plottedNumbers++;
    if(slider)proof.plottedSliders++;
  }
}
export function showsLinkedOutputs(required:LinkedVisualRequest, proof:LinkedOutputProof) {
  const count=required.plot
    ? required.sliders?proof.plottedSliders:proof.plottedNumbers
    : required.sliders?proof.linkedSliders:proof.linkedNumbers;
  return count>=required.minimumInputs && (!required.comparison||proof.comparison);
}

// Use the same series precedence as InteractiveChart. Do not accept an
// invalid series with a valid but ignored fallback, or a single line point.
export function catalogChart(node:InteractiveUiElementNode){
  if(node.tag!=="Chart")return;
  const {kind,labels,series,data}=node.props;
  const type=kind==="line"?"line":"bar";
  if(!Array.isArray(labels)||labels.length<(type==="line"?2:1))return;
  const values=Array.isArray(series)&&series.length
    ? series.map(item=>item&&typeof item==="object"&&!Array.isArray(item)&&"data" in item?item.data:undefined)
    : [data];
  if(!values.every(row=>Array.isArray(row)&&row.length===labels.length&&row.every(Number.isFinite)))return;
  return {type, values:values.map(row=>JSON.stringify(row))};
}
