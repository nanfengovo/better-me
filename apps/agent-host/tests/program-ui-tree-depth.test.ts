import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import {
 PROGRAM_UI_LIMITS, ProgramUiEnvSchema, ProgramUiOutputSchema, boundedProgramUiJson, lowerProgramUiTree, ProgramUiTreeError,
 type ProgramUiLocalEvaluator,
} from "@better-me/agent-contracts";
import { ProgramUiLocalSession } from "../../../packages/agent-contracts/src/program-ui-local-session.js";
import { ProgramUiWorkerEvaluator } from "../../../packages/agent-contracts/src/program-ui-worker-protocol.js";
import { verifyProgramUiDraft, runProgramUiEvent } from "../src/capabilities/program-ui.js";

const env=ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:0,viewport:{width:480,height:360,pixelRatio:1},theme:"light"});
const inventoryDrawing=(n:number)=>({kind:"scene",key:"warehouse",label:"Fictional warehouse",draw:{viewBox:[0,0,100,100],
 commands:[{kind:"polygon",key:"storage",points:[[0,0],[n,0],[n,10]],fill:"#abc"},{kind:"path",key:"aisle",segments:[["M",0,20],["Q",n,30,n,40]],stroke:"#123"}],
}});
const stack=(child:unknown)=>({kind:"stack",direction:"column",children:[child]});
const wrap=(child:unknown,layers:number)=>{let out=child;for(let i=0;i<layers;i++)out=stack(out);return out;};
const stateAt=(depth:number)=>wrapState(0,depth);
function wrapState(value:unknown,depth:number){let out=value;for(let i=0;i<depth;i++)out={n:out};return out;}
function depth(value:unknown,current=0):number{
 return value&&typeof value==="object"?Math.max(current,...Object.values(value).map(v=>depth(v,current+1))):current;
}
function diagnostic(error:unknown,message:string,path?:readonly PropertyKey[]):boolean{
 return error instanceof ProgramUiTreeError&&!!error.issues?.some(issue=>issue.message===message&&(!path||JSON.stringify(issue.path)===JSON.stringify(path)));
}
function worker():ProgramUiLocalEvaluator{
 const worker=new Worker(new URL("./fixtures/program-ui-local-worker.ts",import.meta.url),{execArgv:["--import","tsx"],env:{}});
 return new ProgramUiWorkerEvaluator({
  postMessage:message=>worker.postMessage(message),
  listen:(message,failed)=>{worker.on("message",message);worker.on("error",failed);worker.on("exit",failed);return()=>{worker.off("message",message);worker.off("error",failed);worker.off("exit",failed);};},
  terminate:()=>{void worker.terminate();},
 });
}

test("hierarchical inventory geometry at raw depth 17 and 19 is allowed without raising generic JSON depth",()=>{
 for(const layers of [5,6]){
  const raw={state:{n:5},tree:wrap(inventoryDrawing(5),layers)};
  assert.equal(depth(raw),layers*2+7);
  assert.equal(boundedProgramUiJson(raw,PROGRAM_UI_LIMITS.outputBytes*4),false,"general JSON limit stays 16");
  const output=lowerProgramUiTree(raw);
  assert.ok(ProgramUiOutputSchema.safeParse(output).success);
  assert.equal(output.view.nodes.length,layers+1);
  assert.deepEqual(output.draw[0]?.commands[0],{id:"storage",kind:"polygon",points:[[0,0],[5,0],[5,10]],fill:"#abc"});
  assert.deepEqual(output.draw[0]?.commands[1],{id:"aisle",kind:"path",segments:[["M",0,20],["Q",5,30,5,40]],stroke:"#123"});
 }
});

test("actual Host and bounded QuickJS worker accept nested geometry and agree on local slider output",async()=>{
 const source=`({state,event})=>{const n=event.type==="input"?event.value:state.n;let node={kind:"scene",key:"warehouse",label:"Fictional warehouse",draw:{viewBox:[0,0,100,100],commands:[{kind:"polygon",key:"storage",points:[[0,0],[n,0],[n,10]],fill:"#abc"},{kind:"path",key:"aisle",segments:[["M",0,20],["Q",n,30,n,40]],stroke:"#123"}]}};for(let i=0;i<4;i++)node={kind:"stack",direction:"column",children:[node]};return {state:{n},tree:{kind:"stack",direction:"column",children:[{kind:"slider",key:"qty",label:"Quantity",min:0,max:10,step:1,value:n},node]}}}`;
 const block=await verifyProgramUiDraft({kind:"program",runtime:"quickjs-ui-v1",projection:"tree-v1",source,initialState:{n:5},resources:[],capabilities:[]},{artifactId:"nested-inventory-fixture",revision:1});
 assert.equal(block.receipt.sliderChanged,true);assert.equal(block.receipt.geometryChanged,true);
 const local=new ProgramUiLocalSession(block,{assertCurrent:()=>{},evaluator:worker()});
 try{
  const event={type:"input",target:"qty",value:8} as const;
  const [host,next]=await Promise.all([runProgramUiEvent(block.artifact,block.snapshot,event,env,{expectedSequence:0}),local.dispatch(event,env,0)]);
  assert.deepEqual(next,host);
  assert.deepEqual(next.output.state,{n:8});
  assert.equal(next.sequence,1);
 }finally{local.close();}
});

test("raw transport depth and state depth retain different precise bounded paths",()=>{
 const raw={state:{},tree:wrap(inventoryDrawing(5),7)};
 assert.equal(depth(raw),21);
 const exactPath=["tree",...Array.from({length:7},()=>["children",0]).flat(),"draw","commands",1,"segments",1,4];
 assert.throws(()=>lowerProgramUiTree(raw),e=>diagnostic(e,"program raw JSON depth budget",exactPath));
 const accepted={state:stateAt(16),tree:{kind:"text",variant:"body",text:"Static note"}};
 assert.ok(lowerProgramUiTree(accepted));
 assert.throws(()=>lowerProgramUiTree({...accepted,state:stateAt(17)}),e=>diagnostic(e,"program state depth budget",["state"]));
 const deepText=wrap({kind:"text",variant:"body",text:"Nested"},18);
 assert.throws(()=>lowerProgramUiTree({state:{},tree:deepText}),e=>diagnostic(e,"program raw JSON depth budget")||diagnostic(e,"program tree depth budget"));
});

test("unsafe raw data and limits remain rejected at shape, array, byte, state and canonical geometry boundaries",()=>{
 const geometric=inventoryDrawing(5);
 const root={state:{},tree:geometric};
 const badCoordinate=inventoryDrawing(5);
 badCoordinate.draw.commands[0]!.points![0]=[PROGRAM_UI_LIMITS.coordinate+1,0];
 const tooManyPoints=inventoryDrawing(5);
 tooManyPoints.draw.commands[0]!.points=Array.from({length:257},()=>[0,0]);
 const badPath=inventoryDrawing(5);
 badPath.draw.commands[1]!.segments=[["M",0,0],["Q",0,0]];
 const unsupportedNested={...geometric,PRIVATE_UNKNOWN:wrapState(0,12)};
 const sparse={...geometric,draw:{...geometric.draw,commands:new Array(1)}};
 let called=false;
 const getter={...geometric};Object.defineProperty(getter,"label",{enumerable:true,get(){called=true;return "bad";}});
 const cycle:Record<string,unknown>={kind:"stack",direction:"column"};cycle.children=[cycle];
 const shared=inventoryDrawing(5);
 const rootStack={kind:"stack",direction:"column",children:[shared,shared]};
 const longRaw={state:{},tree:{kind:"stack",direction:"column",children:Array.from({length:4},()=>({kind:"text",variant:"body",text:"中".repeat(2000)}))}};
 for(const value of [
   {...root,tree:badCoordinate},{...root,tree:tooManyPoints},{...root,tree:badPath},{...root,tree:unsupportedNested},
   {...root,tree:sparse},{...root,tree:getter},{...root,tree:cycle},{...root,tree:rootStack},
   {...root,state:{private:"x".repeat(PROGRAM_UI_LIMITS.stateBytes+1)}},longRaw,
   {...root,tree:{kind:"stack",direction:"column",children:new Array(4097).fill(0)}},
 ]){
  assert.throws(()=>lowerProgramUiTree(value),/program_ui_tree_/);
 }
 assert.equal(called,false);
 assert.throws(()=>lowerProgramUiTree({...root,tree:unsupportedNested}),e=>diagnostic(e,"program raw JSON shape",["tree","<field>"]));
 assert.throws(()=>lowerProgramUiTree(longRaw),e=>diagnostic(e,"program raw output byte budget"));
});
