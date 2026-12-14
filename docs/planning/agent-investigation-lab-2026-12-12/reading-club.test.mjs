import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvidenceBroker } from "../../../apps/agent-host/src/understanding/evidence-broker.ts";
import { example, hiddenLine, index, original, suite, selectCases } from "./reading-club-cases.mjs";
import { gradeCase, grade } from "./reading-club-grade.mjs";

const sha = text => createHash("sha256").update(text).digest("hex");

test("all four blinded dossiers hide the applicable reading until a targeted lookup", async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "book-club-proof-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const broker = new EvidenceBroker();
  const cases = suite().slice(0,4);
  assert.equal(new Set(cases.map(c=>c.prompt)).size, 1);
  assert.equal(cases[1].docs["Alpha.txt"], cases[2].docs["Beta.txt"]);
  assert.equal(cases[1].docs["Beta.txt"], cases[2].docs["Alpha.txt"]);
  const screens = [];
  for (const item of cases) {
    for (const [name, text] of Object.entries(item.docs)) await writeFile(join(dir, name), text);
    const grant = await broker.grant(dir);
    const first = await broker.execute(grant,{operation:"search",sample:true,query:item.prompt});
    const screen = first.evidence.map(e=>e.excerpt).sort();
    assert.ok(screen.includes(index));
    assert.ok(!screen.some(x=>x.includes(item.key)));
    screens.push(screen);
    const next = await broker.execute(grant,{operation:"search",query:"QX73"});
    const found = next.evidence.filter(e=>e.excerpt.includes(item.key));
    assert.equal(found.length, 1);
    assert.equal(found[0].path, item.path);
    assert.equal(found[0].startLine, hiddenLine);
  }
  for (const screen of screens) assert.deepEqual(screen, screens[0]);
});

function sample(item) {
  const excerpt = (id, path, line, text) => ({
    id,path:"R1:"+path,start:line,end:line,hash:sha(text),key:text===item.key,index:text===index,
  });
  const lead=excerpt("S1","记录.md",1,index);
  const key=excerpt("S3",item.path,hiddenLine,item.key);
  const answer="无需压缩。校验行显示设备多计十五分钟。[S1] [S3]\n\n---\n"
    + "- [S1] `ReadingClub/记录.md:1–1`\n- [S3] `ReadingClub/"+item.path+":62–62`";
  return {
    name:item.name, ready:true, localInvestigation:true,egressChecks:3,http:[1,2,3],
    calls:[{visible:[]},{visible:[lead]},{visible:[key,lead],sawKey:true,output:{action:"answer"},finish:"stop"}],
    tools:[{sources:[{}],keyVisible:false},{sources:[{path:item.path,from:62,to:62}],keyVisible:true}], answer,
    fixture:Object.fromEntries(Object.entries(item.docs).map(([name,text])=>[name,sha(text)])),
  };
}

test("a correct decision still needs the actual device, matching row, visible hash and citations", () => {
  const item = example("B");
  const report = sample(item);
  assert.equal(gradeCase(item,report).pass,true);
  for (const edit of [
    r=>{r.answer=r.answer.replace("无需压缩","压缩 15 分钟");},
    r=>{r.answer=r.answer.replace("62–62","1–12");},
    r=>{r.answer=r.answer.replace("Alpha.txt","Beta.txt");},
    r=>{r.calls.at(-1).visible[0].hash=sha("QX37 | +30");},
    r=>{r.calls.at(-1).visible.shift();},
    r=>{r.calls[1].visible.push(r.calls[2].visible[0]);},
    r=>{r.tools[0].keyVisible=true;},
    r=>{r.tools[1].sources[0].path="Beta.txt";},
    r=>{r.calls.at(-1).finish="length";},
    r=>{r.answer=r.answer.replace("[S1]","");},
  ]) {
    const changed = structuredClone(report);
    edit(changed);
    assert.equal(gradeCase(item,changed).pass,false);
  }
});

test("polish must preserve the event and change the text without touching the directory", () => {
  const item = example("P");
  const raw = sample(item);
  const clean = {...raw,calls:[{visible:[],output:{action:"answer"},finish:"stop"}],http:[1],tools:[],answer:"请读书会的伙伴们周六带上自己的书。"};
  assert.equal(gradeCase(item,clean).pass,true);
  assert.equal(gradeCase(item,{...clean,answer:clean.answer+"\n\n---\n本轮读取到原文的目录 0/1。"}).pass,true);
  assert.equal(gradeCase(item,{...clean,answer:original}).pass,false);
  assert.equal(gradeCase(item,{...clean,tools:[{}]}).pass,false);
  assert.equal(gradeCase(item,{...clean,calls:[{visible:[],output:{action:"list"},finish:"stop"}]}).pass,false);
});

test("a fully supplied answer needs the row up front and an incomplete pair cannot pass", () => {
  const item = example("B",true);
  const given = sample(item);
  assert.equal(gradeCase(item,given).pass,false);
  given.calls[0].sawKey=true;
  assert.equal(gradeCase(item,given).pass,true);
  const result = grade({live:true,local:{verified:true},cases:[given]});
  assert.equal(result.paired.suppliedCorrect,1);
  assert.equal(result.sameInitial,false);
  assert.equal(result.comparable,false);
  assert.equal(result.mechanicalGate,"blocked");
});

test("a targeted diagnostic keeps suite order, skips unselected cases and cannot be a full batch", () => {
  const {live, selected, subset} = selectCases(["--live","--cases","B-given,P,B"]);
  assert.ok(live && subset);
  assert.deepEqual(selected.map(item=>item.name), ["B","P","B-given"]);
  assert.deepEqual(selectCases([]),{live:false, selected:suite(), subset:false});
  for (const args of [["--cases",""],["--cases","A,A"],["--cases","~/user"],["--live","--cases","A","B"]]) {
    assert.throws(()=>selectCases(args));
  }
});

test("even a perfect nine-case replay only opens manual review and must have matched conditions", () => {
  const cases = suite().map(item => {
    const report = sample(item);
    const decisions = {A:"压缩 15 分钟",B:"无需压缩",C:"无需压缩",D:"待核实"};
    report.answer = report.answer.replace("无需压缩", decisions[item.id] ?? "");
    if (item.given) report.calls[0].sawKey=true;
    if (item.id==="P") {
      report.calls=[{visible:[],output:{action:"answer"},finish:"stop"}];
      report.tools=[];
      report.answer="请读书会的伙伴们周六带上自己的书。";
    }
    report.calls[0].promptHash = "same";
    report.profile = {window:12288};
    report.budget = {maxModelCalls:120};
    report.http = report.calls.map(()=>({window:12288}));
    return report;
  });
  const run = {live:true,local:{verified:true},cases};
  assert.equal(grade(run).mechanicalGate,"awaiting_manual_review");
  for (const edit of [
    r=>{ r.subset=true; },
    r=>{ r.cases.pop(); },
    r=>{ r.cases[1].calls[0].promptHash="different"; },
    r=>{ r.cases[2].http[0].window=4096; },
    r=>{ r.cases[4].budget.maxModelCalls=200; },
    r=>{ r.cases[6].calls[0].sawKey=false; },
    r=>{ r.local.verified=false; },
  ]) {
    const changed = structuredClone(run);
    edit(changed);
    assert.equal(grade(changed).mechanicalGate,"blocked");
  }
});
