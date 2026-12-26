import type { NativeDispatchTimeline } from "../tasks/provider-observation.js";
import type { NativeObservedProgress } from "./dispatch-observation.js";

/** Numeric milestones only, observed after the existing decoder accepts a frame.
 * No raw CLI event, text, credential, provider ID, tool or thinking payload enters this clock. */
export class NativeDispatchClock {
  private startedAt:number|undefined;
  private milestones={
    firstAcceptedFrameMs:null as number|null,
    firstProviderStreamFrameMs:null as number|null,
    firstPreterminalTextFrameMs:null as number|null,
    terminalFrameMs:null as number|null,
    runnerReturnedMs:null as number|null,
    firstHostReplyReleaseMs:null as number|null,
  };
  constructor(private readonly policy:NativeDispatchTimeline["deliveryPolicy"],private readonly now=()=>performance.now()){}
  start(){this.startedAt??=this.now();}
  private mark(key:keyof typeof this.milestones){
    if(this.startedAt===undefined||this.milestones[key]!==null)return;
    const elapsed=Math.round(this.now()-this.startedAt);
    if(Number.isSafeInteger(elapsed)&&elapsed>=0&&elapsed<=600_000)this.milestones[key]=elapsed;
  }
  observeFrame(progress:NativeObservedProgress){
    if(progress==="none")return;
    this.mark("firstAcceptedFrameMs");
    if(progress==="provider_stream_started")this.mark("firstProviderStreamFrameMs");
    if(progress==="text_frame"||progress==="answer_fragment")this.mark("firstPreterminalTextFrameMs");
    if(progress==="terminal_frame")this.mark("terminalFrameMs");
  }
  runnerReturned(){this.mark("runnerReturnedMs");}
  hostReplyReleased(){this.mark("firstHostReplyReleaseMs");}
  snapshot():NativeDispatchTimeline{return Object.freeze({version:1,basis:"local_runner_admission",deliveryPolicy:this.policy,...this.milestones});}
}
