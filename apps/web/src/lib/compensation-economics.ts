/**
 * Pure deterministic compensation, China 7-bracket IIT, year-end bonus cliff optimizer,
 * RSU/ESPP/ESOP vesting, and true post-tax net hourly rate engine.
 * Shared across Studio #19, #20 reviewed presets, and Offer projections.
 */

export type CompensationCityId = "shanghai" | "suzhou_sip" | "beijing" | "shenzhen" | "hangzhou";

export interface CitySocialPreset {
  id: CompensationCityId;
  labelZh: string;
  labelEn: string;
  socialCapMonthly: number;
  socialFloorMonthly: number;
  pensionRate: number;
  medicalRate: number;
  unemploymentRate: number;
  housingFundRate: number;
  defaultSupplementalFundRate: number;
}

export const CITY_SOCIAL_PRESETS: Record<CompensationCityId, CitySocialPreset> = {
  shanghai: {
    id: "shanghai",
    labelZh: "上海（7% 公积金 + 可选补充 5%）",
    labelEn: "Shanghai (7% fund + opt 5%)",
    socialCapMonthly: 36921,
    socialFloorMonthly: 7384,
    pensionRate: 0.08,
    medicalRate: 0.02,
    unemploymentRate: 0.005,
    housingFundRate: 0.07,
    defaultSupplementalFundRate: 0.05,
  },
  suzhou_sip: {
    id: "suzhou_sip",
    labelZh: "苏州工业园区（12% 公积金）",
    labelEn: "Suzhou SIP (12% fund)",
    socialCapMonthly: 34700,
    socialFloorMonthly: 4879,
    pensionRate: 0.08,
    medicalRate: 0.02,
    unemploymentRate: 0.005,
    housingFundRate: 0.12,
    defaultSupplementalFundRate: 0,
  },
  beijing: {
    id: "beijing",
    labelZh: "北京（12% 公积金）",
    labelEn: "Beijing (12% fund)",
    socialCapMonthly: 35283,
    socialFloorMonthly: 6821,
    pensionRate: 0.08,
    medicalRate: 0.02,
    unemploymentRate: 0.005,
    housingFundRate: 0.12,
    defaultSupplementalFundRate: 0,
  },
  shenzhen: {
    id: "shenzhen",
    labelZh: "深圳（7%–12% 公积金）",
    labelEn: "Shenzhen (7%-12% fund)",
    socialCapMonthly: 34860,
    socialFloorMonthly: 3523,
    pensionRate: 0.08,
    medicalRate: 0.02,
    unemploymentRate: 0.003,
    housingFundRate: 0.07,
    defaultSupplementalFundRate: 0.05,
  },
  hangzhou: {
    id: "hangzhou",
    labelZh: "杭州（12% 公积金）",
    labelEn: "Hangzhou (12% fund)",
    socialCapMonthly: 35283,
    socialFloorMonthly: 4812,
    pensionRate: 0.08,
    medicalRate: 0.02,
    unemploymentRate: 0.005,
    housingFundRate: 0.12,
    defaultSupplementalFundRate: 0,
  },
};

const ANNUAL_IIT_BRACKETS: ReadonlyArray<{ upTo: number; rate: number; quickDeduction: number }> = [
  { upTo: 36_000, rate: 0.03, quickDeduction: 0 },
  { upTo: 144_000, rate: 0.10, quickDeduction: 2_520 },
  { upTo: 300_000, rate: 0.20, quickDeduction: 16_920 },
  { upTo: 420_000, rate: 0.25, quickDeduction: 31_920 },
  { upTo: 660_000, rate: 0.30, quickDeduction: 52_920 },
  { upTo: 960_000, rate: 0.35, quickDeduction: 85_920 },
  { upTo: Number.POSITIVE_INFINITY, rate: 0.45, quickDeduction: 181_920 },
];

const MONTHLY_BONUS_BRACKETS: ReadonlyArray<{
  annualThreshold: number;
  upToMonthly: number;
  rate: number;
  quickDeduction: number;
}> = [
  { annualThreshold: 0, upToMonthly: 3_000, rate: 0.03, quickDeduction: 0 },
  { annualThreshold: 36_000, upToMonthly: 12_000, rate: 0.10, quickDeduction: 210 },
  { annualThreshold: 144_000, upToMonthly: 25_000, rate: 0.20, quickDeduction: 1_410 },
  { annualThreshold: 300_000, upToMonthly: 35_000, rate: 0.25, quickDeduction: 2_660 },
  { annualThreshold: 420_000, upToMonthly: 55_000, rate: 0.30, quickDeduction: 4_410 },
  { annualThreshold: 660_000, upToMonthly: 80_000, rate: 0.35, quickDeduction: 7_160 },
  { annualThreshold: 960_000, upToMonthly: Number.POSITIVE_INFINITY, rate: 0.45, quickDeduction: 15_160 },
];

export function computeComprehensiveAnnualTax(annualTaxableIncome: number): {
  tax: number;
  marginalRate: number;
} {
  const taxable = Math.max(0, annualTaxableIncome);
  if (taxable <= 0) return { tax: 0, marginalRate: 0.03 };
  const bracket = ANNUAL_IIT_BRACKETS.find((b) => taxable <= b.upTo) ?? ANNUAL_IIT_BRACKETS[ANNUAL_IIT_BRACKETS.length - 1]!;
  return {
    tax: Math.max(0, taxable * bracket.rate - bracket.quickDeduction),
    marginalRate: bracket.rate,
  };
}

export function computeSeparateBonusTax(bonusGross: number): {
  tax: number;
  rate: number;
  cliffWarning: { threshold: number; excessAmount: number; netGainIfTrimmedToThreshold: number } | null;
} {
  const bonus = Math.max(0, bonusGross);
  if (bonus <= 0) return { tax: 0, rate: 0, cliffWarning: null };
  const avgMonthly = bonus / 12;
  const idx = MONTHLY_BONUS_BRACKETS.findIndex((b) => avgMonthly <= b.upToMonthly);
  const resolvedIdx = idx === -1 ? MONTHLY_BONUS_BRACKETS.length - 1 : idx;
  const bracket = MONTHLY_BONUS_BRACKETS[resolvedIdx]!;
  const tax = Math.max(0, bonus * bracket.rate - bracket.quickDeduction);
  const netAfterTax = bonus - tax;

  let cliffWarning: { threshold: number; excessAmount: number; netGainIfTrimmedToThreshold: number } | null = null;
  if (resolvedIdx > 0) {
    const prevBracket = MONTHLY_BONUS_BRACKETS[resolvedIdx - 1]!;
    const threshold = bracket.annualThreshold;
    const thresholdTax = Math.max(0, threshold * prevBracket.rate - prevBracket.quickDeduction);
    const thresholdNet = threshold - thresholdTax;
    if (thresholdNet > netAfterTax) {
      cliffWarning = {
        threshold,
        excessAmount: Math.round(bonus - threshold),
        netGainIfTrimmedToThreshold: Math.round(thresholdNet - netAfterTax),
      };
    }
  }

  return { tax, rate: bracket.rate, cliffWarning };
}

export interface CompensationPackageInput {
  monthlyBaseCny: number;
  bonusMonths?: number;
  explicitAnnualBonusCny?: number;
  bonusRealizationRate?: number;
  city?: CompensationCityId;
  supplementalFundRate?: number;
  specialDeductionMonthlyCny?: number;
  annualRsuGrossCny?: number;
  signOnCny?: number;
  weeklyHours?: number;
  commuteOneWayMinutes?: number;
  monthlyRentCny?: number;
}

export interface CompensationEconomicsResult {
  city: CitySocialPreset;
  monthlyBaseCny: number;
  realizedBonusCny: number;
  annualGrossCashCny: number;
  monthlyPersonalSocialCny: number;
  monthlyPersonalFundCny: number;
  monthlyEmployerFundCny: number;
  annualDualSideFundCny: number;
  separateModeTotalTaxCny: number;
  combinedModeTotalTaxCny: number;
  optimalTaxMode: "separate" | "combined";
  optimalTaxSavingsCny: number;
  optimalTotalTaxCny: number;
  cliffWarning: { threshold: number; excessAmount: number; netGainIfTrimmedToThreshold: number } | null;
  monthlyNetCashAvgCny: number;
  annualNetCashCny: number;
  annualRsuNetCny: number;
  annualTotalCompNetWithFundCny: number;
  annualDisposableAfterRentCny: number;
  annualWorkAndCommuteHours: number;
  trueNetHourlyCashCny: number;
  trueNetHourlyTotalValueCny: number;
}

export function evaluateCompensationPackage(input: CompensationPackageInput): CompensationEconomicsResult {
  const preset = CITY_SOCIAL_PRESETS[input.city ?? "shanghai"];
  const monthlyBase = Math.max(0, input.monthlyBaseCny);
  const bonusRealization = Math.min(1.5, Math.max(0, input.bonusRealizationRate ?? 1));
  const rawBonus =
    input.explicitAnnualBonusCny !== undefined
      ? Math.max(0, input.explicitAnnualBonusCny)
      : monthlyBase * Math.max(0, (input.bonusMonths ?? 15) - 12) * bonusRealization;
  const signOn = Math.max(0, input.signOnCny ?? 0);
  const realizedBonusCny = rawBonus + signOn;

  const clampedBase = Math.min(preset.socialCapMonthly, Math.max(preset.socialFloorMonthly, monthlyBase));
  const effectiveBase = monthlyBase <= 0 ? 0 : clampedBase;
  const suppFundRate = Math.min(0.12, Math.max(0, input.supplementalFundRate ?? preset.defaultSupplementalFundRate));
  const totalFundRate = Math.min(0.24, preset.housingFundRate + suppFundRate);

  const monthlyPersonalSocialOnly =
    effectiveBase * (preset.pensionRate + preset.medicalRate + preset.unemploymentRate);
  const monthlyPersonalFundCny = effectiveBase * totalFundRate;
  const monthlyEmployerFundCny = effectiveBase * totalFundRate;
  const monthlyPersonalSocialCny = monthlyPersonalSocialOnly + monthlyPersonalFundCny;
  const annualDualSideFundCny = Math.round((monthlyPersonalFundCny + monthlyEmployerFundCny) * 12);

  const specialDeductionAnnual = Math.max(0, input.specialDeductionMonthlyCny ?? 1_500) * 12;
  const annualBaseGross = monthlyBase * 12;
  const annualPersonalSocialTotal = monthlyPersonalSocialCny * 12;
  const annualStandardDeduction = 60_000;

  const salaryTaxableAnnual = Math.max(
    0,
    annualBaseGross - annualPersonalSocialTotal - annualStandardDeduction - specialDeductionAnnual,
  );
  const salaryOnlyTax = computeComprehensiveAnnualTax(salaryTaxableAnnual);
  const separateBonus = computeSeparateBonusTax(realizedBonusCny);
  const separateModeTotalTaxCny = Math.round(salaryOnlyTax.tax + separateBonus.tax);

  const combinedTaxableAnnual = Math.max(
    0,
    annualBaseGross + realizedBonusCny - annualPersonalSocialTotal - annualStandardDeduction - specialDeductionAnnual,
  );
  const combinedTax = computeComprehensiveAnnualTax(combinedTaxableAnnual);
  const combinedModeTotalTaxCny = Math.round(combinedTax.tax);

  const optimalTaxMode: "separate" | "combined" =
    separateModeTotalTaxCny <= combinedModeTotalTaxCny ? "separate" : "combined";
  const optimalTotalTaxCny = Math.min(separateModeTotalTaxCny, combinedModeTotalTaxCny);
  const optimalTaxSavingsCny = Math.abs(separateModeTotalTaxCny - combinedModeTotalTaxCny);

  const annualGrossCashCny = Math.round(annualBaseGross + realizedBonusCny);
  const annualNetCashCny = Math.max(0, Math.round(annualGrossCashCny - annualPersonalSocialTotal - optimalTotalTaxCny));
  const monthlyNetCashAvgCny = Math.round(annualNetCashCny / 12);

  // Listed MNC RSU vesting is taxed separately under comprehensive wage rules in China;
  // compute marginal post-tax RSU realization honestly.
  const annualRsuGross = Math.max(0, input.annualRsuGrossCny ?? 0);
  const rsuTax = computeSeparateBonusTax(annualRsuGross).tax;
  const annualRsuNetCny = Math.max(0, Math.round(annualRsuGross - rsuTax));

  const annualTotalCompNetWithFundCny = annualNetCashCny + annualRsuNetCny + Math.round(monthlyEmployerFundCny * 12);
  const annualRent = Math.max(0, input.monthlyRentCny ?? 0) * 12;
  const annualDisposableAfterRentCny = annualNetCashCny + annualRsuNetCny - annualRent;

  const weeklyHours = Math.max(10, input.weeklyHours ?? 40);
  const commuteOneWayMinutes = Math.max(0, input.commuteOneWayMinutes ?? 0);
  const annualWorkAndCommuteHours = Math.max(1, weeklyHours * 50 + (commuteOneWayMinutes / 60) * 2 * 240);

  return {
    city: preset,
    monthlyBaseCny: Math.round(monthlyBase),
    realizedBonusCny: Math.round(realizedBonusCny),
    annualGrossCashCny,
    monthlyPersonalSocialCny: Math.round(monthlyPersonalSocialCny),
    monthlyPersonalFundCny: Math.round(monthlyPersonalFundCny),
    monthlyEmployerFundCny: Math.round(monthlyEmployerFundCny),
    annualDualSideFundCny,
    separateModeTotalTaxCny,
    combinedModeTotalTaxCny,
    optimalTaxMode,
    optimalTaxSavingsCny,
    optimalTotalTaxCny,
    cliffWarning: optimalTaxMode === "separate" ? separateBonus.cliffWarning : null,
    monthlyNetCashAvgCny,
    annualNetCashCny,
    annualRsuNetCny,
    annualTotalCompNetWithFundCny,
    annualDisposableAfterRentCny,
    annualWorkAndCommuteHours: Math.round(annualWorkAndCommuteHours),
    trueNetHourlyCashCny: Math.round(annualNetCashCny / annualWorkAndCommuteHours),
    trueNetHourlyTotalValueCny: Math.round(annualTotalCompNetWithFundCny / annualWorkAndCommuteHours),
  };
}
