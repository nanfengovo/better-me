import { ProgramUiLocalSession, ProgramUiWorkerEvaluator, type ProgramUiSnapshot } from "@better-me/agent-contracts/program-ui-worker";

/** Lazy factory, invoked solely by an owner-bound verified artifact view.
 * No worker is started on initial page load. CSP/worker incompatibility fails
 * closed; an unsuccessful input is never replayed to the server. */
export function createBrowserProgramUiEvaluator(){
 const worker=new Worker(new URL("./program-ui-local-worker.ts",import.meta.url),{type:"module",name:"betterme-program-ui"});
 return new ProgramUiWorkerEvaluator({
  postMessage:message=>worker.postMessage(message),
  listen:(message,failed)=>{
    const receive=(event:MessageEvent<unknown>)=>message(event.data);
    worker.addEventListener("message",receive);
    worker.addEventListener("error",failed);
    worker.addEventListener("messageerror",failed);
    return()=>{worker.removeEventListener("message",receive);worker.removeEventListener("error",failed);worker.removeEventListener("messageerror",failed);};
  },
  terminate:()=>worker.terminate(),
 });
}

export function createBrowserProgramUiSession(block:unknown,assertCurrent:()=>void,initialSnapshot?:ProgramUiSnapshot){
 assertCurrent();
 const evaluator=createBrowserProgramUiEvaluator();
 try{return new ProgramUiLocalSession(block,{assertCurrent,evaluator,initialSnapshot});}
 catch(error){evaluator.close();throw error;}
}
