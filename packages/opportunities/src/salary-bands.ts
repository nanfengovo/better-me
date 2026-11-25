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
export function isCnySalary(item: JobSearchItem, raw: string): boolean {
  if (/USD|EUR|GBP|AUD|CAD|SGD|HKD|US\$|[$€£]|美元|港币|欧元/i.test(raw)) return false;
  return (item.salary?.originalAnnual?.currency ?? salaryCandidate(item)?.originalAnnual?.currency) === "CNY" || /[¥￥]|CNY|RMB|人民币/i.test(raw);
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
  if (!isCnySalary(item, raw) || !/月|年|\/month|\/year/i.test(raw)) return { isNegotiable: false };

  const isAnnual = /年|\/year/i.test(raw);

  // Pattern A: "1.5-3万" or "1.5-3万·13薪" or "10-20k"
  const rangeMatch = /(\d+(?:\.\d+)?)\s*[-~至到]\s*(\d+(?:\.\d+)?)\s*([kK千万元])/.exec(raw);
  if (rangeMatch && rangeMatch[1] && rangeMatch[2] && rangeMatch[3]) {
    let low = parseFloat(rangeMatch[1]);
    let high = parseFloat(rangeMatch[2]);
    const unit = rangeMatch[3];
    if (unit === "万") {
      low *= 10;
      high *= 10;
    }
    if (isAnnual) {
      low = Math.round((low / 12) * 10) / 10;
      high = Math.round((high / 12) * 10) / 10;
    }
    return { minK: low, maxK: high, isNegotiable: false };
  }

  // Pattern B: "8千-1.5万"
  const mixedMatch = /(\d+(?:\.\d+)?)\s*千\s*[-~至到]\s*(\d+(?:\.\d+)?)\s*万/.exec(raw);
  if (mixedMatch && mixedMatch[1] && mixedMatch[2]) {
    let low = parseFloat(mixedMatch[1]);
    let high = parseFloat(mixedMatch[2]) * 10;
    if (isAnnual) {
      low = Math.round((low / 12) * 10) / 10;
      high = Math.round((high / 12) * 10) / 10;
    }
    return { minK: low, maxK: high, isNegotiable: false };
  }

  // Pattern C: "20k以上" / "20k+"
  const plusMatch = /(\d+(?:\.\d+)?)\s*([kK万])\s*(?:以上|\+|起)/.exec(raw);
  if (plusMatch && plusMatch[1] && plusMatch[2]) {
    let val = parseFloat(plusMatch[1]);
    if (plusMatch[2] === "万") val *= 10;
    if (isAnnual) val = Math.round((val / 12) * 10) / 10;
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
