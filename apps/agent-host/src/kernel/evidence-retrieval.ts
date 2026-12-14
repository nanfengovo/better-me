import { createHash } from "node:crypto";
import type { CareerTaskEvidence } from "@better-me/agent-contracts";
import { BILINGUAL_CONCEPTS, expandBilingualQuery, type BilingualQueryExpansion } from "./evidence-bilingual.js";
import { passageCosines } from "./evidence-vectors.js";

export { BILINGUAL_CONCEPTS, expandBilingualQuery, type BilingualQueryExpansion };
export type RetrievalVersion = "bm25-v1" | "hybrid-tfidf-v2" | "bilingual-tfidf-v3" | "hybrid-rrf-v4";
export const EVIDENCE_RETRIEVAL_POLICY = { version: "bilingual-tfidf-v3", topK: 6, passageChars: 2400 } as const;
export const RRF_K = 60;
export const RRF_LEX_WEIGHT = 0.65;
export const RRF_VEC_WEIGHT = 0.35;
const BILINGUAL_SYNONYM_WEIGHT = 0.85;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function lineCount(text: string): number {
  let count = 0;
  for (let idx = text.indexOf("\n"); idx !== -1; idx = text.indexOf("\n", idx + 1)) count++;
  return count;
}
const sourceKey = (item: CareerTaskEvidence) => JSON.stringify([item.sourceId, item.path ?? null, item.hash]);
const spanKey = (item: CareerTaskEvidence) => JSON.stringify([sourceKey(item), item.startOffset, item.endOffset]);

type ManifestEntry = Omit<CareerTaskEvidence, "id" | "excerpt"> & {
  handle: string;
  readWith: "read_evidence";
};
const passageCache = new WeakMap<CareerTaskEvidence, { sig: string; maxChars: number; passages: CareerTaskEvidence[] }>();
const docVectorCache = new WeakMap<CareerTaskEvidence, { excerpt: string; sk: string; frequencies: ReadonlyMap<string, number>; size: number }>();
const manifestEntryCache = new WeakMap<CareerTaskEvidence, { sig: string; entry: ManifestEntry }>();

function itemSignature(item: CareerTaskEvidence): string {
  return `${item.id}\0${item.kind}\0${item.sourceId}\0${item.path ?? ""}\0${item.label}\0${item.hash}\0${item.startOffset ?? ""}\0${item.endOffset ?? ""}\0${item.sourceLength ?? ""}\0${item.startLine ?? ""}\0${item.endLine ?? ""}\0${item.excerpt.length}`;
}

function getManifestEntry(item: CareerTaskEvidence): ManifestEntry {
  const sig = itemSignature(item);
  const cached = manifestEntryCache.get(item);
  if (cached && cached.sig === sig) return cached.entry;
  const { id, excerpt: _, ...metadata } = item;
  const entry: ManifestEntry = {
    handle: `ref_${hash([id, metadata]).slice(0, 28)}`,
    ...metadata,
    readWith: "read_evidence" as const,
  };
  manifestEntryCache.set(item, { sig, entry });
  return entry;
}

/** Local lexical retrieval only: no filesystem, embedding endpoint, generated summary or new grant. */
export function evidenceTerms(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  const terms: string[] = normalized.match(/\.net\b|[a-z0-9_]+(?:[.+#-][a-z0-9_]+|[+#])*/g) ?? [];
  for (const match of normalized.matchAll(/\p{Script=Han}+/gu)) {
    const characters = Array.from(match[0]);
    if (characters.length === 1) terms.push(characters[0]!);
    else for (let i = 0; i + 1 < characters.length; i++) terms.push(characters[i]! + characters[i + 1]!);
  }
  return terms;
}

/** Lossless passage partition. Coordinates are absolute, end-exclusive UTF-16 offsets.
 * Paragraph/newline boundaries are preferred; long lines are explicitly pageable, never shortened in storage. */
export function evidencePassages(item: CareerTaskEvidence, maxChars: number = EVIDENCE_RETRIEVAL_POLICY.passageChars): CareerTaskEvidence[] {
  if (!Number.isSafeInteger(maxChars) || maxChars < 64) throw new Error("invalid_passage_size");
  // Historical records may have line spans but no absolute character origin.
  // Keep that record intact; ranking requires a coordinate-bearing reread first.
  if (item.excerpt.length <= maxChars || item.startOffset === undefined) return [item];
  const sig = itemSignature(item);
  const cached = passageCache.get(item);
  if (cached && cached.maxChars === maxChars && cached.sig === sig) return cached.passages;
  const text = item.excerpt, base = item.startOffset ?? 0, result: CareerTaskEvidence[] = [];
  const sk = sourceKey(item);
  const paragraphEnds = [...text.matchAll(/\r?\n(?:[ \t]*\r?\n)+/g)].map(m => m.index! + m[0].length);
  let start = 0, startLine = item.startLine ?? 1, nextParagraph = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars);
    if (end < text.length) {
      while (nextParagraph < paragraphEnds.length && paragraphEnds[nextParagraph]! <= end) nextParagraph++;
      const paragraphEnd = paragraphEnds[nextParagraph - 1];
      const newline = text.lastIndexOf("\n", end - 1) + 1;
      if (paragraphEnd !== undefined && paragraphEnd > start) end = paragraphEnd;
      else if (newline > start) end = newline;
      if (text[end - 1] === "\r" && text[end] === "\n") end--;
      const previous = text.charCodeAt(end - 1), next = text.charCodeAt(end);
      if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
    }
    const excerpt = text.slice(start, end), startOffset = base + start, endOffset = base + end;
    const lines = lineCount(excerpt);
    result.push({ ...item, id: `ev_${hash([sk, startOffset, endOffset, excerpt]).slice(0, 28)}`,
      excerpt, startOffset, endOffset, startLine, endLine: startLine + lines,
      sourceLength: item.sourceLength });
    startLine += lines; start = end;
  }
  passageCache.set(item, { sig, maxChars, passages: result });
  return result;
}

export function evidenceManifest(items: CareerTaskEvidence[]) {
  return items.map(getManifestEntry);
}

export function resolveEvidenceHandle(items: CareerTaskEvidence[], handle: string) {
  for (const item of items) {
    if (getManifestEntry(item).handle === handle) return item;
  }
  return undefined;
}

function compilePassageDoc(passage: CareerTaskEvidence) {
  const sk = sourceKey(passage);
  const cached = docVectorCache.get(passage);
  if (cached && cached.excerpt === passage.excerpt && cached.sk === sk) {
    return { passage, frequencies: cached.frequencies, size: cached.size, sourceKey: sk };
  }
  const tokens = evidenceTerms(passage.excerpt), frequencies = new Map<string, number>();
  for (const term of tokens) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  docVectorCache.set(passage, { excerpt: passage.excerpt, sk, frequencies, size: tokens.length });
  return { passage, frequencies, size: tokens.length, sourceKey: sk };
}

/** All versions use the same eligible exact spans, BM25 weights and stable ties.
 * V2 adds character TF-IDF cosine; V3 adds deterministic EN<->ZH concept expansion. */
function scoreEvidencePassages(
  items: CareerTaskEvidence[],
  query: string,
  version: "bm25-v1" | "hybrid-tfidf-v2" | "bilingual-tfidf-v3",
) {
  const passages = new Map<string, CareerTaskEvidence>();
  const unlocatedSet = new Set<string>();
  const unlocatedEvidenceIds: string[] = [];
  for (const item of items) {
    if (item.startOffset === undefined) {
      unlocatedSet.add(item.id);
      unlocatedEvidenceIds.push(item.id);
    }
  }
  unlocatedEvidenceIds.sort();
  for (const item of items) {
    if (unlocatedSet.has(item.id)) continue;
    for (const passage of evidencePassages(item)) {
      const key = passage.startOffset === undefined ? passage.id : spanKey(passage);
      if (!passages.has(key)) passages.set(key, passage);
    }
  }
  const documents = [...passages.values()].map(compilePassageDoc);
  const terms = [...new Set(evidenceTerms(query))];
  const termsSet = new Set(terms);
  const expansion = version === "bilingual-tfidf-v3" ? expandBilingualQuery(query, evidenceTerms) : undefined;
  const allScoringTerms = new Set(terms);
  if (expansion) {
    for (const bridge of expansion.bridges) {
      for (const alias of bridge.targetAliases) {
        for (const tok of alias.tokens) allScoringTerms.add(tok);
      }
    }
  }
  const df = new Map<string, number>();
  for (const term of allScoringTerms) df.set(term, 0);
  for (const doc of documents) {
    for (const term of allScoringTerms) {
      if (doc.frequencies.has(term)) df.set(term, df.get(term)! + 1);
    }
  }
  const idfByTerm = new Map<string, number>();
  for (const term of allScoringTerms) {
    const count = df.get(term) ?? 0;
    idfByTerm.set(term, Math.log(1 + (documents.length - count + 0.5) / (count + 0.5)));
  }
  let totalSize = 0;
  for (const doc of documents) totalSize += doc.size;
  const averageSize = totalSize / (documents.length || 1) || 1;
  const excerpts = version === "bm25-v1" ? undefined : documents.map(doc => doc.passage.excerpt);
  const cosines = excerpts ? passageCosines(excerpts, query) : undefined;
  const bridgeCosines = excerpts && expansion?.bridgeQueryText
    ? passageCosines(excerpts, expansion.bridgeQueryText)
    : undefined;
  const termCount = terms.length || 1;
  const ranked = documents.map(({ passage, frequencies, size, sourceKey: sk }, index) => {
    let coarseScore = 0, matches = 0;
    const normFactor = 1.2 * (0.25 + 0.75 * size / averageSize);
    const directMatched = expansion?.bridges.length ? new Set<string>() : undefined;
    for (let t = 0; t < terms.length; t++) {
      const term = terms[t]!;
      const frequency = frequencies.get(term) ?? 0;
      if (!frequency) continue;
      matches++;
      directMatched?.add(term);
      coarseScore += idfByTerm.get(term)! * frequency * 2.2 / (frequency + normFactor);
    }
    if (expansion && expansion.bridges.length > 0 && directMatched && directMatched.size < terms.length) {
      const bestBridgeByToken = new Map<string, number>();
      for (const bridge of expansion.bridges) {
        let hasUnmatchedTrigger = false;
        for (const trigger of bridge.triggerTokens) {
          if (termsSet.has(trigger) && !directMatched.has(trigger)) {
            hasUnmatchedTrigger = true;
            break;
          }
        }
        if (!hasUnmatchedTrigger) continue;
        let bestUnitScore = 0;
        for (const alias of bridge.targetAliases) {
          let minFreq = Infinity;
          let maxIdf = 0;
          for (const tok of alias.tokens) {
            const f = frequencies.get(tok) ?? 0;
            if (f === 0) {
              minFreq = 0;
              break;
            }
            if (f < minFreq) minFreq = f;
            const tokIdf = idfByTerm.get(tok) ?? 0;
            if (tokIdf > maxIdf) maxIdf = tokIdf;
          }
          if (minFreq > 0 && minFreq !== Infinity) {
            const unitScore = maxIdf * minFreq * 2.2 / (minFreq + normFactor);
            if (unitScore > bestUnitScore) bestUnitScore = unitScore;
          }
        }
        if (bestUnitScore > 0) {
          for (const trigger of bridge.triggerTokens) {
            if (termsSet.has(trigger) && !directMatched.has(trigger)) {
              const prev = bestBridgeByToken.get(trigger) ?? 0;
              if (bestUnitScore > prev) bestBridgeByToken.set(trigger, bestUnitScore);
            }
          }
        }
      }
      for (const unitScore of bestBridgeByToken.values()) {
        matches++;
        coarseScore += BILINGUAL_SYNONYM_WEIGHT * unitScore;
      }
    }
    const queryCoverage = matches / termCount;
    const lexicalScore = coarseScore * (1 + 0.25 * queryCoverage);
    const rawCosine = cosines?.[index];
    const vectorCosine = rawCosine === undefined
      ? undefined
      : bridgeCosines
        ? Math.max(rawCosine, BILINGUAL_SYNONYM_WEIGHT * bridgeCosines[index]!)
        : rawCosine;
    return {
      sourceKey: sk,
      lexicalScore,
      item: {
        evidence: passage, coarseScore, queryCoverage, ...(vectorCosine === undefined ? {} : { vectorCosine }),
        score: lexicalScore + (vectorCosine ?? 0),
      },
    };
  }).sort((a, b) => b.item.score - a.item.score || a.sourceKey.localeCompare(b.sourceKey)
    || (a.item.evidence.startOffset ?? 0) - (b.item.evidence.startOffset ?? 0) || a.item.evidence.id.localeCompare(b.item.evidence.id));
  return { ranked, totalPassages: documents.length, unlocatedEvidenceIds };
}

/** All versions use the same eligible exact spans, BM25 weights and stable ties.
 * V2 adds character TF-IDF cosine; V3 adds deterministic EN<->ZH concept expansion;
 * V4 fuses lexical & semantic ranks via Weighted RRF (k = 60). */
export function rankEvidence(items: CareerTaskEvidence[], query: string, topK: number = EVIDENCE_RETRIEVAL_POLICY.topK,
  version: RetrievalVersion = EVIDENCE_RETRIEVAL_POLICY.version) {
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 40) throw new Error("invalid_retrieval_top_k");
  if (version === "hybrid-rrf-v4") {
    return rankEvidenceWithWeightedRrf(items, query, topK);
  }
  if (version !== "bm25-v1" && version !== "hybrid-tfidf-v2" && version !== "bilingual-tfidf-v3") {
    throw new Error("invalid_retrieval_version");
  }
  const { ranked, totalPassages, unlocatedEvidenceIds } = scoreEvidencePassages(items, query, version);
  const selected: Array<(typeof ranked)[number]["item"]> = [];
  for (const entry of ranked) {
    if (entry.item.evidence.excerpt.trim()) {
      selected.push(entry.item);
      if (selected.length >= topK) break;
    }
  }
  return { policy: version, selected, totalPassages, unlocatedEvidenceIds };
}

export interface WeightedRrfRankedItem {
  evidence: CareerTaskEvidence;
  coarseScore: number;
  queryCoverage: number;
  vectorCosine?: number;
  lexRank?: number;
  vecRank?: number;
  score: number;
}

/**
 * R-02: Weighted Reciprocal Rank Fusion (k = 60) over lexical rank r_lex(d)
 * (BM25 + bilingual bridge) and semantic rank r_vec(d):
 *   score_RRF(d) = 0.65 * (1 / (60 + r_lex(d))) + 0.35 * (1 / (60 + r_vec(d)))
 * Eliminates BM25 vs cosine scale mismatch while preserving deterministic ties.
 */
export function rankEvidenceWithWeightedRrf(
  items: CareerTaskEvidence[],
  query: string,
  topK: number = EVIDENCE_RETRIEVAL_POLICY.topK,
  options: { semanticCosines?: ReadonlyMap<string, number> | readonly number[] } = {},
): {
  policy: "hybrid-rrf-v4";
  selected: WeightedRrfRankedItem[];
  totalPassages: number;
  unlocatedEvidenceIds: string[];
} {
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 40) throw new Error("invalid_retrieval_top_k");
  const base = scoreEvidencePassages(items, query, "bilingual-tfidf-v3");
  const pool = base.ranked;
  if (pool.length === 0) {
    return { policy: "hybrid-rrf-v4", selected: [], totalPassages: base.totalPassages, unlocatedEvidenceIds: base.unlocatedEvidenceIds };
  }

  const cmpTie = (a: (typeof pool)[number], b: (typeof pool)[number]) =>
    a.sourceKey.localeCompare(b.sourceKey)
    || (a.item.evidence.startOffset ?? 0) - (b.item.evidence.startOffset ?? 0)
    || a.item.evidence.id.localeCompare(b.item.evidence.id);

  const entries = pool.map((row, idx) => {
    const overrideCosine = Array.isArray(options.semanticCosines)
      ? options.semanticCosines[idx]
      : options.semanticCosines instanceof Map
        ? options.semanticCosines.get(row.item.evidence.id)
        : undefined;
    const vectorCosine = overrideCosine ?? row.item.vectorCosine ?? 0;
    return { row, entry: row.item, lexicalScore: row.lexicalScore, vectorCosine };
  });

  const lexOrder = entries
    .filter((item) => item.lexicalScore > 0)
    .sort((a, b) => b.lexicalScore - a.lexicalScore || cmpTie(a.row, b.row));
  const lexRankById = new Map<string, number>(lexOrder.map((item, idx) => [item.entry.evidence.id, idx + 1]));

  const vecOrder = entries
    .filter((item) => item.vectorCosine > 0)
    .sort((a, b) => b.vectorCosine - a.vectorCosine || cmpTie(a.row, b.row));
  const vecRankById = new Map<string, number>(vecOrder.map((item, idx) => [item.entry.evidence.id, idx + 1]));

  const fused = entries
    .map(({ entry, vectorCosine }) => {
      const lexRank = lexRankById.get(entry.evidence.id);
      const vecRank = vecRankById.get(entry.evidence.id);
      const rrfScore =
        (lexRank !== undefined ? RRF_LEX_WEIGHT * (1 / (RRF_K + lexRank)) : 0) +
        (vecRank !== undefined ? RRF_VEC_WEIGHT * (1 / (RRF_K + vecRank)) : 0);
      return {
        sourceKey: sourceKey(entry.evidence),
        item: {
          evidence: entry.evidence,
          coarseScore: entry.coarseScore,
          queryCoverage: entry.queryCoverage,
          vectorCosine,
          ...(lexRank !== undefined ? { lexRank } : {}),
          ...(vecRank !== undefined ? { vecRank } : {}),
          score: rrfScore,
        } satisfies WeightedRrfRankedItem,
      };
    })
    .sort(
      (a, b) =>
        b.item.score - a.item.score
        || a.sourceKey.localeCompare(b.sourceKey)
        || (a.item.evidence.startOffset ?? 0) - (b.item.evidence.startOffset ?? 0)
        || a.item.evidence.id.localeCompare(b.item.evidence.id),
    );

  const selected: WeightedRrfRankedItem[] = [];
  for (const row of fused) {
    if (row.item.evidence.excerpt.trim()) {
      selected.push(row.item);
      if (selected.length >= topK) break;
    }
  }
  return {
    policy: "hybrid-rrf-v4",
    selected,
    totalPassages: base.totalPassages,
    unlocatedEvidenceIds: base.unlocatedEvidenceIds,
  };
}
