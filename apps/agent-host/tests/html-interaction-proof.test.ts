import assert from "node:assert/strict";
import test from "node:test";
import {existsSync} from "node:fs";
import {probeHtmlInteraction} from "../src/kernel/html-interaction-proof.js";
import {validateExplicitPresentation} from "../src/kernel/reply-document-acceptance.js";

const fence=(html:string)=>"```bm-html\n"+html+"\n```";

test("neither an inert HTML block nor a self-reported result is interaction proof",()=>{
  for (const html of ["<p>Report</p>",'<button onclick="void 0">Calculate</button><output>24</output>',"<svg><text>Line chart</text></svg>"]) {
    const reply={content:fence(html)};
    assert.throws(()=>validateExplicitPresentation("Build an interactive calculator.",reply),/requested_/);
  }
});

const signal=new AbortController().signal;
const sample=(html:string)=>probeHtmlInteraction(fence(html),signal);
const installed=["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/opt/google/chrome/chrome"].some(p=>existsSync(p));
const browser={skip:!installed&&"Needs a sandboxed local Chrome"};

test("unclosed, inert, unsafe and competing surfaces never produce a browser receipt",async()=>{
  for(const content of ["plain text",fence("<p>Not interactive</p>"),fence("<button>Click</button>").slice(0,-3),
    fence("<button onclick='fetch(url)'>Send</button>"),fence("<button>One</button>")+"\n"+fence("<input>"),
    fence("<button>One</button>")+"\n```bm-ui\nreturn <Text/>;\n```"]){
    assert.equal(await probeHtmlInteraction(content,signal),undefined);
  }
  await assert.rejects(()=>probeHtmlInteraction(fence("<input>"),AbortSignal.abort()),{name:"AbortError"});
});

test("a real numeric action must change a visible result independently from its own value",browser,async()=>{
  const result=await sample(`
    <input id="a" type="number" value="4" oninput="total.textContent=2*this.value">
    <output id="total">8</output>
    <input type="range" value="1" oninput="mirror.textContent=this.value">
    <span id="mirror">1</span>
    <input type="range" oninput="hiddenResult.textContent=this.value*3">
    <span id="hiddenResult" style="opacity:0">150</span>
    <button onclick="void 0">Compute</button>
    <svg width="80" height="40"><polyline stroke="green" points="1,10 6,5 3,3"/><path stroke="blue" d="M2 2 L40 20 Z"/></svg>`);
  assert.ok(result?.working && result.numericLinked);
  assert.equal(result.linkedNumbers,1);
  assert.equal(result.linkedSliders,0);
  assert.equal(result.chartLinked,false);
  assert.deepEqual(result.chartTypes,[]);
  assert.equal(result.localAction,false);
});

test("visible SVG series must move with the slider; the table must actually change",browser,async()=>{
  const result=await sample(`
    <input type="range" min="0" max="10" value="4" oninput="series.setAttribute('points','0,20 30,'+this.value+' 60,5'); total.textContent=this.value*2">
    <svg viewBox="0 0 60 40" width="240" height="160"><polyline id="series" points="0,20 30,4 60,5" stroke="blue" fill="none"/><polyline points="0,2 30,18 60,8" stroke="green" fill="none"/></svg>
    <table><tr><th>Time</th><th>Volume</th></tr><tr><td>AM</td><td id="total">8</td></tr><tr><td>PM</td><td>10</td></tr></table>`);
  assert.ok(result?.working && result.chartLinked && result.tableLinked);
  assert.deepEqual(result.chartTypes,["line"]);
  assert.deepEqual(result.linkedChartTypes,["line"]);
  assert.equal(result.plottedSliders,1);
  assert.equal(result.comparison,true);
});

test("individually responsive sliders that erase earlier changes cannot prove a multi-parameter plot",browser,async()=>{
  const result=await sample(`
    <input type="range" id="a" value="4" oninput="b.value=4; out.textContent=this.value*2+12">
    <input type="range" id="b" value="4" oninput="a.value=4; out.textContent=this.value*3+8">
    <output id="out">20</output>`);
  assert.ok((result?.linkedSliders??0)<2);
});

test("an empty button and hidden output do not earn a receipt; a working counter is not a calculator",browser,async()=>{
  assert.equal((await sample('<button onclick="result.textContent=2">Run</button><output hidden id="result">1</output>'))?.working??false,false);
  const result=await sample('<button onclick="if(!navigator.onLine && !globalThis.RTCPeerConnection) n.textContent=Number(n.textContent)+1">More</button><output id="n">0</output>');
  assert.ok(result?.localAction && result.working);
  assert.equal(result.numericLinked,false);
  assert.equal(result.timelineLinked,false);
});
