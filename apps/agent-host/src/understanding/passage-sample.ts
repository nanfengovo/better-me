import type { UnderstandingEvidence } from "@better-me/agent-contracts";

// A survey only ranks bounded, broker-approved UTF-8 sources. Retain small
// contiguous passages plus their original coordinates, never whole files.
function words(text: string) {
  return text.toLowerCase().match(/[a-z][a-z0-9_]{2,}|[\p{Script=Han}]{2,}/gu) ?? [];
}

export function passageSample(query: string) {
  const terms = new Set<string>();
  for (const word of words(query.slice(0, 200))) {
    if (/^[a-z]/u.test(word)) terms.add(word);
    else for (let i = 1; i < word.length; i++) terms.add(word.slice(i - 1, i + 1));
  }
  type Candidate = { score: number; evidence: UnderstandingEvidence; prose: boolean };
  const best: Candidate[] = [];
  function consider(path: string, lines: string[], record: (from: number, to: number) => UnderstandingEvidence) {
    const prose = /\.(?:mdx?|txt)$/iu.test(path);
    const infrastructure = /\.(?:sln|csproj|props|targets|xml|json|toml|ya?ml|css|scss)$/iu.test(path);
    let peak = 0, index = -1;
    for (let i = 0; i < Math.min(lines.length, 2000); i++) {
      const line = lines[i]!.trim();
      if (line.length < 8 || line.length > 450) continue;
      const normalized = line.toLowerCase();
      const hits = [...terms].filter(t => normalized.includes(t)).length;
      const vocabulary = new Set(words(line)).size;
      const detail = new Set(line.match(/[\p{Script=Han}]/gu)).size;
      const score = Math.min(12, vocabulary) + Math.min(18, detail) + hits * 8 +
        (/\d/u.test(line) ? 2 : 0) - (infrastructure ? 25 : 0);
      if (score > peak) { peak = score; index = i; }
    }
    if (index < 0) return;
    let start = index, end = index, size = lines[index]!.length;
    while (start > 0 && index - start < 2 && size + lines[start - 1]!.length < 320) size += lines[--start]!.length + 1;
    while (end + 1 < lines.length && end - start < 11 && size + lines[end + 1]!.length < 510) size += lines[++end]!.length + 1;
    best.push({ score:peak, evidence: record(start + 1, end + 1), prose });
    best.sort((a,b) => b.score - a.score);
  }
  function select(limit: number) {
    const first = best.shift();
    if (!first) return [];
    const different = best.findIndex(c => c.prose !== first.prose);
    if (different > 0) best.unshift(best.splice(different, 1)[0]!);
    return [first, ...best].slice(0,limit).map(c => c.evidence);
  }
  return { consider, select };
}
