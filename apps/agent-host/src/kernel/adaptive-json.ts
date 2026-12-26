import { validateSafeFormula } from "@better-me/agent-contracts";

// JSON.parse keeps the last spelling of a repeated field. Never preview an
// ambiguous type or body, including duplicate keys with Unicode escapes.
export function uniqueKeys(source:string) {
  const objects: Set<string>[] = [];
  for (const token of source.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/gu)) {
    const part = token[0];
    if (part === "{") objects.push(new Set());
    else if (part === "}") objects.pop();
    else if (part.endsWith(":")) {
      const keys = objects.at(-1);
      const key = JSON.parse(part.slice(0,-1)) as string;
      if (!keys || keys.has(key)) return false;
      keys.add(key);
    }
  }
  return true;
}

// Models sometimes write a coordinate equation in its matching formula
// field. Strip only the field's own left side. The RHS must still pass the
// complete grammar and binding checks. This is not an assignment language.
export function normalizePlotSlot(value:unknown){
  if(!value || typeof value!=="object" || !("type" in value) || value.type!=="plot")return value;
  const block={...value} as Record<string,unknown>;
  if(typeof block.x==="string")block.x=block.x.replace(/^\s*x(?:\(t\))?\s*=\s*/u,"");
  if(typeof block.y==="string")block.y=block.y.replace(/^\s*y(?:\(t\))?\s*=\s*/u,"");
  if(typeof block.end==="string")block.end=block.end.replace(/^\s*(?:t|end)\s*=\s*/u,"");
  // The explanatory shortcut is never required to draw or measure the
  // curve. Discard unsupported notation here, before preview and commit,
  // without relaxing validation for the coordinates or other fields.
  if(Array.isArray(block.inputs) && Array.isArray(block.metrics) && block.inputs.length<=6 && block.metrics.length<=7){
    const names=new Set<string>(["pi"]);
    for(const input of block.inputs)if(typeof input?.name==="string")names.add(input.name);
    block.metrics=block.metrics.map(metric=>{
      if(!metric || typeof metric!=="object" || Array.isArray(metric) || !Object.hasOwn(metric,"formula"))return metric;
      const {formula,...measurement}=metric;
      return typeof formula==="string" && formula.length<=256 && validateSafeFormula(formula,names).ok ? metric : measurement;
    });
  }
  return block;
}
