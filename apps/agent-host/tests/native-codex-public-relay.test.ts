import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import {createCodexRelayPlan,codexRelayHandler,publicCodexRequest,inspectCodexFrame,publicCodexError} from "../src/native-tools/codex-public-relay.js";
const model="fixture-model",effort="medium",key="fixture-owner-key";
const message={id:"msg_internal",type:"message",role:"user",content:[{type:"input_text",text:"synthetic"}]};
const body={model,stream:true,store:false,input:[{type:"additional_tools",id:"internal",role:"developer",tools:[{type:"namespace"}]},message],reasoning:{effort,context:"all_turns"},client_metadata:{internal:"test"},tools:[{type:"function"}],prompt_cache_key:"internal-id",text:{verbosity:"low"}};
test("public relay reconstructs only supported message and public request fields",()=>{
 assert.deepEqual(publicCodexRequest(body,model,effort),{model,stream:true,store:false,input:[{role:"user",content:message.content}],reasoning:{effort,context:"all_turns"},max_output_tokens:8192,text:{verbosity:"low"}});
 assert.throws(()=>publicCodexRequest({...body,model:"other"},model,effort));
 assert.throws(()=>publicCodexRequest({...body,input:[{type:"function_call_output",output:"unsafe"}]},model,effort));
 assert.throws(()=>publicCodexRequest({...body,input:[{...message,role:"assistant"}]},model,effort));
 assert.throws(()=>publicCodexRequest({...body,input:[{...message,content:[{type:"input_image",image_url:"https://external.example"}]}]},model,effort));
 assert.throws(()=>publicCodexRequest({...body,reasoning:{effort:"high"}},model,effort));
 assert.throws(()=>publicCodexRequest({...body,input:[{...message,content:[{type:"input_text",text:"x".repeat(600000)}]}]},model,effort));
});
const frame=(value:object)=>"data: "+JSON.stringify(value);
test("provider errors expose only finite known code and parameter",()=>{
 assert.deepEqual(publicCodexError({error:{code:"unsupported_parameter",param:"reasoning.context",message:"private"}}),{code:"unsupported_parameter",param:"reasoning.context"});
 assert.deepEqual(publicCodexError({error:{code:"private",param:"input.123.any.private",message:"private"}}),{code:null,param:null});
});
test("stream gate rejects every tool/unknown event and mismatched terminal model",()=>{
 assert.deepEqual(inspectCodexFrame(frame({type:"response.output_text.delta",delta:"ok"}),model),{terminal:false});
 assert.deepEqual(inspectCodexFrame(frame({type:"response.completed",response:{model,status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"ok"}]}]}}),model),{terminal:true});
 for(const type of ["function_call","custom_tool_call","web_search_call","computer_call","mcp_call"]){
  assert.throws(()=>inspectCodexFrame(frame({type:"response.output_item.added",item:{type}}),model));
  assert.throws(()=>inspectCodexFrame(frame({type:"response.completed",response:{model,status:"completed",output:[{type}]}}),model));
 }
 assert.throws(()=>inspectCodexFrame(frame({type:"response.function_call_arguments.delta",delta:"x"}),model));
 assert.throws(()=>inspectCodexFrame(frame({type:"response.completed",response:{model:"other",status:"completed",output:[]}}),model));
 assert.throws(()=>inspectCodexFrame(frame({type:"response.completed",response:{status:"completed",output:[]}}),model));
 assert.throws(()=>inspectCodexFrame(frame({type:"response.output_item.added",item:{type:"reasoning",summary:[{type:"summary_text",text:"private"}]}}),model));
});
test("one-shot sentinel authenticates both credentials, exact method/host/path, denies replay even on failed request and abort",async()=>{
 const plan=createCodexRelayPlan(model,effort,key), abort=new AbortController();
 let calls=0;
 const handler=codexRelayHandler(plan,"Basic fixture",async()=>{calls++;throw new Error("offline");},abort.signal);
 const server=http.createServer((req,res)=>{void handler(req,res);});
 await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
 const address=server.address();assert.ok(address&&typeof address!=="string");
 const post=(override:http.RequestOptions={},input=body)=>{
  return new Promise<number>((resolve,reject)=>{
   const req=http.request({host:"127.0.0.1",port:address.port,method:"POST",agent:false,path:"http://betterme.invalid/v1/responses",headers:{host:"betterme.invalid","proxy-authorization":"Basic fixture",authorization:`Bearer ${plan.nonce}`,"content-type":"application/json"},...override},res=>{res.resume();res.on("end",()=>resolve(res.statusCode!));});
   req.on("error",reject);const data=JSON.stringify(input);req.setHeader("Content-Length",Buffer.byteLength(data));req.end(data);
  });
 };
 try{
  assert.equal(await post({method:"GET"}),403);
  assert.equal(await post({path:"http://other.invalid/v1/responses"}),403);
  assert.equal(await post({path:"http://betterme.invalid/v1/responses?x=1"}),403);
  assert.equal(await post({headers:{host:"betterme.invalid","proxy-authorization":"Basic wrong",authorization:`Bearer ${plan.nonce}`}}),403);
  assert.equal(await post({headers:{host:"betterme.invalid","proxy-authorization":"Basic fixture",authorization:"Bearer wrong"}}),403);
  assert.equal(calls,0);
  assert.equal(await post(),502);assert.equal(calls,1);
  assert.equal(await post(),403);assert.equal(calls,1);
  abort.abort();assert.equal(await post(),403);assert.equal(calls,1);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
