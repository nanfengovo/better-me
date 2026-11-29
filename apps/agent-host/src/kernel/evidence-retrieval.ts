import { createHash } from "node:crypto";
import type { CareerTaskEvidence } from "@better-me/agent-contracts";
import { passageCosines } from "./evidence-vectors.js";

export type RetrievalVersion = "bm25-v1" | "hybrid-tfidf-v2";
export const EVIDENCE_RETRIEVAL_POLICY = { version: "hybrid-tfidf-v2", topK: 6, passageChars: 2400 } as const;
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
  const terms: string[] = normalized.match(/[a-z0-9_]+(?:[.+#-][a-z0-9_]+|[+#])*/g) ?? [];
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

/** Both versions use the same eligible exact spans, BM25 weights and stable ties.
 * V2 adds the cosine between the query and each passage in a character TF-IDF space. */
export function rankEvidence(items: CareerTaskEvidence[], query: string, topK: number = EVIDENCE_RETRIEVAL_POLICY.topK,
  version: RetrievalVersion = EVIDENCE_RETRIEVAL_POLICY.version) {
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 40) throw new Error("invalid_retrieval_top_k");
  if (version !== "bm25-v1" && version !== "hybrid-tfidf-v2") throw new Error("invalid_retrieval_version");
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
  const df = new Map<string, number>();
  for (const term of terms) df.set(term, 0);
  for (const doc of documents) {
    for (const term of terms) {
      if (doc.frequencies.has(term)) df.set(term, df.get(term)! + 1);
    }
  }
  const idf = terms.map(term => {
    const count = df.get(term) ?? 0;
    return Math.log(1 + (documents.length - count + 0.5) / (count + 0.5));
  });
  let totalSize = 0;
  for (const doc of documents) totalSize += doc.size;
  const averageSize = totalSize / (documents.length || 1) || 1;
  const cosines = version === "hybrid-tfidf-v2" ? passageCosines(documents.map(doc => doc.passage.excerpt), query) : undefined;
  const termCount = terms.length || 1;
  const ranked = documents.map(({ passage, frequencies, size, sourceKey: sk }, index) => {
    let coarseScore = 0, matches = 0;
    const normFactor = 1.2 * (0.25 + 0.75 * size / averageSize);
    for (let t = 0; t < terms.length; t++) {
      const frequency = frequencies.get(terms[t]!) ?? 0;
      if (!frequency) continue;
      matches++;
      coarseScore += idf[t]! * frequency * 2.2 / (frequency + normFactor);
    }
    const queryCoverage = matches / termCount;
    const lexicalScore = coarseScore * (1 + 0.25 * queryCoverage);
    const vectorCosine = cosines?.[index];
    return {
      sourceKey: sk,
      item: {
        evidence: passage, coarseScore, queryCoverage, ...(vectorCosine === undefined ? {} : { vectorCosine }),
        score: lexicalScore + (vectorCosine ?? 0),
      },
    };
  }).sort((a, b) => b.item.score - a.item.score || a.sourceKey.localeCompare(b.sourceKey)
    || (a.item.evidence.startOffset ?? 0) - (b.item.evidence.startOffset ?? 0) || a.item.evidence.id.localeCompare(b.item.evidence.id));
  const selected: Array<(typeof ranked)[number]["item"]> = [];
  for (const entry of ranked) {
    if (entry.item.evidence.excerpt.trim()) {
      selected.push(entry.item);
      if (selected.length >= topK) break;
    }
  }
  return { policy: version, selected, totalPassages: documents.length, unlocatedEvidenceIds };
}
