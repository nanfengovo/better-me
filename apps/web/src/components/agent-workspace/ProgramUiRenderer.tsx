/** @jsxRuntime automatic */
import { TrustedRadioItem } from "./TrustedRadioItem";
import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import {
  ProgramUiEventSchema, ProgramUiReceiptSchema, ProgramUiSnapshotSchema, programUiPathData,
  type ProgramUiNode, type ProgramUiDraw, type ProgramUiDrawCommand, type ProgramUiEvent, type ProgramUiEventRequest, type ProgramUiSnapshot,
} from "@better-me/agent-contracts";
import { getWorkspaceTheme, type WorkspacePalette } from "../../themes/workspace-theme";
import { programUiLabelPaint } from "./program-ui-paint";
import { Button, type ButtonVariant } from "../../design-system/components/Button";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { useProgramSceneMotion } from "./ProgramUiSceneMotion";
import { ProgramUiRangeControl,formatProgramUiRangeValue } from "./ProgramUiRangeControl";
import { ProgramUiTimeline } from "./ProgramUiTimeline";
import { ProgramUiDragHandle } from "./ProgramUiDragHandle";
import "./program-ui.css";

/** The Host owns code, state, admission and execution. A renderer sends only
 * a typed user event against an exact accepted snapshot; it never evaluates source. */
export type ProgramUiInteractionRequest = Omit<ProgramUiEventRequest,"env">;

export interface ProgramUiRendererProps {
  receipt: unknown;
  snapshot: unknown;
  isDark?: boolean;
  interactiveDisabled?: boolean;
  pending?: boolean;
  executionMode?: "host"|"local";
  /** Supply only through a trusted, owner-scoped Host event API. Default is preview. */
  onEvent?: (request:ProgramUiInteractionRequest,continuous?:boolean)=>void;
  onPlaybackStop?: ()=>void;
  onDragStop?: ()=>void;
  /** Only the owner-scoped preview coordinator sets this after a successful
   * transactional append. It is never read from authored program data. */
  acceptedRegionTransition?:{fromCodeHash:string;toCodeHash:string;sequence:number};
}

function readProjection(receipt:unknown,snapshot:unknown):ProgramUiSnapshot|null{
  const proof=ProgramUiReceiptSchema.safeParse(receipt);
  if(!proof.success)return null;
  const candidate=ProgramUiSnapshotSchema.safeParse(snapshot);
  if(!candidate.success)return null;
  const {artifactId,revision,codeHash}=proof.data;
  return candidate.data.artifactId===artifactId&&candidate.data.revision===revision&&candidate.data.codeHash===codeHash
    ?candidate.data:null;
}

const buttonVariant = (tone: string | undefined): ButtonVariant => {
  switch(tone){
    case "accent":case "success":return "tinted";
    case "warning":return "status";
    case "danger":return "destructive";
    default:return "secondary";
  }
};
const nonScalingStroke = "non-scaling-stroke" as const;
function DrawCommand({command,fontSize,palette}:{command:ProgramUiDrawCommand;fontSize:number;palette:WorkspacePalette}){
  const props={"data-program-shape":command.id};
  switch(command.kind){
    case "rect":return <rect {...props} x={command.x} y={command.y} width={command.width} height={command.height} rx={command.cornerRadius} fill={command.fill??"none"} stroke={command.stroke??"currentColor"} strokeWidth={command.strokeWidth??1} vectorEffect={nonScalingStroke}/>;
    case "circle":return <circle {...props} cx={command.cx} cy={command.cy} r={command.r} fill={command.fill??"none"} stroke={command.stroke??"currentColor"} strokeWidth={command.strokeWidth??1} vectorEffect={nonScalingStroke}/>;
    case "line":return <line {...props} x1={command.x1} y1={command.y1} x2={command.x2} y2={command.y2} stroke={command.stroke??"currentColor"} strokeWidth={command.strokeWidth??1} vectorEffect={nonScalingStroke}/>;
    case "polygon":return <polygon {...props} points={command.points.map(pair=>pair.join(",")).join(" ")} fill={command.fill??"none"} stroke={command.stroke??"currentColor"} strokeWidth={command.strokeWidth??1} vectorEffect={nonScalingStroke}/>;
    case "path":return <path {...props} d={programUiPathData(command.segments)} fill={command.fill??"none"} stroke={command.stroke??"currentColor"} strokeWidth={command.strokeWidth??1} vectorEffect={nonScalingStroke}/>;
    case "text":return <text {...props} x={command.x} y={command.y} fontSize={fontSize} fill={programUiLabelPaint(command.fill,palette)}>{command.text}</text>;
  }
}

const ProgramScene = memo(function ProgramScene({draw,label,dark,onPointer,advertisePointer=false,drag,dragPointerEnabled=false}:{draw:ProgramUiDraw;label:string;dark:boolean;onPointer?:(x:number,y:number)=>void;advertisePointer?:boolean;drag?:ReactNode;dragPointerEnabled?:boolean}){
  const [x,y,w,h]=draw.viewBox;
  const svgRef=useRef<SVGSVGElement|null>(null);
  const {t,workspaceThemeId}=useUiPreferences();
  const palette=getWorkspaceTheme(workspaceThemeId)[dark?"dark":"light"];
  const reduced=useReducedMotion();
  useProgramSceneMotion(svgRef,draw.commands,reduced);
  const clickPointer=useRef<number|null>(null);
  const [keyboard,setKeyboard]=useState<{x:number;y:number}|null>(null);
  const point={x:Math.min(x+w,Math.max(x,keyboard?.x??x+w/2)),y:Math.min(y+h,Math.max(y,keyboard?.y??y+h/2))};
  const within=(a:number,b:number)=>Number.isFinite(a)&&Number.isFinite(b)&&a>=x&&a<=x+w&&b>=y&&b<=y+h;
  const fontSize=Math.max(w/35,h/24);
  // A scene may already handle pointer events, but current receipts do not
  // prove pointer support per scene. Preserve click dispatch for compatible
  // programs without advertising an unverified control or focus target.
  const keyboardEnabled=Boolean(onPointer&&advertisePointer);
  return <figure className="bm-program-scene" style={{"--program-scene-ratio":h/w} as CSSProperties}>
    <figcaption>{label}{keyboardEnabled&&<small>{t("点击或方向键移动，回车确认","Click or use arrow keys; Enter to confirm")}</small>}{drag&&<small>{dragPointerEnabled?t("拖动控制点或方向键移动","Drag the control point or use arrow keys"):t("方向键移动控制点","Keyboard arrows move the control point")}</small>}</figcaption>
    <svg ref={svgRef} role={keyboardEnabled||drag?"group":"img"} aria-label={label} viewBox={draw.viewBox.join(" ")} className="bm-program-vector"
      preserveAspectRatio="xMidYMid meet" tabIndex={keyboardEnabled?0:undefined}
      onPointerDown={onPointer?event=>{if(event.button===0&&event.isPrimary!==false)clickPointer.current=event.pointerId;}:undefined}
      onPointerCancel={()=>{clickPointer.current=null;}}
      onPointerUp={onPointer?event=>{
        const id=clickPointer.current;clickPointer.current=null;
        if(id!==event.pointerId)return;
        const svg=event.currentTarget;
        try{
          const matrix=svg.getScreenCTM();if(!matrix)return;
          const p=svg.createSVGPoint();p.x=event.clientX;p.y=event.clientY;
          const local=p.matrixTransform(matrix.inverse());
          if(within(local.x,local.y))onPointer(local.x,local.y);
        }catch{/* Unavailable or singular viewport: no event emitted. */}
      }:undefined}
      onKeyDown={keyboardEnabled&&onPointer?event=>{
        const dx=event.key==="ArrowLeft"?-w/100:event.key==="ArrowRight"?w/100:0;
        const dy=event.key==="ArrowUp"?-h/100:event.key==="ArrowDown"?h/100:0;
        if(dx||dy){event.preventDefault();setKeyboard({x:Math.min(x+w,Math.max(x,point.x+dx)),y:Math.min(y+h,Math.max(y,point.y+dy))});}
        else if(event.key==="Enter"||event.key===" "){event.preventDefault();if(within(point.x,point.y))onPointer(point.x,point.y);}
      }:undefined}>
      {draw.commands.map(command=><DrawCommand key={command.id} command={command} fontSize={fontSize} palette={palette}/>)}
      {drag}
      {keyboardEnabled&&keyboard&&<circle cx={point.x} cy={point.y} r={Math.min(w,h)*0.018} fill="none" stroke="currentColor" vectorEffect={nonScalingStroke} className="bm-program-pointer" aria-hidden="true"/>}
    </svg>
  </figure>;
});

/** Safe, root-scoped projection renderer. Even an accepted initial receipt is
 * not a proof of domain correctness or a live connection. Disabled controls
 * are intentional until a Host interaction route is explicitly supplied. */
export function ProgramUiRenderer({receipt,snapshot,isDark,interactiveDisabled=false,pending=false,executionMode="host",onEvent,onPlaybackStop,onDragStop,acceptedRegionTransition}:ProgramUiRendererProps){
  const {t,theme,locale}=useUiPreferences();
  const reduced=useReducedMotion();
  const dark=isDark??theme==="dark";
  const checkedReceipt=useMemo(()=>ProgramUiReceiptSchema.safeParse(receipt),[receipt]);
  const candidate=useMemo(()=>readProjection(receipt,snapshot),[receipt,snapshot]);
  const accepted=useRef<ProgramUiSnapshot|null>(null);
  const [dragging,setDragging]=useState(false);
  const dragLock=useRef(false);
  const rangeLock=useRef<string|null>(null);
  const [rangeOwner,setRangeOwner]=useState<string|null>(null);
  function acquireRange(id:string){if(dragLock.current||rangeLock.current&&rangeLock.current!==id)return false;rangeLock.current=id;setRangeOwner(id);return true;}
  function releaseRange(id:string){if(rangeLock.current===id){rangeLock.current=null;setRangeOwner(null);}}
  function onDragGestureChange(active:boolean){dragLock.current=active;setDragging(active);}
  const previous=accepted.current;
  const sameArtifact=Boolean(candidate&&previous&&candidate.artifactId===previous.artifactId&&candidate.revision===previous.revision&&candidate.codeHash===previous.codeHash);
  // Late responses must never reset accepted UI state. A different identity or
  // malformed receipt fails closed; same-sequence conflicting data is ignored.
  const regionTransition=Boolean(candidate&&previous&&acceptedRegionTransition&&
    candidate.artifactId===previous.artifactId&&candidate.revision===previous.revision&&
    acceptedRegionTransition.fromCodeHash===previous.codeHash&&acceptedRegionTransition.toCodeHash===candidate.codeHash&&
    candidate.sequence===previous.sequence&&acceptedRegionTransition.sequence===previous.sequence);
  const projection=candidate&&previous
    ? sameArtifact ? candidate.sequence<=previous.sequence?previous:candidate : regionTransition?candidate:null
    :candidate;
  useLayoutEffect(()=>{if(projection)accepted.current=projection;},[projection]);
  const bound=useRef(currentPrincipal()?.id);
  const generation=useRef(identityGenerationSnapshot());
  const currentGeneration=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const ownerCurrent=bound.current===currentPrincipal()?.id&&generation.current===currentGeneration;
  if(!projection||!ownerCurrent)return <div className="bm-program-error" role="status">{t("无法校验此程序界面或会话身份，未执行任何操作。","Could not verify this interface or session identity; no operation was executed.")}</div>;
  const connected=Boolean(onEvent&&bound.current&&ownerCurrent);
  const active=connected&&!interactiveDisabled&&!pending;
  const connectionState=pending&&connected?"pending":connected?(active?"connected":"disabled"):"preview";
  const proof=checkedReceipt.success?checkedReceipt.data:undefined;
  function dispatch(event:ProgramUiEvent,continuous=false):boolean{
    if(!active||!onEvent||rangeLock.current&&(!("target" in event)||event.target!==rangeLock.current||event.type!=="input"&&event.type!=="seek")||dragLock.current&&event.type!=="drag"||event.type==="drag"&&event.origin==="pointer"&&executionMode!=="local"||bound.current!==currentPrincipal()?.id||generation.current!==identityGenerationSnapshot())return false;
    const checked=ProgramUiEventSchema.safeParse(event);
    if(!checked.success||checked.data.type==="init")return false;
    const {artifactId,revision,codeHash,sequence}=projection!;
    onEvent({artifactId,revision,codeHash,expectedSequence:sequence,snapshot:projection!,event:checked.data},continuous);
    return true;
  }
  const nodes=new Map(projection.output.view.nodes.map(node=>[node.id,node]));
  const scenes=new Map(projection.output.draw.map(draw=>[draw.sceneId,draw]));
  const choiceEnabled=active&&!dragging&&!rangeOwner;
  const numberFormat=new Intl.NumberFormat(locale==="zh"?"zh-CN":"en-US",{maximumFractionDigits:6});
  function renderChoice(node:Extract<ProgramUiNode,{kind:"stack"}>):ReactNode{
    const options=node.children.map(id=>nodes.get(id)).filter((option):option is Extract<ProgramUiNode,{kind:"button"}>=>option?.kind==="button");
    const enabled=options.filter(option=>!option.disabled);
    const resting=enabled.find(option=>option.selected)??enabled[0];
    function choose(option:Extract<ProgramUiNode,{kind:"button"}>){
      if(choiceEnabled&&!option.disabled&&!option.selected)dispatch({type:"press",target:option.id});
    }
    return <div className="bm-program-choice" data-direction={node.direction} data-slot="radio-group" role="radiogroup" aria-label={node.label} aria-disabled={!choiceEnabled||enabled.length===0}>
      <span className="bm-program-choice-label" aria-hidden="true">{node.label}</span>
      {options.map(option=><div key={option.id} data-program-node={option.id} data-program-kind="button" className="bm-program-node">
        <TrustedRadioItem className="bm-program-option" indicatorClassName="bm-program-option-marker"
          selected={option.selected===true} tabStop={resting?.id===option.id} disabled={!choiceEnabled||Boolean(option.disabled)}
          preserveFocusWhenDisabled onSelect={()=>choose(option)}><span>{option.label}</span></TrustedRadioItem>
      </div>)}
    </div>;
  }
  function render(id:string):ReactNode{
    const node=nodes.get(id);
    if(!node)return null; // The shared schema already checked exact tree reachability.
    const child=(content:ReactNode)=> <div key={id} data-program-node={id} data-program-kind={node.kind} className="bm-program-node">{content}</div>;
    switch(node.kind){
      case "stack":return child(node.role==="choice"?renderChoice(node):<div className={node.direction==="row"?"bm-program-row":"bm-program-column"} data-gap={node.gap} data-align={node.align} data-layout-role={node.role}>{node.children.map(render)}</div>);
      case "grid":return child(<div className="bm-program-grid" data-program-grid="" data-columns={node.columns} data-gap={node.gap} data-layout={node.layout} style={{"--bm-program-grid-columns":node.columns} as CSSProperties}>{node.children.map(render)}</div>);
      case "text":return child(node.variant==="heading"?<h5 className="bm-program-heading" data-tone={node.tone} lang={node.language}>{node.text}</h5>:node.variant==="section"?<h6 className="bm-program-section" data-tone={node.tone} lang={node.language}>{node.text}</h6>:node.variant==="evidence"?<blockquote className="bm-program-text bm-program-evidence" data-variant={node.variant} data-tone={node.tone} lang={node.language}>{node.text}</blockquote>:<p className="bm-program-text" data-variant={node.variant} data-tone={node.tone} lang={node.language} role={node.variant==="status"?"status":undefined}>{node.text}</p>);
      case "metric":return child(<dl className="bm-program-metric" data-emphasis={node.emphasis} data-tone={node.tone}><dt>{node.label}</dt><dd>{node.value}{node.unit&&<span className="bm-program-metric-unit"> {node.unit}</span>}</dd></dl>);
      case "progress":return child(<div className="bm-program-progress"><div className="bm-program-progress-label"><span>{node.label}</span><span className="bm-program-progress-value" aria-hidden="true">{numberFormat.format(node.value)} / {numberFormat.format(node.max)}{node.unit&&<small> {node.unit}</small>}</span></div><progress aria-label={node.label} aria-valuetext={`${numberFormat.format(node.value)} / ${numberFormat.format(node.max)}${node.unit?" "+node.unit:""}`} value={node.value} max={node.max}/></div>);
      case "button":return child(<Button variant={buttonVariant(node.tone)} size="sm" className="bm-program-button" data-tone={node.tone??"neutral"} disabled={!active||dragging||Boolean(rangeOwner)||node.disabled} onClick={()=>dispatch({type:"press",target:id})}>{node.label}</Button>);
      case "toggle":{
        // The model proposes a toggle, but only its own independent Host proof can expose it.
        if(!proof?.toggleIds?.includes(id))return null;
        return child(<label className="bm-program-toggle"><input type="checkbox" aria-label={node.label} checked={node.checked} disabled={!active||dragging||Boolean(rangeOwner)||node.disabled}
          onChange={event=>{const checked=event.currentTarget.checked;if(checked!==node.checked)dispatch({type:"toggle",target:id,checked});}}/><span>{node.label}</span></label>);
      }
      case "slider":return child(<label className="bm-program-slider">
        <ProgramUiRangeControl renderHeader={status=><span>{node.label}<span><strong>{formatProgramUiRangeValue(node.value,node.step)}</strong>{status}</span></span>} label={node.label} min={node.min} max={node.max} step={node.step} accepted={node.value} sequence={projection!.sequence}
          enabled={connected&&!interactiveDisabled&&!dragging&&!node.disabled&&(!rangeOwner||rangeOwner===id)} pending={pending} local={executionMode==="local"}
          acquire={()=>acquireRange(id)} release={()=>releaseRange(id)} send={(value,continuous)=>dispatch({type:"input",target:id,value},continuous)} onStop={onPlaybackStop}/></label>);
      case "timeline":return child(<ProgramUiTimeline node={node} sequence={projection!.sequence} enabled={connected&&!interactiveDisabled&&!dragging&&(!rangeOwner||rangeOwner===id)&&proof?.timelineChecked===true&&proof.timelineId===node.id} playbackEnabled={executionMode==="local"} pending={pending}
        acquireRange={()=>acquireRange(id)} releaseRange={()=>releaseRange(id)} onSeek={(positionMs,origin,continuous)=>dispatch({type:"seek",target:id,positionMs,origin},continuous)} onStop={onPlaybackStop}/>);
      case "scene":{
        const draw=scenes.get(node.id);
        const handle=draw?.drag;
        const drag=draw&&handle&&proof?.dragChecked===true&&proof.dragSceneId===id&&proof.dragShapeId===handle.shapeId?
          <ProgramUiDragHandle key={handle.shapeId} handle={handle} viewBox={draw.viewBox} sequence={projection!.sequence}
            enabled={connected&&!interactiveDisabled&&!rangeOwner} pointerEnabled={executionMode==="local"} pending={pending}
            onDrag={(point,origin)=>dispatch({type:"drag",target:id,shapeId:handle.shapeId,...point,origin})}
            onGestureChange={onDragGestureChange} onStop={onDragStop}/>:undefined;
        return child(draw?<ProgramScene draw={draw} label={node.label} dark={dark} drag={drag} dragPointerEnabled={executionMode==="local"} onPointer={active&&!dragging&&!rangeOwner?(x,y)=>dispatch({type:"pointer",target:id,x,y}):undefined}/>:null);
      }
    }
  }
  // A receipt updates text, never the position of the native control tree.
  // Moving it above a pending gesture shifts the actual pointer target.
  const receiptDetails=<div className="bm-program-receipt" data-placement="footer"><small className="bm-program-connection-label" role={pending?"status":undefined}>{connectionState==="pending"?(executionMode==="local"?t("本地计算中…","Calculating locally…"):t("等待 Host 交互回执…","Waiting for Host confirmation…")):connectionState==="connected"?(executionMode==="local"?t("本地交互 · 无模型调用","Local interaction · no model call"):t("交互由 Host 处理，结果以回执为准","Host interaction · results require confirmation")):connectionState==="disabled"?t("交互暂不可用","Interaction unavailable"):t("仅预览 · 未启用交互","Preview only · not connected")}</small>
      <details className="bm-program-validation"><summary>{proof?.failedEvents?t("部分交互未通过 · 检查说明","Some interactions failed · details"):t("行为及结论未独立核验","Behavior and conclusions not independently verified")}</summary>
      <p>{t("初始投影已通过隔离校验。","Initial projection passed isolation checks.")}</p>
      {proof?.testedEvents!==undefined&&<small className="bm-program-probe" data-program-probe="sampled">{t(`Host 抽样 ${proof.testedEvents} 个事件 · ${proof.changedEvents??0} 个产生变化${proof.geometryChanged?" · 图形随操作变化":""}${proof.failedEvents? ` · ${proof.failedEvents} 个未通过`:""}；未独立认证全部行为或结论。`,`Host sampled ${proof.testedEvents} events · ${proof.changedEvents??0} changed${proof.geometryChanged?" · geometry changed":""}${proof.failedEvents? ` · ${proof.failedEvents} failed`:""}; not all behavior or conclusions independently verified.`)}</small>}</details>
    </div>;
  return <section className={`bm-program-ui${dark?" is-dark":""}`} data-program-validation="init-checked" data-program-reduced-motion={String(reduced)} data-program-locale={locale} data-program-connection={connectionState} data-program-sequence={projection.sequence} data-program-interaction-checked={proof?.interactionChecked?"true":"false"}>
    {render(projection.output.view.root)}
    {receiptDetails}
  </section>;
}
