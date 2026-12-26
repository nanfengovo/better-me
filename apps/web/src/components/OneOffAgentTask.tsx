import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {z} from "zod";
import {careerRuntimeBinding,type FreeChatTask} from "@better-me/agent-contracts";
import type {LlmConfig} from "@better-me/core";
import {Check,Copy,Play,RefreshCw,Square} from "lucide-react";
import {defaultFreeChatTaskClient,type createFreeChatTaskClient} from "../services/free-chat-task-client";
import {assertTaskScope} from "../services/agent-task-scope";
import {useAgentTaskRuntime} from "../lib/agent-task-runtime";
import {useModelProbeCheck} from "../lib/use-model-probe-check";
import {AgentTaskClientError,describeTaskIssue,describeTaskStatus} from "../services/agent-task-transport";
import {useWorkspaceRecovery} from "../lib/use-workspace-recovery";
import {useUiPreferences} from "../lib/ui-preferences";
import {AgentMarkdownRenderer} from "./AgentMarkdownRenderer";
import {AgentExecutionLog} from "./AgentExecutionLog";
import {WorkspaceRecoveryNotice} from "./WorkspaceRecoveryNotice";
import {TaskOutputArtifacts} from "./TaskOutputArtifacts";
import {understandingModelRuntime} from "../services/understanding-client";

export const MODEL_CONFIGURATION_PROBE = "This is a model configuration check, not a career request. Reply with BETTERME_OK inside the required free_chat reply envelope. No resume, job description, personal evidence or prior conversation is supplied.";

const savedRequest=z.object({
  message:z.object({id:z.string().min(1),role:z.literal("user"),content:z.string().min(1)}).strict().optional(),
  taskId:z.string().regex(/^ct_[a-f0-9]{32}$/).optional(),
}).strict();
type Client=ReturnType<typeof createFreeChatTaskClient>;

/** A separate text request, not a second CLI executor. Host owns history,
 * runtime and root accounting. The journal stores no credentials or grants. */
export function OneOffAgentTask({workspaceKey,rootScopeKey,config,prompt,onPromptChange,configurationProbe=false,onDiscoverModels,onProbeStatus,client=defaultFreeChatTaskClient}:{
  workspaceKey:string;rootScopeKey:string;config:LlmConfig;prompt:string;onPromptChange:(value:string)=>void;configurationProbe?:boolean;onDiscoverModels?:()=>void;onProbeStatus?:(status:{model:string;state:"verified"|"failed";reason?:string})=>void;client?:Client;
}){
  const recovery=useWorkspaceRecovery(`one-off:${workspaceKey}`,savedRequest,()=>({}));
  const {message,taskId}=recovery.value,setSaved=recovery.set;
  const workspaceRuntime=useAgentTaskRuntime(config),{t,theme}=useUiPreferences();
  // A configuration check tests this explicit form, never the unrelated selected
  // native/account transport. The Host still enforces the existing root pin.
  const probeRuntime=useMemo(()=>understandingModelRuntime(config),[config]);
  const check=useModelProbeCheck(rootScopeKey,configurationProbe?config:undefined);
  const guidance=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    // Opening a check is explicit. Keep its answer in the scrollport, without
    // moving focus again when the asynchronous status or consent changes.
    if(configurationProbe){
      guidance.current?.focus({preventScroll:true});
      guidance.current?.scrollIntoView({block:"center",behavior:"instant"});
    }
  },[configurationProbe,config]);
  const probeKey=JSON.stringify(probeRuntime),currentProbe=useRef(probeKey);currentProbe.current=probeKey;
  const selected=configurationProbe?{runtime:probeRuntime,preferredRuntimeId:undefined,label:config.model,error:undefined,key:probeKey,assertSelected:()=>{
    if(currentProbe.current!==probeKey)throw new Error("测试配置已变化，未采用旧结果；请读取原任务核对。");
  }}:workspaceRuntime;
  const [task,setTask]=useState<FreeChatTask>(),[busy,setBusy]=useState(false),[checked,setChecked]=useState(false);
  const [consent,setConsent]=useState(false),[error,setError]=useState(""),[copied,setCopied]=useState(false);
  const observer=useRef<AbortController|null>(null);
  const currentProbeDispatch=useRef(false);
  const accept=useCallback((next:FreeChatTask)=>{
    assertTaskScope(next,rootScopeKey);
    if(!message||next.workspaceKey!==`one-off:${workspaceKey}`||next.conversation.messages[0]?.id!==message.id||next.conversation.messages[0]?.content!==message.content)
      throw new Error("任务与本页原文不一致，未覆盖历史或重新发送。");
    setTask(current=>current?.id===next.id&&current.revision>next.revision?current:next);setSaved(current=>({...current,taskId:next.id}));
  },[rootScopeKey,workspaceKey,message,setSaved]);
  const read=useCallback(async(signal?:AbortSignal)=>{
    if(!message){setChecked(true);return;}
    const next=taskId?await client.get(taskId,signal):await client.find(`one-off:${workspaceKey}`,message.id,signal);
    signal?.throwIfAborted();if(next)accept(next);setChecked(true);
  },[message,taskId,client,workspaceKey,accept]);
  useEffect(()=>{
    const controller=new AbortController();
    void read(controller.signal).catch(failure=>{if(!controller.signal.aborted)setError(failure instanceof Error?failure.message:"任务尚未核对，未重发。");});
    return()=>controller.abort();
  },[read]);
  useEffect(()=>{setConsent(false);},[selected.key,prompt]);
  useEffect(()=>()=>observer.current?.abort(),[]);
  useEffect(()=>{
    if(!configurationProbe||!onProbeStatus||!task||!currentProbeDispatch.current)return;
    try{if(task.runtimeBinding.id!==careerRuntimeBinding(probeRuntime).id)return;}catch{return;}
    const bindingLabel=task.runtimeBinding.label;
    const testedModel=(bindingLabel.includes(" · ")?bindingLabel.split(" · ").slice(1).join(" · "):bindingLabel).trim()||config.model;
    if(!testedModel)return;
    if(task.status==="awaiting_answer"&&task.usage.modelCalls>0){
      onProbeStatus({model:testedModel,state:"verified"});
    }else if(task.status==="failed"||task.status==="budget_exhausted"){
      onProbeStatus({model:testedModel,state:"failed",reason:task.error??task.status});
    }
  },[configurationProbe,onProbeStatus,task,config.model,probeRuntime]);
  const onRead=async()=>{
    if(observer.current)return;setBusy(true);setError("");
    const controller=new AbortController();observer.current=controller;
    try{await read(controller.signal);}
    catch(failure){if(!controller.signal.aborted)setError(failure instanceof Error?failure.message:"任务尚未核对。");}
    finally{if(observer.current===controller){observer.current=null;setBusy(false);}}
  };
  const run=async()=>{
    if(observer.current||check.blocked||!consent||!checked||recovery.error||!prompt.trim())return;
    const controller=new AbortController();observer.current=controller;setBusy(true);setError("");setCopied(false);
    // Freeze the complete message before any POST, including an unknown create.
    const input=message??{id:`one-off-${crypto.randomUUID()}`,role:"user" as const,content:prompt};
    const onTask=(next:FreeChatTask)=>{
      selected.assertSelected();assertTaskScope(next,rootScopeKey);
      if(next.workspaceKey!==`one-off:${workspaceKey}`||next.conversation.messages[0]?.id!==input.id||next.conversation.messages[0]?.content!==input.content)throw new Error("任务原文不一致，未采用。");
      setTask(current=>current?.id===next.id&&current.revision>next.revision?current:next);setSaved({message:input,taskId:next.id});
    };
    try{
      selected.assertSelected();
      if(configurationProbe)currentProbeDispatch.current=true;
      if(input.content!==prompt)throw new Error("本次任务已冻结原文，请先核对原任务；新内容须显式新建任务，仍使用原根账。");
      setSaved(current=>({...current,message:input}));
      if(task&&["paused","interrupted","failed","budget_exhausted"].includes(task.status)){
        await client.resume({task,rootScopeKey,runtime:selected.runtime,preferredRuntimeId:selected.preferredRuntimeId,signal:controller.signal,onTask});
      }else{
        await client.send({workspaceKey:`one-off:${workspaceKey}`,rootScopeKey,messages:[input],runtime:selected.runtime,preferredRuntimeId:selected.preferredRuntimeId,signal:controller.signal,onTask});
      }
      selected.assertSelected();
      if(configurationProbe&&check.result.state==="first")check.refresh();
    }catch(failure){
      if(configurationProbe&&!controller.signal.aborted&&failure instanceof AgentTaskClientError&&failure.code==="root_runtime_binding_changed")check.refresh();
      if(!controller.signal.aborted)setError(failure instanceof Error?failure.message:"结果尚未确认，请读取原任务；未自动重试。");
    }finally{if(observer.current===controller){observer.current=null;setBusy(false);setConsent(false);}}
  };
  const stop=async()=>{
    if(!task)return;
    try{accept(await client.pause(task.id));observer.current?.abort();observer.current=null;setBusy(false);setConsent(false);}
    catch(failure){setError(failure instanceof Error?failure.message:"停止结果尚未确认，请读取任务。");}
  };
  const active=busy||task?.status==="running",done=task?.status==="awaiting_answer";
  const output=task?.reply?.content;
  const state=check.result.state;
  const probeHint=!configurationProbe?undefined:check.result.state==="conflict"
    ?t(`工作区已有「${check.result.current}」的历史任务，本次新测试将使用「${config.model}」，继续累计原工作区额度。尚未发送请求。`,`The workspace has historical tasks using “${check.result.current}”. This new check will use “${config.model}” and the same cumulative budget. Nothing has been sent.`)
    :state==="checking"?t("正在查看这个工作区是否已选定模型…","Checking which model this workspace uses…")
    :state==="login"?t("请先登录 BetterMe 再测试生成。只想保存连接？可以直接点「保存配置」。","Sign in to BetterMe to test generation. You can save the connection without a test.")
    :state==="unsafe"?t("测试无法使用这个 API 地址。请使用不带账号、密码或查询参数的 HTTPS 地址；本机服务也可用 HTTP。","Use an HTTPS endpoint without embedded credentials or query parameters. Local endpoints can also use HTTP.")
    :state==="unavailable"?t("无法读取工作区使用的模型。请确认本机 Agent Host 已连接，再重新检查。未发送测试，仍可保存配置。","Could not read the workspace model. Check the local Agent Host connection, then check again. No test was sent; you can still save.")
    :state==="legacy"?t("当前 Agent Host 不支持提前显示已绑定的模型。可到「共识与进度 → 任务 → 工作区共享额度」查看。授权运行时仍会核对；模型不同就不会发送。","This Agent Host cannot preview the model here. See Shared memory → Tasks → Shared workspace budget. The Host still checks on run and refuses a mismatch.")
    :done?t("下方是已完成任务的记录。查看不会再次生成；需要重测时，点「新任务 · 沿用总额度」后重新授权。","The completed task is shown below. Reading it does not generate again. For a new check, choose New task · same budget and authorize it.")
    :active?t("正在核对任务进度。关闭面板不会停止已开始的测试。","Checking progress. Closing this panel does not stop a running check.")
    :state==="first"?t(`运行首次测试会为本任务绑定「${config.model}」并建立工作区额度；后续新任务可以选择其他模型。`,`The first check pins this task to “${config.model}” and establishes the workspace budget; future tasks may select other models.`)
    :t("模型与工作区记录一致。勾选下方授权后可测试；模型是否能生成文本仍需看测试结果。","The model matches the workspace record. Authorize below to test whether it can generate text.");
  return <section className="agent-companion-run" aria-label={configurationProbe?t("模型配置生成测试","Model configuration check"):t("单次文本任务","One-off text task")}>
    <div className="agent-companion-run-heading"><div><span>{configurationProbe?t("模型配置生成测试","Model configuration check"):t("单次文本任务","One-off text task")}</span><small>{configurationProbe?t("只发送固定测试句和任务协议，不附加简历或历史。关闭面板不会停止已开始的测试。","Only the fixed check and task protocol are sent, not your resume or history. Closing does not stop a running check."):t("与当前对话共用底座和工作区总额度；只发送下方完整原文，不自动附加对话、简历或文件。","Uses the selected runtime and shared workspace budget. Sends only the complete text below, without chat, resume or files.")}</small></div></div>
    <p className="agent-model-summary">{selected.label}</p>
    {configurationProbe&&<div ref={guidance} tabIndex={-1} id="model-probe-guidance" className="model-probe-guidance" data-state={state} role={check.blocked&&state!=="checking"?"alert":"status"}><p>{probeHint}</p>
      {state==="unavailable"&&<button type="button" onClick={check.refresh}>{t("重新检查工作区模型","Check workspace model again")}</button>}
      {state==="conflict"&&onDiscoverModels&&<button type="button" onClick={onDiscoverModels}>{t("只检查模型列表","Check model list only")}</button>}
    </div>}
    <WorkspaceRecoveryNotice error={recovery.error} restored={recovery.restored} download={recovery.download}/>
    {configurationProbe?<details className="model-probe-prompt"><summary>{t("查看完整固定测试句","View the complete fixed check")}</summary><pre>{prompt}</pre></details>:<label className="agent-companion-field"><span>{t("任务提示","Task prompt")}</span><textarea value={prompt} onChange={event=>onPromptChange(event.target.value)} placeholder={t("先粘贴岗位描述或其他文本，再写明任务","Paste the job description or other text, then describe the task")} rows={3} disabled={Boolean(message)||active}/></label>}
    <label className="betterme-agent-consent"><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)} disabled={active||Boolean(done)||check.blocked}/>{configurationProbe?t("允许用上方配置执行本测试并计入工作区总额度；可能产生费用，不验证图片能力。","Run this check with the form configuration, charged to the workspace budget. Charges may apply; image capability is not tested."):t("允许将这段原文发送给当前底座；结果只供核对。","Send this text to the selected runtime for review only.")}</label>
    <div className="agent-companion-run-actions">
      <button type="button" className="agent-companion-run-button" onClick={()=>void run()} aria-describedby={configurationProbe?"model-probe-guidance":undefined} disabled={active||check.blocked||!consent||!checked||Boolean(done)||Boolean(selected.error)||Boolean(recovery.error)||!prompt.trim()}><Play size={13}/>{task&&task.status!=="ready"?t("继续原任务","Resume original task"):t("开始运行","Run now")}</button>
      {message&&<button type="button" onClick={()=>void onRead()} disabled={busy}><RefreshCw size={13}/>{t("读取现有任务","Read existing task")}</button>}
      {task?.status==="running"&&<button type="button" onClick={()=>void stop()} aria-label={t("停止单次任务","Stop one-off task")}><Square size={13}/></button>}
      {message&&task&&!["ready","running"].includes(task.status)&&<button type="button" disabled={busy} onClick={()=>{setSaved({});setTask(undefined);setConsent(false);setError("");currentProbeDispatch.current=false;onPromptChange("");if(configurationProbe&&check.result.state==="first")check.refresh();}}>{t("新任务 · 沿用总额度","New task · same budget")}</button>}
    </div>
    {selected.error&&<p role="alert">{selected.error}</p>}
    {(()=>{
      const taskErrorExplanation=describeTaskIssue(task?.error,t);
      const primaryError=error||taskErrorExplanation||task?.error;
      const showCode=Boolean(task?.error&&task.error!==primaryError);
      const isFailure=Boolean(primaryError);
      if(!isFailure)return null;
      return (
        <div className="agent-companion-run-error" role="alert">
          <div className="agent-companion-run-error-head">
            <strong>
              {configurationProbe
                ? t("本次模型测试未通过", "Model check failed")
                : t("任务未能完成", "Task did not complete")}
            </strong>
            {showCode && <code className="agent-companion-run-error-code">{task!.error}</code>}
          </div>
          <p>{primaryError}</p>
        </div>
      );
    })()}
    {task&&<>
      <div className="agent-companion-run-status" data-status={task.status}>
        <span>{describeTaskStatus(task.status,t,{configurationProbe})}</span>
        <small>{t(`工作区模型用量 ${task.rootLedger?.usage.modelCalls??task.usage.modelCalls} / ${task.rootLedger?.budget.maxModelCalls??task.budget.maxModelCalls}`,`Workspace model calls ${task.rootLedger?.usage.modelCalls??task.usage.modelCalls} / ${task.rootLedger?.budget.maxModelCalls??task.budget.maxModelCalls}`)}</small>
      </div>
      {output!==undefined&&<section className="agent-companion-output" aria-label={t("本次运行结果","Run output")}>
        {configurationProbe&&<p>{t(`任务记录来自「${task.runtimeBinding.label}」。查看记录不会重新测试当前配置。`,`Recorded result from “${task.runtimeBinding.label}”. Reading it does not retest this configuration.`)}</p>}
        <div className="agent-companion-section-heading"><span>{t("运行结果","Run output")}</span><button type="button" aria-label={t("复制完整运行结果","Copy complete run output")} onClick={()=>void navigator.clipboard.writeText(output).then(()=>setCopied(true)).catch(()=>setCopied(false))}>{copied?<Check size={12}/>:<Copy size={12}/>}</button></div>
        <div className="agent-output-text"><AgentMarkdownRenderer content={output} isDark={theme==="dark"}/></div>
      </section>}
      {task.partialOutput&&<details><summary>{t("未完成的原始输出 · 不作为完整结果","Incomplete raw output · not a final result")}</summary><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{task.partialOutput.text}</pre></details>}
      <TaskOutputArtifacts task={task}/>
      <AgentExecutionLog entries={task.events.map(event=>({id:`${task.id}:${event.sequence}`,at:event.at,kind:event.kind,label:event.kind,detail:event.detail,important:["stopped","budget","receipt"].includes(event.kind)}))}/>
    </>}
  </section>;
}
