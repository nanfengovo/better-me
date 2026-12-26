/** @jsxRuntime automatic */
import { memo, useEffect, useState } from "react";
import type { AgentExecutionPhase, TaskAgUiProjection } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import "./agent-run-draft.css";

type Stage=TaskAgUiProjection["chatStage"];
export function observedExecutionSignals(state:{lastSeq:number;phase:AgentExecutionPhase;startedAtMs?:number}|null|undefined):{phase?:AgentExecutionPhase;startedAtMs?:number}{
  // Both clients seed an optimistic thinking state before dispatch. Sequence
  // zero is not evidence of a provider call or a Host observation.
  return state && Number.isSafeInteger(state.lastSeq) && state.lastSeq>0
    ? {phase:state.phase,startedAtMs:state.startedAtMs} : {};
}
export function observedRunLabel(stage:Stage,phase:AgentExecutionPhase|undefined,recovering:boolean,t:UiTranslator):string {
  // No inferred percentages, completion times or model thought content.
  switch(stage){
    case "accepted": return t("任务已接收","Task accepted");
    case "resumed": return t("原任务已恢复","Saved task resumed");
    case "generating": return phase==="executing"?t("工具执行中","Running tools"):t("正在生成回复","Generating reply");
    case "validating": return t("正在核验回复","Validating reply");
    case "skills": return t("正在准备能力","Preparing capabilities");
    case "retry": return t("正在修复输出","Repairing output");
    case "ready": return t("后台回复已就绪","Reply ready on Host");
    case "stopped": return t("等待停止回执","Awaiting stop receipt");
  }
  switch(phase){
    case "reading": return t("正在读取授权内容","Reading shared context");
    case "searching": return t("正在检索","Searching");
    case "executing": return t("工具执行中","Running tools");
    case "subagent": return t("正在协作执行","Coordinating agents");
    case "thinking": return t("模型处理中","Model processing");
    case "drafting": return t("正在生成回复","Generating reply");
    case "completed": return t("等待回复交付","Awaiting reply delivery");
    case "failed": return t("等待错误回执","Awaiting error receipt");
    case "cancelled": return t("等待停止回执","Awaiting stop receipt");
  }
  return recovering?t("正在核对原任务","Checking saved task"):t("等待后台接收","Waiting for Host acceptance");
}
function elapsedLabel(seconds:number){const whole=Math.max(0,Math.floor(seconds));return whole<60?whole+"s":Math.floor(whole/60)+"m "+String(whole%60).padStart(2,"0")+"s";}
const ObservationClock=memo(function ObservationClock({startedAtMs,t}:{startedAtMs?:number;t:UiTranslator}){
  const [observedAt] = useState(()=>Date.now());
  const [now,setNow]=useState(observedAt);
  const hasStart=typeof startedAtMs==="number"&&Number.isFinite(startedAtMs)&&startedAtMs>0&&startedAtMs<=now;
  useEffect(()=>{
    let timer: number|undefined;
    const sync=()=>setNow(Date.now());
    const stop=()=>{if(timer!==undefined){window.clearInterval(timer);timer=undefined;}};
    const visibility=()=>{stop();if(document.visibilityState==="visible"){sync();timer=window.setInterval(sync,1000);}};
    visibility();document.addEventListener("visibilitychange",visibility);
    return ()=>{stop();document.removeEventListener("visibilitychange",visibility);};
  },[]);
  return <time className="bm-run-draft-clock" aria-label={hasStart?t("本页运行开始记录","Elapsed from recorded run start in this page"):t("本页观察耗时","Observed elapsed in this page")}>{elapsedLabel((now-(hasStart?startedAtMs!:observedAt))/1000)}</time>;
});
export const AgentRunDraftNotice=memo(function AgentRunDraftNotice({stage,phase,startedAtMs,recovering=false,t,canSave=false}:{stage?:Stage;phase?:AgentExecutionPhase;startedAtMs?:number;recovering?:boolean;t:UiTranslator;canSave?:boolean}){
  return <div className="bm-run-draft" data-testid="agent-run-draft-notice">
    <div className="bm-run-draft-state"><span className="bm-run-draft-pulse" aria-hidden="true"/><span role="status">{observedRunLabel(stage,phase,recovering,t)}</span><ObservationClock startedAtMs={startedAtMs} t={t}/></div>
    <span className="bm-run-draft-hint">{canSave?t("可保存下一轮引导；不会改变本轮执行。","Save guidance for the next turn; current run is unchanged."):t("仍可编辑下一轮草稿；当前未发送。","Keep editing the next draft; nothing has been sent.")}</span>
  </div>;
});
