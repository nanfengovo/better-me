import { PROGRAM_UI_LIMITS } from "./program-ui.js";

/** Minimal structural interface of the QuickJS-WASM library. The trusted
 * worker imports a pinned engine; this stays independent of platform bundles. */
type Handle={dispose():void};
type Context<H extends Handle>={
 evalCode(source:string,filename?:string):{value:H;error?:undefined}|{error:H;value?:undefined};
 typeof(value:H):string; getString(value:H):string; dispose():void;
};
export interface ProgramUiQuickJsEngine<H extends Handle> {
 newRuntime(): {
   setMemoryLimit(bytes:number):void;
   setMaxStackSize(bytes:number):void;
   setInterruptHandler(handler:()=>boolean):void;
   newContext():Context<H>;
   dispose():void;
 };
}
export const PROGRAM_UI_QUICKJS_BUDGET=Object.freeze({heapBytes:16*1024*1024,stackBytes:256*1024,executionMs:150,inputBytes:16*1024});
/** Run exclusively in a trusted worker, never on the renderer/main thread.
 * No host handle is created or exposed. The engine is reusable and each
 * event receives a fresh context, so only validated JSON state survives. */
export function evaluateProgramUiInQuickJs<H extends Handle>(engine:ProgramUiQuickJsEngine<H>,wrapper:string,input:unknown):string {
 const serialized=JSON.stringify(input);
 if(typeof serialized!=="string"||new TextEncoder().encode(serialized).length>PROGRAM_UI_QUICKJS_BUDGET.inputBytes)throw Error("program_ui_worker_invalid");
 if(new TextEncoder().encode(wrapper).length>64*1024)throw Error("program_ui_worker_invalid");
 const runtime=engine.newRuntime();
 let vm:Context<H>|undefined;
 try{
   runtime.setMemoryLimit(PROGRAM_UI_QUICKJS_BUDGET.heapBytes);
   runtime.setMaxStackSize(PROGRAM_UI_QUICKJS_BUDGET.stackBytes);
   const deadline=performance.now()+PROGRAM_UI_QUICKJS_BUDGET.executionMs;
   runtime.setInterruptHandler(()=>performance.now()>deadline);
   vm=runtime.newContext();
   // Only the isolated engine executes the trusted quoted guest wrapper.
   const result=vm.evalCode("("+wrapper+")(JSON.parse("+JSON.stringify(serialized)+"))","program-ui-guest.js");
   if(result.error){result.error.dispose();throw Error("program_ui_worker_failed");}
   const value=result.value;
   if(!value)throw Error("program_ui_worker_failed");
   try{
     if(vm.typeof(value)!=="string")throw Error("program_ui_worker_invalid");
     const output=vm.getString(value);
     if(new TextEncoder().encode(output).length>PROGRAM_UI_LIMITS.outputBytes)throw Error("program_ui_worker_invalid");
     return output;
   }finally{value.dispose();}
 }finally{try{vm?.dispose();}finally{runtime.dispose();}}
}
