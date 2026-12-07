import type { Locale, ProjectedResume } from "@better-me/core";
import { privateStorage } from "./private-storage";

export type SensitiveTermPolicy = "redact_all" | "allow_zh_public_redact_en";

export interface SensitiveTermRule {
  id: string;
  term: string;
  policy: SensitiveTermPolicy;
  replacementZh?: string;
  replacementEn?: string;
}

export interface SensitiveTermHit {
  ruleId: string;
  term: string;
  policy: SensitiveTermPolicy;
  locale: Locale;
  locationLabel: string;
  suggestion: string;
}

const STORAGE_KEY = "betterme:local-sensitive-terms:v1";

function safeReadStorage(): string | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return privateStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function safeWriteStorage(raw: string): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    privateStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Ignore private-mode storage quota errors.
  }
}

export function loadSensitiveTermRules(): SensitiveTermRule[] {
  const raw = safeReadStorage();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const item = entry as Record<string, unknown>;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const term = typeof item.term === "string" ? item.term.trim() : "";
      const policy = item.policy === "redact_all" || item.policy === "allow_zh_public_redact_en"
        ? item.policy
        : undefined;
      if (!id || !term || !policy) return [];
      return [{
        id,
        term,
        policy,
        ...(typeof item.replacementZh === "string" && item.replacementZh.trim() ? { replacementZh: item.replacementZh.trim() } : {}),
        ...(typeof item.replacementEn === "string" && item.replacementEn.trim() ? { replacementEn: item.replacementEn.trim() } : {}),
      }];
    });
  } catch {
    return [];
  }
}

export function saveSensitiveTermRules(rules: readonly SensitiveTermRule[]): void {
  safeWriteStorage(JSON.stringify(rules));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildTermRegex(term: string, global = false): RegExp {
  const trimmed = term.trim();
  const escaped = escapeRegExp(trimmed);
  const flags = global ? "gi" : "i";
  if (/^[A-Za-z0-9_.-]+$/.test(trimmed)) {
    return new RegExp(`\\b${escaped}\\b`, flags);
  }
  return new RegExp(escaped, flags);
}

export function scanResumeSensitiveTerms(
  projected: ProjectedResume,
  rules: readonly SensitiveTermRule[] = loadSensitiveTermRules(),
): SensitiveTermHit[] {
  if (!rules.length) return [];
  const locale = projected.locale;
  const activeRules = rules.filter((rule) =>
    rule.term.trim().length > 0 &&
    (rule.policy === "redact_all" || (rule.policy === "allow_zh_public_redact_en" && locale === "en")),
  );
  if (!activeRules.length) return [];

  const targets: Array<{ label: string; text: string }> = [];
  if (projected.profile.headline) {
    targets.push({ label: locale === "en" ? "Headline" : "个人定位", text: projected.profile.headline });
  }
  for (const trait of projected.profile.traits) {
    targets.push({ label: locale === "en" ? "Key Competencies" : "核心优势", text: trait });
  }
  for (const exp of projected.experiences) {
    const expName = exp.org || exp.projectName || exp.title;
    targets.push({ label: expName, text: [exp.org, exp.title, exp.projectName ?? ""].join(" ") });
    exp.claims.forEach((claim, idx) => {
      targets.push({ label: `${expName} #${idx + 1}`, text: claim.text });
    });
  }

  const hits: SensitiveTermHit[] = [];
  const seen = new Set<string>();
  for (const rule of activeRules) {
    const regex = buildTermRegex(rule.term);
    for (const target of targets) {
      if (!regex.test(target.text)) continue;
      const dedupeKey = `${rule.id}::${target.label}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const fallbackEn = "Tier-1 global enterprise client";
      const fallbackZh = "行业一线企业客户";
      const suggestion = locale === "en"
        ? (rule.replacementEn || fallbackEn)
        : (rule.replacementZh || fallbackZh);
      hits.push({
        ruleId: rule.id,
        term: rule.term,
        policy: rule.policy,
        locale,
        locationLabel: target.label,
        suggestion,
      });
    }
  }
  return hits;
}

export function scrubSensitiveTerms(
  text: string,
  rules: readonly SensitiveTermRule[] = loadSensitiveTermRules(),
  locale: Locale = "zh",
): string {
  let output = text;
  for (const rule of rules) {
    if (!rule.term.trim()) continue;
    if (rule.policy === "allow_zh_public_redact_en" && locale === "zh") continue;
    const replacement = locale === "en"
      ? (rule.replacementEn || "[Tier-1 Client]")
      : (rule.replacementZh || "[客户已脱敏]");
    output = output.replace(buildTermRegex(rule.term, true), replacement);
  }
  return output;
}
