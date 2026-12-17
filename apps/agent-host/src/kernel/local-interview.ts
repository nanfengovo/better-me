import { z } from "zod";
import { mockInterviewMode, type MockInterviewTask } from "@better-me/agent-contracts";
import { memoryZones } from "../memory/working-context.js";
import { CareerTaskError } from "../tasks/evidence.js";
import type { DecisionBudgetHint } from "./budget-controller.js";
import { interviewContext, interviewSources } from "./mock-interview.js";
import { practiceBudget, practiceText as text } from "./local-practice-budget.js";

const ask="只写一句简短问句，一个问号，不复述答案，不加引导语。basis 选择依据编号，无依据选 none。考点不是事实。首问必须中立，问候选人亲自做过哪一步，禁止预设其负责。之后针对最新回答只追一个未涉及的判断依据、反例或验证边界。technical 不要求 STAR，behavioral 按 STAR 追问。";
const evaluate="已结束。每个编号仅用同一编号的 question 和 answer 对照评审，具体答到问题给 clear，遗漏给 partial，无依据才给 unsupported。绝不能把后一题的要求用到前一题。basis 选对应简历编号，无对应选 none。gap 指出该回答缺什么或与简历的冲突。improvedExpression 用第一人称，只能重述该回答，保留否定、团队和环境限制，不得借用其他回答。信息不足就保留原话。summary 与 nextSteps 只提练习建议，零回答时说明未评估。";

export function localInterviewTurn(task:MockInterviewTask,recent:unknown[],budget:DecisionBudgetHint,window:number) {
  const evaluating=task.interview.phase==="evaluation";
  const mode=mockInterviewMode(task.interview);
  const track=mode.interviewTrack==="mixed" ? (task.turn%2===1?"technical":"behavioral") : mode.interviewTrack;
  const {evidence,evidenceManifest}=interviewContext(task,recent);
  const sources=interviewSources(task);
  const answers=sources.filter(item=>item.sourceId.startsWith("answer:"));
  const prior=task.conversation.messages;
  const pairs=prior.flatMap((message,i)=>message.role==="user"
    ? [{question:prior[i-1]?.role==="assistant"?prior[i-1]!.content:undefined,answer:message.content}] : []);
  const history=Object.fromEntries(pairs.map((pair,i)=>["A"+(i+1),pair]));
  const last=recent.at(-1) as {kind?:string;turn?:number;phase?:string;evidenceId?:string;recoveryHint?:string}|undefined;
  const repair=last?.kind==="mock_interview_rejected"&&last.turn===task.turn&&last.phase===task.interview.phase ? last.recoveryHint : undefined;
  const retainAnswer=evaluating && mode.interviewLanguage==="zh" &&
    recent.some(entry=>{
      const row=entry as {kind?:string;code?:string;turn?:number;phase?:string}|null;
      return row?.kind==="mock_interview_rejected"&&row.code==="interview_unsupported_rewrite"&&
        row.turn===task.turn&&row.phase===task.interview.phase;
    });
  const rejectedQuestions=recent.flatMap(row=>{
    const item=row as {kind?:string;turn?:number;phase?:string;output?:string}|null;
    if(!repair||item?.kind!=="mock_interview_output"||item.turn!==task.turn||item.phase!==task.interview.phase||!item.output)return [];
    try{
      const question=z.object({question:text.max(500)}).safeParse(JSON.parse(item.output));
      return question.success?[question.data.question]:[];
    }catch{return [];}
  });
  const selected=evidence.filter(item=>!item.sourceId.startsWith("answer:"))
    .sort((a,b)=>Number(b.id===last?.evidenceId)-Number(a.id===last?.evidenceId));
  // Keep all answers and the latest requested page. Whole lower-ranked
  // resume passages may go back to the authorized manifest, never cut quotes.
  for (;;) {
    const claims=Object.fromEntries(selected.map((item,i)=>["C"+(i+1),item.excerpt]));
    const pages=budget.mode==="closing"?[]:evidenceManifest.filter(entry=>!entry.sourceId.startsWith("answer:")&&
      !selected.some(item=>item.sourceId===entry.sourceId&&item.startOffset===0&&item.endOffset===entry.sourceLength))
      .map(({handle,label,sourceLength})=>({handle,label,sourceLength}));
    const prompt=JSON.stringify({objective:task.objective,jd:task.matching.rawJd,focusOnly:task.interview.focus,
      priorCoachingOnly:memoryZones(task),claims,history,track,language:mode.interviewLanguage,repair,avoid:rejectedQuestions,
      ...(pages.length?{availablePages:pages}:{}),phase:task.interview.phase,task:evaluating?(retainAnswer?
        "面试已结束。每个编号只核对同编号问答，答到给 clear，遗漏给 partial，无依据给 unsupported。basis 选对应简历或 none。gap 用一句陈述句指出该回答还需要补充的例子或依据，禁止照抄问题。答非所问时务必标记 partial。summary 和 nextSteps 只写练习建议。系统直接保留每条原答。":evaluate):ask+(pairs.length?" 依据 A"+pairs.length+" 选取一个新角度。直接问技术判断依据，避免主语和归因，不说你如何设计或你如何实现。":" 中性地问本人做过哪一步。")+
        (rejectedQuestions.length?" 必须换个问题，禁止复述 avoid 的问法。使用假设或条件问句，不包含任何已完成动作的前提。":"")});
    const keys=Object.keys(claims);
    const byKey=new Map([...selected,...answers].map((item,i)=>[i<selected.length?"C"+(i+1):"A"+(i-selected.length+1),item]));
    const question=z.strictObject({basis:z.enum([...byKey.keys(),"none"]),question:text.regex(/^[^?？\n]+[?？]$/)});
    const assessment=z.strictObject({basis:z.enum([...keys,"none"]),assessment:z.enum(["clear","partial","unsupported"]),
      gap:text,improvedExpression:text});
    const assessmentForm=retainAnswer?assessment.omit({improvedExpression:true}):assessment;
    const rows=answers.map((_,i)=>"A"+(i+1));
    const receipt=z.strictObject({summary:text,...Object.fromEntries(rows.map(key=>[key,assessmentForm])),nextSteps:z.array(text)});
    const read=z.strictObject({kind:z.literal("read_evidence"),handle:z.enum(pages.map(x=>x.handle)),
      offset:z.number().int().nonnegative(),length:z.number().int().min(1).max(Math.min(4000,Math.floor(window/8)))});
    const form=evaluating?receipt:question;
    const schema=practiceBudget("local_mock_interview",window,prompt,pages.length?z.union([form,read]):form,
      evaluating?250+answers.length*180:180);
    if(schema) return {schema,prompt,evidence:[...selected,...answers],decode(raw:string){
      const value:unknown=JSON.parse(raw);
      if(pages.length&&read.safeParse(value).success)return raw;
      const cite=(key:string)=>key==="none"?[]:[byKey.get(key)!.id];
      if(!evaluating){
        const {question:content,basis}=question.parse(value);
        return JSON.stringify({kind:"question",content,evidenceIds:cite(basis)});
      }
      const {summary,nextSteps,...details}=receipt.parse(value);
      return JSON.stringify({kind:"receipt",receipt:{summary,nextSteps,answers:answers.map((item,i)=>{
        const row=assessmentForm.parse(Reflect.get(details,rows[i]!));
        const {basis,...feedback}=assessment.parse(retainAnswer?{...row,improvedExpression:item.excerpt}:row);
        return {...feedback,answerId:item.sourceId.slice("answer:".length),quote:item.excerpt,evidenceIds:[item.id,...cite(basis)]};
      })}});
    }};
    if (selected.length<=1||selected.at(-1)?.id===last?.evidenceId) throw new CareerTaskError("local_chat_context_limit",422);
    selected.pop();
  }
}
