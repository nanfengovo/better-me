import type { SourceJobRecord, SourceRecordCompensation } from "./contracts.js";
import { sourcePlaces } from "./source-country.js";

const remoteLabels = /^(?:fully remote|remote(?: only| work)?|全远程|完全远程|远程(?:办公|工作)?|可远程)$/i;
const hybridLabels = /^(?:hybrid(?: work)?|混合办公|混合工作)$/i;
const internPosition = /(?:实习生|实习岗位|实习职位)(?=$|[\s\p{P}])|(?:^|[\s\p{P}])实习(?=$|[\s\p{P}])|\bintern(?:ship)?(?:$|\s*[-–—|:）)\]】])/iu;
const salaryRange = /^(?:(?<currency>CNY|RMB|人民币)\s*)?(?<minimum>\d{1,8}(?:\.\d{1,2})?)\s*(?<minUnit>[Kk万])?\s*(?:[-–—~至]\s*(?<maximum>\d{1,8}(?:\.\d{1,2})?)\s*(?<maxUnit>[Kk万])?)?\s*(?:元)?\s*(?:[/／]\s*(?<period>[时天周月年]))?\s*(?:[·×xX]\s*(?<months>\d{1,2})\s*薪)?$/i;
const periods = { 时: "hour", 天: "day", 周: "week", 月: "month", 年: "year" } as const;
type DisplayPeriod = keyof typeof periods;
const scale = (unit?: string) => unit === "万" ? 10_000 : unit?.toLowerCase() === "k" ? 1_000 : 1;

function disclosedPay(raw: string): SourceRecordCompensation {
  const fallback = { raw, period: "unknown", tax: "unknown", kind: "unknown" } as const;
  const match = salaryRange.exec(raw.normalize("NFKC").trim())?.groups;
  if (!match) return fallback;
  const min = Number(match.minimum) * scale(match.minUnit ?? match.maxUnit);
  const max = match.maximum ? Number(match.maximum) * scale(match.maxUnit ?? match.minUnit) : undefined;
  const months = match.months ? Number(match.months) : undefined;
  const publishedPeriod = match.period ? periods[match.period as DisplayPeriod] : undefined;
  if (!Number.isFinite(min) || max !== undefined && max < min || months !== undefined && (months < 1 || months > 36 || publishedPeriod && publishedPeriod !== "month")) return fallback;
  return { ...fallback, min, ...(max !== undefined ? { max } : {}), ...(match.currency ? { currency: "CNY" } : {}),
    period: publishedPeriod ?? (months ? "month" : "unknown"), ...(months ? { monthsPerYear: months } : {}) };
}

/** Structured interpretations of visible card text; tax and guaranteed pay stay unknown. */
export function parseDisclosedCardFields(card: { title: string; locationText?: string; salaryText?: string }): Pick<SourceJobRecord,
  "locations" | "compensations" | "workMode" | "employmentType"> {
  const labels = [...card.title.matchAll(/[[【(（]([^\]】)）]{1,40})[\]】)）]/gu)].map(match => match[1]!.trim());
  const location = card.locationText?.trim();
  const parts = location ? location.split(/\s*[·;；、|]\s*/u).filter(Boolean) : [];
  const modes = [...labels, ...parts];
  const remote = modes.some(label => remoteLabels.test(label));
  const hybrid = modes.some(label => hybridLabels.test(label));
  const disclosed = parts.filter(label => !remoteLabels.test(label) && !hybridLabels.test(label));
  const place = disclosed.length === parts.length ? location : disclosed.join(" · ");
  return {
    locations: place ? sourcePlaces(place) : location ? [{ raw: location }] : [],
    compensations: card.salaryText ? [disclosedPay(card.salaryText)] : [],
    workMode: remote && !hybrid ? "remote" : hybrid && !remote ? "hybrid" : "unknown",
    employmentType: internPosition.test(card.title) ? "internship" : "unknown",
  };
}
