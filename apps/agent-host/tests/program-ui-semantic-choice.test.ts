import assert from "node:assert/strict";
import test from "node:test";
import { lowerProgramUiTree, ProgramUiOutputSchema } from "@better-me/agent-contracts";
const option=(key:string,selected:boolean)=>({kind:"button",key,label:key,selected});
const group=(children:unknown[])=>({kind:"stack",key:"mode",role:"choice",label:"Deployment mode",direction:"column",children});
const raw=(tree:unknown)=>({state:null,tree});
test("native semantic choice, compact progress and evidence preserve generic data and stable keys",()=>{
 const tree={kind:"stack",direction:"column",children:[group([option("Canary",true),option("Rolling",false)]),{kind:"progress",label:"Checks",value:2,max:5,unit:"items"},{kind:"text",variant:"evidence",language:"en-US",text:"The logs show success."},{kind:"text",variant:"status",tone:"success",text:"Ready"}]};
 const output=lowerProgramUiTree(raw(tree));
 assert.equal(output.view.nodes.find(n=>n.id==="mode")?.kind,"stack");
 assert.deepEqual(output.view.nodes.find(n=>n.id==="Canary"),{kind:"button",id:"Canary",label:"Canary",selected:true});
 assert.equal(ProgramUiOutputSchema.safeParse(output).success,true);
});
test("reject ambiguous choice state, orphan option, missing group identity/label and invalid progress",()=>{
 for(const tree of [
  group([option("A",true),option("B",true)]),group([option("A",true),{kind:"button",key:"B",label:"B"}]),
  group([option("A",true)]),group(Array.from({length:13},(_,i)=>option(String(i),false))),
  option("A",false),{...group([option("A",false),option("B",false)]),key:undefined},
  {...group([option("A",false),option("B",false)]),label:""},
  {kind:"text",variant:"evidence",text:"unsafe",language:"en\" onclick=abc"},{kind:"progress",label:"Checks",value:6,max:5},{kind:"progress",label:"Checks",value:0,max:0},
 ]) assert.throws(()=>lowerProgramUiTree(raw(tree)),/program_ui_tree_/);
});
test("old button and stack output retain shape without new fields",()=>{
 const output=lowerProgramUiTree(raw({kind:"stack",direction:"row",children:[{kind:"button",key:"go",label:"Go"}]}));
 assert.deepEqual(output,{state:null,view:{root:"auto:0",nodes:[{id:"auto:0",kind:"stack",direction:"row",children:["go"]},{id:"go",kind:"button",label:"Go"}]},draw:[]});
});

test("isolated Host reducer confirms exact selected target in the same group; unchanged or redirected selection fails closed",async()=>{
 const {verifyProgramUiDraft,runProgramUiEvent}=await import("../src/capabilities/program-ui.js");
 const {ProgramUiEnvSchema,isProgramUiLocalEventRejection}=await import("@better-me/agent-contracts");
 const env=ProgramUiEnvSchema.parse({logicalTimeMs:0,deltaMs:0,seed:1,viewport:{width:480,height:300,pixelRatio:1},theme:"light"});
 const source=(selection:string)=>`({state,event})=>{const current=${selection};return {state:{current},view:{root:'mode',nodes:[{kind:'stack',id:'mode',role:'choice',label:'Policy',direction:'column',children:['a','b']},{kind:'button',id:'a',label:'Canary',selected:current==='a'},{kind:'button',id:'b',label:'Rolling',selected:current==='b'}]},draw:[]}}`;
 const draft=(selection:string)=>({kind:"program",runtime:"quickjs-ui-v1",source:source(selection),initialState:{current:"a"},resources:[],capabilities:[]});
 const identity={artifactId:"semantic-choice-qa",revision:1};
 const {artifact,snapshot}=await verifyProgramUiDraft(draft("event.type==='press'?event.target:state.current"),identity);
 const next=await runProgramUiEvent(artifact,snapshot,{type:"press",target:"b"},env,{expectedSequence:0});
 assert.equal(next.sequence,1);assert.deepEqual(next.output.state,{current:"b"});
 assert.equal(next.output.view.nodes.find(n=>n.id==="b")?.kind,"button");
 await assert.rejects(runProgramUiEvent(artifact,next,{type:"press",target:"b"},env,{expectedSequence:1}),/program_ui_event_not_allowed/);
 const invalid=await verifyProgramUiDraft(draft("state.current"),identity);
 await assert.rejects(runProgramUiEvent(invalid.artifact,invalid.snapshot,{type:"press",target:"b"},env,{expectedSequence:0}),error=>error instanceof Error&&error.message==="program_ui_choice_mismatch"&&isProgramUiLocalEventRejection(error));
 assert.deepEqual(invalid.snapshot.output.state,{current:"a"});
});
