import { z } from "zod";
import { evidencePassages } from "./evidence-retrieval.js";
import type { CareerTaskEvidence, JdMatchTask } from "@better-me/agent-contracts";
import { CareerTaskError } from "../tasks/evidence.js";
import { localJdInstructions } from "./model-protocol.js";
import { jdMatchContext, jdMatchItems, supportsJdItem } from "./jd-match.js";
import type { DecisionBudgetHint } from "./budget-controller.js";

const line = z.string().trim().min(1);
const item = z.object({source: line, text: line, why: line}).strict();
const reportFields = z.object({score:z.number().min(0).max(100),summary:line,questions:z.array(line).min(3).max(4)}).strict();
const read = z.object({kind:z.literal("read_evidence"),handle:line,offset:z.number().int().nonnegative(),length:z.number().int().positive().max(4000)}).strict();

function record(properties:Record<string,unknown>) {
  return {type:"object",properties,required:Object.keys(properties),additionalProperties:false};
}
const text={type:"string",minLength:1};
/** Only the wire uses short references. The journal keeps the original response;
 * decoding rebinds the exact, turn-local evidence before ordinary JD validation. */
export function localJdTurn(task:JdMatchTask,recent:unknown[],budget:DecisionBudgetHint,window:number) {
  const minReply = 220 + jdMatchItems(task).length * 95 + (task.matching.reportRequested ? 400 : 0);
  if (window < 512 || minReply > Math.min(window,4096)) throw new CareerTaskError("local_chat_context_limit",422);
  const pageChars = Math.min(2400,Math.floor(window / 8));
  const passages = task.evidence.flatMap(item => evidencePassages(item,pageChars));
  const {evidence,evidenceManifest}=jdMatchContext({...task,evidence:passages},recent);
  const requested = recent.slice().reverse().find((row): row is {evidenceId:string} =>
    typeof row === "object" && row !== null && "kind" in row && row.kind === "jd_match_read");
  // Keep a requested page first. Only move whole lower-ranked passages back
  // to the manifest. Neither the JD nor an exposed quote may be truncated.
  const selected = evidence.slice().sort((a,b) =>
    Number(b.id === requested?.evidenceId) - Number(a.id === requested?.evidenceId));
  for (;;) {
    const turn = buildWire(task,recent,budget,window,selected,evidenceManifest);
    const input = Math.ceil(Buffer.byteLength(localJdInstructions + turn.prompt) / 2) + 160;
    const replyTokens = Math.min(4096,window - input - 256);
    if (replyTokens >= minReply) {
      return {...turn, evidence:selected, schema:{...turn.schema,replyTokens}};
    }
    if (selected.length <= 1 || selected.at(-1)?.id === requested?.evidenceId) {
      throw new CareerTaskError("local_chat_context_limit",422);
    }
    selected.pop();
  }
}

function buildWire(task:JdMatchTask,recent:unknown[],budget:DecisionBudgetHint,window:number,
  evidence:CareerTaskEvidence[],evidenceManifest:ReturnType<typeof jdMatchContext>["evidenceManifest"]) {
  const requirements=jdMatchItems(task);
  const maxRead = Math.min(4000,Math.floor(window / 8));
  const byKey = new Map<string,CareerTaskEvidence>();
  const editable = new Set(task.matching.allowedProfileEntryIds);
  const canEdit = (ref:CareerTaskEvidence) => ref.kind==="resume" && editable.has(ref.label)
    && ref.excerpt === task.matching.sessionClaims[ref.label];
  const facts=Object.fromEntries(evidence.map((source,i)=>{
    const key="E"+(i+1);
    const contextOnly = !requirements.some(jdItem => supportsJdItem(jdItem,source.label,source.excerpt));
    if(!contextOnly) byKey.set(key,source);
    const scope=source.excerpt.match(/预发布|预生产|压测|仿真|模拟环境|测试环境|测试库|沙盒|\b(?:staging|pre[- ]?production|benchmark|sandbox|test environment)\b/gi);
    return [key,{original:source.excerpt,...(scope?{keepVerbatim:scope}:{}),editable:canEdit(source),...(contextOnly?{contextOnly:true}:{})}];
  }));
  const pages = budget.mode==="closing"?[]:evidenceManifest.filter(entry=>!evidence.some(e=>
    e.sourceId===entry.sourceId && e.startOffset===0 && e.endOffset===entry.sourceLength
  )).map(({handle,label,sourceLength})=>({handle,label,sourceLength}));
  const report=task.matching.reportRequested;
  const row=(jdItem:string)=>{
    const keys=[...byKey].filter(([,ref])=>supportsJdItem(jdItem,ref.label,ref.excerpt)).map(([key])=>key);
    return record({source:{type:"string",enum:["gap",...keys]},why:text,text});
  };
  const entries=requirements.map((value,i)=>["R"+(i+1),value] as const);
  const shape=record({
    ...Object.fromEntries(entries.map(([key,jdItem])=>[key,row(jdItem)])),
    ...(report?{score:{type:"integer",minimum:0,maximum:100},summary:text,questions:{type:"array",items:text,minItems:3,maxItems:4}}:{}),
  });
  const responseSchema=pages.length?{anyOf:[shape,record({kind:{type:"string",enum:["read_evidence"]},
    handle:{type:"string",enum:pages.map(p=>p.handle)},offset:{type:"integer",minimum:0},length:{type:"integer",minimum:1,maximum:maxRead}})]}:shape;
  const lastIssue=recent.slice().reverse().find((event):event is {kind:string;code:string;recoveryHint:string}=>
    typeof event==="object"&&event!==null&&"kind" in event&&event.kind==="jd_match_rejected");
  const prompt=JSON.stringify({objective:task.objective,rawJd:task.matching.rawJd,requirements:Object.fromEntries(entries),
    evidence:facts,reportRequested:!!report,availablePages:pages,...(lastIssue?{repair:lastIssue.recoveryHint}:{}),
    task:"这是一次岗位简历改写。有 keepVerbatim 时必须在 text 逐字保留测量条件，不能省略或替换成线上。先选依据 source，再用 why 指出应该如何调整，最后 text 给出不同于 original 的成稿，调整句式、前置相关技术或成果，不重复原句。没有依据时选 gap 并在 text 中提问。"});
  const schema={mode:"local_jd_match",responseSchema,nativeWindow:window};

  function decode(raw:string) {
    const value=z.record(z.string(),z.unknown()).parse(JSON.parse(raw));
    if(value.kind==="read_evidence"){
      const request=read.parse(value);
      if(request.length>maxRead||!pages.some(p=>p.handle===request.handle))throw new CareerTaskError("jd_evidence_not_granted",422);
      return JSON.stringify(request);
    }
    const proposals=entries.map(([key,jdItem])=>{
      const {source,text:suggestion,why}=item.parse(value[key]);
      const rationale=why.replace(/^E\d+\s+(?=[\u4e00-\u9fff])/, "原文");
      delete value[key];
      if(source==="gap")return {jdItem,evidenceType:"gap",suggestion,rationale,evidenceIds:[]};
      const ref=byKey.get(source);
      if(!ref||!supportsJdItem(jdItem,ref.label,ref.excerpt))throw new CareerTaskError("jd_evidence_not_mounted",422);
      const profileEntryId=canEdit(ref)?ref.label:undefined;
      return {jdItem,evidenceType:"claimed",profileEntryId,suggestion,rationale,evidenceIds:[ref.id]};
    });
    if(!report){
      z.object({}).strict().parse(value);
      return JSON.stringify({kind:"match",proposals});
    }
    const {score,summary,questions}=reportFields.parse(value);
    const seen=new Set<string>();
    const tailoredSuggestions=proposals.flatMap(p=>{
      const id=p.profileEntryId;
      if(!id||seen.has(id)||task.matching.sessionClaims[id]?.trim()===p.suggestion)return [];
      seen.add(id);
      return [{claimId:id,suggestedText:p.suggestion,reason:p.rationale}];
    });
    return JSON.stringify({kind:"match",proposals,report:{matchScore:score,scoreSummary:summary,
      matchingStrengths:proposals.filter(p=>p.profileEntryId).map(p=>p.suggestion),
      missingGaps:proposals.filter(p=>p.evidenceType==="gap").map(p=>p.jdItem+" "+p.suggestion),
      tailoredSuggestions,interviewDefenseTips:questions}});
  }
  return {prompt,schema,decode};
}
