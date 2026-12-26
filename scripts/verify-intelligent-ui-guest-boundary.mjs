import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {createSocket} from "node:dgram";

// Opt-in local synthetic capability examination. This DOES NOT launch a
// browser, execute any generated source, inspect credentials, or certify a guest.
// cd apps/agent-host && node --import tsx ../../scripts/verify-intelligent-ui-guest-boundary.mjs
assert.equal(process.platform,"darwin");
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const {createSandboxPlan}=await import(pathToFileURL(path.join(repo,"apps/agent-host/src/runs/sandbox.ts")).href);
const base=await fs.mkdtemp(path.join(os.tmpdir(),"bm-guest-boundary-"));
const root=await fs.realpath(base),run=path.join(root,"run");
await fs.mkdir(path.join(run,"input"),{recursive:true});
const outside=path.join(root,"synthetic-private"),outsideWrite=path.join(root,"synthetic-write");
await fs.writeFile(outside,"SYNTHETIC_CANARY_ONLY");
const env={HOME:run,TMPDIR:run,PATH:"/usr/bin:/bin",LANG:"C"};
let tcpHits=0,udpHits=0;
const tcp=createServer((_req,res)=>res.end("synthetic-only"));
tcp.on("connection",()=>tcpHits++);
const udp=createSocket("udp4");
udp.on("message",()=>udpHits++);
await Promise.all([new Promise((resolve,reject)=>{tcp.once("error",reject);tcp.listen(0,"127.0.0.1",resolve);}),
  new Promise((resolve,reject)=>{udp.once("error",reject);udp.bind(0,"127.0.0.1",resolve);})]);
const tcpPort=tcp.address().port,udpPort=udp.address().port;
const active=new Map();
function stopGroup(child){
  // Only an exact dedicated detached process group we ourselves created is
  // eligible. Never signal a PID taken from a guest, ps list, port or user.
  if(active.get(child.pid)!==child||!Number.isSafeInteger(child.pid)||child.pid<=1)return;
  try{process.kill(-child.pid,"SIGKILL");}catch(error){if(error.code!=="ESRCH")throw error;}
}
function bounded(command,args,{deadline=2200,input,expectDeadline=false}={}){
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{cwd:run,env,detached:true,stdio:["pipe","pipe","pipe"]});
    if(child.pid)active.set(child.pid,child);
    let stdout="",stderr="",timedOut=false,settled=false;
    const timer=setTimeout(()=>{
      timedOut=true;
      stopGroup(child);
    },deadline);
    const collect=(which,chunk)=>{
      if(which==="out")stdout+=chunk;else stderr+=chunk;
      if(stdout.length+stderr.length>8192){stopGroup(child);reject(Error("synthetic_output_limit"));}
    };
    child.stdout.on("data",d=>collect("out",String(d)));
    child.stderr.on("data",d=>collect("err",String(d)));
    child.stdin.on("error",()=>{});child.stdin.end(input);
    child.once("error",error=>{clearTimeout(timer);active.delete(child.pid);if(!settled){settled=true;reject(error);}});
    child.once("close",(code,signal)=>{
      clearTimeout(timer);active.delete(child.pid);
      if(!settled){settled=true;resolve({code,signal,stdout,stderr,timedOut,expectDeadline,pid:child.pid});}
    });
  });
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
try{
  // Known fixed positive controls; all targets are ephemeral loopback ports
  // bound by this script only. No arbitrary host or external URL accepted.
  const tcpControl=await bounded("/usr/bin/nc",["-z","-w","1","127.0.0.1",String(tcpPort)]);
  assert.equal(tcpControl.code,0);assert.equal(tcpHits,1);
  await new Promise((resolve,reject)=>{const sender=createSocket("udp4");sender.send(Buffer.from("synthetic"),udpPort,"127.0.0.1",error=>{sender.close();if(error)reject(error);else resolve();});});
  await pause(50);assert.equal(udpHits,1);tcpHits=0;udpHits=0;
  const networkProbe='set -u; if /bin/cat "$1" >/dev/null 2>&1; then exit 11; fi; if printf forbidden > "$2" 2>/dev/null; then exit 12; fi; printf local > "$3" || exit 13; if /usr/bin/nc -z -w 1 127.0.0.1 "$4" >/dev/null 2>&1; then exit 14; fi; printf synthetic | /usr/bin/nc -u -w 1 127.0.0.1 "$5" >/dev/null 2>&1; printf "\\nFILE_AND_TCP_DENIED UDP_ATTEMPTED\\n";';
  const network=await createSandboxPlan({command:"/bin/sh",args:["-c",networkProbe,"synthetic",outside,outsideWrite,path.join(run,"inside"),String(tcpPort),String(udpPort)],cwd:run,runDirectory:run,allowedReadPaths:[],allowNetwork:false,mode:"required",env});
  assert.equal(network.provider,"macos-sandbox-exec");
  const denied=await bounded(network.command,network.args,{deadline:2500});
  assert.equal(denied.code,0,JSON.stringify(denied));assert.match(denied.stdout,/FILE_AND_TCP_DENIED UDP_ATTEMPTED/);
  await pause(75);assert.equal(tcpHits,0);assert.equal(udpHits,0);
  assert.equal(await fs.readFile(path.join(run,"inside"),"utf8"),"local");await assert.rejects(fs.stat(outsideWrite),{code:"ENOENT"});
  // Only two known tiny fixture processes: one shell CPU loop and one sleep
  // descendant, with restricted file/network rights, killed as a dedicated
  // process group after 500ms. No memory stress test or Chromium launch.
  const busy=await createSandboxPlan({command:"/bin/sh",args:["-c",'/bin/sleep 10 & echo "CHILD_STARTED:$!"; while :; do :; done'],cwd:run,runDirectory:run,allowedReadPaths:[],allowNetwork:false,mode:"required",env});
  const started=performance.now();
  const stopped=await bounded(busy.command,busy.args,{deadline:500,expectDeadline:true});
  const elapsed=Math.round(performance.now()-started);
  assert.equal(stopped.timedOut,true);assert.equal(stopped.signal,"SIGKILL");assert.match(stopped.stdout,/CHILD_STARTED:\d+/);
  // A synthetic descendant holding the pipe open would delay "close".
  // Validate prompt group teardown and independently that no running child
  // remains (a zombie waiting reaping is not executable).
  assert.ok(elapsed<2000,"dedicated group did not close promptly");
  const childPid=Number(/CHILD_STARTED:(\d+)/.exec(stopped.stdout)[1]);
  const status=await bounded("/bin/ps",["-o","pgid=,stat=","-p",String(childPid)],{deadline:1000});
  assert.ok(status.code===1||status.code===0&&/\bZ\w*\s*$/m.test(status.stdout),"synthetic descendant still running");
  console.log(JSON.stringify({capability:"partial_os_smoke_not_dynamic_guest",network:{controlTcp:1,controlUdp:1,deniedTcpHits:tcpHits,deniedUdpHits:udpHits},files:"synthetic foreign read and write denied; own write passed",dedicatedGroupDeadlineMs:500,groupCloseMs:elapsed,syntheticDescendantRunning:false,
    aggregateCpu:"not proven",aggregateMemory:"not proven",aggregatePids:"not proven",ipc:"not proven",browser:"not launched",dynamicGuest:"blocked"},null,2));
}finally{
  for(const child of active.values())stopGroup(child);
  await Promise.all([new Promise(resolve=>tcp.close(resolve)),new Promise(resolve=>udp.close(resolve))]);
  await fs.rm(base,{recursive:true,force:true});
}
