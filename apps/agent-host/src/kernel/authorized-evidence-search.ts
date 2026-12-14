import { createHash } from "node:crypto";
import type { CareerTaskEvidence } from "@better-me/agent-contracts";
import { EVIDENCE_RETRIEVAL_POLICY, evidencePassages, expandBilingualQuery, evidenceTerms, rankEvidence } from "./evidence-retrieval.js";
import { SqliteHybridVectorStore } from "./hybrid-vector-index.js";

const MAX_INDEX_PASSAGES = 450;
const MAX_INDEX_CHARS = 600_000;
const MAX_CACHED_INDEXES = 16;
const SCOPE = "authorized-task-projection";

const indexCache = new Map<string, SqliteHybridVectorStore>();

function corpusHash(passages: Map<string, CareerTaskEvidence>): string {
  const entries = [...passages.values()]
    .map(item => [item.id, item.sourceId, item.startOffset, item.endOffset, item.excerpt] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

function getOrCreateIndex(passages: Map<string, CareerTaskEvidence>): SqliteHybridVectorStore {
  const key = corpusHash(passages);
  const cached = indexCache.get(key);
  if (cached) {
    indexCache.delete(key);
    indexCache.set(key, cached);
    return cached;
  }
  const index = new SqliteHybridVectorStore();
  try {
    index.upsert(SCOPE, [...passages.values()].map(item => ({
      chunkId: item.id, sourceId: item.sourceId, content: item.excerpt,
      startOffset: item.startOffset, endOffset: item.endOffset,
    })));
  } catch (error) {
    index.close();
    throw error;
  }
  while (indexCache.size >= MAX_CACHED_INDEXES) {
    const oldestKey = indexCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = indexCache.get(oldestKey);
    indexCache.delete(oldestKey);
    oldest?.close();
  }
  indexCache.set(key, index);
  return index;
}

/** The caller supplies the presently authorized snapshot. Derived indexes and
 * vector inputs live only for this projection, including across revocation. */
export function searchAuthorizedEvidence(items: CareerTaskEvidence[], query: string) {
  items = items.filter(item => !item.revokedSource);
  const fallback = () => rankEvidence(items, query);
  if (items.length <= EVIDENCE_RETRIEVAL_POLICY.topK ||
      items.reduce((size, item) => size + item.excerpt.length, 0) > MAX_INDEX_CHARS) return fallback();

  const unlocatedEvidenceIds = items.filter(item => item.startOffset === undefined).map(item => item.id).sort();
  const passages = new Map<string, CareerTaskEvidence>();
  for (const item of items) {
    if (item.startOffset === undefined) continue;
    for (const passage of evidencePassages(item)) {
      if (passage.excerpt.trim()) passages.set(passage.id, passage);
      if (passages.size > MAX_INDEX_PASSAGES) return fallback();
    }
  }
  if (passages.size <= EVIDENCE_RETRIEVAL_POLICY.topK) return fallback();

  try {
    const index = getOrCreateIndex(passages);
    const { bridges } = expandBilingualQuery(query, evidenceTerms);
    const expanded = [query, ...bridges.flatMap(bridge => bridge.targetAliases.map(alias => alias.tokens.join(" ")))].join(" ");
    const hits = index.hybridSearch(SCOPE, expanded, { topK: EVIDENCE_RETRIEVAL_POLICY.topK })
      .filter(hit => hit.rrfScore > 0);
    if (!hits.length) return fallback();
    return {
      policy: "sqlite-fts5-int8-rrf" as const, totalPassages: passages.size, unlocatedEvidenceIds,
      selected: hits.map(hit => ({
        evidence: passages.get(hit.chunkId)!, coarseScore: hit.ftsScore ?? 0,
        vectorCosine: hit.vectorCosine, score: hit.rrfScore, lexRank: hit.lexRank, vecRank: hit.vecRank,
      })),
    };
  } catch (error) {
    // Older distribution builds may ship SQLite without FTS5.
    if (error instanceof Error && /no such module: fts5/i.test(error.message)) return fallback();
    throw error;
  }
}
