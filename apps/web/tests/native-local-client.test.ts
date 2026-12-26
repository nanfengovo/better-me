import assert from "node:assert/strict";
import test from "node:test";
import {createNativeLocalClient} from "../src/services/native-local-client";
const base="http://127.0.0.1:5179/api/v1/agent/understanding/native-local";
const model="fixture:local",digest="a".repeat(64),lease={id:"11111111-1111-4111-8111-111111111111",model,expiresAt:Date.now()+60_000};
test("local lane uses exact host routes, listing is read-only, explicit start binds model digest and consent",async()=>{
  const calls:Array<{url:string;method:string;body:unknown}>=[];
  const fake:typeof fetch=async(input,init)=>{
    const method=init?.method??"GET";calls.push({url:String(input),method,body:typeof init?.body==="string"?JSON.parse(init.body):undefined});
    return Response.json(method==="GET"?{available:true,models:[{model,digest}]}:method==="DELETE"?{closed:true}:{lease});
  };
  const client=createNativeLocalClient({baseUrl:"http://127.0.0.1:5179",fetch:fake});
  assert.deepEqual(await client.state(),{available:true,models:[{model,digest}]});
  assert.equal(calls.length,1);
  assert.deepEqual(await client.start({model,expectedDigest:digest,consent:true}),lease);
  assert.deepEqual(await client.stop(),{closed:true});
  assert.deepEqual(calls,[{url:base,method:"GET",body:undefined},{url:base+"/start",method:"POST",body:{model,expectedDigest:digest,consent:true}},{url:base,method:"DELETE",body:undefined}]);
});
test("lease mismatches, expired leases and invalid server manifests fail closed",async()=>{
  for(const value of [{...lease,model:"different:local"},{...lease,expiresAt:Date.now()-1}]){
    const client=createNativeLocalClient({baseUrl:base,fetch:async()=>Response.json({lease:value})});
    await assert.rejects(client.start({model,expectedDigest:digest,consent:true}),/模型或有效期不符/);
  }
  const client=createNativeLocalClient({baseUrl:base,fetch:async()=>Response.json({available:true,models:[{model,digest:"not-digest"}]})});
  await assert.rejects(client.state(),/回执格式无效/);
});
