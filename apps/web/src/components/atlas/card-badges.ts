import { corruptSalary, isCnySalary, matchPublicationAgeDays, publicationAgeDays, salaryRaw, validSalaryBounds, type AtlasDataset, type JobSearchItem } from "@better-me/opportunities";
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
): { label: string; tooltip: string; days?: number } {
  const pub = presentations?.[0]?.publication ?? (dataset ? createAtlasListingPresenter(dataset)(item)[0]?.publication : undefined) ?? formatAtlasPublication({});
  // Discovery and collection clocks are not source publication evidence.
  if (pub.status === "review" || pub.status === "unknown") {
    const label = locale === "en" ? pub.status === "review" ? "Publication needs review" : "Publication unknown" : pub.label;
    return { label, tooltip: pub.raw ? label + (locale === "en" ? " · Source text: " : " · 来源原文：") + pub.raw : label };
  }
  const days = publicationAgeDays({
    publishedAt: pub.publishedAt,
    calendarDate: pub.precision === "date" || !pub.publishedAt ? pub.calendarDate : undefined,
  }, Date.now(), pub.timeZone);
  if (days === undefined || !Number.isFinite(days) || days < 0) return locale === "en" ? { label: "Publication unknown", tooltip: "No verifiable source publication date" } : { label: "发布时间未知", tooltip: "来源没有可确认的发布时间" };
  const date = pub.calendarDate ?? pub.publishedAt!.slice(0, 10);
  return { label: days > 90 ? date : days === 0 ? (locale === "en" ? "Today" : "今天") : locale === "en" ? `${days} days ago` : days + "天前", tooltip: locale === "en" ? `Published ${date}${pub.precision === "date" ? " (date only)" : ""}` : pub.label, days };

}

/**
 * 3. 黄框：标距离家的距离
 */
export function formatCardDistance(
  item: JobSearchItem,
  hasAnchor: boolean,
  locale: "zh" | "en" = "zh",
): { label: string; tooltip: string } {
  if (locale === "en") {
    if (item.distance?.km !== undefined) {
      const { km, estimated } = item.distance;
      return { label: `${estimated ? "~" : ""}${km < 1 ? "<1" : Math.round(km)} km from home`, tooltip: `${km.toFixed(1)} km from home (${estimated ? "city-centre estimate" : "precise workplace coordinates"})` };
    }
    return hasAnchor ? { label: "Distance unavailable", tooltip: "No workplace coordinates to calculate straight-line distance" } : { label: "Home not set", tooltip: "Set a home reference point in filters to calculate distance" };
  }
  if (item.distance?.km !== undefined) {
    const km = item.distance.km;
    const isEst = item.distance.estimated;
    const kmText = km < 1 ? "<1" : String(Math.round(km));
    return {
      label: `距家 ${isEst ? "约" : ""}${kmText}km`,
      tooltip: isEst
        ? `距家庭参照点约 ${km.toFixed(1)} km（基于城市中心估算）`
        : `距家庭参照点 ${km.toFixed(1)} km（精确工作地坐标）`,
    };
  }
  if (!hasAnchor) {
    return {
      label: "未设家坐标",
      tooltip: "尚未设置家庭坐标参照点，可在筛选中设置以计算通勤距离",
    };
  }
  return {
    label: "距家 待定位",
    tooltip: "该岗位暂无精确坐标，无法计算直线距离",
  };
}

/**
 * 4. 优先显示已归一化人民币薪资，否则保留来源原币种，不猜币种或面议。
 */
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
      const amount = (value: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
      const label = annual.min !== undefined && annual.max !== undefined ? annual.min === annual.max ? `CNY ${amount(annual.min)}/year` : `CNY ${amount(annual.min)}–${amount(annual.max)}/year` : annual.min !== undefined ? `CNY ≥${amount(annual.min)}/year` : `CNY ≤${amount(annual.max!)}/year`;
      return { label, isNegotiable: false, tooltip: `Fixed pre-tax annual salary: ${label}` };
    }
    if (!raw) return { undisclosed: true, label: "Salary undisclosed", isNegotiable: false, tooltip: "No salary disclosed; this does not mean negotiable" };
    if (corruptSalary(raw) || !/\d|面议|协商/.test(raw)) return { label: "Salary needs review", isNegotiable: false, tooltip: `Unverified source text: ${raw}` };
    if (/面议|协商/.test(raw) && !/\d/.test(raw)) return { label: "Negotiable", isNegotiable: true, tooltip: `Explicit source disclosure: ${raw}` };
    return { label: raw, isNegotiable: false, tooltip: `Original salary disclosure: ${raw} (${isCnySalary(item, raw) ? "CNY; annual salary not inferred" : "original currency retained; not converted to CNY"})` };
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
  return { label: raw, isNegotiable: false, tooltip: "来源薪资原文：" + raw + (isCnySalary(item, raw) ? "（人民币，未据此推算年薪）" : "（保留原币种；未换算人民币）") };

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
