import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveBlockSchema, compileAdaptiveExpression, ChatMessageSchema } from "@better-me/agent-contracts";
const calculator = {type:"calculator" as const,title:"Run time",inputs:[{name:"duration",label:"Hours",value:3},{name:"rate",label:"Pieces / hour",value:30}],expression:"duration * (rate - 2)",unit:"pieces"};
test("arithmetic is a closed grammar with named numeric bindings",()=>{
  assert.equal(compileAdaptiveExpression(calculator),"v0 * ( v1 - 2 )");
  for(const expression of ["0); fetch('file:')","rate ** 3","rate/*xx*/+2","missing", "rate + ", "rate.foo", "rate//duration", "3e999", "rate (duration)", "rate * duration / 0", "duration + rate - rate"]) {
    assert.equal(compileAdaptiveExpression({...calculator,expression}),undefined,expression);
  }
});
test("native and data blocks reject invalid choices, unsafe payloads and hidden effects",()=>{
  for(const item of [{type:"choice",question:"Pick",options:["A","B"],answer:"C",explanation:"Reason"},
    {type:"draft",label:"Message",hint:"<script>run()</script>"},{type:"text",text:"ok",action:"write"},
    {type:"speech",text:"Read me",lang:"javascript:evil"}, {type:"goal",title:"Skip",objective:"Do it",target:0,next:"Next"}])
    assert.equal(AdaptiveBlockSchema.safeParse(item).success,false);
  assert.deepEqual(ChatMessageSchema.parse({role:"assistant",id:"test",content:"",adaptive:[calculator]}).adaptive,[calculator]);
});

import { FreeChatTaskCreateSchema,careerRuntimeBinding } from "@better-me/agent-contracts";
import { parseAdaptiveReply } from "../src/kernel/adaptive-wire.js";
import { adaptiveProtocol } from "../src/kernel/adaptive-reply.js";
const speech={type:"speech",lang:"fr-FR",text:"Où est le musée ?"};
const app={type:"app",title:"Switch",source:'const [x,setX]=useState(false);return <Stack><Text text={x?"On":"Off"}/><Button label="Change" onClick={()=>setX(!x)}/></Stack>;'};
const parse=(blocks:unknown[],privateSource=false)=>parseAdaptiveReply(JSON.stringify({blocks}),"Show me",privateSource,new AbortController().signal);

test("Host probes actual model code and retains ordered independent siblings only",async()=>{
  const {adaptive,rejected,wire}=await parse([speech,{...app,source:"return <Text text='fixed'/>;"},app,calculator]);
  assert.deepEqual(adaptive,[speech,app,calculator]);
  assert.deepEqual(rejected,[1]);
  assert.doesNotMatch(wire.content,/useState|fixed/);
  assert.match(wire.content,/musée.*Switch.*duration/s);
});
test("private context narrows both decoding and execution; forged fields never add authority",async()=>{
  assert.doesNotMatch(JSON.stringify(adaptiveProtocol(true).jsonSchema),/"const":"app"/);
  assert.match(JSON.stringify(adaptiveProtocol(false).jsonSchema),/"const":"app"/);
  assert.deepEqual((await parse([app,calculator],true)).rejected,[0]);
  await assert.rejects(parse([{...app,source:'return <Button label="Transfer" stageDraft="send"/>;'}]));
  await assert.rejects(parse([{type:"draft",label:"Test",hint:"I saved your file."}]));
  const runtimeBinding=careerRuntimeBinding({kind:"model",modelSettings:{provider:"ollama",model:"test",baseUrl:"http://127.0.0.1:11434/v1"}});
  const create = (extra:object) => FreeChatTaskCreateSchema.safeParse({
    kind:"free_chat",workspaceKey:"demo",objective:"Test",consent:true,idempotencyKey:"fixture-a",runtimeBinding,
    conversation:{messages:[{id:"a",role:"assistant",content:"prior",...extra},{role:"user",content:"Test",id:"u",adaptiveUi:true}]},
  }).success;
  assert.equal(create({}),true);
  assert.equal(create({adaptive:[app]}),false);
  assert.equal(create({adaptiveUi:true}),false);
});
test("explicit controls cannot be fulfilled by prose or unrelated suggestions",async()=>{
  const send=(block:unknown)=>parseAdaptiveReply(JSON.stringify({blocks:[block]}),"制作交互式计算器",false,new AbortController().signal);
  assert.equal((await send({type:"text",text:"Use a formula."})).missingInteraction,true);
  assert.equal((await send({type:"checklist",title:"Steps",items:["Start"]})).missingInteraction,true);
  assert.equal((await send(calculator)).missingInteraction,false);
});
test("Unicode operand names bind to positional values and never become code",()=>{
  const block={...calculator,inputs:[{name:"温度",label:"温度",value:10}],expression:"温度 + 5"};
  assert.equal(AdaptiveBlockSchema.safeParse(block).success,true);
  assert.equal(compileAdaptiveExpression(block),"v0 + 5");
  assert.equal(compileAdaptiveExpression({...block,expression:"温度.constructor"}),undefined);
});
test("suppressing previews does not grant résumé attribution",async()=>{
  const output=JSON.stringify({blocks:[{type:"text",text:"Based on your resume, discuss your project."}]});
  await assert.rejects(parseAdaptiveReply(output,"",true,new AbortController().signal,false));
  assert.equal((await parseAdaptiveReply(output,"",true,new AbortController().signal,true)).adaptive.length,1);
});

test("inert quoted labels recover only primitive state names and must still pass a fresh guest probe",async()=>{
  const source='const [length,setLength]=useState(3);\nconst [width,setWidth]=useState(7);\nreturn <Stack><Text text="尺寸 {length} × {width}"/><Button label="增加" onClick={()=>setWidth(width+1)}/></Stack>;';
  const result=await parse([{...app,source}]);
  const compiled=result.adaptive[0];
  assert.ok(compiled?.type==="app");
  assert.match(compiled.source,/text=\{.*length.*width/);
  for(const field of ["{length + width}", "{width.value}", "{unknown}", "{globalThis}", "{width()}", "{width}{unknown}"]){
    await assert.rejects(parse([{...app,source:source.replace("{length} × {width}",field)}]));
  }
  await assert.rejects(parse([{...app,source:source.replace("width+1","width")}]));
});

test("a recovered binding must still fit its slot before publishing or restoring history",async()=>{
  const body='const [x,setX]=useState(0);\nreturn <Stack><Text text="{x}"/><Button label="Next" onClick={()=>setX(x+1)}/></Stack>;';
  const source=body+"/*"+"a".repeat(8000-body.length-4)+"*/";
  assert.ok(AdaptiveBlockSchema.safeParse({...app,source}).success);
  const result=await parse([{...app,source},calculator]);
  assert.deepEqual(result.rejected,[0]);
  assert.deepEqual(result.adaptive,[calculator]);
});
