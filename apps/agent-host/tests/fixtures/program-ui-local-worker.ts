import { parentPort } from "node:worker_threads";
import { getQuickJS } from "quickjs-emscripten";
import { handleProgramUiWorkerInvocation } from "../../../../packages/agent-contracts/src/program-ui-worker-protocol.js";
import { evaluateProgramUiInQuickJs } from "../../../../packages/agent-contracts/src/program-ui-quickjs-engine.js";

const engine=getQuickJS();
parentPort?.on("message",async raw=>{
 const response=await handleProgramUiWorkerInvocation(raw,async(wrapper,input)=>evaluateProgramUiInQuickJs(await engine,wrapper,input));
 if(response)parentPort?.postMessage(response);
});
