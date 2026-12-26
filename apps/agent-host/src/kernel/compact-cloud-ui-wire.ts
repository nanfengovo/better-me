/** Lossless JSON-Schema text projection for a model capability advertisement.
 * Only schema-valued positions are visited. No constraint/refinement is dropped;
 * the actual Host Zod acceptance schema is unchanged. Pre-existing resolution
 * scopes/references are deliberately unsupported, so fallback is the exact wire. */
const maps=["properties","patternProperties","dependentSchemas"] as const;
const lists=["allOf","anyOf","oneOf","prefixItems"] as const;
const singles=["items","contains","not","if","then","else","propertyNames","additionalProperties","additionalItems","unevaluatedProperties","unevaluatedItems","contentSchema"] as const;
const record=(x:unknown):x is Record<string,unknown>=>Boolean(x&&typeof x==="object"&&!Array.isArray(x));
function children(schema:Record<string,unknown>,visit:(child:Record<string,unknown>)=>Record<string,unknown>){
 const result={...schema};
 for(const key of maps){const value=schema[key];if(record(value))result[key]=Object.fromEntries(Object.entries(value).map(([k,v])=>[k,record(v)?visit(v):v]));}
 for(const key of lists){const value=schema[key];if(Array.isArray(value))result[key]=value.map(v=>record(v)?visit(v):v);}
 for(const key of singles){const value=schema[key];if(record(value))result[key]=visit(value);else if(key==="items"&&Array.isArray(value))result[key]=value.map(v=>record(v)?visit(v):v);}
 return result;
}
export function compactCloudUiSchema(schema:Record<string,unknown>):Record<string,unknown>{
 const counts=new Map<string,number>();let unsupported=false;
 function scan(value:Record<string,unknown>,root=false):Record<string,unknown>{
  if(["$ref","$dynamicRef","$recursiveRef","$id","$anchor","$dynamicAnchor","$recursiveAnchor","$defs","definitions"].some(k=>Object.hasOwn(value,k)))unsupported=true;
  if(!root){const key=JSON.stringify(value);if(key.length>=105)counts.set(key,(counts.get(key)??0)+1);}
  return children(value,v=>scan(v));
 }
 scan(schema,true);if(unsupported)return schema;
 const key=typeof schema.$schema==="string"&&schema.$schema.includes("draft-07")?"definitions":"$defs";
 const selected=new Map([...counts].filter(([s,n])=>n>=2&&(n-1)*s.length>n*39+25).map(([s],i)=>[s,"s"+(i+1)]));
 const defs:Record<string,unknown>={};
 function convert(value:Record<string,unknown>,bypassSelf=false):Record<string,unknown>{
  const name=selected.get(JSON.stringify(value));
  if(name&&!bypassSelf){if(!Object.hasOwn(defs,name))defs[name]=convert(value,true);return {$ref:`#/${key}/${name}`};}
  return children(value,v=>convert(v));
 }
 const output={...convert(schema,true),[key]:defs};
 return JSON.stringify(output).length<JSON.stringify(schema).length?output:schema;
}

/** Inverse for the generated subset only. This is an offline semantic
 * equivalence check, not a general-purpose JSON Schema resolver. */
export function expandCompactCloudUiSchema(schema:Record<string,unknown>):Record<string,unknown>{
 const key=record(schema.$defs)?"$defs":record(schema.definitions)?"definitions":undefined;
 if(!key)return schema;const defs=schema[key] as Record<string,unknown>;const { [key]:_unused,...root}=schema;
 const expand=(value:Record<string,unknown>,stack:string[]):Record<string,unknown>=>{
  if(typeof value.$ref==="string"&&Object.keys(value).length===1){const prefix=`#/${key}/`;const name=value.$ref.startsWith(prefix)?value.$ref.slice(prefix.length):"";const target=defs[name];if(!name||stack.includes(name)||!record(target))throw new Error("invalid_compact_schema_ref");return expand(target,[...stack,name]);}
  return children(value,v=>expand(v,stack));
 };
 return expand(root,[]);
}
