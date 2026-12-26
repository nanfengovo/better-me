import type { ReplyUiBlock } from "@better-me/agent-contracts";

// Reviewed vocabulary for constrained runners; new high-budget-only types do not opt in implicitly.
const localBlockKinds=["comparison","chart","timeline","calculator","composition","simulation"] satisfies ReplyUiBlock["kind"][];

/**
 * A grammar for generating JSON, not a schema for accepting it. Small Ollama
 * runners fail to compile the full nested UI union. Bound the outer wire and
 * constrain block kinds; the ordinary strict Host schema, semantic checks,
 * input permissions and provisional render gates still own every inner value.
 */
export const localCanvasWireSchema = {
  type: "object", additionalProperties: false,
  properties: {
    kind: { type: "string", enum: ["reply"] },
    content: { type: "string" },
    blocks: { type: "array", minItems: 1, maxItems: 6, items: {
      type: "object", properties: { kind: { type: "string", enum: localBlockKinds } },
      required: ["kind"], additionalProperties: true,
    } },
    after: { type: "string" },
    documentOrder: { type:"array", items: { type: "object", additionalProperties: true } },
  },
  required: ["kind", "content", "blocks"],
};

const mapKeywords = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"] as const;
const listKeywords = ["allOf", "anyOf", "oneOf", "prefixItems"] as const;
const childKeywords = ["items", "contains", "not", "if", "then", "else", "propertyNames", "additionalProperties",
  "additionalItems", "unevaluatedProperties", "unevaluatedItems", "contentSchema"] as const;
const isObject=(value:unknown):value is Record<string,unknown>=>value!==null && typeof value==="object" && !Array.isArray(value);

/** Ollama's grammar compiler rejects literal 'items:false' in 2020-12 tuples.
 * A prefix tuple of length N followed by no items is equivalently bounded by
 * maxItems<=N. Keep positional schemas and a tighter pre-existing max; never
 * walk data-valued annotations/enum/const, never mutate the Host validator.
 * Only pass this projection to Ollama; other providers have their own dialects.
 */
export function ollamaGrammarSchema(schema:Record<string,unknown>):Record<string,unknown> {
 const out={...schema};
 const visit=(child:unknown):unknown=>isObject(child)?ollamaGrammarSchema(child):child;
 for(const key of mapKeywords) {
   const dict=out[key];
   if (isObject(dict)) out[key]=Object.fromEntries(Object.entries(dict).map(([name,child])=>[name,visit(child)]));
 }
 for(const key of listKeywords) if(Array.isArray(out[key])) out[key]=out[key].map(visit);
 for(const key of childKeywords) if(isObject(out[key])) out[key]=visit(out[key]);
 if (Array.isArray(out.prefixItems) && out.items===false) {
   out.maxItems=Math.min(out.prefixItems.length, typeof out.maxItems==="number"?out.maxItems:out.prefixItems.length);
   delete out.items;
 }
 return out;
}
