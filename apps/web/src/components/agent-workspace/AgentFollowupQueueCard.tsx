/** @jsxRuntime automatic */
import { useState } from "react";
import type { UiTranslator } from "../../lib/ui-preferences";
import { Pencil, X, ArrowUpRight, Bookmark } from "lucide-react";
import "./agent-run-draft.css";

export interface FollowupQueueView {
  entry?:{id:string;text:string;state:"queued"|"dispatching"|"unconfirmed";taskId:string;parentMessageId:string;runtimeId:string};
  canQueue:boolean;canSend:boolean;busy:boolean;
  queueCurrentDraft:()=>Promise<boolean>;edit:(text:string)=>Promise<boolean>;cancel:()=>Promise<boolean>;send:()=>Promise<boolean>;
}
export function SaveFollowupButton({queue,t}:{queue:FollowupQueueView;t:UiTranslator}){
  const [failed,setFailed]=useState(false);
  const [saving,setSaving]=useState(false);
  const save=async()=>{if(saving||queue.busy||!queue.canQueue)return;setSaving(true);setFailed(false);
    try{if(!await queue.queueCurrentDraft())setFailed(true);}catch{setFailed(true);}finally{setSaving(false);}};
  return <div className="bm-save-followup-row"><button type="button" className="bm-save-followup" disabled={!queue.canQueue||queue.busy||saving}
    title={t("仅当前已接收的运行任务可保存纯文字引导；不会送入本轮模型。","Save text guidance only for a Host-accepted running task; it will not reach the current model.")}
    onClick={()=>void save()}>{saving?t("正在保存…","Saving…"):t("保存下一轮引导","Save next-turn guidance")}</button>
    {failed&&<p role="alert" className="bm-followup-queue-hint">{t("未能确认保存，草稿仍在输入框。","Save not confirmed; draft remains in the composer.")}</p>}</div>;
}
export function AgentFollowupQueueCard({queue,t}:{queue:FollowupQueueView;t:UiTranslator}){
  return queue.entry?<QueueEntry key={queue.entry.id} entry={queue.entry} queue={queue} t={t}/>:null;
}
function QueueEntry({entry,queue,t}:{entry:NonNullable<FollowupQueueView["entry"]>;queue:FollowupQueueView;t:UiTranslator}){
  const [editText,setEditText]=useState<string|null>(null);
  const [failed,setFailed]=useState(false);
  const [working,setWorking]=useState(false);
  const locked=queue.busy||working||entry.state!=="queued";
  async function perform(fn:()=>Promise<boolean>,onSuccess?:()=>void){
    if(locked)return;
    setWorking(true);setFailed(false);
    try{if(await fn())onSuccess?.();else setFailed(true);}
    catch{setFailed(true);}finally{setWorking(false);}
  }
  return <section className="bm-followup-queue" aria-label={t("下一轮引导","Next-turn guidance")} data-testid="agent-followup-queue">
    <header><Bookmark size={13} aria-hidden="true"/><strong>{t("下一轮引导","Next-turn guidance")}</strong><span role="status">{entry.state==="queued"?t("待发送","Not sent"):entry.state==="dispatching"?t("正在提交","Submitting"):t("结果待核对","Unconfirmed")}</span></header>
    {editText!==null&&entry.state==="queued"?<textarea value={editText} aria-label={t("编辑下一轮引导","Edit next-turn guidance")} onChange={e=>setEditText(e.currentTarget.value)} rows={3} readOnly={locked}/>:<p className="bm-followup-queue-text">{entry.text}</p>}
    <p className="bm-followup-queue-hint">{entry.state!=="queued"?t("已尝试提交，等待核对结果；不会自动重发。","Submission attempted. Check the outcome; it will not resend automatically."):queue.canSend?t("原任务终态已核对；请确认后手动发送。","Previous turn settled; review and send manually."):t("已保存草稿，不属于当前模型请求，也不会自动发送。","Saved locally; not part of the current model request and will not send automatically.")}</p>
    {entry.state==="queued"&&<div className="bm-followup-queue-actions">
      {editText!==null?<>
        <button type="button" disabled={locked||!editText.trim()} onClick={()=>void perform(()=>queue.edit(editText),()=>setEditText(null))}>{t("保存修改","Save changes")}</button>
        <button type="button" disabled={locked} onClick={()=>{setEditText(null);setFailed(false);}}>{t("取消编辑","Cancel editing")}</button>
      </>:<>
        <button type="button" disabled={locked} onClick={()=>{setEditText(entry.text);setFailed(false);}}><Pencil size={12} aria-hidden="true"/>{t("编辑","Edit")}</button>
        <button type="button" disabled={locked} onClick={()=>void perform(queue.cancel)}><X size={12} aria-hidden="true"/>{t("取消引导","Cancel guidance")}</button>
        <button type="button" className="bm-followup-queue-send" disabled={locked||!queue.canSend} onClick={()=>void perform(queue.send)}><ArrowUpRight size={13} aria-hidden="true"/>{t("发送引导","Send guidance")}</button>
      </>}
    </div>}
    {failed&&<p className="bm-followup-queue-hint" role="alert">{t("操作未确认；原记录保留，请先核对状态。","Action not confirmed; existing record retained. Check the status first.")}</p>}
  </section>;
}
