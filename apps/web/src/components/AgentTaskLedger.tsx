import {useEffect,useId,useRef,useState} from "react";
import { RunLauncher } from "./agent-runs/RunLauncher";
import {CareerTaskBudgetSchema,PROJECT_PREPARATION_RUNTIME,type CareerTaskBudget} from "@better-me/agent-contracts";
import {
  ACTIVE_SESSION_SCOPE_EVENT,
  defaultTaskLedgerClient,
  getActiveSessionScope,
  type WorkspaceUsageOverview,
} from "../services/agent-task-scope";
import {captureIdentityLease,currentPrincipal} from "../lib/identity";
import {TaskOutputArtifacts} from "./TaskOutputArtifacts";
import {LegacyTaskScopeAssociation} from "./LegacyTaskScopeAssociation";
import {useUiPreferences} from "../lib/ui-preferences";
import {
  BUDGET_QUICK_EXPAND_PRESETS,
  TASK_LEDGER_UPDATED_EVENT,
  computeExpandedBudget,
  emitTaskLedgerUpdated,
} from "./composer/WorkspaceBudgetQuickExpandBar";

type Ledger=NonNullable<Awaited<ReturnType<typeof defaultTaskLedgerClient.read>>>;
const fields=[["maxModelCalls",["模型调用","Model calls"],1,10000],["maxToolCalls",["工具读取","Tool reads"],1,50000],["maxActiveMs",["主动运行（分钟）","Active runtime (minutes)"],60000,43200]] as const;
export function AgentTaskLedger({rootScopeKey,client=defaultTaskLedgerClient}:{rootScopeKey:string;client?:typeof defaultTaskLedgerClient}){
  const {t}=useUiPreferences();
  const sourceId=useId();
  const [sessionOverride,setSessionOverride]=useState<{base:string;scope:string}>(()=>({base:rootScopeKey,scope:getActiveSessionScope(rootScopeKey)}));
  const effectiveScopeKey=sessionOverride.base===rootScopeKey?sessionOverride.scope:getActiveSessionScope(rootScopeKey);
  const [ledger,setLedger]=useState<Ledger>(),[overview,setOverview]=useState<WorkspaceUsageOverview>(),[budget,setBudget]=useState<CareerTaskBudget>(),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(""),[confirmed,setConfirmed]=useState("");
  const alive=useRef(true),lock=useRef(false),generation=useRef(0),detailsRef=useRef<HTMLDetailsElement>(null);
  const [lease]=useState(captureIdentityLease),[invalid,setInvalid]=useState(false);
  const apply=(next:Ledger|undefined)=>{setLedger(next);setBudget(next?.root.budget);setConfirmed("");};
  useEffect(()=>{
    if(typeof window==="undefined")return;
    const onScopeChange=(event:Event)=>{
      const detail=(event as CustomEvent<{baseScopeKey?:string;sessionScopeKey?:string}>).detail;
      if(detail?.baseScopeKey===rootScopeKey&&detail.sessionScopeKey){
        setSessionOverride({base:rootScopeKey,scope:detail.sessionScopeKey});
      }
    };
    window.addEventListener(ACTIVE_SESSION_SCOPE_EVENT,onScopeChange);
    return ()=>{window.removeEventListener(ACTIVE_SESSION_SCOPE_EVENT,onScopeChange);};
  },[rootScopeKey]);
  useEffect(()=>{alive.current=true;const epoch=++generation.current,ctrl=new AbortController();setLoading(true);setBusy(false);setError("");apply(undefined);setOverview(undefined);
    const invalidate=()=>{alive.current=false;ctrl.abort();apply(undefined);setOverview(undefined);setLoading(false);setBusy(false);setInvalid(true);setError(t("账号状态已变化，请重新核对共享额度。","Session changed. Sign in again or refresh to verify the shared budget."));};
    lease.signal.addEventListener("abort",invalidate,{once:true});if(lease.signal.aborted)invalidate();
    if(!currentPrincipal()||lease.signal.aborted){setLoading(false);return ()=>{alive.current=false;generation.current=epoch+1;ctrl.abort();lease.signal.removeEventListener("abort",invalidate);};}
    void Promise.all([
      client.read(effectiveScopeKey,ctrl.signal),
      client.overview?.(rootScopeKey,ctrl.signal).catch(()=>undefined),
    ]).then(([value,nextOverview])=>{
      if(ctrl.signal.aborted)return;
      apply(value);
      setOverview(nextOverview);
    }).catch(failure=>{if(!ctrl.signal.aborted)setError(failure instanceof Error?failure.message:t("根账尚未核实。","Root ledger has not been verified."))}).finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});
    return ()=>{alive.current=false;generation.current=epoch+1;ctrl.abort();lease.signal.removeEventListener("abort",invalidate);};
  },[client,effectiveScopeKey,rootScopeKey,lease,t]);
  useEffect(()=>{
    const win=typeof window!=="undefined"?(window as Window&{__bettermeOpenTaskLedgerAt?:number}):undefined;
    const expand=()=>{
      if(win) win.__bettermeOpenTaskLedgerAt=undefined;
      if(detailsRef.current){
        detailsRef.current.open=true;
        detailsRef.current.scrollIntoView?.({block:"nearest"});
      }
    };
    const requestedAt=win?.__bettermeOpenTaskLedgerAt;
    if(typeof requestedAt==="number"&&Date.now()-requestedAt<2500) expand();
    win?.addEventListener("betterme:open-task-ledger",expand);
    return ()=>{win?.removeEventListener("betterme:open-task-ledger",expand);};
  },[]);
  useEffect(()=>{
    if(typeof window==="undefined")return;
    let activeCtrl:AbortController|undefined;
    const onLedgerUpdated=(event:Event)=>{
      const detail=(event as CustomEvent<{rootScopeKey?:string;sourceId?:string}>).detail;
      if(detail?.sourceId===sourceId)return;
      if(detail?.rootScopeKey&&detail.rootScopeKey!==effectiveScopeKey&&detail.rootScopeKey!==rootScopeKey)return;
      if(lock.current||!currentPrincipal()||lease.signal.aborted)return;
      activeCtrl?.abort();
      const ctrl=new AbortController();
      activeCtrl=ctrl;
      const epoch=generation.current;
      void Promise.all([
        client.read(effectiveScopeKey,ctrl.signal),
        client.overview?.(rootScopeKey,ctrl.signal).catch(()=>undefined),
      ]).then(([value,nextOverview])=>{
        if(alive.current&&generation.current===epoch&&!ctrl.signal.aborted){apply(value);if(nextOverview)setOverview(nextOverview);}
      }).catch(()=>{});
    };
    window.addEventListener(TASK_LEDGER_UPDATED_EVENT,onLedgerUpdated);
    return ()=>{activeCtrl?.abort();window.removeEventListener(TASK_LEDGER_UPDATED_EVENT,onLedgerUpdated);};
  },[client,effectiveScopeKey,rootScopeKey,lease,sourceId]);
  async function act(work:()=>Promise<unknown>,emitUpdate=false){if(lock.current)return;const epoch=generation.current,isCurrent=()=>alive.current&&generation.current===epoch;lock.current=true;setBusy(true);setError("");setConfirmed("");
    try{lease.assert();await work();lease.assert();if(!isCurrent())return;const [next,nextOverview]=await Promise.all([client.read(effectiveScopeKey),client.overview?.(rootScopeKey).catch(()=>undefined)]);lease.assert();if(isCurrent()){apply(next);if(nextOverview)setOverview(nextOverview);if(emitUpdate)emitTaskLedgerUpdated(effectiveScopeKey,sourceId);}}catch(failure){if(isCurrent())setError(failure instanceof Error?failure.message:t("根账操作尚未确认，请刷新核对；没有重试模型。","Root-ledger operation is not confirmed. Refresh to verify it; the model was not retried."));}finally{lock.current=false;if(isCurrent())setBusy(false);}}
  const root=ledger?.root,totals=root?.rootLedger,valid=CareerTaskBudgetSchema.safeParse(budget),token=JSON.stringify([root?.id,root?.revision,budget]),running=ledger?.members.some(task=>task.status==="running");
  const changed=!!root&&!!budget&&JSON.stringify(budget)!==JSON.stringify(root.budget);
  const outputTasks=ledger?.members.filter(task=>"outputArtifacts"in task&&task.outputArtifacts?.length)??[];
  const taskModels=[...new Map((ledger?.members??[]).filter(task=>task.runtimeBinding.id!==PROJECT_PREPARATION_RUNTIME.id).map(task=>[task.runtimeBinding.id,task.runtimeBinding.label])).values()];
  const reserved=ledger?.members.reduce((sum,task)=>{if(task.kind!=="project_understanding"||!["running","awaiting_review"].includes(task.status))return sum;const reserve=task.project.checkpoint?.closingReserve;return {modelCalls:sum.modelCalls+(task.status==="running"?reserve?.modelCalls??0:0),toolCalls:sum.toolCalls+(reserve?.toolCalls??0)};},{modelCalls:0,toolCalls:0});
  return <details ref={detailsRef} className="agent-task-ledger"><summary>{t("工作区共享额度","Shared workspace budget")}{totals?t(` · 模型 ${totals.usage.modelCalls}/${totals.budget.maxModelCalls} · 主动 ${Math.ceil(totals.usage.activeMs/1000)}/${Math.ceil(totals.budget.maxActiveMs/1000)} 秒`,` · Model ${totals.usage.modelCalls}/${totals.budget.maxModelCalls} · Active ${Math.ceil(totals.usage.activeMs/1000)}/${Math.ceil(totals.budget.maxActiveMs/1000)}s`):""}{outputTasks.length?t(` · 原始输出 ${outputTasks.length} 项任务`,` · Raw output from ${outputTasks.length} tasks`):""}</summary>
    {error&&<p role="alert">{error}</p>}
    {overview&&overview.taskCount>0&&<p data-testid="workspace-cumulative-usage">{t(`当前简历累计统计（不封顶 · 新建对话拥有独立会话护栏）：共 ${overview.sessionCount} 个会话 / ${overview.taskCount} 项任务 · 累计模型 ${overview.usage.modelCalls} 次 · 读取 ${overview.usage.toolCalls} 次 · 主动 ${Math.ceil(overview.usage.activeMs/1000)} 秒`,`Resume cumulative usage (uncapped · each new chat gets its own session guard): ${overview.sessionCount} threads / ${overview.taskCount} tasks · ${overview.usage.modelCalls} model calls · ${overview.usage.toolCalls} reads · ${Math.ceil(overview.usage.activeMs/1000)}s active`)}</p>}
    {loading?<p role="status">{t("正在核对根账…","Verifying root ledger…")}</p>:!root?(error||invalid?null:<p>{t("尚未建立共享根账。首次明确发送时建立，不自动认领旧记录或重发请求。","No shared root ledger exists yet. It is created on the first explicit send; legacy records are not claimed and requests are not resent automatically.")}</p>):<>
      <p role="status">{t(`${totals?.memberCount??ledger!.members.length} 项任务 · 模型 ${totals?.usage.modelCalls??root.usage.modelCalls}/${root.budget.maxModelCalls} 次 · 读取 ${totals?.usage.toolCalls??root.usage.toolCalls}/${root.budget.maxToolCalls} 次 · 主动 ${Math.ceil((totals?.usage.activeMs??root.usage.activeMs)/1000)}/${Math.ceil(root.budget.maxActiveMs/1000)} 秒`,`${totals?.memberCount??ledger!.members.length} tasks · Model ${totals?.usage.modelCalls??root.usage.modelCalls}/${root.budget.maxModelCalls} · Reads ${totals?.usage.toolCalls??root.usage.toolCalls}/${root.budget.maxToolCalls} · Active ${Math.ceil((totals?.usage.activeMs??root.usage.activeMs)/1000)}/${Math.ceil(root.budget.maxActiveMs/1000)} seconds`)}</p>
      <p><strong>{t("任务使用的模型：","Task models: ")}{taskModels.join(" / ")||t("尚未开始推理","No inference yet")}</strong><br/>{t("模型按任务固定，新任务可用新选择，所有任务仍共享这份累计额度。资料仍需逐次授权。","Models are pinned per task. New tasks may use a different selection; all share this same cumulative budget. Material sharing still requires consent.")}</p>
      {reserved&&(reserved.modelCalls>0||reserved.toolCalls>0)&&<p>{t(`收尾预留：模型 ${reserved.modelCalls} 次、工具 ${reserved.toolCalls} 次（尚未消费，其他任务不可占用）。`,`Closing reserve: ${reserved.modelCalls} model, ${reserved.toolCalls} tool calls (not yet spent; protected from other tasks).`)}</p>}
      {outputTasks.map(task=><div key={task.id}><p>{task.objective} · {task.status}</p><RunLauncher taskId={task.id}/><TaskOutputArtifacts task={task}/></div>)}
      <div className="agent-task-ledger-fields">{fields.map(([key,label,scale,max])=>{const usedValue=key==="maxModelCalls"?(totals?.usage.modelCalls??root.usage.modelCalls):key==="maxToolCalls"?(totals?.usage.toolCalls??root.usage.toolCalls):(totals?.usage.activeMs??root.usage.activeMs);const exhausted=usedValue>=root.budget[key];return <label key={key} data-exhausted={exhausted?"true":undefined}>{t(label[0],label[1])}{exhausted?t("（已满）"," (full)"):""}<input type="number" min={1} max={max} step={1} disabled={busy||running||root.status==="revoked"} value={(budget?.[key]??root.budget[key])/scale} onChange={event=>{setBudget(previous=>({...previous!,[key]:Number(event.target.value)*scale}));setConfirmed("");}}/></label>;})}</div>
      <p>{t("调整只改变整组上限，累计用量保留；不启动或恢复任务。费用未知，这不是账单上限。","Changes affect only the group limits and preserve accumulated usage; no task starts or resumes. Costs are unknown, so this is not a billing cap.")}</p>
      {running&&<p>{t("有任务正在运行，暂时不能改额度。可以等它结束；「停止整组运行」会影响这组里所有正在运行的任务。","Limits cannot change while a task is running. You can wait; stopping the group affects every active task in it.")}</p>}
      <label><input type="checkbox" checked={confirmed===token} disabled={busy||running||!valid.success||!changed||root.status==="revoked"} onChange={event=>setConfirmed(event.target.checked?token:"")}/>{t("我已核对工作区总上限","I verified the workspace limits")}</label>
      <div className="agent-task-ledger-actions">{BUDGET_QUICK_EXPAND_PRESETS.map(preset=><button key={preset.id} type="button" data-testid={`agent-task-ledger-quick-${preset.id}`} disabled={busy||running||root.status==="revoked"} onClick={()=>void act(()=>client.budget(root,computeExpandedBudget(root.budget,preset,totals?.usage)),true)}>{t(`快捷 ${preset.labelZh}`,`Quick ${preset.labelEn}`)}</button>)}<button type="button" disabled={busy||running||!valid.success||!changed||confirmed!==token||root.status==="revoked"} onClick={()=>void act(()=>client.budget(root,valid.success?valid.data:root.budget),true)}>{t("确认调整根额度","Confirm root budget changes")}</button>
        {running&&<button type="button" disabled={busy} onClick={()=>void act(()=>client.pause(root),true)}>{t("停止整组运行","Stop the entire group")}</button>}</div>
    </>}
    <button type="button" disabled={busy||loading||invalid||!currentPrincipal()} onClick={()=>void act(async()=>{})}>{t("刷新根账（不推理）","Refresh root ledger (no inference)")}</button>
    <LegacyTaskScopeAssociation rootScopeKey={rootScopeKey} client={client} onAssociated={()=>act(async()=>{})}/>
  </details>;
}
