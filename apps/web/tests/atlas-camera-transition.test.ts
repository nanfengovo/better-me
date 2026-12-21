import assert from "node:assert/strict";
import test from "node:test";
import type { Map as AtlasMap } from "maplibre-gl";
import { registerFlightTiles } from "../src/components/atlas/prototypes/maplibre/flight-tiles";
import { LANDMARKS, landmarkMaterialSeed } from "../src/components/atlas/prototypes/buildings3d/city-landmarks";
import { approachingAtlasView, atlasFlightDuration, atlasZoomPitch, attachAtlasPinchZoom, beginAtlasWheelZoom, finishAtlasWheelZoom, interruptAtlasFlight,
  isAtlasSkyline, leaveAtlasSkyline, moveAtlasCamera, pitchForAtlasZoom, rememberAtlasPitch, toggleAtlasSkyline } from "../src/components/atlas/prototypes/maplibre/camera-transition";

function expectFlightTime(pose: { duration: number; easing: (t: number) => number }, expected: number) {
  for (let ms = 0; ms < expected; ms += 16) assert.ok(pose.easing(ms / pose.duration) < 1);
  assert.equal(pose.easing(expected / pose.duration), 1, "normal frame times retain the requested duration");
}

function mapFixture() {
  type Pose = { zoom: number; pitch: number; bearing: number; duration: number; easing: (t: number) => number; center: [number, number] };
  type Transform = (frame: { zoom: number }) => { pitch?: number };
  type Listener = (event: { originalEvent?: { touches: { length: number } } }) => void;
  const ends = new Set<Listener>();
  const listeners = new Map<string, Set<Listener>>([["moveend", ends]]);
  function emit(type: string, touches?: number) {
    const event = touches === undefined ? {} : { originalEvent: { touches: { length: touches } } };
    for (const listener of listeners.get(type) ?? []) listener(event);
  }
  const camera = {
    zoom: 1.9, pitch: 0, stops: 0, transform: null as Transform | null, commands: [] as Pose[],
    viewport: { clientWidth: 900, clientHeight: 600 }, maximumPitch: 80,
    pitching: false, zooming: false, cancelPendingTileRequestsWhileZooming: false,
    touchPitch: { isActive: () => camera.pitching }, touchZoomRotate: { isActive: () => camera.zooming },
    isZooming: () => camera.zooming, isMoving: () => camera.zooming || camera.pitching,
    getContainer: () => camera.viewport, getMaxPitch: () => camera.maximumPitch, getVerticalFieldOfView: () => 36.87,
    getCenter: () => ({ lng: 105, lat: 29 }), getZoom: () => camera.zoom, getPitch: () => camera.pitch, getBearing: () => 26,
    stop() { camera.stops++; emit("moveend"); },
    easeTo(command: Pose) { camera.commands.push(command); }, flyTo(command: Pose) { camera.commands.push(command); },
    setTransformCameraUpdate(update: Transform | null) { camera.transform = update; },
    on(type: string, handler: Listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(handler);
    },
    off(type: string, handler: Listener) { listeners.get(type)?.delete(handler); },
  };
  function frame(zoom: number, proposedPitch = camera.pitch) {
    camera.pitch = camera.transform?.({ zoom }).pitch ?? proposedPitch;
    camera.zoom = zoom;
    return camera.pitch;
  }
  return { native: camera, map: camera as unknown as AtlasMap, ends, emit, frame };
}

test("globe-to-building uses a single interruptible path, with increasing tilt evaluated at actual intermediate zooms", () => {
  const { native, map, ends } = mapFixture();
  const center: [number, number] = [121.47, 31.23];
  moveAtlasCamera(map, { center, zoom: 17.2, pitch: 44 }, false, false);
  assert.equal(native.cancelPendingTileRequestsWhileZooming, true);
  assert.equal(native.commands.length, 1);
  assert.deepEqual(native.commands[0]!.center, center);
  assert.equal(native.commands[0]!.bearing, 26);
  const nominal = atlasFlightDuration(1.9, 17.2, [105, 29], center);
  assert.ok(nominal >= 2600 && nominal <= 3400);
  expectFlightTime(native.commands[0]!, nominal);
  assert.ok(!Object.hasOwn(native.commands[0]!, "offset"));
  const frames = [1.9, 5, 8, 11.8, 15.2, 17.2].map(zoom => native.transform!({ zoom }).pitch!);
  assert.deepEqual(frames, [...frames].sort((a,b) => a-b));
  assert.equal(frames[0], 0); assert.equal(frames.at(-1), 44);
  assert.ok(frames[3]! > 19 && frames[3]! < 32);
  interruptAtlasFlight(map);
  assert.equal(native.cancelPendingTileRequestsWhileZooming, false, "gesture restores intermediate parent streaming");
  assert.equal(ends.size, 0);
  assert.equal(native.transform, null);
  const stops = native.stops;
  interruptAtlasFlight(map);
  assert.equal(native.stops, stops, "successive native input should retain its own wheel acceleration");
  assert.equal(native.commands.length, 1, "an interrupted flight has no queued destination");

  native.zoom = 17.2; native.pitch = 44;
  moveAtlasCamera(map, { center, zoom: 1.9, pitch: 0 }, false, false);
  const reverse = [17.2, 15.2, 11.8, 5, 1.9].map(z => native.transform!({ zoom: z }).pitch!);
  assert.deepEqual(reverse, [...reverse].sort((a,b) => b-a));
  assert.equal(reverse.at(-1), 0);
  ends.forEach(listener => listener({}));
  assert.equal(native.transform, null);
});

test("nearby moves stay shorter, and crossings of the date line are measured along the short arc", () => {
  const small = atlasFlightDuration(15, 15, [179.999, 31], [-179.999, 31]);
  assert.equal(small, atlasFlightDuration(15, 15, [0.001, 31], [-0.001, 31]));
  assert.ok(small < 650);
  assert.ok(small < atlasFlightDuration(15, 15, [0, 31], [30, 31]));
});

test("wheel pitch follows the current zoom in both directions and detaches on completion or manual pitch", () => {
  const { native, map, ends } = mapFixture();
  native.zoom = 7; native.pitch = 12;
  beginAtlasWheelZoom(map, false, false);
  assert.equal(native.transform!({ zoom: 7 }).pitch, 12, "the incoming view is continuous");
  assert.ok(native.transform!({ zoom: 15 }).pitch! > native.transform!({ zoom: 11.8 }).pitch!);
  assert.ok(native.transform!({ zoom: 6 }).pitch! < 12);
  beginAtlasWheelZoom(map, false, false);
  assert.equal(ends.size, 1);
  finishAtlasWheelZoom(map);
  assert.equal(ends.size, 0);
  rememberAtlasPitch(map, 13);
  assert.equal(atlasZoomPitch(map, 17, false), 13);
  beginAtlasWheelZoom(map, false, false);
  assert.equal(native.transform, null);
  moveAtlasCamera(map, { center: [121, 31], zoom: 17.2 }, false, false);
  assert.equal(native.commands.at(-1)!.pitch, 13);
  moveAtlasCamera(map, { center: [121, 31], zoom: 17.2 }, true, true);
  assert.equal(native.commands.at(-1)!.pitch, 0);
  assert.equal(native.commands.at(-1)!.duration, 0);
  assert.equal(native.transform, null);
  assert.equal(pitchForAtlasZoom(1.9), 0);
});

test("native pinch follows scale from its first frame through inertia and back to the globe", () => {
  const { native, map, emit, frame } = mapFixture();
  let gestures = 0;
  const detach = attachAtlasPinchZoom(map, () => false, () => { gestures++; });
  emit("touchstart", 1);
  emit("zoomstart", 1);
  assert.equal(gestures, 0);
  assert.equal(native.transform, null, "single contact leaves the camera to native panning");
  emit("touchstart", 2);
  native.zooming = true;
  // MapLibre commits the first touchmove before it notifies zoomstart.
  assert.equal(frame(8), pitchForAtlasZoom(8));
  emit("zoomstart", 2);
  assert.equal(gestures, 1);
  for (const zoom of [11.8, 15.2, 16.5]) assert.equal(frame(zoom), pitchForAtlasZoom(zoom));
  emit("touchend", 0);
  native.zooming = false;
  assert.equal(frame(17.2), 44, "the final inertial frame continues the same curve");
  emit("moveend");
  assert.equal(native.transform, null);

  emit("touchstart", 2);
  for (const zoom of [15.1, 11.8, 7, 1.9]) assert.equal(frame(zoom), pitchForAtlasZoom(zoom));
  assert.equal(native.pitch, 0);
  emit("touchcancel", 0);
  assert.equal(native.transform, null);
  detach();
  emit("touchstart", 2);
  assert.equal(native.transform, null, "detaching removes the native registrations");
});

test("two-finger taps, pan, native manual tilt, flat view and reduced motion keep control of pitch", () => {
  const { native, map, emit, frame } = mapFixture();
  native.zoom = 10; native.pitch = 16;
  let flat = true, reduced = false;
  const detach = attachAtlasPinchZoom(map, () => flat || reduced, () => {});
  emit("touchstart", 2); emit("zoomstart", 2);
  assert.equal(native.transform, null);
  emit("touchend", 0);
  flat = false; reduced = true;
  emit("touchstart", 2); emit("zoomstart", 2);
  assert.equal(native.transform, null);
  emit("touchend", 0);
  reduced = false;
  emit("touchstart", 2);
  assert.deepEqual(native.transform!({ zoom: 10 }), {}, "same-scale pan and rotation pass through");
  emit("touchend", 1);
  assert.equal(native.transform, null, "a tap never sends moveend");
  emit("touchstart", 2);
  native.pitching = true;
  assert.equal(frame(10.1, 32), 32, "an explicit tilt wins even as the proposed zoom changes");
  rememberAtlasPitch(map, 32);
  native.pitching = false;
  emit("touchend", 0);
  emit("touchstart", 2); emit("zoomstart", 2);
  assert.equal(frame(17.2), 32);
  detach();
});

test("skyline keeps center and bearing, tilts at city scale, accepts input, and exits to overhead", () => {
  const { native, map, frame, emit } = mapFixture();
  toggleAtlasSkyline(map, false, false);
  const destination = native.commands.at(-1)!;
  assert.equal(destination.zoom, 15.9);
  assert.equal(destination.pitch, 78);
  assert.equal(Object.hasOwn(destination, "center"), false);
  assert.equal(Object.hasOwn(destination, "bearing"), false);
  assert.ok(destination.duration > 2300);
  assert.equal(frame(4), 0);
  assert.ok(frame(11.8) < 35);
  assert.ok(frame(14.5) > 45);
  assert.equal(frame(destination.zoom), 78);
  emit("moveend");
  assert.equal(isAtlasSkyline(map), true);
  beginAtlasWheelZoom(map, false, false);
  assert.equal(frame(15.9), 78, "touch and wheel share a continuous handover above the old 58 degree limit");
  assert.ok(frame(16.9) < 70, "nearer views lift the eye above buildings");
  emit("moveend");
  toggleAtlasSkyline(map, false, false);
  assert.equal(isAtlasSkyline(map), false);
  assert.equal(native.commands.at(-1)!.zoom, 16.9, "exit keeps the explored position and scale");
  assert.equal(native.commands.at(-1)!.pitch, 0);
  assert.equal(atlasZoomPitch(map, 17.2, false), 44);
});

test("skyline backs away before tilting and fits a nearby measured tower or short viewport", () => {
  const { native, map, frame } = mapFixture();
  const tower = { longitude: 105.0001, latitude: 29, height: 620, diameter: 80 };
  native.zoom = 18.5; native.pitch = 35;
  toggleAtlasSkyline(map, false, false, tower);
  const target = native.commands.at(-1)!;
  assert.ok(target.zoom < 14.5);
  assert.ok(frame((18.5 + target.zoom) / 2) < 48);
  assert.equal(frame(target.zoom), 78);
  const metresPerPixel = 40075016.69 * Math.cos(29 * Math.PI / 180) / (512 * 2 ** target.zoom);
  const f = 300 / Math.tan(36.87 * Math.PI / 360);
  const closestDepth = f * metresPerPixel - tower.diameter / 2 - tower.height * Math.cos(78 * Math.PI / 180);
  assert.ok(f * tower.height * Math.sin(78 * Math.PI / 180) / closestDepth <= 600 * 0.321);
  leaveAtlasSkyline(map);
  toggleAtlasSkyline(map, false, true, { ...tower, longitude: 115 });
  assert.equal(native.commands.at(-1)!.zoom, 15.9, "a selected office in another city cannot move this camera");
  assert.equal(native.commands.at(-1)!.duration, 0);
  leaveAtlasSkyline(map);
  native.viewport = { clientWidth: 320, clientHeight: 240 };
  toggleAtlasSkyline(map, false, true);
  assert.ok(native.commands.at(-1)!.zoom < 15.8);
  const before = native.commands.length;
  toggleAtlasSkyline(map, true, true);
  assert.equal(native.commands.length, before);
});

test("manual tilt and existing office or overview requests take over skyline without retaining its pitch", () => {
  const { native, map, frame } = mapFixture();
  rememberAtlasPitch(map, 27);
  let exits = 0;
  toggleAtlasSkyline(map, false, false, null, () => { exits++; });
  frame(9.5);
  const count = native.commands.length;
  interruptAtlasFlight(map);
  assert.equal(native.commands.length, count);
  assert.equal(native.transform, null);
  rememberAtlasPitch(map, 34);
  assert.equal(isAtlasSkyline(map), false);
  assert.equal(exits, 1, "a manual tilt also releases the button's pressed state");
  assert.equal(atlasZoomPitch(map, 16, false), 34);
  toggleAtlasSkyline(map, false, true);
  native.zoom = 15.9; native.pitch = 78;
  moveAtlasCamera(map, { center: [105, 29], zoom: 17.2, pitch: 49 }, false, false);
  assert.equal(isAtlasSkyline(map), false);
  assert.equal(frame(15.9), 78, "no first-frame jump when leaving the high-pitch camera");
  assert.equal(frame(17.2), 49, "the existing fit-whole-office pitch wins");
  toggleAtlasSkyline(map, false, false);
  leaveAtlasSkyline(map);
  assert.equal(isAtlasSkyline(map), false);
  assert.equal(native.transform, null);
});

test("skyline fits the landmark roof and both sides when a phone is looking beside its axis", () => {
  const { native, map } = mapFixture();
  const tower = LANDMARKS.find(site => site.name === "ShanghaiTower")!;
  const metresPerWorld = 40075016.69 * Math.cos(tower.latitude * Math.PI / 180);
  const lateral = 420;
  native.viewport = { clientWidth: 390, clientHeight: 640 };
  native.getCenter = () => ({ lng: tower.longitude - 360 * lateral / metresPerWorld, lat: tower.latitude });
  native.getBearing = () => 0;
  const measured = { longitude: tower.longitude + 0.0002, latitude: tower.latitude + 0.0002,
    height: 588, diameter: 17, landmarkSeed: landmarkMaterialSeed(tower) };
  toggleAtlasSkyline(map, false, true, measured);
  const side = native.commands.at(-1)!;
  assert.ok(!Object.hasOwn(side, "center") && !Object.hasOwn(side, "bearing"));
  const { clientHeight, clientWidth } = native.viewport;
  const focal = clientHeight / (2 * Math.tan(36.87 * Math.PI / 360));
  const distance = focal * metresPerWorld / (512 * 2 ** side.zoom);
  const pitch = side.pitch * Math.PI / 180;
  const radius = Math.hypot(...tower.size) / 2;
  for (const ahead of [-radius, radius]) {
    for (const elevation of [0, tower.height]) {
      const depth = distance + ahead * Math.sin(pitch) - elevation * Math.cos(pitch);
      assert.ok(focal * (lateral + radius) / depth <= clientWidth * 0.341);
      assert.ok(focal * Math.abs(ahead * Math.cos(pitch) + elevation * Math.sin(pitch)) / depth <= clientHeight * 0.321);
    }
  }
  leaveAtlasSkyline(map);
  native.getBearing = () => 90;
  toggleAtlasSkyline(map, false, true, measured);
  assert.ok(native.commands.at(-1)!.zoom > side.zoom, "looking down the street needs less horizontal room");

  leaveAtlasSkyline(map);
  native.getCenter = () => ({ lng: tower.longitude, lat: tower.latitude });
  native.viewport = { clientWidth: 360, clientHeight: 230 };
  toggleAtlasSkyline(map, false, true, measured);
  const short = native.commands.at(-1)!;
  assert.ok(short.zoom >= 13.5 && short.zoom < 14, "the short view still has extruded buildings");
  assert.equal(short.pitch, 78);
});

test("returning directly above the site never shortens a long zoom into a jump", () => {
  const { native, map, frame } = mapFixture();
  const center: [number, number] = [105, 29];
  native.zoom = 14.9;
  native.pitch = 58;
  moveAtlasCamera(map, { center, zoom: 1.9, pitch: 0, bearing: 0 }, false, false);
  const pose = native.commands.at(-1)!;
  const nominal = atlasFlightDuration(14.9, 1.9, center, center);
  expectFlightTime(pose, nominal);
  assert.ok(nominal >= 2100);
  assert.ok(frame(11.8) < 58);
  assert.equal(frame(1.9), 0);
  moveAtlasCamera(map, { center, zoom: 14.9, pitch: 58, bearing: 0 }, false, true);
  assert.equal(native.commands.at(-1)!.duration, 0);
});

test("a 1.6 s shader stall does not turn the return over downtown into a jump or a second route", async () => {
  const { map, native, ends } = mapFixture();
  native.zoom = 15.4;
  const from: [number, number] = [105, 29], center: [number, number] = [121.5, 31.23];
  moveAtlasCamera(map, { center, zoom: 1.9, bearing: 0, pitch: 0 }, false, false);
  const pose = native.commands[0]!, nominal = atlasFlightDuration(15.4, 1.9, from, center);
  const at = (ms: number) => pose.easing(ms / pose.duration);
  for (let ms = 0; ms < 800; ms += 16) at(ms);
  const before = at(800), after = at(2400);
  assert.ok(after > before && (after - before) * 13.5 < .65, "resume near the actual last visible pose");
  const stops = native.stops;
  const arrival = nominal + 1600 - 64;
  for (let ms = 2416; ms < arrival; ms += 16) assert.ok(at(ms) < 1);
  assert.equal(at(arrival), 1);
  assert.equal(native.stops, stops, "apply the very last native transform first");
  await Promise.resolve();
  assert.equal(ends.size, 0);
  assert.equal(native.stops, stops + 1);
  assert.equal(native.commands.length, 1);
  assert.equal(native.cancelPendingTileRequestsWhileZooming, false);
});

test("late completion cannot stop a new camera command and a suspended map respects the deadline", async () => {
  const { native, map, ends, emit } = mapFixture();
  const center: [number, number] = [105, 29];
  moveAtlasCamera(map, { center, zoom: 16 }, false, false);
  const first = native.commands[0]!;
  expectFlightTime(first, atlasFlightDuration(1.9, 16, center, center));
  moveAtlasCamera(map, { center, zoom: 12 }, false, false);
  const stops = native.stops;
  await Promise.resolve();
  assert.equal(native.stops, stops);
  assert.equal(ends.size, 1, "new flight is still active");
  const next = native.commands.at(-1)!;
  assert.ok(next.duration <= 5900);
  assert.equal(next.easing(1), 1);
  emit("moveend");
  await Promise.resolve();
  assert.equal(native.stops, stops, "native deadline already completed the flight");
  assert.equal(ends.size, 0);
  moveAtlasCamera(map, { center, zoom: 2.9 }, false, false);
  assert.equal(native.commands.at(-1)!.duration, atlasFlightDuration(1.9, 2.9, center, center));
});

test("only an active programmed flight defers transient slow-tile warnings", () => {
  const {map,native,emit} = mapFixture();
  native.zooming = true;
  assert.equal(approachingAtlasView(map),false);
  moveAtlasCamera(map, {center:[121.50,31.24], zoom:15.4},false,false);
  assert.equal(approachingAtlasView(map),true);
  native.zooming = false; // MapLibre finishes before dispatching the event.
  assert.equal(approachingAtlasView(map),false);
  emit("moveend");
  native.zooming = true;
  assert.equal(approachingAtlasView(map),false);
  moveAtlasCamera(map, {center:[114.05,22.54], zoom:15.2},false,true);
  assert.equal(approachingAtlasView(map),false);
});

test("a late city preview slows the descent within the stall budget and never freezes or restarts the trip", async () => {
  const center: [number, number] = [105, 29], end = 15.4;
  const nominal = atlasFlightDuration(1.9, end, center, center);
  for (const readyAt of [0, 2800, Infinity]) {
    const { map, native, frame, ends, emit } = mapFixture();
    let elapsed = 0, closed = 0;
    registerFlightTiles(map, () => Object.assign(() => { closed++; }, {
      pace: () => elapsed >= readyAt || native.zoom < 7 ? 1 : .06,
    }), new AbortController().signal);
    moveAtlasCamera(map, { center, zoom: end }, false, false);
    const pose = native.commands[0]!;
    assert.equal(pose.duration, nominal + 2500);
    while (elapsed < pose.duration) {
      elapsed = Math.min(pose.duration, elapsed + 16);
      const t = pose.easing(elapsed / pose.duration), z = 1.9 + (end - 1.9) * t;
      assert.ok(z > native.zoom && z - native.zoom < .14, "no stop, reversal or catch-up jump");
      if (readyAt > 0 && elapsed === 2800) assert.ok(z > 6 && z < 9, "stay over the detailed regional ground");
      frame(z);
      if (t >= 1) break;
    }
    assert.ok(elapsed >= nominal && elapsed <= nominal + 2500);
    if (!readyAt) assert.ok(elapsed < nominal + 16, "no extra time for a warm map");
    else assert.ok(elapsed > nominal + 750);
    if (elapsed === pose.duration) emit("moveend");
    await Promise.resolve();
    assert.equal(closed, 1);
    assert.equal(ends.size, 0);
    assert.equal(native.commands.length, 1);
  }
});
