const TOKEN_REGEX = /[\p{L}\p{N}]+/gu;
const SURROGATE_REGEX = /[\uD800-\uDFFF]/;

const TRIGRAM_CACHE_MAX = 2048;
const trigramCache = new Map<string, ReadonlyMap<string, number>>();

/** Character trigrams permit partial matches across word forms and identifiers.
 * Document frequencies belong to this authorized collection only. */
function termFrequencies(text: string): ReadonlyMap<string, number> {
  const cached = trigramCache.get(text);
  if (cached) return cached;
  const frequencies = new Map<string, number>();
  const normalized = text.normalize("NFKC").toLowerCase();
  TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_REGEX.exec(normalized)) !== null) {
    const token = match[0];
    if (!SURROGATE_REGEX.test(token)) {
      const len = token.length;
      const width = len < 3 ? len : 3;
      const last = len - width;
      for (let index = 0; index <= last; index++) {
        const term = width === len ? token : token.slice(index, index + width);
        frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
      }
    } else {
      const characters = Array.from(token);
      const width = Math.min(characters.length, 3);
      for (let index = 0; index <= characters.length - width; index++) {
        const term = characters.slice(index, index + width).join("");
        frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
      }
    }
  }
  if (text.length <= 8192) {
    if (trigramCache.size >= TRIGRAM_CACHE_MAX) {
      const oldest = trigramCache.keys().next().value;
      if (oldest !== undefined) trigramCache.delete(oldest);
    }
    trigramCache.set(text, frequencies);
  }
  return frequencies;
}

export function passageCosines(passages: string[], query: string): number[] {
  const documents = passages.map(termFrequencies);
  const queryTerms = termFrequencies(query);
  if (queryTerms.size === 0) return documents.map(() => 0);
  const documentFrequency = new Map<string, number>();
  for (const terms of documents) {
    for (const term of terms.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const numDocsPlus1 = 1 + documents.length;
  const idfCache = new Map<string, number>();
  const getIdf = (term: string): number => {
    let idf = idfCache.get(term);
    if (idf === undefined) {
      idf = 1 + Math.log(numDocsPlus1 / (1 + (documentFrequency.get(term) ?? 0)));
      idfCache.set(term, idf);
    }
    return idf;
  };
  const queryWeights = new Map<string, number>();
  let querySquaredNorm = 0;
  for (const [term, count] of queryTerms) {
    const tf = count === 1 ? 1 : 1 + Math.log(count);
    const weight = tf * getIdf(term);
    queryWeights.set(term, weight);
    querySquaredNorm += weight * weight;
  }
  if (!querySquaredNorm) return documents.map(() => 0);
  return documents.map(terms => {
    let dot = 0;
    let squaredNorm = 0;
    for (const [term, count] of terms) {
      const tf = count === 1 ? 1 : 1 + Math.log(count);
      const weight = tf * getIdf(term);
      const qw = queryWeights.get(term);
      if (qw !== undefined) dot += weight * qw;
      squaredNorm += weight * weight;
    }
    return squaredNorm ? Math.min(1, dot / Math.sqrt(squaredNorm * querySquaredNorm)) : 0;
  });
}
