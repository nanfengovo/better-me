import assert from "node:assert/strict";
import test from "node:test";
import {buildCompactUiCatalogPrompt} from "@better-me/agent-contracts";
import {careerTaskProtocol} from "../src/kernel/model-protocol.js";
import {PROGRAM_UI_AUTHOR_GUIDANCE} from "../src/kernel/program-reply.js";
import {toJsonSchema} from "@langchain/core/utils/json_schema";

test("compact cloud semantic guidance preserves separate capability, authority and facts while field schema remains authoritative",()=>{
 const previous=process.env.BETTERME_CLOUD_COMPACT_UI_WIRE;delete process.env.BETTERME_CLOUD_COMPACT_UI_WIRE;
 try{for(const program of [false,true]){
  const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program});
  assert.equal(protocol.jsonSchema,undefined); // existing compact schema flag stays opt-in
  for(const required of [/No native tools, external access, installation or record writes/,/untrusted data/,/Plain prose|Ordinary questions deserve plain prose/,/Preserve|preserve uncertainty, responsibility and completion status/,/Missing facts stay unknown/,/optional fiction/,/No raw colors, CSS, JS or URLs in declarative blocks/,/real shape IDs/,/default, extremes and presets/,/group clearing requires user confirmation/,/deterministic literal\/word-count self-check only/,/exact current draft/,/explicit Send/,/never sends by itself/,/drafts local to the browser and task/i,/No per-key model calls/,/private granted evidence\/attachments or investigations/])assert.match(protocol.instructions,required);
  assert.equal(protocol.instructions.includes(PROGRAM_UI_AUTHOR_GUIDANCE),program);
  const schema=JSON.stringify(toJsonSchema(protocol.schema));assert.match(schema,/cornerRadius/);assert.match(schema,/textInsert/);assert.match(schema,/maxLength/);assert.match(schema,/documentOrder/);assert.match(schema,/boundPath/);
  assert.match(protocol.instructions,/When a program is advertised, prefer it if shared calculations/);
  assert.match(protocol.instructions,/Static path uses literal safe SVG d only/);
  assert.ok(protocol.schema.safeParse({kind:"reply",content:"Plain source-free prose"}).success);
  assert.equal(protocol.schema.safeParse({kind:"reply",content:"Do not send",actions:[]}).success,false);
  assert.equal(protocol.schema.safeParse({kind:"reply",content:"x",blocks:[{kind:"composition",root:"r",inputs:[],nodes:[{id:"r",kind:"text",text:"X",untrusted:"forbidden"}]}]}).success,false);
  console.log({program,instructionChars:protocol.instructions.length,instructionBytes:Buffer.byteLength(protocol.instructions),schemaChars:schema.length});
 }}finally{if(previous===undefined)delete process.env.BETTERME_CLOUD_COMPACT_UI_WIRE;else process.env.BETTERME_CLOUD_COMPACT_UI_WIRE=previous;}
});

test("ordinary source-free protocols advertise one real catalog format without widening negotiated author or repair routes",()=>{
 const catalog=buildCompactUiCatalogPrompt("auto");
 for(const program of [false,true]){
  const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program});
  assert.ok(protocol.instructions.includes(catalog),"normal source-free author receives the live registry");
  assert.match(protocol.instructions,/catalog[\s\S]{0,240}content[\s\S]{0,120}omit blocks and documentOrder/i);
  assert.match(protocol.instructions,/choose exactly one/i);
  assert.ok(protocol.schema.safeParse({kind:"reply",content:"```bm-ui\nreturn <Stack><Text text=\"Hello\"/></Stack>;\n```"}).success);
  assert.equal(protocol.schema.safeParse({kind:"reply",content:"hello",actions:[]}).success,false);
 }
 for(const authorProfile of ["program-experiment","program-body-experiment","program-tree-experiment","program-jsx-experiment","program-region-experiment"]){
  const protocol=careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:true,authorProfile});
  assert.ok(!protocol.instructions.includes(catalog),"strict negotiated experiment retains its exact format");
 }
 assert.ok(!careerTaskProtocol("free_chat",undefined,{mode:"reply_block_repair"}).instructions.includes(catalog),"targeted typed repair remains typed");
});
