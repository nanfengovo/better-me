import assert from "node:assert/strict";
import test from "node:test";
import type {ClientRequest,IncomingMessage} from "node:http";
import {stampOfflineHtmlDevRead} from "../server/offline-html-dev-origin.js";

const route="/api/v1/agent/tasks/ct_"+"1".repeat(32)+"/offline-html-preview?turn=1&revision=2";
const stamp="x-betterme-local-offline-html";
type RequestOverrides=Partial<{method:string;url:string;headers:Record<string,string>;address:string;enabled:boolean}>;
function project(overrides:RequestOverrides={}){
 const headers=new Map([[stamp,"forged"]]);
 const proxy={removeHeader:(k:string)=>headers.delete(k),setHeader:(k:string,v:string)=>headers.set(k,v)} as unknown as Pick<ClientRequest,"removeHeader"|"setHeader">;
 const req={method:overrides.method??"GET",url:overrides.url??route,headers:overrides.headers??{host:"localhost:5173","sec-fetch-site":"same-origin",[stamp]:"forged"},socket:{remoteAddress:overrides.address??"127.0.0.1"}} as unknown as IncomingMessage;
 stampOfflineHtmlDevRead(proxy,req,overrides.enabled??true);
 return headers.get(stamp);
}
test("only exact original loopback same-origin developer GET is stamped",()=>{
 assert.equal(project(),"dev");
 assert.equal(project({headers:{host:"127.0.0.1:5173",origin:"http://127.0.0.1:5173"}}),"dev");
 const rejected:RequestOverrides[]=[
  {enabled:false},{method:"POST"},{url:route.replace("offline-html-preview","offline-html-preview-x")},
  {address:"192.0.2.1"},{headers:{host:"example.invalid","sec-fetch-site":"same-origin",[stamp]:"forged"}},
  {headers:{host:"localhost:5173",[stamp]:"forged"}},
  {headers:{host:"localhost:5173","sec-fetch-site":"cross-site",origin:"http://localhost:5173"}},
  {headers:{host:"localhost:5173",origin:"http://127.0.0.1:5173"}},
  {headers:{host:"localhost:5173","sec-fetch-site":"same-origin",forwarded:"for=192.0.2.1"}},
  {headers:{host:"localhost:5173","sec-fetch-site":"same-origin","x-forwarded-host":"preview.example.invalid"}},
  {headers:{host:"localhost:5173","sec-fetch-site":"same-origin","x-real-ip":"192.0.2.1"}},
 ];
 for(const override of rejected)assert.equal(project(override),undefined,JSON.stringify(override));
});
