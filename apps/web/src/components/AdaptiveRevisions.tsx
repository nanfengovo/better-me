/** @jsxRuntime automatic */
import { ArrowUp, History } from "lucide-react";
import type { ChatMessage } from "../services/agent-client";
import { useUiPreferences } from "../lib/ui-preferences";
import "./adaptive-revisions.css";

// Presentation only. Keep the exact user-visible payload inspectable. Never
// infer access, a task identifier or an update target from the message body.
function splitMessage(content:string) {
  const pos=content.lastIndexOf("\n\n[");
  if(pos<1||content.length-pos>1840)return;
  const match=/^\n\n\[(UI|Goal) feedback\]\n([^\r\n]{1,1800})$/u.exec(content.slice(pos));
  if(!match)return;
  try {
    const data:unknown=JSON.parse(match[2]!);
    if(!data||typeof data!=="object"||!("title" in data)||typeof data.title!=="string")return;
    return { intent:content.slice(0,pos),title:data.title.slice(0,140),ui:match[1]==="UI",source:match[2] };
  } catch {return;}
}
export function AdaptiveUserText({content}:{content:string}){
  const { t }=useUiPreferences();
  const view=splitMessage(content);
  if(!view)return <p className="agent-companion-chat-user-text">{content}</p>;
  return <div className="agent-companion-chat-user-text bm-adaptive-note">
    <span>{view.intent}</span>
    <details>
      <summary>{view.ui?t("操作反馈","Interaction feedback"):t("成长反馈","Goal feedback")} · {view.title}</summary>
      <code>{view.source}</code>
    </details>
  </div>;
}

export function AdaptiveRevisions({message,prior,sourceRequest}:{
  message:ChatMessage; prior?:ChatMessage; sourceRequest?:string;
}){
  const {t}=useUiPreferences();
  if(!sourceRequest || !splitMessage(sourceRequest)?.ui || !prior?.adaptive?.length ||
    prior.meta?.source!=="agent-host" || prior.meta.status!=="ready" || !message.meta?.taskId ||
    prior.meta.taskId!==message.meta.taskId || prior.meta.localInvestigation)return null;
  const partial=message.meta.completeness==="partial";
  return <div className="bm-adaptive-revise">
    <History size={14} aria-hidden="true"/>
    <span>{partial?t("本轮反馈","Feedback"):t("调整后的界面","Revised view")}</span>
    <button type="button" onClick={event=>{
      const user=event.currentTarget.closest("article")?.previousElementSibling;
      const before=user?.previousElementSibling;
      if(!(before instanceof HTMLElement)||before.dataset.adaptiveTask!==message.meta?.taskId)return;
      before.tabIndex=-1;
      before.focus({preventScroll:true});
      before.scrollIntoView({block:"start"});
    }}><ArrowUp size={13} aria-hidden="true"/>{t("查看上一版","Previous view")}</button>
  </div>;
}
