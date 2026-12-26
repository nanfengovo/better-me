import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSafeFormula, validateSafeFormula, replyFormulaVariables, SimulationBlockSchema, runReplySimulation } from "@better-me/agent-contracts";

const near=(actual:number|undefined|null,expected:number)=>{
  assert.equal(typeof actual,"number");
  assert.ok(Math.abs(actual!-expected)<1e-9,`expected ${expected}, got ${actual}`);
};

test("restricted math functions use radians and single declared numeric operands",()=>{
  const scope=new Set(["angle","distance"]);
  for(const expr of ["sin(angle)","cos(angle)","sqrt(distance)","sin(cos(angle))"]){
    assert.equal(validateSafeFormula(expr,scope).ok,true,expr);
  }
  near(evaluateSafeFormula("sin(angle)",{angle:Math.PI/2}),1);
  near(evaluateSafeFormula("cos(angle)",{angle:Math.PI}),-1);
  near(evaluateSafeFormula("sqrt(distance)",{distance:9}),3);
  assert.deepEqual(replyFormulaVariables("sin(angle)+sqrt(distance)"),["angle","distance"]);
});

test("math rejects invalid arity, unknown variables, unsafe calls and nonfinite/domain failures",()=>{
  const scope=new Set(["x"]);
  for(const expr of ["sin()","cos(0,1)","sqrt(1,2)","sqrt(secret)","Math.sin(x)","sin(x).constructor","sin(x);alert(1)","sin(".repeat(20)+"0"+")".repeat(20),"sin("+"1+".repeat(300)+"1)"]){
    assert.equal(validateSafeFormula(expr,scope).ok,false,expr);
    assert.equal(evaluateSafeFormula(expr,{x:0}),null,expr);
  }
  assert.equal(evaluateSafeFormula("sqrt(-1)",{}),null);
  assert.equal(evaluateSafeFormula("sin(1/0)",{}),null);
  assert.equal(evaluateSafeFormula("cos(x)",{x:Infinity}),null);
  assert.equal(evaluateSafeFormula("choose(0,sqrt(-1),3)",{}),3);
  assert.equal(evaluateSafeFormula("choose(1,sqrt(-1),3)",{}),null);
  assert.equal(evaluateSafeFormula("choose(0,sqrt(1,2),3)",{}),null);
});

const motion={kind:"simulation",steps:8,stepLabel:"Step",assumptions:"Fictional rotating point; radians, fixed logical timestep dt=0.5 seconds, display speed is independent.",inputs:[{id:"dt",label:"Logical step",min:0.5,max:1,defaultValue:0.5,step:0.5},{id:"radius",label:"Radius",min:10,max:20,defaultValue:10,step:10}],state:[{id:"phase",initial:"0",next:"t*dt"}],metrics:[{id:"time",label:"Logical time",formula:"t*dt",unit:"s"},{id:"distance",label:"Radius",formula:"sqrt(radius*radius)"}],scene:[{kind:"circle",id:"point",x:"50+radius*cos(phase)",y:"50+radius*sin(phase)",radius:2}],charts:[{title:"Time",metrics:["time"]}]};

test("generic simulation maintains frame index and explicit physical time, shared geometry and metrics",()=>{
  const block=SimulationBlockSchema.parse(motion);
  const result=runReplySimulation(block);
  assert.ok(result.ok);
  for(let i=0;i<=block.steps;i++){
    const frame=result.frames[i]!;
    near(frame.values.t,i);near(frame.metrics.time,i*0.5);near(frame.metrics.distance,10);
    near(frame.scene?.[0]?.x,50+10*Math.cos(i*0.5));near(frame.scene?.[0]?.y,50+10*Math.sin(i*0.5));
  }
  const changed=runReplySimulation(block,{dt:1,radius:20});assert.ok(changed.ok);
  near(changed.frames[3]!.metrics.time,3);near(changed.frames[3]!.scene?.[0]?.x,50+20*Math.cos(3));
  assert.deepEqual(runReplySimulation(block),result);
});

test("domain failures after a legal parameter change fail at the exact first invalid frame",()=>{
  const block=SimulationBlockSchema.parse({...motion,state:[{id:"phase",initial:"0",next:"sqrt(3-t*dt)"}]});
  const result=runReplySimulation(block,{dt:1});assert.equal(result.ok,false);
  if(!result.ok)assert.equal(result.step,4);
});

test("explicit sample time survives canonical and compact simulation declaration without changing math",async()=>{
  const {SimulationDraftSchema,compileSimulationDraft}=await import("../src/kernel/simulation-draft.js");
  const timedMotion={...motion,inputs:[{...motion.inputs[0]!,min:0.05,max:0.1,defaultValue:0.05,step:0.05},motion.inputs[1]!]};
  const timed=SimulationBlockSchema.parse({...timedMotion,samplePeriodMs:50});
  assert.equal(timed.samplePeriodMs,50);
  assert.deepEqual(runReplySimulation(timed),runReplySimulation(SimulationBlockSchema.parse(timedMotion)));
  assert.equal(SimulationBlockSchema.parse(motion).samplePeriodMs,undefined);
  const {scene:_,stepLabel:__,...draft}=timedMotion;
  const compact={...draft,metrics:[{id:"time",label:"Time",formula:"t*dt",unit:"s"}],visuals:[{metric:"time",style:"dot"}],samplePeriodMs:50};
  const compiled=compileSimulationDraft(SimulationDraftSchema.parse(compact));
  assert.equal(compiled?.samplePeriodMs,50);
  for(const bad of [0,19,50.5,5001,Infinity,NaN,"50"]){
    assert.equal(SimulationBlockSchema.safeParse({...motion,samplePeriodMs:bad}).success,false);
    assert.equal(SimulationDraftSchema.safeParse({...draft,samplePeriodMs:bad}).success,false);
  }
});
