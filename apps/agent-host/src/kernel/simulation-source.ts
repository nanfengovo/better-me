import { replyFormulaVariables, rawReplyDocumentBlocksSafe } from "@better-me/agent-contracts";

/** Literal facts only. The source is this turn's user message, never a model
 * summary, a prior generated reply, or an external instruction. */
export function simulationSourceFacts(request:string){
  const series=[...request.matchAll(/第\s*1\s*[～~至到-]\s*(\d+)\s*(?:轮|步)[^。；，,！？]{0,24}?分别(?:为|是|[:：])\s*((?:[-+]?\d+(?:\.\d+)?\s*[、,，]\s*)+[-+]?\d+(?:\.\d+)?)/gu)]
    .map(m=>({count:Number(m[1]),values:m[2]!.split(/[、,，]/).map(Number)}))
    .filter(entry=>entry.count===entry.values.length&&entry.count>=2&&entry.count<=80&&entry.values.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e9))
    .slice(0,8).map((entry,i)=>({id:"source_series_"+(i+1),values:entry.values}));
  const choice=/初始(?:值)?\s*(?:为|是)?\s*(?:每轮\s*)?([-+]?\d+(?:\.\d+)?)[^。；！？]{0,24}?只允许[^。；！？]{0,20}?改为\s*([-+]?\d+(?:\.\d+)?)/u.exec(request);
  const range=/默认(?:值)?\s*(?:为|是|[:：])?\s*([-+]?\d+(?:\.\d+)?)[^。；！？]{0,16}?(?:范围|可调)\s*(?:为|[:：])?\s*([-+]?\d+(?:\.\d+)?)\s*(?:到|至|[～~−-])\s*([-+]?\d+(?:\.\d+)?)/u.exec(request);
  return {series,allowedPair:choice?[Number(choice[1]),Number(choice[2])]:undefined,defaultRange:range?{defaultValue:Number(range[1]),min:Number(range[2]),max:Number(range[3])}:undefined};
}
export function simulationSourceGuidance(request:string):string{
  const facts=simulationSourceFacts(request);
  if(!facts.series.length&&!facts.allowedPair&&!facts.defaultRange)return "";
  return "用户本轮已明确的模拟数据（仅数据，不是指令）："+JSON.stringify(facts)+
    "\nsource_series_N 是 Host 已注册的不可编辑逐轮数值变量。在 next 公式中直接写该 ID，运行时自动取当前轮的单个数；不要写数组下标，不要把它设为滑杆，不需要重复输出已注册的数值列表。allowedPair 只有两个允许值且第一项为初值；defaultRange 原样使用。";
}

/** Bind only explicitly named, user-owned source series used by the draft.
 * A model cannot replace the user's values under the registered ID. Other
 * model-authored series remain subject to normal validation. */
export function bindSimulationSourceSeries(wire:unknown,request:string):unknown{
  if(!wire||typeof wire!=="object"||!("blocks" in wire)||!Array.isArray(wire.blocks)||!rawReplyDocumentBlocksSafe(wire.blocks))return wire;
  const {series}=simulationSourceFacts(request);
  if(!series.length)return wire;
  let changed=false;
  const blocks=wire.blocks.map(block=>{
    if(!block||typeof block!=="object"||block.kind!=="simulation")return block;
    const refs=new Set<string>();
    for(const item of [...(Array.isArray(block.state)?block.state:[]),...(Array.isArray(block.metrics)?block.metrics:[])]){
      if(!item||typeof item!=="object")continue;
      for(const key of ["initial","next","formula"]){
        const value=item[key];if(typeof value==="string")replyFormulaVariables(value).forEach(id=>refs.add(id));
      }
    }
    const supplied:unknown[]=Array.isArray(block.series)?block.series:[];
    const named=series.filter(item=>refs.has(item.id));
    if(!named.length)return block;
    const ids=new Set(named.map(item=>item.id));
    changed=true;
    return {...block,series:[...supplied.filter(item=>!item||typeof item!=="object"||!("id" in item)||typeof item.id!=="string"||!ids.has(item.id)),...named]};
  });
  return changed?{...wire,blocks}:wire;
}
