import { TaskJournalStore } from "../src/kernel/task-journal-store.js";
import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import fs,{mkdtemp,rm} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {setImmediate as nextTurn} from "node:timers/promises";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import {careerRuntimeBinding,isCareerTask,ProjectUnderstandingTaskSchema,type AgentTask,type FreeChatTaskCreate,type ExperienceRefineTaskCreate,type CareerTaskCreate} from "@better-me/agent-contracts";
import {AgentTaskKernel,type CareerTaskRuntime} from "../src/kernel/service.js";
import {readPrivateJson} from "../src/identity/private-json.js";

const access={session:"synthetic-root-session",valid:async()=>true};
const binding=careerRuntimeBinding({kind:"native",runtimeId:"codex"});
const budget={maxModelCalls:3,maxToolCalls:6,maxActiveMs:60000};
const input=(key:string,parentTaskId?:string):FreeChatTaskCreate=>({kind:"free_chat",workspaceKey:`synthetic-${key}`,objective:"讨论合成经历，不写资料",runtimeBinding:binding,consent:true,idempotencyKey:`root-ledger-${key}`,conversation:{messages:[{id:"u1",role:"user",content:"参与接口测试，不负责上线。"}]},...(parentTaskId?{parentTaskId}:{budget})});
const command=(task:AgentTask)=>({expectedRevision:task.revision,sourceFingerprint:isCareerTask(task)?task.resume.sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true as const});
const reply=()=>JSON.stringify({kind:"reply",content:"合成候选仍需本人核对。"});
async function settled(kernel:AgentTaskKernel,id:string){for(let i=0;i<300;i++){const task=await kernel.readTask(id);if(task.status!=="running")return task;await delay(5);}throw Error("synthetic root task did not settle");}

test("Host close while start is awaiting access confirmation cannot publish or dispatch a new run",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-close-start-race-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  const entered=Promise.withResolvers<void>(),gate=Promise.withResolvers<boolean>();let releases=0,calls=0;
  t.after(async()=>{gate.resolve(true);await kernel.close().catch(()=>{});await rm(directory,{recursive:true,force:true});});
  const task=await kernel.createTask(input("close-start-race"),access);
  const starting=kernel.run(task.id,"start",command(task),{runtimeFingerprint:"race-runtime",reasoner:async()=>{calls++;return reply();},release:()=>{releases++;}},{session:"racing-session",valid:async()=>{entered.resolve();return gate.promise;}});
  const outcome=starting.then(()=>null,error=>error);await entered.promise;const closing=kernel.close();gate.resolve(true);
  const error=await outcome;await closing;
  assert.match(String(error),/interaction_lease_invalid|host_stopped/,"the start must reject after authority was withdrawn during confirmation");
  assert.equal(calls,0);assert.equal(releases,1);
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const reopened=await kernel.readTask(task.id);assert.equal(reopened.status,"ready");assert.equal(reopened.revision,task.revision);assert.equal(reopened.usage.modelCalls,0);
});

test("a failed stop export during Host close releases the runtime and owner writer for recovery",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-close-export-fault-"));const kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const holder:{reopened?:AgentTaskKernel}={};
  let releases=0;const dispatched=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();
  t.after(async()=>{finish.resolve(reply());await kernel.close().catch(()=>{});await holder.reopened?.close();await rm(directory,{recursive:true,force:true});});
  const task=await kernel.createTask(input("close-export-fault"),access);await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"close-fault-runtime",reasoner:async()=>{dispatched.resolve();return finish.promise;},release:()=>{releases++;}},access);await dispatched.promise;
  const file=path.join(directory,task.id+".json"),rename=fs.rename,fault=t.mock.method(fs,"rename",(async(from:string,to:string)=>{if(to===file)throw Error("fixture_close_export_failed");return rename(from,to);}) as typeof fs.rename);
  try{await assert.rejects(kernel.close(),/fixture_close_export_failed/);}finally{fault.mock.restore();}
  assert.equal(releases,1);const reopened=holder.reopened=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  const recovered=await reopened.readTask(task.id);assert.equal(recovered.status,"interrupted");assert.equal(recovered.usage.modelCalls,1);assert.equal(recovered.rootLedger?.usage.modelCalls,1);finish.resolve(reply());
  await delay(15);assert.equal((await reopened.readTask(task.id)).status,"interrupted");assert.equal(releases,1);
});

test("a committed pause with a failed compatibility export frees the old turn and permits explicit resume",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-pause-export-fault-"));const kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  let releases=0;const dispatched=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();
  t.after(async()=>{finish.resolve(reply());await kernel.close();await rm(directory,{recursive:true,force:true});});
  const task=await kernel.createTask(input("pause-export-fault"),access);await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"pause-fault-runtime",reasoner:async()=>{dispatched.resolve();return finish.promise;},release:()=>{releases++;}},access);await dispatched.promise;
  const running=await kernel.readTask(task.id),file=path.join(directory,task.id+".json"),rename=fs.rename,fault=t.mock.method(fs,"rename",(async(from:string,to:string)=>{if(to===file)throw Error("fixture_pause_export_failed");return rename(from,to);}) as typeof fs.rename);
  try{await assert.rejects(kernel.stop(task.id,running.revision,false,access),/fixture_pause_export_failed/);}finally{fault.mock.restore();}
  const paused=await kernel.readTask(task.id);assert.equal(paused.status,"paused");assert.equal(paused.usage.modelCalls,1);assert.equal(releases,1);
  let resumedCalls=0;await kernel.run(task.id,"resume",command(paused),{runtimeFingerprint:"pause-fault-runtime",reasoner:async()=>{resumedCalls++;return reply();},release:()=>{releases++;}},access);
  finish.resolve(JSON.stringify({kind:"reply",content:"Old cancelled reply must not be adopted"}));const recovered=await settled(kernel,task.id);
  assert.equal(recovered.status,"awaiting_answer");assert.equal(recovered.usage.modelCalls,2);assert.equal(resumedCalls,1);assert.equal(releases,2);assert.ok(recovered.kind==="free_chat"&&recovered.reply?.content==="合成候选仍需本人核对。");
});

test("closing between durable model admission and dispatch cannot send the cancelled model request",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-close-admission-race-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  const entered=Promise.withResolvers<void>(),gate=Promise.withResolvers<void>();let calls=0,releases=0,blocked=false;
  t.after(async()=>{gate.resolve();await kernel.close().catch(()=>{});await rm(directory,{recursive:true,force:true});});
  const task=await kernel.createTask(input("close-admission-race"),access),file=path.join(directory,task.id+".json"),rename=fs.rename;
  const fault=t.mock.method(fs,"rename",(async(from:string,to:string)=>{if(to===file&&!blocked){const raw=JSON.parse(await fs.readFile(from,"utf8"));if(raw.task.status==="running"&&raw.task.usage.modelCalls===1){blocked=true;entered.resolve();await gate.promise;}}return rename(from,to);}) as typeof fs.rename);
  try{
    await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"close-admission-runtime",reasoner:async()=>{calls++;return reply();},release:()=>{releases++;}},access);
    await entered.promise;const closing=kernel.close();gate.resolve();await closing;
  }finally{gate.resolve();fault.mock.restore();}
  assert.equal(blocked,true);assert.equal(calls,0);assert.equal(releases,1);
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const recovered=await kernel.readTask(task.id);assert.equal(recovered.status,"interrupted");assert.equal(recovered.usage.modelCalls,1);assert.equal(recovered.rootLedger?.usage.modelCalls,1);
});

test("a group pause fences every running child even when one compatibility export fails",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-group-stop-fault-"));const kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  const gates=[Promise.withResolvers<string>(),Promise.withResolvers<string>()],sent=[Promise.withResolvers<void>(),Promise.withResolvers<void>()];let releases=0;
  t.after(async()=>{for(const gate of gates)gate.resolve(reply());await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("group-fault-root"),access),children=[await kernel.createTask(input("group-fault-first",root.id),access),await kernel.createTask(input("group-fault-second",root.id),access)];
  for(const [index,child] of children.entries()){await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"group-fault-runtime",reasoner:async()=>{sent[index]!.resolve();return gates[index]!.promise;},release:()=>{releases++;}},access);await sent[index]!.promise;}
  const current=await kernel.readTask(root.id),file=path.join(directory,children[0]!.id+".json"),rename=fs.rename,fault=t.mock.method(fs,"rename",(async(from:string,to:string)=>{if(to===file)throw Error("fixture_group_export_failed");return rename(from,to);}) as typeof fs.rename);
  try{await assert.rejects(kernel.pauseGroup(root.id,current.revision,access),/fixture_group_export_failed/);}finally{fault.mock.restore();}
  assert.equal(releases,2);for(const child of children){const paused=await kernel.readTask(child.id);assert.equal(paused.status,"paused");assert.equal(paused.usage.modelCalls,1);}
  for(const gate of gates)gate.resolve(reply());await delay(15);for(const child of children)assert.equal((await kernel.readTask(child.id)).status,"paused");
  const recovered=await kernel.readTask(root.id);assert.equal(recovered.status,"ready");assert.equal(recovered.rootLedger?.usage.modelCalls,2);assert.equal(releases,2);
});

test("running heartbeats keep charging without rewriting the compatibility checkpoint, and pause exports the exact final charge",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-heartbeat-checkpoint-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  let releaseModel:(value:string)=>void=()=>{};t.after(async()=>{releaseModel(reply());await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("heartbeat-root"),access),child=await kernel.createTask(input("heartbeat-child",root.id),access);
  let dispatch!:()=>void;const dispatched=new Promise<void>(resolve=>{dispatch=resolve;});
  await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"heartbeat-runtime",reasoner:async()=>{dispatch();return new Promise<string>(resolve=>{releaseModel=resolve;});}},access);await dispatched;
  const file=path.join(directory,child.id+".json"),before=await kernel.readTask(child.id),checkpoint=await fs.readFile(file,"utf8");
  let latest=before;for(let i=0;i<80&&latest.usage.activeMs-before.usage.activeMs<1900;i++){await delay(75);latest=await kernel.readTask(child.id);}
  assert.ok(latest.usage.activeMs-before.usage.activeMs>=1900);assert.equal(latest.revision,before.revision);assert.equal(latest.usage.modelCalls,1);
  assert.equal(await fs.readFile(file,"utf8"),checkpoint,"a pure activity heartbeat must not rewrite the full compatibility archive");
  const paused=await kernel.stop(child.id,latest.revision,false,access);releaseModel(reply());assert.equal(paused.status,"paused");assert.ok(paused.usage.activeMs>=latest.usage.activeMs);
  assert.equal(JSON.parse(await fs.readFile(file,"utf8")).task.usage.activeMs,paused.usage.activeMs);
  await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const recovered=await kernel.readTask(child.id);
  assert.equal(recovered.usage.activeMs,paused.usage.activeMs);assert.equal((await kernel.readTask(root.id)).rootLedger?.usage.modelCalls,1);
});

test("a killed Host preserves committed heartbeat time, model admission and the revision of the interrupted run",{timeout:15000},async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-heartbeat-crash-"));
  const moduleUrl=new URL("../src/kernel/service.ts",import.meta.url).href,rootPath=fileURLToPath(new URL("../../../",import.meta.url));
  const source=`import {AgentTaskKernel} from ${JSON.stringify(moduleUrl)};
    const kernel=new AgentTaskKernel({ownerId:'synthetic-owner',directory:${JSON.stringify(directory)}});
    const access={session:'crash',valid:async()=>true};const root=await kernel.createTask(${JSON.stringify(input("crash-heartbeat-root"))},access);
    const task=await kernel.createTask({...${JSON.stringify(input("crash-heartbeat-child"))},parentTaskId:root.id},access);
    let sent;const dispatch=new Promise(resolve=>{sent=resolve;});
    await kernel.run(task.id,'start',{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true},{runtimeFingerprint:'crash-heartbeat-runtime',reasoner:async()=>{sent();return new Promise(()=>{});}},access);await dispatch;
    const before=await kernel.readTask(task.id);let latest=before;while(latest.usage.activeMs-before.usage.activeMs<3900){await new Promise(resolve=>setTimeout(resolve,70));latest=await kernel.readTask(task.id);}
    process.send({root:root.id,id:task.id,activeMs:latest.usage.activeMs,revision:latest.revision});setInterval(()=>{},1000);`;
  const worker=spawn(process.execPath,["--import","tsx","--input-type=module","-e",source],{cwd:rootPath,stdio:["ignore","ignore","pipe","ipc"],env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TMPDIR:os.tmpdir()}});
  let diagnostic="";worker.stderr!.on("data",chunk=>{diagnostic+=String(chunk);});const exited=once(worker,"exit");let kernel:AgentTaskKernel|undefined;
  t.after(async()=>{if(worker.exitCode===null&&worker.signalCode===null)worker.kill("SIGKILL");await exited;await kernel?.close();await rm(directory,{recursive:true,force:true});});
  const [message]=await Promise.race([once(worker,"message"),exited.then(()=>{throw Error(`heartbeat worker stopped: ${diagnostic}`);})]);
  const saved=message as {root:string;id:string;activeMs:number;revision:number};worker.kill("SIGKILL");await exited;
  const file=path.join(directory,saved.id+".json"),mirror=JSON.parse(await fs.readFile(file,"utf8"));assert.ok(mirror.task.usage.activeMs<saved.activeMs,"only the committed heartbeat delta contains the latest elapsed time before restart");
  // Simulate a second failure after folding the delta, but before exporting
  // the now-authoritative full checkpoint. A subsequent open must not refund.
  const rename=fs.rename,fault=t.mock.method(fs,"rename",(async(from:string,to:string)=>{if(to===file)throw Error("fixture_heartbeat_fold_export_failed");return rename(from,to);}) as typeof fs.rename);
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});try{await assert.rejects(kernel.readTask(saved.id),/fixture_heartbeat_fold_export_failed/);}finally{fault.mock.restore();await kernel.close();}
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const recovered=await kernel.readTask(saved.id);assert.equal(recovered.status,"interrupted");assert.equal(recovered.revision,saved.revision+1);assert.equal(recovered.usage.modelCalls,1);assert.ok(recovered.usage.activeMs>=saved.activeMs);
  const root=await kernel.readTask(saved.root);assert.equal(root.rootLedger?.usage.modelCalls,1);assert.ok(root.rootLedger!.usage.activeMs>=saved.activeMs);assert.equal(JSON.parse(await fs.readFile(file,"utf8")).task.usage.activeMs,recovered.usage.activeMs);
});

test("snapshot-only SQLite archives upgrade without altering the task, but a missing activated heartbeat journal fails closed",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-heartbeat-upgrade-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const task=await kernel.createTask(input("snapshot-only"),access);await kernel.close();
  const authority=path.join(directory,"task-journal-authority-v1.json"),database=path.join(directory,"task-journal-v1","journal.sqlite"),mirror=path.join(directory,task.id+".json"),original=await fs.readFile(mirror,"utf8");
  // Construct the previous snapshot-only format, with its original authority marker.
  const prior=new DatabaseSync(database);prior.exec("DROP TABLE task_heartbeat");prior.close();await fs.writeFile(authority,JSON.stringify({schema:1,ownerId:"synthetic-owner",storage:"sqlite"}));
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const upgraded=await kernel.readTask(task.id);assert.equal(upgraded.revision,task.revision);assert.equal(await fs.readFile(mirror,"utf8"),original);await kernel.close();
  assert.equal(JSON.parse(await fs.readFile(authority,"utf8")).schema,2);
  const damaged=new DatabaseSync(database);damaged.exec("DROP TABLE task_heartbeat");damaged.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  await assert.rejects(kernel.readTask(task.id),/task_journal_missing/);assert.equal(await fs.readFile(mirror,"utf8"),original);
});

test("warm root reads and execution do not scan unrelated historical task archives",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-index-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("indexed-root"),access),child=await kernel.createTask(input("indexed-child",root.id),access);
  const unrelated=new Set<string>();
  for(let i=0;i<24;i++){const task=await kernel.createTask(input(`history-${i}`),access);unrelated.add(path.join(directory,task.id+".json"));}
  await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  assert.equal((await kernel.readTask(root.id)).rootLedger?.memberCount,2);
  let unrelatedStats=0,directoryScans=0;const originalStat=fs.lstat,originalReadDir=fs.readdir;
  t.mock.method(fs,"lstat",((file:unknown,...args:unknown[])=>{if(typeof file==="string"&&unrelated.has(file))unrelatedStats++;return Reflect.apply(originalStat,fs,[file,...args]);}) as typeof fs.lstat);
  t.mock.method(fs,"readdir",((file:unknown,...args:unknown[])=>{if(file===directory)directoryScans++;return Reflect.apply(originalReadDir,fs,[file,...args]);}) as typeof fs.readdir);
  await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"indexed-runtime",reasoner:async()=>reply()},access);
  assert.equal((await settled(kernel,child.id)).status,"awaiting_answer");
  const view=await kernel.readTask(root.id);assert.equal(view.rootLedger?.usage.modelCalls,1);assert.equal(view.rootLedger?.memberCount,2);
  const summary=await kernel.listTaskSummary();assert.equal(summary.totalTasks,26);assert.equal(summary.awaitingCount,1);
  assert.equal(unrelatedStats,0,"root operations must not stat any unrelated archive");assert.equal(directoryScans,0,"normal committed writes must not invalidate the full directory index");
});

test("a committed root charge and checkpoint survive a missing compatibility archive after restart",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-transactional-root-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("transactional-root"),access),child=await kernel.createTask(input("transactional-child",root.id),access);
  await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"transactional-runtime",reasoner:async()=>reply()},access);
  const finished=await settled(kernel,child.id);assert.equal(finished.status,"awaiting_answer");assert.equal(finished.usage.modelCalls,1);
  await kernel.close();const filename=path.join(directory,child.id+".json"),backup=path.join(directory,"fixture-compatibility-mirror.json");await fs.rename(filename,backup);
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const resumed=await kernel.readTask(child.id);
  assert.equal(resumed.status,"awaiting_answer");assert.equal(resumed.revision,finished.revision);assert.equal(resumed.usage.modelCalls,1);assert.equal(resumed.rootLedger?.usage.modelCalls,1);
  assert.equal(await fs.readFile(filename,"utf8"),await fs.readFile(backup,"utf8"),"the original JSON compatibility mirror is recovered, not accepted as a new zero-charge task");
});

test("an interrupted compatibility export recovers the already committed transaction on reopen",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-transactional-export-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("export-root"),access),child=await kernel.createTask(input("export-child",root.id),access);
  await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"export-runtime",reasoner:async()=>reply()},access);await settled(kernel,child.id);
  const current=await kernel.readTask(root.id),filename=path.join(directory,root.id+".json"),mirror=await fs.readFile(filename,"utf8"),rename=fs.rename;
  const fault=t.mock.method(fs,"rename",(async(from:string,to:string)=>{if(to===filename)throw new Error("fixture_mirror_publish_interrupted");return rename(from,to);}) as typeof fs.rename);
  try{await assert.rejects(kernel.budget(root.id,current.revision,{...current.budget,maxModelCalls:9},access),/fixture_mirror_publish_interrupted/);assert.equal(await fs.readFile(filename,"utf8"),mirror);}
  finally{fault.mock.restore();}
  await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  const recovered=await kernel.readTask(root.id);assert.equal(recovered.budget.maxModelCalls,9);assert.equal(recovered.revision,current.revision+1);assert.equal(recovered.rootLedger?.usage.modelCalls,1);
  assert.equal((await kernel.readTask(child.id)).status,"awaiting_answer");assert.equal(JSON.parse(await fs.readFile(filename,"utf8")).task.budget.maxModelCalls,9);
});

test("an activated journal cannot fall back to compatibility JSON when its authoritative database is missing",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-transactional-authority-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("authority-root"),access),child=await kernel.createTask(input("authority-child",root.id),access);
  await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"authority-runtime",reasoner:async()=>reply()},access);await settled(kernel,child.id);
  await kernel.close();const journal=path.join(directory,"task-journal-v1"),backup=path.join(directory,"fixture-authoritative-backup");await fs.rename(journal,backup);
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});await assert.rejects(kernel.readTask(root.id),/task_journal_missing/);await kernel.close();
  await fs.rename(backup,journal);kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});assert.equal((await kernel.readTask(root.id)).rootLedger?.usage.modelCalls,1);
});

test("low disk space refuses transactional migration without altering legacy archives and can be retried",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-journal-low-space-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory,storageMode:"legacy-json"});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("low-space-root"),access),child=await kernel.createTask(input("low-space-child",root.id),access);
  await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"low-space-runtime",reasoner:async()=>reply()},access);await settled(kernel,child.id);await kernel.close();
  const filename=path.join(directory,child.id+".json"),original=await fs.readFile(filename,"utf8"),statfs=fs.statfs;
  const fault=t.mock.method(fs,"statfs",(async(file:unknown,...args:unknown[])=>{const actual=await Reflect.apply(statfs,fs,[file,...args]);return file===directory?{...actual,bavail:0n}:actual;}) as typeof fs.statfs);
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  try{await assert.rejects(kernel.readTask(root.id),/task_journal_insufficient_space/);assert.equal(await fs.readFile(filename,"utf8"),original);}finally{fault.mock.restore();await kernel.close();}
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});assert.equal((await kernel.readTask(root.id)).rootLedger?.usage.modelCalls,1);assert.equal(await fs.readFile(filename,"utf8"),original);
});

test("a migration interrupted after one archived task rolls back and retries from the unchanged legacy journals",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-journal-migration-fault-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory,storageMode:"legacy-json"});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("migration-fault-root"),access),child=await kernel.createTask(input("migration-fault-child",root.id),access);
  await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"migration-fault-runtime",reasoner:async()=>reply()},access);await settled(kernel,child.id);await kernel.close();
  const filenames=[root.id,child.id].sort().map(id=>path.join(directory,id+".json")),original=await Promise.all(filenames.map(file=>fs.readFile(file,"utf8"))),read=fs.readFile;let visits=0;
  const fault=t.mock.method(fs,"readFile",(async(file:unknown,...args:unknown[])=>{if(file===filenames[1]&&++visits===2)throw Error("fixture_migration_interrupted");return Reflect.apply(read,fs,[file,...args]);}) as typeof fs.readFile);
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  try{await assert.rejects(kernel.readTask(root.id),/fixture_migration_interrupted/);assert.deepEqual(await Promise.all(filenames.map(file=>fs.readFile(file,"utf8"))),original);}finally{fault.mock.restore();await kernel.close();}
  kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const recovered=await kernel.readTask(root.id);assert.equal(recovered.rootLedger?.memberCount,2);assert.equal(recovered.rootLedger?.usage.modelCalls,1);assert.deepEqual(await Promise.all(filenames.map(file=>fs.readFile(file,"utf8"))),original);
});

test("an unsuccessful compatibility export of a model reservation does not dispatch or refund the committed attempt",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-journal-admission-fault-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const task=await kernel.createTask(input("admission-fault"),access),filename=path.join(directory,task.id+".json"),rename=fs.rename;let injected=false,calls=0;
  const fault=t.mock.method(fs,"rename",(async(from:string,to:string)=>{if(to===filename&&!injected){const raw=JSON.parse(await fs.readFile(from,"utf8"));if(raw.task.status==="running"&&raw.task.usage.modelCalls===1){injected=true;throw Error("fixture_admission_export_failed");}}return rename(from,to);}) as typeof fs.rename);
  try{
    await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"admission-fault-runtime",reasoner:async()=>{calls++;return reply();}},access);
    const stopped=await settled(kernel,task.id);assert.equal(injected,true);assert.equal(calls,0);assert.equal(stopped.usage.modelCalls,1);assert.equal(stopped.rootLedger?.usage.modelCalls,1);assert.equal(stopped.status,"failed");
  }finally{fault.mock.restore();}
});

test("new legacy archives appearing after transactional activation are not silently excluded from a root",async t=>{
  const source=await mkdtemp(path.join(os.tmpdir(),"betterme-old-writer-")),directory=await mkdtemp(path.join(os.tmpdir(),"betterme-activated-journal-"));
  const old=new AgentTaskKernel({ownerId:"synthetic-owner",directory:source,storageMode:"legacy-json"}),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await old.close();await kernel.close();await rm(source,{recursive:true,force:true});await rm(directory,{recursive:true,force:true});});
  const root=await old.createTask(input("old-writer-root"),access),child=await old.createTask(input("old-writer-child",root.id),access);
  await old.run(child.id,"start",command(child),{runtimeFingerprint:"old-writer-runtime",reasoner:async()=>reply()},access);await settled(old,child.id);await old.close();
  await fs.copyFile(path.join(source,root.id+".json"),path.join(directory,root.id+".json"));assert.equal((await kernel.readTask(root.id)).rootLedger?.memberCount,1);
  await fs.copyFile(path.join(source,child.id+".json"),path.join(directory,child.id+".json"));
  await assert.rejects(kernel.readTask(root.id),/task_archive_mirror_diverged/);
});

test("legacy archive import and a later unpublished child preserve exact root charges across restart",async t=>{
  const source=await mkdtemp(path.join(os.tmpdir(),"betterme-root-index-source-")),directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-index-migration-"));
  const legacy=new AgentTaskKernel({ownerId:"synthetic-owner",directory:source,storageMode:"legacy-json"});let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory,storageMode:"legacy-json"});
  t.after(async()=>{await legacy.close();await kernel.close();await rm(source,{recursive:true,force:true});await rm(directory,{recursive:true,force:true});});
  const root=await legacy.createTask(input("legacy-index-root"),access),first=await legacy.createTask(input("legacy-index-first",root.id),access),second=await legacy.createTask(input("legacy-index-second",root.id),access);
  const runtime={runtimeFingerprint:"legacy-index-runtime",reasoner:async()=>reply()};
  for(const child of [first,second]){await legacy.run(child.id,"start",command(child),runtime,access);assert.equal((await settled(legacy,child.id)).status,"awaiting_answer");}
  await legacy.close();
  const copy=async(id:string)=>fs.copyFile(path.join(source,id+".json"),path.join(directory,id+".json"));
  await copy(root.id);await copy(first.id);
  const before=await fs.readFile(path.join(directory,first.id+".json"),"utf8");
  let view=await kernel.readTask(root.id);assert.equal(view.rootLedger?.usage.modelCalls,1);assert.equal(view.rootLedger?.memberCount,2);
  assert.equal(await fs.readFile(path.join(directory,first.id+".json"),"utf8"),before,"migration must not rewrite legacy journals");
  await copy(second.id);view=await kernel.readTask(root.id);assert.equal(view.rootLedger?.usage.modelCalls,2);assert.equal(view.rootLedger?.memberCount,3);
  await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  view=await kernel.readTask(root.id);assert.equal(view.rootLedger?.usage.modelCalls,2);assert.equal(view.rootLedger?.memberCount,3);
  assert.equal((await kernel.listTasks()).length,3);
});

test("a missing indexed charged archive cannot refund its root or be recreated with the same identity",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-index-missing-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory,storageMode:"legacy-json"});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("missing-index-root"),access),childInput=input("missing-index-child",root.id),child=await kernel.createTask(childInput,access);
  await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"missing-index-runtime",reasoner:async()=>reply()},access);assert.equal((await settled(kernel,child.id)).status,"awaiting_answer");
  const filename=path.join(directory,child.id+".json"),backup=path.join(directory,"fixture-archive-backup.json");await fs.rename(filename,backup);
  await assert.rejects(kernel.readTask(root.id),/task_archive_missing/);
  await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory,storageMode:"legacy-json"});
  await assert.rejects(kernel.readTask(root.id),/task_archive_missing/);
  await assert.rejects(kernel.createTask(childInput,access),/task_archive_missing/);
  await fs.rename(backup,filename);const view=await kernel.readTask(root.id);assert.equal(view.rootLedger?.usage.modelCalls,1);assert.equal(view.rootLedger?.memberCount,2);
});

test("an in-place lineage edit cannot detach a charged child from its indexed root",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-index-lineage-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
  const root=await kernel.createTask(input("edited-index-root"),access),other=await kernel.createTask(input("edited-index-other"),access),child=await kernel.createTask(input("edited-index-child",root.id),access);
  await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"edited-index-runtime",reasoner:async()=>reply()},access);assert.equal((await settled(kernel,child.id)).status,"awaiting_answer");
  const filename=path.join(directory,child.id+".json"),original=await fs.readFile(filename,"utf8"),changed=JSON.parse(original);
  changed.task.rootTaskId=other.id;changed.task.parentTaskId=other.id;await fs.writeFile(filename,JSON.stringify(changed),{mode:0o600});
  await assert.rejects(kernel.readTask(root.id),/task_archive_mirror_diverged/);
  await fs.writeFile(filename,original,{mode:0o600});assert.equal((await kernel.readTask(root.id)).rootLedger?.usage.modelCalls,1);
});

test("mixed kinds inherit one root budget, including every repair; derived ledger is never a second persistent counter",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-mixed-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});let calls=0;
  try{
    let root=await kernel.createTask(input("mixed"),access);
    const runtime:CareerTaskRuntime={runtimeFingerprint:"one-owner-runtime",reasoner:async(prompt,_signal,phase)=>{calls++;const state=JSON.parse(prompt.split("\n\n").at(-1)!);assert.equal(state.rootLedger.rootTaskId,root.id);assert.equal(state.rootLedger.usage.modelCalls,calls);
      if(phase==="free_chat")return reply();if(calls===2)return "invalid output retained";
      return JSON.stringify({questions:["请说明你亲手做了什么"],rationale:"先问，不猜",evidenceQuotes:[]});}};
    await kernel.run(root.id,"start",command(root),runtime,access);root=await settled(kernel,root.id) as typeof root;
    const refinement:ExperienceRefineTaskCreate={kind:"experience_refine",parentTaskId:root.id,workspaceKey:"synthetic-refine",objective:"仅润色当前字段",runtimeBinding:binding,consent:true,supplementConfirmed:true,idempotencyKey:"root-ledger-mixed-refine",refinement:{source:{targetRef:{kind:"profile_headline",locale:"zh"},text:"参与接口测试。",label:"合成字段"}},conversation:{messages:[{id:"u1",role:"user",content:""}]}};
    let child=await kernel.createTask(refinement,access);assert.equal(child.parentTaskId,root.id);assert.equal(child.rootTaskId,root.id);assert.deepEqual(child.budget,budget);
    assert.equal(child.rootLedger!.usage.modelCalls,1);await kernel.run(child.id,"start",command(child),runtime,access);child=await settled(kernel,child.id) as typeof child;
    assert.equal(child.status,"awaiting_answer",child.error);assert.equal(child.usage.modelCalls,2);assert.equal(child.rootLedger!.usage.modelCalls,3);assert.equal(child.rootLedger!.memberCount,2);
    const viewed=await kernel.readTask(root.id);assert.equal(viewed.usage.modelCalls,1);assert.equal(viewed.rootLedger!.usage.modelCalls,3);
    await assert.rejects(kernel.run(child.id,"answer",{...command(child),message:{id:"u2",role:"user",content:"仅做测试。"},supplementConfirmed:true},runtime,access),/model_call_budget/);
    await assert.rejects(kernel.createTask(input("another",root.id),access),/model_call_budget/);assert.equal(calls,3);
    const stored=await readPrivateJson(path.join(directory,`${child.id}.json`)) as {task:AgentTask;recent:unknown[]};assert.equal(stored.task.rootLedger,undefined);assert.ok(JSON.stringify(stored.recent).includes("invalid output retained"));
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("concurrent siblings cannot overspend their root during format repair",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-concurrent-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const finish=Promise.withResolvers<void>();let calls=0;
  try{
    const root=await kernel.createTask({...input("concurrent"),budget:{...budget,maxModelCalls:2}},access),a=await kernel.createTask(input("sibling-a",root.id),access),b=await kernel.createTask(input("sibling-b",root.id),access);
    const runtime:CareerTaskRuntime={runtimeFingerprint:"one-owner-runtime",reasoner:async()=>{calls++;await finish.promise;return "invalid JSON";}};
    await Promise.all([kernel.run(a.id,"start",command(a),runtime,access),kernel.run(b.id,"start",command(b),runtime,access)]);
    for(let i=0;calls<2&&i<100;i++)await delay(5);assert.equal(calls,2);finish.resolve();
    const results=await Promise.all([settled(kernel,a.id),settled(kernel,b.id)]);assert.ok(results.every(task=>task.status==="budget_exhausted"&&task.error==="model_call_budget"));
    assert.equal((await kernel.readTask(root.id)).rootLedger!.usage.modelCalls,2);assert.equal(calls,2);
  }finally{finish.resolve();await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("restart retains descendant charges and pinned runtime; only explicit root budget changes can extend the ceiling",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-restart-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory}),calls=0;const finish=Promise.withResolvers<string>(),entered=Promise.withResolvers<void>();
  try{
    let root=await kernel.createTask({...input("restart"),budget:{...budget,maxModelCalls:2}},access),child=await kernel.createTask(input("restart-child",root.id),access);
    await assert.rejects(kernel.createTask({...input("oversize-child",root.id),budget},access),/child_budget_must_inherit_root/);
    await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"one-owner-runtime",reasoner:async()=>{calls++;entered.resolve();return finish.promise;}},access);await entered.promise;
    await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});child=await kernel.readTask(child.id) as typeof child;root=await kernel.readTask(root.id) as typeof root;
    assert.equal(child.status,"interrupted");assert.equal(root.rootLedger!.usage.modelCalls,1);assert.equal(calls,1);finish.resolve(reply());
    await assert.rejects(kernel.run(child.id,"resume",command(child),{runtimeFingerprint:"different-owner-runtime",reasoner:async()=>reply()},access),/runtime_authorization_changed_new_task_required/);
    const runtime:CareerTaskRuntime={runtimeFingerprint:"one-owner-runtime",reasoner:async()=>{calls++;return reply();}};
    await kernel.run(child.id,"resume",command(child),runtime,access);child=await settled(kernel,child.id) as typeof child;
    await assert.rejects(kernel.budget(child.id,child.revision,budget,access),/adjust_root_budget_only/);
    root=await kernel.readTask(root.id) as typeof root;await assert.rejects(kernel.run(root.id,"start",command(root),runtime,access),/model_call_budget/);
    await assert.rejects(kernel.budget(root.id,root.revision,{...budget,maxModelCalls:1},access),/budget_below_usage/);
    await kernel.budget(root.id,root.revision,budget,access);root=await kernel.readTask(root.id) as typeof root;
    assert.equal(root.rootLedger!.usage.modelCalls,2);assert.equal((await kernel.readTask(child.id)).budget.maxModelCalls,3);
    await kernel.run(root.id,"start",command(root),runtime,access);root=await settled(kernel,root.id) as typeof root;
    assert.equal(root.rootLedger!.usage.modelCalls,3);assert.equal(calls,3);
  }finally{finish.resolve(reply());await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("root pause fences pending siblings, revocation blocks descendants, and another owner cannot attach",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-revoke-")),otherDirectory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-other-"));
  const kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory}),other=new AgentTaskKernel({ownerId:"other-owner",directory:otherDirectory}),entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();
  try{
    let root=await kernel.createTask(input("revoke"),access),child=await kernel.createTask(input("revoke-child",root.id),access);
    await assert.rejects(other.createTask(input("cross-owner",root.id),access),/task_not_found/);
    const otherBinding=await kernel.createTask({...input("other-binding",root.id),runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"claude"})},access);assert.equal(otherBinding.rootTaskId,root.id);assert.equal(otherBinding.runtimeBinding.id,"native:claude");
    await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"one-owner-runtime",reasoner:async()=>{entered.resolve();return finish.promise;}},access);await entered.promise;
    root=await kernel.readTask(root.id) as typeof root;await assert.rejects(kernel.budget(root.id,root.revision,budget,access),/pause_before_adjusting_budget/);
    await kernel.stop(root.id,root.revision,false,access);finish.resolve(reply());await delay(15);child=await kernel.readTask(child.id) as typeof child;
    assert.equal(child.status,"paused");assert.equal(child.reply,undefined);assert.equal(child.rootLedger!.usage.modelCalls,1);
    root=await kernel.readTask(root.id) as typeof root;await kernel.stop(root.id,root.revision,true,access);child=await kernel.readTask(child.id) as typeof child;
    await assert.rejects(kernel.run(child.id,"resume",command(child),{runtimeFingerprint:"one-owner-runtime",reasoner:async()=>reply()},access),/root_task_revoked/);
    await assert.rejects(kernel.createTask(input("revoked-new",root.id),access),/root_task_revoked/);
  }finally{finish.resolve(reply());await kernel.close();await other.close();await rm(directory,{recursive:true,force:true});await rm(otherDirectory,{recursive:true,force:true});}
});

test("generated source and QuickJS qualification debit the ancestor ledger without consuming its final decision for a retry",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-builder-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});let calls=0;
  try{
    const root=await kernel.createTask({...input("builder"),budget:{...budget,maxToolCalls:10}},access);
    const data:CareerTaskCreate={parentTaskId:root.id,workspaceKey:"synthetic-builder",objective:"仅在合成材料上测试逐行整理工具",job:{title:"合成岗位",company:"合成公司",description:"测试"},resume:{id:"synthetic-resume",name:"合成简历",sourceFingerprint:"synthetic-source",fields:[{id:"f1",targetRef:{kind:"profile_headline",locale:"zh"},originalText:"参与测试。"}]},materials:[{id:"m1",label:"合成材料",text:"first\nsecond",kind:"user_statement"}],runtimeBinding:binding,toolPolicy:{allowBuild:true,installedVersionIds:[]},consent:true,idempotencyKey:"root-ledger-builder-child"};
    let child=await kernel.createTask(data,access);
    await kernel.run(child.id,"start",command(child),{runtimeFingerprint:"one-owner-runtime",reasoner:async(_prompt,_signal,phase)=>{calls++;return phase==="tool_source"?JSON.stringify({source:"function(input) { return {records:[]}; }"}):JSON.stringify({kind:"tool",tool:"build_tool",id:"material-lines-v1"});}},access);
    child=await settled(kernel,child.id) as typeof child;assert.equal(child.status,"awaiting_answer");assert.equal(child.error,"career_tool_repeated");assert.match(child.question??"",/连续操作/);
    assert.ok(child.events.some(event=>event.kind==="tool_result"&&event.detail.includes("career_closing_budget")));
    assert.equal(calls,3);assert.equal(child.usage.modelCalls,3);assert.equal(child.usage.toolCalls,2);assert.equal(child.rootLedger!.usage.modelCalls,3);assert.equal(child.rootLedger!.usage.toolCalls,2);
    // The dispatched build request and first failed qualification are real
    // tool charges. The reserved final model decision refuses the retry.
    assert.equal((await kernel.readTask(root.id)).rootLedger!.usage.toolCalls,2);assert.deepEqual(child.tools,[]);
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("concurrent children share aggregate active time instead of each receiving a full root wall-clock lease",async(t)=>{
  t.mock.timers.enable({apis:["Date","setTimeout"],now:1000});
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-root-time-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});const finish=Promise.withResolvers<string>();let calls=0;
  const entered=Promise.withResolvers<void>();
  try{
    const root=await kernel.createTask({...input("time"),budget:{...budget,maxActiveMs:400}},access),a=await kernel.createTask(input("time-a",root.id),access),b=await kernel.createTask(input("time-b",root.id),access);
    const runtime:CareerTaskRuntime={runtimeFingerprint:"one-owner-runtime",reasoner:async()=>{if(++calls===2)entered.resolve();return finish.promise;}};
    await Promise.all([kernel.run(a.id,"start",command(a),runtime,access),kernel.run(b.id,"start",command(b),runtime,access)]);
    await entered.promise;t.mock.timers.tick(200);
    const settleWithoutMockedDelay=async(id:string)=>{for(let i=0;i<1000;i++){const task=await kernel.readTask(id);if(task.status!=="running")return task;await nextTurn();}throw Error("synthetic root task did not settle");};
    const results=await Promise.all([settleWithoutMockedDelay(a.id),settleWithoutMockedDelay(b.id)]);assert.equal(calls,2);assert.ok(results.every(task=>task.error==="active_time_budget"&&task.status==="budget_exhausted"));
    assert.ok(results.every(task=>task.usage.activeMs<350),"each child must not receive its own 400ms allowance");
    const current=await kernel.readTask(root.id);assert.ok(current.rootLedger!.usage.activeMs>=380);await assert.rejects(kernel.createTask(input("time-c",root.id),access),/active_time_budget/);
  }finally{finish.resolve(reply());await kernel.close();await rm(directory,{recursive:true,force:true});t.mock.timers.reset();}
});

for (const operation of ["source update", "grant", "revoke", "cancel"] as const) {
  test(`project ${operation} immediately gives the running sibling the remaining root time`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1000 });
    const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-project-root-timer-"));
    const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory: path.join(directory, "tasks") });
    const projectEntered = Promise.withResolvers<void>(), siblingEntered = Promise.withResolvers<void>();
    const finishProject = Promise.withResolvers<string>(), finishSibling = Promise.withResolvers<string>();
    t.after(async () => {
      finishProject.resolve("{}"); finishSibling.resolve(reply());
      await kernel.close(); await rm(directory, { recursive: true, force: true });
    });

    const file = path.join(directory, "Entry.cs"); await fs.writeFile(file, "class Entry {}\n");
    const root = await kernel.createTask({ ...input("project-fence-root"), budget: { ...budget, maxActiveMs: 400 } }, access);
    const sibling = await kernel.createTask(input("running-sibling", root.id), access);
    let project = await kernel.createTask({ kind: "project_understanding", workspaceKey: "project-fence", parentTaskId: root.id,
      objective: "核对合成项目", project: { projectKey: "fence", label: "合成项目", sourceText: "参与回执测试。" },
      consent: true, runtimeBinding: binding, idempotencyKey: "project-fence" }, access);
    if (operation === "revoke") project = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(project.id, project.revision, file, access));
    await kernel.run(project.id, "start", { ...command(project), projectTurn: { answer: "", selectedOptionIds: [],
      expectedRevision: project.revision, idempotencyKey: "project-fence-turn", consentToSend: true } }, {
      runtimeFingerprint: "one-owner-runtime", reasoner: async () => { projectEntered.resolve(); return finishProject.promise; },
    }, access);
    await kernel.run(sibling.id, "start", command(sibling), {
      runtimeFingerprint: "one-owner-runtime", reasoner: async () => { siblingEntered.resolve(); return finishSibling.promise; },
    }, access);
    await Promise.all([projectEntered.promise, siblingEntered.promise]);

    t.mock.timers.tick(50);
    project = ProjectUnderstandingTaskSchema.parse(await kernel.readTask(project.id));
    switch (operation) {
      case "source update": await kernel.updateProjectSource(project.id, project.revision, "本人更新了项目原文。", access); break;
      case "grant": await kernel.grantProject(project.id, project.revision, file, access); break;
      case "revoke": await kernel.revokeProjectGrant(project.id, project.revision, project.project.grants[0]!.id, access); break;
      case "cancel": await kernel.cancelProject(project.id, project.project.turnCount, access); break;
    }
    assert.equal((await kernel.readTask(project.id)).status, operation === "cancel" ? "paused" : "ready");

    t.mock.timers.tick(151);
    await nextTurn();
    assert.equal((await kernel.readTask(sibling.id)).status, "running", "the original two-run deadline has passed");
    t.mock.timers.tick(149);
    await nextTurn();
    const expired = await kernel.readTask(sibling.id);
    assert.equal(expired.status, "budget_exhausted");
    assert.equal(expired.error, "active_time_budget");
    assert.equal(expired.usage.activeMs, 350);
    assert.equal(expired.rootLedger?.usage.activeMs, 400);
  });
}

test("warm chat detail validates the root without replaying siblings, invalidating on growth, charges and changed mirrors", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-ledger-view-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const root = await kernel.createTask(input("view-root"), access);
  const child = await kernel.createTask(input("view-child", root.id), access);
  assert.equal((await kernel.readTask(root.id)).rootLedger?.memberCount, 2);
  const reads = t.mock.method(TaskJournalStore.prototype, "read");
  const detail = await kernel.readTask(root.id);
  assert.equal(reads.mock.callCount(), 1);
  detail.rootLedger!.usage.modelCalls = 9;
  assert.equal((await kernel.readTask(child.id)).rootLedger?.usage.modelCalls, 0);
  await kernel.createTask(input("view-next", root.id), access);
  assert.equal((await kernel.readTask(root.id)).rootLedger?.memberCount, 3);
  await kernel.run(child.id, "start", command(child), { runtimeFingerprint: "sample", reasoner: async () => reply(), release() {} }, access);
  await settled(kernel, child.id);
  assert.equal((await kernel.readTask(root.id)).rootLedger?.usage.modelCalls, 1);
  await fs.writeFile(path.join(directory, child.id + ".json"), "{}");
  await assert.rejects(kernel.readTask(root.id), /task_archive_mirror_diverged/);
});

test("a brief external SQLite read transaction cannot falsely stop a live in-flight model heartbeat",{timeout:12000},async t=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-heartbeat-reader-race-"));const kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
 const dispatched=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();let modelCalls=0,heartbeatTries=0,reader:DatabaseSync|undefined;
 const base=TaskJournalStore.prototype.heartbeat;
 const mock=t.mock.method(TaskJournalStore.prototype,"heartbeat",async function(this:TaskJournalStore,store:Parameters<TaskJournalStore["heartbeat"]>[0]){
  heartbeatTries++;
  if(heartbeatTries===1){
   reader=new DatabaseSync(path.join(directory,"task-journal-v1","journal.sqlite"),{readOnly:true});
   reader.exec("BEGIN");reader.prepare("SELECT id FROM task_journal WHERE id=?").get(store.task.id);
   setTimeout(()=>{reader?.exec("ROLLBACK");reader?.close();reader=undefined;},155);
  }
  return base.call(this,store);
 });
 try{
  const task=await kernel.createTask(input("heartbeat-reader-race"),access);
  await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"heartbeat-reader-race",reasoner:async()=>{modelCalls++;dispatched.resolve();return finish.promise;}},access);await dispatched.promise;
  let latest=await kernel.readTask(task.id);for(let i=0;i<100&&latest.usage.activeMs<1900;i++){await delay(55);latest=await kernel.readTask(task.id);}
  assert.equal(latest.status,"running");assert.ok(heartbeatTries>1);assert.equal(latest.usage.modelCalls,1);assert.equal(modelCalls,1);assert.ok(latest.usage.activeMs>=1900);
  finish.resolve(reply());let done=latest;for(let i=0;i<100&&done.status==="running";i++){await delay(20);done=await kernel.readTask(task.id);}
  assert.equal(done.status,"awaiting_answer");assert.equal(done.usage.modelCalls,1);assert.equal(modelCalls,1);
 }finally{mock.mock.restore();finish.resolve(reply());if(reader){reader.exec("ROLLBACK");reader.close();reader=undefined;}await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("nonbusy heartbeat persistence failure stops once with finite stage code, never retries inference",{timeout:12000},async t=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-heartbeat-stage-failure-"));const kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
 const dispatched=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();let modelCalls=0,heartbeatTries=0;
 const mock=t.mock.method(TaskJournalStore.prototype,"heartbeat",async()=>{heartbeatTries++;throw new Error("fixture-private-failure");});
 try{
  const task=await kernel.createTask(input("heartbeat-stage-failure"),access);
  await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"heartbeat-stage-failure",reasoner:async()=>{modelCalls++;dispatched.resolve();return finish.promise;}},access);await dispatched.promise;
  let done=await kernel.readTask(task.id);for(let i=0;i<100&&done.status==="running";i++){await delay(40);done=await kernel.readTask(task.id);}
  assert.equal(done.status,"failed");assert.equal(done.error,"task_heartbeat_persist_failed");assert.equal(heartbeatTries,1);assert.equal(done.usage.modelCalls,1);assert.equal(modelCalls,1);
 }finally{mock.mock.restore();finish.resolve(reply());await kernel.close();await rm(directory,{recursive:true,force:true});}
});
