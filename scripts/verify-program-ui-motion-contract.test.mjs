import assert from "node:assert/strict";
import test from "node:test";
import {motionFixtures} from "./fixtures/program-ui-motion-qa.mjs";
import {verifyProgramUiDraft, runProgramUiEvent} from "../apps/agent-host/src/capabilities/program-ui.ts";

// Actual Host QuickJS admission of the synthetic browser fixture. Excludes
// renderer and browser/worker lifecycle; no model, network or credentials.
const env={logicalTimeMs:0,deltaMs:0,seed:1,viewport:{width:480,height:360,pixelRatio:1},theme:"light"};
for(const [name,fixture] of Object.entries(motionFixtures)){
  test("Host admits exact motion fixture: "+name,async()=>{
    const {initialStateJson,...draft}=fixture.draft;
    const block=await verifyProgramUiDraft({...draft,initialState:JSON.parse(initialStateJson),resources:[],capabilities:[]},{artifactId:"motion-fixture:"+name,revision:1});
    assert.equal(block.receipt.timelineChecked,true);
    assert.equal(block.receipt.timelineId,"time");
    assert.equal(block.receipt.geometryChanged,true);
    const step=await runProgramUiEvent(block.artifact,block.snapshot,{type:"seek",target:"time",positionMs:100,origin:"manual"},env,{expectedSequence:0});
    const time=step.output.view.nodes.find(node=>node.id==="time");
    assert.equal(time.positionMs,100);
    assert.equal(step.sequence,1);
    if(fixture.hasDrag){
      assert.equal(block.receipt.dragChecked,true);
      assert.equal(block.receipt.dragSceneId,"scene");assert.equal(block.receipt.dragShapeId,"anchor");
      const dragged=await runProgramUiEvent(block.artifact,step,{type:"drag",target:"scene",shapeId:"anchor",x:40,y:80,origin:"manual"},env,{expectedSequence:1});
      const anchor=dragged.output.draw[0].commands.find(shape=>shape.id==="anchor");
      assert.equal(anchor.cx,40);assert.equal(anchor.cy,80);assert.equal(dragged.sequence,2);
    }
  });
}
