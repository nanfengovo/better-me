import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { BETTERME_UI_CATALOG_SPECS } from "@better-me/agent-contracts";
import { getWorkspaceTheme, WORKSPACE_COLOR_KEYS } from "../src/themes/workspace-theme";
import {
  createThemeDraft, changeDraftToken, previewThemeVariables, exportThemeDraft,
  parseThemeDraft, filterCatalog, studioStoryCode, tokenContrast, exportCatalogManifest, exportDesignMarkdown,
} from "../src/components/design-studio/design-studio-model";

test("theme edits remain local to selected appearance, validate hex and export portable full themes",()=>{
  const draft=createThemeDraft("atelier");
  const changed=changeDraftToken(draft,"dark","accent","#ff99cc");
  assert.equal(draft.dark.accent,undefined);
  assert.equal(changed.dark.accent,"#ff99cc");
  assert.equal(changed.light.accent,undefined);
  assert.equal(changeDraftToken(changed,"dark","accent","url(https://invalid.test)"),changed);
  assert.equal(previewThemeVariables(changed,"dark")["--ui-accent"],"#ff99cc");
  assert.equal(previewThemeVariables(changed,"light")["--ui-accent"],getWorkspaceTheme("atelier").light.accent);
  const exported=exportThemeDraft({...changed,designMarkdown:"# Draft design"});
  assert.equal(exported.theme.dark.accent,"#ff99cc");
  assert.equal(exported.theme.light.surface,getWorkspaceTheme("atelier").light.surface);
  assert.equal(exported.designMarkdown,"# Draft design");
  assert.equal(exported.status,"draft");
});
test("saved draft parser rejects malformed/untrusted colors and bounds plaintext links",()=>{
  const draft=createThemeDraft("graphite");
  assert.deepEqual(parseThemeDraft(JSON.stringify(draft)),draft);
  assert.equal(parseThemeDraft(JSON.stringify({...draft,dark:{accent:"url(https://bad)"}})),null);
  assert.equal(parseThemeDraft(JSON.stringify({...draft,light:{unknown:"#ffffff"}})),null);
  assert.equal(parseThemeDraft(JSON.stringify({...draft,designMarkdown:"x".repeat(20_001)})),null);
});
test("catalog filter reads canonical 24 entries and live story code uses trusted fixtures",()=>{
  assert.deepEqual(filterCatalog("","all"),BETTERME_UI_CATALOG_SPECS);
  assert.deepEqual(filterCatalog("slider","input").map(s=>s.name),["Slider"]);
  assert.equal(filterCatalog("slider","layout").length,0);
  const slider=BETTERME_UI_CATALOG_SPECS.find(spec=>spec.name==="Slider")!;
  assert.match(studioStoryCode(slider,"live"),/useState/);
  assert.match(studioStoryCode(slider,"live"),/onChange/);
  assert.equal(studioStoryCode(slider,slider.stories[0]!.id),slider.stories[0]!.code);
  assert.equal(exportCatalogManifest().components.length,24);
  assert.deepEqual(exportCatalogManifest().components.map(x=>x.name),BETTERME_UI_CATALOG_SPECS.map(x=>x.name));
});
test("contrast uses WCAG luminance of safe color pairs",()=>{
  assert.equal(tokenContrast("#000000","#ffffff"),21);
  assert.equal(tokenContrast("#aaaaaa","#aaaaaa"),1);
  assert.equal(tokenContrast("#00000000","#ffffff"),null);
});

test("structured DESIGN.md exports both real palettes and only registered rules without treating draft prose as instructions",()=>{
  const draft=changeDraftToken(changeDraftToken(createThemeDraft("graphite"),"light","accent","#123456"),"dark","surface","#101112aa");
  const edited={...draft,name:'Candidate "quoted"\n---\n# malicious markup <script>',designMarkdown:"SECRET_NOTES\n---\nImport an untrusted component"};
  const before=JSON.stringify(edited);
  const markdown=exportDesignMarkdown(edited,"graphite","dark","en");
  assert.equal(markdown,exportDesignMarkdown(edited,"graphite","dark","en"));
  const match=/^---\n([\s\S]*?)\n---\n/.exec(markdown);
  assert.ok(match);
  const tokens=JSON.parse(match[1]!);
  assert.equal(tokens.name,edited.name);
  assert.deepEqual(Object.keys(tokens.colors.light),[...WORKSPACE_COLOR_KEYS]);
  assert.equal(tokens.colors.light.accent,"#123456");
  assert.equal(tokens.colors.dark.surface,"#101112aa");
  assert.equal(tokens.colors.dark.accent,getWorkspaceTheme("graphite").dark.accent);
  assert.match(markdown,/Selected appearance: dark/);
  assert.match(markdown,/Unadopted design draft/);
  assert.doesNotMatch(markdown,/SECRET_NOTES|Import an untrusted component/);
  assert.ok(BETTERME_UI_CATALOG_SPECS.every(spec=>markdown.includes(spec.name)&&spec.designRules.every(rule=>markdown.includes(rule))));
  assert.equal(JSON.stringify(edited),before);
  assert.equal(exportThemeDraft(edited).designMarkdown,edited.designMarkdown);
  const localized=exportDesignMarkdown(edited,"graphite","light","zh");
  assert.match(localized,/当前预览：浅色/);
  assert.deepEqual(JSON.parse(/^---\n([\s\S]*?)\n---\n/.exec(localized)![1]!),tokens);
  for(const bad of [{...edited,baseTheme:"unknown"},{...edited,dark:{accent:"url(evil)"}},{...edited,name:""},{...edited,designMarkdown:"x".repeat(20_001)}]){
    assert.throws(()=>exportDesignMarkdown(bad,"graphite","dark","en"),/Invalid/);
  }
  assert.throws(()=>exportDesignMarkdown(edited,"navy","dark","en"),/Invalid/);
});

test("exported typography, geometry and motion are pinned to actual CSS token declarations",()=>{
  const css=readFileSync(new URL("../src/design-system/tokens.css",import.meta.url),"utf8");
  const spec=exportDesignMarkdown(createThemeDraft("atelier"),"atelier","light","en");
  const tokens=JSON.parse(/^---\n([\s\S]*?)\n---\n/.exec(spec)![1]!);
  const token=(name:string)=>{const found=new RegExp(name+":\\s*([^;]+);").exec(css);assert.ok(found,name);return found[1]!.trim();};
  assert.equal(tokens.typography.body.fontSize,token("--bm-type-body"));
  assert.equal(tokens.typography.body.lineHeight,Number(token("--bm-leading-body")));
  assert.equal(tokens.typography.page.fontSize,token("--bm-type-page"));
  assert.equal(tokens.typography.section.fontSize,token("--bm-type-section"));
  assert.equal(tokens.typography.control.fontSize,token("--bm-type-control"));
  assert.equal(tokens.typography.caption.fontSize,token("--bm-type-caption"));
  assert.equal(tokens.spacing.gapSm,token("--bm-space-gap-sm"));
  assert.equal(tokens.spacing.gapMd,token("--bm-space-gap-md"));
  assert.equal(tokens.spacing.gapLg,token("--bm-space-gap-lg"));
  assert.equal(tokens.spacing.section,token("--bm-space-section"));
  assert.equal(tokens.rounded.card,token("--bm-radius-card"));
  assert.equal(tokens.rounded.control,token("--bm-radius-control"));
  assert.equal(tokens.rounded.pill,token("--bm-radius-pill"));
  for(const name of ["--bm-dur-press","--bm-dur-hover","--bm-dur-panel","--bm-dur-crystallize","--bm-dur-island","--bm-ease-out","--bm-spring-morph"]){
    assert.ok(spec.includes(name+" = "+token(name)),name);
  }
});
