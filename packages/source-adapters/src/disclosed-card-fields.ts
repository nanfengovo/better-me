import type { SourceJobRecord, SourceRecordCompensation } from "./contracts.js";
import { disclosedEmploymentType } from "./adapters/common.js";
import { sourcePlaces } from "./source-country.js";

const remoteLabels = /^(?:fully remote|remote(?: only| work)?|全远程|完全远程|远程(?:办公|工作)?|可远程)$/i;
const hybridLabels = /^(?:hybrid(?: work)?|混合办公|混合工作)$/i;
const nonLocationBracketLabel = /\d|薪|k|万|元|急招|急聘|校招|社招|实习|全职|兼职|内推|双休|五险|高薪|直招/i;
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
  let locations = place ? sourcePlaces(place) : location ? [{ raw: location }] : [];
  if (!locations.length) {
    // Liepin and similar domestic cards sometimes disclose city/district only in a title bracket (e.g. "【上海】", "【大同-平城区】").
    for (const label of labels) {
      if (!label || label.length > 24 || remoteLabels.test(label) || hybridLabels.test(label) || nonLocationBracketLabel.test(label)) continue;
      const parsed = sourcePlaces(label);
      if (parsed.length > 0 && parsed.every(entry => Boolean(entry.city || entry.countryCode))) {
        locations = parsed;
        break;
      }
    }
  }
  return {
    locations,
    compensations: card.salaryText ? [disclosedPay(card.salaryText)] : [],
    workMode: remote && !hybrid ? "remote" : hybrid && !remote ? "hybrid" : "unknown",
    employmentType: disclosedEmploymentType(card.title),
  };
}
