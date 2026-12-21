import assert from "node:assert/strict";
import test from "node:test";
import { collectGreenery, plantCanopies } from "../src/components/atlas/prototypes/buildings3d/urban-greenery.ts";
import { collectStreetGround } from "../src/components/atlas/prototypes/buildings3d/street-ground.ts";
import { chooseStreetStand } from "../src/components/atlas/prototypes/buildings3d/street-view-plan.ts";
import { streetPlanting } from "../src/components/atlas/prototypes/buildings3d/street-planting.ts";
import type { StreetSource } from "../src/components/atlas/prototypes/buildings3d/street-tiles.ts";
import { streetGrove, type StreetEye } from "../src/components/atlas/prototypes/buildings3d/street-grove.ts";
import { EARTH_CIRCUMFERENCE_M } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import type { StreetProp } from "../src/components/atlas/prototypes/buildings3d/street-planting.ts";

const m = EARTH_CIRCUMFERENCE_M / 360;
const eye: StreetEye = { longitude: 179.99998, latitude: 34.6, track: { min: 0, max: 30,
  points: Array.from({length:61}, (_,i) => [i * .5,0]) } };
const site = (x: number, y: number) => ({
  longitude: (eye.longitude + x / (m * Math.cos(eye.latitude * Math.PI / 180)) + 540) % 360 - 180,
  latitude: eye.latitude + y / m, angle: .8, scale: 1
});
const both = new Set(["Canopy","PlaneTree"]);

test("street groves keep one crown per root and upgrade the nearest visible trees along the whole walk", () => {
  const close = site(26,9), far = site(240,22), mid = site(0,-68);
  const trees = [far,mid,close];
  const result = streetGrove(eye, trees, [], both);
  assert.deepEqual(result.distant, [far,mid]);
  assert.equal(result.detail.length,1);
  assert.ok(close.longitude < -179.99);
  assert.deepEqual(result.detail[0], {...close, model:"PlaneTree",scale:.8});
  assert.deepEqual(result.contacts,[close,mid]);
  assert.deepEqual(trees,[far,mid,close]);
  assert.ok(result.detail[0]!.scale * 3.875 <= 3.1, "keep the tested crown clearance");
});

test("no park tree through the walking track, seating, curb trees or lamps", () => {
  const obstacles: StreetProp[] = [{...site(3,10),model:"PlaneTree"},{...site(-15,-12),model:"Bench"},{...site(22,10),model:"StreetLamp"}];
  const collisions = [site(0,0),site(15,.9),site(30,-1),site(5.2,10),site(-14,-12),site(24,10)];
  assert.deepEqual(streetGrove(eye,collisions,obstacles,both), {distant:[],detail:[],contacts:[]});
  assert.equal(streetGrove({...eye,track:undefined},collisions,obstacles,both).detail.length,2);
});

test("missing foliage never leaves an orphaned root shadow and the mesh budget is stable", () => {
  const trees=Array.from({length:28},(_,i)=>site(0,6+i));
  const far=site(210,16);
  const samples=[...trees.slice().reverse(),far];
  const normal=streetGrove(eye,samples,[],both);
  assert.equal(normal.detail.length,16);
  assert.equal(normal.distant.length,13);
  assert.deepEqual(normal.contacts,trees);
  assert.deepEqual(normal.detail,streetGrove(eye,[...trees,far],[],both).detail);
  assert.deepEqual(streetGrove(eye,samples,[],new Set(["Canopy"])), {detail:[], distant:samples, contacts:trees});
  const detailOnly=streetGrove(eye,samples,[],new Set(["PlaneTree"]));
  assert.equal(detailOnly.distant.length,0);
  assert.deepEqual(detailOnly.contacts,trees.slice(0,16));
  assert.deepEqual(streetGrove(eye,samples,[],new Set()), {detail:[],distant:[],contacts:[]});
});

const pt = (x: number,y: number) => [x/m,y/m];
const parcel = (kind: string, east = 120) => ({
  properties:{class:kind}, geometry:{type:"Polygon",coordinates:[[
    pt(-120,-160),pt(east,-160),pt(east,160),pt(-120,160),pt(-120,-160)
  ]]}
});
const line = (kind:string,x:number,width: string) => ({
  properties:{class:kind,width}, geometry:{type:"LineString", coordinates:[pt(x,-165),pt(x,165)]}
});
const office = {longitude: 95/m, latitude:0, height:55,diameter:28};
function district(layers: Record<string,unknown[]>) {
  const map = {querySourceFeatures(_source: string, {sourceLayer}:{sourceLayer:string}) {
    return sourceLayer === "transportation" ? [line("primary",0,"40 m"),line("footway",25,"2.2")] : layers[sourceLayer] ?? [];
  }} as unknown as StreetSource;
  const ground=collectStreetGround(map,office)!;
  const stand=chooseStreetStand(office,ground.roads,[],90,undefined,[])!;
  assert.ok(stand.track);
  const green=collectGreenery(map,"source",stand.longitude,stand.latitude,15,{view:"street"});
  const trees=green ? plantCanopies(green,[]) : [];
  const street=streetPlanting(ground,stand,[]);
  const grove=streetGrove(stand,trees,street,both);
  return {ground,trees,street,grove};
}

test("mapped road width excludes both park and sidewalk trunks from the paved carriageway in the actual street view", () => {
  const {ground,trees,street,grove}=district({landcover:[parcel("wood")]});
  const width=ground.streets.find(r=>r.kind==="primary")!.halfWidth;
  assert.equal(width,20);
  assert.ok(trees.length>30 && street.length>0 && grove.detail.length>0);
  for (const p of [...trees,...street,...grove.detail,...grove.contacts]) assert.ok(Math.abs(p.longitude*m)>width);
});

test("protected precincts do not plant trees and paved squares exclude underlying park cover", () => {
  for (const kind of ["historic","protected_area"]) {
    const {ground,trees}=district({park:[parcel(kind)],landuse:[parcel("square")]});
    assert.deepEqual(ground.areas.map(a=>a.material),["plaza"]);
    assert.deepEqual(trees,[]);
  }
  for (const kind of ["plaza","square","pedestrian"]) {
    const {trees,grove}=district({landcover:[parcel("wood")],landuse:[parcel(kind,32)]});
    assert.ok(trees.length>0);
    assert.ok([...trees,...grove.detail,...grove.contacts].every(p=>p.longitude*m>32));
  }
});
