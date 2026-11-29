import { z } from "zod";
import type { JobSearchItem } from "./query.js";

export const SalaryBandSchema = z.enum(["<10k", "10-20k", "20-30k", "30-50k", ">50k", "negotiable"]);

export function validSalaryBounds(amount: { min?: number; max?: number }): boolean {
  return (amount.min !== undefined || amount.max !== undefined) && [amount.min, amount.max].every(value => value === undefined || (Number.isFinite(value) && value >= 0)) && !(amount.min !== undefined && amount.max !== undefined && amount.min > amount.max);
}
export function salaryRaw(item: JobSearchItem): string {
  return (item.salary?.raw || (item.salaryCandidates.length === 1 ? item.salaryCandidates[0]?.raw : "") || "").trim();
}
export function corruptSalary(raw: string): boolean { return /[\p{Co}\uFFFD]/u.test(raw) || [...raw].some(character => character.codePointAt(0)! < 32); }
function salaryCandidate(item: JobSearchItem) {
  return item.salaryCandidates.find(entry => entry.compensationId === item.salary?.compensationId) ?? (item.salaryCandidates.length === 1 ? item.salaryCandidates[0] : undefined);
}

const NON_CNY_CURRENCY_RE =
  /\b(?:USD|EUR|GBP|AUD|CAD|SGD|HKD|JPY|KRW|INR|TWD|CHF|SEK|NOK|DKK|NZD|BRL)\b|US\$|HK\$|NT\$|JP[¥￥]|[$€£]|美元|美金|港币|港元|欧元|英镑|日元|円|韩元|新台币|瑞郎/i;

const DOMESTIC_CN_SOURCE_RE = /(?:51job|liepin|boss|zhaopin|tencent|lagou|shixiseng)/i;
const SUB_MONTHLY_PERIOD_RE = /(?:[/／]|每|按)\s*(?:小时|时|天|日|周)|[时日周]薪|\/(?:hour|hr|day|week)\b/i;

export function isCnySalary(item: JobSearchItem, raw: string): boolean {
  const knownCurrency = item.salary?.originalAnnual?.currency ?? salaryCandidate(item)?.originalAnnual?.currency;
  if (knownCurrency) {
    return knownCurrency.toUpperCase() === "CNY";
  }
  if (NON_CNY_CURRENCY_RE.test(raw)) return false;
  if (/[¥￥]|CNY|RMB|人民币|[万千]|\d\s*元|\d{1,2}\s*薪/i.test(raw)) return true;
  if (
    /\d+(?:\.\d+)?\s*[kK](?![a-zA-Z])/.test(raw)
    && item.locations?.some((loc) => loc.countryCode === "CN")
    && item.sources?.some((src) => DOMESTIC_CN_SOURCE_RE.test(src.sourceId))
  ) {
    return true;
  }
  return false;
}

function scaleAmountToK(value: number, unit: string): number {
  const normalized = unit.trim().toLowerCase();
  if (normalized === "万" || normalized === "万元") return value * 10;
  if (normalized === "元") return Math.round((value / 1000) * 1000) / 1000;
  // "k" | "千"
  return value;
}

/**
 * Monthly salary parsed in k RMB (e.g. 15k-30k)
 */
export function parseSalaryToMonthlyK(item: JobSearchItem): {
  minK?: number;
  maxK?: number;
  isNegotiable: boolean;
} {
  if (item.salarySelection === "ambiguous" || item.salary?.verification === "conflicting") return { isNegotiable: false };
  // 1. Normalized cnyAnnual
  if (item.salary?.cnyAnnual && validSalaryBounds(item.salary.cnyAnnual)) {
    const { min, max } = item.salary.cnyAnnual;
    const minK = min !== undefined ? Math.round(min / 1200) / 10 : undefined;
    const maxK = max !== undefined ? Math.round(max / 1200) / 10 : undefined;
    if (minK !== undefined || maxK !== undefined) {
      return { minK, maxK, isNegotiable: false };
    }
  }

  // 2. Raw candidates
  const raw = salaryRaw(item);
  if (!raw || corruptSalary(raw)) return { isNegotiable: false };
  if (/面议|协商/.test(raw) && !/\d/.test(raw)) return { isNegotiable: true };
  if (!isCnySalary(item, raw) || SUB_MONTHLY_PERIOD_RE.test(raw)) return { isNegotiable: false };

  const explicitAnnual = /年|\/year|\/yr\b/i.test(raw);
  const explicitMonthly = /月|\/month|\/mo\b|\d{1,2}\s*薪/i.test(raw);

  // Pattern A & B unified: "1.5-3万", "1.5-3万元", "10-20k", "5000-8000元/月", "8千-1.5万", "8k-1.5万"
  const rangeMatch = /(\d+(?:\.\d+)?)\s*(万元|万|千|元|[kK])?\s*[-~至到–—]\s*(\d+(?:\.\d+)?)\s*(万元|万|千|元|[kK])/.exec(raw);
  if (rangeMatch && rangeMatch[1] && rangeMatch[3] && rangeMatch[4]) {
    const highUnit = rangeMatch[4];
    const lowUnit = rangeMatch[2] || highUnit;
    let low = scaleAmountToK(parseFloat(rangeMatch[1]), lowUnit);
    let high = scaleAmountToK(parseFloat(rangeMatch[3]), highUnit);
    if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) {
      return { isNegotiable: false };
    }
    // Reject bare small 元 amounts without explicit 月/年 (e.g. "200-300元" intern daily pay)
    if (!explicitMonthly && !explicitAnnual && highUnit === "元" && high < 1) {
      return { isNegotiable: false };
    }
    const inferredAnnualWan = !explicitMonthly && !explicitAnnual && /万/.test(highUnit) && low >= 120;
    if (explicitAnnual || inferredAnnualWan) {
      low = Math.round((low / 12) * 10) / 10;
      high = Math.round((high / 12) * 10) / 10;
    }
    return { minK: low, maxK: high, isNegotiable: false };
  }

  // Pattern C: "20k以上" / "20k+" / "2万元以上" / "8000元以上"
  const plusMatch = /(\d+(?:\.\d+)?)\s*(万元|万|千|元|[kK])\s*(?:以上|\+|起)/.exec(raw);
  if (plusMatch && plusMatch[1] && plusMatch[2]) {
    const unit = plusMatch[2];
    let val = scaleAmountToK(parseFloat(plusMatch[1]), unit);
    if (!Number.isFinite(val)) return { isNegotiable: false };
    if (!explicitMonthly && !explicitAnnual && unit === "元" && val < 1) return { isNegotiable: false };
    const inferredAnnualWan = !explicitMonthly && !explicitAnnual && /万/.test(unit) && val >= 120;
    if (explicitAnnual || inferredAnnualWan) val = Math.round((val / 12) * 10) / 10;
    return { minK: val, isNegotiable: false };
  }

  return { isNegotiable: false };
}

/**
 * Filter match: 按薪资
 */
export function matchCardSalary(item: JobSearchItem, filter: string): boolean {
  if (!filter || filter === "ALL") return true;
  const parsed = parseSalaryToMonthlyK(item);
  if (filter === "negotiable") {
    return parsed.isNegotiable;
  }
  if (parsed.isNegotiable || (parsed.minK === undefined && parsed.maxK === undefined)) {
    return false;
  }
  const minK = parsed.minK ?? parsed.maxK ?? 0;
  const maxK = parsed.maxK ?? parsed.minK ?? 9999;

  switch (filter) {
    case "<10k":
      return minK < 10;
    case "10-20k":
      return !(maxK < 10 || minK > 20);
    case "20-30k":
      return !(maxK < 20 || minK > 30);
    case "30-50k":
      return !(maxK < 30 || minK > 50);
    case ">50k":
      return maxK >= 50 || minK >= 50;
    default:
      return true;
  }
}
