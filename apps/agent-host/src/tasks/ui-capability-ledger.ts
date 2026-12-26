import {createHmac,randomBytes} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {
 UiCohortInputSchema,UiObservationInputSchema,UiStoredObservationSchema,shadowUiCohort,
 type UiCohortInput,type UiStoredObservation,
} from "./ui-capability-observation.js";

const DAYS=30*24*60*60_000;
const MAX_ROWS=200,MAX_DEDUP=4096,MAX_ROW_BYTES=4096;
const DB_VERSION=1;
const fileError="unsafe_ui_capability_store";
function privateFile(file:string){
 const stat=fs.lstatSync(file,{throwIfNoEntry:false});
 if(stat&&(!stat.isFile()||stat.nlink!==1||process.platform!=="win32"&&(stat.mode&0o077)!==0))throw Error(fileError);
}
const ordered=(v:UiCohortInput["required"])=>v===null?null:[...v].sort();

/** Independent owner-local shadow ledger. Reuses the same SQLite/owner
 * sentinel/private-file conventions as TaskExecutionJournal/SqliteEvalStore,
 * not their replay cursors/payloads. Never read whole execution journals or
 * model output as statistical inputs. */
export class UiCapabilityLedger {
 private readonly db:DatabaseSync;
 private salt:string;
 private closed=false;
 constructor(readonly ownerId:string,directory:string,private readonly now=()=>Date.now()){
  if(!ownerId||ownerId.length>200||!path.isAbsolute(directory))throw Error(fileError);
  const resolved=path.normalize(directory);
  const absolute=process.platform==="darwin"&&/^\/(?:tmp|var)(?:\/|$)/u.test(resolved)?"/private"+resolved:resolved;
  fs.mkdirSync(absolute,{recursive:true,mode:0o700});
  const stat=fs.lstatSync(absolute);
  if(!stat.isDirectory()||fs.realpathSync(absolute)!==absolute||process.platform!=="win32"&&(stat.mode&0o077)!==0)throw Error(fileError);
  const file=path.join(absolute,"ui-capability.sqlite");
  for(const suffix of ["","-journal","-wal","-shm"])privateFile(file+suffix);
  try{fs.closeSync(fs.openSync(file,"wx",0o600));}catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;privateFile(file);}
  this.db=new DatabaseSync(file,{allowExtension:false});
  try{
   this.db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON;");
   const version=this.db.prepare("PRAGMA user_version").get()?.user_version;
   if(version!==0&&version!==DB_VERSION)throw Error("ui_capability_store_version_unknown");
   if(version===0){
    if(this.db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get())throw Error("ui_capability_store_version_unknown");
    this.db.exec(`BEGIN IMMEDIATE; CREATE TABLE owner (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, salt TEXT NOT NULL, cleared_at INTEGER NOT NULL);
      CREATE TABLE seen (id TEXT PRIMARY KEY, event_at INTEGER NOT NULL, body_hash TEXT NOT NULL);
      CREATE TABLE first_author (run_key TEXT PRIMARY KEY, event_at INTEGER NOT NULL);
      CREATE TABLE observations (id TEXT PRIMARY KEY, cohort TEXT NOT NULL, event_at INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE INDEX observations_cohort ON observations(cohort,event_at);
      PRAGMA user_version=1;`);
    // Atomic owner claim with schema creation; concurrent opens cannot
    // populate an interim ownerless database.
    this.db.prepare("INSERT INTO owner VALUES(1,?,?,-1)").run(ownerId,randomBytes(32).toString("hex"));
    this.db.exec("COMMIT");
   }
   const row=this.db.prepare("SELECT owner,salt FROM owner WHERE id=1").get();
   if(row?.owner!==ownerId)throw Error("ui_capability_owner_mismatch");
   if(typeof row.salt!=="string"||!/^[a-f0-9]{64}$/u.test(row.salt))throw Error(fileError);
   this.salt=row.salt;
  }catch(e){this.db.close();throw e;}
 }
 private assert(owner:string){
  if(owner!==this.ownerId)throw Error("ui_capability_owner_mismatch");
  if(this.closed)throw Error("ui_capability_closed");
 }
 private checkEpoch(){
  const row=this.db.prepare("SELECT salt,cleared_at FROM owner WHERE id=1").get();
  if(row?.salt!==this.salt||typeof row.cleared_at!=="number")throw Error("ui_capability_store_epoch_changed");
  return row.cleared_at;
 }
 private key(namespace:string,value:unknown){
  return createHmac("sha256",Buffer.from(this.salt,"hex")).update(JSON.stringify([namespace,value])).digest("hex");
 }
 private cohort(v:UiCohortInput){
  // Distinct owner salt, actual runtime identity and exact contract version
  // tuple. Never store the strings or use public credentials/settings hashes.
  const key=this.key("ui-cohort-v1",{runtime:v.runtime,route:v.route,routeBasis:v.routeBasis,required:ordered(v.required),experiment:v.experiment});
  const r=v.runtime;
  const identityKnown=Boolean(r.executorId&&r.actualModelId&&r.adapterVersion&&r.authorProtocolVersion&&r.catalogVersion&&r.verifierVersion&&
    r.providerLane!=="unknown"&&r.actualEffort!=="unknown"&&r.runtimeTier!=="unknown"&&r.location!=="unknown"&&v.route!=="unknown"&&v.required!==null);
  return {key,identityKnown};
 }
 record(owner:string,raw:unknown):"recorded"|"duplicate"|"expired"{
  this.assert(owner);
  const parsed=UiObservationInputSchema.safeParse(raw);
  if(!parsed.success)throw Error("ui_capability_observation_invalid"); // don't print raw provider/model/user fields
  const v=parsed.data,now=this.now();
  if(!Number.isSafeInteger(now)||now<0||v.eventAt>now+60_000)throw Error("ui_capability_observation_time_invalid");
  if(v.eventAt<now-DAYS)return "expired";
  const {taskId,generation,turn,runtime:_runtime,...rest}=v;
  const cohort=this.cohort(v);
  const runKey=this.key("ui-turn-v1",[taskId,generation,turn]);
  const id=this.key("ui-observation-v1",[runKey,rest.kind,rest.kind==="attempt"?rest.call:null]);
  const body=JSON.stringify(UiStoredObservationSchema.parse({...rest,required:ordered(v.required),runKey,cohortKey:cohort.key,identityKnown:cohort.identityKnown}));
  if(Buffer.byteLength(body)>MAX_ROW_BYTES)throw Error("ui_capability_observation_budget");
  const digest=this.key("ui-observation-body-v1",body);
  this.db.exec("BEGIN IMMEDIATE");
  try{
   if(v.eventAt<=this.checkEpoch()){this.db.exec("COMMIT");return "expired";}
   this.db.prepare("DELETE FROM first_author WHERE event_at<?").run(now-DAYS);
   this.db.prepare("DELETE FROM observations WHERE event_at<?").run(now-DAYS);
   this.db.prepare("DELETE FROM seen WHERE event_at<?").run(now-DAYS);
   const prev=this.db.prepare("SELECT body_hash FROM seen WHERE id=?").get(id);
   if(prev){
    if(prev.body_hash!==digest)throw Error("ui_capability_observation_conflict");
    this.db.exec("COMMIT");return "duplicate";
   }
   // Keep duplicate tombstones even when the shorter observation window
   // evicts rows. On saturation, fail closed rather than double-count.
   if(Number(this.db.prepare("SELECT count(*) AS n FROM seen").get()?.n)>=MAX_DEDUP)throw Error("ui_capability_dedup_capacity");
   if(rest.kind==="attempt"&&rest.firstAuthorAttempt===true){
    if(this.db.prepare("SELECT run_key FROM first_author WHERE run_key=?").get(runKey))throw Error("ui_capability_first_author_conflict");
    this.db.prepare("INSERT INTO first_author VALUES(?,?)").run(runKey,v.eventAt);
   }
   this.db.prepare("INSERT INTO seen VALUES(?,?,?)").run(id,v.eventAt,digest);
   this.db.prepare("INSERT INTO observations VALUES(?,?,?,?)").run(id,cohort.key,v.eventAt,body);
   this.db.prepare("DELETE FROM observations WHERE id IN (SELECT id FROM observations ORDER BY event_at DESC,id DESC LIMIT -1 OFFSET ?)").run(MAX_ROWS);
   this.db.exec("COMMIT");return "recorded";
  }catch(e){this.db.exec("ROLLBACK");throw e;}
 }
 shadow(owner:string,rawFilter:unknown){
  this.assert(owner);
  this.checkEpoch();
  const checked=UiCohortInputSchema.safeParse(rawFilter);
  if(!checked.success)throw Error("ui_capability_filter_invalid");
  const cohort=this.cohort(checked.data),now=this.now();
  const observations=this.db.prepare("SELECT body FROM observations WHERE cohort=? AND event_at>=? AND event_at<=? ORDER BY event_at,id LIMIT ?").all(cohort.key,now-DAYS,now+60_000,MAX_ROWS);
  const rows:UiStoredObservation[]=observations.map(row=>{
   if(typeof row.body!=="string"||Buffer.byteLength(row.body)>MAX_ROW_BYTES)throw Error(fileError);
   const parsed=UiStoredObservationSchema.safeParse(JSON.parse(row.body));
   if(!parsed.success||parsed.data.cohortKey!==cohort.key)throw Error(fileError);
   return parsed.data;
  });
  return shadowUiCohort(rows,cohort.identityKnown);
 }
 /** Explicit owner-local deletion; caller must stop pending telemetry work.
  * Old receipts at/before clear are ignored; stale open handles fail closed. */
 clear(owner:string){
  this.assert(owner);
  const salt=randomBytes(32).toString("hex"),now=this.now();
  if(!Number.isSafeInteger(now)||now<0)throw Error("ui_capability_observation_time_invalid");
  this.db.exec("BEGIN IMMEDIATE");
  try{
   const watermark=Math.max(this.checkEpoch(),now);
   this.db.exec("DELETE FROM observations; DELETE FROM seen; DELETE FROM first_author;");
   this.db.prepare("UPDATE owner SET salt=?,cleared_at=? WHERE id=1").run(salt,watermark);
   this.db.exec("COMMIT");this.salt=salt;
  }catch(e){this.db.exec("ROLLBACK");throw e;}
 }
 close(){if(this.closed)return;this.closed=true;this.db.close();}
}
