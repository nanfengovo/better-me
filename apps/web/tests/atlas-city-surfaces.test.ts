import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Map as MapLibreMap, LayerSpecification } from "maplibre-gl";
import { citySurface, perspectiveLabels } from "../src/components/atlas/prototypes/maplibre/city-surfaces.ts";
import { groundPatina, installGroundDetail, isGroundDetail } from "../src/components/atlas/prototypes/maplibre/ground-detail.ts";

test("perspective labels thin in stages and restore original expressions, leaving job and commute labels alone", () => {
  const opacity = ["interpolate", ["linear"], ["zoom"], 11, .3, 14, .8];
  const layers = [
    { id:"basemap:roads", type:"symbol", "source-layer":"transportation_name", paint:{"text-opacity":opacity} },
    { id:"basemap:shield", type:"symbol", "source-layer":"transportation_name", layout:{"icon-image":"ref"}, paint:{"icon-opacity":.6} },
    { id:"basemap:places", type:"symbol", "source-layer":"place" },
    { id:"basemap:gone", type:"symbol" },
    { id:"basemap:water", type:"fill" },
    { id:"bucket-stack-labels", type:"symbol" }, { id:"commute-route-stop-labels", type:"symbol" },
  ] as LayerSpecification[];
  const calls: unknown[][] = [];
  let zoom=15, pitch=30, moving=false, ready=true, flat=false;
  const map = {
    getPitch:()=>pitch, getZoom:()=>zoom, isMoving:()=>moving,
    getLayer:(id: string)=>id!=="basemap:gone",
    setPaintProperty:(...args:unknown[])=>calls.push(args),
  } as unknown as MapLibreMap;
  const refresh = perspectiveLabels(map,layers,()=>flat,()=>ready);
  refresh();
  assert.equal(calls.length,0);
  pitch=41; refresh(); refresh();
  assert.deepEqual(calls.splice(0),[["basemap:shield","text-opacity",0],["basemap:shield","icon-opacity",0],["basemap:places","text-opacity",0]]);
  pitch=58; refresh();
  assert.deepEqual(calls.splice(0),[["basemap:roads","text-opacity",0]]);
  moving=true; ready=false; refresh();
  assert.equal(calls.length,0);
  moving=false; refresh();
  assert.deepEqual(calls.splice(0),[["basemap:roads","text-opacity",opacity],["basemap:shield","text-opacity",1],
    ["basemap:shield","icon-opacity",.6],["basemap:places","text-opacity",1]]);
  ready=true; zoom=11; refresh();
  assert.equal(calls.length,0);
  zoom=16; refresh(); calls.length=0;
  flat=true; refresh();
  assert.equal(calls.length,4);
  assert.equal(calls[0]![2],opacity);
});

test("tunnels and waterway centrelines fade at street scale without nesting a style camera expression", () => {
  const zoom = ["interpolate",["linear"],["zoom"],13,0,15,1];
  assert.equal(citySurface("basemap:tunnel_motorway_inner:street-accent","line-opacity",zoom),zoom);
  assert.equal(citySurface("basemap:tunnel_motorway_inner","line-opacity",zoom),zoom);
  assert.deepEqual(citySurface("basemap:tunnel_motorway_inner","line-opacity",.75),
    ["interpolate",["linear"],["zoom"],12.5,.75,13.35,0]);
  const expression = citySurface("basemap:waterway","line-opacity",.4) as unknown[];
  assert.deepEqual(expression.at(-1),["case",["==",["get","class"],"river"],0,.4]);
  for (const rail of ["railway","railway_dashline","railway_transit","railway_transit_dashline"]) {
    const paint = citySurface("basemap:"+rail,"line-opacity",.8) as unknown[];
    assert.ok(Number(paint.at(-2))<14);
    assert.deepEqual(paint.at(-1),["case",["==",["get","brunnel"],"tunnel"],0,.26]);
  }
  for (const day of [true,false]) {
    const road = citySurface("basemap:highway_major_inner","line-color","#fff",day) as unknown[];
    assert.ok(Number(road[5]) < 14);
    assert.deepEqual(road[6],["case",["==",["get","brunnel"],"tunnel"],"rgba(0,0,0,0)","#fff"]);
  }
  assert.equal(citySurface("commute-route-casing","line-color","#aaf"),"#aaf");
  assert.equal(citySurface("basemap:park","fill-color","#fff",false),"#fff");
});

test("world-space grain is repeatable, translucent and only overlays the corresponding mapped areas", () => {
  const lawn=groundPatina(true), stone=groundPatina(false);
  assert.equal(lawn.data.length,128*128*4);
  assert.deepEqual(groundPatina(true),lawn);
  assert.notDeepEqual(lawn.data,stone.data);
  for (const layer of [lawn,stone]) {
    const alpha=layer.data.filter((_,i)=>i%4===3);
    assert.ok(alpha.every(v=>v<192) && alpha.some(v=>v>20));
  }
  const fills = ["wood-other","park","water","building"].map(id=>({
    id:"basemap:"+id, source:"basemap:openmaptiles", type:"fill",
    "source-layer":"landuse", filter:["==","class",id],
  })) as LayerSpecification[];
  const images:string[] = [], added:[LayerSpecification,string][]=[];
  const map = {
    hasImage:()=>false, addImage:(id:string)=>images.push(id),
    getLayer:(id:string)=>fills.some(layer=>layer.id===id)||added.some(([layer])=>layer.id===id),
    addLayer:(layer:LayerSpecification,before:string)=>added.push([layer,before]),
  } as unknown as MapLibreMap;
  installGroundDetail(map,fills,false);
  installGroundDetail(map,fills,false);
  assert.equal(images.length,2);
  assert.deepEqual(added.map(([layer,before])=>[layer.type,before]),[["background","basemap:wood-other"],["fill","basemap:water"]]);
  assert.ok(added.every(([layer])=>isGroundDetail(layer.id)&&layer.layout?.visibility==="none"));
  const park=added[1]![0];
  assert.ok(park.type==="fill" && park.filter===(fills[1] as Extract<LayerSpecification,{type:"fill"}>).filter);
});
