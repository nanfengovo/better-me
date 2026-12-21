import {
  corruptSalary,
  isCnySalary,
  matchPublicationAgeDays,
  publicationAgeDays,
  salaryRaw,
  validSalaryBounds,
  type AtlasDataset,
  type CommuteMode,
  type ForeignDecisionSignals,
  type JobCommuteSummary,
  type JobSearchItem,
} from "@better-me/opportunities";
export { matchCardSalary, parseSalaryToMonthlyK } from "@better-me/opportunities";
import { createAtlasListingPresenter, formatAtlasPublication, type AtlasListingPresentation } from "./presentation";

/**
 * 1. 红框：表明来源的平台
 */
export type CardPlatformSourceHolder = {
  sources?: ReadonlyArray<{ sourceId?: string; label?: string; listingId?: string }>;
};

export function formatCardPlatform(item: CardPlatformSourceHolder): string {
  const source = item.sources?.[0];
  if (!source) return "招聘平台";
  const raw = source.label || source.sourceId || "";
  if (/51job|前程无忧/i.test(raw)) return "51Job";
  if (/boss|直聘/i.test(raw)) return "BOSS直聘";
  if (/liepin|猎聘/i.test(raw)) return "猎聘";
  if (/linkedin|领英/i.test(raw)) return "领英";
  if (/tencent|腾讯/i.test(raw)) return "腾讯招聘";
  if (/bosch|博世/i.test(raw)) return "博世官网";
  if (/abb/i.test(raw)) return "ABB官网";
  if (/arbeitnow/i.test(raw)) return "Arbeitnow";
  if (/remoteok/i.test(raw)) return "RemoteOK";
  if (/temporal/i.test(raw)) return "Temporal官网";
  if (/launchdarkly/i.test(raw)) return "LaunchDarkly官网";
  if (/sentry/i.test(raw)) return "Sentry官网";
  if (/hudl/i.test(raw)) return "Hudl官网";
  return raw.replace(/ · 人工核对卡片$/, "").replace(/ · 官方$/, "").replace(/ · 公共.*$/, "").trim() || "招聘平台";
}

/**
 * 2. 蓝框：标发布距今多少天，超过3个月显示发布的日期
 */
export function formatCardPublication(
  item: JobSearchItem,
  presentations?: readonly AtlasListingPresentation[],
  dataset?: AtlasDataset | null,
  locale: "zh" | "en" = "zh",
): { label: string; tooltip: string; days?: number; undisclosedInZone?: string } {
  const pub = presentations?.[0]?.publication ?? (dataset ? createAtlasListingPresenter(dataset)(item)[0]?.publication : undefined) ?? formatAtlasPublication({});
  // Discovery and collection clocks are not source publication evidence.
  if (pub.status === "review" || (pub.status === "unknown" && !pub.estimatedPublishedAt)) {
    const label = locale === "en" ? pub.status === "review" ? "Publication needs review" : "Publication unknown" : pub.label;
    return {
      label, tooltip: pub.raw ? label + (locale === "en" ? " · Source text: " : " · 来源原文：") + pub.raw : label,
      ...(pub.status === "unknown" && pub.precision === "unknown" ? { undisclosedInZone: pub.timeZone } : {}),
    };
  }
  const days = publicationAgeDays({
    publishedAt: pub.publishedAt,
    estimatedAt: pub.estimatedPublishedAt,
    calendarDate: pub.precision === "date" || (!pub.publishedAt && !pub.estimatedPublishedAt) ? pub.calendarDate : undefined,
  }, Date.now(), pub.timeZone);
  if (days === undefined || !Number.isFinite(days) || days < 0) return locale === "en" ? { label: "Publication unknown", tooltip: "No verifiable source publication date" } : { label: "发布时间未知", tooltip: "来源没有可确认的发布时间" };
  if (pub.estimatedPublishedAt && !pub.publishedAt && !pub.calendarDate) {
    const approxDate = pub.estimatedPublishedAt.slice(0, 10);
    return {
      label: days > 90 ? `约${approxDate}` : days === 0 ? (locale === "en" ? "Today" : "今天") : locale === "en" ? `~${days} days ago` : `约${days}天前`,
      tooltip: locale === "en"
        ? `${pub.label} (anchored to capture time: ~${approxDate})`
        : `${pub.label}（按采集时点推算约 ${approxDate}）`,
      days,
    };
  }
  const date = pub.calendarDate ?? pub.publishedAt!.slice(0, 10);
  return { label: days > 90 ? date : days === 0 ? (locale === "en" ? "Today" : "今天") : locale === "en" ? `${days} days ago` : days + "天前", tooltip: locale === "en" ? `Published ${date}${pub.precision === "date" ? " (date only)" : ""}` : pub.label, days };

}

const shortKilometers = (km: number) => (km < 1 ? "<1" : Math.round(km)) + " km";

/** Straight-line distance to the chosen reference, independent of commute routes. */
export function formatCardDistance(
  item: JobSearchItem,
  hasAnchor: boolean,
  locale: "zh" | "en" = "zh",
): { label: string; tooltip: string } {
  const en = locale === "en";
  if (!hasAnchor) {
    return en
      ? { label: "Reference point not set", tooltip: "Manually set a reference point in filters to calculate straight-line distance." }
      : { label: "未设参照点", tooltip: "可在筛选中手动设置参照点，用于计算直线距离" };
  }
  if (!item.distance) {
    return en
      ? { label: "Distance unavailable", tooltip: "No eligible coordinates for straight-line distance." }
      : { label: "直线距离未知", tooltip: "暂无可用于计算直线距离的坐标" };
  }
  const { km, estimated, precision } = item.distance;
  const basis = precision === "city" ? (en ? "city" : "城市")
    : precision === "street" ? (en ? "street" : "街道")
    : precision === "manual" ? (en ? "manual point" : "手动位置") : (en ? "address" : "地址");
  const value = shortKilometers(km);
  return {
    label: en ? `Straight-line ${estimated ? "≈ " : ""}${value}` : `直线${estimated ? "约" : ""} ${value}`,
    tooltip: en
      ? `Straight-line distance from the reference point: ${km.toFixed(1)} km (${basis}${estimated ? " estimate" : ""}). Excludes routing.`
      : `距参照点直线${estimated ? "约" : ""} ${km.toFixed(1)} km（${basis}${estimated ? "估算" : ""}，未计通勤路线）`,
  };
}

export type CardCommuteBadge = {
  label: string;
  tooltip: string;
  state: "available" | "remote" | "needs-lookup" | "unavailable";
  minutes?: number;
};

export function formatCardCommute(
  summary: JobCommuteSummary | undefined,
  mode: CommuteMode,
  locale: "zh" | "en" = "zh",
): CardCommuteBadge | undefined {
  if (!summary) return undefined;
  if (summary.status === "remote") {
    return {
      label: locale === "en" ? "Remote · 0m" : "远程免通勤",
      tooltip: summary.label,
      state: "remote",
      minutes: 0,
    };
  }
  if (summary.status === "needs-office-lookup") {
    const distance = summary.cityEstimateKm === undefined ? "" : shortKilometers(summary.cityEstimateKm);
    const cityPart = distance ? (locale === "en" ? `City · straight-line ≈ ${distance} · ` : `城市直线约 ${distance} · `) : "";
    return {
      label: locale === "en" ? `${cityPart}Office pending` : `${cityPart}通勤待定位`,
      tooltip: summary.reason,
      state: "needs-lookup",
    };
  }
  if (summary.status === "unavailable") {
    const isCrossCity = summary.reason.includes("跨城");
    return {
      label: isCrossCity
        ? (locale === "en" ? "Cross-city" : "跨城免算")
        : (locale === "en" ? "Commute pending" : "通勤待定位"),
      tooltip: summary.reason,
      state: "unavailable",
    };
  }
  const modeLabel = locale === "en"
    ? { transit: "Transit", cycling: "Cycling", driving: "Driving", walking: "Walking" }[mode]
    : { transit: "公交", cycling: "骑行", driving: "驾车", walking: "步行" }[mode];
  const mins = Math.round(summary.quote.durationMinutes);
  const transferSuffix =
    mode === "transit" && summary.quote.transfersCount !== undefined && summary.quote.transfersCount > 0
      ? locale === "en"
        ? ` · ${summary.quote.transfersCount} transfer${summary.quote.transfersCount > 1 ? "s" : ""}`
        : ` · 换乘 ${summary.quote.transfersCount} 次`
      : "";
  const sourceLabel =
    summary.quote.provider === "amap"
      ? "高德路径规划"
      : summary.quote.provider === "osrm"
        ? "OSRM 公开路网"
        : summary.quote.provider === "offline-metro"
          ? "本地地铁拓扑估算"
          : "路网曲折系数估算";
  const kmText = (summary.quote.distanceMeters / 1000).toFixed(1);
  const street = summary.quote.precision === "street-approx";
  return {
    label: locale === "en" ? `${modeLabel} ≈ ${mins} min${transferSuffix}` : `${modeLabel}约 ${mins} 分钟${transferSuffix}`,
    tooltip:
      locale === "en"
        ? `One-way ≈ ${mins} min (${kmText} km · ${summary.quote.provider}${street ? " · street estimate" : ""})`
        : `单程约 ${mins} 分钟（${kmText} km · ${sourceLabel}${street ? " · 街道级" : ""} · 周到岗 ${summary.weeklyOnsiteDays} 天共 ${summary.weeklyCommuteMinutes} 分钟）`,
    state: "available",
    minutes: mins,
  };
}

const enAnnualSalaryFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const formatEnAnnualAmount = (value: number) => enAnnualSalaryFormatter.format(value);

// Only promote a single amount or range. Keep benefits and multi-location text in the disclosure.
const payCurrency = /(?:[$€£¥￥₹₩]|USD|CNY|RMB|EUR|JPY|GBP|AUD|CAD|SGD|HKD|INR)/i;
const payAmount = String.raw`(?:${payCurrency.source}\s*)?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:[kw]|[万千]元?|元)?`;
const compactPay = new RegExp(
  String.raw`^(?:[年月日时]薪\s*)?${payAmount}(?:\s*(?:[-–—~～至]|to)\s*${payAmount})?\s*(?:${payCurrency.source})?` +
  String.raw`(?:\s*(?:\/|per)\s*(?:[年月天日时]|小时|years?|yr|months?|mo|hours?|hr|days?))?(?:\s*[·×*x]\s*\d{1,2}薪)?$`, "i",
);

export function isCompactPay(raw: string) {
  if (raw.length > 36 || /[%％\n]|bonus|equity|commission|奖金|提成|股权/i.test(raw) || corruptSalary(raw)) return false;
  if (/^(?:薪资)?(?:面议|协商)$/.test(raw)) return true;
  return (payCurrency.test(raw) || /\d\s*[kw万千元]/i.test(raw)) && compactPay.test(raw.trim());
}

export function formatCardSalaryRMB(item: JobSearchItem, locale: "zh" | "en" = "zh"): {
  label: string;
  isNegotiable: boolean;
  undisclosed?: boolean;
  tooltip: string;
} {
  if (locale === "en") {
    const raw = salaryRaw(item);
    if (item.salarySelection === "ambiguous") return { label: "Multiple salaries need review", isNegotiable: false, tooltip: "Multiple locations or disclosures; no single comparable amount. See source records." };
    if (item.salary?.verification === "conflicting") return { label: "Salary needs review", isNegotiable: false, tooltip: `Conflicting salary evidence. Source: ${raw}` };
    const annual = item.salary?.cnyAnnual;
    if (annual && validSalaryBounds(annual)) {
      const amount = formatEnAnnualAmount;
      const label = annual.min !== undefined && annual.max !== undefined ? annual.min === annual.max ? `CNY ${amount(annual.min)}/year` : `CNY ${amount(annual.min)}–${amount(annual.max)}/year` : annual.min !== undefined ? `CNY ≥${amount(annual.min)}/year` : `CNY ≤${amount(annual.max!)}/year`;
      return { label, isNegotiable: false, tooltip: `Fixed pre-tax annual salary: ${label}` };
    }
    if (!raw) return { undisclosed: true, label: "Salary undisclosed", isNegotiable: false, tooltip: "No salary disclosed; this does not mean negotiable" };
    if (corruptSalary(raw) || !/\d|面议|协商/.test(raw)) return { label: "Salary needs review", isNegotiable: false, tooltip: `Unverified source text: ${raw}` };
    if (/面议|协商/.test(raw) && !/\d/.test(raw)) return { label: "Negotiable", isNegotiable: true, tooltip: `Explicit source disclosure: ${raw}` };
    return { label: isCompactPay(raw) ? raw : "See source pay", isNegotiable: false, tooltip: `Original salary disclosure: ${raw} (${isCnySalary(item, raw) ? "CNY; annual salary not inferred" : "original currency retained; not converted to CNY"})` };
  }
  if (item.salarySelection === "ambiguous") return { label: "多种薪资待核实", isNegotiable: false, tooltip: "多地或多种薪资披露，没有单一可比较金额；请查看详情中的来源记录" };
  if (item.salary?.verification === "conflicting") return { label: "薪资待核实", isNegotiable: false, tooltip: "薪资证据有冲突；来源原文：" + item.salary.raw };
  // 1. If normalized cnyAnnual exists
  if (item.salary?.cnyAnnual && validSalaryBounds(item.salary.cnyAnnual)) {
    const { min, max } = item.salary.cnyAnnual;
    if (min !== undefined && max !== undefined) {
      const minW = (min / 10000).toFixed(min % 10000 === 0 ? 0 : 1);
      const maxW = (max / 10000).toFixed(max % 10000 === 0 ? 0 : 1);
      const label = min === max ? `¥${minW}万/年` : `¥${minW}–${maxW}万/年`;
      return { label, isNegotiable: false, tooltip: `固定税前年薪（人民币）：${label}` };
    }
    if (min !== undefined) {
      const minW = (min / 10000).toFixed(min % 10000 === 0 ? 0 : 1);
      const label = `¥≥${minW}万/年`;
      return { label, isNegotiable: false, tooltip: `固定税前年薪下限（人民币）：${label}` };
    }
    if (max !== undefined) {
      const maxW = (max / 10000).toFixed(max % 10000 === 0 ? 0 : 1);
      const label = `¥≤${maxW}万/年`;
      return { label, isNegotiable: false, tooltip: `固定税前年薪上限（人民币）：${label}` };
    }
  }

  const raw = salaryRaw(item);
  if (!raw) return { undisclosed: true, label: "薪资未披露", isNegotiable: false, tooltip: "来源未披露薪资，不能视为面议" };
  if (corruptSalary(raw) || !/\d|面议|协商/.test(raw)) return { label: "薪资待核实", isNegotiable: false, tooltip: "来源薪资原文（待核实）：" + raw };
  if (/面议|协商/.test(raw) && !/\d/.test(raw)) return { label: "薪资面议", isNegotiable: true, tooltip: "来源明确披露：" + raw };
  return { label: isCompactPay(raw) ? raw : "薪资见原文", isNegotiable: false, tooltip: "来源薪资原文：" + raw + (isCnySalary(item, raw) ? "（人民币，未据此推算年薪）" : "（保留原币种；未换算人民币）") };

}

/**
 * Filter match: 按平台
 */
export function matchCardPlatform(item: CardPlatformSourceHolder, filter: string): boolean {
  if (!filter || filter === "ALL") return true;
  const platform = formatCardPlatform(item);
  switch (filter) {
    case "51job":
      return platform === "51Job";
    case "boss":
      return platform === "BOSS直聘";
    case "liepin":
      return platform === "猎聘";
    case "linkedin":
      return platform === "领英";
    case "tencent":
      return platform === "腾讯招聘";
    case "official":
      return platform.includes("官网");
    case "other":
      return !["51Job", "BOSS直聘", "猎聘", "领英", "腾讯招聘"].includes(platform) && !platform.includes("官网");
    default:
      return true;
  }
}

/**
 * Filter match: 按距离
 */
export function matchCardDistance(item: JobSearchItem, filter: string): boolean {
  if (!filter || filter === "ALL") return true;
  if (filter === "exact") {
    return item.distance !== undefined && !item.distance.estimated;
  }
  if (!item.distance) return false;
  const km = item.distance.km;
  switch (filter) {
    case "5km":
      return km <= 5;
    case "10km":
      return km <= 10;
    case "20km":
      return km <= 20;
    case "30km":
      return km <= 30;
    case "50km":
      return km <= 50;
    default:
      return true;
  }
}

/**
 * Filter match: 按发布时间
 */
export function matchCardPublication(
  item: JobSearchItem,
  filter: string,
  presentations?: readonly AtlasListingPresentation[],
  dataset?: AtlasDataset | null,
): boolean {
  if (!filter || filter === "ALL") return true;
  const pub = formatCardPublication(item, presentations, dataset);
  return matchPublicationAgeDays(pub.days, filter);
}

export type CardForeignSignalBadge = {
  key: string;
  kind: "employment" | "workArrangement" | "english" | "teamRole";
  value: string;
  label: string;
  tooltip: string;
};

const signalBadgeCache = new WeakMap<ForeignDecisionSignals, Partial<Record<"zh" | "en", readonly CardForeignSignalBadge[]>>>();

export function formatForeignSignalBadges(
  signals: ForeignDecisionSignals | undefined,
  locale: "zh" | "en" = "zh",
): readonly CardForeignSignalBadge[] {
  if (!signals) return [];
  const cachedByLocale = signalBadgeCache.get(signals);
  const cached = cachedByLocale?.[locale];
  if (cached) return cached;
  const badges: CardForeignSignalBadge[] = [];
  const quoteSuffix = (quote: string) => (locale === "en" ? ` · Source: "${quote}"` : ` · 原文：“${quote}”`);
  if (signals.employment) {
    const label = signals.employment.value === "fte"
      ? (locale === "en" ? "FTE" : "正编")
      : (locale === "en" ? "Contractor" : "外包");
    badges.push({
      key: `employment:${signals.employment.value}`,
      kind: "employment",
      value: signals.employment.value,
      label,
      tooltip: `${label}${quoteSuffix(signals.employment.quote)}`,
    });
  }
  if (signals.workArrangement) {
    const { value, daysInOffice, daysRemote, quote } = signals.workArrangement;
    let label: string;
    if (value === "hybrid") {
      if (daysInOffice !== undefined) {
        label = locale === "en" ? `Hybrid · ${daysInOffice}d office` : `混合·${daysInOffice}天到岗`;
      } else if (daysRemote !== undefined) {
        label = locale === "en" ? `Hybrid · ${daysRemote}d remote` : `混合·${daysRemote}天远程`;
      } else {
        label = locale === "en" ? "Hybrid" : "混合办公";
      }
    } else if (value === "remote") {
      label = locale === "en" ? "Remote" : "远程";
    } else {
      label = locale === "en" ? "On-site" : "坐班";
    }
    badges.push({
      key: `workArrangement:${value}`,
      kind: "workArrangement",
      value,
      label,
      tooltip: `${label}${quoteSuffix(quote)}`,
    });
  }
  if (signals.english) {
    const label = signals.english.value === "working-env"
      ? (locale === "en" ? "English env" : "英文环境")
      : (locale === "en" ? "English R/W" : "英语读写");
    badges.push({
      key: `english:${signals.english.value}`,
      kind: "english",
      value: signals.english.value,
      label,
      tooltip: `${label}${quoteSuffix(signals.english.quote)}`,
    });
  }
  if (signals.teamRole) {
    const label = signals.teamRole.value === "rnd-center"
      ? (locale === "en" ? "R&D center" : "研发中心")
      : signals.teamRole.value === "global-support"
        ? (locale === "en" ? "Support / Pre-sales" : "支持/售前")
        : (locale === "en" ? "Regional sales" : "区域销售");
    badges.push({
      key: `teamRole:${signals.teamRole.value}`,
      kind: "teamRole",
      value: signals.teamRole.value,
      label,
      tooltip: `${label}${quoteSuffix(signals.teamRole.quote)}`,
    });
  }
  if (cachedByLocale) cachedByLocale[locale] = badges;
  else signalBadgeCache.set(signals, { [locale]: badges });
  return badges;
}

export function formatCardForeignSignals(
  item: Pick<JobSearchItem, "foreignSignals">,
  locale: "zh" | "en" = "zh",
): readonly CardForeignSignalBadge[] {
  return formatForeignSignalBadges(item.foreignSignals, locale);
}
