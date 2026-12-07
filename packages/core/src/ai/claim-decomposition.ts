import { extractGroundedQuantities } from "./grounding.js";

export interface AtomicClaim {
  index: number;
  text: string;
  startUtf16: number;
  endUtf16: number;
  hasQuantifier: boolean;
}

export interface Utf16EvidenceSpan {
  startUtf16: number;
  endUtf16: number;
  matchedText: string;
  matchMode: "exact" | "whitespace_normalized" | "atomic_subspan";
}

export type AlternateExperienceSource = string | { id?: string; label?: string; text: string };

export interface CrossExperienceMisattributionInput {
  draft: string;
  citedSource: string;
  alternateSources: readonly AlternateExperienceSource[];
}

export interface CrossExperienceMisattributionItem {
  token: string;
  kind: "metric" | "tech_term";
  alternateSourceIndices: number[];
  alternateSourceIds: string[];
}

export interface CrossExperienceMisattributionResult {
  misattributed: boolean;
  items: CrossExperienceMisattributionItem[];
  leakedMetrics: string[];
  leakedTechTerms: string[];
}

const LEADING_CONNECTOR_RE = /^(?:并且|并(?!未|非|不|无)|同时|从而|进而|而且|以及|且|然后|and\s+|while\s+|thereby\s+|which\s+)/iu;

const CN_TECH_TERMS: readonly string[] = [
  "微服务",
  "分布式事务",
  "分库分表",
  "服务网格",
  "链路追踪",
  "向量检索",
  "消息队列",
  "容器编排",
  "读写分离",
  "事件溯源",
  "联邦学习",
  "强化学习",
  "多智能体",
  "知识图谱",
];

const TECH_TOKEN_RE = /(?:c\+\+|c#|\.net|node\.js|next\.js|vue\.js|react\.js|spring\s*boot|[a-z][a-z0-9]*(?:[-./+#][a-z0-9]+)+|[A-Z][A-Za-z0-9+#.]{1,24})/g;

const TECH_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "over", "under", "using",
  "led", "built", "designed", "implemented", "improved", "reduced", "increased", "saved",
  "delivered", "deployed", "shipped", "managed", "created", "developed", "system", "service",
  "platform", "project", "team", "work", "experience", "resume", "api", "http", "https",
  "qps", "tps", "sla", "slo", "p50", "p95", "p99", "ms", "us", "ns", "mb", "gb", "tb",
]);

function isNumericComma(text: string, commaIdx: number): boolean {
  const prev = commaIdx > 0 ? text[commaIdx - 1] : "";
  const next = commaIdx + 1 < text.length ? text[commaIdx + 1] : "";
  return /\d/.test(prev ?? "") && /\d/.test(next ?? "");
}

function isDecimalOrVersionDot(text: string, dotIdx: number): boolean {
  const prev = dotIdx > 0 ? text[dotIdx - 1] : "";
  const next = dotIdx + 1 < text.length ? text[dotIdx + 1] : "";
  return /\d/.test(prev ?? "") && /\d/.test(next ?? "");
}

function findClauseBoundaries(sentence: string): Array<{ start: number; end: number }> {
  const splits: Array<{ idx: number; len: number }> = [];
  const patterns = [
    /[;；。！？!?\n]+/g,
    /，(?:\s*(?:并且|并(?!未|非|不|无)|同时|从而|进而|将|实现|提升|降低|减少|支撑|优化|负责|主导|完成|搭建|引入))?/g,
    /,\s*(?:(?:and|while|which|thereby)\b\s*)?(?=(?:reducing|improving|cutting|saving|achieving|supporting|increasing)\b)/gi,
    /,\s+(?=[A-Z\p{Script=Han}])/gu,
    /(?:并且|并(?!未|非|不|无)|同时|从而|进而)/g,
    /\s+(?:and|while)\s+(?=(?:reduced|reducing|improved|improving|cut|cutting|saved|saving|increased|increasing|achieved|achieving|handled|handling|built|led|deployed|shipped|lowered|boosted)\b)/gi,
  ];

  for (const re of patterns) {
    for (const match of sentence.matchAll(re)) {
      const idx = match.index ?? 0;
      const raw = match[0];
      if (raw.startsWith(",") && isNumericComma(sentence, idx)) continue;
      if (raw.startsWith(".") && isDecimalOrVersionDot(sentence, idx)) continue;
      splits.push({ idx, len: raw.length });
    }
  }

  splits.sort((a, b) => a.idx - b.idx || b.len - a.len);
  const ranges: Array<{ start: number; end: number }> = [];
  let cursor = 0;

  for (const sp of splits) {
    if (sp.idx < cursor) continue;
    if (sp.idx > cursor) {
      ranges.push({ start: cursor, end: sp.idx });
    }
    cursor = sp.idx + sp.len;
  }
  if (cursor < sentence.length) {
    ranges.push({ start: cursor, end: sentence.length });
  }
  return ranges;
}

/**
 * R-04 (Claimify): Decompose a compound CN/EN resume sentence into self-contained
 * atomic propositions with exact UTF-16 offsets in `sentence`.
 */
export function decomposeAtomicClaims(sentence: string): AtomicClaim[] {
  if (!sentence || !sentence.trim()) return [];
  const rawRanges = findClauseBoundaries(sentence);
  const claims: AtomicClaim[] = [];

  for (const range of rawRanges) {
    let start = range.start;
    let end = range.end;
    while (start < end && /[\s，,;；。.]/.test(sentence[start]!)) start++;
    while (end > start && /[\s，,;；。.]/.test(sentence[end - 1]!)) end--;
    if (start >= end) continue;

    let text = sentence.slice(start, end);
    const connMatch = LEADING_CONNECTOR_RE.exec(text);
    if (connMatch && connMatch[0].length < text.length) {
      start += connMatch[0].length;
      while (start < end && /\s/.test(sentence[start]!)) start++;
      text = sentence.slice(start, end);
    }
    if (!text.trim()) continue;

    const hasQuantifier = extractGroundedQuantities(text, {
      ignoreVersionsAndDates: true,
      collapseGenericUnits: false,
    }).length > 0;

    claims.push({
      index: claims.length,
      text,
      startUtf16: start,
      endUtf16: end,
      hasQuantifier,
    });
  }

  return claims;
}

function buildCollapsedWhitespaceMap(sourceText: string): { collapsed: string; indexMap: number[] } {
  let collapsed = "";
  const indexMap: number[] = [];
  let pendingSpaceIndex: number | null = null;

  for (let i = 0; i < sourceText.length; i++) {
    const ch = sourceText[i]!;
    if (/\s/.test(ch)) {
      if (collapsed.length > 0 && pendingSpaceIndex === null) {
        pendingSpaceIndex = i;
      }
      continue;
    }
    if (pendingSpaceIndex !== null) {
      collapsed += " ";
      indexMap.push(pendingSpaceIndex);
      pendingSpaceIndex = null;
    }
    collapsed += ch;
    indexMap.push(i);
  }
  return { collapsed, indexMap };
}

function pushVerifiedSpan(
  spans: Utf16EvidenceSpan[],
  seen: Set<string>,
  sourceText: string,
  startUtf16: number,
  endUtf16: number,
  matchMode: Utf16EvidenceSpan["matchMode"],
): void {
  if (startUtf16 < 0 || endUtf16 <= startUtf16 || endUtf16 > sourceText.length) return;
  const key = `${startUtf16}:${endUtf16}`;
  if (seen.has(key)) return;
  seen.add(key);
  spans.push({
    startUtf16,
    endUtf16,
    matchedText: sourceText.slice(startUtf16, endUtf16),
    matchMode,
  });
}

function findDirectMatches(
  needle: string,
  sourceText: string,
  mode: Utf16EvidenceSpan["matchMode"],
  spans: Utf16EvidenceSpan[],
  seen: Set<string>,
): boolean {
  const trimmed = needle.trim();
  if (!trimmed) return false;
  let found = false;

  for (let pos = sourceText.indexOf(trimmed); pos !== -1; pos = sourceText.indexOf(trimmed, pos + 1)) {
    pushVerifiedSpan(spans, seen, sourceText, pos, pos + trimmed.length, mode);
    found = true;
  }
  if (found) return true;

  const normNeedle = trimmed.replace(/\s+/g, " ").trim();
  if (normNeedle.length < 2) return false;
  const { collapsed, indexMap } = buildCollapsedWhitespaceMap(sourceText);
  const lowerCollapsed = collapsed.toLowerCase();
  const lowerNeedle = normNeedle.toLowerCase();
  if (lowerCollapsed.length !== collapsed.length) return false;

  for (let pos = lowerCollapsed.indexOf(lowerNeedle); pos !== -1; pos = lowerCollapsed.indexOf(lowerNeedle, pos + 1)) {
    const startUtf16 = indexMap[pos]!;
    const lastMapped = indexMap[pos + lowerNeedle.length - 1]!;
    const endUtf16 = lastMapped + 1;
    pushVerifiedSpan(
      spans,
      seen,
      sourceText,
      startUtf16,
      endUtf16,
      mode === "exact" ? "whitespace_normalized" : mode,
    );
    found = true;
  }
  return found;
}

/**
 * R-04 (FullCite): Locate verified UTF-16 code-unit spans `[startUtf16, endUtf16)`
 * in `sourceText` where `sourceText.slice(startUtf16, endUtf16)` is exact proof.
 */
export function locateUtf16EvidenceSpans(claim: string, sourceText: string): Utf16EvidenceSpan[] {
  if (!claim || !claim.trim() || !sourceText) return [];
  const spans: Utf16EvidenceSpan[] = [];
  const seen = new Set<string>();

  if (findDirectMatches(claim, sourceText, "exact", spans, seen)) {
    return spans.sort((a, b) => a.startUtf16 - b.startUtf16 || a.endUtf16 - b.endUtf16);
  }

  for (const atomic of decomposeAtomicClaims(claim)) {
    findDirectMatches(atomic.text, sourceText, "atomic_subspan", spans, seen);
  }

  return spans.sort((a, b) => a.startUtf16 - b.startUtf16 || a.endUtf16 - b.endUtf16);
}

function extractTechTerms(text: string): Map<string, string> {
  const terms = new Map<string, string>();
  const nfkc = text.normalize("NFKC");

  for (const match of nfkc.matchAll(TECH_TOKEN_RE)) {
    const raw = match[0];
    const norm = raw.toLowerCase().replace(/\s+/g, "");
    if (norm.length < 2 || TECH_STOPWORDS.has(norm) || /^\d+(?:\.\d+)?$/.test(norm)) continue;
    if (!terms.has(norm)) terms.set(norm, raw);
  }

  for (const term of CN_TECH_TERMS) {
    if (nfkc.includes(term) && !terms.has(term)) {
      terms.set(term, term);
    }
  }
  return terms;
}

/**
 * R-04 (Cross-Experience Misattribution Guard): Flags metrics or exclusive tech terms
 * present in `draft` that are ABSENT from `citedSource` (Experience A) yet PRESENT in
 * `alternateSources` (Experience B / Education).
 */
export function detectCrossExperienceMisattribution(
  input: CrossExperienceMisattributionInput,
): CrossExperienceMisattributionResult {
  const cited = input.citedSource ?? "";
  const alternates = input.alternateSources.map((entry, idx) =>
    typeof entry === "string"
      ? { id: `alternate:${idx}`, text: entry }
      : { id: entry.id ?? entry.label ?? `alternate:${idx}`, text: entry.text },
  );

  const items: CrossExperienceMisattributionItem[] = [];
  const leakedMetrics: string[] = [];
  const leakedTechTerms: string[] = [];
  const seenTokens = new Set<string>();

  const draftQuantities = extractGroundedQuantities(input.draft, {
    ignoreVersionsAndDates: true,
    collapseGenericUnits: false,
  });
  const citedQuantityKeys = new Set(
    extractGroundedQuantities(cited, { ignoreVersionsAndDates: true, collapseGenericUnits: false }).map((q) => q.key),
  );
  const altQuantitySets = alternates.map(
    (alt) => new Set(extractGroundedQuantities(alt.text, { ignoreVersionsAndDates: true, collapseGenericUnits: false }).map((q) => q.key)),
  );

  for (const q of draftQuantities) {
    if (citedQuantityKeys.has(q.key)) continue;
    const altIndices: number[] = [];
    const altIds: string[] = [];
    altQuantitySets.forEach((set, idx) => {
      if (set.has(q.key)) {
        altIndices.push(idx);
        altIds.push(alternates[idx]!.id);
      }
    });
    if (altIndices.length > 0 && !seenTokens.has(`metric:${q.key}`)) {
      seenTokens.add(`metric:${q.key}`);
      leakedMetrics.push(q.raw);
      items.push({
        token: q.raw,
        kind: "metric",
        alternateSourceIndices: altIndices,
        alternateSourceIds: altIds,
      });
    }
  }

  const draftTech = extractTechTerms(input.draft);
  const citedTech = extractTechTerms(cited);
  const altTechMaps = alternates.map((alt) => extractTechTerms(alt.text));

  for (const [norm, display] of draftTech.entries()) {
    if (citedTech.has(norm)) continue;
    const altIndices: number[] = [];
    const altIds: string[] = [];
    altTechMaps.forEach((map, idx) => {
      if (map.has(norm)) {
        altIndices.push(idx);
        altIds.push(alternates[idx]!.id);
      }
    });
    if (altIndices.length > 0 && !seenTokens.has(`tech:${norm}`)) {
      seenTokens.add(`tech:${norm}`);
      leakedTechTerms.push(display);
      items.push({
        token: display,
        kind: "tech_term",
        alternateSourceIndices: altIndices,
        alternateSourceIds: altIds,
      });
    }
  }

  return {
    misattributed: items.length > 0,
    items,
    leakedMetrics,
    leakedTechTerms,
  };
}
