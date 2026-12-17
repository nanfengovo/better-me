import { z } from "zod";
import type { EmployerDiscoveryStep } from "@better-me/agent-contracts";
import { EmployerSignalSchema, hasEmployerContact } from "@better-me/source-adapters/browser-contracts";

// Only the host or the user can supply a URL or date. Keep the original title and excerpt separate.
export const EmployerSourceSchema = z.object({
  id: z.string().regex(/^S[1-9][0-9]{0,2}$/),
  kind: z.enum(["excerpt", "search"]),
  title: z.string().min(1).max(300),
  text: z.string().max(6000),
  url: EmployerSignalSchema.shape.url.optional(),
  observedAt: z.string().datetime(),
  publishedAt: z.string().datetime().optional(),
}).strict();
export type EmployerSource = z.infer<typeof EmployerSourceSchema>;
type Proposal = EmployerDiscoveryStep["leads"][number];
export const publicExcerpt = (text: string) => !hasEmployerContact(text)
  && !/(?:https?|file):\/\/|[\p{C}]/iu.test(text.normalize("NFKC").replace(/[\r\n\t]/g, ""));
const publicText = (limit: number) => z.string().trim().max(limit)
  .refine(publicExcerpt, "只填写公开信息，不要包含链接、联系方式或密钥。");
export const EmployerPrioritiesSchema = z.array(publicText(100).refine(s => s.length > 0)).max(8);
export const EmployerGoalSchema = z.object({
  goal: publicText(300).refine(s => s.length >= 2),
  priorities: EmployerPrioritiesSchema,
  excerpt: publicText(6000).optional(),
  url: EmployerSignalSchema.shape.url.optional(),
}).strict().refine(input => !input.url || input.excerpt);
export type EmployerGoal = z.infer<typeof EmployerGoalSchema>;
export const employerKey = (name: string) => name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

export type EmployerEvidence = {
  name: string;
  source: EmployerSource;
  quote: string;
  question?: string;
  hint?: { rank: number; basis: string; label: string };
};
export type EmployerLead = { name: string; key: string; evidence: EmployerEvidence[]; hint?: EmployerEvidence["hint"] };

export function historicalSource(source: EmployerSource) {
  return Boolean(source.publishedAt && Date.parse(source.observedAt) - Date.parse(source.publishedAt) > 365 * 86400_000);
}

const joinsWord = (a = "", b = "") => /[\p{Script=Latin}\p{N}]/u.test(a) && /[\p{Script=Latin}\p{N}]/u.test(b);

/** Keep bare items in a list of attributes. A new subject before the matched term is ambiguous. */
function continuesSubject(gap: string) {
  const parts = gap.split(/[，,]/u).slice(1).map(s => s.trim());
  if (!parts.length) return true;
  const last = parts.pop()!;
  if (last && !/^(?:并|还|同时|且|提供|支持|实行|允许|采用|offers?\b|provides?\b)/iu.test(last)) return false;
  return !parts.some(s => /(?:科技|软件|有限|企业|集团|公司|宣布|成立|推出|合作|表示|签约|\p{Lu}\p{L}+)/u.test(s));
}

function preferenceHint(row: Pick<EmployerEvidence, "name" | "quote">, priorities: string[],
  { sentence, offset }: { sentence: string; offset: number }) {
  // A ranking requires a single, non-negated statement about this subject.
  const quote = row.quote.trim();
  const name = row.name.trim(), start = quote.indexOf(name), end = start + name.length;
  const context = quote.replace(name, " ".repeat(name.length)).toLowerCase();
  if (/[。!?！？；;\n]\s*\S|\.\s+\p{Lu}/u.test(quote) || /[?？]/u.test(sentence)) return;
  const surrounding = sentence.replace(row.name.trim(), "");
  function supported(term: string) {
    const outside = surrounding.replace(term, "");
    const subjects = outside.replace(/^\s*(?:是|为|作为)[^，,。！？；、与和]{1,24}(?:公司|集团)(?=[，,]|$)/u, "");
    if (/(?:另(?:一|有)|对比|相比|但是|而是|却|以及|与.{1,25}(?:企业|公司|集团)|公司|集团|\b(?:while|unlike|but|whereas|versus)\b)/iu.test(subjects)) return false;
    return !/(?:[不非未无否]|缺乏|没有|并没|取消|停止|禁止|可能|传闻|据说|\b(?:not|no|never|without|denies|stopped|rumour|might|isn't|doesn't|kein|nicht|sin|sans)\b)/iu.test(outside);
  }
  // The v1 protocol still carries model-suggested ranks. Ignore them, even for partial matches.
  function verbatim(term: string) {
    if (term.replace(/[^\p{L}\p{N}]/gu, "").length < 2) return;
    const index = context.indexOf(term.toLowerCase());
    if (index < 0 || joinsWord(sentence[offset + index - 1], term[0]) ||
        joinsWord(term.at(-1), sentence[offset + index + term.length])) return;
    const basis = quote.slice(index, index + term.length);
    if (basis.toLowerCase() !== term.toLowerCase()) return;
    // Across a comma, only accept a continuation without a new subject.
    const gap = index >= end ? quote.slice(end, index) : quote.slice(index + term.length, start);
    if (index < end ? /[，,]/u.test(gap) : !continuesSubject(gap)) return;
    return { basis, index };
  }
  const matches = priorities.flatMap((label, i) => {
    const hit = verbatim(label) ?? label.split(/[、,，;；|]/u).map(t => verbatim(t.trim())).find(Boolean);
    return hit && supported(hit.basis) ? [{ rank: i + 1, ...hit, label }] : [];
  });
  const best = matches[0];
  if (!best || matches.slice(1).some(other =>
    other.index < best.index + best.basis.length && best.index < other.index + other.basis.length)) return;
  return { rank: best.rank, basis: best.basis, label: best.label };
}

function originalStatement(source: EmployerSource, quote: string, name: string) {
  if (!quote.includes(name)) return;
  const fields = source.kind === "excerpt" ? [source.text] : [source.title, source.text];
  for (const raw of fields) {
    for (let i = raw.indexOf(quote); i >= 0; i = raw.indexOf(quote, i + 1)) {
      for (let offset = quote.indexOf(name); offset >= 0; offset = quote.indexOf(name, offset + 1)) {
        const start = i + offset, end = start + name.length;
        if (joinsWord(raw[start - 1], name[0]) || joinsWord(name.at(-1), raw[end])) continue;
        // City names may also be trade names. Reject geographic use in this occurrence only.
        if (/\b(?:city|town|province|region|district|municipality|county|state)\s+of\s*$/iu.test(raw.slice(Math.max(0, start - 24), start))
            || /^(?:市|区|县|省)(?:人民政府|政府|委|境内|全域|当地|全市|辖区)/u.test(raw.slice(end))) continue;
        const before = raw.slice(0, i).split(/[。!?！？；;\n]|\.\s+/u).at(-1);
        const after = /[。!?！？；;\n.]$/u.test(quote) ? "" : raw.slice(i + quote.length).split(/(?<=[。!?！？；;\n])|\.\s+/u)[0];
        return { sentence: (before ?? "") + quote + (after ?? ""), offset: before?.length ?? 0 };
      }
    }
  }
}

// A quote may mention both an employer and a spokesperson. Never search for or bookmark a job title plus a person.
export function employerNameOnly(name: string) {
  return name.trim().length >= 2 && /\p{L}/u.test(name) && !/[<>{}\p{Cc}。！？；]/u.test(name)
    && !/(?:负责人|董事长|首席.{1,8}官|创始人|总经理|执行董事|发言人|总裁|部长|书记|\b(?:chairperson|spokesperson|chief executive|head of|managing director|co-founder|vice president)\b|\s(?:CEO|CFO|CTO|COO)\b)/iu.test(name);
}

/** Verifies provenance, not employer identity or the truth of a team's working conditions. */
export function verifyEmployer(proposal: Proposal, sources: EmployerSource[], priorities: string[]): EmployerEvidence | undefined {
  const { sourceId } = proposal;
  const name = proposal.name.trim(), quote = proposal.quote.trim();
  const source = sources.find(s => s.id === sourceId);
  if (!source || !quote || !publicExcerpt(quote) || !employerNameOnly(name)) return;
  const sentence = originalStatement(source, quote, name);
  if (!sentence) return;
  const question = proposal.question.trim();
  const hint = historicalSource(source) ? undefined : preferenceHint(proposal, priorities, sentence);
  return {
    name, quote, source, ...(hint ? { hint } : {}),
    ...(publicExcerpt(question) && /^[^<>{}\p{Cc}]{2,179}[?？]$/u.test(question) ? { question } : {}),
  };
}

/** Same-spelling leads are grouped for reading. Preserve all distinct sources, never merge company IDs. */
export function groupEmployers(rows: EmployerEvidence[]): EmployerLead[] {
  const found = new Map<string, EmployerLead>();
  for (const row of rows) {
    const key = employerKey(row.name);
    const lead: EmployerLead = found.get(key) ?? { name: row.name, key, evidence: [] };
    const old = lead.evidence.findIndex(item => item.source.id === row.source.id && item.quote === row.quote);
    if (old < 0) lead.evidence.push(row);
    else if (row.hint && !lead.evidence[old]?.hint) lead.evidence[old] = row;
    found.set(key, lead);
  }
  for (const lead of found.values()) {
    const hints = lead.evidence.flatMap(e => e.hint ? [e.hint] : []);
    if (new Set(hints.map(h => h.rank)).size === 1) lead.hint = hints[0];
  }
  const order = (lead: EmployerLead) => lead.hint?.rank ?? (lead.evidence.every(e => historicalSource(e.source)) ? 10 : 9);
  return Array.from(found.values()).sort((a, b) => order(a) - order(b));
}

/** Always reapply edits to the same verified snapshot. Clearing the field restores its original order. */
export function rankEmployerLeads(original: EmployerLead[], priorities: string[]) {
  if (!priorities.length) return original;
  return groupEmployers(original.flatMap(lead => lead.evidence.map(({ name, source, quote, question }) => {
    const sentence = !historicalSource(source) && originalStatement(source, quote, name);
    const hint = sentence ? preferenceHint({ name, quote }, priorities, sentence) : undefined;
    return { name, source, quote, ...(question ? { question } : {}), ...(hint ? { hint } : {}) };
  })));
}
