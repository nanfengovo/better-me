import { haversineKm, type Wgs84Coordinate } from "./geo.js";
import type { CommuteLeg, CommuteRouteQuote, DepartureSlot } from "./commute-coords.js";

export type MetroStationNode = {
  id: string;
  city: string;
  district: string;
  name: string;
  latitude: number;
  longitude: number;
  lines: readonly string[];
};

const METRO_LINE_COLORS: Readonly<Record<string, string>> = {
  "1号线": "#E3002B",
  "2号线": "#82C341",
  "3号线": "#FCD600",
  "4号线": "#461D84",
  "5号线": "#944D9A",
  "6号线": "#D40068",
  "7号线": "#ED6F00",
  "8号线": "#0094D8",
  "9号线": "#87CAED",
  "10号线": "#C6AFD4",
  "11号线": "#871C2B",
  "12号线": "#007A60",
  "13号线": "#E999C0",
  "14号线": "#626020",
  "15号线": "#BCA886",
  "16号线": "#98D1C0",
  "17号线": "#BC796F",
  "18号线": "#C4984F",
  "19号线": "#F5A623",
  "昌平线": "#D986BA",
  "亦庄线": "#E40077",
};

export function resolveMetroLineColor(lineName: string): string {
  return METRO_LINE_COLORS[lineName] ?? "#0EA5E9";
}

/** Curated WGS-84 metro interchange and tech-park stations for instant offline L1 routing and sweet-spot search. */
export const DOMESTIC_METRO_STATIONS: readonly MetroStationNode[] = [
  // 上海 Shanghai
  { id: "sh-hongqiao-hub", city: "上海", district: "闵行区", name: "虹桥火车站", latitude: 31.1941, longitude: 121.3189, lines: ["2号线", "10号线", "17号线"] },
  { id: "sh-zhongshan-park", city: "上海", district: "长宁区", name: "中山公园", latitude: 31.2185, longitude: 121.4158, lines: ["2号线", "3号线", "4号线"] },
  { id: "sh-loushanguan", city: "上海", district: "长宁区", name: "娄山关路", latitude: 31.2112, longitude: 121.4041, lines: ["2号线", "15号线"] },
  { id: "sh-jingansi", city: "上海", district: "静安区", name: "静安寺", latitude: 31.2236, longitude: 121.4465, lines: ["2号线", "7号线", "14号线"] },
  { id: "sh-peoples-sq", city: "上海", district: "黄浦区", name: "人民广场", latitude: 31.2328, longitude: 121.4752, lines: ["1号线", "2号线", "8号线"] },
  { id: "sh-lujiazui", city: "上海", district: "浦东新区", name: "陆家嘴", latitude: 31.2382, longitude: 121.5015, lines: ["2号线", "14号线"] },
  { id: "sh-century-ave", city: "上海", district: "浦东新区", name: "世纪大道", latitude: 31.2289, longitude: 121.5272, lines: ["2号线", "4号线", "6号线", "9号线"] },
  { id: "sh-longyang", city: "上海", district: "浦东新区", name: "龙阳路", latitude: 31.2036, longitude: 121.5579, lines: ["2号线", "7号线", "16号线", "18号线"] },
  { id: "sh-zhangjiang", city: "上海", district: "浦东新区", name: "张江高科", latitude: 31.2018, longitude: 121.5877, lines: ["2号线"] },
  { id: "sh-jinke", city: "上海", district: "浦东新区", name: "金科路", latitude: 31.2044, longitude: 121.6022, lines: ["2号线"] },
  { id: "sh-tangzhen", city: "上海", district: "浦东新区", name: "唐镇", latitude: 31.2003, longitude: 121.6562, lines: ["2号线"] },
  { id: "sh-zhongke-rd", city: "上海", district: "浦东新区", name: "中科路", latitude: 31.1695, longitude: 121.6001, lines: ["13号线"] },
  { id: "sh-luoshan-rd", city: "上海", district: "浦东新区", name: "罗山路", latitude: 31.1533, longitude: 121.5928, lines: ["11号线", "16号线"] },
  { id: "sh-sanlin", city: "上海", district: "浦东新区", name: "东方体育中心", latitude: 31.1536, longitude: 121.4803, lines: ["6号线", "8号线", "11号线"] },
  { id: "sh-xujiahui", city: "上海", district: "徐汇区", name: "徐家汇", latitude: 31.1948, longitude: 121.4368, lines: ["1号线", "9号线", "11号线"] },
  { id: "sh-yishan-rd", city: "上海", district: "徐汇区", name: "宜山路", latitude: 31.1867, longitude: 121.4272, lines: ["3号线", "4号线", "9号线"] },
  { id: "sh-guilin-rd", city: "上海", district: "徐汇区", name: "桂林路", latitude: 31.1752, longitude: 121.4182, lines: ["9号线", "15号线"] },
  { id: "sh-caohejing", city: "上海", district: "徐汇区", name: "漕河泾开发区", latitude: 31.1704, longitude: 121.3976, lines: ["9号线"] },
  { id: "sh-hechuan-rd", city: "上海", district: "闵行区", name: "合川路", latitude: 31.1674, longitude: 121.3847, lines: ["9号线"] },
  { id: "sh-qibao", city: "上海", district: "闵行区", name: "七宝", latitude: 31.1552, longitude: 121.3495, lines: ["9号线"] },
  { id: "sh-caobao-rd", city: "上海", district: "徐汇区", name: "漕宝路", latitude: 31.1684, longitude: 121.4335, lines: ["1号线", "12号线"] },
  { id: "sh-lianhua-rd", city: "上海", district: "闵行区", name: "莲花路", latitude: 31.1309, longitude: 121.4029, lines: ["1号线"] },
  { id: "sh-xinzhuang", city: "上海", district: "闵行区", name: "莘庄", latitude: 31.1112, longitude: 121.3852, lines: ["1号线", "5号线"] },
  { id: "sh-zizhu", city: "上海", district: "闵行区", name: "紫竹高新区", latitude: 31.0226, longitude: 121.4561, lines: ["15号线"] },
  { id: "sh-jiangchuan", city: "上海", district: "闵行区", name: "江川路", latitude: 31.0079, longitude: 121.4193, lines: ["5号线"] },
  { id: "sh-wujiaochang", city: "上海", district: "杨浦区", name: "五角场", latitude: 31.2983, longitude: 121.5146, lines: ["10号线"] },
  { id: "sh-siping-rd", city: "上海", district: "杨浦区", name: "四平路", latitude: 31.2747, longitude: 121.5015, lines: ["8号线", "10号线"] },
  { id: "sh-hanzhong-rd", city: "上海", district: "静安区", name: "汉中路", latitude: 31.2415, longitude: 121.4586, lines: ["1号线", "12号线", "13号线"] },
  { id: "sh-changshu-rd", city: "上海", district: "徐汇区", name: "常熟路", latitude: 31.2135, longitude: 121.4496, lines: ["1号线", "7号线"] },
  { id: "sh-dapu-bridge", city: "上海", district: "黄浦区", name: "打浦桥", latitude: 31.2063, longitude: 121.4694, lines: ["9号线"] },
  // 北京 Beijing
  { id: "bj-xierqi", city: "北京", district: "海淀区", name: "西二旗", latitude: 40.0531, longitude: 116.3061, lines: ["13号线", "昌平线"] },
  { id: "bj-zhichunlu", city: "北京", district: "海淀区", name: "知春路", latitude: 39.9765, longitude: 116.3401, lines: ["10号线", "13号线"] },
  { id: "bj-zhongguancun", city: "北京", district: "海淀区", name: "中关村", latitude: 39.9839, longitude: 116.3165, lines: ["4号线"] },
  { id: "bj-haidian-hz", city: "北京", district: "海淀区", name: "海淀黄庄", latitude: 39.9759, longitude: 116.3176, lines: ["4号线", "10号线"] },
  { id: "bj-xizhimen", city: "北京", district: "西城区", name: "西直门", latitude: 39.9405, longitude: 116.3554, lines: ["2号线", "4号线", "13号线"] },
  { id: "bj-wangjing", city: "北京", district: "朝阳区", name: "望京", latitude: 39.9985, longitude: 116.4694, lines: ["14号线", "15号线"] },
  { id: "bj-shaoyaoju", city: "北京", district: "朝阳区", name: "芍药居", latitude: 39.9778, longitude: 116.4361, lines: ["10号线", "13号线"] },
  { id: "bj-guomao", city: "北京", district: "朝阳区", name: "国贸", latitude: 39.9091, longitude: 116.4618, lines: ["1号线", "10号线"] },
  { id: "bj-songjiazhuang", city: "北京", district: "丰台区", name: "宋家庄", latitude: 39.8458, longitude: 116.4284, lines: ["5号线", "10号线", "亦庄线"] },
  { id: "bj-rongjing", city: "北京", district: "大兴区", name: "荣京东街", latitude: 39.7932, longitude: 116.5133, lines: ["亦庄线"] },
  // 深圳 Shenzhen
  { id: "sz-gaoxinyuan", city: "深圳", district: "南山区", name: "高新园", latitude: 22.5403, longitude: 113.9538, lines: ["1号线"] },
  { id: "sz-shenda", city: "深圳", district: "南山区", name: "深大", latitude: 22.5386, longitude: 113.9438, lines: ["1号线", "13号线"] },
  { id: "sz-yuehaimen", city: "深圳", district: "南山区", name: "粤海门", latitude: 22.5295, longitude: 113.9412, lines: ["9号线", "13号线"] },
  { id: "sz-qianhaiwan", city: "深圳", district: "南山区", name: "前海湾", latitude: 22.5369, longitude: 113.8981, lines: ["1号线", "5号线", "11号线"] },
  { id: "sz-liuxiandong", city: "深圳", district: "南山区", name: "留仙洞", latitude: 22.5809, longitude: 113.9431, lines: ["5号线", "13号线"] },
  { id: "sz-chegongmiao", city: "深圳", district: "福田区", name: "车公庙", latitude: 22.5362, longitude: 114.0281, lines: ["1号线", "7号线", "9号线", "11号线"] },
  { id: "sz-futian", city: "深圳", district: "福田区", name: "福田", latitude: 22.5398, longitude: 114.0544, lines: ["2号线", "3号线", "11号线"] },
  { id: "sz-shenzhen-north", city: "深圳", district: "龙华区", name: "深圳北站", latitude: 22.6097, longitude: 114.0292, lines: ["4号线", "5号线", "6号线"] },
  { id: "sz-wuhe", city: "深圳", district: "龙岗区", name: "五和", latitude: 22.6263, longitude: 114.0611, lines: ["5号线", "10号线"] },
  { id: "sz-bantian-north", city: "深圳", district: "龙岗区", name: "贝尔路", latitude: 22.6378, longitude: 114.0672, lines: ["10号线"] },
  // 杭州 Hangzhou
  { id: "hz-chuangjing", city: "杭州", district: "余杭区", name: "创景路", latitude: 30.2814, longitude: 120.0056, lines: ["5号线", "19号线"] },
  { id: "hz-lüting", city: "杭州", district: "余杭区", name: "绿汀路", latitude: 30.2738, longitude: 119.9815, lines: ["3号线", "5号线", "16号线"] },
  { id: "hz-xixi", city: "杭州", district: "西湖区", name: "蒋村", latitude: 30.2874, longitude: 120.0628, lines: ["5号线"] },
  { id: "hz-xueyuan-rd", city: "杭州", district: "西湖区", name: "学院路", latitude: 30.2798, longitude: 120.1235, lines: ["2号线", "10号线"] },
  { id: "hz-wulin", city: "杭州", district: "拱墅区", name: "武林广场", latitude: 30.2719, longitude: 120.1633, lines: ["1号线", "3号线"] },
  { id: "hz-qianjiang", city: "杭州", district: "上城区", name: "市民中心", latitude: 30.2467, longitude: 120.2102, lines: ["4号线", "7号线"] },
  { id: "hz-jiangling", city: "杭州", district: "滨江区", name: "江陵路", latitude: 30.2096, longitude: 120.2175, lines: ["1号线", "6号线"] },
  { id: "hz-changhe", city: "杭州", district: "滨江区", name: "长河", latitude: 30.1948, longitude: 120.1946, lines: ["5号线", "6号线"] },
  // 广州 Guangzhou
  { id: "gz-tiyuxi", city: "广州", district: "天河区", name: "体育西路", latitude: 23.1312, longitude: 113.3215, lines: ["1号线", "3号线"] },
  { id: "gz-zhujiang", city: "广州", district: "天河区", name: "珠江新城", latitude: 23.1193, longitude: 113.3212, lines: ["3号线", "5号线"] },
  { id: "gz-pazhou", city: "广州", district: "海珠区", name: "琶洲", latitude: 23.0984, longitude: 113.3672, lines: ["8号线", "11号线"] },
  { id: "gz-wanshengwei", city: "广州", district: "海珠区", name: "万胜围", latitude: 23.0977, longitude: 113.3851, lines: ["4号线", "8号线"] },
  { id: "gz-kecun", city: "广州", district: "海珠区", name: "客村", latitude: 23.0964, longitude: 113.3204, lines: ["3号线", "8号线"] },
  { id: "gz-yuancun", city: "广州", district: "天河区", name: "员村", latitude: 23.1157, longitude: 113.3635, lines: ["5号线", "11号线"] },
  // 成都 Chengdu
  { id: "cd-tianfu-3", city: "成都", district: "武侯区", name: "天府三街", latitude: 30.5469, longitude: 104.0684, lines: ["1号线"] },
  { id: "cd-fuhuayuan", city: "成都", district: "武侯区", name: "孵化园", latitude: 30.5692, longitude: 104.0672, lines: ["1号线", "9号线", "18号线"] },
  { id: "cd-jinrongcheng", city: "成都", district: "武侯区", name: "金融城", latitude: 30.5789, longitude: 104.0669, lines: ["1号线"] },
  { id: "cd-south-railway", city: "成都", district: "武侯区", name: "火车南站", latitude: 30.6061, longitude: 104.0665, lines: ["1号线", "7号线", "18号线"] },
  { id: "cd-tianfu-sq", city: "成都", district: "青羊区", name: "天府广场", latitude: 30.6574, longitude: 104.0658, lines: ["1号线", "2号线"] },
  // 苏州 / 南京 / 武汉
  { id: "su-dongfang", city: "苏州", district: "工业园区", name: "东方之门", latitude: 31.3186, longitude: 120.6761, lines: ["1号线", "3号线"] },
  { id: "su-yueliangwan", city: "苏州", district: "工业园区", name: "月亮湾", latitude: 31.2685, longitude: 120.7339, lines: ["2号线"] },
  { id: "nj-ruanjiandadao", city: "南京", district: "雨花台区", name: "软件大道", latitude: 31.9765, longitude: 118.7745, lines: ["1号线"] },
  { id: "nj-xinjiekou", city: "南京", district: "秦淮区", name: "新街口", latitude: 32.0418, longitude: 118.7841, lines: ["1号线", "2号线"] },
  { id: "wh-guanggu", city: "武汉", district: "洪山区", name: "光谷广场", latitude: 30.5058, longitude: 114.3976, lines: ["2号线", "11号线"] },
  { id: "wh-jinronggang", city: "武汉", district: "江夏区", name: "金融港北", latitude: 30.4557, longitude: 114.4258, lines: ["2号线"] },
];

export type MetroEdge = {
  toIndex: number;
  line: string;
  minutes: number;
  distanceMeters: number;
};

let cachedMetroAdjacency: ReadonlyArray<readonly MetroEdge[]> | null = null;

export function buildMetroAdjacency(): ReadonlyArray<readonly MetroEdge[]> {
  if (cachedMetroAdjacency) return cachedMetroAdjacency;
  const edges: MetroEdge[][] = DOMESTIC_METRO_STATIONS.map(() => []);
  const byCityAndLine = new Map<string, number[]>();
  DOMESTIC_METRO_STATIONS.forEach((station, idx) => {
    for (const line of station.lines) {
      const key = `${station.city}::${line}`;
      const list = byCityAndLine.get(key) ?? [];
      list.push(idx);
      byCityAndLine.set(key, list);
    }
  });
  for (const [key, indices] of byCityAndLine) {
    if (indices.length < 2) continue;
    const line = key.split("::")[1]!;
    const remaining = new Set(indices);
    let current = indices.reduce((best, idx) => {
      const a = DOMESTIC_METRO_STATIONS[best]!;
      const b = DOMESTIC_METRO_STATIONS[idx]!;
      return b.longitude + b.latitude < a.longitude + a.latitude ? idx : best;
    }, indices[0]!);
    remaining.delete(current);
    while (remaining.size > 0) {
      let nearest = -1;
      let nearestKm = Infinity;
      const curNode = DOMESTIC_METRO_STATIONS[current]!;
      for (const candidate of remaining) {
        const candNode = DOMESTIC_METRO_STATIONS[candidate]!;
        const km = haversineKm(
          { latitude: curNode.latitude, longitude: curNode.longitude, coordinateSystem: "WGS84" },
          { latitude: candNode.latitude, longitude: candNode.longitude, coordinateSystem: "WGS84" },
        ) ?? Infinity;
        if (km < nearestKm) {
          nearestKm = km;
          nearest = candidate;
        }
      }
      if (nearest < 0 || !Number.isFinite(nearestKm)) break;
      remaining.delete(nearest);
      const trackMeters = Math.round(nearestKm * 1.15 * 1000);
      const rideMinutes = Math.max(2, nearestKm * 1.15 * (60 / 36) + 0.8);
      edges[current]!.push({ toIndex: nearest, line, minutes: rideMinutes, distanceMeters: trackMeters });
      edges[nearest]!.push({ toIndex: current, line, minutes: rideMinutes, distanceMeters: trackMeters });
      current = nearest;
    }
  }
  cachedMetroAdjacency = edges;
  return edges;
}

export function findNearbyMetroStations(
  coord: Wgs84Coordinate,
  maxRadiusKm = 2.6,
): Array<{ index: number; station: MetroStationNode; walkKm: number; walkMeters: number; walkMinutes: number }> {
  const hits: Array<{ index: number; station: MetroStationNode; walkKm: number; walkMeters: number; walkMinutes: number }> = [];
  for (let idx = 0; idx < DOMESTIC_METRO_STATIONS.length; idx++) {
    const station = DOMESTIC_METRO_STATIONS[idx]!;
    if (Math.abs(station.latitude - coord.latitude) > 0.04 || Math.abs(station.longitude - coord.longitude) > 0.04) {
      continue;
    }
    const straightKm = haversineKm(coord, {
      latitude: station.latitude,
      longitude: station.longitude,
      coordinateSystem: "WGS84",
    });
    if (straightKm === undefined || straightKm > maxRadiusKm) continue;
    const walkMeters = Math.round(straightKm * 1.26 * 1000);
    const walkMinutes = walkMeters / 78;
    hits.push({ index: idx, station, walkKm: straightKm, walkMeters, walkMinutes });
  }
  hits.sort((a, b) => a.walkKm - b.walkKm);
  return hits.slice(0, 3);
}

export function solveOfflineMetroPath(
  origin: Wgs84Coordinate,
  destination: Wgs84Coordinate,
  departureSlot: DepartureSlot,
): Omit<CommuteRouteQuote, "destinationId" | "precision" | "observedAt"> | null {
  const startStations = findNearbyMetroStations(origin, 2.5);
  const endStations = findNearbyMetroStations(destination, 2.5);
  if (!startStations.length || !endStations.length) return null;
  const city = startStations[0]!.station.city;
  const sameCityEnds = endStations.filter((entry) => entry.station.city === city);
  if (!sameCityEnds.length) return null;

  const adjacency = buildMetroAdjacency();
  const waitPenalty = departureSlot === "morning-peak" || departureSlot === "evening-peak" ? 3.5 : 5.0;
  const transferPenalty = departureSlot === "morning-peak" ? 5.5 : 4.5;

  type StateKey = string;
  const dist = new Map<StateKey, number>();
  const prev = new Map<StateKey, { prevKey: StateKey | null; nodeIdx: number; line: string; edgeMeters: number; edgeMinutes: number }>();
  const queue: Array<{ key: StateKey; nodeIdx: number; line: string; cost: number }> = [];

  for (const s of startStations) {
    if (s.station.city !== city) continue;
    for (const line of s.station.lines) {
      const key = `${s.index}::${line}`;
      const initCost = s.walkMinutes + waitPenalty;
      if (initCost < (dist.get(key) ?? Infinity)) {
        dist.set(key, initCost);
        prev.set(key, { prevKey: null, nodeIdx: s.index, line, edgeMeters: 0, edgeMinutes: 0 });
        queue.push({ key, nodeIdx: s.index, line, cost: initCost });
      }
    }
  }

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost);
    const cur = queue.shift()!;
    if (cur.cost > (dist.get(cur.key) ?? Infinity) + 1e-6) continue;
    for (const edge of adjacency[cur.nodeIdx]!) {
      const switched = edge.line !== cur.line;
      const nextCost = cur.cost + edge.minutes + (switched ? transferPenalty : 0);
      const nextKey = `${edge.toIndex}::${edge.line}`;
      if (nextCost < (dist.get(nextKey) ?? Infinity)) {
        dist.set(nextKey, nextCost);
        prev.set(nextKey, {
          prevKey: cur.key,
          nodeIdx: edge.toIndex,
          line: edge.line,
          edgeMeters: edge.distanceMeters,
          edgeMinutes: edge.minutes,
        });
        queue.push({ key: nextKey, nodeIdx: edge.toIndex, line: edge.line, cost: nextCost });
      }
    }
  }

  let bestTotal = Infinity;
  let bestEndKey: StateKey | null = null;
  let bestEndStation: (typeof sameCityEnds)[number] | null = null;

  for (const e of sameCityEnds) {
    for (const line of e.station.lines) {
      const key = `${e.index}::${line}`;
      const railCost = dist.get(key);
      if (railCost === undefined) continue;
      const total = railCost + e.walkMinutes;
      if (total < bestTotal) {
        bestTotal = total;
        bestEndKey = key;
        bestEndStation = e;
      }
    }
  }

  if (!bestEndKey || !bestEndStation || !Number.isFinite(bestTotal)) return null;

  const chain: Array<{ nodeIdx: number; line: string; edgeMeters: number; edgeMinutes: number }> = [];
  let cursor: StateKey | null = bestEndKey;
  while (cursor) {
    const step = prev.get(cursor);
    if (!step) break;
    chain.push(step);
    cursor = step.prevKey;
  }
  chain.reverse();
  if (chain.length < 2) return null;

  const firstStation = DOMESTIC_METRO_STATIONS[chain[0]!.nodeIdx]!;
  const startHit = startStations.find((s) => s.index === chain[0]!.nodeIdx)!;
  const legs: CommuteLeg[] = [];
  const polyline: [number, number][] = [[origin.longitude, origin.latitude]];

  if (startHit.walkMeters >= 40) {
    legs.push({
      kind: "walk",
      label: `步行至 ${firstStation.name} 地铁站`,
      durationMinutes: Math.max(1, Math.round(startHit.walkMinutes)),
      distanceMeters: startHit.walkMeters,
      toStop: firstStation.name,
      coordinates: [
        [origin.longitude, origin.latitude],
        [firstStation.longitude, firstStation.latitude],
      ],
    });
  }
  polyline.push([firstStation.longitude, firstStation.latitude]);

  let segLine = chain[1]!.line;
  let segFromIdx = chain[0]!.nodeIdx;
  let segMinutes = 0;
  let segMeters = 0;
  let segStops = 0;
  let segCoords: [number, number][] = [[firstStation.longitude, firstStation.latitude]];
  let transfersCount = 0;

  for (let i = 1; i < chain.length; i++) {
    const item = chain[i]!;
    const st = DOMESTIC_METRO_STATIONS[item.nodeIdx]!;
    if (item.line !== segLine) {
      const fromSt = DOMESTIC_METRO_STATIONS[segFromIdx]!;
      const prevSt = DOMESTIC_METRO_STATIONS[chain[i - 1]!.nodeIdx]!;
      legs.push({
        kind: "metro",
        label: `${segLine}（${fromSt.name} → ${prevSt.name}）`,
        lineColor: resolveMetroLineColor(segLine),
        durationMinutes: Math.max(2, Math.round(segMinutes)),
        distanceMeters: segMeters,
        stopsCount: segStops,
        fromStop: fromSt.name,
        toStop: prevSt.name,
        coordinates: segCoords,
      });
      transfersCount++;
      segLine = item.line;
      segFromIdx = chain[i - 1]!.nodeIdx;
      segMinutes = item.edgeMinutes;
      segMeters = item.edgeMeters;
      segStops = 1;
      segCoords = [
        [prevSt.longitude, prevSt.latitude],
        [st.longitude, st.latitude],
      ];
    } else {
      segMinutes += item.edgeMinutes;
      segMeters += item.edgeMeters;
      segStops += 1;
      segCoords.push([st.longitude, st.latitude]);
    }
    polyline.push([st.longitude, st.latitude]);
  }

  const lastFromSt = DOMESTIC_METRO_STATIONS[segFromIdx]!;
  const lastToSt = bestEndStation.station;
  legs.push({
    kind: "metro",
    label: `${segLine}（${lastFromSt.name} → ${lastToSt.name}）`,
    lineColor: resolveMetroLineColor(segLine),
    durationMinutes: Math.max(2, Math.round(segMinutes)),
    distanceMeters: segMeters,
    stopsCount: segStops,
    fromStop: lastFromSt.name,
    toStop: lastToSt.name,
    coordinates: segCoords,
  });

  if (bestEndStation.walkMeters >= 40) {
    legs.push({
      kind: "walk",
      label: `从 ${lastToSt.name} 步行至办公点`,
      durationMinutes: Math.max(1, Math.round(bestEndStation.walkMinutes)),
      distanceMeters: bestEndStation.walkMeters,
      fromStop: lastToSt.name,
      coordinates: [
        [lastToSt.longitude, lastToSt.latitude],
        [destination.longitude, destination.latitude],
      ],
    });
  }
  polyline.push([destination.longitude, destination.latitude]);

  const railMeters = legs.filter((l) => l.kind === "metro").reduce((sum, l) => sum + l.distanceMeters, 0);
  const walkingMeters = startHit.walkMeters + bestEndStation.walkMeters;
  const totalMeters = railMeters + walkingMeters;
  const transitCostCny = railMeters <= 6000 ? 3 : railMeters <= 16_000 ? 4 : railMeters <= 26_000 ? 5 : railMeters <= 36_000 ? 6 : 7;

  return {
    mode: "transit",
    departureSlot,
    durationMinutes: Math.max(5, Math.round(bestTotal)),
    distanceMeters: totalMeters,
    transfersCount,
    walkingMeters,
    transitCostCny,
    confidence: "offline-metro",
    provider: "offline-metro",
    legs,
    polyline,
  };
}
