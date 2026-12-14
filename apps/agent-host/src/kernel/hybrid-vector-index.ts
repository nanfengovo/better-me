import { DatabaseSync, type StatementSync } from "node:sqlite";
import { evidenceTerms } from "./evidence-retrieval.js";

export const HYBRID_RRF_K = 60;
export const HYBRID_RRF_LEX_WEIGHT = 0.65;
export const HYBRID_RRF_VEC_WEIGHT = 0.35;
export const DEFAULT_LOCAL_VECTOR_DIMS = 128;

export interface QuantizedInt8Vector {
  data: Int8Array;
  scale: number;
  dims: number;
}

export interface HybridIndexDocument {
  chunkId: string;
  sourceId: string;
  content: string;
  startOffset?: number;
  endOffset?: number;
  embedding?: readonly number[];
  metadata?: Record<string, unknown>;
}

export interface HybridSearchHit {
  chunkId: string;
  sourceId: string;
  content: string;
  startOffset?: number;
  endOffset?: number;
  rrfScore: number;
  lexRank?: number;
  vecRank?: number;
  ftsScore?: number;
  vectorCosine?: number;
  metadata?: Record<string, unknown>;
}

export interface SqliteHybridVectorStoreOptions {
  filePath?: string;
  dims?: number;
  sqliteVecExtensionPath?: string;
}

/** Symmetric per-vector int8 quantization: q_i = round(v_i / scale) in [-127, 127]. */
export function quantizeVectorToInt8(vec: readonly number[]): QuantizedInt8Vector {
  const dims = vec.length;
  const data = new Int8Array(dims);
  if (dims === 0) return { data, scale: 1, dims: 0 };

  let maxAbs = 0;
  for (let i = 0; i < dims; i++) {
    const abs = Math.abs(vec[i] ?? 0);
    if (abs > maxAbs) maxAbs = abs;
  }
  const scale = maxAbs === 0 ? 1 : maxAbs / 127;
  for (let i = 0; i < dims; i++) {
    const raw = (vec[i] ?? 0) / scale;
    const rounded = Math.round(raw);
    data[i] = Math.max(-127, Math.min(127, rounded));
  }
  return { data, scale, dims };
}

/** Cosine similarity between two int8-quantized vectors (positive scales cancel out). */
export function int8CosineSimilarity(a: Int8Array, b: Int8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  const cosine = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Math.max(-1, Math.min(1, cosine));
}

function fnv1aHash(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/** Deterministic offline feature-hashed embedding over terms & character trigrams. */
export function embedTextDeterministic(text: string, dims: number = DEFAULT_LOCAL_VECTOR_DIMS): number[] {
  const vec = new Array<number>(dims).fill(0);
  if (!text || dims <= 0) return vec;
  const normalized = text.normalize("NFKC").toLowerCase();
  return embedNormalized(normalized, evidenceTerms(normalized), dims, vec);
}

function embedNormalized(normalized: string, terms: string[], dims: number, vec = new Array<number>(dims).fill(0)) {
  for (const term of terms) {
    const idx = fnv1aHash(term, 2166136261) % dims;
    const sign = (fnv1aHash(term, 374761393) & 1) === 0 ? 1 : -1;
    vec[idx]! += sign * 1.5;
  }
  const compact = normalized.replace(/\s+/g, " ").trim();
  const width = Math.min(3, compact.length);
  if (width > 0) {
    for (let i = 0; i <= compact.length - width; i++) {
      const gram = compact.slice(i, i + width);
      const idx = fnv1aHash(gram, 2166136261) % dims;
      const sign = (fnv1aHash(gram, 374761393) & 1) === 0 ? 1 : -1;
      vec[idx]! += sign * 0.5;
    }
  }
  let sq = 0;
  for (let i = 0; i < dims; i++) sq += vec[i]! * vec[i]!;
  if (sq > 0) {
    const inv = 1 / Math.sqrt(sq);
    for (let i = 0; i < dims; i++) vec[i]! *= inv;
  }
  return vec;
}

function buildFtsMatchQuery(query: string): string {
  // evidenceTerms emits only technical tokens and Han characters. Quoting
  // each term lets FTS match the same punctuation used at indexing time.
  const safe = [...new Set(evidenceTerms(query))].slice(0, 24);
  if (safe.length === 0) return "";
  return safe.map((tok) => `"${tok}"`).join(" OR ");
}

function bufferToInt8Array(blob: Uint8Array, dims: number): Int8Array {
  const len = Math.min(blob.byteLength, dims);
  return new Int8Array(blob.buffer, blob.byteOffset, len);
}

/**
 * Owner-scoped SQLite FTS5 + Int8 quantized vector store using built-in `node:sqlite`.
 * Supports optional `sqlite-vec` native extension loading when explicitly configured,
 * falling back deterministically to the in-process int8 blob cosine scan.
 */
export class SqliteHybridVectorStore {
  private readonly db: DatabaseSync;
  private readonly dims: number;
  private readonly statements = new Map<string, StatementSync>();
  readonly sqliteVecLoaded: boolean;
  private closed = false;

  constructor(options: SqliteHybridVectorStoreOptions = {}) {
    this.dims = options.dims ?? DEFAULT_LOCAL_VECTOR_DIMS;
    if (!Number.isSafeInteger(this.dims) || this.dims < 8 || this.dims > 4096) {
      throw new Error("invalid_vector_dims");
    }
    const target = options.filePath ?? ":memory:";
    const allowExt = Boolean(options.sqliteVecExtensionPath);
    this.db = new DatabaseSync(target, { allowExtension: allowExt });

    let vecLoaded = false;
    if (options.sqliteVecExtensionPath) {
      try {
        this.db.loadExtension(options.sqliteVecExtensionPath);
        vecLoaded = true;
      } catch {
        vecLoaded = false;
      }
    }
    this.sqliteVecLoaded = vecLoaded;

    try { this.db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA trusted_schema=OFF;
      ${target !== ":memory:" ? "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;" : ""}
      CREATE TABLE IF NOT EXISTS evidence_chunks (
        owner_id TEXT NOT NULL,
        chunk_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        content TEXT NOT NULL,
        start_offset INTEGER,
        end_offset INTEGER,
        vector_blob BLOB NOT NULL,
        vector_scale REAL NOT NULL,
        vector_dims INTEGER NOT NULL,
        metadata_json TEXT,
        PRIMARY KEY (owner_id, chunk_id)
      );
      CREATE INDEX IF NOT EXISTS idx_evidence_chunks_owner ON evidence_chunks(owner_id, source_id);
      CREATE VIRTUAL TABLE IF NOT EXISTS evidence_fts USING fts5(
        owner_id UNINDEXED,
        chunk_id UNINDEXED,
        content,
        tokenize="unicode61 tokenchars '+#._-'"
      );
    `); } catch (error) { this.db.close(); throw error; }
  }

  private prep(sql: string): StatementSync {
    let stmt = this.statements.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("hybrid_vector_store_closed");
  }

  private assertOwner(ownerId: string): string {
    const trimmed = ownerId.trim();
    if (!trimmed) throw new Error("owner_id_required");
    return trimmed;
  }

  upsert(ownerId: string, docs: readonly HybridIndexDocument[]): number {
    this.assertOpen();
    const owner = this.assertOwner(ownerId);
    if (docs.length === 0) return 0;

    const delFts = this.prep("DELETE FROM evidence_fts WHERE owner_id = ? AND chunk_id = ?");
    const upsertChunk = this.prep(`
      INSERT INTO evidence_chunks (
        owner_id, chunk_id, source_id, content, start_offset, end_offset,
        vector_blob, vector_scale, vector_dims, metadata_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, chunk_id) DO UPDATE SET
        source_id = excluded.source_id,
        content = excluded.content,
        start_offset = excluded.start_offset,
        end_offset = excluded.end_offset,
        vector_blob = excluded.vector_blob,
        vector_scale = excluded.vector_scale,
        vector_dims = excluded.vector_dims,
        metadata_json = excluded.metadata_json
    `);
    const insFts = this.prep("INSERT INTO evidence_fts (owner_id, chunk_id, content) VALUES (?, ?, ?)");

    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Owner and chunk IDs are UNINDEXED in FTS5. An unconditional delete
      // scans the growing table once per new passage, even for a fresh index.
      const existing = this.prep("SELECT 1 FROM evidence_chunks WHERE owner_id = ? AND chunk_id = ?");
      for (const doc of docs) {
        const replacing = existing.get(owner, doc.chunkId);
        const normalized = doc.content.normalize("NFKC").toLowerCase();
        const terms = evidenceTerms(normalized);
        const vec = doc.embedding ?? embedNormalized(normalized, terms, this.dims);
        if (vec.length !== this.dims) {
          throw new Error(`vector_dim_mismatch: expected ${this.dims}, got ${vec.length}`);
        }
        const quantized = quantizeVectorToInt8(vec);
        const blob = new Uint8Array(quantized.data.buffer, quantized.data.byteOffset, quantized.data.byteLength);
        const metaJson = doc.metadata ? JSON.stringify(doc.metadata) : null;
        upsertChunk.run(
          owner,
          doc.chunkId,
          doc.sourceId,
          doc.content,
          doc.startOffset ?? null,
          doc.endOffset ?? null,
          blob,
          quantized.scale,
          quantized.dims,
          metaJson,
        );
        if (replacing) delFts.run(owner, doc.chunkId);
        insFts.run(owner, doc.chunkId, terms.join(" "));
      }
      this.db.exec("COMMIT");
      return docs.length;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw error;
    }
  }

  deleteOwner(ownerId: string, chunkIds?: readonly string[]): void {
    this.assertOpen();
    const owner = this.assertOwner(ownerId);
    if (!chunkIds) {
      this.prep("DELETE FROM evidence_chunks WHERE owner_id = ?").run(owner);
      this.prep("DELETE FROM evidence_fts WHERE owner_id = ?").run(owner);
      return;
    }
    const delChunk = this.prep("DELETE FROM evidence_chunks WHERE owner_id = ? AND chunk_id = ?");
    const delFts = this.prep("DELETE FROM evidence_fts WHERE owner_id = ? AND chunk_id = ?");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const id of chunkIds) {
        delChunk.run(owner, id);
        delFts.run(owner, id);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw error;
    }
  }

  count(ownerId: string): number {
    this.assertOpen();
    const owner = this.assertOwner(ownerId);
    const row = this.prep("SELECT COUNT(*) AS cnt FROM evidence_chunks WHERE owner_id = ?").get(owner) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  searchFts(ownerId: string, query: string, limit = 20): Array<{ chunkId: string; rank: number; ftsScore: number }> {
    this.assertOpen();
    const owner = this.assertOwner(ownerId);
    const ftsQuery = buildFtsMatchQuery(query);
    if (!ftsQuery) return [];
    const rows = this.prep(`
      SELECT chunk_id AS chunkId, bm25(evidence_fts) AS rawBm25
      FROM evidence_fts
      WHERE evidence_fts MATCH ? AND owner_id = ?
      ORDER BY rawBm25 ASC, chunk_id ASC
      LIMIT ?
    `).all(ftsQuery, owner, Math.max(1, limit)) as Array<{ chunkId: string; rawBm25: number }>;

    return rows.map((row, idx) => ({
      chunkId: row.chunkId,
      rank: idx + 1,
      ftsScore: -Number(row.rawBm25 ?? 0),
    }));
  }

  searchVector(
    ownerId: string,
    queryOrEmbedding: string | readonly number[] | Int8Array,
    limit = 20,
  ): Array<{ chunkId: string; rank: number; cosine: number }> {
    this.assertOpen();
    const owner = this.assertOwner(ownerId);
    const queryQ = queryOrEmbedding instanceof Int8Array
      ? queryOrEmbedding
      : quantizeVectorToInt8(
          typeof queryOrEmbedding === "string"
            ? embedTextDeterministic(queryOrEmbedding, this.dims)
            : queryOrEmbedding,
        ).data;

    const rows = this.prep(`
      SELECT chunk_id AS chunkId, vector_blob AS vectorBlob, vector_dims AS vectorDims
      FROM evidence_chunks
      WHERE owner_id = ?
      ORDER BY chunk_id ASC
    `).all(owner) as Array<{ chunkId: string; vectorBlob: Uint8Array; vectorDims: number }>;

    const scored = rows.map((row) => ({
      chunkId: row.chunkId,
      cosine: int8CosineSimilarity(queryQ, bufferToInt8Array(row.vectorBlob, row.vectorDims)),
    }));
    scored.sort((a, b) => b.cosine - a.cosine || a.chunkId.localeCompare(b.chunkId));
    return scored.slice(0, Math.max(1, limit)).map((row, idx) => ({
      chunkId: row.chunkId,
      rank: idx + 1,
      cosine: row.cosine,
    }));
  }

  hybridSearch(
    ownerId: string,
    query: string,
    options: { topK?: number; queryEmbedding?: readonly number[]; candidatePool?: number } = {},
  ): HybridSearchHit[] {
    this.assertOpen();
    const owner = this.assertOwner(ownerId);
    const topK = options.topK ?? 6;
    const pool = Math.max(topK * 4, options.candidatePool ?? 40);

    const lexHits = this.searchFts(owner, query, pool);
    // A long, exact technology citation can otherwise lose to short passages
    // that match a generic word in both the lexical and vector rankings.
    const technicalTerms = evidenceTerms(query).filter(term => /^[a-z]$|[+#.]/.test(term));
    const exactHits = technicalTerms.length ? this.searchFts(owner, technicalTerms.join(" "), pool) : [];
    const exactById = new Map(exactHits.map(hit => [hit.chunkId, hit.rank]));
    const vecHits = this.searchVector(owner, options.queryEmbedding ?? query, pool);

    const lexById = new Map(lexHits.map((h) => [h.chunkId, h]));
    const vecById = new Map(vecHits.map((h) => [h.chunkId, h]));
    const candidateIds = new Set<string>([...lexById.keys(), ...vecById.keys(), ...exactById.keys()]);
    if (candidateIds.size === 0) return [];

    type ChunkRow = {
      chunkId: string;
      sourceId: string;
      content: string;
      startOffset: number | null;
      endOffset: number | null;
      metadataJson: string | null;
    };
    const rows = this.prep(`
      SELECT chunk_id AS chunkId, source_id AS sourceId, content, start_offset AS startOffset,
             end_offset AS endOffset, metadata_json AS metadataJson
      FROM evidence_chunks
      WHERE owner_id = ? AND chunk_id IN (SELECT value FROM json_each(?))
    `).all(owner, JSON.stringify([...candidateIds])) as ChunkRow[];
    const rowsById = new Map(rows.map((row) => [row.chunkId, row]));

    const hits: HybridSearchHit[] = [];
    for (const chunkId of candidateIds) {
      const row = rowsById.get(chunkId);
      if (!row) continue;

      const lex = lexById.get(chunkId);
      const vec = vecById.get(chunkId);
      const exactRank = exactById.get(chunkId);
      const rrfScore =
        (exactRank ? HYBRID_RRF_LEX_WEIGHT / (HYBRID_RRF_K + exactRank) : 0) +
        (lex ? HYBRID_RRF_LEX_WEIGHT * (1 / (HYBRID_RRF_K + lex.rank)) : 0) +
        (vec && vec.cosine > 0 ? HYBRID_RRF_VEC_WEIGHT * (1 / (HYBRID_RRF_K + vec.rank)) : 0);

      hits.push({
        chunkId: row.chunkId,
        sourceId: row.sourceId,
        content: row.content,
        ...(row.startOffset !== null ? { startOffset: row.startOffset } : {}),
        ...(row.endOffset !== null ? { endOffset: row.endOffset } : {}),
        rrfScore,
        ...(lex ? { lexRank: lex.rank, ftsScore: lex.ftsScore } : {}),
        ...(vec && vec.cosine > 0 ? { vecRank: vec.rank, vectorCosine: vec.cosine } : {}),
        ...(row.metadataJson ? { metadata: JSON.parse(row.metadataJson) as Record<string, unknown> } : {}),
      });
    }

    hits.sort((a, b) => b.rrfScore - a.rrfScore || a.sourceId.localeCompare(b.sourceId) || a.chunkId.localeCompare(b.chunkId));
    return hits.slice(0, topK);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.statements.clear();
    this.db.close();
  }
}
