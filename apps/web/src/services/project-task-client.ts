import { z } from "zod";
import { AgentTaskSchema, ProjectUnderstandingTaskSchema, UnderstandingTurnSchema, careerRuntimeBinding, canBindPreparedProject, type ProjectUnderstandingTask, type CareerRuntimeBinding, type UnderstandingSession, type UnderstandingEvent, type RemoteGrantRequest, type RecordProjectFactInput } from "@better-me/agent-contracts";
import { createTaskTransport, AgentTaskClientError, type TaskClientOptions } from "./agent-task-transport";
import { captureIdentityLease, IdentityBoundaryError } from "../lib/identity";
import type { UnderstandingCreateInput, UnderstandingTurnRequest } from "./understanding-client";
import { assertTaskScope } from "./agent-task-scope";
const one=z.object({task:ProjectUnderstandingTaskSchema});
async function hash(value:unknown){return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value))))].map(byte=>byte.toString(16).padStart(2,"0")).join("");}
/** The kernel journal is authoritative. Legacy project.events is not populated by
 * the task executor; projecting it here prevents a misleading empty activity log. */
export function projectSessionView(task: ProjectUnderstandingTask): UnderstandingSession {
  const events: UnderstandingEvent[] = task.events.map(entry => ({ sequence: entry.sequence, at: entry.at, label: entry.detail,
    kind: entry.kind === "tool_call" || entry.kind === "tool_result" ? "reading" : entry.kind === "question" ? "waiting" : entry.kind === "stopped" ? (task.status === "completed" ? "completed" : task.status === "paused" || task.status === "revoked" ? "cancelled" : "error") : "thinking" }));
  const ledger=task.rootLedger??task;
  const activeGrants=new Set(task.project.grants.filter(grant=>!grant.revokedAt).map(grant=>grant.id));
  const files=new Set(task.project.evidence.filter(item=>activeGrants.has(item.grantId)).map(item=>JSON.stringify([item.grantId,item.path,item.hash]))).size;
  return { ...task.project, ...(canBindPreparedProject(task)?{}:{executionRuntimeBinding:task.runtimeBinding}), ...(task.project.checkpoint?{checkpoint:{...task.project.checkpoint,budget:ledger.budget?.maxToolCalls??task.project.checkpoint.budget,confirmationTools:files}}:{}), ...(ledger.usage&&ledger.budget?{executionBudget:{usage:ledger.usage,budget:ledger.budget}}:{}), events: events.length ? events : task.project.events };
}
/** The session UI is a projection of the authoritative task, never a second executor. */
export function createProjectTaskClient(options:TaskClientOptions={}){
  const {request,read}=createTaskTransport(ProjectUnderstandingTaskSchema,options);
  async function create(input:UnderstandingCreateInput&{preparationFor?:"free_chat";runtimeBinding?:CareerRuntimeBinding;parentTaskId?:string},signal?:AbortSignal){
    const lease=captureIdentityLease();lease.assert();
    const result=await request("",undefined,signal),parsed=z.object({tasks:z.array(AgentTaskSchema)}).safeParse(result.raw);
    if(!parsed.success)throw new AgentTaskClientError("任务列表无法核对，未新建或重置预算。","invalid_response");
    if(parsed.data.tasks.some(task=>task.ownerId!==lease.ownerId))throw new IdentityBoundaryError();
    const matches=parsed.data.tasks.filter((task):task is ProjectUnderstandingTask=>task.kind==="project_understanding"&&task.workspaceKey===input.workspaceKey&&task.project.projectKey===input.projectKey);
    if(matches.length>1)throw new AgentTaskClientError("无法唯一核对原项目任务，未新建清账。","project_task_unresolved");
    if(matches[0]){assertTaskScope(matches[0],input.rootScopeKey);return projectSessionView(matches[0]);}
    const {workspaceKey,projectKey,label,sourceText,runtimeBinding,parentTaskId,rootScopeKey}=input;
    const created=await request("",{kind:"project_understanding",workspaceKey,rootScopeKey,preparationFor:input.preparationFor,project:{projectKey,label,sourceText},runtimeBinding,...(parentTaskId?{parentTaskId}:{}),objective:"逐步建立本人确认的项目共识；源码不证明个人贡献或生产使用。",consent:true,idempotencyKey:`project:${await hash([workspaceKey,projectKey])}`},signal);
    const task=one.parse(created.raw).task;lease.assert();if(task.ownerId!==lease.ownerId)throw new IdentityBoundaryError();assertTaskScope(task,rootScopeKey);return projectSessionView(task);
  }
  async function start(id:string,input:UnderstandingTurnRequest,signal?:AbortSignal){
    const current=await read(id,signal),{runtime,preferredRuntimeId,...turn}=input;
    // Use the submitted revision in the receipt. Reading a newer task must not
    // silently authorize it, nor replace the caller's stable submission ID.
    const projectTurn=UnderstandingTurnSchema.parse(turn),op=current.status==="ready"?"start":current.status==="awaiting_answer"?"answer":"resume";
    const binding=canBindPreparedProject(current)?careerRuntimeBinding(runtime,preferredRuntimeId):current.runtimeBinding;
    return projectSessionView(await read(id,signal,{expectedRevision:input.expectedRevision,sourceFingerprint:current.sourceFingerprint,runtimeBinding:binding,consent:true,projectTurn,runtime},`/${op}`));
  }
  return {create,start,get:async(id:string,signal?:AbortSignal)=>projectSessionView(await read(id,signal)),
    source:async(id:string,input:{expectedRevision:number;sourceText:string},signal?:AbortSignal)=>projectSessionView(await read(id,signal,input,"/project/source")),
    grant:async(id:string,path:string,signal?:AbortSignal)=>{const current=await read(id,signal);return projectSessionView(await read(id,signal,{expectedRevision:current.revision,path},"/project/grants"));},
    grantRemote:async(id:string,remote:RemoteGrantRequest,signal?:AbortSignal)=>{const current=await read(id,signal);return projectSessionView(await read(id,signal,{expectedRevision:current.revision,remote},"/project/grants"));},
    revoke:async(id:string,grantId:string,signal?:AbortSignal,options?:{purgeExcerpts?:boolean})=>{const current=await read(id,signal);return projectSessionView(await read(id,signal,{expectedRevision:current.revision,grantId,...(options?.purgeExcerpts?{purgeExcerpts:true}:{})},"/project/revoke-grant"));},
    rebuildPublicContext:async(id:string,signal?:AbortSignal)=>{const current=await read(id,signal);return projectSessionView(await read(id,signal,{expectedRevision:current.revision},"/project/rebuild-public-context"));},
    checkGrantLatest:async(id:string,grantId:string,signal?:AbortSignal)=>{
      const current=await read(id,signal);
      const raw=await request(`/${encodeURIComponent(id)}/project/check-grant-latest`,{expectedRevision:current.revision,grantId},signal);
      const parsed=z.object({task:ProjectUnderstandingTaskSchema,check:z.object({checkedAt:z.string(),verificationBasis:z.literal("remote_live"),pinnedCommitSha:z.string().optional(),remoteHeadSha:z.string().optional(),upToDate:z.boolean(),note:z.string()})}).parse(raw.raw);
      return {session:projectSessionView(parsed.task),check:parsed.check};
    },
    recordFact:async(id:string,input:RecordProjectFactInput,signal?:AbortSignal)=>projectSessionView(await read(id,signal,input,"/project/facts")),
    confirm:async(id:string,input:{expectedRevision:number;summaryHash:string},signal?:AbortSignal)=>projectSessionView(await read(id,signal,input,"/project/confirm")),
    cancel:async(id:string,expectedTurnCount:number,signal?:AbortSignal)=>projectSessionView(await read(id,signal,{expectedTurnCount},"/project/cancel")),
  };
}
