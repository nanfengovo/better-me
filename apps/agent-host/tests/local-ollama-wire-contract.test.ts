import assert from "node:assert/strict";
import { test } from "node:test";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import * as nativeWire from "../src/kernel/local-canvas-wire.js";
import { reserveLocalCanvasHeadroom } from "../src/kernel/local-canvas-budget.js";
import { LocalChatAnalysisSchema, careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { sendOllamaBudgetedChat } from "../src/tasks/local-chat-runtime.js";

test("native 400 is classified without propagating raw provider text, oversized bodies or a retry",async t=>{
 const marker="DO_NOT_LOG_SYNTHETIC_PRIVATE_MARKER";
 const cases:[unknown,string][]=[
  [{error:"the input length (7000 tokens) exceeds the context length (4096)"},"local_chat_context_limit"],
  [{error:"invalid format: unsupported JSON schema at "+marker},"local_chat_format_rejected"],
  [{error:"field 'format': JSON schema conversion failed:\nJSON schema error at "+marker+": false schema is not supported"},"local_chat_format_rejected"],
  [{error:"this model does not support thinking: "+marker},"local_chat_thinking_unsupported"],
  [{error:"invalid option: num_predict "+marker},"local_chat_option_rejected"],
  [{error:"a novel condition: "+marker},"model_provider_400"],
  [{error:"invalid format: "+marker.repeat(2000)},"model_provider_400"],
  [{error:{detail:marker}},"model_provider_400"],
 ];
 let nextEnvelope=0;
 const mock=t.mock.method(globalThis,"fetch",async()=>Response.json(cases[nextEnvelope++]![0],{status:400}));
 for(const [,expected] of cases){
  await assert.rejects(sendOllamaBudgetedChat({origin:"http://localhost",model:"fake",temperature:0,window:4096,reply:512,think:false,messages:[],schema:{},signal:AbortSignal.timeout(2000)}),
   error=>error instanceof Error && error.message===expected&&!JSON.stringify(error).includes(marker));
 }
 assert.equal(mock.mock.callCount(),cases.length);
});

test("4K native open surface wire stays compact; complete host and larger-window validations stay strict",()=>{
 const protocol=(nativeWindow:number,presentation="canvas")=>careerTaskProtocol("free_chat",undefined,{mode:"local_free_chat_budget",retry:false,plainReply:true,presentation,nativeWindow,replyTokens:768});
 const small=protocol(4096),large=protocol(8192);
 const grammar=(p:ReturnType<typeof protocol>)=>JSON.stringify(p.jsonSchema??toJsonSchema(p.schema));
 assert.ok(Buffer.byteLength(grammar(small))<=3500,"small model should not compile the full presentation union");
 assert.doesNotMatch(grammar(small),/"program"/,"new execution models must not silently enter the reviewed compact profile");
 assert.ok(Buffer.byteLength(grammar(large))>10000);
 for (const p of [small,large]) {
  assert.equal(p.schema.safeParse({kind:"reply",content:"hello",blocks:[{kind:"composition",root:"lost",nodes:[]}]}).success,false);
  assert.equal(p.schema.safeParse({kind:"reply",content:"hello",blocks:[{kind:"execute",script:"example"}]}).success,false);
 }
 // Explicit small-model specialized grammars remain supported.
 assert.match(grammar(protocol(4096,"simulation")), /"steps"/);
});

test("Ollama tuple adaptation preserves per-position rules, width, schemas nested in maps and the unchanged Host original",()=>{
 const transform=nativeWire.ollamaGrammarSchema;
 const tuple={type:"array",prefixItems:[{type:"number",minimum:0},{type:"number",minimum:1}],items:false,minItems:2,maxItems:2};
 const marker={...tuple,description:"annotation, not a schema"};
 const source={type:"object",properties:{items:tuple,short:{...tuple,maxItems:1},inferred:{type:"array",prefixItems:[{type:"number"}],items:false}},examples:[marker],additionalProperties:false};
 const actual=transform(source) as typeof source;
 assert.equal("items" in actual.properties.items,false);
 assert.equal(actual.properties.items.maxItems,2);
 assert.equal(actual.properties.short.maxItems,1);
 assert.deepEqual(actual.properties.items.prefixItems,tuple.prefixItems);
 assert.deepEqual(actual.examples,[marker]);
 assert.deepEqual(actual.properties.inferred,{type:"array",prefixItems:[{type:"number"}],maxItems:1});
 assert.equal(source.properties.items.items,false);
 assert.equal(actual.additionalProperties,false);
});

// Opt-in vendor check is entirely offline: '--version' exits at argument parsing,
// after the supplied compiler processes the grammar; no listener/model/prompt.
test("installed Ollama converts all dispatched presentation grammars at 4K and 8K offline",{skip:process.env.BETTERME_OLLAMA_OFFLINE_GRAMMAR!=="1"},async()=>{
 const {execFileSync}=await import("node:child_process");
 const compiler=process.env.OLLAMA_LLAMA_SERVER??"/Applications/Ollama.app/Contents/Resources/llama-server";
 for (const nativeWindow of [4096,8192]) {
  for (const presentation of ["canvas","composition","simulation","bar","line","donut","comparison","timeline","calculator"]) {
   const p=careerTaskProtocol("free_chat",undefined,{mode:"local_free_chat_budget",retry:false,plainReply:true,presentation,nativeWindow,replyTokens:768});
   const schema=nativeWire.ollamaGrammarSchema(p.jsonSchema??toJsonSchema(p.schema));
   execFileSync(compiler,["--json-schema",JSON.stringify(schema),"--version"],{timeout:4500,stdio:"pipe"});
  }
 }
});

test("native canvas extra headroom shrinks before dropping input; plain, small, unknown and non-direct lanes cannot inherit it",()=>{
 const base={windowTokens:4096,inputLimit:3072,estimatedInputTokens:343,replyTokens:768,foldedReplies:0,fits:true};
 const short=reserveLocalCanvasHeadroom(base,"canvas",590);
 assert.equal(short.replyTokens,2048);assert.equal(short.estimatedInputTokens,590);
 const tight=reserveLocalCanvasHeadroom(base,"composition",2950);
 assert.equal(tight.replyTokens,890);assert.equal(tight.inputLimit,2950);assert.equal(tight.foldedReplies,0);
 assert.equal(tight.inputLimit+tight.replyTokens+256,4096);
 for(const [kind,estimate] of [["canvas",undefined],["bar",590],[undefined,590],["canvas",NaN]] as const)
  assert.strictEqual(reserveLocalCanvasHeadroom(base,kind,estimate),base);
 const small={...base,windowTokens:2048};assert.strictEqual(reserveLocalCanvasHeadroom(small,"canvas",590),small);
 const contract={mode:"local_free_chat_budget",plainReply:true,directNative:true,presentation:"canvas",retry:false,nativeWindow:4096,replyTokens:2048};
 assert.equal(LocalChatAnalysisSchema.safeParse(contract).success,true);
 for(const patch of [{presentation:"comparison"},{directNative:undefined},{assess:true},{readingIds:["E1"]},{nativeWindow:2048},{replyTokens:2049}])
  assert.equal(LocalChatAnalysisSchema.safeParse({...contract,...patch}).success,false);
});
