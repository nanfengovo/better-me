import assert from "node:assert/strict";
import test from "node:test";
import type { MapBucket } from "@better-me/opportunities";
import { formatAtlasAddress, splitAtlasAddressDisplay } from "../src/components/atlas/address-format.ts";
import { atlasBucketData, atlasCoordinateStacks, prepareAtlasMapGeometry, createAtlasHover, createAtlasMapUpdates, isMappableOfficeBucket, mapBucketPrecisionLabel, mappableOfficeBuckets, positionMapPickMenu, rankAtlasBucketHits, settleScaleControlUpdates, writeFrameText } from "../src/components/atlas/prototypes/map-performance.ts";

const bucket = (id: string, jobCount = 1): MapBucket => ({ id, label: `Synthetic ${id}`, latitude: 31, longitude: 121, jobCount,
  jobIds: [`job-${id}`], locationIds: [`location-${id}`], pinCount: jobCount, categories: [{ ruleId: "synthetic", label: "Synthetic", color: "#123456", jobCount }], displayGrade: "address" } as MapBucket);

test("prepared geometry bypasses UI projection and unchanged geometry hashes do not re-index the map", async () => {
  const first = [bucket("one"), bucket("two")], geometry = await prepareAtlasMapGeometry(first);
  const uploads: ReturnType<typeof atlasBucketData>[] = [];
  const update = createAtlasMapUpdates(first, geometry.data, { buckets: data => uploads.push(data), bucketSelection: () => {}, regionSelection: () => {} }, geometry.signature);
  const equal = structuredClone(first);
  // Re-projecting on the renderer thread would read this coordinate and fail.
  Object.defineProperty(equal[0]!, "longitude", { get() { throw new Error("UI re-projected worker geometry"); } });
  update({ buckets: equal, geometry });
  assert.equal(uploads.length, 0);
  const changed = structuredClone(first); changed[0]!.longitude = 120;
  const next = await prepareAtlasMapGeometry(changed);
  assert.notEqual(next.signature, geometry.signature);
  update({ buckets: changed, geometry: next });
  assert.deepEqual(uploads, [next.data]);
  assert.equal(uploads[0], next.data);
});

test("15000 overlapping source addresses preserve every selection and distinct-job count", () => {
  const input = Array.from({ length: 15000 }, (_, index) => bucket(`overlap-${index}`));
  const [stack] = atlasCoordinateStacks(input);
  assert.equal(stack?.locationCount, 15000);
  assert.equal(stack?.jobCount, 15000);
  assert.equal(new Set(stack?.bucketIds).size, 15000);
  assert.deepEqual(input.map(value => [value.longitude, value.latitude]).every(value => value[0] === 121 && value[1] === 31), true);
});

test("120 camera or UI renders cause no unchanged source uploads or style writes; selection remains independent of point geometry", () => {
  const buckets = Array.from({ length: 2000 }, (_, i) => bucket(`point-${i}`, i + 1));
  const data = atlasBucketData(buckets), writes = { source: 0, bucket: [] as string[], region: [] as string[] };
  const update = createAtlasMapUpdates(buckets, data, { buckets: () => { writes.source++; }, bucketSelection: id => writes.bucket.push(id), regionSelection: id => writes.region.push(id) });
  for (let index = 0; index < 120; index++) update({ buckets });
  assert.deepEqual(writes, { source: 0, bucket: [], region: [] });
  update({ buckets, selectedBucketId: "point-100", selectedRegionId: "CN" });
  for (let index = 0; index < 120; index++) update({ buckets, selectedBucketId: "point-100", selectedRegionId: "CN" });
  assert.deepEqual(writes, { source: 0, bucket: ["point-100"], region: ["CN"] });
  update({ buckets });
  assert.deepEqual(writes, { source: 0, bucket: ["point-100", ""], region: ["CN", ""] });
  assert.equal(data.features.filter(feature => feature.properties.kind === "core").length, 2000);
  assert.equal(data.features.filter(feature => feature.properties.labelVisible).length, 6);
});

test("equal query projections do not re-index points, while changed salary colors, counts, addresses or locations reach the source", () => {
  const first = [bucket("city")], uploads: ReturnType<typeof atlasBucketData>[] = [];
  const update = createAtlasMapUpdates(first, atlasBucketData(first), { buckets: data => uploads.push(data), bucketSelection: () => {}, regionSelection: () => {} });
  for (let index = 0; index < 40; index++) update({ buckets: structuredClone(first) });
  assert.equal(uploads.length, 0);
  const changed = structuredClone(first); changed[0]!.longitude = 120.123456; changed[0]!.label = "Synthetic specific office"; changed[0]!.jobCount = 2; changed[0]!.categories[0]!.color = "#abcdef";
  update({ buckets: changed });
  assert.equal(uploads.length, 1); assert.deepEqual(uploads[0]!.features[0]!.geometry.coordinates, [120.123456, 31]);
  assert.equal(uploads[0]!.features[0]!.properties.color, "#abcdef"); assert.match(uploads[0]!.features[0]!.properties.label, /Synthetic specific office · 2/);
  update({ buckets: [] }); assert.equal(uploads.length, 2); assert.deepEqual(uploads[1]!.features, []);
});

test("GeoJSON excludes city references and invalid coordinates from office pins", () => {
  const reference = { ...bucket("reference"), positionBasis: "city-reference", displayGrade: "city", precision: "city", estimated: true } as MapBucket;
  const invalid = { ...bucket("invalid"), latitude: 91 };
  const data = atlasBucketData([reference, invalid]);
  assert.equal(data.features.length, 0, "city estimates are not drawn or hit-tested as office pins");
});

test("exactly co-located office addresses get one countable marker without changing their source coordinates", () => {
  const first = { ...bucket("first"), jobIds: ["job-a", "job-b"], jobCount: 2, pinCount: 1 };
  const second = { ...bucket("second"), jobIds: ["job-c"], jobCount: 1, pinCount: 1 };
  const data = atlasBucketData([first, second]);
  const stack = data.features.filter(feature => feature.properties.kind === "stack");
  assert.equal(stack.length, 1);
  assert.deepEqual(stack[0]!.geometry.coordinates, [121, 31]);
  assert.equal(stack[0]!.properties.stackLocationCount, 2);
  assert.equal(stack[0]!.properties.stackJobCount, 3);
  assert.equal(data.features.filter(feature => feature.properties.kind === "core").length, 2, "the source buckets stay intact for individual selection");
});

test("address browser options use the same source-backed precision gate as map pins", () => {
  const building = { ...bucket("building"), label: "上海市浦东新区科苑路 399 号", displayGrade: "building" as const };
  const street = { ...bucket("street"), label: "上海市静安区南京西路", displayGrade: "street" as const, jobCount: 3 };
  const city = { ...bucket("city"), label: "上海市", displayGrade: "city" as const, positionBasis: "city-reference" as const, estimated: true as const };
  const ungraded = { ...bucket("ungraded"), label: "上海（待核实）", displayGrade: undefined };
  assert.deepEqual(mappableOfficeBuckets([city, ungraded, street, building]).map((item) => item.id), ["street", "building"], "the browser exposes every mappable office bucket and no city estimate or ungraded point");
});

test("overlapping marker hit tests are deduplicated, distance-ranked, and keep honest location precision labels", () => {
  const near = bucket("near", 2), overlapping = { ...bucket("overlapping", 5), label: "Shanghai office" }, outside = bucket("outside", 9);
  const hits = [
    { properties: { bucketId: "overlapping" }, layer: { id: "bucket-labels" } },
    { properties: { bucketId: "near" } },
    { properties: { bucketId: "overlapping" } }, // category ring for the same location
    { properties: { bucketId: "outside" } },
    { properties: { bucketId: "unknown" } },
  ];
  const ranked = rankAtlasBucketHits(hits, [near, overlapping, outside], { x: 0, y: 0 }, item => ({
    x: item.id === "near" ? 3 : item.id === "overlapping" ? 80 : 30,
    y: 0,
  }));
  assert.deepEqual(ranked.map(item => item.id), ["overlapping", "near"], "a confirmed text hit remains selectable outside the marker radius and is offered first");
  assert.equal(mapBucketPrecisionLabel({ ...near, displayGrade: "building", coordinateMeaning: "building" }), "本机记录 · 楼宇坐标");
  assert.equal(mapBucketPrecisionLabel({ ...near, displayGrade: "building", coordinateMeaning: "entrance" }), "本机记录 · 入口坐标");
  assert.equal(mapBucketPrecisionLabel({ ...near, displayGrade: "building", coordinateMeaning: "site" }), "本机记录 · 园区位置");
  assert.equal(mapBucketPrecisionLabel({ ...near, displayGrade: "address" }), "地址级来源坐标");
  assert.equal(mapBucketPrecisionLabel({ ...near, displayGrade: "city" }), "城市级估算 · 非办公地址");
  assert.equal(mapBucketPrecisionLabel({ ...near, displayGrade: undefined }), "来源坐标 · 精度未标明");
  assert.equal(isMappableOfficeBucket({ ...near, displayGrade: "building" }), true);
  assert.equal(isMappableOfficeBucket({ ...near, displayGrade: "street" }), true);
  assert.equal(isMappableOfficeBucket({ ...near, displayGrade: "address" }), true);
  assert.equal(isMappableOfficeBucket({ ...near, displayGrade: "city" }), false);
  assert.equal(isMappableOfficeBucket({ ...near, displayGrade: "address", positionBasis: "city-reference" }), false);
  assert.equal(isMappableOfficeBucket({ ...near, displayGrade: undefined }), false, "ungraded coordinates are not presented as office addresses");
});

test("projected hit targets remain selectable without rendered features and never include city or ungraded points", () => {
  const office = { ...bucket("office"), label: "上海市浦东新区科苑路 399 号" };
  const nearby = { ...bucket("nearby"), longitude: 150 };
  const city = { ...bucket("city"), displayGrade: "city" as const };
  const ungraded = { ...bucket("ungraded"), displayGrade: undefined };
  const candidates = rankAtlasBucketHits([], [office, nearby, city, ungraded], { x: 121, y: 31 }, item => ({ x: item.longitude, y: item.latitude }));
  assert.deepEqual(candidates.map(item => item.id), ["office"], "the 44px projected target does not depend on MapLibre returning a feature");
  const labelCandidate = rankAtlasBucketHits([{ properties: { bucketId: "nearby" }, layer: { id: "bucket-detail-labels" } }], [office, nearby, city], { x: 0, y: 0 }, item => ({ x: item.longitude, y: item.latitude }));
  assert.deepEqual(labelCandidate.map(item => item.id), ["nearby"], "a visible detailed address label remains selectable outside its marker target");
});

test("overlap picker stays inside desktop, mobile, and compact map viewports", () => {
  assert.deepEqual(positionMapPickMenu({ x: 380, y: 120 }, { width: 420, height: 500 }), { left: 48, top: 104 });
  assert.deepEqual(positionMapPickMenu({ x: 40, y: 480 }, { width: 420, height: 500 }), { left: 52, top: 128 });
  assert.deepEqual(positionMapPickMenu({ x: 230, y: 190 }, { width: 260, height: 220 }), { left: 12, top: 12 });
});

test("100 high-frequency mouse moves trigger one hit test using the latest pointer and none during zoom/drag or disposal", () => {
  const callbacks = new Map<number, () => void>(), hits: number[] = []; let sequence = 0, moving = false;
  const hover = createAtlasHover<number>({ requestFrame: callback => { callbacks.set(++sequence, callback); return sequence; }, cancelFrame: id => { callbacks.delete(id); }, moving: () => moving, hit: value => hits.push(value) });
  const flush = () => { const current = [...callbacks.values()]; callbacks.clear(); current.forEach(callback => callback()); };
  for (let point = 0; point < 100; point++) hover.queue(point);
  assert.equal(callbacks.size, 1); flush(); assert.deepEqual(hits, [99]);
  moving = true;
  for (let point = 0; point < 100; point++) hover.queue(point);
  assert.equal(callbacks.size, 0); assert.deepEqual(hits, [99]);
  moving = false; hover.queue(101); moving = true; flush(); assert.deepEqual(hits, [99]);
  moving = false; hover.queue(102); hover.cancel(); flush(); assert.deepEqual(hits, [99]);
  hover.queue(103); flush(); assert.deepEqual(hits, [99, 103]);
});

test("formatAtlasAddress splits regional prefixes, street numbers and landmarks cleanly and atlasBucketData emits concise labels + featureIds", () => {
  const tencent = formatAtlasAddress("北京市海淀区西北旺东路10号院西区9号楼腾讯北京总部大楼");
  assert.deepEqual(tencent, {
    regionPrefix: "北京市海淀区",
    streetDetail: "西北旺东路10号院西区9号楼",
    landmark: "腾讯北京总部大楼",
    conciseLabel: "腾讯北京总部大楼",
    fullText: "北京市海淀区西北旺东路10号院西区9号楼腾讯北京总部大楼",
  });
  assert.deepEqual(splitAtlasAddressDisplay(tencent.fullText), {
    primary: "腾讯北京总部大楼",
    secondary: "北京市海淀区 · 西北旺东路10号院西区9号楼",
  });

  const streetOnly = formatAtlasAddress("上海市浦东新区科苑路 399 号");
  assert.equal(streetOnly.regionPrefix, "上海市浦东新区");
  assert.equal(streetOnly.streetDetail, "科苑路 399 号");
  assert.equal(streetOnly.landmark, "");
  assert.equal(streetOnly.conciseLabel, "科苑路 399 号");
  assert.deepEqual(splitAtlasAddressDisplay(streetOnly.fullText), {
    primary: "科苑路 399 号",
    secondary: "上海市浦东新区",
  });

  const alibaba = formatAtlasAddress("杭州西湖区文一西路969号阿里巴巴西溪园区");
  assert.equal(alibaba.regionPrefix, "杭州西湖区");
  assert.equal(alibaba.streetDetail, "文一西路969号");
  assert.equal(alibaba.landmark, "阿里巴巴西溪园区");
  assert.equal(alibaba.conciseLabel, "阿里巴巴西溪园区");

  // Park wing names must not be misparsed as municipal districts when no city/province precedes them.
  const parkWing = formatAtlasAddress("西区9号楼腾讯北京总部大楼");
  assert.equal(parkWing.regionPrefix, "");
  const secondPhaseWing = formatAtlasAddress("二期东区12号楼百度科技园");
  assert.equal(secondPhaseWing.regionPrefix, "");

  // Floor/unit noise alone is not treated as a building landmark.
  const floorNoise = formatAtlasAddress("北京市朝阳区建国路87号12层");
  assert.equal(floorNoise.landmark, "");
  assert.equal(floorNoise.conciseLabel, "建国路87号12层");

  const english = formatAtlasAddress("1600 Amphitheatre Parkway, Mountain View");
  assert.equal(english.regionPrefix, "");
  assert.equal(english.landmark, "");
  assert.ok(english.conciseLabel.length <= 28);

  const collection = atlasBucketData([
    {
      ...bucket("tx-hq", 12),
      label: "北京市海淀区西北旺东路10号院西区9号楼腾讯北京总部大楼",
      longitude: 116.28,
      latitude: 40.05,
      displayGrade: "building",
      categories: [{ ruleId: "backend", label: "Backend", color: "#38bdf8", jobCount: 5 }],
    },
    {
      ...bucket("tx-wing", 3),
      label: "北京市海淀区西北旺东路10号院4号楼云研发中心",
      longitude: 116.28,
      latitude: 40.05,
      displayGrade: "building",
    } as MapBucket,
  ]);

  const featureIds = collection.features.map(feature => feature.properties.featureId);
  assert.equal(new Set(featureIds).size, featureIds.length);
  const core = collection.features.find(feature => feature.properties.featureId === "core:tx-hq");
  assert.ok(core);
  assert.equal(core.properties.fullLabel, "腾讯北京总部大楼 · 12");
  assert.equal(core.properties.label, "北京市海淀区西北旺东路10号院西区9号楼腾讯北京总部大楼 · 12 · 办公楼级来源坐标");
  assert.ok(collection.features.some(feature => feature.properties.featureId === "category:tx-hq:0"));
  assert.ok(collection.features.some(feature => feature.properties.featureId === "stack:116.28,40.05"));
});

test("per-frame HUD text reuses the existing Text node so ancestor :has() rules are not re-evaluated", async () => {
  const { Window } = await import("happy-dom");
  const dom = new Window();
  try {
    const label = dom.document.createElement("span") as unknown as HTMLElement;
    writeFrameText(label, "z1.6");
    const textNode = label.firstChild;
    assert.equal(label.textContent, "z1.6");
    const inserted: string[] = [];
    const observer = new dom.MutationObserver(records => { for (const record of records) if (record.type === "childList") inserted.push(record.type); });
    observer.observe(label as never, { childList: true, characterData: true, subtree: true });
    for (let zoom = 1.7; zoom < 3; zoom += 0.1) writeFrameText(label, `z${zoom.toFixed(1)}`);
    await new Promise(resolve => setTimeout(resolve, 0));
    observer.disconnect();
    assert.equal(label.firstChild, textNode, "the original Text node is mutated in place");
    assert.equal(inserted.length, 0, "no child insertions/removals while the camera moves");
    assert.equal(label.textContent, "z2.9");
    writeFrameText(null, "ignored");
  } finally {
    await dom.happyDOM.abort();
  }
});

test("scale control redraws once the camera settles instead of on every move frame", () => {
  const listeners = new Map<string, Set<() => void>>();
  const map = {
    on: (type: string, fn: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); },
    off: (type: string, fn: () => void) => { listeners.get(type)?.delete(fn); },
  };
  let redraws = 0;
  const control = { _onMove: () => { redraws++; } };
  map.on("move", control._onMove);
  const dispose = settleScaleControlUpdates(map, control);
  for (let frame = 0; frame < 60; frame++) listeners.get("move")?.forEach(fn => fn());
  assert.equal(redraws, 0);
  listeners.get("moveend")?.forEach(fn => fn());
  assert.equal(redraws, 1);
  dispose();
  assert.equal(listeners.get("moveend")?.size ?? 0, 0);
  assert.doesNotThrow(() => settleScaleControlUpdates(map, {})());
});

test("the scale stays current during a long zoom while redraws are bounded", () => {
  const listeners = new Map<string, Set<() => void>>();
  let zoom = 2;
  const map = {
    getZoom: () => zoom,
    on: (type: string, fn: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); },
    off: (type: string, fn: () => void) => { listeners.get(type)?.delete(fn); },
  };
  const drawn: number[] = [];
  const dispose = settleScaleControlUpdates(map, { _onMove: () => drawn.push(zoom) });
  for (let i = 1; i <= 120; i++) {
    zoom = 2 + i / 20;
    listeners.get("zoom")?.forEach(fn => fn());
  }
  assert.ok(drawn.length > 0 && drawn.length <= 8, "do not show a continental scale through street zoom");
  assert.ok(Math.abs(drawn.at(-1)! - zoom) < 1);
  listeners.get("moveend")?.forEach(fn => fn());
  assert.equal(drawn.at(-1), zoom);
  dispose();
  assert.equal(listeners.get("zoom")?.size ?? 0, 0);
});
