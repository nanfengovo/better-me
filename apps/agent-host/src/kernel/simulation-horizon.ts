/** Explicit transition counts only. A state value, an ordinal control
 * threshold and an initial frame do not declare a simulation horizon. */
export type SimulationHorizon={exact?:number;maximum?:number};
export function explicitSimulationHorizon(request:string):SimulationHorizon|undefined {
  const exact=new Set<number>(),maximum=new Set<number>();
  const clauses=request.split(/[。！？；;，,\n]|\.(?=\s|$)/u).map(s=>s.trim()).filter(Boolean);
  const units=String.raw`(?:次(?:迭代|转移)|轮|步|回合|代|迭代)`;
  const count=String.raw`(0|[1-9]\d{0,3})`;
  const zhMax=new RegExp(String.raw`(?:最多|最大|至多|不超过|上限(?:为)?)\s*(?:到|至)?\s*${count}\s*${units}(?=[\s。！？；;，,\n]|$)`,"gu");
  const zhExact=new RegExp(String.raw`(?:总共|合计|共|模拟|运行|演示|进行|持续|推进)\s*(?:到|至)?\s*(?:第)?\s*${count}\s*${units}(?=[\s。！？；;，,\n]|$)|^${count}\s*(?:轮|步|回合|代|次迭代)(?=[\s。！？；;，,\n]|$)`,"gu");
  const enMax=new RegExp(String.raw`\b(?:at most|up to|maximum(?: of)?|no more than)\s+${count}\s+(?:steps?|turns?|rounds?|iterations?|generations?|transitions?)\b`,"giu");
  const enExact=new RegExp(String.raw`\b(?:for|exactly|total(?: of)?)\s+${count}\s+(?:steps?|turns?|rounds?|iterations?|generations?|transitions?)\b`,"giu");
  for(const clause of clauses){
    for(const m of clause.matchAll(zhMax))maximum.add(Number(m[1]));
    for(const m of clause.matchAll(enMax))maximum.add(Number(m[1]));
    // A negated literal duration is not an affirmative delivery count. The
    // maximum grammar above is evaluated separately for explicit bounds.
    if(/(?:不要|不必|无需|禁止|不允许)\s*(?:模拟|运行|演示|进行|持续|推进)|\b(?:do not|don't|never)\b[^.]{0,32}\b(?:run|simulate|play)\b/iu.test(clause))continue;
    for(const m of clause.matchAll(zhExact))exact.add(Number(m[1]??m[2]));
    for(const m of clause.matchAll(enExact))exact.add(Number(m[1]));
  }
  // Multiple inconsistent counts may describe independent scenarios. Do not
  // guess which horizon applies globally, or silently choose a smaller one.
  if(exact.size>1||maximum.size>1)return undefined;
  const e=[...exact][0],m=[...maximum][0];
  if(e!==undefined&&m!==undefined&&e>m)return undefined;
  return e===undefined&&m===undefined?undefined:{exact:e,maximum:m};
}
