import { z } from "zod";
import { isImplementationEvidencePath } from "@better-me/agent-contracts";
import { CareerTaskError } from "../tasks/evidence.js";
import { questionKey } from "./interview-grounding.js";
import { practiceBudget, practiceText as text } from "./local-practice-budget.js";
import { projectPrivate, projectProtocol, protocolState, type projectContext, type ProjectStore } from "./project-understanding.js";

type Request = {grantId:string; operation:"list"|"read"; path:string};

/** Keep the general protocol for remote, large, paged or quotation reviews.
 * In a small local investigation the model selects from broker observations,
 * never writes a path, and can't turn a directory into a source read. */
export function localProjectTurn(s:ProjectStore,projection:ReturnType<typeof projectContext>,tools:number,window:number) {
  const state=protocolState(s);
  const grants=state.session.grants.filter(x=>!x.revokedAt);
  if (!grants.length || grants.some(g=>g.provider||g.scope) || projectPrivate(s).quoteRequest ||
    projection.retrieval.requestedPageEvidenceIds.length) return;
  const directories=state.directories?.filter(row=>grants.some(g=>g.id===row.grantId))??[];
  if(directories.some(row=>row.truncated)) return;
  const files=projection.evidence.filter(item=>item.grantId!=="conversation");
  const seen=(grantId:string,path:string)=>files.some(f=>f.grantId===grantId&&f.path===path)||
    directories.some(d=>d.grantId===grantId&&d.path===path);
  const choices=new Map<string,Request>();
  function offer(grantId:string,path:string,operation:Request["operation"]){
    if(tools>0&&!seen(grantId,path))choices.set("F"+(choices.size+1),{grantId,path,operation});
  }
  for(const grant of grants){
    if(grant.id.startsWith("file_grant_"))offer(grant.id,grant.label,"read");
    else offer(grant.id,"","list");
  }
  for (const dir of directories) for (const entry of dir.entries)
    offer(dir.grantId,entry.path,entry.kind==="directory"?"list":"read");
  if(!files.length&&!choices.size)return;
  const available=Object.fromEntries([...choices].map(([key,{grantId,path,operation}])=>
    [key,{root:grants.find(g=>g.id===grantId)!.label,path,operation}]));
  const refs=new Map(files.map((item,i)=>["S"+(i+1),item]));
  const sources=Object.fromEntries([...refs].map(([key,{path,excerpt}])=>[key,{path,excerpt}]));
  const messages=projectProtocol(s).contextMessages(state).map(({role,text,question})=>({role,text,question:question?.text}));
  const asked=messages.flatMap(m=>m.question?[m.question]:[]);
  const latest=messages.filter(m=>m.role==="user").at(-1)?.text;
  const maxReads=Math.min(tools,choices.size,8);
  const read=z.strictObject({read:z.array(z.enum([...choices.keys()])).min(1).max(Math.max(1,maxReads))});
  const ref=z.enum([...refs.keys()]);
  const reply=z.strictObject({summary:text,observations:z.array(z.strictObject({source:ref,finding:text})).min(1).max(5),
    boundary:text,topic:text.max(60),basis:ref,question:text.regex(/^[^?？\n]+[?？]$/),ready:z.boolean()});
  const task=files.length?
    "每条观察只写一项具体机制和来源，精简到一句话。boundary 只写无法证实的范围。topic 为一个具体机制的短标题，basis 优先引用对应实现文件。不要把项目成果归给个人。question 仅一句中立问句，不能预设本人做过。"+
      (asked.length?"分工已问过，严禁重复。只针对 latestAnswer 提到的一项动作追问具体规则或验证方法。已足够提交本人核对才设 ready=true。":"选择一个具体机制，问本人是否参与过、亲手做过哪一步。ready=false。"):
    "从 available 选相关编号。先列目录，再选择实现文件与对应测试一起读取。不要重复选择。";
  const prompt=JSON.stringify({objective:s.task.objective,project:state.session.label,
    source:messages.some(m=>m.text===state.session.sourceText)?undefined:state.session.sourceText,
    messages,available,maxReads,sources,
    ...(asked.length?{avoidRepeating:asked,latestAnswer:latest}:{}),task,
    ...(projectPrivate(s).execution?.repairs?{repair:"禁止重复过去的问题，改问一个尚未确认的技术细节。"}:{})});
  const form=!files.length?read:!choices.size?reply:z.union([reply,read]);
  const schema=practiceBudget("local_project_understanding",window,prompt,form,files.length?480:96);
  if(!schema)return;
  return {schema,prompt,decode(raw:string){
    const value=form.parse(JSON.parse(raw));
    if("read" in value){
      const requests=[...new Set(value.read)].map(key=>choices.get(key)!);
      return JSON.stringify({kind:"read",requests});
    }
    const {summary,observations,boundary,topic,basis,question}=value;
    const ready=asked.length>0 && value.ready;
    if(!ready&&asked.some(prior=>questionKey(question)===questionKey(prior)))
      throw new CareerTaskError("project_question_repeated",422);
    const id="project-"+state.session.turnCount;
    const claims=observations.map(({source,finding},i)=>{
      const file=refs.get(source)!;
      return {id:id+"-"+i,text:finding,kind:isImplementationEvidencePath(file.path)?"source":"documentation",evidenceIds:[file.id]};
    });
    const lead={id,category:"responsibility",title:topic,hypothesis:observations.find(x=>x.source===basis)?.finding??topic,
      question,options:[],evidenceIds:[refs.get(basis)!.id]};
    return JSON.stringify({kind:"reply",message:summary,understanding:{summary,terms:[],boundaries:[boundary],claims,
      unknowns:ready?[]:[question],contributionLeads:ready?[]:[lead]},
      question:ready?undefined:{id,text:question,why:topic,options:[]},readyForConfirmation:ready});
  }};
}
