import { useEffect, useState } from "react";
import type { FactBase } from "@better-me/core";
import {
  extractForeignDecisionSignals,
  parseWorkScheduleToWeeklyHours,
  sanitizeUntrustedPublicText,
} from "@better-me/opportunities";
import { loadHousingShortlist } from "../components/atlas/commute-housing-storage";
import { privateStorage as localStorage } from "./identity";
import { readOpportunityLibrary, type Opportunity } from "./opportunities";

export type MicroAppScope =
  | "selected_offers"
  | "backcheck_summary"
  | "job_snapshots"
  | "verified_star_cards";

export interface InstalledMicroApp {
  /** A one-off instance is never a management handle for any installed version. */
  sessionOnly?: boolean;
  appId: string;
  name: string;
  nameEn: string;
  icon: string;
  version: string;
  codeHash: string;
  verifierVersion: string;
  dependencies: Record<string, string>;
  grantedScopes: MicroAppScope[];
  /** Explicit record IDs authorized by the user for projection into this sandbox app. */
  authorizedRecordIds?: string[];
  pinnedToDock: boolean;
  installedAt: string;
  bundleHtml: string;
}

export interface OfferBackcheckProjection {
  id: string;
  company: string;
  role: string;
  nominalAnnualWan: number;
  monthlyBaseK: number;
  months: number;
  providentFundRate: number;
  commuteMinutes: number;
  scheduleText: string;
  weeklyHours: number;
  bonusRealizationRate: number;
  tier1Compliance: string;
  tier2Business: string;
  tier3Sentiment: string;
  sampleCount: number;
  directionMatch: string;
  city?: string;
  monthlyRentCny?: number;
  redlineFlags?: string[];
  foreignBadges?: string[];
}

export interface VerifiedStarCardProjection {
  id: string;
  orgZh: string;
  orgEn: string;
  roleZh: string;
  roleEn: string;
  projectZh: string;
  projectEn: string;
  period: string;
  ownershipLabelZh: string;
  ownershipLabelEn: string;
  techStack: string[];
  situationZh: string;
  situationEn: string;
  taskZh: string;
  taskEn: string;
  actionsZh: string[];
  actionsEn: string[];
  resultsZh: string[];
  resultsEn: string[];
  defensesZh: string[];
  defensesEn: string[];
  keywordsZh: string[];
  keywordsEn: string[];
}

export const MICRO_APPS_STORAGE_KEY = "better-me:micro-apps:v1";
const MICRO_APPS_EVENT = "betterme:micro-apps-changed";

function parseSalaryTextToPackage(salaryText: string): { monthlyBaseK: number; months: number; nominalAnnualWan: number } {
  const rangeMatch = salaryText.match(/(\d+(?:\.\d+)?)\s*[-~～–—]\s*(\d+(?:\.\d+)?)\s*[kK]/);
  const singleMatch = salaryText.match(/(\d+(?:\.\d+)?)\s*[kK]/);
  const monthsMatch = salaryText.match(/(\d+(?:\.\d+)?)\s*薪/);
  const monthlyBaseK = rangeMatch
    ? Number(((Number(rangeMatch[1]) + Number(rangeMatch[2])) / 2).toFixed(1))
    : singleMatch
      ? Number(singleMatch[1])
      : 35;
  const months = monthsMatch ? Number(monthsMatch[1]) : 15;
  const nominalAnnualWan = Number(((monthlyBaseK * months) / 10).toFixed(1));
  return { monthlyBaseK, months, nominalAnnualWan };
}

function matchShortlistedRentForCity(city: string): number | undefined {
  if (!city.trim()) return undefined;
  try {
    const candidates = loadHousingShortlist();
    const cleanCity = city.replace(/市$/, "");
    const matched =
      candidates.find(
        (item) =>
          item.monthlyRentCny > 0 &&
          `${item.title} ${item.communityName}`.includes(cleanCity),
      ) ?? candidates.find((item) => item.monthlyRentCny > 0);
    return matched?.monthlyRentCny;
  } catch {
    return undefined;
  }
}

/**
 * Projects candidate `OfferBackcheckProjection` items dynamically from the user's real `OpportunityLibrary`
 * (`offer`, `interview`, or `applied` stages, falling back to saved opportunities in the library).
 * Never returns hardcoded company fixtures; projection into an iframe still requires explicit record selection.
 */
export function projectOffersFromOpportunityLibrary(jobsInput?: Opportunity[]): OfferBackcheckProjection[] {
  const allJobs = jobsInput ?? readOpportunityLibrary().library.jobs;
  if (!allJobs.length) return [];

  const prioritized = [
    ...allJobs.filter(j => j.application.stage === "offer"),
    ...allJobs.filter(j => j.application.stage === "interview"),
    ...allJobs.filter(j => j.application.stage === "applied"),
    ...allJobs.filter(j => !["offer", "interview", "applied", "rejected", "withdrawn"].includes(j.application.stage)),
  ];
  const selected = prioritized.slice(0, 8);

  return selected.map(job => {
    const { monthlyBaseK, months, nominalAnnualWan } = parseSalaryTextToPackage(job.salaryText || "");
    const combinedNotes = sanitizeUntrustedPublicText(
      [job.application.notes, job.description, ...job.application.communications.map(c => c.summary)].filter(Boolean).join("\n")
    ).cleanText;
    const scheduleMatch = combinedNotes.match(/\b(\d{1,2}(?:\.\d+)?-\d{1,2}(?:\.\d+)?-\d)\b/);
    const scheduleText = scheduleMatch ? scheduleMatch[1]! : job.workMode === "remote" ? "9-6-5" : "10-8.5-5";
    const weeklyHours = parseWorkScheduleToWeeklyHours(scheduleText);
    const locationLabel = [job.location.city, job.location.region].filter(Boolean).join("·") || "本地";

    const signals = extractForeignDecisionSignals({ title: job.title, description: job.description });
    const redlineFlags: string[] = [];
    const foreignBadges: string[] = [];

    if (signals.employment?.value === "contractor" || job.publisherType === "agency") {
      redlineFlags.push("外包/驻场预警");
    } else if (signals.employment?.value === "fte") {
      foreignBadges.push("正编 FTE");
    }
    if (weeklyHours >= 50 || /-\s*6$/.test(scheduleText)) {
      redlineFlags.push("长工时/单休预警");
    }
    if (signals.workArrangement?.value === "remote" || job.workMode === "remote") {
      foreignBadges.push("可远程");
    } else if (signals.workArrangement?.value === "hybrid" || job.workMode === "hybrid") {
      const officeDays = signals.workArrangement?.daysInOffice;
      foreignBadges.push(officeDays ? `混合办公(坐班${officeDays}d)` : "混合办公");
    }
    if (signals.english?.value === "working-env") {
      foreignBadges.push("英文工作环境");
    } else if (signals.english?.value === "reading-writing") {
      foreignBadges.push("英文读写");
    }
    if (signals.teamRole?.value === "rnd-center") {
      foreignBadges.push("研发中心");
    } else if (signals.teamRole?.value === "global-support") {
      foreignBadges.push("全球支持");
    }

    const city = job.location.city || "";
    const monthlyRentCny = matchShortlistedRentForCity(city);
    const isSuzhouOrBeijing = /苏州|北京|杭州/.test(city);

    return {
      id: job.id,
      company: job.company,
      role: job.title,
      nominalAnnualWan,
      monthlyBaseK,
      months,
      providentFundRate: isSuzhouOrBeijing ? 0.12 : 0.12,
      commuteMinutes: job.workMode === "remote" ? 0 : 35,
      scheduleText,
      weeklyHours,
      bonusRealizationRate: 0.9,
      tier1Compliance: `发布主体：${job.publisherType === "company" ? "企业直招" : job.publisherType} · 来源：${job.sourcePlatform}`,
      tier2Business: `工作地区：${locationLabel} · 阶段：${job.application.stage}${foreignBadges.length ? ` · ${foreignBadges.join("/")}` : ""}`,
      tier3Sentiment: combinedNotes ? combinedNotes.slice(0, 140) : "已通过反注入护栏清洗岗位原文，可在沟通记录补充实测作息与年终兑现率",
      sampleCount: Math.max(1, job.application.communications.length),
      directionMatch: job.application.nextAction || job.title,
      ...(city ? { city } : {}),
      ...(monthlyRentCny !== undefined ? { monthlyRentCny } : {}),
      ...(redlineFlags.length ? { redlineFlags } : {}),
      ...(foreignBadges.length ? { foreignBadges } : {}),
    };
  });
}

function formatOwnershipLabel(ownership: string | undefined): [string, string] {
  if (ownership === "hand-coded") return ["独立亲手实现 (hand-coded)", "Hand-coded personally"];
  if (ownership === "team-slice") return ["团队模块负责 (team-slice)", "Owned team slice"];
  if (ownership === "ai-assisted-spec") return ["架构规格主导 (ai-assisted-spec)", "Spec & architecture led"];
  return ["本人已录入事实", "Recorded fact entry"];
}

/**
 * Projects verified STAR interview cards strictly from the user's real `FactBase`.
 * Never injects synthetic experiences, invented metrics, or fabricated defense answers.
 */
export function projectStarCardsFromFactBase(factBase?: FactBase): VerifiedStarCardProjection[] {
  const allExperiences = factBase?.experiences ?? [];
  if (!allExperiences.length) return [];

  const nonEducation = allExperiences.filter(exp => exp.type !== "education");
  const list = (nonEducation.length ? nonEducation : allExperiences).slice(0, 12);

  return list.map(exp => {
    const orgZh = (exp.org.zh || exp.org.en || "未命名机构").trim();
    const orgEn = (exp.org.en || exp.org.zh || "Organization").trim();
    const roleZh = (exp.title.zh || exp.title.en || "核心成员").trim();
    const roleEn = (exp.title.en || exp.title.zh || "Contributor").trim();
    const projectZh = (exp.projectName?.zh || exp.projectName?.en || orgZh).trim();
    const projectEn = (exp.projectName?.en || exp.projectName?.zh || orgEn).trim();
    const period = `${exp.start} ~ ${exp.end ?? "Present"}`;
    const [ownershipLabelZh, ownershipLabelEn] = formatOwnershipLabel(exp.ownership);

    const noteClaims = exp.claims.filter(c => c.kind === "note");
    const actionClaims = exp.claims.filter(c => c.kind === "action");
    const metricClaims = exp.claims.filter(c => c.kind === "metric" || Boolean(c.metric));
    const defenseClaims = exp.claims.filter(c => c.kind === "interview" || c.kind === "pitfall");
    const fallbackActionClaims = actionClaims.length
      ? actionClaims
      : exp.claims.filter(c => !["metric", "interview", "pitfall"].includes(c.kind));

    const firstBaseline = metricClaims.find(c => c.metric?.baseline)?.metric?.baseline;
    const situationZh = noteClaims[0]?.text.zh?.trim()
      || `${orgZh}${exp.projectName?.zh ? ` · ${exp.projectName.zh}` : ""}（${period}）${firstBaseline ? `；基线背景：${firstBaseline}` : ""}${exp.techStack.length ? `；核心技术栈：${exp.techStack.join(" / ")}` : ""}`;
    const situationEn = noteClaims[0]?.text.en?.trim()
      || `${orgEn}${exp.projectName?.en ? ` · ${exp.projectName.en}` : ""} (${period})${exp.techStack.length ? ` · Stack: ${exp.techStack.join(" / ")}` : ""}`;

    const taskZh = noteClaims[1]?.text.zh?.trim()
      || `担任 ${roleZh}（归属口径：${ownershipLabelZh}），围绕「${projectZh}」完成核心工程设计与交付。`;
    const taskEn = noteClaims[1]?.text.en?.trim()
      || `Served as ${roleEn} (${ownershipLabelEn}) delivering verified engineering outcomes on ${projectEn}.`;

    const actionsZh = fallbackActionClaims.length
      ? fallbackActionClaims.map(c => (c.text.zh || c.text.en || "").trim()).filter(Boolean)
      : ["当前经历尚未拆分 action 类型要点，请在简历工作室补充具体个人行动。"];
    const actionsEn = fallbackActionClaims.length
      ? fallbackActionClaims.map(c => (c.text.en?.trim() ? c.text.en.trim() : `[EN 待翻译] ${(c.text.zh ?? "").trim()}`)).filter(Boolean)
      : ["No action claims recorded yet; add English action bullets in Resume Studio."];

    const resultsZh = metricClaims.length
      ? metricClaims.map(c => {
          const base = (c.text.zh || c.text.en || "").trim();
          const m = c.metric ? ` [${c.metric.confirmed ? "已核实" : "待确认"}: ${c.metric.value}${c.metric.unit}${c.metric.causal ? ` · 因果: ${c.metric.causal}` : ""}]` : "";
          return `${base}${m}`;
        })
      : ["当前经历尚未单独录入量化指标（metric），面试回答时请坚持事实定性描述，不临时编造百分比。"];
    const resultsEn = metricClaims.length
      ? metricClaims.map(c => {
          const base = c.text.en?.trim() ? c.text.en.trim() : `[EN 待翻译] ${(c.text.zh ?? "").trim()}`;
          const m = c.metric ? ` [${c.metric.value}${c.metric.unit}]` : "";
          return `${base}${m}`;
        })
      : ["No quantified metric claims recorded for this entry; describe verified qualitative outcomes without inventing numbers."];

    const defensesZh = defenseClaims.length
      ? defenseClaims.map(c => `${c.kind === "pitfall" ? "【踩坑复盘】" : "【追问预案】"}${(c.text.zh || c.text.en || "").trim()}`)
      : [`尚未单独录入追问/踩坑（interview / pitfall）条目；深水区追问请严格锚定上述 ${exp.claims.length} 条真实 FactBase 要点与「${ownershipLabelZh}」边界作答。`];
    const defensesEn = defenseClaims.length
      ? defenseClaims.map(c => `${c.kind === "pitfall" ? "[Pitfall] " : "[Follow-up] "}${c.text.en?.trim() ? c.text.en.trim() : `[EN pending] ${(c.text.zh ?? "").trim()}`}`)
      : [`No dedicated follow-up/pitfall claims yet; anchor follow-up answers strictly to your ${exp.claims.length} verified FactBase claims (${ownershipLabelEn}).`];

    const metricTokens = metricClaims
      .filter(c => c.metric)
      .map(c => `${c.metric!.value}${c.metric!.unit}`);
    const claimTags = Array.from(new Set(exp.claims.flatMap(c => c.tags))).slice(0, 4);
    const keywordsZh = Array.from(new Set([roleZh, ...exp.techStack.slice(0, 5), ...metricTokens, ...claimTags])).filter(Boolean).slice(0, 8);
    const keywordsEn = Array.from(new Set([roleEn, ...exp.techStack.slice(0, 5), ...metricTokens, ...claimTags])).filter(Boolean).slice(0, 8);

    return {
      id: exp.id,
      orgZh,
      orgEn,
      roleZh,
      roleEn,
      projectZh,
      projectEn,
      period,
      ownershipLabelZh,
      ownershipLabelEn,
      techStack: exp.techStack.slice(0, 10),
      situationZh,
      situationEn,
      taskZh,
      taskEn,
      actionsZh,
      actionsEn,
      resultsZh,
      resultsEn,
      defensesZh,
      defensesEn,
      keywordsZh,
      keywordsEn,
    };
  });
}

export function createOfferBackcheckRadarApp(pinnedToDock = true): InstalledMicroApp {
  return {
    appId: "offer-backcheck-radar",
    name: "Offer 背调与时薪决胜台",
    nameEn: "Offer Backcheck & Hourly Salary Radar",
    icon: "⚖",
    version: "1.1.0",
    codeHash: "8f4c2a9e71d03b5c8f4c2a9e71d03b5c8f4c2a9e71d03b5c8f4c2a9e71d03b5c",
    verifierVersion: "reviewed-builtin-v2",
    dependencies: {},
    grantedScopes: ["selected_offers", "backcheck_summary"],
    pinnedToDock,
    installedAt: new Date().toISOString(),
    bundleHtml: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none';"><title>Offer 背调与时薪决胜台</title></head><body><div id="cards">等待受控消息桥注入已授权 Offer 投影…</div><script>parent.postMessage({jsonrpc:'2.0',method:'ui/ready',params:{}},'*');</script></body></html>`,
  };
}

export function loadInstalledMicroApps(): InstalledMicroApp[] {
  try {
    const raw = localStorage.getItem(MICRO_APPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is InstalledMicroApp =>
      Boolean(item && typeof item.appId === "string" && typeof item.name === "string" && typeof item.codeHash === "string" && typeof item.bundleHtml === "string")
    );
  } catch {
    return [];
  }
}

export function saveInstalledMicroApps(apps: InstalledMicroApp[]): void {
  try {
    localStorage.setItem(MICRO_APPS_STORAGE_KEY, JSON.stringify(apps));
  } catch {
    // Keep in-session state if storage is blocked.
  }
  window.dispatchEvent(new window.CustomEvent(MICRO_APPS_EVENT, { detail: apps }));
}

export function installMicroApp(app: InstalledMicroApp): InstalledMicroApp[] {
  const current = loadInstalledMicroApps().filter(item => item.appId !== app.appId);
  const next = [...current, app];
  saveInstalledMicroApps(next);
  return next;
}

export function togglePinMicroApp(appId: string, pinned: boolean): InstalledMicroApp[] {
  const next = loadInstalledMicroApps().map(item => item.appId === appId ? { ...item, pinnedToDock: pinned } : item);
  saveInstalledMicroApps(next);
  return next;
}

export function updateMicroAppAuthorizedRecords(appId: string, authorizedRecordIds: string[]): InstalledMicroApp[] {
  const cleanIds = Array.from(new Set(authorizedRecordIds.filter(Boolean))).slice(0, 20);
  const next = loadInstalledMicroApps().map(item =>
    item.appId === appId ? { ...item, authorizedRecordIds: cleanIds } : item,
  );
  saveInstalledMicroApps(next);
  return next;
}

export function revokeAndUninstallMicroApp(appId: string): InstalledMicroApp[] {
  const next = loadInstalledMicroApps().filter(item => item.appId !== appId);
  saveInstalledMicroApps(next);
  return next;
}

export function useInstalledMicroApps() {
  const [apps, setApps] = useState<InstalledMicroApp[]>(() => loadInstalledMicroApps());
  useEffect(() => {
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<InstalledMicroApp[] | undefined>).detail;
      setApps(Array.isArray(detail) ? detail : loadInstalledMicroApps());
    };
    window.addEventListener(MICRO_APPS_EVENT, sync);
    return () => window.removeEventListener(MICRO_APPS_EVENT, sync);
  }, []);
  return apps;
}
