/** @jsxRuntime automatic */
import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, RotateCcw, SkipBack, SkipForward } from "lucide-react";
import { formatReplyNumber, projectSimulationScene, simulationShapeInViewport, resolveSimulationInputs, runReplySimulation, type ReplyBlockInteractionState, type SimulationBlock, type SimulationFrame, type SimulationShapeProjection } from "@better-me/agent-contracts";

import { type SampleClock, startSampleClock, respeedSampleClock, sampleAt, timeToNextSample } from "./simulation-playback-clock";

type Props = {data:SimulationBlock;state:ReplyBlockInteractionState;onState:(state:ReplyBlockInteractionState)=>void;interactiveDisabled?:boolean};
const speeds = [0.5,1,2,4] as const;
const tone = (name:string) => "bm-simulation-tone-"+name;
const textValue = (shape:SimulationShapeProjection) => [shape.label,shape.value===undefined?undefined:formatReplyNumber(shape.value)+(shape.unit??"")].filter(Boolean).join(" ");

function SceneShape({shape}:{shape:SimulationShapeProjection}){
  const {id,kind,x,y,label,visible}=shape;
  if(!visible)return null;
  const cls="bm-simulation-shape "+tone(shape.tone);
  if(kind==="line") return <line className={cls} data-shape-id={id} x1={x} y1={y} x2={shape.x2} y2={shape.y2} strokeWidth={0.8}/>;
  if(kind==="text")return <text className={cls} data-shape-id={id} x={x} y={y} fontSize={3.6}>{textValue(shape)}</text>;
  if(kind==="circle")return <g><circle className={cls} data-shape-id={id} cx={x} cy={y} r={shape.radius}/>{label&&<text x={x} y={y} textAnchor="middle" dominantBaseline="central" className="bm-simulation-shape-label">{label}</text>}</g>;
  return <g><rect className={cls} data-shape-id={id} x={x} y={y} width={shape.width} height={shape.height} rx={1.4}/>{label&&<text x={x+(shape.width??0)/2} y={y+(shape.height??0)/2} textAnchor="middle" dominantBaseline="central" className="bm-simulation-shape-label">{label}</text>}</g>;
}

function SimulationChart({chart,metrics,frames,cursor}:{chart:NonNullable<SimulationBlock["charts"]>[number];metrics:SimulationBlock["metrics"];frames:SimulationFrame[];cursor:number}){
  const defs=chart.metrics.map(id=>metrics.find(m=>m.id===id)!).filter(Boolean);
  const allValues=frames.flatMap(frame=>defs.map(m=>frame.metrics[m.id]!));
  const low=Math.min(0,...allValues),maximum=Math.max(0,...allValues);
  const high=maximum===low?low+1:maximum;
  const span=high-low;
  const x=(i:number)=>37+i*223/Math.max(1,frames.length-1);
  const y=(v:number)=>18+(high-v)*88/span;
  return <section className="bm-simulation-chart">
    <h5>{chart.title}</h5>
    <svg viewBox="0 0 276 132" role="img" aria-label={chart.title+"，截至当前步"} className="bm-simulation-trend">
      {[0,0.5,1].map((frac)=><g key={frac}>
        <line x1={37} x2={260} y1={18+frac*88} y2={18+frac*88} className="bm-simulation-gridline"/>
        <text x={31} y={21+frac*88} textAnchor="end">{formatReplyNumber(high-frac*(high-low),1)}</text>
      </g>)}
      <line x1={x(cursor)} x2={x(cursor)} y1={14} y2={106} className="bm-simulation-cursor"/>
      {defs.map((m,i)=><g key={m.id} className={tone(m.tone??(["accent","info","warning","success"] as const)[i]!)}>
        <polyline points={frames.slice(0,cursor+1).map((f,j)=>x(j)+","+y(f.metrics[m.id]!)).join(" ")} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"/>
        <circle cx={x(cursor)} cy={y(frames[cursor]!.metrics[m.id]!)} r={3} fill="currentColor"/>
      </g>)}
      <text x={37} y={124} textAnchor="middle">0</text>
      <text x={260} y={124} textAnchor="middle">{frames.length-1}</text>
    </svg>
    <div className="bm-simulation-legend">{defs.map((m,i)=><span key={m.id} className={tone(m.tone??(["accent","info","warning","success"] as const)[i]!)}><i/>{m.label} <strong data-simulation-chart-value={m.id}>{formatReplyNumber(frames[cursor]!.metrics[m.id]!)}{m.unit}</strong></span>)}</div>
  </section>;
}

/** Playback is an explicitly local experiment. No fetch, tools, effects on
 * business state, or autorun after restoration. Clock advances discrete steps;
 * every displayed projection reads exactly the same immutable computed frame. */
export function ReplySimulationView({data,state,onState,interactiveDisabled=false}:Props){
  // Store snapshots may reconstruct equal input objects on each cursor write.
  // Key the expensive trajectory by its bounded numeric values, not object identity.
  const inputKey=JSON.stringify(resolveSimulationInputs(data,state.inputs));
  const inputs=useMemo(()=>JSON.parse(inputKey) as Record<string,number>,[inputKey]);
  const result=useMemo(()=>runReplySimulation(data,inputs),[data,inputs]);
  const cursor=Math.max(0,Math.min(data.steps,state.simulationCursor??0));
  const speed=state.simulationSpeed??1;
  const [playing,setPlaying]=useState(false);
  const valid=result.ok;
  const period=data.samplePeriodMs;
  const clockRef=useRef<SampleClock|null>(null);
  const trajectoryRef=useRef(result);
  useEffect(()=>{
    if(!playing)return;
    if(!valid||interactiveDisabled||cursor>=data.steps||document.hidden){clockRef.current=null;setPlaying(false);return;}
    if(period===undefined){
      // Historical, untimed diagrams retain their instructional step cadence.
      const timer=window.setTimeout(()=>onState({simulationCursor:cursor+1}),720/speed);
      return ()=>window.clearTimeout(timer);
    }
    let clock=clockRef.current;
    // Externally restored state/trajectory changes must not silently run on
    // an obsolete clock. Manual seeks and parameter changes also pause.
    if(!clock||clock.lastCursor!==cursor||clock.periodMs!==period||trajectoryRef.current!==result){clockRef.current=null;setPlaying(false);return;}
    if(clock.speed!==speed){clock=respeedSampleClock(clock,performance.now(),speed);clockRef.current=clock;}
    const activeClock=clock;
    let timer:number;
    const tick=()=>{
      if(clockRef.current!==activeClock||document.hidden)return;
      const now=performance.now(),next=sampleAt(activeClock,now,data.steps);
      if(next>activeClock.lastCursor){
        activeClock.lastCursor=next;
        onState({simulationCursor:next});
      }else timer=window.setTimeout(tick,timeToNextSample(activeClock,now));
    };
    timer=window.setTimeout(tick,timeToNextSample(activeClock,performance.now()));
    return ()=>window.clearTimeout(timer);
  },[playing,valid,interactiveDisabled,cursor,data.steps,period,speed,result,onState]);
  useEffect(()=>{
    const pause=()=>{if(document.hidden){clockRef.current=null;setPlaying(false);}};
    document.addEventListener("visibilitychange",pause);
    return()=>document.removeEventListener("visibilitychange",pause);
  },[]);
  const pausePlayback=()=>{clockRef.current=null;setPlaying(false);};
  const togglePlayback=()=>{
    if(playing){pausePlayback();return;}
    if(document.hidden)return;
    const start=cursor===data.steps?0:cursor;
    if(start!==cursor)onState({simulationCursor:start});
    trajectoryRef.current=result;
    clockRef.current=period===undefined?null:startSampleClock(performance.now(),start,speed,period);
    setPlaying(true);
  };
  const seek=(step:number)=>{pausePlayback();onState({simulationCursor:Math.max(0,Math.min(data.steps,step))});};
  const setInput=(id:string,value:number)=>{pausePlayback();onState({inputs:{...inputs,[id]:value},simulationCursor:0});};
  const reset=()=>{pausePlayback();onState({inputs:resolveSimulationInputs(data),simulationCursor:0,simulationSpeed:1});};
  const frame=result.ok?result.frames[cursor]:undefined;
  const shapes=frame?(frame.scene??projectSimulationScene(data,frame)):null;
  const viewport=result.ok?result.viewport:[0,0,100,100];
  return <div className="bm-simulation" data-simulation-step={cursor} data-simulation-playing={playing?"true":"false"} data-simulation-period-ms={period}>
    {data.inputs.length>0&&<div className="bm-simulation-parameters">
      {data.inputs.map(input=><div key={input.id} className="bm-simulation-input">
        <div className="bm-simulation-input-label"><span>{input.label}</span><output>{input.options?.find(option=>option.value===inputs[input.id])?.label??(formatReplyNumber(inputs[input.id]!)+(input.unit??""))}</output></div>
        {input.options?<div className="bm-simulation-options" role="group" aria-label={input.label}>
          {input.options.map(option=><button key={option.value} type="button" className="bm-rui-chip-btn" aria-pressed={inputs[input.id]===option.value} disabled={interactiveDisabled} onClick={()=>setInput(input.id,option.value)}>{option.label}</button>)}
        </div>:<input aria-label={input.label} type="range" min={input.min} max={input.max} step={input.step??"any"} value={inputs[input.id]} disabled={interactiveDisabled} onChange={e=>setInput(input.id,Number(e.currentTarget.value))}/>}
      </div>)}
    </div>}
    {frame&&shapes?<div className="bm-simulation-stage">
      <div className="bm-simulation-stage-top"><span><i/>{period===undefined?"本地模拟 · 教学步进":`本地模拟 · ${period} ms/采样`}</span><strong>{data.stepLabel??"步"} {cursor} / {data.steps}</strong></div>
      <svg viewBox={viewport.join(" ")} role="img" aria-label={data.title??"当前模拟场景"} className="bm-simulation-scene">
        {shapes.map(shape=><SceneShape key={shape.id} shape={shape}/>)}
        {!shapes.some(simulationShapeInViewport)&&<text x={viewport[0]!+viewport[2]!/2} y={viewport[1]!+viewport[3]!/2} textAnchor="middle" className="bm-simulation-shape-label">此步无可见对象</text>}
      </svg>
    </div>:<div role="alert" className="bm-simulation-error">当前参数无法完成模拟{!result.ok?"（第 "+result.step+" 步计算超出范围或无效）":""}。请调整参数或重置；未显示虚假的结果。</div>}
    <div className="bm-simulation-transport">
      <div className="bm-simulation-controls">
        <button type="button" className="bm-simulation-play" disabled={interactiveDisabled||!valid} onClick={togglePlayback}>{playing?<Pause size={14}/>:<Play size={14}/>} {playing?"暂停":cursor===data.steps?"重播":"播放"}</button>
        <button type="button" aria-label="上一步" title="上一步" className="bm-rui-chip-btn" disabled={interactiveDisabled||!valid||cursor===0} onClick={()=>seek(cursor-1)}><SkipBack size={14}/></button>
        <button type="button" aria-label="下一步" title="下一步" className="bm-rui-chip-btn" disabled={interactiveDisabled||!valid||cursor===data.steps} onClick={()=>seek(cursor+1)}><SkipForward size={14}/></button>
        <button type="button" aria-label="重置模拟" className="bm-rui-chip-btn" disabled={interactiveDisabled} onClick={reset}><RotateCcw size={12}/>重置</button>
        <select aria-label="播放速度" value={speed} disabled={interactiveDisabled} onChange={event=>{const selected=speeds.find(s=>s===Number(event.currentTarget.value));if(selected)onState({simulationSpeed:selected});}}>{speeds.map(s=><option key={s} value={s}>{s}×</option>)}</select>
      </div>
      <input type="range" aria-label="模拟进度" min={0} max={data.steps} step={1} value={cursor} disabled={interactiveDisabled||!valid} onChange={e=>seek(Number(e.currentTarget.value))}/>
      <div className="bm-simulation-progress-label"><span>{period===undefined?"0":"0s"}</span><span>{period===undefined?`${cursor}/${data.steps}`:`${formatReplyNumber(cursor*period/1000,3)}s / ${formatReplyNumber(data.steps*period/1000,3)}s`}</span><span>{period===undefined?data.steps:`${formatReplyNumber(data.steps*period/1000,3)}s`}</span></div>
    </div>
    {frame&&result.ok&&<><div className="bm-simulation-metrics">{data.metrics.map(metric=><div key={metric.id} className="bm-simulation-metric"><span>{metric.label}</span><strong className={tone(metric.tone??"neutral")} data-simulation-metric={metric.id}>{formatReplyNumber(frame.metrics[metric.id]!)}<small>{metric.unit}</small></strong></div>)}</div>
      {data.charts?.length? <div className="bm-simulation-charts">{data.charts.map((chart,i)=><SimulationChart key={i} chart={chart} metrics={data.metrics} frames={result.frames} cursor={cursor}/>)}</div>:null}
    </>}
    <details className="bm-simulation-assumptions"><summary>模拟假设与计算规则</summary><p>{data.assumptions}</p><ul>{data.state.map(rule=><li key={rule.id}><code>{rule.id} = {rule.initial} → {rule.next}</code></li>)}</ul></details>
  </div>;
}
