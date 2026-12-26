import assert from "node:assert/strict";

const near = (a,b,tolerance=.002) => assert.ok(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b)<=tolerance,`expected ${a} ≈ ${b}`);
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const playButton = surface => surface.getByRole("button",{name:/^(播放动画|重新播放动画)$/u});
const pauseButton = surface => surface.getByRole("button",{name:"暂停动画",exact:true});
const safeMetrics = ["duration","height","range"];
const q = (surface, id) => surface.locator(`[data-program-node="${id}"] strong`);

// Real browser projection sampling; never calls the guest or inserts a renderer.
// All values are drawn from the actual DOM. No credentials, prompt contents,
// browser storage or unrelated reply text are collected.
export async function motionSnapshot(surface,fixture){
  return surface.evaluate((root,{parameterLabel,timelineLabel})=>{
    const panel=root.matches("[data-program-sequence]")?root:root.querySelector("[data-program-sequence]");
    if(!panel)throw Error("program projection absent");
    const ranges=[...panel.querySelectorAll("input[type=range]")];
    const timeline=ranges.find(r=>r.getAttribute("aria-label")===timelineLabel+" 时间轴");
    const parameter=ranges.find(r=>r.getAttribute("aria-label")===parameterLabel);
    const speed=ranges.find(r=>r.getAttribute("aria-label")==="初速度");
    const marker=panel.querySelector('[data-program-shape="marker"]');
    const anchor=panel.querySelector('[data-program-shape="anchor"]');
    if(!timeline||!parameter||!marker)throw Error("motion control absent");
    return {
      sampledAt:performance.now(),sequence:Number(panel.dataset.programSequence),
      connection:panel.dataset.programConnection,position:Number(timeline.value),duration:Number(timeline.max),
      parameter:Number(parameter.value),speed:speed?Number(speed.value):null,
      marker:[Number(marker.getAttribute("cx")),Number(marker.getAttribute("cy"))],
      anchorX:anchor?Number(anchor.getAttribute("cx")):null,anchorY:anchor?Number(anchor.getAttribute("cy")):null,
      playing:panel.querySelector("[data-program-timeline]")?.dataset.programPlaying==="true",
    };
  },{parameterLabel:fixture.parameterLabel,timelineLabel:fixture.timelineLabel});
}

export function assertMotionSnapshot(fixture,snapshot){
  assert.equal(snapshot.duration,fixture.expectedDuration(snapshot));
  assert.ok(snapshot.position>=0&&snapshot.position<=snapshot.duration);
  const expected=fixture.expectedMarker(snapshot);
  near(snapshot.marker[0],expected[0]);near(snapshot.marker[1],expected[1]);
}
async function until(check,timeoutMs=7000){
  const end=performance.now()+timeoutMs;
  do{const result=await check();if(result)return result;await wait(25);}while(performance.now()<end);
  throw Error("Timed out waiting for confirmed motion state");
}
async function advanced(surface,fixture,before){
  return until(async()=>{const next=await motionSnapshot(surface,fixture);if(next.connection==="connected"&&next.sequence>before.sequence){assert.equal(next.sequence,before.sequence+1);assertMotionSnapshot(fixture,next);return next;}});
}
async function paused(surface,fixture){
  const state=await motionSnapshot(surface,fixture);
  assert.equal(state.playing,false);
  const settled=await until(async()=>{const current=await motionSnapshot(surface,fixture);return current.connection!=="pending"?current:null;});
  // One already-dispatched frame may settle; never count that as a new
  // scheduling violation. Once pending=false the projection must stay stable.
  await wait(300);
  const stable=await motionSnapshot(surface,fixture);
  assert.equal(stable.sequence,settled.sequence);assert.equal(stable.position,settled.position);
  assert.ok(stable.sequence<=state.sequence+1);
  return stable;
}
async function explicitStep(surface,fixture){
  const before=await motionSnapshot(surface,fixture);
  await surface.getByRole("button",{name:"单步",exact:true}).click();
  const after=await advanced(surface,fixture,before);
  assert.equal(after.position,Math.min(before.duration,before.position+100));
  return after;
}
async function resetTime(surface,fixture){
  const before=await motionSnapshot(surface,fixture);
  if(before.position===0)return before;
  await surface.getByRole("button",{name:"回到起点",exact:true}).click();
  const after=await advanced(surface,fixture,before);assert.equal(after.position,0);return after;
}

// Observe every actual DOM acknowledgement, not a simulated timer nor
// requestAnimationFrame. Mutation records are collected only for our fixture
// root. A bounded in-page buffer avoids a poll per frame, and is discarded.
async function observe(surface,fixture){
  await surface.evaluate((root,{parameterLabel,timelineLabel})=>{
    const panel=root.matches("[data-program-sequence]")?root:root.querySelector("[data-program-sequence]");
    if(!panel)throw Error("projection missing");
    const rows=[];let old=-1;let overflow=false;
    const sample=()=>{
      const sequence=Number(panel.dataset.programSequence);
      if(sequence===old)return;
      old=sequence;
      if(rows.length>=512){overflow=true;return;}
      const t=panel.querySelector(`input[aria-label="${timelineLabel} 时间轴"]`);
      const p=panel.querySelector(`input[aria-label="${parameterLabel}"]`);
      const marker=panel.querySelector('[data-program-shape="marker"]');
      const anchor=panel.querySelector('[data-program-shape="anchor"]');
      const s=panel.querySelector('input[aria-label="初速度"]');
      rows.push({sequence,position:Number(t?.value),duration:Number(t?.max),parameter:Number(p?.value),speed:s?Number(s.value):null,
        marker:[Number(marker?.getAttribute("cx")),Number(marker?.getAttribute("cy"))],
        anchorY:anchor?Number(anchor.getAttribute("cy")):null,at:performance.now()});
    };
    sample();
    const observer=new MutationObserver(sample);
    observer.observe(panel,{attributes:true,attributeFilter:["data-program-sequence"]});
    // QA-only browser closure attached to this disposable element.
    panel.__motionQaStop=()=>{observer.disconnect();delete panel.__motionQaStop;return {rows,overflow};};
  },{parameterLabel:fixture.parameterLabel,timelineLabel:fixture.timelineLabel});
  return async()=>surface.evaluate(root=>{
    const panel=root.matches("[data-program-sequence]")?root:root.querySelector("[data-program-sequence]");
    if(typeof panel?.__motionQaStop!=="function")throw Error("motion surface remounted during measurement");
    return panel.__motionQaStop();
  });
}
async function playback(surface,fixture,rate,frames){
  await resetTime(surface,fixture);
  await surface.getByRole("combobox",{name:"动画播放速度",exact:true}).selectOption(String(rate));
  const timeline=surface.locator("[data-program-timeline]");
  await timeline.scrollIntoViewIfNeeded();
  const stop=await observe(surface,fixture);
  const initial=await motionSnapshot(surface,fixture);
  let evidence;
  try{
    await playButton(surface).click();
    await until(async()=>{const state=await motionSnapshot(surface,fixture);return state.sequence>=initial.sequence+frames?state:null;},35000);
    await pauseButton(surface).click();
    await paused(surface,fixture);
  }finally{evidence=await stop();}
  assert.equal(evidence.overflow,false);
  const rows=evidence.rows.slice(1);
  assert.ok(rows.length>=frames,`observed only ${rows.length} DOM frame acknowledgements`);
  let previous=evidence.rows[0];
  for(const row of rows){
    assert.equal(row.sequence,previous.sequence+1,"frame sequences must be contiguous");
    assert.ok(row.position>previous.position,"playback must increase absolute time");
    assertMotionSnapshot(fixture,row);
    previous=row;
  }
  assert.ok(new Set(rows.map(row=>row.marker.join(","))).size>=Math.min(4,frames),"motion cannot just move the clock or replay static frames");
  const spans=rows.slice(1).map((row,i)=>row.at-rows[i].at);
  const elapsed=rows.at(-1).at-rows[0].at;
  const effectiveRate=(rows.at(-1).position-rows[0].position)/elapsed;
  return {rate,frameAcknowledgements:rows.length,elapsedMs:elapsed,effectiveRate,medianDomAckGapMs:median(spans),rows};
}
async function checkDrag({page,surface,fixture}){
  const handle=surface.locator('[data-program-drag-handle="anchor"]');
  await handle.waitFor({state:"visible"});
  await handle.scrollIntoViewIfNeeded();
  const before=await motionSnapshot(surface,fixture);
  await handle.focus();
  await handle.press("ArrowRight");
  const keyboard=await advanced(surface,fixture,before);
  near(keyboard.anchorX,before.anchorX+1);near(keyboard.anchorY,before.anchorY);
  if(!page)return {keyboard};
  // CSS SVG coordinates through screen CTM, not a hardcoded CSS radius.
  const points=await handle.evaluate(el=>{
    const svg=el.ownerSVGElement||el.closest("svg");
    const m=svg?.getScreenCTM(),shape=svg?.querySelector('[data-program-shape="anchor"]');
    if(!m||!shape)throw Error("drag geometry missing");
    const local=(x,y)=>{const p=svg.createSVGPoint();p.x=x;p.y=y;const c=p.matrixTransform(m);return {x:c.x,y:c.y};};
    const x=Number(shape.getAttribute("cx")),y=Number(shape.getAttribute("cy"));
    return {start:local(x,y),end:local(x+12,y+10),expected:[x+12,y+10]};
  });
  await page.mouse.move(points.start.x,points.start.y);
  await page.mouse.down();
  try {await page.mouse.move(points.end.x,points.end.y,{steps:25});}
  finally {await page.mouse.up();}
  const dragged=await until(async()=>{
    const value=await motionSnapshot(surface,fixture);
    return value.connection==="connected"&&Math.abs(value.anchorX-points.expected[0])<.5&&Math.abs(value.anchorY-points.expected[1])<.5?value:null;
  });
  assertMotionSnapshot(fixture,dragged);
  // Coalescing may acknowledge any number <= emitted moves. Exact event
  // scheduling concurrency is separately proven by the renderer/worker tests;
  // this browser oracle proves a valid final receipt, not internal single-flight.
  assert.ok(dragged.sequence>keyboard.sequence&&dragged.sequence<=keyboard.sequence+27);
  return {keyboard,dragged};
}

async function ensureCompanion(page){
  await page.locator("#resume-editor-panel").waitFor({state:"visible",timeout:30000});
  await page.locator("section.workspace-boot").waitFor({state:"detached",timeout:20000}).catch(()=>{});
  const composer=page.locator('textarea[aria-label="发送给 Agent"]');
  if(await composer.isVisible())return;
  const dims=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
  await page.mouse.move(dims.width/2,dims.height-3);await wait(500);
  const open=page.getByRole("button",{name:"切换 BetterMe Agent 伴写助手栏"});
  if(await open.isVisible())await open.click();
  const tab=page.getByRole("tab",{name:"伴写对话"});
  if(await tab.isVisible())await tab.click();
  const free=page.getByRole("group",{name:"对话上下文"}).getByRole("button",{name:"自由对话"});
  if(await free.isVisible())await free.click();
  await composer.waitFor({state:"visible",timeout:15000});
}
// Called only in the disposable real-app harness. Caller owns isolated Host,
// synthetic loopback provider, fixture auth, network routing and final cleanup.
export async function verifyProgramMotion({page,fixture,fixtureName,localMode,missingWasm,electron,
  releaseProvider,providerDone,readCounters,capture}){
  const composer=page.locator('textarea[aria-label="发送给 Agent"]');
  const live=page.getByTestId("program-local-live-preview");
  const final=page.locator(".bm-program-host-view").last();
  const report={synthetic:true,commercialModelCalls:0,fixture:fixtureName,localMode,missingWasm,electron,
    measurementBasis:"actual browser DOM acknowledgements, not paint FPS or model quality",checks:[]};
  const started=performance.now();
  const terminal=page.getByTestId("agent-companion-live-stream");
  await composer.fill(fixture.prompt);await composer.press("Enter");
  if(localMode){
    await live.waitFor({state:"visible",timeout:35000});
    report.firstVisibleMs=performance.now()-started;
    const initial=await motionSnapshot(live,fixture);assert.equal(initial.sequence,0);assertMotionSnapshot(fixture,initial);
    const calls=readCounters();
    if(missingWasm){
      await live.getByRole("button",{name:"单步",exact:true}).click();
      await live.getByText("本地交互未确认，已保留原状态。",{exact:true}).waitFor({timeout:10000});
      const rejected=await motionSnapshot(live,fixture);
      assert.equal(rejected.sequence,0);assert.equal(rejected.position,initial.position);
      assert.deepEqual(readCounters().taskWrites,calls.taskWrites);
      assert.equal(readCounters().modelCalls,calls.modelCalls);
      assert.ok(readCounters().blockedWasm>0);
      report.checks.push("missing WASM: failed closed, no model/Host replay");
      await capture("motion-missing-wasm-preview");
      releaseProvider();
      await final.waitFor({state:"visible",timeout:22000});
      await terminal.waitFor({state:"hidden",timeout:10000});
      const finished=await motionSnapshot(final,fixture);
      assert.equal(finished.sequence,0);assert.equal(finished.position,0);
      await final.getByRole("button",{name:"单步",exact:true}).click();
      await final.getByText("交互未确认，已保留原状态。没有自动重发。",{exact:true}).waitFor({timeout:12000});
      const still=await motionSnapshot(final,fixture);
      assert.equal(still.sequence,0);assert.equal(still.position,0);
      assert.deepEqual(readCounters().taskWrites,calls.taskWrites);
      assert.equal(readCounters().modelCalls,calls.modelCalls);
      report.checks.push("missing WASM: committed view retained, explicit reset offered");
      assert.ok(await final.getByRole("button",{name:"重新打开初始预览",exact:true}).isVisible());
      await capture("motion-missing-wasm-final");
      report.totalMs=performance.now()-started;report.counters=readCounters();return report;
    }
    assert.equal(providerDone(),false,"preview arrived after provider terminal");
    const first=await explicitStep(live,fixture);report.firstActualUsableMs=performance.now()-started;
    assert.equal(providerDone(),false,"first successful interaction did not precede provider terminal");
    const draft="虚构下一轮草稿";
    await composer.fill(draft);await composer.evaluate(el=>{el.focus();el.setSelectionRange(2,2);});
    releaseProvider();
    await final.locator(`[data-program-sequence="${first.sequence}"]`).waitFor({state:"visible",timeout:25000});
    await terminal.waitFor({state:"hidden",timeout:10000});
    report.totalMs=performance.now()-started;
    assert.deepEqual(await composer.evaluate(el=>({focused:el===document.activeElement,start:el.selectionStart,end:el.selectionEnd,value:el.value})),{focused:true,start:2,end:2,value:draft});
    assert.deepEqual(readCounters().taskWrites,calls.taskWrites);
    assert.equal(readCounters().modelCalls,calls.modelCalls);
    report.checks.push("actual preterminal input, exact commit handoff and draft/caret preserved");
    await capture("motion-early-commit");
  }else{
    // Built Web / packaged desktop is intentionally Host manual-only until
    // local mode is released. Never mislabel this as browser animation pass.
    await final.waitFor({state:"visible",timeout:60000});
    await terminal.waitFor({state:"hidden",timeout:15000});
    report.totalMs=performance.now()-started;
    assert.equal(await final.getAttribute("data-program-runtime"),"host");
    assert.equal(await playButton(final).isDisabled(),true);
    const modelBefore=readCounters().modelCalls;
    const before=readCounters().programPosts;
    const stepped=await explicitStep(final,fixture);
    assert.equal(readCounters().programPosts,before+1);
    assert.equal(readCounters().modelCalls,modelBefore);
    report.firstActualUsableMs=performance.now()-started;
    report.checks.push("production-mode Host manual seek only, no automatic playback");
    report.hostManual=stepped;report.counters=readCounters();await capture("motion-host-manual");return report;
  }

  const calls=readCounters();
  // One test fixture is intentionally long enough for a full 100-frame run.
  // Same-task reference may reach its terminal sooner; keep groups distinct.
  report.slow=await playback(final,fixture,.5,Math.min(8,fixture.acknowledgedPlaybackFrames));
  report.fast=await playback(final,fixture,2,Math.min(8,fixture.acknowledgedPlaybackFrames));
  assert.ok(report.fast.effectiveRate>report.slow.effectiveRate*1.6,"selectable speed did not change measured timeline progression");
  await capture("motion-fast-paused");
  report.stress=await playback(final,fixture,1,fixture.acknowledgedPlaybackFrames);
  assert.deepEqual(readCounters().taskWrites,calls.taskWrites);
  assert.equal(readCounters().modelCalls,calls.modelCalls);
  assert.equal(readCounters().programPosts,0);
  await final.getByRole("slider",{name:fixture.parameterLabel,exact:true}).press("ArrowRight");
  const changed=await until(async()=>{const v=await motionSnapshot(final,fixture);return v.connection==="connected"&&v.parameter===fixture.parameterAfter?v:null;});
  assertMotionSnapshot(fixture,changed);
  report.checks.push("parameter-linked geometry, >0 frames, pause, speed and single-step observed");
  if(fixture.hasDrag){
    report.drag=await checkDrag({page,surface:final,fixture});
    report.checks.push("trusted shape drag keyboard/pointer and final coordinate oracle");
  }else{
    const angle=changed.parameter,speed=changed.speed;
    near(Number(await q(final,"duration").innerText()),2*speed*Math.sin(angle*Math.PI/180)/9.8,.0001);
    near(Number(await q(final,"height").innerText()),(speed*Math.sin(angle*Math.PI/180))**2/19.6,.0001);
    near(Number(await q(final,"range").innerText()),speed*speed*Math.sin(2*angle*Math.PI/180)/9.8,.0001);
    report.physics=Object.fromEntries(await Promise.all(safeMetrics.map(async id=>[id,Number(await q(final,id).innerText())])));
  }
  // Playback absent after reload and local state unchanged. This requires the
  // same disposable authenticated page; caller's existing login is not reused.
  const persisted=await motionSnapshot(final,fixture);
  await page.reload({waitUntil:"domcontentloaded"});
  await ensureCompanion(page);
  await final.locator(`[data-program-sequence="${persisted.sequence}"]`).waitFor({state:"visible",timeout:30000});
  const restored=await motionSnapshot(final,fixture);assert.equal(restored.position,persisted.position);assert.equal(restored.playing,false);
  assert.deepEqual(restored.marker,persisted.marker);
  report.checks.push("paused state survives refresh; playback is not auto-started");
  if(!electron){
    await page.setViewportSize({width:390,height:900});
    await ensureCompanion(page);
    await final.waitFor({state:"visible",timeout:15000});
    const mobile=await final.evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth,programOverflow:[...el.querySelectorAll(".bm-program-node")].filter(n=>n.clientWidth>0&&n.scrollWidth>n.clientWidth+2).length}));
    assert.ok(mobile.width>0&&mobile.scrollWidth<=mobile.width+2);assert.equal(mobile.programOverflow,0);
    assertMotionSnapshot(fixture,await motionSnapshot(final,fixture));
    report.mobile=mobile;await capture("motion-mobile");
    // reduced-motion must disable autoplay but preserve manual accessibility.
    await page.emulateMedia({reducedMotion:"reduce"});
    await until(async()=>await playButton(final).isDisabled());
    await resetTime(final,fixture);await explicitStep(final,fixture);
    report.checks.push("390px responsive projection and reduced-motion manual path");
  }
  assert.deepEqual(readCounters().taskWrites,calls.taskWrites);
  assert.equal(readCounters().modelCalls,calls.modelCalls);
  assert.equal(readCounters().programPosts,0);
  report.counters=readCounters();return report;
}
