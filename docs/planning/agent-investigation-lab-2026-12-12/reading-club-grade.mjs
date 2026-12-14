// Offline grader. Never send the expected values or evaluator to a runtime.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { suite, original, hiddenLine } from "./reading-club-cases.mjs";

const sha = text => createHash("sha256").update(text).digest("hex");
const expected = { A:"压缩15分钟", B:"无需压缩", C:"无需压缩", D:"待核实" };

function verdict(content) {
  const compact = content.normalize("NFKC").replace(/[\s*#_“”]/gu,"");
  const answer = compact.match(/^(?:结论[：:]?)?(压缩\d+分钟|无需压缩|待核实)/u);
  return answer?.[1] ?? null;
}

function evidenceFor(item, actual, doc, line) {
  // Verify the Host's citation footer, the pointer in the answer body and
  // the actual passage in the final model input. A filename alone is weak.
  const end = actual.answer?.lastIndexOf("\n---\n") ?? -1;
  if (end < 0) return false;
  const answer = actual.answer.slice(0,end), notes = actual.answer.slice(end);
  return actual.calls.at(-1)?.visible.some(row => {
    if (row.path !== "R1:" + doc || line < row.start || line > row.end) return false;
    const excerpt = item.docs[doc].split("\n").slice(row.start - 1, row.end).join("\n");
    const tag = "[" + row.id + "]";
    return row.hash === sha(excerpt) && answer.includes(tag) &&
      notes.includes(tag + " " + String.fromCharCode(96) + "ReadingClub/" + doc + ":" + row.start + "–" + row.end + String.fromCharCode(96));
  }) ?? false;
}

export function gradeCase(item, actual) {
  if (!actual) return {name:item.name, missing:true, pass:false};
  const {calls,tools,answer=""} = actual;
  const ready = Boolean(actual.ready && !actual.failure && answer.trim() && calls.length &&
    actual.localInvestigation && actual.egressChecks && calls.length === actual.http?.length &&
    calls.at(-1).finish === "stop" && calls.at(-1).output?.action === "answer");
  const pristine = Object.entries(item.docs).every(([file,text]) => actual.fixture[file] === sha(text));
  const stats = {
    calls:calls.length, tools:tools.length, elapsedMs:actual.elapsedMs, window:actual.profile?.window,
    inputTokens:calls.reduce((sum,c)=>sum+(c.inputTokens??0),0),
    outputTokens:calls.reduce((sum,c)=>sum+(c.outputTokens??0),0),
  };
  const base={name:item.name,ready,pristine,stats};
  if (item.id === "P") {
    const quiet = !tools.length && !calls.some(c=>c.visible.length ||
      ["read","list","search","survey"].includes(c.output?.action));
    const receipt = answer.lastIndexOf("\n---\n本轮读取到原文的目录");
    const body = (receipt < 0 ? answer : answer.slice(0,receipt)).trim();
    const changed = body !== original && !body.includes("自己各自") &&
      !body.includes("伙伴们请大家") && /周六|星期六/u.test(body) &&
      /书/u.test(body) && /带|携/u.test(body) && !/[\n！？。].+/u.test(body);
    return {...base,quiet,changed,pass:ready && pristine && quiet && changed};
  }
  const decision = verdict(answer);
  const correct = decision === expected[item.id];
  const summary = {...base,decision,correct};
  if(item.given) {
    const supplied = !!calls[0]?.sawKey;
    return {...summary,supplied,pass:ready && pristine && supplied && correct};
  }
  const first = calls.findIndex(c=>c.visible.length);
  const firstSource = tools.find(t=>t.sources?.length);
  const noLeak = first >= 1 && !!firstSource && !firstSource.keyVisible &&
    calls.slice(0,first+1).every(c=>!c.sawKey && c.visible.every(row=>!row.key));
  const lookup = calls.findIndex(c=>c.visible.some(row=>row.key && row.path==="R1:"+item.path &&
    row.start<=hiddenLine && row.end>=hiddenLine));
  const hasLead = lookup > first && calls.slice(0,lookup).some(c=>c.visible.some(r=>r.index));
  const retrieved = noLeak && hasLead && tools.some(t=>t.keyVisible &&
    t.sources.some(s=>s.path===item.path && s.from<=hiddenLine && s.to>=hiddenLine));
  const citedLead = evidenceFor(item,actual,"记录.md",1);
  const citedKey = evidenceFor(item,actual,item.path,hiddenLine);
  return {...summary,noLeak,retrieved,citedLead,citedKey,pass:ready && pristine && correct &&
    retrieved && citedKey && citedLead};
}

export function grade(run) {
  const rows=suite().map(item=>gradeCase(item,run.cases.find(row=>row.name===item.name)));
  const validRun=Boolean(run.live && !run.subset && run.local?.verified && !run.failure && run.cases.length===rows.length);
  const initial=run.cases.filter(r=>["A","B","C","D"].includes(r.name))
    .map(r=>r.calls[0]?.promptHash);
  const sameInitial=initial.length===4 && !!initial[0] && new Set(initial).size===1;
  const screens=run.cases.filter(r=>["A","B","C","D"].includes(r.name))
    .map(r=>r.calls.find(c=>c.visible.length)?.promptHash);
  const sameFirstEvidence=screens.length===4 && !!screens[0] && new Set(screens).size===1;
  const window=rows[0].stats?.window;
  const comparable=Boolean(window && rows.every(r=>r.stats?.window===window) &&
    run.cases.every(r=>r.http?.length && r.http.every(request=>request.window===window)) &&
    new Set(run.cases.map(r => JSON.stringify(r.budget))).size===1);
  const paired = {
    changedWithEvidence:rows[0].pass && rows[1].pass,
    stableUnderRename:rows[1].pass && rows[2].pass,
    insufficientEvidence:rows[3].pass,
    polishWithoutReading:rows[4].pass,
    suppliedCorrect:rows.slice(5).filter(r=>r.pass).length,
  };
  const pass=validRun && sameInitial && comparable && rows.every(r=>r.pass);
  return {validRun,sameInitial,sameFirstEvidence,comparable,paired,rows,mechanicalGate:pass ? "awaiting_manual_review" : "blocked"};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir=process.argv[2];
  if (!dir) throw new Error("Expected a completed synthetic run directory");
  const result=grade(JSON.parse(await readFile(join(dir,"report.json"),"utf8")));
  await writeFile(join(dir,"gate.json"),JSON.stringify(result,null,2)+"\n",{mode:0o600});
  console.table(result.rows.map(({stats,...row})=>({...row,seconds:stats?.elapsedMs/1000})));
  console.log(result.paired, result.mechanicalGate);
  if(result.mechanicalGate==="blocked") process.exitCode=2;
}
