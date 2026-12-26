import { useEffect, useRef, type RefObject } from "react";
import type { ProgramUiDrawCommand } from "@better-me/agent-contracts";

const activeSelector='[data-program-playing="true"],[data-program-dragging="true"]';
const maxAnimatedShapes=12;
const entrance={duration:0.18,ease:[0.23,1,0.32,1] as [number,number,number,number]};

/** Motion is a host visual affordance, not a model capability. Never animate
 * coordinates or retain removed geometry: the latest accepted IR is authoritative.
 * The React-free Motion mini entry loads only for admitted native scenes. A slow/missing
 * chunk, reduced motion, or active timeline/drag keeps the real view fully static. */
export function useProgramSceneMotion(svg:RefObject<SVGSVGElement|null>,commands:readonly ProgramUiDrawCommand[],reduced=false){
  const previous=useRef<Set<string>|null>(null);
  useEffect(()=>{
    const el=svg.current;
    const before=previous.current;
    const ids=new Set(commands.map(command=>command.id));
    previous.current=ids;
    const win=el?.ownerDocument.defaultView;
    const root=el?.closest(".bm-program-ui");
    if(!el||!win||!root||typeof win.matchMedia!=="function"||typeof win.MutationObserver!=="function")return;
    const preference=win.matchMedia("(prefers-reduced-motion: reduce)");
    const mayAnimate=()=>!reduced&&!preference.matches&&el.isConnected&&!root.querySelector(activeSelector)&&el.ownerDocument.visibilityState!=="hidden";
    if(!mayAnimate())return;
    if(!before){
      // Warm the split chunk only for a real, visible, motion-enabled scene.
      // No loading state or animation dependency for ordinary chat replies.
      if(ids.size)void import("motion/mini").catch(()=>undefined);
      return;
    }
    const added=new Set([...ids].filter(id=>!before.has(id)));
    if(added.size===0||added.size>maxAnimatedShapes)return;
    const elements=[...el.querySelectorAll<SVGElement>("[data-program-shape]")].filter(shape=>added.has(shape.getAttribute("data-program-shape")??""));
    if(elements.length!==added.size||elements.some(shape=>typeof shape.animate!=="function"||typeof shape.getAnimations!=="function"))return;
    let disposed=false;
    let stopPlayback:(()=>void)|undefined;
    let observer:MutationObserver|undefined;
    let deadline:number|undefined;
    const started=performance.now();
    const clean=()=>{
      observer?.disconnect();observer=undefined;
      if(deadline!==undefined){win.clearTimeout(deadline);deadline=undefined;}
      preference.removeEventListener?.("change",check);
      el.ownerDocument.removeEventListener("visibilitychange",check);
      win.removeEventListener("pagehide",cancel);
      for(const shape of elements){
        if(shape.getAttribute("data-program-motion")==="entering"){
          shape.removeAttribute("data-program-motion");shape.style.removeProperty("opacity");
        }
      }
    };
    const cancel=()=>{disposed=true;try{stopPlayback?.();}finally{stopPlayback=undefined;clean();}};
    const check=()=>{if(!mayAnimate())cancel();};
    void import("motion/mini").then(({animate:animateMini})=>{
      // Do not dim already visible content if this is a slow initial load.
      if(disposed||!mayAnimate()||performance.now()-started>300||elements.some(shape=>!el.contains(shape)))return;
      const animations:ReturnType<typeof animateMini>[]=[];
      const nativeAnimations:Animation[]=[];
      stopPlayback=()=>{
        for(const animation of animations){try{animation.stop();}catch{/* The static accepted shape remains visible. */}}
        for(const native of nativeAnimations){try{native.cancel();}catch{/* It may already be finished. */}}
      };
      for(const shape of elements){
        const prior=new Set(shape.getAnimations());
        // WAAPI cancellation rejects the native finished promise independently of Motion's wrapper.
        // Observe only animations started by this trusted host effect; leave all others alone.
        try{animations.push(animateMini([shape],{opacity:[0.86,1]},entrance));}
        finally{for(const native of shape.getAnimations()){if(!prior.has(native)){nativeAnimations.push(native);void native.finished.catch(()=>undefined);}}}
        shape.setAttribute("data-program-motion","entering");
      }
      observer=new win.MutationObserver(check);
      observer.observe(root,{subtree:true,attributes:true,attributeFilter:["data-program-playing","data-program-dragging"]});
      preference.addEventListener?.("change",check);
      el.ownerDocument.addEventListener("visibilitychange",check);
      win.addEventListener("pagehide",cancel);
      deadline=win.setTimeout(cancel,400); // A suspended native animation must not retain an effect indefinitely.
      void Promise.all(animations.map(animation=>animation.finished)).then(()=>{if(!disposed){stopPlayback=undefined;clean();}}).catch(cancel);
    }).catch(()=>cancel()); // Effects must never prevent the verified static view.
    return cancel;
  },[svg,commands,reduced]);
}
