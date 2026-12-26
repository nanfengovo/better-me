import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { WORKSPACE_THEMES } from "../src/themes/workspace-theme";
import { programUiLabelPaint } from "../src/components/agent-workspace/program-ui-paint";

function contrast(a:string,b:string) {
  const luminance = (hex:string) => [1,3,5].map(i=>{
    const n=Number.parseInt(hex.slice(i,i+2),16)/255;
    return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;
  }).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i]!,0);
  const [x,y]=[luminance(a),luminance(b)];
  return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
}

test("neutral canvas labels and action controls stay readable in the built-in palettes",()=>{
  for(const theme of WORKSPACE_THEMES) for(const appearance of ["light","dark"] as const) {
    const p=theme[appearance];
    for(const neutral of ["#475569","#778899","#f9fafb","#111111","#ffffff","#c5c5c5"]){
      const adapted=programUiLabelPaint(neutral,p);
      assert.ok(contrast(adapted,p.surface)>=4.5,`${theme.id}/${appearance}/${neutral}`);
      if(contrast(neutral,p.surface)>=4.5) assert.equal(adapted,neutral,"already readable colors stay author-owned");
    }
    assert.ok(contrast(p.onAction,p.action)>=4.5,`${theme.id}/${appearance} action pair`);
    assert.equal(programUiLabelPaint("#2563eb",p),"#2563eb","explicit colored data is not overridden");
    assert.equal(programUiLabelPaint("#f97316",p),"#f97316");
    assert.equal(programUiLabelPaint("none",p),"none");
    assert.equal(programUiLabelPaint(undefined,p),"currentColor");
  }
});

test("native catalog stylesheet uses paired action tokens and scoped legacy adjacent buttons",()=>{
  const css=readFileSync(new URL("../src/components/agent-workspace/program-ui.css",import.meta.url),"utf8");
  assert.match(css,/--program-action:var\(--ui-action,/);
  assert.match(css,/--program-on-action:var\(--ui-on-action,/);
  assert.match(css,/\.bm-program-play\{[^}]*background:var\(--program-action\);color:var\(--program-on-action\)/);
  assert.match(css,/\.bm-program-column:not\(\[data-layout-role\]\):not\(\[data-align\]\):not\(\[data-gap\]\) > \[data-program-kind="button"\]/);
  assert.match(css,/@container\(min-width:420px\)/);
  assert.match(css,/@media\(pointer:coarse\)\{\.bm-program-ui\{--program-control-height:44px/);
  assert.match(css,/\.bm-program-text\[data-variant="formula"\]/);
  assert.doesNotMatch(css,/\.bm-program-vector\s+:is\([^)]*\)\s*\{[^}]*\b(?:stroke|fill):\s*var\(--program-(?:foreground|accent)/,"no universal redraw of data marks");
});
