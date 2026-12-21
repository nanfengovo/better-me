import assert from "node:assert/strict";
import test from "node:test";
import { descend, mapPose, streetCanvasSize, streetHandoff, streetPose, streetProjection, type StreetPose } from "../src/components/atlas/prototypes/buildings3d/street-lens.ts";
import { lngLatToMercatorXY, mercatorUnitsPerMeterAtLat } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { CUBE_VIEWS } from "../src/components/atlas/prototypes/buildings3d/street-reflections.ts";
import { diffuserCenters } from "../src/components/atlas/prototypes/buildings3d/street-lights.ts";

const close = (a: number, b: number, tolerance = .0001) => assert.ok(Math.abs(a-b) < tolerance, a + " vs " + b);
const origin = { longitude: 114.05, latitude: 22.53, height: 599, diameter: 124 };
const unit = mercatorUnitsPerMeterAtLat(origin.latitude);
function project(view: StreetPose, aspect: number, east: number, north: number, altitude: number) {
  const m = streetProjection(view, aspect, unit);
  const clip = (i: number) => m[i]! * east * unit - m[i+4]! * north * unit + m[i+8]! * altitude + m[i+12]!;
  return { x: clip(0)/clip(3), y: clip(1)/clip(3), z: clip(2)/clip(3), w: clip(3) };
}

test("the first street frame agrees with the map at every bearing, tilt and viewport", () => {
  for (const aspect of [.47, 1.5, 2.7]) for (const pitch of [0, 25, 51, 78]) for (const bearing of [-179, -84, 0, 27, 175]) {
    const a = mapPose(origin, origin, 750, 16.6, pitch, bearing, 36.87);
    const center = project(a, aspect, 0, 0, 0);
    close(center.x, 0); close(center.y, 0);
    assert.ok(center.z > 0 && center.z < 1);
    const b = bearing*Math.PI/180;
    const dx = project(a, aspect, Math.cos(b)*100, -Math.sin(b)*100, 0);
    close(dx.x * aspect * 750 / 2, 100 * 512 * 2 ** 16.6 * unit);
    close(dx.y, 0);
  }
  const wrapped = mapPose({ ...origin, longitude: 179.9999 }, { ...origin, longitude: -179.9999 }, 850, 15, 0, 0, 36.87);
  assert.ok(wrapped.east > 19 && wrapped.east < 23);
});

test("the descent takes the short turn above the skyline before lowering the eye, and is reversible", () => {
  const start = mapPose(origin, origin, 640, 17.8, 55, 177, 36.87);
  const end = streetPose(origin, { ...origin, latitude: origin.latitude+.0075, longitude: origin.longitude+.00043,
    distance: 835, bearing: -177, eyeHeight: 3, pitch: 108, road: { kind: "minor", halfWidth: 3.5, path: [] } }, .47);
  const top = project(end, .47, 0, 0, origin.height);
  const foot = project(end, .47, 0, 0, 0);
  assert.ok(top.w > 0 && top.y < .96 && top.y > .45 && foot.y > -.96 && foot.y < -.5);
  assert.deepEqual(descend(start, end, 632, 0), start);
  assert.deepEqual(descend(start, end, 632, 1), end);
  let previous = start;
  for (let i = 1; i <= 200; i++) {
    const t = i / 200;
    const pose = descend(start, end, 632, t);
    assert.ok(Object.values(pose).every(Number.isFinite));
    assert.ok(Math.abs((pose.bearing-previous.bearing+540)%360-180)<1);
    if (t >= .18 && t <= .53) assert.ok(pose.altitude >= 676-.01);
    if (t > .53) {
      assert.ok(pose.altitude <= previous.altitude);
      assert.ok(Math.hypot(pose.north-end.north,pose.east-end.east) < 2);
    }
    previous = pose;
  }
});

test("the six reflection views map east, down and north to OpenGL +X, +Y and +Z", () => {
  const axes: [number, number, number][] = [[1,0,0],[-1,0,0],[0,0,-1],[0,0,1],[0,1,0],[0,-1,0]];
  for (const [index, view] of CUBE_VIEWS.entries()) {
    const c = project({ ...view, east: 0, north: 0, altitude: 0, fov: 90 }, 1, ...axes[index]!);
    close(c.x, 0); close(c.y, 0); close(c.w, 1);
  }
});

test("the ground light follows the actual diffuser on a rotated arm, ignoring unlit props", () => {
  const [originX,originY] = lngLatToMercatorXY(origin.longitude,origin.latitude);
  const place = { ...origin, angle: Math.PI/2, scale: 1 };
  const points = diffuserCenters([{...place,model:"PlaneTree"},{...place,model:"StreetLamp"}], {originX,originY});
  assert.equal(points.length, 3);
  close(points[0]!/unit,0); close(points[1]!/unit,-1.7); close(points[2]!,7.105);
});

test("street canvas follows the workspace budget on physical DPR 3 and very large displays", () => {
  assert.deepEqual(streetCanvasSize(390,760,3,1),{ width:390, height:760 });
  const balanced = streetCanvasSize(390,760,3,1.15);
  assert.equal(balanced.width,448);
  assert.ok(balanced.height >= 873 && balanced.height <= 874);
  assert.deepEqual(streetCanvasSize(1280,720,1,1.15),{ width:1280, height:720 });
  const large = streetCanvasSize(3840,2160,2,1.15);
  assert.ok(large.width*large.height <= 2_900_000);
  assert.ok(Math.abs(large.width/large.height - 16/9)<.002);
});

test("portrait street lenses include the lower corners of a 100 m broad office", () => {
  const building = { ...origin, height:175, diameter:Math.hypot(100,20) };
  const distance = 184, eyeHeight = 1.7, near = distance - building.diameter / 2;
  const stand = { ...origin, latitude:origin.latitude - distance*360/40075016.69, distance,
    bearing:0, eyeHeight, pitch:90+(Math.atan2(building.height-eyeHeight,near)+Math.atan2(-eyeHeight,near))*90/Math.PI,
    road:{kind:"pedestrian", halfWidth:2, path:[]} };
  for (const aspect of [375/812, 390/844, 320/820, 1.7]) {
    const pose=streetPose(building,stand,aspect);
    for (const east of [-50,50]) for (const north of [-10,10]) for (const z of [0,175]) {
      const point=project(pose,aspect,east,north,z);
      assert.ok(point.w>0 && Math.abs(point.x)<.96 && Math.abs(point.y)<.96);
    }
    assert.ok(pose.fov <= (aspect>1 ? 65 : 90));
  }
});

test("an off-centre office wing keeps both façades visible on a narrow phone", () => {
  const degrees = 360 / 40075016.69;
  const road = { kind: "footway", halfWidth: 2, path: [] };
  for (const east of [-35, 35]) {
    const building = { ...origin, height: 30, diameter: Math.hypot(80, 80), streetAnchor: {
      longitude: origin.longitude + east * degrees / Math.cos(origin.latitude * Math.PI / 180),
      latitude: origin.latitude - 32 * degrees,
    } };
    const distance = Math.hypot(213, east), near = distance - building.diameter / 2;
    const bearing = Math.atan2(east, 213) * 180 / Math.PI, eyeHeight = 1.7;
    const pitch = 90 + (Math.atan2(30 - eyeHeight, near) + Math.atan2(-eyeHeight, near)) * 90 / Math.PI;
    const stand = { longitude: origin.longitude, latitude: origin.latitude - 245 * degrees, distance, bearing, pitch, eyeHeight, road };
    for (const aspect of [320 / 820, 375 / 812, 1.7]) {
      const pose = streetPose(building, stand, aspect);
      for (const x of [-40, 40]) for (const y of [-40, 40]) for (const z of [0, 30]) {
        const p = project(pose, aspect, x, y, z);
        assert.ok(p.w > 0 && Math.abs(p.x) < .96 && Math.abs(p.y) < .96);
      }
      assert.ok(Math.abs(project(pose, aspect, east, -32, 15).x) < .25);
      if (aspect > 1) close(pose.bearing, bearing);
      else assert.ok(pose.fov <= 90);
    }
  }
});

test("the descent stays above the chosen footway while turning to face an offset wing", () => {
  const start = mapPose(origin, origin, 640, 17, 50, 30, 36.87);
  const end = { east: 0, north: -245, altitude: 1.7, pitch: 94, bearing: 9, fov: 75 };
  let previous = 0;
  for (const t of [.53, .6, .8, .99, .999999, 1]) {
    const pose = descend(start, end, 30, t);
    close(pose.east, end.east); close(pose.north, end.north);
    assert.ok(pose.bearing >= previous - 1e-8 && pose.bearing <= end.bearing + 1e-8);
    if (t > .999) close(pose.bearing, end.bearing);
    previous = pose.bearing;
  }
});

test("the street camera is stationary throughout both sides of the projection handoff", () => {
  let previous = -1, fades = 0;
  for (let i = 0; i <= 1000; i++) {
    const { opacity, travel } = streetHandoff(i / 1000);
    if (opacity < 1) {
      assert.equal(travel, 0);
      if (opacity > 0) fades++;
    }
    assert.ok(travel >= previous);
    previous = travel;
  }
  assert.ok(fades >= 30 && fades <= 90);
  assert.deepEqual(streetHandoff(0), { opacity: 0, travel: 0 });
  assert.deepEqual(streetHandoff(1), { opacity: 1, travel: 1 });
});

test("the tower stays framed through the orbit and the vertical descent, including a taller neighbouring roof", () => {
  // Two different heights in the same district. A fixed-altitude orbit
  // used to tip down by 21 degrees and then crop the roof on the way down.
  const cases = [
    { lng:121.50127, lat:31.23555, height:632, diameter:166, x:121.49984, y:31.23931, zoom:15.153, az:-18,
      streetLng:121.50743, streetLat:31.23156, bearing:307.16, pitch:111.92, distance:736 },
    { lng:121.50304, lat:31.23658, height:491.9, diameter:127, x:121.5045, y:31.23938, zoom:15.517, az:24,
      streetLng:121.50044, streetLat:31.23168, bearing:24.39, pitch:111.15, distance:599 }
  ];
  for (const c of cases) {
    const target = {longitude:c.lng,latitude:c.lat,height:c.height,diameter:c.diameter};
    const start = mapPose(target,{longitude:c.x,latitude:c.y},757,c.zoom,58,c.az,36.87);
    const end = streetPose(target, {longitude:c.streetLng,latitude:c.streetLat,bearing:c.bearing,pitch:c.pitch,
      distance:c.distance,eyeHeight:1.7,road:{kind:"footway",path:[],halfWidth:1.2}}, 1232/757);
    let previous = start;
    for (let i=1; i<=200; i++) {
      const pose = descend(start,end,632,i/200,c.height);
      const top = project(pose,1232/757,0,0,c.height), base = project(pose,1232/757,0,0,0);
      assert.ok(top.w>0 && top.y<.90 && top.y>.30 && Math.abs(top.x)<.05);
      assert.ok(base.w>0 && base.y>-.90 && base.y<-.25 && Math.abs(base.x)<.05);
      assert.ok(pose.altitude<=previous.altitude && pose.altitude>=end.altitude);
      assert.ok(Math.abs(pose.pitch-previous.pitch)<1.15 && pose.pitch>54);
      if (i<=106) assert.ok(pose.altitude>=676);
      previous=pose;
    }
    const z=(t:number)=>descend(start,end,632,t,c.height).altitude;
    const eps=.00001;
    const incoming=(z(.53)-z(.53-eps))/eps, outgoing=(z(.53+eps)-z(.53))/eps;
    assert.ok(incoming<0 && outgoing<0 && Math.abs(incoming-outgoing)<.5);
    assert.ok(z(1-eps)-end.altitude<1e-7);
  }
});
