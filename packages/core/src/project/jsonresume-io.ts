import { FactBaseSchema, type Experience, type FactBase } from "../schema/fact.js";
import type { Locale, LocalizedString } from "../schema/locale.js";
import type { ResumeView } from "../schema/resume.js";
import { createDefaultResumeView, projectResume, type ProjectedResume } from "./resume-projection.js";
import { extractMetricFromText } from "../ai/grounding.js";

export interface JsonResumeDocument {
  $schema: string;
  basics: {
    name: string;
    label?: string;
    email?: string;
    phone?: string;
    url?: string;
    summary?: string;
    location?: { city?: string };
    profiles?: Array<{ network: string; url: string }>;
  };
  work?: Array<{
    name: string;
    position: string;
    startDate: string;
    endDate?: string;
    url?: string;
    highlights?: string[];
    keywords?: string[];
  }>;
  projects?: Array<{
    name: string;
    description?: string;
    roles?: string[];
    startDate?: string;
    endDate?: string;
    url?: string;
    highlights?: string[];
    keywords?: string[];
  }>;
  education?: Array<{
    institution: string;
    area?: string;
    studyType?: string;
    startDate?: string;
    endDate?: string;
  }>;
  skills?: Array<{
    name: string;
    keywords: string[];
  }>;
}

export interface JsonResumeImportDiagnostics {
  factBase: FactBase;
  unparsedLines: string[];
  warnings: string[];
}

function safeUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function safeEmail(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) ? trimmed : undefined;
}

/**
 * Export an already-projected `ProjectedResume` (respecting visibility filters,
 * selected experiences/claims, and zero-fabrication rules) to standard JSON Resume v1.
 */
export function projectedResumeToJsonResume(projected: ProjectedResume): JsonResumeDocument {
  const { locale, profile, experiences } = projected;
  const sectionVisible = (section: "experience" | "projects" | "education" | "skills" | "summary") =>
    projected.sectionVisibility?.[section] !== false;

  const workExps = sectionVisible("experience") ? experiences.filter((e) => e.type === "work") : [];
  const projectExps = sectionVisible("projects")
    ? experiences.filter((e) => e.type === "opensource" || e.type === "other")
    : [];
  const eduExps = sectionVisible("education") ? experiences.filter((e) => e.type === "education") : [];
  const allSkills = sectionVisible("skills")
    ? [...new Set((projected.skills ?? experiences.flatMap((e) => e.techStack)).map((s) => s.trim()).filter(Boolean))]
    : [];
  const exportedTraits = sectionVisible("summary") ? profile.traits.map((t) => t.trim()).filter(Boolean) : [];

  const safeLinks = profile.links
    .map((link) => {
      const url = safeUrl(link.url);
      return url ? { network: link.label, url } : undefined;
    })
    .filter((entry): entry is { network: string; url: string } => Boolean(entry));

  const doc: JsonResumeDocument = {
    $schema: "https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json",
    basics: {
      name: profile.displayName,
      ...(sectionVisible("summary") && profile.targetRoles[0] ? { label: profile.targetRoles[0] } : {}),
      ...(profile.email ? { email: profile.email } : {}),
      ...(profile.phone ? { phone: profile.phone } : {}),
      ...(safeLinks[0]?.url ? { url: safeLinks[0].url } : {}),
      ...(profile.headline ? { summary: profile.headline } : {}),
      ...(profile.location ? { location: { city: profile.location } } : {}),
      ...(safeLinks.length > 0 ? { profiles: safeLinks } : {}),
    },
  };

  if (workExps.length > 0) {
    doc.work = workExps.map((exp) => {
      const url = safeUrl(exp.url);
      return {
        name: exp.org,
        position: exp.title,
        startDate: exp.start,
        ...(exp.end ? { endDate: exp.end } : {}),
        ...(url ? { url } : {}),
        highlights: exp.claims.map((c) => c.text.trim()).filter(Boolean),
        ...(exp.techStack.length > 0 ? { keywords: exp.techStack } : {}),
      };
    });
  }

  if (projectExps.length > 0) {
    doc.projects = projectExps.map((exp) => {
      const url = safeUrl(exp.url);
      return {
        name: exp.projectName || exp.org,
        roles: [exp.title].filter(Boolean),
        startDate: exp.start,
        ...(exp.end ? { endDate: exp.end } : {}),
        ...(url ? { url } : {}),
        highlights: exp.claims.map((c) => c.text.trim()).filter(Boolean),
        ...(exp.techStack.length > 0 ? { keywords: exp.techStack } : {}),
      };
    });
  }

  if (eduExps.length > 0) {
    doc.education = eduExps.map((exp) => ({
      institution: exp.org,
      area: exp.title,
      startDate: exp.start,
      ...(exp.end ? { endDate: exp.end } : {}),
    }));
  }

  if (allSkills.length > 0 || exportedTraits.length > 0) {
    doc.skills = [
      ...(allSkills.length > 0 ? [{ name: locale === "en" ? "Technical Skills" : "专业技能", keywords: allSkills }] : []),
      ...(exportedTraits.length > 0 ? [{ name: locale === "en" ? "Core Strengths" : "核心优势", keywords: exportedTraits }] : []),
    ];
  }

  return doc;
}

/**
 * Export a BetterMe FactBase (projected through `view` when provided, or the default ResumeView)
 * to standard JSON Resume v1 (`jsonresume.org`), respecting visibility filters, URL hygiene,
 * and BetterMe's zero-fabrication rule (unconfirmed metrics and private claims are excluded).
 */
export function factBaseToJsonResume(
  factBase: FactBase,
  locale: Locale = "zh",
  view?: ResumeView,
): JsonResumeDocument {
  const effectiveView: ResumeView = view
    ? { ...view, locale: view.locale ?? locale }
    : { ...createDefaultResumeView(factBase), locale };
  const projected = projectResume(factBase, effectiveView);
  return projectedResumeToJsonResume(projected);
}

/** Detect whether an arbitrary parsed JSON object looks like a JSON Resume payload (vs a BetterMe backup). */
export function isJsonResumePayload(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if ("factBase" in obj || "resumeViews" in obj) return false;
  return (
    (typeof obj.basics === "object" && obj.basics !== null) ||
    Array.isArray(obj.work) ||
    Array.isArray(obj.education) ||
    Array.isArray(obj.projects)
  );
}

function parseYearMonth(raw: unknown): { value?: string; yearOnly?: boolean } {
  if (typeof raw !== "string") return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const ym = trimmed.match(/((?:19|20)\d{2})[-./](\d{1,2})/);
  if (ym) {
    const month = ym[2]!.padStart(2, "0");
    if (Number(month) >= 1 && Number(month) <= 12) return { value: `${ym[1]}-${month}` };
    return {};
  }
  const yOnly = trimmed.match(/^\s*((?:19|20)\d{2})\s*$/);
  if (yOnly) return { value: `${yOnly[1]}-01`, yearOnly: true };
  return {};
}

function parseOptionalEnd(raw: unknown, start: string): { end: string | null; valid: boolean; yearOnly?: boolean } {
  if (raw === undefined || raw === null) return { end: null, valid: true };
  if (typeof raw !== "string") return { end: null, valid: false };
  const trimmed = raw.trim();
  if (!trimmed || /^(?:present|current|now|至今|在职)$/i.test(trimmed)) return { end: null, valid: true };
  const parsed = parseYearMonth(trimmed);
  if (!parsed.value) return { end: null, valid: false };
  if (parsed.value < start) return { end: null, valid: false };
  return { end: parsed.value, valid: true, ...(parsed.yearOnly ? { yearOnly: true } : {}) };
}

function toLoc(value: string): LocalizedString {
  return { zh: value, ...(value && !/[\u4e00-\u9fa5]/.test(value) ? { en: value } : {}) };
}

function buildImportedClaim(id: string, text: string, now: string) {
  const metric = extractMetricFromText(text);
  return {
    id,
    kind: metric ? ("metric" as const) : ("action" as const),
    text: toLoc(text),
    tags: [] as string[],
    ...(metric ? { metric: { ...metric, confirmed: false } } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Import a standard `jsonresume.org` JSON object into a schema-validated BetterMe `FactBase`
 * plus diagnostics (`unparsedLines`, `warnings`). Never fabricates missing dates, organizations,
 * or job titles, and marks all imported metrics as `confirmed: false`.
 */
export function jsonResumeToFactBaseWithDiagnostics(
  raw: unknown,
  now = new Date().toISOString(),
): JsonResumeImportDiagnostics {
  if (!isJsonResumePayload(raw)) {
    throw new Error("不是有效的 JSON Resume 文件（缺少 basics / work / education 等字段）。");
  }
  const obj = raw;
  const basics = (obj.basics && typeof obj.basics === "object" ? obj.basics : {}) as Record<string, unknown>;
  const name = typeof basics.name === "string" && basics.name.trim() ? basics.name.trim() : "姓名待确认";
  const label = typeof basics.label === "string" ? basics.label.trim() : "";
  const summary = typeof basics.summary === "string" ? basics.summary.trim() : "";
  const email = safeEmail(basics.email);
  const phone = typeof basics.phone === "string" && basics.phone.trim() ? basics.phone.trim() : undefined;
  const locObj = basics.location && typeof basics.location === "object" ? (basics.location as Record<string, unknown>) : undefined;
  const locationText = [locObj?.city, locObj?.region, locObj?.countryCode].filter((v): v is string => typeof v === "string" && Boolean(v.trim())).join(", ");

  const links: Array<{ label: string; url: string }> = [];
  const mainUrl = safeUrl(basics.url);
  if (mainUrl) links.push({ label: "Website", url: mainUrl });
  if (Array.isArray(basics.profiles)) {
    for (const item of basics.profiles) {
      if (!item || typeof item !== "object") continue;
      const p = item as Record<string, unknown>;
      const url = safeUrl(p.url);
      if (!url || links.some((l) => l.url === url)) continue;
      links.push({ label: typeof p.network === "string" && p.network.trim() ? p.network.trim() : "Profile", url });
    }
  }

  const skillKeywords: string[] = [];
  const traits: string[] = [];
  if (Array.isArray(obj.skills)) {
    for (const group of obj.skills) {
      if (!group || typeof group !== "object") continue;
      const g = group as Record<string, unknown>;
      const kws = Array.isArray(g.keywords) ? g.keywords.filter((k): k is string => typeof k === "string" && Boolean(k.trim())).map((k) => k.trim()) : [];
      if (kws.length > 0) skillKeywords.push(...kws);
      else if (typeof g.name === "string" && g.name.trim()) traits.push(g.name.trim());
    }
  }

  const experiences: Experience[] = [];
  const unparsedLines: string[] = [];
  const warnings: string[] = ["JSON Resume 导入的所有指标均默认标记为未核实（confirmed: false），请逐项确认。"];

  if (Array.isArray(obj.work)) {
    obj.work.forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const w = item as Record<string, unknown>;
      const org = (typeof w.name === "string" && w.name.trim()) || (typeof w.company === "string" && w.company.trim()) || "";
      const title = typeof w.position === "string" ? w.position.trim() : "";
      const parsedStart = parseYearMonth(w.startDate);
      if (!org || !title || !parsedStart.value) {
        unparsedLines.push(`work[${idx}] 缺少必填单位/职位/起始日期，未自动补造：${JSON.stringify(w)}`);
        return;
      }
      const parsedEnd = parseOptionalEnd(w.endDate, parsedStart.value);
      if (!parsedEnd.valid) {
        unparsedLines.push(`work[${idx}] 结束日期无效，未自动补造：${JSON.stringify(w)}`);
        return;
      }
      if (parsedStart.yearOnly) {
        warnings.push(`work[${idx}] (${org}) 仅提供年份 "${String(w.startDate)}"，暂按 ${parsedStart.value} 导入，请核对真实月份。`);
      }
      if (parsedEnd.yearOnly && parsedEnd.end) {
        warnings.push(`work[${idx}] (${org}) 结束时间仅提供年份 "${String(w.endDate)}"，暂按 ${parsedEnd.end} 导入，请核对真实月份。`);
      }
      const highlights = [
        ...(typeof w.summary === "string" && w.summary.trim() ? [w.summary.trim()] : []),
        ...(Array.isArray(w.highlights) ? w.highlights.filter((h): h is string => typeof h === "string" && Boolean(h.trim())).map((h) => h.trim()) : []),
      ];
      const keywords = Array.isArray(w.keywords)
        ? w.keywords.filter((k): k is string => typeof k === "string" && Boolean(k.trim())).map((k) => k.trim())
        : [];
      experiences.push({
        id: `exp-jr-work-${idx + 1}`,
        type: "work",
        org: toLoc(org),
        title: toLoc(title),
        start: parsedStart.value,
        end: parsedEnd.end,
        url: safeUrl(w.url),
        techStack: keywords,
        claims: highlights.map((text, cIdx) => buildImportedClaim(`claim-jr-work-${idx + 1}-${cIdx + 1}`, text, now)),
      });
    });
  }

  if (Array.isArray(obj.projects)) {
    obj.projects.forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const p = item as Record<string, unknown>;
      const nameStr = typeof p.name === "string" ? p.name.trim() : "";
      const roleStr = Array.isArray(p.roles) && typeof p.roles[0] === "string" && p.roles[0].trim() ? p.roles[0].trim() : "";
      const parsedStart = parseYearMonth(p.startDate);
      if (!nameStr || !roleStr || !parsedStart.value) {
        unparsedLines.push(`projects[${idx}] 缺少必填项目名/角色/起始日期，未自动补造：${JSON.stringify(p)}`);
        return;
      }
      const parsedEnd = parseOptionalEnd(p.endDate, parsedStart.value);
      if (!parsedEnd.valid) {
        unparsedLines.push(`projects[${idx}] 结束日期无效，未自动补造：${JSON.stringify(p)}`);
        return;
      }
      if (parsedStart.yearOnly) {
        warnings.push(`projects[${idx}] (${nameStr}) 仅提供年份 "${String(p.startDate)}"，暂按 ${parsedStart.value} 导入，请核对真实月份。`);
      }
      if (parsedEnd.yearOnly && parsedEnd.end) {
        warnings.push(`projects[${idx}] (${nameStr}) 结束时间仅提供年份 "${String(p.endDate)}"，暂按 ${parsedEnd.end} 导入，请核对真实月份。`);
      }
      const highlights = [
        ...(typeof p.description === "string" && p.description.trim() ? [p.description.trim()] : []),
        ...(Array.isArray(p.highlights) ? p.highlights.filter((h): h is string => typeof h === "string" && Boolean(h.trim())).map((h) => h.trim()) : []),
      ];
      const keywords = Array.isArray(p.keywords)
        ? p.keywords.filter((k): k is string => typeof k === "string" && Boolean(k.trim())).map((k) => k.trim())
        : [];
      experiences.push({
        id: `exp-jr-proj-${idx + 1}`,
        type: "opensource",
        org: toLoc(nameStr),
        title: toLoc(roleStr),
        start: parsedStart.value,
        end: parsedEnd.end,
        url: safeUrl(p.url),
        techStack: keywords,
        claims: highlights.map((text, cIdx) => buildImportedClaim(`claim-jr-proj-${idx + 1}-${cIdx + 1}`, text, now)),
      });
    });
  }

  let educationSummary: string | undefined;
  if (Array.isArray(obj.education)) {
    obj.education.forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const e = item as Record<string, unknown>;
      const inst = typeof e.institution === "string" ? e.institution.trim() : "";
      const degreeParts = [e.studyType, e.area].filter((v): v is string => typeof v === "string" && Boolean(v.trim())).map((v) => v.trim());
      const title = degreeParts.join(" · ");
      const parsedStart = parseYearMonth(e.startDate);
      if (!inst || !title || !parsedStart.value) {
        unparsedLines.push(`education[${idx}] 缺少必填院校/专业学历/起始日期，未自动补造：${JSON.stringify(e)}`);
        return;
      }
      const parsedEnd = parseOptionalEnd(e.endDate, parsedStart.value);
      if (!parsedEnd.valid) {
        unparsedLines.push(`education[${idx}] 结束日期无效，未自动补造：${JSON.stringify(e)}`);
        return;
      }
      if (parsedStart.yearOnly) {
        warnings.push(`education[${idx}] (${inst}) 仅提供年份 "${String(e.startDate)}"，暂按 ${parsedStart.value} 导入，请核对真实月份。`);
      }
      if (parsedEnd.yearOnly && parsedEnd.end) {
        warnings.push(`education[${idx}] (${inst}) 结束时间仅提供年份 "${String(e.endDate)}"，暂按 ${parsedEnd.end} 导入，请核对真实月份。`);
      }
      if (!educationSummary) educationSummary = `${inst} · ${title}`;
      experiences.push({
        id: `exp-jr-edu-${idx + 1}`,
        type: "education",
        org: toLoc(inst),
        title: toLoc(title),
        start: parsedStart.value,
        end: parsedEnd.end,
        techStack: [],
        claims: [],
      });
    });
  }

  const uniqueSkills = [...new Set(skillKeywords)];
  const factBase = FactBaseSchema.parse({
    schemaVersion: 1,
    updatedAt: now,
    profile: {
      displayName: toLoc(name),
      ...(summary ? { headline: toLoc(summary) } : {}),
      ...(educationSummary ? { education: toLoc(educationSummary) } : {}),
      ...(locationText ? { location: toLoc(locationText) } : {}),
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      links,
      traits: [...new Set([...traits, ...skillKeywords.slice(0, 6)])],
      targetRoles: label ? [toLoc(label)] : [],
      constraints: [],
    },
    ...(uniqueSkills.length ? { skills: uniqueSkills } : {}),
    experiences,
  });

  return { factBase, unparsedLines, warnings };
}

/**
 * Import a standard `jsonresume.org` JSON object into a schema-validated BetterMe `FactBase`.
 */
export function jsonResumeToFactBase(raw: unknown, now = new Date().toISOString()): FactBase {
  return jsonResumeToFactBaseWithDiagnostics(raw, now).factBase;
}
