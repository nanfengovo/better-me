/** Opt-in, local diagnostic only. No network, storage or global timeline marks.
 * RAF samples are page-visible scheduling estimates, NOT compositor/OS paint. */
export type ReplyRenderBinding = Readonly<{taskId:string;replyId:string;generation:number}>;
export type ReplyRenderClock = {
  now:()=>number;
  visible:()=>boolean;
  requestFrame:(callback:()=>void)=>number;
  cancelFrame:(id:number)=>void;
  onVisibilityChange:(callback:()=>void)=>()=>void;
};
export type ReplyRenderLease = {
  /** Populated only by the authenticated reply consumer. Never model input. */
  authenticated:boolean;
  signal:AbortSignal;
  isCurrent:(binding:ReplyRenderBinding)=>boolean;
};
type ProfilerPhase="mount"|"update"|"nested-update";
type InteractionKind="local"|"host";
type Visibility=0|1;
type RecordFields =
  | {kind:"reply-dom-commit";receiptToDomMs:number;visibilityInterrupted:Visibility}
  | {kind:"reply-two-raf-approx";receiptToApproxMs:number;domToApproxMs:number}
  | {kind:"profiler-render-commit";phase:ProfilerPhase;actualDurationMs:number;baseDurationMs:number;receiptToCommitClockMs:number}
  | {kind:"interaction-dom-commit";interaction:InteractionKind;ordinal:number;eventToDomMs:number;visibilityInterrupted:Visibility;eventToDispatchMs?:number;dispatchToHostReceiptMs?:number;hostReceiptToDomMs?:number}
  | {kind:"interaction-two-raf-approx";interaction:InteractionKind;ordinal:number;eventToApproxMs:number;domToApproxMs:number;hostReceiptToApproxMs?:number};
export type ReplyRenderRecord=Readonly<ReplyRenderBinding&RecordFields>;
const MAX_RECORDS=48;
const MAX_ELAPSED_MS=24*60*60*1000;
// Current conversation task and reply identities are Host-assigned opaque IDs.
// An unsupported future identity format fails closed (no diagnostics).
const taskId=/^ct_[a-f0-9]{32}$/;
const replyId=/^msg_(?:[a-f0-9]{28}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/;
const stamp=(v:number)=>Number.isFinite(v)&&v>=0?v:undefined;
function duration(end:number,start:number):number|undefined{
  const d=end-start;return Number.isFinite(d)&&d>=0&&d<=MAX_ELAPSED_MS?Math.round(d*100)/100:undefined;
}
export function browserReplyRenderClock(win:Window=window,doc:Document=win.document):ReplyRenderClock{
  return {now:()=>win.performance.now(),visible:()=>doc.visibilityState==="visible",
    requestFrame:cb=>win.requestAnimationFrame(()=>cb()),cancelFrame:id=>win.cancelAnimationFrame(id),
    onVisibilityChange:cb=>{doc.addEventListener("visibilitychange",cb);return()=>doc.removeEventListener("visibilitychange",cb);}};
}
interface Operation {token:symbol;ordinal:number;kind:InteractionKind;started:number;wasHidden:boolean;dispatch?:number;receipt?:number;committed:boolean;}
interface FrameProbe {id?:number;cancelled:boolean;stillMounted:()=>boolean;interaction?:symbol;}
/** Create once when an authenticated new final reply has been accepted by the
 * client, BEFORE scheduling its React state update. No probe for replayed,
 * provisional, restored/history, anonymous, or mismatched task/reply data.
 * The caller is responsible for verifying the Host receipt and identity lease;
 * 'liveVerified' must be derived from that verified current delivery, never UI
 * markup or model-supplied values. Lease is rechecked on every event/frame.
 */
export function beginVerifiedReplyRender({binding,lease,clock,liveVerified,enabled}:{binding:ReplyRenderBinding;lease:ReplyRenderLease;clock:ReplyRenderClock;liveVerified:boolean;enabled:boolean}){
  const scope=Object.freeze({taskId:binding.taskId,replyId:binding.replyId,generation:binding.generation});
  const leaseMatches=()=>{try{return !lease.signal.aborted&&lease.authenticated&&lease.isCurrent(scope);}catch{return false;}};
  if(!enabled||!liveVerified||!taskId.test(scope.taskId)||!replyId.test(scope.replyId)||!Number.isSafeInteger(scope.generation)||scope.generation<0||!leaseMatches())return null;
  const now=()=>{try{return stamp(clock.now());}catch{return undefined;}};
  const visible=()=>{try{return clock.visible();}catch{return false;}};
  const mounted=(check:()=>boolean)=>{try{return check();}catch{return false;}};
  const acceptedAt=now();if(acceptedAt===undefined)return null;
  const records:ReplyRenderRecord[]=[];
  let disposed=false,unsubscribe=()=>{},firstCommit=false,replyWasHidden=!visible(),nextOrdinal=0,operation:Operation|undefined;
  const frames=new Set<FrameProbe>();
  function cancelFrame(probe:FrameProbe){probe.cancelled=true;if(probe.id!==undefined){try{clock.cancelFrame(probe.id);}catch{/* unavailable scheduler */}}frames.delete(probe);}
  function cancelAllFrames(){for(const probe of frames)cancelFrame(probe);}
  function cancelInteractionFrames(token:symbol){for(const probe of frames)if(probe.interaction===token)cancelFrame(probe);}
  function dispose(){if(disposed)return;disposed=true;cancelAllFrames();records.length=0;operation=undefined;try{unsubscribe();}catch{/* diagnostics cleanup must not break UI */}lease.signal.removeEventListener("abort",dispose);}
  function active(){if(disposed)return false;if(!leaseMatches()){dispose();return false;}return true;}
  function add(fields:RecordFields){if(!active())return;records.push(Object.freeze({...scope,...fields}));if(records.length>MAX_RECORDS)records.shift();}
  function frameApprox(stillMounted:()=>boolean,callback:(at:number)=>void,interaction?:symbol){
    if(!active()||!visible()||!mounted(stillMounted))return;
    const probe:FrameProbe={cancelled:false,stillMounted,interaction};frames.add(probe);
    function allowed(){return !probe.cancelled&&active()&&visible()&&mounted(probe.stillMounted);}
    function request(fn:()=>void){try{probe.id=clock.requestFrame(fn);}catch{cancelFrame(probe);}}
    request(()=>{
      if(!allowed()){cancelFrame(probe);return;}
      request(()=>{
        if(!allowed()){cancelFrame(probe);return;}
        frames.delete(probe);const at=now();if(at!==undefined)callback(at);
      });
    });
  }
  // A hidden-and-visible interval may occur before the next RAF; explicit
  // visibility listener prevents a false claim of an uninterrupted estimate.
  try{unsubscribe=clock.onVisibilityChange(()=>{if(!active())return;if(!visible()){replyWasHidden=true;if(operation)operation.wasHidden=true;cancelAllFrames();}});}catch{dispose();return null;}
  lease.signal.addEventListener("abort",dispose,{once:true});
  if(!leaseMatches()){dispose();return null;}
  return {
    /** Call from a layout effect after the actual scoped ready DOM exists. */
    markReplyDomCommit(stillMounted:()=>boolean){
      if(!active()||firstCommit||!mounted(stillMounted))return;
      const at=now();if(at===undefined)return;const lag=duration(at,acceptedAt);if(lag===undefined)return;
      firstCommit=true;const hidden=replyWasHidden||!visible();
      add({kind:"reply-dom-commit",receiptToDomMs:lag,visibilityInterrupted:hidden?1:0});
      if(hidden)return;
      frameApprox(stillMounted,frame=>{const total=duration(frame,acceptedAt),after=duration(frame,at);if(total!==undefined&&after!==undefined)add({kind:"reply-two-raf-approx",receiptToApproxMs:total,domToApproxMs:after});});
    },
    /** React Profiler actualDuration is time rendering the measured subtree,
     * not DOM commit cost, wall latency or paint. Production profiling may
     * supply no callback; absence must remain unknown, not 0ms. */
    markProfiler(phase:ProfilerPhase,actualDuration:number,baseDuration:number,commitTime:number){
      if(!active()||!(phase==="mount"||phase==="update"||phase==="nested-update"))return;
      const at=now();if(at===undefined||commitTime>at+2)return;
      const clockLag=duration(commitTime,acceptedAt),actual=duration(actualDuration,0),base=duration(baseDuration,0);
      if(clockLag!==undefined&&actual!==undefined&&base!==undefined)add({kind:"profiler-render-commit",phase,actualDurationMs:actual,baseDurationMs:base,receiptToCommitClockMs:clockLag});
    },
    /** Record actual explicit user operation, not generated action payload.
     * Only latest pending operation is retained; rapid superseded sliders do
     * not fabricate frame receipts. Return an opaque in-memory correlation. */
    beginInteraction(kind:InteractionKind){
      if(!active()||!firstCommit||!(kind==="local"||kind==="host"))return null;
      const at=now();if(at===undefined)return null;
      if(operation)cancelInteractionFrames(operation.token);
      operation={token:Symbol(),ordinal:++nextOrdinal,kind,started:at,wasHidden:!visible(),committed:false};return operation.token;
    },
    markHostDispatched(token:symbol){
      if(!active()||operation?.token!==token||operation.kind!=="host"||operation.dispatch!==undefined||operation.committed)return;
      const at=now();if(at!==undefined&&duration(at,operation.started)!==undefined)operation.dispatch=at;
    },
    /** Only after accepted, same-scope actual Host result—not request start,
     * spinner commit, HTTP transport completion or unresolved error. */
    markHostReceipt(token:symbol){
      if(!active()||operation?.token!==token||operation.kind!=="host"||operation.dispatch===undefined||operation.receipt!==undefined||operation.committed)return;
      const at=now();if(at!==undefined&&duration(at,operation.dispatch)!==undefined)operation.receipt=at;
    },
    markInteractionDomCommit(token:symbol,stillMounted:()=>boolean){
      if(!active()||operation?.token!==token||operation.committed||!mounted(stillMounted))return;
      const op=operation,at=now();if(at===undefined)return;
      const total=duration(at,op.started);if(total===undefined)return;
      let hostFields:{eventToDispatchMs?:number;dispatchToHostReceiptMs?:number;hostReceiptToDomMs?:number}={};
      if(op.kind==="host"){
        if(op.dispatch===undefined||op.receipt===undefined)return; // pending indicator != result
        const dispatchLag=duration(op.dispatch,op.started),wait=duration(op.receipt,op.dispatch),resultLag=duration(at,op.receipt);
        if(dispatchLag===undefined||wait===undefined||resultLag===undefined)return;
        hostFields={eventToDispatchMs:dispatchLag,dispatchToHostReceiptMs:wait,hostReceiptToDomMs:resultLag};
      }
      op.committed=true;const hidden=op.wasHidden||!visible();
      add({kind:"interaction-dom-commit",interaction:op.kind,ordinal:op.ordinal,eventToDomMs:total,visibilityInterrupted:hidden?1:0,...hostFields});
      if(hidden)return;
      // If superseded before second RAF, that frame may show newer state; omit.
      frameApprox(()=>operation===op&&stillMounted(),frame=>{const totalApprox=duration(frame,op.started),domApprox=duration(frame,at),postHostApprox=op.receipt===undefined?undefined:duration(frame,op.receipt);if(totalApprox!==undefined&&domApprox!==undefined)add({kind:"interaction-two-raf-approx",interaction:op.kind,ordinal:op.ordinal,eventToApproxMs:totalApprox,domToApproxMs:domApprox,...(postHostApprox!==undefined?{hostReceiptToApproxMs:postHostApprox}:{})});},op.token);
    },
    cancelInteraction(token:symbol){if(active()&&operation?.token===token){cancelInteractionFrames(token);operation=undefined;}},
    /** Bounded in-memory numeric receipts for the current authenticated reply.
     * No text, URL, model payload, thought stream or principal ID returned. */
    snapshot():readonly ReplyRenderRecord[]{return active()?records.slice():[];},
    dispose,
  };
}
