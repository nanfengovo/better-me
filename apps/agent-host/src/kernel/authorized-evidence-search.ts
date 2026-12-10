import type { CareerTaskEvidence } from "@better-me/agent-contracts";
import { EVIDENCE_RETRIEVAL_POLICY, evidencePassages, expandBilingualQuery, evidenceTerms, rankEvidence } from "./evidence-retrieval.js";
import { SqliteHybridVectorStore } from "./hybrid-vector-index.js";

const MAX_INDEX_PASSAGES = 450;
const MAX_INDEX_CHARS = 600_000;

/** The caller supplies the presently authorized snapshot. Derived indexes and
 * vector inputs live only for this projection, including across revocation. */
export function searchAuthorizedEvidence(items: CareerTaskEvidence[], query: string) {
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

  let index: SqliteHybridVectorStore | undefined;
  try {
    index = new SqliteHybridVectorStore();
    const scope = "authorized-task-projection";
    index.upsert(scope, [...passages.values()].map(item => ({
      chunkId: item.id, sourceId: item.sourceId, content: item.excerpt,
      startOffset: item.startOffset, endOffset: item.endOffset,
    })));
    const { bridges } = expandBilingualQuery(query, evidenceTerms);
    const expanded = [query, ...bridges.flatMap(bridge => bridge.targetAliases.map(alias => alias.tokens.join(" ")))].join(" ");
    const hits = index.hybridSearch(scope, expanded, { topK: EVIDENCE_RETRIEVAL_POLICY.topK })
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
  } finally {
    index?.close();
  }
}
