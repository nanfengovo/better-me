/** @jsxRuntime automatic */
import {useCallback,useEffect,useRef,useState,type PointerEvent as ReactPointerEvent} from "react";
import {useUiPreferences} from "../../lib/ui-preferences";
import {PROGRAM_UI_LIMITS,programUiDragBox,type ProgramUiDraw} from "@better-me/agent-contracts";

type Handle=NonNullable<ProgramUiDraw["drag"]>;
type Point={x:number;y:number};
type Props={handle:Handle;viewBox:ProgramUiDraw["viewBox"];sequence:number;enabled:boolean;pointerEnabled:boolean;pending:boolean;onDrag:(point:Point,origin:"pointer"|"manual")=>void;onGestureChange?:(active:boolean)=>void;onStop?:()=>void};
type Gesture={pointerId:number|null;capture:SVGGElement;offset:Point;queued:Point|null;startedAt:number;sent:number;lastSent:number;viewBox:string};
const FRAME_MS=50,ACK_TIMEOUT_MS=4500,MAX_GESTURE_MS=120_000,MAX_EVENTS=2400;

export function boundProgramDragPoint(point:Point,viewBox:ProgramUiDraw["viewBox"]):Point|null{
  if(!Number.isFinite(point.x)||!Number.isFinite(point.y))return null;
  const [x,y,w,h]=viewBox,limit=PROGRAM_UI_LIMITS.coordinate;
  return {x:Math.min(limit,x+w,Math.max(-limit,x,point.x)),y:Math.min(limit,y+h,Math.max(-limit,y,point.y))};
}

function pointerPoint(event:ReactPointerEvent<SVGGElement>):Point|null{
  try{
    const svg=event.currentTarget.ownerSVGElement,matrix=svg?.getScreenCTM();
    if(!svg||!matrix)return null;
    const point=svg.createSVGPoint();point.x=event.clientX;point.y=event.clientY;
    const local=point.matrixTransform(matrix.inverse());
    return Number.isFinite(local.x)&&Number.isFinite(local.y)?{x:local.x,y:local.y}:null;
  }catch{return null;}
}

const samePoint=(a:Point,b:Point)=>a.x===b.x&&a.y===b.y;

/** Only the admitted, visible geometry anchor gets a native interaction. The
 * model never receives a DOM handle, pointer stream, or client-space event.
 * One trusted gesture retains at most the latest desired absolute position. */
export function ProgramUiDragHandle(props:Props){
  const {t}=useUiPreferences();
  const {handle,viewBox,sequence,enabled,pointerEnabled,pending}=props;
  const bounds=programUiDragBox({viewBox,drag:handle});
  const gestureBox=JSON.stringify([viewBox,bounds]);
  const [dragging,setDragging]=useState(false);
  const latest=useRef(props);latest.current=props;
  const gesture=useRef<Gesture|null>(null);
  const waiting=useRef<{sequence:number;point:Point}|null>(null);
  const timer=useRef<ReturnType<typeof setTimeout>|null>(null),watchdog=useRef<ReturnType<typeof setTimeout>|null>(null),lifetime=useRef<ReturnType<typeof setTimeout>|null>(null);
  const release=useCallback((g:Gesture)=>{
    const id=g.pointerId;g.pointerId=null;
    try{if(id!==null&&g.capture.hasPointerCapture(id))g.capture.releasePointerCapture(id);}catch{/* Capture already lost. */}
  },[]);
  const clearTimers=useCallback(()=>{
    for(const ref of [timer,watchdog,lifetime]){if(ref.current!==null)clearTimeout(ref.current);ref.current=null;}
  },[]);
  const stop=useCallback((unmount=false)=>{
    const current=gesture.current;if(!current)return;
    gesture.current=null;waiting.current=null;clearTimers();release(current);
    if(!unmount)setDragging(false);
    latest.current.onGestureChange?.(false);
    // Only a user-initiated sequence needs a persistence checkpoint.
    // Parent authority still applies; no operation is sent on cancellation.
    if(!unmount&&current.sent)latest.current.onStop?.();
  },[clearTimers,release]);
  const pump=useCallback(()=>{
    const g=gesture.current;if(!g||waiting.current||timer.current!==null)return;
    const now=latest.current;
    if(!now.enabled||!now.pointerEnabled||now.handle.disabled||document.visibilityState==="hidden"||g.viewBox!==JSON.stringify([now.viewBox,programUiDragBox({viewBox:now.viewBox,drag:now.handle})])||
      performance.now()-g.startedAt>MAX_GESTURE_MS||g.sent>=MAX_EVENTS){stop();return;}
    if(now.pending)return;
    if(!g.queued||samePoint(g.queued,now.handle)){
      g.queued=null;if(g.pointerId===null)stop();return;
    }
    const send=()=>{
      timer.current=null;
      const active=gesture.current,current=latest.current;
      if(active!==g||!current.enabled||!current.pointerEnabled||current.pending||current.handle.disabled||
        waiting.current||document.visibilityState==="hidden"||g.viewBox!==JSON.stringify([current.viewBox,programUiDragBox({viewBox:current.viewBox,drag:current.handle})]))return;
      const point=g.queued;g.queued=null;
      if(!point||samePoint(point,current.handle)){if(g.pointerId===null)stop();return;}
      g.lastSent=performance.now();g.sent++;
      waiting.current={sequence:current.sequence,point};
      watchdog.current=setTimeout(()=>stop(),ACK_TIMEOUT_MS);
      current.onDrag(point,"pointer");
    };
    const delay=FRAME_MS-(performance.now()-g.lastSent);
    if(delay>0)timer.current=setTimeout(send,delay);else send();
  },[stop]);
  useEffect(()=>{
    const hide=()=>{if(document.visibilityState==="hidden")stop();};
    const blur=()=>stop();
    // A browser might not focus SVG controls after pointer capture. Even then,
    // Escape must cancel this explicit active gesture without touching the chat.
    const escape=(event:KeyboardEvent)=>{if(event.key==="Escape"&&gesture.current){event.preventDefault();event.stopPropagation();stop();}};
    document.addEventListener("visibilitychange",hide);window.addEventListener("blur",blur);window.addEventListener("pagehide",blur);window.addEventListener("keydown",escape,true);
    return()=>{document.removeEventListener("visibilitychange",hide);window.removeEventListener("blur",blur);window.removeEventListener("pagehide",blur);window.removeEventListener("keydown",escape,true);stop(true);};
  },[stop]);
  useEffect(()=>{
    const g=gesture.current;if(!g)return;
    if(!enabled||!pointerEnabled||handle.disabled||g.viewBox!==gestureBox){stop();return;}
    const outstanding=waiting.current;
    if(outstanding){
      if(sequence<=outstanding.sequence)return;
      if(watchdog.current!==null){clearTimeout(watchdog.current);watchdog.current=null;}
      waiting.current=null;
      if(sequence!==outstanding.sequence+1||!samePoint(handle,outstanding.point)){stop();return;}
    }
    pump();
  },[sequence,enabled,pointerEnabled,pending,handle.x,handle.y,handle.disabled,viewBox,gestureBox,pump,stop,handle]);
  function start(event:ReactPointerEvent<SVGGElement>){
    event.stopPropagation();
    if(!enabled||!pointerEnabled||pending||handle.disabled||event.button!==0||event.isPrimary===false||gesture.current||document.visibilityState==="hidden")return;
    const point=pointerPoint(event);
    if(!point)return;
    try{event.currentTarget.setPointerCapture(event.pointerId);}catch{return;}
    event.preventDefault();
    // Transfer keyboard control only on an admitted, explicit pointer-down.
    // Passive previews, rerenders, and model output never steal composer focus.
    try{event.currentTarget.focus({preventScroll:true});}catch{/* Active Escape capture remains available on older SVG implementations. */}
    const startedAt=performance.now();
    gesture.current={pointerId:event.pointerId,capture:event.currentTarget,offset:{x:handle.x-point.x,y:handle.y-point.y},queued:null,startedAt,sent:0,lastSent:startedAt-FRAME_MS,viewBox:gestureBox};
    lifetime.current=setTimeout(()=>stop(),MAX_GESTURE_MS);
    setDragging(true);props.onGestureChange?.(true);
  }
  function move(event:ReactPointerEvent<SVGGElement>,finish=false){
    event.stopPropagation();
    const g=gesture.current;if(!g||g.pointerId!==event.pointerId)return;
    const point=pointerPoint(event);
    if(!point){stop();return;}
    event.preventDefault();
    g.queued=boundProgramDragPoint({x:point.x+g.offset.x,y:point.y+g.offset.y},bounds);
    if(finish)release(g);
    pump();
  }
  const unavailable=!enabled||Boolean(handle.disabled);
  const radius=Math.min(viewBox[2],viewBox[3])*.027;
  return <g className="bm-program-drag-handle" data-program-drag-handle={handle.shapeId} data-program-dragging={dragging?"true":"false"}
    data-pointer-enabled={pointerEnabled&&!unavailable?"true":"false"} role="group" aria-roledescription={t("二维控制点","2D control point")} aria-label={handle.label}
    aria-description={t(`当前坐标 X ${Number(handle.x.toFixed(3))}，Y ${Number(handle.y.toFixed(3))}。方向键每次移动图形宽或高的 1%，Esc 取消未发送的移动。`,`Current coordinates X ${Number(handle.x.toFixed(3))}, Y ${Number(handle.y.toFixed(3))}. Arrow keys move 1% of the drawing width or height; Escape cancels unsent movement.`)}
    aria-disabled={unavailable||pending&&!dragging} aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Escape" tabIndex={unavailable?-1:0}
    onPointerDown={start} onPointerMove={moveEvent=>move(moveEvent)}
    onPointerUp={up=>move(up,true)}
    onPointerCancel={event=>{event.stopPropagation();if(gesture.current?.pointerId===event.pointerId)stop();}}
    onLostPointerCapture={event=>{event.stopPropagation();if(gesture.current?.pointerId===event.pointerId)stop();}}
    onBlur={()=>{if(gesture.current)stop();}}
    onKeyDown={event=>{
      if(event.key==="Escape"){if(gesture.current){event.preventDefault();event.stopPropagation();stop();}return;}
      const dx=event.key==="ArrowLeft"?-viewBox[2]/100:event.key==="ArrowRight"?viewBox[2]/100:0;
      const dy=event.key==="ArrowUp"?-viewBox[3]/100:event.key==="ArrowDown"?viewBox[3]/100:0;
      if(!dx&&!dy)return;
      event.preventDefault();event.stopPropagation();
      if(unavailable||pending||gesture.current||event.repeat)return;
      const next=boundProgramDragPoint({x:handle.x+dx,y:handle.y+dy},bounds);
      if(next&&!samePoint(next,handle))props.onDrag(next,"manual");
    }}>
    <circle className="bm-program-drag-hit" cx={handle.x} cy={handle.y} r={radius} fill="transparent" stroke="transparent" strokeWidth={30} vectorEffect="non-scaling-stroke" aria-hidden="true"/>
    <circle className="bm-program-drag-marker" cx={handle.x} cy={handle.y} r={radius} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" aria-hidden="true"/>
  </g>;
}
