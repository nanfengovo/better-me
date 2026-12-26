import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {motionFixtures} from "./fixtures/program-ui-motion-qa.mjs";
import {assertMotionSnapshot} from "./verify-program-ui-motion.mjs";

// This is fixture arithmetic and oracle checking in Node's vm only, NOT the
// application's trust boundary/test of QuickJS, browser or a commercial model.
function runner(fixture){
  const ctx=vm.createContext(Object.create(null),{codeGeneration:{strings:false,wasm:false}});
  vm.runInContext("const program="+fixture.draft.source,ctx,{timeout:200});
  let state=JSON.parse(fixture.draft.initialStateJson);
  return event=>{
    ctx.input=JSON.parse(JSON.stringify({state,event}));
    const result=JSON.parse(vm.runInContext("JSON.stringify(program(input))",ctx,{timeout:200}));
    state=result.state;
    return result;
  };
}
function snapshot(output){
  const timeline=output.view.nodes.find(node=>node.id==="time");
  const marker=output.draw[0].commands.find(shape=>shape.id==="marker");
  const anchor=output.draw[0].commands.find(shape=>shape.id==="anchor");
  return {position:timeline.positionMs,duration:timeline.durationMs,
    parameter:output.view.nodes.find(node=>node.id==="parameter").value,
    speed:output.state.speed??null,marker:[marker.cx,marker.cy],anchorX:anchor?.cx??null,anchorY:anchor?.cy??null};
}
test("oscillator is a non-projectile holdout with a visibly different midpoint and 100 independent frame inputs",()=>{
  const fixture=motionFixtures.oscillator,run=runner(fixture);
  const init=snapshot(run({type:"init"}));
  const midpoint=snapshot(run({type:"seek",target:"time",origin:"manual",positionMs:Math.floor(init.duration/2)}));
  assert.notDeepEqual(midpoint.marker,init.marker,"Host midpoint probe must produce a real geometry change");
  const unique=new Set();
  for(let i=1;i<=100;i++){
    const current=snapshot(run({type:"seek",target:"time",origin:"playback",positionMs:i*53}));
    assertMotionSnapshot(fixture,current);unique.add(current.marker.join(","));
  }
  assert.ok(unique.size>80);
  const dragged=snapshot(run({type:"drag",target:"scene",shapeId:"anchor",origin:"pointer",x:40,y:80}));
  assert.equal(dragged.anchorX,40);assert.equal(dragged.anchorY,80);assertMotionSnapshot(fixture,dragged);
  const adjusted=snapshot(run({type:"input",target:"parameter",value:2}));
  assertMotionSnapshot(fixture,adjusted);
});
test("same-topic synthetic projectile reference checks landing and independent angle-dependent range",()=>{
  const fixture=motionFixtures.projectile,run=runner(fixture);
  for(const angle of [30,45,60]){
    let out=run({type:"input",target:"parameter",value:angle});
    let snap=snapshot(out);assertMotionSnapshot(fixture,snap);
    for(const p of [0,Math.floor(snap.duration/2),snap.duration]){
      out=run({type:"seek",target:"time",origin:"manual",positionMs:p});
      snap=snapshot(out);assertMotionSnapshot(fixture,snap);
    }
    assert.ok(Math.abs(snap.marker[1]-85)<.02);
    const range=Number(out.view.nodes.find(node=>node.id==="range").value);
    assert.ok(Math.abs(range-400*Math.sin(2*angle*Math.PI/180)/9.8)<.0001);
  }
});
test("the reference oracle rejects a clock-only or fabricated geometry",()=>{
  const f=motionFixtures.oscillator,run=runner(f);
  const sample=snapshot(run({type:"seek",target:"time",origin:"manual",positionMs:250}));
  assertMotionSnapshot(f,sample);
  assert.throws(()=>assertMotionSnapshot(f,{...sample,marker:[50,55]}));
  assert.throws(()=>assertMotionSnapshot(f,{...sample,duration:60000}));
});
