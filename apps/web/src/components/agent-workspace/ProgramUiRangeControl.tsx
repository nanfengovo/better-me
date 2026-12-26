/** @jsxRuntime automatic */
import {useCallback,useEffect,useLayoutEffect,useRef,useState,type PointerEvent as ReactPointerEvent,type ReactNode} from "react";
import {useUiPreferences} from "../../lib/ui-preferences";

const FRAME_MS=50,ACK_TIMEOUT_MS=4500;
type Props={label:string;min:number;max:number;step:number;accepted:number;sequence:number;enabled:boolean;pending:boolean;local:boolean;
  acquire:()=>boolean;release:()=>void;send:(value:number,continuous:boolean)=>boolean;onStop?:()=>void;onStart?:()=>void;
  allowPendingStart?:boolean;format?:(value:number)=>string;renderHeader?:(intent:ReactNode)=>ReactNode};
type Intent={pointer:number|null;element:HTMLInputElement;wanted:number;sent:boolean;waiting:{sequence:number;value:number}|null;lastSent:number;released:boolean};
const valid=(v:number,min:number,max:number,step:number)=>Number.isFinite(v)&&v>=min&&v<=max&&Math.abs((v-min)/step-Math.round((v-min)/step))<=1e-6;
/** The guest may derive a continuous value from another control. Never
 * quantize that authoritative state; the native thumb represents the nearest
 * admissible input and explicitly discloses the distinction. */
export function programUiNearestRangeStep(value:number,min:number,max:number,step:number){
  const count=Math.floor((max-min)/step+1e-8);
  return Math.min(max,Math.max(min,min+Math.min(count,Math.round((value-min)/step))*step));
}
export function formatProgramUiRangeValue(value:number,step=1){
  const digits=Math.min(12,Math.max(2,Math.ceil(-Math.log10(step))+2));
  const rounded=Number(value.toFixed(digits));
  if(rounded===0&&value!==0)return value.toPrecision(3);
  return String(rounded);
}
const same=(a:number,b:number)=>Math.abs(a-b)<=Math.max(1,Math.abs(a),Math.abs(b))*Number.EPSILON*8;

/** Native thumb is the user's requested value, not the guest's confirmed
 * state. Only one acknowledged absolute event is in flight. Host mode never
 * sends pointer samples; Local mode coalesces to the latest 50ms sample. */
export function ProgramUiRangeControl(props:Props){
  const {t}=useUiPreferences();
  const {label,min,max,step,accepted,sequence,enabled,pending,allowPendingStart}=props;
  const format=props.format??((value:number)=>formatProgramUiRangeValue(value,step));
  const [draft,setDraft]=useState<number|null>(null);
  const latest=useRef(props);latest.current=props;
  const intent=useRef<Intent|null>(null);
  const timer=useRef<ReturnType<typeof setTimeout>|null>(null),watchdog=useRef<ReturnType<typeof setTimeout>|null>(null);
  const clearTimers=useCallback(()=>{for(const ref of [timer,watchdog]){if(ref.current!==null)clearTimeout(ref.current);ref.current=null;}},[]);
  const finish=useCallback((unmount=false)=>{
    const current=intent.current;if(!current)return;
    intent.current=null;clearTimers();
    if(current.pointer!==null){try{if(current.element.hasPointerCapture(current.pointer))current.element.releasePointerCapture(current.pointer);}catch{/* native release is optional */}}
    if(!unmount)setDraft(null);
    latest.current.release();
    if(current.sent&&!unmount)latest.current.onStop?.();
  },[clearTimers]);
  const pump=useCallback(()=>{
    const g=intent.current,p=latest.current;
    if(!g||g.waiting||timer.current!==null||p.pending)return;
    if(!p.enabled||document.visibilityState==="hidden"||!valid(g.wanted,p.min,p.max,p.step)){finish();return;}
    if(!p.local&&!g.released)return;
    if(same(g.wanted,p.accepted)){if(g.released)finish();return;}
    const send=()=>{
      timer.current=null;const now=latest.current;
      if(intent.current!==g||g.waiting||now.pending||!now.enabled||!valid(g.wanted,now.min,now.max,now.step))return;
      if(same(g.wanted,now.accepted)){if(g.released)finish();return;}
      const value=g.wanted;g.lastSent=performance.now();g.waiting={sequence:now.sequence,value};
      if(!now.send(value,now.local&&!g.released)){finish();return;}
      g.sent=true;watchdog.current=setTimeout(()=>finish(),ACK_TIMEOUT_MS);
    };
    const delay=g.released?0:FRAME_MS-(performance.now()-g.lastSent);
    if(delay>0)timer.current=setTimeout(send,delay);else send();
  },[finish]);
  // Explicit effect cleanup is shared with the native spatial gesture: no
  // unconfirmed requests after unmount, revoke, tab hide, or lost capture.
  useEffect(()=>{
    const hide=()=>{if(document.visibilityState==="hidden")finish();};
    const cancel=()=>finish();
    const release=(event:PointerEvent)=>{const g=intent.current;if(g?.pointer!==event.pointerId)return;g.pointer=null;g.released=true;if(timer.current!==null){clearTimeout(timer.current);timer.current=null;}pump();};
    const cancelPointer=(event:PointerEvent)=>{if(intent.current?.pointer===event.pointerId)finish();};
    document.addEventListener("visibilitychange",hide);window.addEventListener("blur",cancel);window.addEventListener("pagehide",cancel);
    window.addEventListener("pointerup",release);window.addEventListener("pointercancel",cancelPointer);
    return()=>{document.removeEventListener("visibilitychange",hide);window.removeEventListener("blur",cancel);window.removeEventListener("pagehide",cancel);window.removeEventListener("pointerup",release);window.removeEventListener("pointercancel",cancelPointer);finish(true);};
  },[finish,pump]);
  useLayoutEffect(()=>{
    const g=intent.current;if(!g)return;
    if(!enabled||!valid(g.wanted,min,max,step)){finish();return;}
    if(g.waiting){
      if(sequence<=g.waiting.sequence)return;
      if(watchdog.current!==null){clearTimeout(watchdog.current);watchdog.current=null;}
      const waiting=g.waiting;g.waiting=null;
      if(sequence!==waiting.sequence+1||!same(accepted,waiting.value)){finish();return;}
    }
    pump();
  },[accepted,sequence,enabled,pending,min,max,step,finish,pump]);
  function begin(el:HTMLInputElement,pointer:number|null){
    if(!enabled||pending&&!allowPendingStart||!props.acquire())return null;
    props.onStart?.();
    const g:Intent={pointer,element:el,wanted:accepted,sent:false,waiting:null,lastSent:performance.now()-FRAME_MS,released:pointer===null};
    intent.current=g;return g;
  }
  function start(event:ReactPointerEvent<HTMLInputElement>){
    if(event.button!==0||event.isPrimary===false||intent.current)return;
    if(!begin(event.currentTarget,event.pointerId))return;
    // Capture the same native range element; its default thumb mapping and
    // keyboard behavior stay untouched. Window pointerup is a fallback.
    try{event.currentTarget.setPointerCapture(event.pointerId);}catch{/* native/implicit capture or window fallback */}
  }
  const thumb=programUiNearestRangeStep(accepted,min,max,step);
  const showing=draft??thumb;
  const derived=!same(thumb,accepted);
  const busy=draft!==null&&!same(draft,accepted);
  const status=busy?<small className="bm-program-range-intent" style={props.renderHeader?{display:"inline",marginInlineStart:6}:undefined}>{t(`目标 ${format(showing)} · 等待确认`,`Requested ${format(showing)} · awaiting confirmation`)}</small>:derived?<small className="bm-program-range-intent">{t(`当前值由联动计算 · 滑块档位 ${format(thumb)}`,`Calculated value · slider step ${format(thumb)}`)}</small>:null;
  return <>
    {props.renderHeader?.(status)}
    <input type="range" aria-label={label} aria-valuetext={busy?t(`目标 ${format(showing)}，已确认 ${format(accepted)}`,`Requested ${format(showing)}, confirmed ${format(accepted)}`):derived?t(`已确认 ${format(accepted)}，滑块档位 ${format(thumb)}`,`Confirmed ${format(accepted)}, slider step ${format(thumb)}`):format(accepted)}
      data-program-range-draft={String(busy)} min={min} max={max} step={step} value={showing}
      disabled={!enabled||pending&&intent.current===null&&!allowPendingStart}
      onPointerDown={start}
      onLostPointerCapture={()=>{if(intent.current?.pointer!==null&&intent.current?.pointer!==undefined)finish();}}
      onBlur={()=>{if(intent.current?.pointer!==null&&intent.current?.pointer!==undefined)finish();}}
      onKeyDown={event=>{if(event.key==="Escape"&&intent.current){event.preventDefault();event.stopPropagation();finish();}}}
      onChange={event=>{
        const value=Number(event.currentTarget.value);if(!enabled||!valid(value,min,max,step))return;
        const g=intent.current??begin(event.currentTarget,null);if(!g)return;
        g.wanted=value;setDraft(value);pump();
      }}/>
    {!props.renderHeader&&status}
  </>;
}
