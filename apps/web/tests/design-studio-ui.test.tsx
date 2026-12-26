/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import { getQuickJS } from "quickjs-emscripten";
import { evaluateInteractiveUiInQuickJs } from "@better-me/agent-contracts/interactive-ui-worker";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context);}});
const win=new Window({url:"http://design-fixture.invalid/"});
for(const [key,value] of Object.entries({window:win,document:win.document,navigator:win.navigator,HTMLElement:win.HTMLElement,SVGElement:win.SVGElement,Element:win.Element,Node:win.Node,Event:win.Event,CustomEvent:win.CustomEvent,localStorage:win.localStorage,matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}})}))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
const React=await import("react");
const {act}=React;
Object.defineProperty(globalThis,"React",{value:React,configurable:true,writable:true});
Object.defineProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT",{value:true,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {DesignStudio}=await import("../src/components/design-studio/DesignStudio");
const {UiPreferencesProvider}=await import("../src/lib/ui-preferences");
const {activatePrincipal}=await import("../src/lib/identity");
const {setInteractiveUiEvaluatorFactoryForTest}=await import("../src/services/interactive-ui-session");
async function waitFor(check:()=>boolean) {
  for(let i=0;i<80;i++){if(check())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,20));});}
  assert.fail("Timed out waiting for the native catalog preview");
}
test("design studio switches a real native radio state, keeps preview theme local, and isolates saved drafts",async()=>{
  const engine=await getQuickJS();
  setInteractiveUiEvaluatorFactoryForTest(()=>({evaluate:async(req)=>evaluateInteractiveUiInQuickJs(engine,req),dispose(){}}));
  const host=win.document.createElement("div");win.document.body.append(host);const root=createRoot(host);
  const alice={id:"11111111-1111-4111-8111-111111111111",username:"fixture-a",displayName:"A"};
  const bob={id:"22222222-2222-4222-8222-222222222222",username:"fixture-b",displayName:"B"};
  const click=(selector:string)=>act(async()=>{const el=host.querySelector(selector);assert.ok(el,selector);(el as unknown as HTMLElement).click();});
  try {
    await act(async()=>{activatePrincipal(alice);root.render(<UiPreferencesProvider initialPreferences={{locale:"en",theme:"light",workspaceThemeId:"atelier"}}><DesignStudio onClose={()=>{}}/></UiPreferencesProvider>);});
    await waitFor(()=>host.querySelectorAll('[role="radio"]').length===3);
    await click('[role="radio"]:nth-child(2)');
    await waitFor(()=>host.textContent?.includes("Selected: b")===true);
    const rootTheme=win.document.documentElement.dataset.workspaceTheme;
    await click('[data-design-theme="graphite"]');
    assert.equal(win.document.documentElement.dataset.workspaceTheme,rootTheme);
    await click('[data-design-appearance="dark"]');
    assert.equal(host.querySelector("[data-design-preview]")?.getAttribute("data-preview-appearance"),"dark");
    await click('[data-testid="design-save-draft"]');
    assert.match(host.textContent??"",/Draft saved/);
    assert.ok(Object.keys(win.localStorage).some(key=>key.includes(alice.id)&&key.includes("design-studio")));
    await act(async()=>activatePrincipal(bob));
    assert.doesNotMatch(host.textContent??"",/Draft saved/);
    assert.ok(!Object.keys(win.localStorage).some(key=>key.includes(bob.id)&&key.includes("design-studio")));
  }finally{await act(async()=>{root.unmount();activatePrincipal(undefined);});setInteractiveUiEvaluatorFactoryForTest(null);host.remove();}
});

test("Autopilot workbench opens and returns from its native Design Studio entry",async()=>{
  const {AutopilotStudioWorkspace}=await import("../src/components/AutopilotStudioWorkspace");
  const {LocalAgentRuntimeProvider}=await import("../src/lib/local-agent-runtime");
  const host=win.document.createElement("div");win.document.body.append(host);const root=createRoot(host);
  const fetch=globalThis.fetch; globalThis.fetch=async()=>Response.json({runtimes:[]});
  const engine=await getQuickJS();setInteractiveUiEvaluatorFactoryForTest(()=>({evaluate:async(req)=>evaluateInteractiveUiInQuickJs(engine,req),dispose(){}}));
  try{
    await act(async()=>root.render(<LocalAgentRuntimeProvider><UiPreferencesProvider><AutopilotStudioWorkspace/></UiPreferencesProvider></LocalAgentRuntimeProvider>));
    const trigger=host.querySelector('[data-testid="open-design-studio"]') as unknown as HTMLElement;
    assert.ok(trigger,"actual Autopilot header exposes an entry");
    await act(async()=>trigger.click());
    await waitFor(()=>!!host.querySelector(".ds-workspace"));
    assert.ok(host.querySelector("[data-design-preview]"));
    await act(async()=>{(host.querySelector(".ds-back") as unknown as HTMLElement).click();});
    await waitFor(()=>!host.querySelector(".ds-workspace")&&!!host.querySelector('[data-testid="open-design-studio"]'));
  }finally{await act(async()=>root.unmount());setInteractiveUiEvaluatorFactoryForTest(null);host.remove();globalThis.fetch=fetch;}
});

test("all 24 canonical catalog components render their default Studio story in real QuickJS",async()=>{
  const {BETTERME_UI_COMPONENT_NAMES}=await import("@better-me/agent-contracts");
  const engine=await getQuickJS();setInteractiveUiEvaluatorFactoryForTest(()=>({evaluate:async(req)=>evaluateInteractiveUiInQuickJs(engine,req),dispose(){}}));
  const host=win.document.createElement("div");win.document.body.append(host);const root=createRoot(host);
  try{
    await act(async()=>root.render(<UiPreferencesProvider><DesignStudio onClose={()=>{}}/></UiPreferencesProvider>));
    for(const name of BETTERME_UI_COMPONENT_NAMES){
      const el=host.querySelector('[data-design-component="'+name+'"]') as unknown as HTMLElement;
      assert.ok(el,name);await act(async()=>el.click());
      await waitFor(()=>["ready","error"].includes(host.querySelector("[data-interactive-ui-status]")?.getAttribute("data-interactive-ui-status")??""));
      assert.equal(host.querySelector("[data-interactive-ui-status]")?.getAttribute("data-interactive-ui-status"),"ready",name+": "+host.querySelector("[data-interactive-ui-status]")?.textContent);
    }
  }finally{await act(async()=>root.unmount());setInteractiveUiEvaluatorFactoryForTest(null);host.remove();}
});

test("real Studio source library previews pinned upstream files and edits shadcn drafts without execution or cross-owner writes",async()=>{
  const host=win.document.createElement("div");win.document.body.append(host);const root=createRoot(host);
  const owner={id:"55555555-5555-4555-8555-555555555555",username:"source-fixture",displayName:"Source Fixture"};
  const next={id:"66666666-6666-4666-8666-666666666666",username:"source-next",displayName:"Source Next"};
  const click=(selector:string)=>act(async()=>{const element=host.querySelector(selector);assert.ok(element,selector);(element as unknown as HTMLElement).click();});
  try{
    await act(async()=>{activatePrincipal(owner);root.render(<UiPreferencesProvider initialPreferences={{locale:"en",theme:"light"}}><DesignStudio onClose={()=>{}}/></UiPreferencesProvider>);});
    await click('[data-testid="design-library-tab"]');
    await click('[data-source-id="shadcn-ui"]');
    const editor=host.querySelector<HTMLTextAreaElement>('[data-testid="design-source-editor"]')!;
    assert.ok(editor);const original=editor.value;
    assert.ok(original.length>0);
    const candidate=original+"\n// fixture edit only: do not execute\n";
    await act(async()=>{Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype,"value")!.set!.call(editor,candidate);editor.dispatchEvent(new win.Event("input",{bubbles:true}));});
    await click('[data-testid="design-source-diff"]');assert.match(host.textContent??"",/fixture edit only/);
    await click('[data-testid="design-source-save"]');
    assert.ok(Object.keys(win.localStorage).some(key=>key.includes(owner.id)&&key.includes("source-draft")));
    await click('[data-testid="design-source-reset"]');assert.equal(host.querySelector<HTMLTextAreaElement>('[data-testid="design-source-editor"]')?.value,original);
    await act(async()=>activatePrincipal(next));
    await click('[data-testid="design-library-tab"]');
    assert.ok(!Object.keys(win.localStorage).some(key=>key.includes(next.id)&&key.includes("source-draft")));
    assert.doesNotMatch(host.querySelector<HTMLTextAreaElement>('[data-testid="design-source-editor"]')?.value??"",/fixture edit only/);
  }finally{await act(async()=>{root.unmount();activatePrincipal(undefined);});host.remove();}
});

test("Autopilot entry downloads the selected native Studio DESIGN.md without applying theme or saving notes",async()=>{
  const {AutopilotStudioWorkspace}=await import("../src/components/AutopilotStudioWorkspace");
  const {LocalAgentRuntimeProvider}=await import("../src/lib/local-agent-runtime");
  const {getWorkspaceTheme}=await import("../src/themes/workspace-theme");
  const host=win.document.createElement("div");win.document.body.append(host);const root=createRoot(host);
  const fetch=globalThis.fetch;globalThis.fetch=async()=>Response.json({runtimes:[]});
  const engine=await getQuickJS();setInteractiveUiEvaluatorFactoryForTest(()=>({evaluate:async(req)=>evaluateInteractiveUiInQuickJs(engine,req),dispose(){}}));
  const createObjectURL=URL.createObjectURL;const originalClick=win.HTMLAnchorElement.prototype.click;
  const owner={id:"77777777-7777-4777-8777-777777777777",username:"design-export",displayName:"Design Export"};
  let downloaded:Blob|undefined;let filename="";
  URL.createObjectURL=(blob)=>{assert.ok(blob instanceof Blob,"Studio export must produce a Blob, not MediaSource");downloaded=blob;return "blob:design-export-fixture";};
  win.HTMLAnchorElement.prototype.click=function(){filename=this.download;};
  const click=(selector:string)=>act(async()=>{const el=host.querySelector(selector);assert.ok(el,selector);(el as unknown as HTMLElement).click();});
  try{
    await act(async()=>{activatePrincipal(owner);root.render(<LocalAgentRuntimeProvider><UiPreferencesProvider initialPreferences={{locale:"en",theme:"light",workspaceThemeId:"atelier"}}><AutopilotStudioWorkspace/></UiPreferencesProvider></LocalAgentRuntimeProvider>);});
    await click('[data-testid="open-design-studio"]');
    await waitFor(()=>!!host.querySelector(".ds-workspace"));
    const rootTheme=win.document.documentElement.dataset.workspaceTheme;
    await click('[data-design-theme="graphite"]');
    await click('[data-design-appearance="dark"]');
    await click('[data-design-inspector="design"]');
    await click('[data-testid="design-export-markdown"]');
    assert.equal(filename,"DESIGN.md");
    assert.ok(downloaded);
    const markdown=await downloaded.text();
    const front=/^---\n([\s\S]*?)\n---\n/.exec(markdown);
    assert.ok(front);
    const tokens=JSON.parse(front[1]!);
    assert.equal(tokens.colors.dark.surface,getWorkspaceTheme("graphite").dark.surface);
    assert.match(markdown,/Selected appearance: dark/);
    assert.match(host.textContent??"",/Structured design draft exported/);
    assert.equal(win.document.documentElement.dataset.workspaceTheme,rootTheme);
    assert.ok(!Object.keys(win.localStorage).some(key=>key.includes(owner.id)&&key.includes("design-studio")));
  }finally{
    await act(async()=>{root.unmount();activatePrincipal(undefined);});
    setInteractiveUiEvaluatorFactoryForTest(null);host.remove();globalThis.fetch=fetch;URL.createObjectURL=createObjectURL;win.HTMLAnchorElement.prototype.click=originalClick;
  }
});

test("native Autopilot exposes an unregistered AnimatedMetric candidate with committed values, locale and motion controls",async()=>{
  const {AutopilotStudioWorkspace}=await import("../src/components/AutopilotStudioWorkspace");
  const {LocalAgentRuntimeProvider}=await import("../src/lib/local-agent-runtime");
  const {exportDesignMarkdown,exportCatalogManifest,createThemeDraft}=await import("../src/components/design-studio/design-studio-model");
  const host=win.document.createElement("div");win.document.body.append(host);const root=createRoot(host);
  const originalFetch=globalThis.fetch;
  const actualFetches:string[]=[];
  globalThis.fetch=async(input)=>{actualFetches.push(String(input));return Response.json({runtimes:[]});};
  const frames=new Map<number,FrameRequestCallback>();let nextFrame=0,reduced=false;
  const listeners=new Set<()=>void>();
  const ownDescriptors=["matchMedia","requestAnimationFrame","cancelAnimationFrame"].map(key=>[key,Object.getOwnPropertyDescriptor(win,key)] as const);
  Object.defineProperty(win,"matchMedia",{configurable:true,value:()=>({
    get matches(){return reduced;},addEventListener(_name:string,listener:()=>void){listeners.add(listener);},
    removeEventListener(_name:string,listener:()=>void){listeners.delete(listener);},
  })});
  Object.defineProperty(win,"requestAnimationFrame",{configurable:true,value:(callback:FrameRequestCallback)=>{frames.set(++nextFrame,callback);return nextFrame;}});
  Object.defineProperty(win,"cancelAnimationFrame",{configurable:true,value:(id:number)=>frames.delete(id)});
  const advance=(timestamp:number)=>act(async()=>{const current=[...frames.values()];frames.clear();current.forEach(callback=>callback(timestamp));});
  const click=(selector:string)=>act(async()=>{const el=host.querySelector(selector);assert.ok(el,selector);(el as unknown as HTMLElement).click();});
  const input=(selector:string,value:string)=>act(async()=>{const el=host.querySelector(selector);assert.ok(el,selector);const descriptor=Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,"value")!;descriptor.set!.call(el,value);el.dispatchEvent(new win.Event("input",{bubbles:true}));});
  const metric=(mode:string,cls:string)=>host.querySelector('[data-design-metric="'+mode+'"] '+cls)?.textContent;
  const owner={id:"88888888-8888-4888-8888-888888888888",username:"metric-preview",displayName:"Metric Preview"};
  let guestEvaluations=0;
  const engine=await getQuickJS();
  setInteractiveUiEvaluatorFactoryForTest(()=>({evaluate:async(req)=>{guestEvaluations++;return evaluateInteractiveUiInQuickJs(engine,req);},dispose(){}}));
  try{
    await act(async()=>{activatePrincipal(owner);root.render(<LocalAgentRuntimeProvider><UiPreferencesProvider initialPreferences={{locale:"en",theme:"light",workspaceThemeId:"atelier"}}><AutopilotStudioWorkspace/></UiPreferencesProvider></LocalAgentRuntimeProvider>);});
    await click('[data-testid="open-design-studio"]');
    await click('[data-testid="design-animated-metric-candidate"]');
    assert.match(host.textContent??"",/Not registered for Agent calls/);
    assert.equal(host.querySelectorAll(".bm-ui-animated-metric").length,2);
    assert.equal(metric("animated",".bm-ui-metric-accepted"),"1,250.75 pts");
    assert.equal(metric("instant",".bm-ui-metric-visual"),"1,250.75");
    const beforeCalls=actualFetches.length,beforeEvaluations=guestEvaluations,globalTheme=win.document.documentElement.dataset.workspaceTheme;
    await input('[data-testid="design-metric-value"]',"-2399.5");
    assert.equal(metric("animated",".bm-ui-metric-accepted"),"1,250.75 pts","draft input is not a committed number");
    await act(async()=>host.querySelector('[data-testid="design-metric-form"]')!.dispatchEvent(new win.Event("submit",{bubbles:true,cancelable:true})));
    assert.equal(metric("animated",".bm-ui-metric-accepted"),"-2,399.50 pts");
    assert.equal(metric("instant",".bm-ui-metric-visual"),"-2,399.50");
    assert.equal(metric("animated",".bm-ui-metric-visual"),"1,250.75","old visual starts the interpolation");
    await advance(100);await advance(200);
    assert.notEqual(metric("animated",".bm-ui-metric-visual"),"-2,399.50");
    await advance(400);
    assert.equal(metric("animated",".bm-ui-metric-visual"),"-2,399.50");
    await act(async()=>{const el=host.querySelector('[data-testid="design-metric-locale"]')!;Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype,"value")!.set!.call(el,"de-DE");el.dispatchEvent(new win.Event("change",{bubbles:true}));});
    assert.equal(metric("animated",".bm-ui-metric-accepted"),"-2.399,50 pts");
    await click('[data-design-theme="graphite"]');await click('[data-design-appearance="dark"]');
    assert.equal(host.querySelector("[data-design-preview]")?.getAttribute("data-preview-appearance"),"dark");
    assert.equal(win.document.documentElement.dataset.workspaceTheme,globalTheme);
    await click('[data-testid="design-metric-reduced"]');
    await input('[data-testid="design-metric-value"]',"99.25");
    await click('[data-testid="design-metric-apply"]');
    assert.equal(metric("animated",".bm-ui-metric-visual"),"99,25");
    assert.equal(metric("instant",".bm-ui-metric-visual"),"99,25");
    await click('[data-testid="design-metric-reduced"]');
    reduced=true;await act(async()=>listeners.forEach(listener=>listener()));
    await input('[data-testid="design-metric-value"]',"2.5");
    await click('[data-testid="design-metric-apply"]');
    assert.equal(metric("animated",".bm-ui-metric-visual"),"2,50","OS reduced motion wins even when local disable is off");
    await input('[data-testid="design-metric-value"]',"not a value");
    await act(async()=>host.querySelector('[data-testid="design-metric-form"]')!.dispatchEvent(new win.Event("submit",{bubbles:true,cancelable:true})));
    assert.equal(metric("animated",".bm-ui-metric-accepted"),"2,50 pts","invalid draft cannot change committed value");
    assert.equal(host.querySelector('[data-testid="design-metric-value"]')?.getAttribute("aria-invalid"),"true");
    assert.equal(actualFetches.length,beforeCalls,"candidate does not request external data or a model");
    assert.equal(guestEvaluations,beforeEvaluations,"candidate does not evaluate a QuickJS story");
    assert.doesNotMatch(exportDesignMarkdown(createThemeDraft("atelier"),"atelier","light","en"),/AnimatedMetric/);
    assert.ok(exportCatalogManifest().components.every(spec=>String(spec.name)!=="AnimatedMetric"));
    assert.ok(!Object.keys(win.localStorage).some(key=>key.includes(owner.id)&&key.includes("design-studio")));
  }finally{
    await act(async()=>{root.unmount();activatePrincipal(undefined);});setInteractiveUiEvaluatorFactoryForTest(null);host.remove();globalThis.fetch=originalFetch;
    for(const [key,descriptor] of ownDescriptors){if(descriptor)Object.defineProperty(win,key,descriptor);else Reflect.deleteProperty(win,key);}
  }
});
