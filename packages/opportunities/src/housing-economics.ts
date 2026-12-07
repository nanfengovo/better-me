import { z } from "zod";
import { Wgs84CoordinateSchema } from "./geo.js";
import { HttpUrlSchema } from "./schema.js";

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
  sourceUrl: z.string().trim().max(2048).pipe(HttpUrlSchema).optional(),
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

  const leaseType: HousingClipProposal["leaseType"] = /合租|单间|主卧|次卧/.test(text)
    ? "shared"
    : /公寓|青年社区|冠寓|泊寓|魔方公寓/.test(text)
      ? "apartment"
      : "entire";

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

  let managementFeeCny = 0;
  const feeMatch = text.match(/(?:服务费|物业费|管理费)[：:\s]*[¥￥]?\s*(\d{1,5})\s*(?:元)?/u);
  if (feeMatch) {
    managementFeeCny = Number(feeMatch[1]);
    quotes.push(feeMatch[0].trim());
  }

  const payMatch = text.match(/押[一二三123]付[一二三六1236]|月付|季付|半年付|年付/u);
  const paymentTerms = payMatch ? payMatch[0] : undefined;
  if (paymentTerms) quotes.push(paymentTerms);

  const utilitiesType: HousingClipProposal["utilitiesType"] = /民水民电|民用水电/.test(text)
    ? "civil"
    : /商水商电|商用水电|工业水电/.test(text)
      ? "commercial"
      : "unknown";
  if (utilitiesType !== "unknown") {
    quotes.push(utilitiesType === "civil" ? "民水民电" : "商水商电");
  }

  const layoutMatch = text.match(/([一二三四五1-5]室[零一二三0-3]?厅?[一二三1-3]?卫?|一室户|开间|LOFT|loft)/u);
  const layoutText = layoutMatch ? layoutMatch[1] : undefined;
  const areaMatch = text.match(/(\d{1,3}(?:\.\d+)?)\s*(?:㎡|平米|平方|平\b|m²)/iu);
  const areaSqm = areaMatch ? Number(areaMatch[1]) : undefined;

  const floorMatch = text.match(/(?:[高低中]楼层|\d{1,2}\s*[/／]\s*\d{1,2}\s*层|\d{1,2}\s*楼)/u);
  const floorText = floorMatch ? floorMatch[0].replace(/\s+/g, "") : undefined;
  const hasElevator = /无电梯|步梯/.test(text) ? false : /电梯/.test(text) ? true : undefined;

  const metroMatch = text.match(/(?:距|近|靠近)?\s*(\d{1,2}号线[^\s，,。；;\n]{1,14}站?(?:[^\n，,。；;]{0,14}(?:米|m|分钟))?)/u);
  const nearestMetroText = metroMatch ? metroMatch[0].trim().slice(0, 80) : undefined;

  const cityMatch = text.match(/(上海|北京|深圳|广州|杭州|成都|苏州|南京|武汉|西安|天津|重庆)市?/u);
  const districtCandidates = [...text.matchAll(/([\u4e00-\u9fa5]{2,5}(?:新区|工业园区|高新区|开发区|区|园区))/gu)];
  const districtMatch = districtCandidates.find(
    (match) => !/(?:小区|社区|学区|住区|景区|片区|生活区|住宅区|商业区|功能区|办公区|核心区)$/u.test(match[1] ?? ""),
  );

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
    const parsed = HttpUrlSchema.safeParse(sourceUrl.trim());
    if (parsed.success) {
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
