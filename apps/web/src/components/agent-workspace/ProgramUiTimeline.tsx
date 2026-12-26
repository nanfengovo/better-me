/** @jsxRuntime automatic */
import {useCallback,useEffect,useRef,useState} from "react";
import {ProgramUiRangeControl} from "./ProgramUiRangeControl";
import {useUiPreferences} from "../../lib/ui-preferences";
import type {ProgramUiNode} from "@better-me/agent-contracts";

type Timeline=Extract<ProgramUiNode,{kind:"timeline"}>;
type Rate=0.5|1|2;
const FRAME_MS=50, ACK_TIMEOUT_MS=4500, MAX_FRAME_ADVANCE_MS=250, MAX_FRAMES=2400;

/** Pure bounded progression for an acknowledged deterministic time slot. Slow
 * guest frames are coalesced, never queued. No hidden/tab catch-up jump. */
export function advanceProgramTimeline(positionMs:number,durationMs:number,elapsedMs:number,rate:Rate){
 if(!Number.isFinite(elapsedMs)||elapsedMs<=0)return positionMs;
 return Math.min(durationMs,positionMs+Math.max(1,Math.round(Math.min(MAX_FRAME_ADVANCE_MS,elapsedMs)*rate)));
}

type Props={node:Timeline;sequence:number;enabled:boolean;playbackEnabled:boolean;pending:boolean;onSeek:(ms:number,origin:"manual"|"playback",continuous?:boolean)=>boolean;acquireRange:()=>boolean;releaseRange:()=>void;onStop?:()=>void};
/** The user owns this ephemeral clock. The model owns only the admitted time
 * binding and pure projection at an absolute time. Acknowledged state controls
 * the thumb and scene. Nothing replays automatically after mount or promotion. */
export function ProgramUiTimeline({node,sequence,enabled,playbackEnabled,pending,onSeek,onStop,acquireRange,releaseRange}:Props){
 const [playing,setPlaying]=useState(false),[rate,setRate]=useState<Rate>(1);
 const {t,reduceMotion}=useUiPreferences();
 const [systemReduced,setReduced]=useState(()=>typeof window!=="undefined"&&(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches??false));
 const reduced=Boolean(reduceMotion||systemReduced);
 const root=useRef<HTMLDivElement>(null),isPlaying=useRef(false),startedAt=useRef(0),lastSent=useRef(0),frames=useRef(0);
 const waiting=useRef<{sequence:number;position:number}|null>(null),watchdog=useRef<ReturnType<typeof setTimeout>|null>(null);
 const latest=useRef({node,sequence,enabled,playbackEnabled,pending,onSeek,onStop,reduced});latest.current={node,sequence,enabled,playbackEnabled,pending,onSeek,onStop,reduced};
 const clearWatchdog=useCallback(()=>{if(watchdog.current!==null){clearTimeout(watchdog.current);watchdog.current=null;}},[]);
 const stop=useCallback(()=>{if(!isPlaying.current)return;isPlaying.current=false;setPlaying(false);waiting.current=null;clearWatchdog();latest.current.onStop?.();},[clearWatchdog]);
 const stopRef=useRef(stop);stopRef.current=stop;
 useEffect(()=>{
  const mq=window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const motion=()=>{setReduced(Boolean(mq?.matches));if(mq?.matches)stopRef.current();};
  const visibility=()=>{if(document.visibilityState==="hidden")stopRef.current();};
  const leaving=()=>stopRef.current();
  mq?.addEventListener?.("change",motion);document.addEventListener("visibilitychange",visibility);window.addEventListener("pagehide",leaving);
  const observer=typeof IntersectionObserver==="function"?new IntersectionObserver(entries=>{if(entries.some(e=>!e.isIntersecting))stopRef.current();}):null;
  if(root.current)observer?.observe(root.current);
  return()=>{mq?.removeEventListener?.("change",motion);document.removeEventListener("visibilitychange",visibility);window.removeEventListener("pagehide",leaving);observer?.disconnect();isPlaying.current=false;waiting.current=null;clearWatchdog();};
 },[clearWatchdog]);
 useEffect(()=>{if(!enabled||!playbackEnabled||node.disabled||reduced)stopRef.current();},[enabled,playbackEnabled,node.disabled,reduced]);
 useEffect(()=>{stopRef.current();},[node.durationMs,node.id]);
 useEffect(()=>{
  if(!playing||!isPlaying.current||!enabled||!playbackEnabled||node.disabled||reduced)return;
  if(document.visibilityState==="hidden"){stop();return;}
  const outstanding=waiting.current;
  if(outstanding){
   if(sequence<=outstanding.sequence)return; // single-flight acknowledgement gate
   clearWatchdog();waiting.current=null;
   if(sequence!==outstanding.sequence+1||node.positionMs!==outstanding.position){stop();return;}
  }
  if(pending)return;
  if(node.positionMs>=node.durationMs||frames.current>=MAX_FRAMES||performance.now()-startedAt.current>135_000){stop();return;}
  const timer=setTimeout(()=>{
   const now=latest.current;
   if(!isPlaying.current||!now.enabled||!now.playbackEnabled||now.pending||now.node.disabled||now.reduced||document.visibilityState==="hidden"||waiting.current)return;
   const t=performance.now(),position=advanceProgramTimeline(now.node.positionMs,now.node.durationMs,t-lastSent.current,rate);
   if(position<=now.node.positionMs)return;
   lastSent.current=t;frames.current++;waiting.current={sequence:now.sequence,position};
   watchdog.current=setTimeout(()=>stopRef.current(),ACK_TIMEOUT_MS);
   now.onSeek(position,"playback");
  },FRAME_MS);
  return()=>clearTimeout(timer);
 },[playing,rate,enabled,playbackEnabled,pending,reduced,sequence,node.id,node.durationMs,node.positionMs,node.disabled,stop,clearWatchdog]);
 function manual(ms:number){stop();if(enabled&&!pending&&!node.disabled&&Number.isSafeInteger(ms)&&ms>=0&&ms<=node.durationMs)onSeek(ms,"manual");}
 function toggle(){
  if(isPlaying.current){stop();return;}
  if(!enabled||!playbackEnabled||pending||node.disabled||reduced||document.visibilityState==="hidden")return;
  // Restart is still an explicit local seek; schedule only after its receipt.
  isPlaying.current=true;frames.current=0;startedAt.current=lastSent.current=performance.now();setPlaying(true);
  if(node.positionMs>=node.durationMs){waiting.current={sequence,position:0};watchdog.current=setTimeout(()=>stopRef.current(),ACK_TIMEOUT_MS);onSeek(0,"manual");}
 }
 const [scrubbing,setScrubbing]=useState(false);
 const disabled=!enabled||Boolean(node.disabled),atEnd=node.positionMs===node.durationMs;
 return <div ref={root} className="bm-program-timeline" data-program-playing={playing?"true":"false"} data-program-timeline="true">
  <ProgramUiRangeControl renderHeader={status=><div className="bm-program-timeline-head"><strong>{node.label}</strong><span>{(node.positionMs/1000).toFixed(2)} / {(node.durationMs/1000).toFixed(2)} s{status}</span></div>} label={t(`${node.label} 时间轴`,`${node.label} timeline`)} min={0} max={node.durationMs} step={1} accepted={node.positionMs}
    sequence={sequence} enabled={!disabled} pending={pending} local={playbackEnabled} allowPendingStart={playing}
    acquire={()=>{if(!acquireRange())return false;setScrubbing(true);return true;}} release={()=>{releaseRange();setScrubbing(false);}}
    onStart={stop} send={(position,continuous)=>onSeek(position,"manual",continuous)} onStop={onStop} format={ms=>`${(ms/1000).toFixed(2)} s`}/>
  <div className="bm-program-timeline-controls">
   <button type="button" className="bm-program-play" aria-label={playing?t("暂停动画","Pause animation"):atEnd?t("重新播放动画","Replay animation"):t("播放动画","Play animation")} disabled={disabled||scrubbing||!playbackEnabled||(!playing&&(pending||reduced))} onClick={toggle}>{playing?t("Ⅱ 暂停","Ⅱ Pause"):atEnd?t("↻ 重播","↻ Replay"):t("▶ 播放","▶ Play")}</button>
   <button type="button" className="bm-program-button" disabled={disabled||scrubbing||pending||atEnd} onClick={()=>manual(Math.min(node.durationMs,node.positionMs+100))}>{t("单步","Step")}</button>
   <button type="button" className="bm-program-button" disabled={disabled||scrubbing||pending} onClick={()=>manual(0)}>{t("回到起点","Reset")}</button>
   <label><span>{t("速度","Speed")}</span><select aria-label={t("动画播放速度","Animation playback speed")} value={rate} disabled={disabled||!playbackEnabled} onChange={e=>{const next=Number(e.currentTarget.value);if(next===.5||next===1||next===2)setRate(next);}}><option value={.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option></select></label>
  </div>
  {disabled&&<small>{t("时间轴未通过验证或当前不可用。","Timeline not verified or currently unavailable.")}</small>}{!disabled&&!playbackEnabled&&<small>{t("当前仅支持手动时间轴；连续播放需本地运行时。","Manual timeline only; continuous playback requires a local runtime.")}</small>}{reduced&&!disabled&&<small>{t("已启用减少动态效果，仍可手动拖动或单步。","Reduced motion enabled; manual scrubbing and stepping remain available.")}</small>}
 </div>;
}
