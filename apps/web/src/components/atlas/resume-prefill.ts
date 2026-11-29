import type { FactBase } from "@better-me/core";
import type { ProjectedResume } from "@better-me/core";
import { matchDisclosedChinaCities, getChinaProvinces, type ChinaRegionSelection } from "./china-regions";

export type ResumePrefillSuggestion = {
  hasResumeData: boolean;
  targetRole: string;
  locationName: string;
  mode: "domestic" | "global";
  chinaSelection: ChinaRegionSelection;
  countryCode?: string;
  skills: string[];
  salaryMinWan?: string;
  summaryLabel: string;
};

const PURE_REMOTE_LOCATION_RE =
  /^(?:(?:fully|100%|global|worldwide|anywhere|all|全|完全|纯|可)?\s*(?:remote|wfh|work\s+from\s+home|远程(?:办公)?|居家(?:办公)?|在线办公|不限(?:地区|城市|地点)?)(?:\s*[-/|·•:：]?\s*(?:global|worldwide|anywhere|全球|不限|海外|国内))?(?:\s*[(（][^()（）]{1,40}[)）])?)$/iu;

const HK_REGION_RE = /香港|Hong\s+Kong|(?:^|[^A-Za-z])HK(?:$|[^A-Za-z])/i;
const MO_REGION_RE = /澳门|Macau|Macao|(?:^|[^A-Za-z])MO(?:$|[^A-Za-z])/i;
const TW_REGION_RE = /台湾|Taiwan|(?:^|[^A-Za-z])TW(?:$|[^A-Za-z])/i;
const PRIVATE_OR_CONTACT_RE = /[\r\n@]|https?:\/\/|www\.|(?:\d[\s()-]*){7}/i;

/**
 * Extracts sensible search defaults and keyword chips from active resume and FactBase.
 * When a ProjectedResume is provided, role, location, and skills strictly respect its active
 * edition projection so hidden/unselected FactBase experiences or fields never leak.
 * Everything is local-first and strictly non-destructive.
 */
export function extractResumePrefill(
  resume?: ProjectedResume | null,
  factBase?: FactBase | null,
): ResumePrefillSuggestion {
  // 1. Target Role (respect projected resume edition when present)
  const legacyHeader = (resume as { header?: { targetRole?: string; location?: string } } | null | undefined)?.header;
  const roleFromResume = resume?.profile?.targetRoles?.[0]?.trim() || legacyHeader?.targetRole?.trim();
  const resumeExpTitle = resume?.experiences?.[0]?.title?.trim();

  const roleFromFactBase = !resume ? factBase?.profile?.targetRoles?.[0] : undefined;
  const roleFromFactZh = typeof roleFromFactBase === "object"
    ? (roleFromFactBase.zh || roleFromFactBase.en)?.trim()
    : typeof roleFromFactBase === "string"
      ? (roleFromFactBase as string).trim()
      : undefined;

  const factExpTitle = !resume ? factBase?.experiences?.[0]?.title : undefined;
  const factExpTitleStr = typeof factExpTitle === "object"
    ? (factExpTitle.zh || factExpTitle.en)?.trim()
    : typeof factExpTitle === "string"
      ? (factExpTitle as string).trim()
      : undefined;

  const targetRole = resume
    ? (roleFromResume || resumeExpTitle || "")
    : (roleFromFactZh || factExpTitleStr || "");

  // 2. Location (respect projected resume edition when present)
  const locFromResume = resume?.profile?.location?.trim() || legacyHeader?.location?.trim();
  const locFromFact = !resume ? factBase?.profile?.location : undefined;
  const locFromFactStr = typeof locFromFact === "object"
    ? (locFromFact.zh || locFromFact.en)?.trim()
    : typeof locFromFact === "string"
      ? (locFromFact as string).trim()
      : undefined;

  const rawLocation = resume ? (locFromResume || "") : (locFromFactStr || "");

  let mode: "domestic" | "global" = "domestic";
  let chinaSelection: ChinaRegionSelection = {};
  const countryCode: string | undefined = undefined;
  let locationName = rawLocation;

  if (rawLocation) {
    // Handle explicit pure Remote / 远程 disclosures before region matching
    if (PURE_REMOTE_LOCATION_RE.test(rawLocation)) {
      mode = "global";
      chinaSelection = {};
      locationName = rawLocation;
    } else if (HK_REGION_RE.test(rawLocation)) {
      // Check Hong Kong, Macau, Taiwan with non-letter boundaries on 2-letter codes
      mode = "domestic";
      chinaSelection = { provinceCode: "HK" };
      locationName = "中国香港";
    } else if (MO_REGION_RE.test(rawLocation)) {
      mode = "domestic";
      chinaSelection = { provinceCode: "MO" };
      locationName = "中国澳门";
    } else if (TW_REGION_RE.test(rawLocation)) {
      mode = "domestic";
      chinaSelection = { provinceCode: "TW" };
      locationName = "中国台湾";
    } else {
      // Try domestic city matching
      const matches = matchDisclosedChinaCities({ countryCode: "CN", raw: rawLocation });
      if (matches.length > 0 && matches[0]) {
        mode = "domestic";
        const best = matches[0];
        chinaSelection = {
          provinceCode: best.province.code,
          cityCode: best.city.code,
        };
        const rawCityName = best.city.isGrouping ? best.province.name : best.city.name;
        locationName = rawCityName.endsWith("市") || rawCityName.endsWith("区") || rawCityName.endsWith("州") || rawCityName.endsWith("盟")
          ? rawCityName
          : `${rawCityName}市`;
      } else {
        // Check if rawLocation is a province name (e.g. 浙江, 广东), requiring >= 2 chars to avoid empty/single-char false positives
        const provinces = getChinaProvinces();
        const trimmedProvince = rawLocation.replace(/(?:省|市|自治区|特别行政区)$/u, "").trim();
        const foundProvince = trimmedProvince.length >= 2
          ? provinces.find(
              (p) => rawLocation.includes(p.name) || p.name.startsWith(trimmedProvince),
            )
          : undefined;
        if (foundProvince) {
          mode = "domestic";
          chinaSelection = { provinceCode: foundProvince.code };
          locationName = foundProvince.name;
        } else {
          // Overseas or text fallback
          mode = "global";
          locationName = rawLocation;
        }
      }
    }
  }

  // 3. Skills / Tech Stack (derive from active projected resume when present; never leak hidden FactBase experiences)
  const rawSkills: string[] = [];
  if (Array.isArray(resume?.skills)) {
    for (const skillItem of resume.skills as unknown[]) {
      if (typeof skillItem === "string") {
        rawSkills.push(skillItem);
      } else if (skillItem && typeof skillItem === "object") {
        const itemObj = skillItem as Record<string, unknown>;
        if (typeof itemObj.name === "string") {
          rawSkills.push(itemObj.name);
        }
        if (Array.isArray(itemObj.keywords)) {
          for (const kw of itemObj.keywords) {
            if (typeof kw === "string") rawSkills.push(kw);
          }
        }
      }
    }
  }
  if (resume) {
    if (Array.isArray(resume.experiences)) {
      for (const exp of resume.experiences) {
        if (Array.isArray(exp.techStack)) {
          rawSkills.push(...exp.techStack);
        }
        if (Array.isArray(exp.claims)) {
          for (const claim of exp.claims) {
            if (Array.isArray(claim.tags)) {
              rawSkills.push(...claim.tags);
            }
          }
        }
      }
    }
  } else if (factBase?.experiences) {
    for (const exp of factBase.experiences) {
      if (Array.isArray(exp.techStack)) {
        rawSkills.push(...exp.techStack);
      }
      if (Array.isArray(exp.claims)) {
        for (const claim of exp.claims) {
          if (Array.isArray(claim.tags)) {
            rawSkills.push(...claim.tags);
          }
        }
      }
    }
  }

  // Count frequencies, filter and deduplicate
  const freqMap = new Map<string, { label: string; count: number }>();
  for (const s of rawSkills) {
    const str = typeof s === "string" ? s : String(s || "");
    const trimmed = str.trim();
    if (
      !trimmed ||
      trimmed.length > 28 ||
      /^(项目|工作|经验|负责|优化|参与)$/.test(trimmed) ||
      PRIVATE_OR_CONTACT_RE.test(trimmed)
    ) continue;
    const lower = trimmed.toLowerCase();
    const existing = freqMap.get(lower);
    if (existing) {
      existing.count += 1;
    } else {
      freqMap.set(lower, { label: trimmed, count: 1 });
    }
  }

  const sortedSkills = Array.from(freqMap.values())
    .sort((a, b) => b.count - a.count)
    .map((item) => item.label)
    .slice(0, 8);

  // 4. Expected Salary
  let salaryMinWan: string | undefined = undefined;
  const salaryRange = factBase?.profile?.salaryRange;
  if (salaryRange?.minK && salaryRange.minK > 0) {
    // e.g. minK = 25 (25k/mo) -> ~30万/年
    const annualWan = Math.round((salaryRange.minK * 12) / 10);
    if (annualWan > 0) {
      salaryMinWan = String(annualWan);
    }
  }

  const hasResumeData = Boolean(targetRole || locationName || sortedSkills.length > 0);
  const summaryParts: string[] = [];
  if (targetRole) summaryParts.push(targetRole);
  if (locationName) summaryParts.push(locationName);
  if (salaryMinWan) summaryParts.push(`期望年薪 ≥ ${salaryMinWan}万`);

  return {
    hasResumeData,
    targetRole,
    locationName,
    mode,
    chinaSelection,
    countryCode,
    skills: sortedSkills,
    salaryMinWan,
    summaryLabel: summaryParts.join(" · ") || "未提供简历画像",
  };
}
