/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const { PlotEquations } = await import("../src/components/PlotEquations");
const dom = new Window({ url: "https://formula-fixture.invalid/" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, Event: dom.Event, React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
import { evaluateAdaptivePlot, type AdaptivePlot } from "@better-me/agent-contracts";
import { plotNotation, plotSymbol } from "../src/components/plot-notation";
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");


test("notation retains operation order, subscripts, squares, degrees and literal variable names", () => {
  assert.equal(plotNotation("v0*sin(theta)*t-4.9*t*t"),"v_{0} \\cdot \\sin(\\theta) \\cdot t - 4.9 \\cdot {t}^{2}");
  assert.equal(plotNotation("a*b/(c+d)/e"),"\\frac{\\frac{a \\cdot b}{(c + d)}}{e}");
  assert.equal(plotNotation("cos(theta)*b",{theta:45,b:-3}),"\\cos(45^{\\circ}) \\times (-3)");
  assert.equal(plotSymbol("s_x1"),"\\mathrm{s\\_x1}");
  assert.equal(plotSymbol("\\href"),"");
});

test("replayed equations keep measurements authoritative across slider changes", () => {
  const block:AdaptivePlot={ type:"plot",title:"波形",principle:"振幅和角度。",
    inputs:[{name:"a",label:"振幅",value:2,min:1,max:10,unit:"m"}],
    x:"t", y:"a*sin(t)", end:"360/a", metrics:[
      {name:"T",label:"时长",expression:"end",unit:"s"},
      {name:"H",label:"峰值",expression:"yMax",unit:"m",formula:"a*a/2"}]};
  const render=(a:number)=>{
    const {metrics,points}=evaluateAdaptivePlot(block,{a})!;
    return renderToStaticMarkup(<UiPreferencesProvider initialPreferences={{locale:"zh",theme:"light"}}>
      <PlotEquations block={block} values={{a}} end={points.at(-1)?.t} metrics={metrics} isDark={false}/>
    </UiPreferencesProvider>);
  };
  assert.match(render(2), /<msup\b/);
  assert.match(render(2), /<mfrac\b/);
  assert.doesNotMatch(render(3), /<msup\b/);
  assert.match(render(3), /\\max_/);
  assert.match(render(3), /<strong>120<\/strong>/);
});

test("a follow-up adaptive text block also typesets formulas",async()=>{
  const {AdaptivePart}=await import("../src/components/AdaptiveSurface");
  const text="比例 $a=\\frac{b^2}{c}$";
  for(const committed of [false,true]){
    const html=renderToStaticMarkup(<UiPreferencesProvider initialPreferences={{locale:"zh",theme:"light"}}>
      <AdaptivePart type="text" block={{type:"text",text}} committed={committed} attemptKey="test" isDark={false}/>
    </UiPreferencesProvider>);
    assert.match(html,/<mfrac\b/);
    assert.match(html,/<msup\b/);
  }
});

test("fine-grid tangents use the declared expression at the cursor and both endpoints",async()=>{
  const {geometry,trace}=await import("../src/components/adaptive-plot-geometry");
  const block:AdaptivePlot={type:"plot",title:"Wave",principle:"Frequency",x:"t",y:"sin(f*t)",end:"360",
    inputs:[{name:"f",label:"Frequency",min:1,max:200,value:160,unit:""}],
    metrics:[{name:"H",label:"High",expression:"yMax",unit:""}]};
  const {points}=evaluateAdaptivePlot(block)!;
  const model=trace(points,geometry(points,points,500,"fit"),{x:block.x,y:block.y,values:{f:160}});
  for(const fraction of [0,0.1264,0.99999,1]){
    const omega=160*Math.PI/180;
    const {dx,dy}=model.at(fraction);
    assert.ok(Math.abs(dx-1)<1e-7);
    assert.ok(Math.abs(dy-omega*Math.cos(omega*360*fraction))<0.0001);
  }
});
