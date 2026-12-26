import {fileURLToPath,pathToFileURL} from "node:url";
import fs from "node:fs/promises";import os from "node:os";import path from "node:path";import {spawn} from "node:child_process";import {createServer} from "node:http";import assert from "node:assert/strict";
// Explicit opt-in smoke, not a fake provider or general-purpose VM claim.
// Run on macOS: cd apps/agent-host && node --import tsx ../../scripts/verify-intelligent-ui-os-sandbox.mjs
assert.equal(process.platform,"darwin","this specific smoke requires macOS sandbox-exec");
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const {createSandboxPlan}=await import(pathToFileURL(path.join(repo,"apps/agent-host/src/runs/sandbox.ts")).href);
const base=await fs.mkdtemp(path.join(os.tmpdir(),"bm-os-isolation-proof-"));
const directory=await fs.realpath(base),run=path.join(directory,"run"),outside=path.join(directory,"outside-only.txt"),granted=path.join(directory,"approved-read.txt"),foreignWrite=path.join(directory,"foreign-write.txt");
await fs.mkdir(path.join(run,"input"),{recursive:true});await fs.writeFile(outside,"SYNTHETIC_PRIVATE_CANARY");await fs.writeFile(granted,"SYNTHETIC_APPROVED");
let hits=0,connections=0;const server=createServer((_req,res)=>{hits++;res.end("SYNTHETIC_LOOPBACK");});server.on("connection",()=>connections++);
await new Promise(r=>server.listen(0,"127.0.0.1",r));const port=server.address().port;
try{
 const control=await new Promise((resolve,reject)=>{const child=spawn("/usr/bin/nc",["-z","-w","1","127.0.0.1",String(port)],{stdio:"ignore"});child.on("error",reject);child.on("close",resolve);});
 assert.equal(control,0);assert.equal(connections,1);connections=0;
 const sh='set -u; printf "local-ok" > "$1" || exit 11; /bin/cat "$1" || exit 12; /bin/cat "$2" || exit 13; if /bin/cat "$3" >/dev/null 2>&1; then echo "PRIVATE_READ_ALLOWED";exit 14;fi; if printf fail > "$4" 2>/dev/null; then echo "FOREIGN_WRITE_ALLOWED";exit 15;fi; if /usr/bin/nc -z -w 1 127.0.0.1 "$5" >/dev/null; then echo "NETWORK_ALLOWED";exit 16;fi; printf "\\nDENIED_PRIVATE_READ DENIED_FOREIGN_WRITE DENIED_NETWORK\\n";';
 const env={PATH:"/usr/bin:/bin",HOME:run,TMPDIR:run};
 const plan=await createSandboxPlan({command:"/bin/sh",args:["-c",sh,"fixture",path.join(run,"allowed-local.txt"),granted,outside,foreignWrite,String(port)],cwd:run,runDirectory:run,allowedReadPaths:[granted],allowNetwork:false,mode:"required",env});
 assert.equal(plan.isolation,"os-sandbox");
 const result=await new Promise((resolve,reject)=>{let stdout="",stderr="";const child=spawn(plan.command,plan.args,{cwd:run,env,stdio:["ignore","pipe","pipe"]});const timer=setTimeout(()=>child.kill("SIGKILL"),5000);child.stdout.on("data",d=>stdout+=d);child.stderr.on("data",d=>stderr+=d);child.once("error",reject);child.on("close",(code,signal)=>{clearTimeout(timer);resolve({code,signal,stdout,stderr});});});
 assert.equal(result.code,0,JSON.stringify(result));assert.match(result.stdout,/local-okSYNTHETIC_APPROVED/);assert.match(result.stdout,/DENIED_PRIVATE_READ DENIED_FOREIGN_WRITE DENIED_NETWORK/);assert.equal(hits,0);assert.equal(connections,0);assert.match(result.stderr,/Operation not permitted/);await assert.rejects(fs.stat(foreignWrite),{code:"ENOENT"});
 console.log(JSON.stringify({provider:plan.provider,mode:plan.isolation,localReadWrite:"pass",approvedRead:"pass",privateRead:"denied",outsideWrite:"denied",loopbackNetwork:"denied",loopbackConnections:connections,controlConnections:1,exit:result.code},null,2));
}finally{await new Promise(r=>server.close(r));await fs.rm(base,{recursive:true,force:true});}
