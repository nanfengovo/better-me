import { z } from "zod";
import { haversineKm, Wgs84CoordinateSchema, type Wgs84Coordinate } from "./geo.js";
import type { JobLocation } from "./schema.js";

const A_ELLIPSOID = 6378245.0;
const EE_ELLIPSOID = 0.006693421622965943;
const EARTH_RADIUS_METERS = 6_378_137;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function isMainlandChinaGcjBounds(longitude: number, latitude: number): boolean {
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= 72.004 &&
    longitude <= 137.8347 &&
    latitude >= 0.8293 &&
    latitude <= 55.8271
  );
}

function transformLatOffset(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLonOffset(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}

function computeGcjDelta(lon: number, lat: number): { dLon: number; dLat: number } {
  const dLatRaw = transformLatOffset(lon - 105.0, lat - 35.0);
  const dLonRaw = transformLonOffset(lon - 105.0, lat - 35.0);
  const radLat = lat * DEG_TO_RAD;
  let magic = Math.sin(radLat);
  magic = 1 - EE_ELLIPSOID * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const dLat = (dLatRaw * 180.0) / (((A_ELLIPSOID * (1 - EE_ELLIPSOID)) / (magic * sqrtMagic)) * Math.PI);
  const dLon = (dLonRaw * 180.0) / ((A_ELLIPSOID / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { dLon, dLat };
}

/** Converts WGS-84 coordinates into GCJ-02 for domestic providers such as Amap. */
export function wgs84ToGcj02(wgsLon: number, wgsLat: number): { longitude: number; latitude: number } {
  if (!isMainlandChinaGcjBounds(wgsLon, wgsLat)) {
    return { longitude: wgsLon, latitude: wgsLat };
  }
  const { dLon, dLat } = computeGcjDelta(wgsLon, wgsLat);
  return {
    longitude: Number((wgsLon + dLon).toFixed(7)),
    latitude: Number((wgsLat + dLat).toFixed(7)),
  };
}

/** Iterative sub-decimeter GCJ-02 to WGS-84 inverse transformation. */
export function gcj02ToWgs84Coord(gcjLon: number, gcjLat: number): { longitude: number; latitude: number } {
  if (!isMainlandChinaGcjBounds(gcjLon, gcjLat)) {
    return { longitude: gcjLon, latitude: gcjLat };
  }
  let wgsLon = gcjLon;
  let wgsLat = gcjLat;
  for (let index = 0; index < 3; index++) {
    const { dLon, dLat } = computeGcjDelta(wgsLon, wgsLat);
    wgsLon = gcjLon - dLon;
    wgsLat = gcjLat - dLat;
  }
  return {
    longitude: Number(wgsLon.toFixed(7)),
    latitude: Number(wgsLat.toFixed(7)),
  };
}

/** Quantizes private personal anchors to ~100m (0.001°) before caching or outbound routing. */
export function quantizeOriginGrid100m(coord: Wgs84Coordinate): {
  gridKey: string;
  snapped: Wgs84Coordinate;
} {
  const parsed = Wgs84CoordinateSchema.parse(coord);
  const lat = Number(parsed.latitude.toFixed(3));
  const lon = Number(parsed.longitude.toFixed(3));
  return {
    gridKey: `${lat.toFixed(3)},${lon.toFixed(3)}`,
    snapped: {
      latitude: lat,
      longitude: lon,
      coordinateSystem: "WGS84",
    },
  };
}

export const PersonalAnchorKindSchema = z.enum([
  "home",
  "rental-candidate",
  "partner-work",
  "custom",
]);
export type PersonalAnchorKind = z.infer<typeof PersonalAnchorKindSchema>;

export const PersonalAnchorSchema = z.object({
  id: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(80),
  kind: PersonalAnchorKindSchema,
  coordinates: Wgs84CoordinateSchema,
  city: z.string().trim().max(80).optional(),
  district: z.string().trim().max(80).optional(),
  streetAddress: z.string().trim().max(240).optional(),
  updatedAt: z.string().trim().min(1).max(64),
}).strict();
export type PersonalAnchor = z.infer<typeof PersonalAnchorSchema>;

export const CommuteModeSchema = z.enum(["transit", "cycling", "driving", "walking"]);
export type CommuteMode = z.infer<typeof CommuteModeSchema>;

export const DepartureSlotSchema = z.enum(["morning-peak", "daytime", "evening-peak"]);
export type DepartureSlot = z.infer<typeof DepartureSlotSchema>;

export const CommuteLegKindSchema = z.enum(["walk", "metro", "bus", "cycle", "drive"]);
export type CommuteLegKind = z.infer<typeof CommuteLegKindSchema>;

export const CommuteLegSchema = z.object({
  kind: CommuteLegKindSchema,
  label: z.string().trim().min(1).max(200),
  lineColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  durationMinutes: z.number().finite().nonnegative().max(1440),
  distanceMeters: z.number().finite().nonnegative().max(5_000_000),
  stopsCount: z.number().int().nonnegative().max(200).optional(),
  fromStop: z.string().trim().max(120).optional(),
  toStop: z.string().trim().max(120).optional(),
  coordinates: z.array(z.tuple([z.number().finite(), z.number().finite()])).max(2000),
}).strict();
export type CommuteLeg = z.infer<typeof CommuteLegSchema>;

export const CommuteConfidenceSchema = z.enum([
  "exact-route",
  "road-network",
  "offline-metro",
  "offline-circuity",
]);
export type CommuteConfidence = z.infer<typeof CommuteConfidenceSchema>;

export const CommuteProviderIdSchema = z.enum([
  "amap",
  "osrm",
  "offline-metro",
  "offline-circuity",
]);
export type CommuteProviderId = z.infer<typeof CommuteProviderIdSchema>;

export const CommuteRouteQuoteSchema = z.object({
  destinationId: z.string().trim().min(1).max(240),
  mode: CommuteModeSchema,
  departureSlot: DepartureSlotSchema,
  durationMinutes: z.number().finite().nonnegative().max(1440),
  distanceMeters: z.number().finite().nonnegative().max(20_000_000),
  transfersCount: z.number().int().nonnegative().max(20).optional(),
  walkingMeters: z.number().finite().nonnegative().max(500_000).optional(),
  transitCostCny: z.number().finite().nonnegative().max(5000).optional(),
  confidence: CommuteConfidenceSchema,
  provider: CommuteProviderIdSchema,
  precision: z.enum(["exact-office", "street-approx"]),
  legs: z.array(CommuteLegSchema).max(40),
  polyline: z.array(z.tuple([z.number().finite(), z.number().finite()])).max(4000),
  observedAt: z.string().trim().min(1).max(64),
}).strict();
export type CommuteRouteQuote = z.infer<typeof CommuteRouteQuoteSchema>;

export const CommuteDestinationInputSchema = z.object({
  id: z.string().trim().min(1).max(240),
  coordinates: Wgs84CoordinateSchema,
  precision: z.enum(["street", "address", "manual"]).default("address"),
  cityHint: z.string().trim().max(80).optional(),
}).strict();
export type CommuteDestinationInput = z.infer<typeof CommuteDestinationInputSchema>;

export const CommuteBatchRequestSchema = z.object({
  origin: Wgs84CoordinateSchema,
  originCityHint: z.string().trim().max(80).optional(),
  destinations: z.array(CommuteDestinationInputSchema).min(1).max(25),
  mode: CommuteModeSchema.default("transit"),
  departureSlot: DepartureSlotSchema.default("morning-peak"),
  forceRefresh: z.boolean().optional().default(false),
}).strict();
export type CommuteBatchRequest = z.infer<typeof CommuteBatchRequestSchema>;

export const CommuteBatchResponseSchema = z.object({
  ok: z.literal(true),
  originGridKey: z.string().min(1).max(64),
  mode: CommuteModeSchema,
  departureSlot: DepartureSlotSchema,
  amapAvailable: z.boolean(),
  amapInvalidKey: z.boolean().optional(),
  quotes: z.array(CommuteRouteQuoteSchema).max(25),
  warnings: z.array(z.string().max(400)).max(20),
}).strict();
export type CommuteBatchResponse = z.infer<typeof CommuteBatchResponseSchema>;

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

type MetroEdge = {
  toIndex: number;
  line: string;
  minutes: number;
  distanceMeters: number;
};

let cachedMetroAdjacency: ReadonlyArray<readonly MetroEdge[]> | null = null;

function buildMetroAdjacency(): ReadonlyArray<readonly MetroEdge[]> {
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
    // Connect each station on the same line to its nearest neighbor(s) along longitude/latitude progression
    const remaining = new Set(indices);
    // Pick westernmost or southernmost endpoint to order chain cleanly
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
      // Average urban metro commercial speed ~36 km/h (600 m/min) + dwell
      const rideMinutes = Math.max(2, nearestKm * 1.15 * (60 / 36) + 0.8);
      edges[current]!.push({ toIndex: nearest, line, minutes: rideMinutes, distanceMeters: trackMeters });
      edges[nearest]!.push({ toIndex: current, line, minutes: rideMinutes, distanceMeters: trackMeters });
      current = nearest;
    }
  }
  cachedMetroAdjacency = edges;
  return edges;
}

function findNearbyMetroStations(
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
    const walkMinutes = walkMeters / 78; // ~4.7 km/h pedestrian speed
    hits.push({ index: idx, station, walkKm: straightKm, walkMeters, walkMinutes });
  }
  hits.sort((a, b) => a.walkKm - b.walkKm);
  return hits.slice(0, 3);
}

function solveOfflineMetroPath(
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

  type StateKey = string; // `${nodeIdx}::${line}`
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

  // Group consecutive steps by metro line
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

export const MAX_DAILY_COMMUTE_STRAIGHT_KM = 150;

function clampDurationMinutes(value: number): number {
  return Math.max(1, Math.min(1440, Math.round(value)));
}

function clampLegDistanceMeters(value: number): number {
  return Math.max(0, Math.min(5_000_000, Math.round(value)));
}

function clampQuoteDistanceMeters(value: number): number {
  return Math.max(0, Math.min(20_000_000, Math.round(value)));
}

function clampWalkingMeters(value: number): number {
  return Math.max(0, Math.min(500_000, Math.round(value)));
}

function clampTransitCostCny(value: number): number {
  return Math.max(0, Math.min(5000, Math.round(value)));
}

export function estimateCoordinateCommuteL1(
  origin: Wgs84Coordinate,
  destination: Wgs84Coordinate,
  destinationId: string,
  mode: CommuteMode,
  options: {
    departureSlot?: DepartureSlot;
    precision?: "exact-office" | "street-approx";
    observedAt?: string;
  } = {},
): CommuteRouteQuote {
  const departureSlot = options.departureSlot ?? "morning-peak";
  const precision = options.precision ?? "exact-office";
  const observedAt = options.observedAt ?? new Date().toISOString();
  const straightKm = Math.max(0.05, haversineKm(origin, destination) ?? 0.05);

  if (mode === "transit") {
    if (straightKm <= 1.2) {
      const walkMeters = clampWalkingMeters(straightKm * 1.24 * 1000);
      const mins = clampDurationMinutes(Math.max(2, Math.round(walkMeters / 78)));
      return {
        destinationId,
        mode: "transit",
        departureSlot,
        durationMinutes: mins,
        distanceMeters: walkMeters,
        transfersCount: 0,
        walkingMeters: walkMeters,
        transitCostCny: 0,
        confidence: "offline-circuity",
        provider: "offline-circuity",
        precision,
        legs: [
          {
            kind: "walk",
            label: "近距离直达步行",
            durationMinutes: mins,
            distanceMeters: walkMeters,
            coordinates: [
              [origin.longitude, origin.latitude],
              [destination.longitude, destination.latitude],
            ],
          },
        ],
        polyline: [
          [origin.longitude, origin.latitude],
          [destination.longitude, destination.latitude],
        ],
        observedAt,
      };
    }
    const metroQuote = solveOfflineMetroPath(origin, destination, departureSlot);
    const roadTransitMinutes = clampDurationMinutes(Math.max(8, Math.round((straightKm * 1.38) / 21 * 60 + 11)));
    if (metroQuote && metroQuote.durationMinutes <= roadTransitMinutes + 12) {
      return {
        ...metroQuote,
        destinationId,
        durationMinutes: clampDurationMinutes(metroQuote.durationMinutes),
        distanceMeters: clampQuoteDistanceMeters(metroQuote.distanceMeters),
        ...(metroQuote.walkingMeters !== undefined ? { walkingMeters: clampWalkingMeters(metroQuote.walkingMeters) } : {}),
        ...(metroQuote.transitCostCny !== undefined ? { transitCostCny: clampTransitCostCny(metroQuote.transitCostCny) } : {}),
        legs: metroQuote.legs.map((leg) => ({
          ...leg,
          durationMinutes: clampDurationMinutes(leg.durationMinutes),
          distanceMeters: clampLegDistanceMeters(leg.distanceMeters),
        })),
        precision,
        observedAt,
      };
    }
    const rawBusMeters = Math.round(straightKm * 1.38 * 1000);
    const busMeters = clampQuoteDistanceMeters(rawBusMeters);
    const legBusMeters = clampLegDistanceMeters(rawBusMeters);
    const walkMeters = Math.min(900, Math.round(busMeters * 0.14));
    const transfersCount = straightKm > 14 ? 1 : 0;
    return {
      destinationId,
      mode: "transit",
      departureSlot,
      durationMinutes: roadTransitMinutes,
      distanceMeters: busMeters,
      transfersCount,
      walkingMeters: clampWalkingMeters(walkMeters),
      transitCostCny: clampTransitCostCny(straightKm > 12 ? 4 : 2),
      confidence: "offline-circuity",
      provider: "offline-circuity",
      precision,
      legs: [
        {
          kind: "bus",
          label: "地面公交 / 路网估算",
          lineColor: "#0284C7",
          durationMinutes: roadTransitMinutes,
          distanceMeters: legBusMeters,
          coordinates: [
            [origin.longitude, origin.latitude],
            [destination.longitude, destination.latitude],
          ],
        },
      ],
      polyline: [
        [origin.longitude, origin.latitude],
        [destination.longitude, destination.latitude],
      ],
      observedAt,
    };
  }

  if (mode === "cycling") {
    const rawMeters = Math.round(straightKm * 1.27 * 1000);
    const meters = clampQuoteDistanceMeters(rawMeters);
    const legMeters = clampLegDistanceMeters(rawMeters);
    // Urban e-bike / bicycle realistic average including traffic lights (~16.5 km/h)
    const mins = clampDurationMinutes(Math.max(3, Math.round((rawMeters / 1000 / 16.5) * 60 + 1.5)));
    return {
      destinationId,
      mode: "cycling",
      departureSlot,
      durationMinutes: mins,
      distanceMeters: meters,
      walkingMeters: 0,
      transitCostCny: 0,
      confidence: "offline-circuity",
      provider: "offline-circuity",
      precision,
      legs: [
        {
          kind: "cycle",
          label: "骑行 / 电瓶车路网估算",
          lineColor: "#10B981",
          durationMinutes: mins,
          distanceMeters: legMeters,
          coordinates: [
            [origin.longitude, origin.latitude],
            [destination.longitude, destination.latitude],
          ],
        },
      ],
      polyline: [
        [origin.longitude, origin.latitude],
        [destination.longitude, destination.latitude],
      ],
      observedAt,
    };
  }

  if (mode === "walking") {
    const rawMeters = Math.round(straightKm * 1.24 * 1000);
    const meters = clampQuoteDistanceMeters(rawMeters);
    const legMeters = clampLegDistanceMeters(rawMeters);
    const mins = clampDurationMinutes(Math.max(2, Math.round((rawMeters / 1000 / 4.7) * 60)));
    return {
      destinationId,
      mode: "walking",
      departureSlot,
      durationMinutes: mins,
      distanceMeters: meters,
      walkingMeters: clampWalkingMeters(rawMeters),
      transitCostCny: 0,
      confidence: "offline-circuity",
      provider: "offline-circuity",
      precision,
      legs: [
        {
          kind: "walk",
          label: "步行路网估算",
          lineColor: "#64748B",
          durationMinutes: mins,
          distanceMeters: legMeters,
          coordinates: [
            [origin.longitude, origin.latitude],
            [destination.longitude, destination.latitude],
          ],
        },
      ],
      polyline: [
        [origin.longitude, origin.latitude],
        [destination.longitude, destination.latitude],
      ],
      observedAt,
    };
  }

  // driving
  const rawMeters = Math.round(straightKm * 1.34 * 1000);
  const meters = clampQuoteDistanceMeters(rawMeters);
  const legMeters = clampLegDistanceMeters(rawMeters);
  const peakFactor = departureSlot === "daytime" ? 34 : straightKm > 18 ? 31 : 23;
  const mins = clampDurationMinutes(Math.max(5, Math.round((rawMeters / 1000 / peakFactor) * 60 + 4)));
  return {
    destinationId,
    mode: "driving",
    departureSlot,
    durationMinutes: mins,
    distanceMeters: meters,
    walkingMeters: 150,
    transitCostCny: clampTransitCostCny((rawMeters / 1000) * 0.85),
    confidence: "offline-circuity",
    provider: "offline-circuity",
    precision,
    legs: [
      {
        kind: "drive",
        label: departureSlot === "daytime" ? "平峰驾车估算" : "高峰期驾车估算（含寻位缓冲）",
        lineColor: "#6366F1",
        durationMinutes: mins,
        distanceMeters: legMeters,
        coordinates: [
          [origin.longitude, origin.latitude],
          [destination.longitude, destination.latitude],
        ],
      },
    ],
    polyline: [
      [origin.longitude, origin.latitude],
      [destination.longitude, destination.latitude],
    ],
    observedAt,
  };
}

export type JobLocationCommuteEvaluation =
  | { status: "remote"; label: string }
  | { status: "needs-office-lookup"; reason: string; cityEstimateKm?: number }
  | { status: "unavailable"; reason: string }
  | { status: "available"; locationId: string; quote: CommuteRouteQuote };

/** Strictly refuses to fabricate door-to-door commute times for city centroids or remote regions. */
export function evaluateLocationCommuteL1(
  origin: Wgs84Coordinate,
  location: JobLocation,
  mode: CommuteMode,
  options: { departureSlot?: DepartureSlot; observedAt?: string } = {},
): JobLocationCommuteEvaluation {
  if (!Wgs84CoordinateSchema.safeParse(origin).success) {
    return { status: "unavailable", reason: "未设置有效参照坐标" };
  }
  if (location.kind === "remote-region") {
    return { status: "remote", label: "远程居家 · 无需日常通勤" };
  }
  if (location.kind === "unknown") {
    return { status: "unavailable", reason: "地点类型待核实" };
  }
  const hasConfirmedOffice = Boolean(location.officeResolution);
  if (!location.coordinates || location.coordinates.coordinateSystem !== "WGS84") {
    return { status: "needs-office-lookup", reason: "尚未解析办公楼坐标，反查具体办公点后可计算通勤" };
  }
  if (location.precision === "city" && !hasConfirmedOffice) {
    const cityKm = haversineKm(origin, location.coordinates);
    return {
      status: "needs-office-lookup",
      reason: "当前仅为城市中心参考，不生成虚假通勤路线；反查具体办公楼后可算真实通勤",
      ...(cityKm !== undefined ? { cityEstimateKm: Number(cityKm.toFixed(1)) } : {}),
    };
  }
  if (location.precision === "country" || location.precision === "region" || location.precision === "unknown") {
    return { status: "unavailable", reason: "位置精度不足以计算通勤" };
  }
  const straightKm = haversineKm(origin, location.coordinates);
  if (straightKm !== undefined && straightKm > MAX_DAILY_COMMUTE_STRAIGHT_KM) {
    return { status: "unavailable", reason: "跨城距离超出日常通勤范围" };
  }
  const precision = location.precision === "street" && !hasConfirmedOffice ? "street-approx" : "exact-office";
  const quote = estimateCoordinateCommuteL1(origin, location.coordinates, location.id, mode, {
    departureSlot: options.departureSlot,
    precision,
    observedAt: options.observedAt,
  });
  return { status: "available", locationId: location.id, quote };
}

export type JobCommuteSummary =
  | { status: "remote"; label: string }
  | { status: "needs-office-lookup"; reason: string; cityEstimateKm?: number }
  | { status: "unavailable"; reason: string }
  | {
      status: "available";
      bestLocationId: string;
      quote: CommuteRouteQuote;
      weeklyOnsiteDays: number;
      weeklyCommuteMinutes: number;
    };

export function evaluateJobCommute(
  origin: Wgs84Coordinate,
  locations: readonly JobLocation[],
  mode: CommuteMode,
  options: {
    departureSlot?: DepartureSlot;
    l2QuotesByLocationId?: ReadonlyMap<string, CommuteRouteQuote>;
    weeklyOnsiteDays?: number;
    workMode?: "remote" | "hybrid" | "onsite" | "unknown";
    observedAt?: string;
  } = {},
): JobCommuteSummary {
  if (options.workMode === "remote" || (locations.length > 0 && locations.every((l) => l.kind === "remote-region"))) {
    return { status: "remote", label: "远程居家 · 无需日常通勤" };
  }
  const weeklyOnsiteDays = options.weeklyOnsiteDays ?? (options.workMode === "hybrid" ? 3 : 5);
  let bestQuote: CommuteRouteQuote | undefined;
  let bestLocationId: string | undefined;
  let needsLookupHint: { reason: string; cityEstimateKm?: number } | undefined;
  let unavailableReason: string | undefined;

  for (const location of locations) {
    const l2 = options.l2QuotesByLocationId?.get(location.id);
    if (l2 && l2.mode === mode) {
      if (
        !bestQuote ||
        l2.durationMinutes < bestQuote.durationMinutes ||
        (l2.durationMinutes === bestQuote.durationMinutes && location.id < (bestLocationId ?? ""))
      ) {
        bestQuote = l2;
        bestLocationId = location.id;
      }
      continue;
    }
    const evaluated = evaluateLocationCommuteL1(origin, location, mode, {
      departureSlot: options.departureSlot,
      observedAt: options.observedAt,
    });
    if (evaluated.status === "available") {
      if (
        !bestQuote ||
        evaluated.quote.durationMinutes < bestQuote.durationMinutes ||
        (evaluated.quote.durationMinutes === bestQuote.durationMinutes && evaluated.locationId < (bestLocationId ?? ""))
      ) {
        bestQuote = evaluated.quote;
        bestLocationId = evaluated.locationId;
      }
    } else if (evaluated.status === "needs-office-lookup" && !needsLookupHint) {
      needsLookupHint = { reason: evaluated.reason, cityEstimateKm: evaluated.cityEstimateKm };
    } else if (evaluated.status === "unavailable" && (!unavailableReason || evaluated.reason.includes("跨城"))) {
      unavailableReason = evaluated.reason;
    }
  }

  if (bestQuote && bestLocationId) {
    return {
      status: "available",
      bestLocationId,
      quote: bestQuote,
      weeklyOnsiteDays,
      weeklyCommuteMinutes: Math.round(bestQuote.durationMinutes * 2 * weeklyOnsiteDays),
    };
  }
  if (needsLookupHint) {
    return { status: "needs-office-lookup", ...needsLookupHint };
  }
  if (locations.some((l) => l.kind === "remote-region")) {
    return { status: "remote", label: "远程居家 · 无需日常通勤" };
  }
  return { status: "unavailable", reason: unavailableReason ?? "暂无可用办公点坐标" };
}

export type IsochroneBandFeature = {
  type: "Feature";
  properties: {
    minutes: number;
    mode: CommuteMode;
    label: string;
    fillColor: string;
    strokeColor: string;
    fillOpacity: number;
  };
  geometry: {
    type: "Polygon";
    coordinates: [number, number][][];
  };
};

export type IsochroneFeatureCollection = {
  type: "FeatureCollection";
  features: IsochroneBandFeature[];
};

const ISOCHRONE_PALETTE: Readonly<Record<number, { fill: string; stroke: string; opacity: number }>> = {
  15: { fill: "#10B981", stroke: "#059669", opacity: 0.20 },
  30: { fill: "#0EA5E9", stroke: "#0284C7", opacity: 0.15 },
  45: { fill: "#F59E0B", stroke: "#D97706", opacity: 0.11 },
  60: { fill: "#F43F5E", stroke: "#E11D48", opacity: 0.08 },
};

/**
 * Generates smooth nested isochrone contours around an anchor.
 * In transit mode, reachable metro corridors organically stretch the radial envelope along rail lines.
 */
export function buildCommuteIsochroneGeoJson(
  origin: Wgs84Coordinate,
  mode: CommuteMode,
  minuteBands: readonly number[] = [15, 30, 45, 60],
  departureSlot: DepartureSlot = "morning-peak",
  steps = 72,
): IsochroneFeatureCollection {
  if (!Wgs84CoordinateSchema.safeParse(origin).success) {
    return { type: "FeatureCollection", features: [] };
  }
  const sortedDesc = [...new Set(minuteBands.filter((m) => Number.isFinite(m) && m >= 5 && m <= 120))].sort(
    (a, b) => b - a,
  );
  const safeSteps = Math.max(36, Math.min(120, Math.floor(steps)));
  const latRad = origin.latitude * DEG_TO_RAD;
  const cosLat = Math.max(0.08, Math.cos(latRad));

  // Precompute reachable metro stations and remaining walk radius for transit corridor stretching
  const metroReach = new Map<number, { station: MetroStationNode; minCost: number }>();
  if (mode === "transit") {
    const startStations = findNearbyMetroStations(origin, 2.5);
    if (startStations.length > 0) {
      const city = startStations[0]!.station.city;
      const adjacency = buildMetroAdjacency();
      const waitPenalty = departureSlot === "daytime" ? 5.0 : 3.5;
      const transferPenalty = departureSlot === "morning-peak" ? 5.5 : 4.5;
      const dist = new Map<string, number>();
      const queue: Array<{ key: string; nodeIdx: number; line: string; cost: number }> = [];
      for (const s of startStations) {
        if (s.station.city !== city) continue;
        for (const line of s.station.lines) {
          const key = `${s.index}::${line}`;
          const cost = s.walkMinutes + waitPenalty;
          dist.set(key, cost);
          queue.push({ key, nodeIdx: s.index, line, cost });
        }
      }
      while (queue.length > 0) {
        queue.sort((a, b) => a.cost - b.cost);
        const cur = queue.shift()!;
        if (cur.cost > (dist.get(cur.key) ?? Infinity) + 1e-6) continue;
        const existing = metroReach.get(cur.nodeIdx);
        if (!existing || cur.cost < existing.minCost) {
          metroReach.set(cur.nodeIdx, { station: DOMESTIC_METRO_STATIONS[cur.nodeIdx]!, minCost: cur.cost });
        }
        for (const edge of adjacency[cur.nodeIdx]!) {
          const nextCost = cur.cost + edge.minutes + (edge.line !== cur.line ? transferPenalty : 0);
          if (nextCost > 90) continue;
          const nextKey = `${edge.toIndex}::${edge.line}`;
          if (nextCost < (dist.get(nextKey) ?? Infinity)) {
            dist.set(nextKey, nextCost);
            queue.push({ key: nextKey, nodeIdx: edge.toIndex, line: edge.line, cost: nextCost });
          }
        }
      }
    }
  }

  const baseRadiusMetersForMinutes = (minutes: number): number => {
    if (mode === "walking") return Math.max(250, ((minutes * 4.7) / 60 / 1.24) * 1000);
    if (mode === "cycling") return Math.max(400, ((Math.max(1, minutes - 1.5) * 16.5) / 60 / 1.27) * 1000);
    if (mode === "driving") {
      const speed = departureSlot === "daytime" ? 34 : 25;
      return Math.max(600, ((Math.max(2, minutes - 4) * speed) / 60 / 1.34) * 1000);
    }
    // transit base (bus / walk without metro)
    if (minutes <= 15) return Math.max(500, ((minutes * 4.7) / 60 / 1.24) * 1000);
    return Math.max(900, (((minutes - 9) * 21) / 60 / 1.38) * 1000);
  };

  const features: IsochroneBandFeature[] = [];
  for (const minutes of sortedDesc) {
    const baseR = baseRadiusMetersForMinutes(minutes);
    const radii = new Float64Array(safeSteps).fill(baseR);

    if (mode === "transit" && metroReach.size > 0) {
      for (const { station, minCost } of metroReach.values()) {
        const remainingWalkMin = minutes - minCost;
        if (remainingWalkMin <= 1) continue;
        const walkRadiusM = Math.min(2800, (remainingWalkMin * 78) / 1.26);
        const dxM = (station.longitude - origin.longitude) * DEG_TO_RAD * EARTH_RADIUS_METERS * cosLat;
        const dyM = (station.latitude - origin.latitude) * DEG_TO_RAD * EARTH_RADIUS_METERS;
        const distM = Math.hypot(dxM, dyM);
        if (distM < 200) {
          for (let i = 0; i < safeSteps; i++) radii[i] = Math.max(radii[i]!, walkRadiusM);
          continue;
        }
        const stationAngle = Math.atan2(dyM, dxM);
        const angularSpread = Math.min(Math.PI / 2.2, Math.max(0.24, Math.atan2(walkRadiusM * 1.35, distM)));
        for (let i = 0; i < safeSteps; i++) {
          const theta = (i / safeSteps) * Math.PI * 2 - Math.PI;
          let diff = Math.abs(theta - stationAngle);
          if (diff > Math.PI) diff = Math.PI * 2 - diff;
          if (diff <= angularSpread) {
            const weight = Math.cos((diff / angularSpread) * (Math.PI / 2));
            const reachAlongRay = baseR + (distM + walkRadiusM - baseR) * weight;
            if (reachAlongRay > radii[i]!) radii[i] = reachAlongRay;
          }
        }
      }
      // 3-tap circular smoothing so contour looks crisp and natural
      const smoothed = new Float64Array(safeSteps);
      for (let i = 0; i < safeSteps; i++) {
        const prevR = radii[(i - 1 + safeSteps) % safeSteps]!;
        const nextR = radii[(i + 1) % safeSteps]!;
        smoothed[i] = prevR * 0.22 + radii[i]! * 0.56 + nextR * 0.22;
      }
      radii.set(smoothed);
    }

    const ring: [number, number][] = [];
    for (let i = 0; i <= safeSteps; i++) {
      const idx = i % safeSteps;
      const theta = (idx / safeSteps) * Math.PI * 2 - Math.PI;
      const rMeters = radii[idx]!;
      const dLon = ((rMeters * Math.cos(theta)) / (EARTH_RADIUS_METERS * cosLat)) * RAD_TO_DEG;
      const dLat = ((rMeters * Math.sin(theta)) / EARTH_RADIUS_METERS) * RAD_TO_DEG;
      const lon = Math.max(-180, Math.min(180, origin.longitude + dLon));
      const lat = Math.max(-85, Math.min(85, origin.latitude + dLat));
      ring.push([Number(lon.toFixed(6)), Number(lat.toFixed(6))]);
    }

    const palette = ISOCHRONE_PALETTE[minutes] ?? { fill: "#38BDF8", stroke: "#0284C7", opacity: 0.10 };
    features.push({
      type: "Feature",
      properties: {
        minutes,
        mode,
        label: `${minutes} 分钟可达圈`,
        fillColor: palette.fill,
        strokeColor: palette.stroke,
        fillOpacity: palette.opacity,
      },
      geometry: {
        type: "Polygon",
        coordinates: [ring],
      },
    });
  }

  return { type: "FeatureCollection", features };
}

export const SweetSpotTargetSchema = z.object({
  id: z.string().trim().min(1).max(240),
  label: z.string().trim().min(1).max(160),
  companyName: z.string().trim().max(160).optional(),
  coordinates: Wgs84CoordinateSchema,
  weight: z.number().finite().min(0.1).max(10).default(1),
  weeklyOnsiteDays: z.number().int().min(1).max(7).default(5),
}).strict();
export type SweetSpotTarget = z.infer<typeof SweetSpotTargetSchema>;

export type ExternalRentalLink = {
  platform: "beike" | "lianjia" | "ziroom";
  label: string;
  url: string;
};

const CITY_PORTAL_PREFIX: Readonly<Record<string, string>> = {
  上海: "sh",
  北京: "bj",
  深圳: "sz",
  广州: "gz",
  杭州: "hz",
  成都: "cd",
  苏州: "su",
  南京: "nj",
  武汉: "wh",
};

export function buildExternalRentalSearchLinks(city: string | undefined, keyword: string): ExternalRentalLink[] {
  const cleanCity = (city ?? "").replace(/市$/, "").trim();
  const prefix = CITY_PORTAL_PREFIX[cleanCity] ?? "sh";
  const q = encodeURIComponent(keyword.trim());
  const ziroomPrefix = prefix === "bj" ? "www" : prefix;
  return [
    {
      platform: "beike",
      label: "贝壳租房",
      url: `https://${prefix}.zu.ke.com/zufang/rs${q}/`,
    },
    {
      platform: "lianjia",
      label: "链家租房",
      url: `https://${prefix}.lianjia.com/zufang/rs${q}/`,
    },
    {
      platform: "ziroom",
      label: "自如找房",
      url: `https://${ziroomPrefix}.ziroom.com/z/?qwd=${q}`,
    },
  ];
}

export type SweetSpotZone = {
  id: string;
  rank: number;
  name: string;
  city?: string;
  district?: string;
  lines: string[];
  kind: "metro-hub" | "corridor-grid";
  coordinates: Wgs84Coordinate;
  radiusMeters: number;
  maxCommuteMinutes: number;
  avgCommuteMinutes: number;
  withinTargetLimit: boolean;
  perTarget: Array<{
    targetId: string;
    label: string;
    durationMinutes: number;
    distanceMeters: number;
    transfersCount?: number;
  }>;
  externalSearchLinks: ExternalRentalLink[];
};

/**
 * Solves multi-job (and optional partner workplace) optimal residential zones using minimax + weighted-mean commute cost.
 */
export function computeHousingSweetSpots(
  targetsInput: readonly SweetSpotTarget[],
  options: {
    mode?: CommuteMode;
    departureSlot?: DepartureSlot;
    maxMinutesLimit?: number;
    topK?: number;
  } = {},
): SweetSpotZone[] {
  const targets = targetsInput
    .map((item) => SweetSpotTargetSchema.safeParse(item))
    .filter((res): res is { success: true; data: SweetSpotTarget } => res.success)
    .map((res) => res.data);
  if (targets.length === 0) return [];

  const mode = options.mode ?? "transit";
  const departureSlot = options.departureSlot ?? "morning-peak";
  const maxMinutesLimit = options.maxMinutesLimit ?? 45;
  const topK = Math.max(1, Math.min(10, options.topK ?? 5));

  const totalWeight = targets.reduce((sum, t) => sum + t.weight * (t.weeklyOnsiteDays / 5), 0) || 1;
  const centroidLat = targets.reduce((sum, t) => sum + t.coordinates.latitude * (t.weight * (t.weeklyOnsiteDays / 5)), 0) / totalWeight;
  const centroidLon = targets.reduce((sum, t) => sum + t.coordinates.longitude * (t.weight * (t.weeklyOnsiteDays / 5)), 0) / totalWeight;

  type CandidateSeed = {
    id: string;
    name: string;
    city?: string;
    district?: string;
    lines: string[];
    kind: "metro-hub" | "corridor-grid";
    coordinates: Wgs84Coordinate;
  };

  const candidates: CandidateSeed[] = [];

  for (const st of DOMESTIC_METRO_STATIONS) {
    const kmToCentroid = haversineKm(
      { latitude: centroidLat, longitude: centroidLon, coordinateSystem: "WGS84" },
      { latitude: st.latitude, longitude: st.longitude, coordinateSystem: "WGS84" },
    );
    if (kmToCentroid !== undefined && kmToCentroid <= 35) {
      candidates.push({
        id: `sweet-${st.id}`,
        name: `${st.name} · ${st.lines.slice(0, 2).join("/")}`,
        city: st.city,
        district: st.district,
        lines: [...st.lines],
        kind: "metro-hub",
        coordinates: { latitude: st.latitude, longitude: st.longitude, coordinateSystem: "WGS84" },
      });
    }
  }

  // Always add geometric grid & weighted-interpolation seeds so cities without preset metro tables also work seamlessly
  const gridOffsets = [-0.04, -0.02, 0, 0.02, 0.04];
  for (const dLat of gridOffsets) {
    for (const dLon of gridOffsets) {
      const lat = Number((centroidLat + dLat).toFixed(5));
      const lon = Number((centroidLon + dLon).toFixed(5));
      if (Math.abs(lat) > 85 || Math.abs(lon) > 180) continue;
      const dirLabel =
        dLat === 0 && dLon === 0
          ? "几何折中核心区"
          : `${dLat > 0 ? "偏北" : dLat < 0 ? "偏南" : ""}${dLon > 0 ? "偏东" : dLon < 0 ? "偏西" : ""}宜居折中带`;
      candidates.push({
        id: `sweet-grid-${lat}_${lon}`,
        name: dirLabel,
        lines: [],
        kind: "corridor-grid",
        coordinates: { latitude: lat, longitude: lon, coordinateSystem: "WGS84" },
      });
    }
  }

  const scored: Array<{ score: number; zone: Omit<SweetSpotZone, "rank"> }> = [];
  for (const seed of candidates) {
    let maxCommute = 0;
    let weightedSum = 0;
    const perTarget: SweetSpotZone["perTarget"] = [];
    for (const target of targets) {
      const quote = estimateCoordinateCommuteL1(seed.coordinates, target.coordinates, target.id, mode, {
        departureSlot,
        precision: "exact-office",
      });
      if (quote.durationMinutes > maxCommute) maxCommute = quote.durationMinutes;
      const effectiveW = (target.weight * (target.weeklyOnsiteDays / 5)) / totalWeight;
      weightedSum += quote.durationMinutes * effectiveW;
      perTarget.push({
        targetId: target.id,
        label: target.companyName ? `${target.companyName}（${target.label}）` : target.label,
        durationMinutes: quote.durationMinutes,
        distanceMeters: quote.distanceMeters,
        ...(quote.transfersCount !== undefined ? { transfersCount: quote.transfersCount } : {}),
      });
    }
    const avgCommute = Math.round(weightedSum);
    const overBudgetPenalty = maxCommute > maxMinutesLimit ? (maxCommute - maxMinutesLimit) * 2.4 : 0;
    // Slight preference for real metro hubs when commute time is virtually tied
    const hubBonus = seed.kind === "metro-hub" ? -1.8 - Math.min(1.5, (seed.lines.length - 1) * 0.5) : 0;
    const score = maxCommute * 0.55 + weightedSum * 0.45 + overBudgetPenalty + hubBonus;

    const searchWord = seed.kind === "metro-hub" ? seed.name.split(" · ")[0]! : seed.name;
    scored.push({
      score,
      zone: {
        id: seed.id,
        name: seed.name,
        ...(seed.city ? { city: seed.city } : {}),
        ...(seed.district ? { district: seed.district } : {}),
        lines: seed.lines,
        kind: seed.kind,
        coordinates: seed.coordinates,
        radiusMeters: 1100,
        maxCommuteMinutes: maxCommute,
        avgCommuteMinutes: avgCommute,
        withinTargetLimit: maxCommute <= maxMinutesLimit,
        perTarget,
        externalSearchLinks: buildExternalRentalSearchLinks(seed.city, searchWord),
      },
    });
  }

  scored.sort((a, b) => a.score - b.score || a.zone.id.localeCompare(b.zone.id));

  const selected: SweetSpotZone[] = [];
  for (const entry of scored) {
    if (selected.length >= topK) break;
    const tooClose = selected.some((existing) => {
      const km = haversineKm(existing.coordinates, entry.zone.coordinates) ?? 0;
      return km < 1.25;
    });
    if (tooClose) continue;
    selected.push({
      ...entry.zone,
      rank: selected.length + 1,
    });
  }
  return selected;
}

export const HousingCheckStateSchema = z.enum(["pass", "warn", "fail", "unchecked"]);
export type HousingCheckState = z.infer<typeof HousingCheckStateSchema>;

export const HousingViewingChecklistSchema = z.object({
  quietEnvironment: HousingCheckStateSchema.default("unchecked"),
  daylightVentilation: HousingCheckStateSchema.default("unchecked"),
  plumbingWaterPressure: HousingCheckStateSchema.default("unchecked"),
  cellWifiSignal: HousingCheckStateSchema.default("unchecked"),
  elevatorSecurity: HousingCheckStateSchema.default("unchecked"),
  contractClear: HousingCheckStateSchema.default("unchecked"),
}).strict();
export type HousingViewingChecklist = z.infer<typeof HousingViewingChecklistSchema>;

export const HousingCandidateStatusSchema = z.enum([
  "shortlisted",
  "visited",
  "eliminated",
  "signed",
]);
export type HousingCandidateStatus = z.infer<typeof HousingCandidateStatusSchema>;

export const HousingCandidateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(160),
  communityName: z.string().trim().min(1).max(120),
  city: z.string().trim().max(80).optional(),
  district: z.string().trim().max(80).optional(),
  streetAddress: z.string().trim().max(240).optional(),
  coordinates: Wgs84CoordinateSchema.optional(),
  coordinateSource: z.enum(["search", "manual", "amap-poi", "osm"]).optional(),
  monthlyRentCny: z.number().finite().nonnegative().max(500_000),
  managementFeeCny: z.number().finite().nonnegative().max(100_000).default(0),
  utilitiesType: z.enum(["civil", "commercial", "unknown"]).default("unknown"),
  paymentTerms: z.string().trim().max(80).optional(),
  leaseType: z.enum(["entire", "shared", "apartment"]).default("entire"),
  areaSqm: z.number().finite().positive().max(2000).optional(),
  layoutText: z.string().trim().max(60).optional(),
  floorText: z.string().trim().max(60).optional(),
  hasElevator: z.boolean().optional(),
  nearestMetroText: z.string().trim().max(160).optional(),
  sourceUrl: z.string().trim().url().max(2048).optional(),
  rawClipText: z.string().max(4000).optional(),
  status: HousingCandidateStatusSchema.default("shortlisted"),
  checklist: HousingViewingChecklistSchema.default({
    quietEnvironment: "unchecked",
    daylightVentilation: "unchecked",
    plumbingWaterPressure: "unchecked",
    cellWifiSignal: "unchecked",
    elevatorSecurity: "unchecked",
    contractClear: "unchecked",
  }),
  notes: z.string().max(2000).optional(),
  createdAt: z.string().trim().min(1).max(64),
  updatedAt: z.string().trim().min(1).max(64),
}).strict();
export type HousingCandidate = z.infer<typeof HousingCandidateSchema>;

export type HousingClipProposal = {
  title: string;
  communityName: string;
  city?: string;
  district?: string;
  monthlyRentCny?: number;
  managementFeeCny: number;
  utilitiesType: "civil" | "commercial" | "unknown";
  paymentTerms?: string;
  leaseType: "entire" | "shared" | "apartment";
  areaSqm?: number;
  layoutText?: string;
  floorText?: string;
  hasElevator?: boolean;
  nearestMetroText?: string;
  sourceUrl?: string;
  extractedQuotes: string[];
  verification: "unverified";
};

/**
 * Deterministic local parser for rental listing snippets pasted from WeChat, Beike, Lianjia, Ziroom, or Xiaohongshu.
 * Produces an unverified proposal with extracted quotes for human confirmation.
 */
export function parseHousingClipText(rawInput: string, sourceUrl?: string): HousingClipProposal {
  const text = rawInput.replace(/\r\n/g, "\n").trim();
  const quotes: string[] = [];

  // 1. Lease type
  const leaseType: HousingClipProposal["leaseType"] = /合租|单间|主卧|次卧/.test(text)
    ? "shared"
    : /公寓|青年社区|冠寓|泊寓|魔方公寓/.test(text)
      ? "apartment"
      : "entire";

  // 2. Monthly rent (CNY)
  let monthlyRentCny: number | undefined;
  const rentMatch =
    text.match(/(?:租金|月租|价格|房租)[：:\s]*[¥￥]?\s*(\d{3,6})(?:\s*元)?(?:\s*[/／]\s*月)?/u) ??
    text.match(/[¥￥]\s*(\d{3,6})\s*(?:元)?\s*[/／]?\s*月?/u) ??
    text.match(/(\d{3,6})\s*元\s*[/／]\s*月/u) ??
    text.match(/(\d+(?:\.\d+)?)\s*[kK]\s*[/／]?\s*月/u);
  if (rentMatch) {
    const rawNum = Number(rentMatch[1]);
    if (/[kK]/.test(rentMatch[0])) {
      monthlyRentCny = Math.round(rawNum * 1000);
    } else if (rawNum >= 300 && rawNum <= 300_000) {
      monthlyRentCny = rawNum;
    }
    quotes.push(rentMatch[0].trim());
  }

  // 3. Management / service fee
  let managementFeeCny = 0;
  const feeMatch = text.match(/(?:服务费|物业费|管理费)[：:\s]*[¥￥]?\s*(\d{1,5})\s*(?:元)?/u);
  if (feeMatch) {
    managementFeeCny = Number(feeMatch[1]);
    quotes.push(feeMatch[0].trim());
  }

  // 4. Payment terms
  const payMatch = text.match(/押[一二三123]付[一二三六1236]|月付|季付|半年付|年付/u);
  const paymentTerms = payMatch ? payMatch[0] : undefined;
  if (paymentTerms) quotes.push(paymentTerms);

  // 5. Utilities type
  const utilitiesType: HousingClipProposal["utilitiesType"] = /民水民电|民用水电/.test(text)
    ? "civil"
    : /商水商电|商用水电|工业水电/.test(text)
      ? "commercial"
      : "unknown";
  if (utilitiesType !== "unknown") {
    quotes.push(utilitiesType === "civil" ? "民水民电" : "商水商电");
  }

  // 6. Layout & area
  const layoutMatch = text.match(/([一二三四五1-5]室[零一二三0-3]?厅?[一二三1-3]?卫?|一室户|开间|LOFT|loft)/u);
  const layoutText = layoutMatch ? layoutMatch[1] : undefined;
  const areaMatch = text.match(/(\d{1,3}(?:\.\d+)?)\s*(?:㎡|平米|平方|平\b|m²)/iu);
  const areaSqm = areaMatch ? Number(areaMatch[1]) : undefined;

  // 7. Floor & elevator
  const floorMatch = text.match(/(?:[高低中]楼层|\d{1,2}\s*[/／]\s*\d{1,2}\s*层|\d{1,2}\s*楼)/u);
  const floorText = floorMatch ? floorMatch[0].replace(/\s+/g, "") : undefined;
  const hasElevator = /无电梯|步梯/.test(text) ? false : /电梯/.test(text) ? true : undefined;

  // 8. Metro hint
  const metroMatch = text.match(/(?:距|近|靠近)?\s*(\d{1,2}号线[^\s，,。；;\n]{1,14}站?(?:[^\n，,。；;]{0,14}(?:米|m|分钟))?)/u);
  const nearestMetroText = metroMatch ? metroMatch[0].trim().slice(0, 80) : undefined;

  // 9. City / District
  const cityMatch = text.match(/(上海|北京|深圳|广州|杭州|成都|苏州|南京|武汉|西安|天津|重庆)市?/u);
  const districtCandidates = [...text.matchAll(/([\u4e00-\u9fa5]{2,5}(?:新区|工业园区|高新区|开发区|区|园区))/gu)];
  const districtMatch = districtCandidates.find(
    (match) => !/(?:小区|社区|学区|住区|景区|片区|生活区|住宅区|商业区|功能区|办公区|核心区)$/u.test(match[1] ?? ""),
  );

  // 10. Community name extraction
  const explicitCommunity =
    text.match(/(?:小区|楼盘|公寓名?|位置)[：:\s]*([\u4e00-\u9fa5A-Za-z0-9·]{2,20})/u)?.[1] ??
    text.match(/(?:整租|合租)\s*[·|\-｜\s]\s*([\u4e00-\u9fa5A-Za-z0-9]{2,18})/u)?.[1] ??
    text.match(/([\u4e00-\u9fa5]{2,12}(?:花园|新村|公寓|苑|家园|公馆|花城|名邸|豪园|佳园|雅苑|馨苑|豪庭|华庭|世家|广场|壹号|湾|城|里|坊|大厦|国际))/u)?.[1];
  const communityName = explicitCommunity?.trim() || "待确认小区";

  const titleParts = [
    leaseType === "shared" ? "合租" : leaseType === "apartment" ? "品牌公寓" : "整租",
    communityName,
    layoutText,
  ].filter(Boolean);
  const title = titleParts.join(" · ").slice(0, 120);

  let safeUrl: string | undefined;
  if (sourceUrl?.trim()) {
    const parsed = z.string().url().safeParse(sourceUrl.trim());
    if (parsed.success && /^https?:\/\//i.test(parsed.data)) {
      safeUrl = parsed.data;
    }
  }

  return {
    title,
    communityName,
    ...(cityMatch ? { city: cityMatch[1] } : {}),
    ...(districtMatch ? { district: districtMatch[1] } : {}),
    ...(monthlyRentCny !== undefined ? { monthlyRentCny } : {}),
    managementFeeCny,
    utilitiesType,
    ...(paymentTerms ? { paymentTerms } : {}),
    leaseType,
    ...(areaSqm !== undefined ? { areaSqm } : {}),
    ...(layoutText ? { layoutText } : {}),
    ...(floorText ? { floorText } : {}),
    ...(hasElevator !== undefined ? { hasElevator } : {}),
    ...(nearestMetroText ? { nearestMetroText } : {}),
    ...(safeUrl ? { sourceUrl: safeUrl } : {}),
    extractedQuotes: quotes,
    verification: "unverified",
  };
}

export type WorklifeEconomicsInput = {
  annualGrossCny?: number;
  monthlyRentCny: number;
  managementFeeCny?: number;
  utilitiesType?: "civil" | "commercial" | "unknown";
  oneWayCommuteMinutes: number;
  oneWayTransitCostCny?: number;
  weeklyOnsiteDays?: number;
  dailyWorkHours?: number;
};

export type WorklifeEconomicsSummary = {
  taxModel: "cn-standard-estimate-v1";
  estimated: true;
  monthlyGrossCny?: number;
  estimatedMonthlyNetPayCny?: number;
  monthlyHousingTotalCny: number;
  monthlyCommuteCostCny: number;
  monthlyNetDisposableCny?: number;
  rentToNetIncomeRatio?: number;
  annualWorkHours: number;
  annualCommuteHours: number;
  effectiveHourlyDisposableCny?: number;
  verdictLabel: string;
};

function estimateChinaAnnualPostTaxCny(annualGrossCny: number): number {
  if (!Number.isFinite(annualGrossCny) || annualGrossCny <= 0) return 0;
  // Standard employee social insurance + housing fund (~17.5% capped reasonably) + 60,000 CNY basic deduction
  const socialBase = Math.min(annualGrossCny, 440_000);
  const socialAndFund = socialBase * 0.175;
  const taxable = Math.max(0, annualGrossCny - socialAndFund - 60_000);
  let tax: number;
  if (taxable <= 36_000) tax = taxable * 0.03;
  else if (taxable <= 144_000) tax = taxable * 0.10 - 2_520;
  else if (taxable <= 300_000) tax = taxable * 0.20 - 16_920;
  else if (taxable <= 420_000) tax = taxable * 0.25 - 31_920;
  else if (taxable <= 660_000) tax = taxable * 0.30 - 52_920;
  else if (taxable <= 960_000) tax = taxable * 0.35 - 85_920;
  else tax = taxable * 0.45 - 181_920;
  return Math.max(0, Math.round(annualGrossCny - socialAndFund - tax));
}

/**
 * Evaluates disposable post-rent income and real effective hourly net pay combining Offer salary, housing cost, and commute time.
 */
export function evaluateWorklifeEconomics(input: WorklifeEconomicsInput): WorklifeEconomicsSummary {
  const weeklyOnsiteDays = Math.max(0, Math.min(7, input.weeklyOnsiteDays ?? 5));
  const dailyWorkHours = Math.max(1, Math.min(16, input.dailyWorkHours ?? 8));
  const utilitiesEstimate = input.utilitiesType === "commercial" ? 420 : 180;
  const monthlyHousingTotalCny = Math.round(
    Math.max(0, input.monthlyRentCny) + Math.max(0, input.managementFeeCny ?? 0) + utilitiesEstimate,
  );
  const monthlyOnsiteDays = weeklyOnsiteDays * 4.33;
  const monthlyCommuteCostCny = Math.round(Math.max(0, input.oneWayTransitCostCny ?? 4) * 2 * monthlyOnsiteDays);

  const annualWorkHours = Math.round(dailyWorkHours * 5 * 50);
  const annualCommuteHours = Math.round(((Math.max(0, input.oneWayCommuteMinutes) * 2) / 60) * weeklyOnsiteDays * 50);
  const totalEngagedHours = Math.max(1, annualWorkHours + annualCommuteHours);

  if (!input.annualGrossCny || !Number.isFinite(input.annualGrossCny) || input.annualGrossCny <= 0) {
    return {
      taxModel: "cn-standard-estimate-v1",
      estimated: true,
      monthlyHousingTotalCny,
      monthlyCommuteCostCny,
      annualWorkHours,
      annualCommuteHours,
      verdictLabel: `月居住+通勤固定支出约 ¥${(monthlyHousingTotalCny + monthlyCommuteCostCny).toLocaleString("zh-CN")} · 年通勤耗时约 ${annualCommuteHours}h（岗位未披露年薪）`,
    };
  }

  const annualNet = estimateChinaAnnualPostTaxCny(input.annualGrossCny);
  const monthlyGrossCny = Math.round(input.annualGrossCny / 12);
  const estimatedMonthlyNetPayCny = Math.round(annualNet / 12);
  const monthlyNetDisposableCny = estimatedMonthlyNetPayCny - monthlyHousingTotalCny - monthlyCommuteCostCny;
  const rentToNetIncomeRatio = estimatedMonthlyNetPayCny > 0
    ? Number((monthlyHousingTotalCny / estimatedMonthlyNetPayCny).toFixed(3))
    : undefined;
  const effectiveHourlyDisposableCny = Number(((monthlyNetDisposableCny * 12) / totalEngagedHours).toFixed(1));

  const ratioPct = rentToNetIncomeRatio !== undefined ? Math.round(rentToNetIncomeRatio * 100) : 0;
  const verdictLabel =
    ratioPct > 40
      ? `房租占到手约 ${ratioPct}%（偏高）· 有效净时薪约 ¥${effectiveHourlyDisposableCny}/h`
      : input.oneWayCommuteMinutes > 55
        ? `单程通勤 ${Math.round(input.oneWayCommuteMinutes)}m 偏长（年耗 ${annualCommuteHours}h）· 有效净时薪约 ¥${effectiveHourlyDisposableCny}/h`
        : `房租占到手约 ${ratioPct}% · 扣租后月余约 ¥${monthlyNetDisposableCny.toLocaleString("zh-CN")} · 有效净时薪 ¥${effectiveHourlyDisposableCny}/h`;

  return {
    taxModel: "cn-standard-estimate-v1",
    estimated: true,
    monthlyGrossCny,
    estimatedMonthlyNetPayCny,
    monthlyHousingTotalCny,
    monthlyCommuteCostCny,
    monthlyNetDisposableCny,
    ...(rentToNetIncomeRatio !== undefined ? { rentToNetIncomeRatio } : {}),
    annualWorkHours,
    annualCommuteHours,
    effectiveHourlyDisposableCny,
    verdictLabel,
  };
}
