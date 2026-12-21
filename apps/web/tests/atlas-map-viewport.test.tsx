import assert from "node:assert/strict";
import test, {after} from "node:test";
import {registerHooks} from "node:module";
import {setImmediate as nextTurn} from "node:timers/promises";
import {Window} from "happy-dom";
import type {AtlasPrototypeProps} from "../src/components/atlas/prototypes/types";
import type {AtlasMapViewportProps} from "../src/components/atlas/AtlasMapViewport";
import { PERF_ATLAS_DOWNGRADE_EVENT } from "../src/lib/perf-remediation";

const dom = new Window({url:"http://synthetic-map-viewport.invalid"});
Object.defineProperty(dom, "WebGL2RenderingContext", { configurable: true, value: class {} });
const instances: Array<{props:any;callbacks:any;updates:number;disposed:number;sources:any[];qualities:string[]}> = [];
const factory=(element:HTMLElement,props:any,callbacks:any)=>{
  const entry={props,callbacks,updates:0,disposed:0,sources:[] as any[],qualities:[] as string[]};instances.push(entry);
  callbacks.status({phase:"ready",rootRequests:0});
  return {update(next:any){entry.updates++;entry.props=next;},source(source:any){entry.sources.push(source);},surface(value:string){callbacks.surfaceStatus(value);},quality(quality:string){entry.qualities.push(quality);},navigate(){},dispose(){entry.disposed++;callbacks.camera({position:{x:1,y:2,z:3},heading:1,pitch:-1,roll:0});}};
};
const globals={window:dom,document:dom.document,navigator:dom.navigator,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,IS_REACT_ACT_ENVIRONMENT:true,__atlasCesiumFactory:factory};
const descriptors=new Map(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
for(const [key,value]of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier.endsWith(".geojson?url"))return{url:"data:text/javascript,export default '/synthetic-atlas-assets.geojson';",shortCircuit:true};
  if(specifier.endsWith("/MapLibrePrototype"))return{url:"data:text/javascript,export default function Work(props){globalThis.__atlasWorkMapProps=props;return globalThis.React.createElement('div',{'data-test-work-map':''});}",shortCircuit:true};
  if(specifier.endsWith("/cesium-runtime"))return{url:"data:text/javascript,export const createCesiumAtlas=globalThis.__atlasCesiumFactory;",shortCircuit:true};
  return next(specifier,context);
},load(url,context,next){if(url.endsWith(".css"))return{source:"export {};",format:"module",shortCircuit:true};return next(url,context);}});
const React=await import("react"),{createRoot}=await import("react-dom/client");
Object.defineProperty(globalThis,"React",{configurable:true,writable:true,value:React});
const {default:Viewport}=await import("../src/components/atlas/AtlasMapViewport");
after(()=>{hooks.deregister();dom.happyDOM.abort();Reflect.deleteProperty(globalThis,"React");for(const [key,descriptor]of descriptors){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}});

test("real viewport/React effects gate paid data, survive progress/reset, restore native camera and clear memory-only credentials",async()=>{
  const host=dom.document.createElement("div");dom.document.body.append(host);const root=createRoot(host as unknown as HTMLElement);
  let props:AtlasPrototypeProps={mode:"global",buckets:[],visual:{viewMode:"spatial"}};
  const flush=async(action:()=>void)=>{await React.act(async()=>{action();for(let i=0;i<4;i++)await nextTurn();});};
  const render=async(next:Partial<AtlasPrototypeProps>={})=>{props={...props,...next};await flush(()=>root.render(React.createElement(React.StrictMode,null,React.createElement(Viewport,props))));};
  const button=(label:string)=>{const result=[...host.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent===label);assert.ok(result,label);return result;};
  const input=(value:string)=>{const element=host.querySelector<HTMLInputElement>('input[type="password"]')!;Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype,"value")!.set!.call(element,value);element.dispatchEvent(new dom.Event("input",{bubbles:true}));};
  try{
    await render();assert.equal(instances.length,0);assert.ok(host.querySelector("[data-test-work-map]"));
    await flush(()=>button("实景 3D").click());assert.equal(instances.length,0);
    await flush(()=>button("加载实景数据").click());assert.match(host.textContent!,/请先确认/);assert.equal(instances.length,0);
    await flush(()=>host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await flush(()=>button("加载实景数据").click());assert.match(host.textContent!,/API Key/);assert.equal(instances.length,0,"no missing-key ion fallback");
    await flush(()=>input("synthetic-memory-canary"));await flush(()=>button("加载实景数据").click());
    assert.equal(instances.length,1,"StrictMode discarded mount must not create a second scene/root");
    assert.equal(instances[0]!.sources.at(-1).apiKey,"synthetic-memory-canary");
    await render({selectedJobId:"job",resetRevision:1});assert.equal(instances.length,1);assert.ok(instances[0]!.updates>0);
    await flush(()=>button("数据与画质").click());
    assert.equal(host.querySelector(".atlas-map-viewport")!.getAttribute("data-settings-open"),"true");
    assert.equal(host.querySelector(".atlas-scene-help")!.hasAttribute("open"),false,"verbose guidance is opt-in, while billing/coverage remain visible");
    await flush(()=>host.querySelector(".atlas-scene-config")!.dispatchEvent(new dom.KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
    assert.equal(host.querySelector(".atlas-scene-config"),null);
    assert.equal(dom.document.activeElement,button("数据与画质"),"Escape returns focus to the settings trigger");
    assert.equal(instances.length,1,"opening and closing settings must not recreate the map engine");
    await flush(()=>button("数据与画质").click());
    await flush(()=>{const select=host.querySelector<HTMLSelectElement>("select")!;select.value="economy";select.dispatchEvent(new dom.Event("change",{bubbles:true}));});
    assert.equal(instances.length,1);assert.equal(instances[0]!.qualities.at(-1),"economy");
    const prior={center:[121,31] as [number,number],zoom:16,pitch:25,bearing:0};
    // An identical WorkMap startup view must not discard a native camera.
    instances[0]!.props.onViewChange(prior);
    await flush(()=>button("关闭").click());await flush(()=>button("工作地图").click());assert.equal(instances[0]!.disposed,1);
    (globalThis as any).__atlasWorkMapProps.onViewChange({...prior,bearing:360,bounds:[120,30,122,32]});
    await flush(()=>button("实景 3D").click());assert.equal(instances.length,2);assert.deepEqual(instances[1]!.callbacks.initialCamera.position,{x:1,y:2,z:3});
    await flush(()=>button("工作地图").click());
    const moved={center:[114,22],zoom:10,pitch:34,bearing:20,bounds:[112,20,115,24]};
    (globalThis as any).__atlasWorkMapProps.onViewChange(moved);
    await flush(()=>button("三维地球").click());assert.equal(instances.length,3);
    assert.equal(instances[2]!.callbacks.initialCamera, undefined,"a later work-map move supersedes the older native Cesium camera");
    assert.deepEqual(instances[2]!.props.initialView,moved);
    await flush(()=>button("三维地球").click());assert.equal(instances.length,3);
    assert.equal(host.querySelector(".atlas-scene-status"),null,"pressing the active globe mode cannot leave an endless loading state");
    await flush(()=>button("实景 3D").click());assert.equal(instances.length,3,"switching globe and previously authorized tiles uses the same viewer");
    assert.equal(instances[2]!.sources.at(-1).apiKey,"synthetic-memory-canary");
    await flush(()=>button("数据与画质").click());await flush(()=>button("清除本页凭据并返回工作地图").click());
    assert.equal(host.querySelector(".atlas-scene-config"), null, "returning to the map dismisses configuration");
    await flush(()=>button("数据与画质").click());
    assert.equal(host.querySelector<HTMLInputElement>('input[type="password"]')!.value,"");
    await flush(()=>button("关闭").click());
    assert.equal(dom.localStorage.length,0);assert.equal(dom.sessionStorage.length,0,"keys and source config never persist to web storage");
    await render({visual:{viewMode:"flat"}});assert.equal(button("三维地球").disabled,true);assert.equal(button("实景 3D").disabled,true);assert.ok(host.querySelector("[data-test-work-map]"));
  }finally{await flush(()=>root.unmount());host.remove();}
});

test("without WebGL2 the working map uses local boundaries, separates estimates, and can retry the GPU", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const original = globalThis.fetch;
  const previous = Object.getOwnPropertyDescriptor(dom, "WebGL2RenderingContext")!;
  const selection: string[] = [];
  const assets: string[] = [];
  const camera: number[] = [];
  const bucket: AtlasPrototypeProps["buckets"][number] = { id: "office", longitude: 121.4, latitude: 31.2, jobCount: 1, label: "上海办公室",
    jobIds: ["1"], locationIds: ["address"], pinCount: 1, categories: [], displayGrade: "address" };
  const city = { ...bucket, id: "ref", longitude: 104.1, latitude: 30.6, label: "成都", positionBasis: "city-reference", displayGrade: "city", precision: "city" } as const;
  const props: AtlasPrototypeProps = { mode: "domestic", buckets: [bucket, city, { ...bucket, latitude: NaN, label: "无效" }], cityReferences: [city],
    onPick: point => selection.push("pick:" + point.id), onActivateBucket: point => selection.push("open:" + point.id),
    onSelectCityReference: id => selection.push("city:" + id), onViewChange: view => camera.push(view.zoom),
    onError: () => assert.fail("a handled GPU failure should not trigger a second blocking alert") };
  const flush = async (action: () => void) => { await React.act(async () => { action(); for (let i = 0; i < 8; i++) await nextTurn(); }); };
  const render = (overrides: Partial<AtlasMapViewportProps> = {}) => flush(() => root.render(React.createElement(Viewport, { ...props, ...overrides })));
  const button = (label: string) => {
    const picked = [...host.querySelectorAll<HTMLButtonElement>("button")].find(el => (el.getAttribute("aria-label") ?? el.textContent)?.includes(label));
    assert.ok(picked, label); return picked;
  };
  try {
    Reflect.deleteProperty(dom, "WebGL2RenderingContext");
    globalThis.fetch = async input => {
      assets.push(String(input));
      return Response.json({ type: "FeatureCollection", features: [{ type: "Feature", id: "CN-SH", properties: { name: "Shanghai", nameZh: "上海", labelPoint: [121.4, 31.2] },
        geometry: { type: "Polygon", coordinates: [[[120, 30], [122, 30], [122, 32], [120, 30]]] } }] });
    };
    await render();
    assert.ok(host.querySelector('[data-atlas-renderer="svg"]'));
    assert.ok(host.querySelector("svg path[data-region]"));
    assert.equal(host.querySelector("[data-test-work-map]"), null);
    assert.match(host.textContent!, /二维概览/);
    assert.ok(assets.length > 0 && assets.every(url => url === "/synthetic-atlas-assets.geojson"));
    await flush(() => button("成都").click());
    await flush(() => button("上海办公室").click());
    assert.deepEqual(selection, ["city:ref", "pick:office", "open:office"]);
    const level = camera.at(-1)!;
    await flush(() => button("放大").click());
    assert.ok(camera.at(-1)! > level);
    await flush(() => button("显示全部").click());
    await render({ buckets: [bucket, { ...bucket, id: "another", label: "另一处" }], cityReferences: [] });
    await flush(() => button("2 个位置").click());
    await flush(() => button("另一处").click());
    assert.deepEqual(selection.slice(-2), ["pick:another", "open:another"]);
    await render({ buckets: [], cityReferences: [], overviewDataState: "loading" });
    assert.match(host.textContent!, /正在加载岗位位置/);
    assert.doesNotMatch(host.textContent!, /暂无可标注的位置/);
    await render({ buckets: [], cityReferences: [], overviewDataState: "failed" });
    assert.match(host.textContent!, /岗位查询失败/);
    assert.doesNotMatch(host.textContent!, /暂无可标注的位置/);
    await render({ buckets: [], cityReferences: [] });
    assert.match(host.textContent!, /暂无可标注的位置/);
    assert.equal(host.querySelector('[data-atlas-pin]'), null);
    globalThis.fetch = async () => new Response(null, { status: 503 });
    await render({ mode: "global" });
    assert.match(host.textContent!, /概略边界加载失败/);
    assert.doesNotMatch(host.textContent!, /暂无可标注的位置/);
    assert.equal(host.querySelectorAll("[data-atlas-pin]").length, 2);
    Object.defineProperty(dom, "WebGL2RenderingContext", previous);
    await flush(() => button("重试").click());
    assert.ok(host.querySelector("[data-test-work-map]"));
    const work = (globalThis as any).__atlasWorkMapProps;
    await flush(() => work.onError(new Error("WebGL2 is required to display this map")));
    assert.ok(host.querySelector('[data-atlas-renderer="svg"]'));
    assert.match(host.textContent!, /WebGL2/);
  } finally {
    await flush(() => root.unmount()); host.remove();
    Object.defineProperty(dom, "WebGL2RenderingContext", previous);
    globalThis.fetch = original;
  }
});

test("each engine captures the in-progress view before switching and hands off the same location requests", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const focus = { longitude: 121.47, latitude: 31.23, requestId: "job-1", jobId: "job" };
  const props: AtlasPrototypeProps = { mode: "global", buckets: [], focus, selectedJobId: "job", framingKey: "query" };
  const flatPan = { center: [12.5, 41.9], zoom: 8, pitch: 0, bearing: 0, bounds: [11, 40, 14, 43] };
  const globePan = { center: [10.7, 59.9], zoom: 7, pitch: 20, bearing: 4, bounds: [8, 57, 14, 63] };
  const flush = (action: () => void) => React.act(async () => { action(); for (let i = 0; i < 5; i++) await nextTurn(); });
  const select = (name: string) => flush(() => [...host.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === name)!.click());
  try {
    await flush(() => root.render(React.createElement(Viewport, props)));
    const work = (globalThis as any).__atlasWorkMapProps;
    const session: NonNullable<AtlasPrototypeProps["cameraSession"]> = work.cameraSession;
    session.lastJob = focus;
    session.captureView = () => work.onViewChange(flatPan);
    await select("三维地球");
    const globe = instances.at(-1)!.props;
    assert.equal(globe.cameraSession, session);
    assert.equal(globe.restoreInitialView, true);
    assert.deepEqual(globe.initialView, flatPan);
    session.captureView = () => globe.onViewChange(globePan);
    await select("工作地图");
    const resumed = (globalThis as any).__atlasWorkMapProps;
    assert.equal(resumed.cameraSession, session);
    assert.equal(resumed.focus.jobId, "job");
    assert.deepEqual(resumed.initialView, globePan);
    session.captureView = () => resumed.onViewChange(flatPan);
    await select("三维地球");
    const latest = instances.at(-1)!.props;
    session.captureView = () => latest.onViewChange(globePan);
    await flush(() => { dom.dispatchEvent(new dom.Event(PERF_ATLAS_DOWNGRADE_EVENT)); });
    assert.deepEqual((globalThis as any).__atlasWorkMapProps.initialView, globePan);
  } finally { await flush(() => root.unmount()); host.remove(); }
});
