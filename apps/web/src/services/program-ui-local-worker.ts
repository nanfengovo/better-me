import { newQuickJSWASMModule, newVariant, RELEASE_SYNC } from "quickjs-emscripten";
import wasmUrl from "betterme-quickjs-release-wasm?url";
import { handleProgramUiWorkerInvocation, evaluateProgramUiInQuickJs } from "@better-me/agent-contracts/program-ui-worker";

// This is a trusted, packaged worker entry. The model's source never crosses
// into the JS realm of the browser. Only the guest QuickJS-WASM realm sees it.
const scope=self as unknown as {
 addEventListener(type:"message",handler:(event:MessageEvent<unknown>)=>void):void;
 postMessage(value:unknown):void;
};
// Vite dev optimizer relocates package JS but not Emscripten's sibling
// wasm binary. Explicit bundler asset URLs work in both Vite and packaged
// builds and avoid fetching an HTML fallback under a .wasm name.
const engine=newQuickJSWASMModule(newVariant(RELEASE_SYNC,{wasmLocation:wasmUrl}));
scope.addEventListener("message",event=>{
 void handleProgramUiWorkerInvocation(event.data,async(wrapper,input)=>
   evaluateProgramUiInQuickJs(await engine,wrapper,input))
 .then(reply=>{if(reply)scope.postMessage(reply);})
 .catch(()=>{ /* Parent watchdog closes the worker; no raw error crosses. */ });
});
