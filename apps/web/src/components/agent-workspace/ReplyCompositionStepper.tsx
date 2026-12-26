/** @jsxRuntime automatic */
import { useId,useRef,type ReactNode } from "react";
import { ArrowLeft,ArrowRight,Check } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import "./reply-composition-stepper.css";

type StepStatus="met"|"pending"|"unknown";
export type StepperProjection={steps:readonly {id:string;title:string;status:StepStatus}[];completed:number;total:number;allBound:boolean};
interface Props{title?:string;projection:StepperProjection;selected:string;onSelect:(id:string)=>void;disabled?:boolean;invalid?:boolean;children:ReactNode;t:UiTranslator}
export function ReplyCompositionStepper({title,projection,selected,onSelect,disabled,invalid,children,t}:Props){
  const panelId=useId();
  const controls=useRef(new Map<string,HTMLButtonElement>());
  const index=Math.max(0,projection.steps.findIndex(step=>step.id===selected));
  const active=projection.steps[index];
  if(!active)return null;
  const name=title??t("步骤","Steps");
  const canNavigate=!disabled;
  const choose=(next:number,focus=false)=>{
    if(!canNavigate||next<0||next>=projection.steps.length)return;
    const step=projection.steps[next]!;
    onSelect(step.id);if(focus)controls.current.get(step.id)?.focus();
  };
  const statusLabel=(status:StepStatus)=>status==="met"?t("条件满足","Criteria met"):status==="pending"?t("条件未满足","Criteria not met"):t("未核验","Not checked");
  return <section className="bm-compose-stepper" data-stepper="" aria-label={name}>
    <div className="bm-stepper-layout">
      <nav className="bm-stepper-nav" aria-label={name}>
        <header>
          <h5>{name}</h5>
          {!invalid&&projection.allBound?<div className="bm-stepper-progress">
            <div><span>{t("规则进度","Criteria progress")}</span><strong>{projection.completed}/{projection.total}</strong></div>
            <progress max={projection.total} value={projection.completed} aria-label={t("按本地条件满足的步骤数","Steps meeting local criteria")}/>
            <small>{t("本地条件 · 不代表独立评估","Local criteria, not independent assessment")}</small>
          </div>:<small className="bm-stepper-no-progress">{invalid?t("当前状态无法核验","Criteria unavailable"):t("仅导航，完成进度未核验","Navigation · completion not verified")}</small>}
        </header>
        <ol className="bm-stepper-items">
          {projection.steps.map((step,i)=><li key={step.id}><button type="button"
              ref={element=>{if(element)controls.current.set(step.id,element);else controls.current.delete(step.id);}}
              aria-current={step.id===active.id?"step":undefined} aria-controls={panelId}
              aria-label={t(`步骤 ${i+1}：${step.title} · ${statusLabel(step.status)}`,`Step ${i+1}: ${step.title} · ${statusLabel(step.status)}`)}
              data-step-id={step.id} data-step-status={step.status} disabled={disabled}
              onClick={()=>choose(i)}
              onKeyDown={event=>{
                if(disabled)return;
                const next=event.key==="ArrowLeft"||event.key==="ArrowUp"?Math.max(0,i-1)
                  :event.key==="ArrowRight"||event.key==="ArrowDown"?Math.min(projection.steps.length-1,i+1)
                  :event.key==="Home"?0:event.key==="End"?projection.steps.length-1:undefined;
                if(next!==undefined){event.preventDefault();choose(next,true);}
              }}>
              <span className="bm-stepper-marker" aria-hidden="true">{!invalid&&step.status==="met"?<Check size={14}/>:String(i+1).padStart(2,"0")}</span>
              <span className="bm-stepper-copy"><span>{step.title}</span><small>{invalid?t("未核验","Not checked"):statusLabel(step.status)}</small></span>
            </button></li>)}
        </ol>
      </nav>
      <div className="bm-stepper-content" id={panelId} aria-label={active.title}>
        <div className="bm-stepper-content-header"><span>{t(`步骤 ${index+1} / ${projection.total}`,`Step ${index+1} of ${projection.total}`)}</span><span data-step-status={active.status}>{invalid?t("未核验","Not checked"):statusLabel(active.status)}</span></div>
        {invalid&&<p role="status" className="bm-stepper-unavailable">{t("当前输入无法核验完成条件，可调整参数；没有记录为已完成。","Current inputs cannot verify completion. Adjust the values; no completion is recorded.")}</p>}
        {children}
        <footer className="bm-stepper-actions"><button type="button" className="bm-rui-chip-btn" disabled={disabled||index===0} onClick={()=>choose(index-1)}><ArrowLeft size={13} aria-hidden="true"/>{t("上一步","Previous")}</button>
          <button type="button" className="bm-rui-chip-btn" disabled={disabled||index===projection.steps.length-1} onClick={()=>choose(index+1)}>{t("下一步","Next")}<ArrowRight size={13} aria-hidden="true"/></button></footer>
      </div>
    </div>
  </section>;
}
