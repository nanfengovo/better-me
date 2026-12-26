import { replyFormulaVariables, rawReplyDocumentBlocksSafe } from "@better-me/agent-contracts";

/** Only a fully specified, unique pair of literal per-step benchmarks with
 * matching units. No domain terms, inferred unit conversion or guessed metric. */
export function simulationSourceBenchmarks(request:string){
  const defaults=[...request.matchAll(/默认\s*(?:运行|模拟)?\s*(\d{1,3})\s*(?:轮|步)后\s*(?:为|达到|得到|是)?\s*([-+]?\d+(?:\.\d+)?)\s*([\p{L}%°]{1,8})(?=[\s。；;，,！？!?.]|$)/gu)];
  const alternatives=[...request.matchAll(/(?:改为|改成)\s*([-+]?\d+(?:\.\d+)?)\s*([\p{L}%°]{1,8}?)\s*(?:每轮|每步|\/轮|\/步)\s*[,，；;]?\s*(\d{1,3})\s*(?:轮|步)后\s*(?:为|达到|得到|是)?\s*([-+]?\d+(?:\.\d+)?)\s*([\p{L}%°]{1,8})(?=[\s。；;，,！？!?.]|$)/gu)];
  if(defaults.length!==1||alternatives.length!==1)return undefined;
  const d=defaults[0]!,a=alternatives[0]!;
  const unit=d[3]!.normalize("NFKC"),inputUnit=a[2]!.normalize("NFKC"),outputUnit=a[5]!.normalize("NFKC");
  if(unit!==inputUnit||unit!==outputUnit)return undefined;
  const defaultStep=Number(d[1]),defaultResult=Number(d[2]),inputValue=Number(a[1]),alternativeStep=Number(a[3]),alternativeResult=Number(a[4]);
  if([defaultStep,alternativeStep].some(n=>!Number.isSafeInteger(n)||n<1||n>80)
    ||[defaultResult,inputValue,alternativeResult].some(n=>!Number.isFinite(n)||Math.abs(n)>1e9))return undefined;
  return {unit,defaultStep,defaultResult,inputValue,alternativeStep,alternativeResult};
}

/** Literal facts only. The source is this turn's user message, never a model
 * summary, a prior generated reply, or an external instruction. */
export function simulationSourceFacts(request:string){
  const series=[...request.matchAll(/第\s*1\s*[～~至到-]\s*(\d+)\s*(?:轮|步)[^。；，,！？]{0,24}?分别(?:为|是|[:：])\s*((?:[-+]?\d+(?:\.\d+)?\s*[、,，]\s*)+[-+]?\d+(?:\.\d+)?)/gu)]
    .map(m=>({count:Number(m[1]),values:m[2]!.split(/[、,，]/).map(Number)}))
    .filter(entry=>entry.count===entry.values.length&&entry.count>=2&&entry.count<=80&&entry.values.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e9))
    .slice(0,8).map((entry,i)=>({id:"source_series_"+(i+1),values:entry.values}));
  const choice=/初始(?:值)?\s*(?:为|是)?\s*(?:每轮\s*)?([-+]?\d+(?:\.\d+)?)[^。；！？]{0,24}?只允许[^。；！？]{0,20}?改为\s*([-+]?\d+(?:\.\d+)?)/u.exec(request);
  const range=/默认(?:值)?\s*(?:[\p{L}_]{1,12})?\s*(?:为|是|[:：])?\s*([-+]?\d+(?:\.\d+)?)[^。；！？]{0,16}?(?:范围|可调)\s*(?:为|[:：])?\s*([-+]?\d+(?:\.\d+)?)\s*(?:到|至|[～~−-])\s*([-+]?\d+(?:\.\d+)?)/u.exec(request);
  // Distinguish a sole explicit starting state from an adjustable input's
  // "initial/default" value. Do not guess a state mapping for multiple states.
  const starts=[...request.matchAll(/(?:^|[，,；;。！？\s])起始(?:状态|值)?\s*(?:为|是|[:：])?\s*([-+]?\d+(?:\.\d+)?)/gu)].map(match=>Number(match[1])).filter(Number.isFinite);
  const benchmarks=simulationSourceBenchmarks(request);
  // A literal capacity plus explicit stop-at-capacity condition, tied to
  // the same unit as the user's complete benchmark pair. No unit conversion
  // and no guess that arbitrary maxima are capacities.
  const capacities=[...request.matchAll(/容量(?:上限)?\s*(?:为|是|[:：])?\s*([0-9]+(?:\.\d+)?)\s*([\p{L}%°]{1,8})(?=[\s，,；;。！？!?]|$)/gu)];
  const capacityValue=capacities.length===1?Number(capacities[0]![1]):undefined;
  const capacity=benchmarks&&capacityValue!==undefined&&Number.isFinite(capacityValue)&&capacityValue<=1e9
    &&capacities[0]![2]!.normalize("NFKC")===benchmarks.unit
    &&/(?:达到|到达)\s*(?:该|此)?容量(?:上限)?(?:时|后|即)?\s*(?:自动)?停止/u.test(request)
    ?{value:capacityValue,unit:benchmarks.unit}:undefined;
  return {series,benchmarks,capacity,...(starts.length===1?{startState:starts[0]}:{}),allowedPair:choice?([Number(choice[1]),Number(choice[2])] satisfies [number,number]):undefined,defaultRange:range?{defaultValue:Number(range[1]),min:Number(range[2]),max:Number(range[3])}:undefined};
}
/** Field-level bindings are data extracted from the current request, not a
 * generated example or an inferred transition formula. Distinguish initial
 * state from default control, and a what-if comparison from a default. */
export function simulationSourceFieldBindings(facts:ReturnType<typeof simulationSourceFacts>):string {
  const rules:string[]=[];
  if(facts.startState!==undefined)rules.push(`若仅有一个状态，state[0].initial="${facts.startState}"（第0帧，不是 inputs 默认参数）`);
  if(facts.defaultRange) {
    const {defaultValue,min,max}=facts.defaultRange;
    rules.push(`同一个 inputs 元素 defaultValue=${defaultValue}, min=${min}, max=${max}；用户后续改参/对照值不是默认值`);
  }
  if(facts.allowedPair) {
    const [initial,alternative]=facts.allowedPair;
    rules.push(`唯一 inputs 元素 defaultValue=${initial}, min=${Math.min(initial,alternative)}, max=${Math.max(initial,alternative)}；只允许 ${initial} 与 ${alternative}`);
  }
  if(facts.benchmarks) {
    const b=facts.benchmarks;
    rules.push(`验收对照：默认运行${b.defaultStep}轮结果${b.defaultResult}${b.unit}；把这一输入改为${b.inputValue}${b.unit}/轮，运行${b.alternativeStep}轮结果${b.alternativeResult}${b.unit}。两种情形都要由声明的公式真实计算`);
  }
  if(facts.capacity)rules.push(`达到容量 ${facts.capacity.value}${facts.capacity.unit} 后停止该状态变化；所有验收轨迹不得超过容量，最大可调输入也必须检查`);
  return rules.join("；");
}

export function simulationSourceGuidance(request:string):string{
  const facts=simulationSourceFacts(request);
  if(!facts.series.length&&!facts.allowedPair&&!facts.defaultRange&&!facts.benchmarks&&facts.startState===undefined)return "";
  const bindings=simulationSourceFieldBindings(facts);
  return "用户本轮已明确的模拟数据（仅数据，不是指令）："+JSON.stringify(facts)
    +(bindings?"\n字段约束："+bindings:"")
    +(facts.series.length?"\nsource_series_N 是 Host 已注册的不可编辑逐轮数值变量。在 next 公式中直接写该 ID，运行时自动取当前轮的单个数；不要写数组下标，不要把它设为滑杆，不需要重复输出已注册的数值列表。":"");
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
