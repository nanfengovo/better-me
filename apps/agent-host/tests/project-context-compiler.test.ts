import assert from "node:assert/strict";
import test from "node:test";
import { compactDirectoryReceipts, compileProjectContext, contextJournal, projectContextBudgetFromEnvironment } from "../src/kernel/project-context-compiler.js";
import { digest } from "../src/tasks/evidence.js";
import type { ProjectStore } from "../src/kernel/project-understanding.js";

const receipt=(call:number,path:string)=>({call,operation:"read",request:{operation:"read",grantId:"fixture",path},evidenceIds:[`e${call}`],result:{truncated:false}});
const fixture=(recent:unknown[],start=0,floor=0)=>({recent,projectState:{recentContextFloor:floor,investigationStart:start}} as ProjectStore);

test("context capacity is an explicit validated Host setting",()=>{
  assert.equal(projectContextBudgetFromEnvironment({}).maxEstimatedInputTokens,64000);
  assert.equal(projectContextBudgetFromEnvironment({BETTERME_PROJECT_CONTEXT_ESTIMATED_TOKENS:"120000"}).maxEstimatedInputTokens,120000);
  assert.throws(()=>projectContextBudgetFromEnvironment({BETTERME_PROJECT_CONTEXT_MAX_BYTES:"Infinity"}),/invalid_project_context_budget_configuration/);
  assert.throws(()=>projectContextBudgetFromEnvironment({BETTERME_PROJECT_CONTEXT_RECEIPTS:"101"}),/invalid_project_context_budget_configuration/);
});

test("context projection archives full provider outputs and prior receipts without altering the journal",()=>{
  const raw="ARCHIVED_PROVIDER_PROSE_DO_NOT_REPLAY".repeat(4000), exactReceipt=receipt(7,"新资料.cs");
  const store=fixture([receipt(1,"old.cs"),{kind:"project_understanding_output",output:raw},exactReceipt,{kind:"project_understanding_rejected",turn:2,code:"unknown_evidence",validation:raw}],2);
  const frozen=structuredClone(store.recent),journal=contextJournal(store);assert.deepEqual(journal.rows,[exactReceipt,{kind:"project_understanding_rejected",turn:2,code:"unknown_evidence"}]);
  const mandatory="  本人原文，保留😀\r\n  ";
  const compiled=compileProjectContext(store,(rows,metadata)=>JSON.stringify({mandatory,rows,metadata}),"schema",{maxTextBytes:10_000,maxEstimatedInputTokens:10_000,maxJournalReceipts:1});
  assert.ok(compiled.prompt);const payload=JSON.parse(compiled.prompt!);assert.equal(payload.mandatory,mandatory);assert.equal(payload.metadata.archivedModelOutputs,1);assert.equal(payload.metadata.priorTurnReceipts,1);assert.equal(payload.metadata.omittedReceipts,1);assert.equal(payload.rows[0].code,"unknown_evidence");assert.ok(!compiled.prompt!.includes(raw));assert.deepEqual(store.recent,frozen);
});

test("planner uses actual reported input density when present and refuses oversized mandatory text rather than clipping it",()=>{
  const store=fixture([{kind:"project_context_receipt",planned:true,modelCall:1,textBytes:1000},{kind:"project_understanding_output",providerCallOrdinal:1,providerObservation:{inputTokens:1500,outputTokens:2,wallMs:10},output:"private"},receipt(2,"recent.txt")]);
  const mandatory="精确原文".repeat(300),render=(rows:unknown[],metadata:unknown)=>JSON.stringify({mandatory,rows,metadata});
  const compiled=compileProjectContext(store,render,"protocol schema",{maxTextBytes:20_000,maxEstimatedInputTokens:100,maxJournalReceipts:24});
  assert.equal(compiled.prompt,undefined);assert.equal(compiled.receipt.fits,false);assert.equal(compiled.receipt.estimateMethod,"provider-calibrated-estimate");assert.ok(compiled.receipt.estimatedInputTokens>compiled.receipt.textBytes);assert.equal(compiled.receipt.journal?.includedReceipts,0);
  const quote=compileProjectContext(store,render,"schema",{maxTextBytes:100,maxEstimatedInputTokens:1000,maxJournalReceipts:24},mandatory);assert.equal(quote.prompt,undefined);assert.equal(quote.receipt.mode,"quote");
});

test("revoked journal rows are neither replayed nor used for historical calibration",()=>{
  const store=fixture([{kind:"project_context_receipt",planned:true,modelCall:1,textBytes:10},{kind:"project_understanding_output",providerCallOrdinal:1,providerObservation:{inputTokens:1000},output:"REVOKED"},receipt(2,"active.cs")],2,2);
  const compiled=compileProjectContext(store,(rows,metadata)=>JSON.stringify({rows,metadata}),"schema");assert.ok(compiled.prompt);assert.doesNotMatch(compiled.prompt!,/REVOKED/);assert.equal(compiled.receipt.estimateMethod,"offline-byte-estimate");assert.equal(compiled.receipt.journal?.archivedModelOutputs,0);
});

test("only exact active directory inventory receipts become lossless references; other rows stay intact",()=>{
  const entries=Array.from({length:60},(_,i)=>({path:`项目记录/fixture-${i}.md`,kind:"file"}));
  const list=(grantId:string,path:string,result:unknown)=>({call:1,operation:"list",request:{operation:"list",grantId,path},evidenceIds:[],result});
  const exact=list("active","",{entries,truncated:false});
  const changed=list("active","",{entries:entries.slice(1),truncated:false});
  const truncated=list("active","",{entries,truncated:true});
  const revoked=list("revoked","",{entries,truncated:false});
  const failed=list("active","",{entries,truncated:false,error:{code:"fixture"}});
  const wrongPath=list("active","different",{entries,truncated:false});
  const store={...fixture([exact,changed,truncated,revoked,failed,wrongPath]),task:{project:{grants:[{id:"active"},{id:"revoked",revokedAt:"now"}]}},projectState:{...fixture([]).projectState,directories:[{grantId:"active",path:"",version:digest(entries),at:1,entries,truncated:false},{grantId:"revoked",path:"",version:digest(entries),at:1,entries,truncated:false}]}} as ProjectStore;
  const original=structuredClone(store);const projection=compactDirectoryReceipts(store,store.recent as Record<string,unknown>[]);
  assert.equal(projection.count,1);assert.deepEqual(projection.rows.slice(1),[changed,truncated,revoked,failed,wrongPath]);
  assert.deepEqual((projection.rows[0]!.result as Record<string,unknown>).directoryObservation,{grantId:"active",path:"",version:digest(entries)});
  assert.equal(Object.hasOwn(projection.rows[0]!.result as object,"entries"),false);
  assert.deepEqual(store,original);
  const render=(rows:unknown[],metadata:unknown)=>JSON.stringify({directories:store.projectState!.directories,rows,metadata});
  const budget={maxTextBytes:100_000,maxEstimatedInputTokens:100_000,maxJournalReceipts:24};
  const compact=compileProjectContext(store,render,"schema",budget);
  const expanded=compileProjectContext(store,render,"schema",{...budget,directoryReceipts:"expanded"});
  assert.equal(compact.receipt.expandedTextBytes,expanded.receipt.textBytes);
  assert.equal(compact.receipt.savedTextBytes,expanded.receipt.textBytes-compact.receipt.textBytes);
  assert.ok(compact.receipt.savedTextBytes>1000);assert.equal(compact.receipt.journal?.includedReceipts,6);
  // At the compacted byte ceiling, keep the entire journal rather than
  // evicting a complete relevant receipt because the inventory appeared twice.
  const tight={...budget,maxTextBytes:compact.receipt.textBytes};
  assert.equal(compileProjectContext(store,render,"schema",tight).receipt.journal?.includedReceipts,6);
  assert.ok(compileProjectContext(store,render,"schema",{...tight,directoryReceipts:"expanded"}).receipt.journal!.includedReceipts<6);
});

test("project context advances its optional journal window in batches and preserves the underlying receipts", () => {
  const recent = Array.from({ length: 11 }, (_, index) => receipt(index + 1, `item-${index + 1}.txt`));
  const policy = { maxTextBytes: 10_000, maxEstimatedInputTokens: 10_000, maxJournalReceipts: 8 };
  function calls(count: number) {
    const store = fixture(recent.slice(0, count));
    const result = compileProjectContext(store, rows => JSON.stringify(rows), "schema", policy);
    assert.equal(store.recent.length, count);
    assert.ok(result.prompt);
    return (JSON.parse(result.prompt) as Array<{ call: number }>).map(row => row.call);
  }
  assert.deepEqual(calls(8), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(calls(9), [3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(calls(10), [3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(calls(11), [5, 6, 7, 8, 9, 10, 11]);
});
