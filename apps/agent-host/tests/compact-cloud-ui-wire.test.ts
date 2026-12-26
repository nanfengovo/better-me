import assert from "node:assert/strict";
import test from "node:test";
import {toJsonSchema} from "@langchain/core/utils/json_schema";
import {careerTaskProtocol} from "../src/kernel/model-protocol.js";
import {compactCloudUiSchema,expandCompactCloudUiSchema} from "../src/kernel/compact-cloud-ui-wire.js";
test("cloud compact wire expands exactly to original generation schema, preserves canonical validation and is opt-in",()=>{
 const before=process.env.BETTERME_CLOUD_COMPACT_UI_WIRE;
 try{for(const program of [true,false]){
  delete process.env.BETTERME_CLOUD_COMPACT_UI_WIRE;
  const baseline=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program});
  const full=toJsonSchema(baseline.schema);
  process.env.BETTERME_CLOUD_COMPACT_UI_WIRE="1";
  const compact=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program});
  assert.equal(compact.schema,baseline.schema);assert.equal(compact.instructions,baseline.instructions);
  assert.ok(compact.jsonSchema);assert.deepEqual(expandCompactCloudUiSchema(compact.jsonSchema!),full);
  assert.ok(JSON.stringify(compact.jsonSchema).length<JSON.stringify(full).length);
  console.log({program,full:JSON.stringify(full).length,compact:JSON.stringify(compact.jsonSchema).length});
 }}finally{if(before===undefined)delete process.env.BETTERME_CLOUD_COMPACT_UI_WIRE;else process.env.BETTERME_CLOUD_COMPACT_UI_WIRE=before;}
});
test("existing reference scopes fall back without rewriting; annotation data is untouched",()=>{
 const ref={type:"object",properties:{a:{$ref:"#/definitions/x"}},definitions:{x:{type:"string"}}};assert.equal(compactCloudUiSchema(ref),ref);
 const object={type:"object",properties:{x:{type:"string",description:"the same long description with a literal $ref marker which should not be inspected or rewritten",enum:["first","second"]},y:{type:"string",description:"the same long description with a literal $ref marker which should not be inspected or rewritten",enum:["first","second"]}}};assert.deepEqual(expandCompactCloudUiSchema(compactCloudUiSchema(object)),object);
});
