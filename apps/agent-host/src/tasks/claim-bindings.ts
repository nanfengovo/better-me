/** Literal identifiers are scoped to one cited field. Sentence stops are
 * punctuation; dots within a product name and C#/C++ suffixes are data. */
const word = /\.?[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*(?:#|\+\+)?/giu;
const editorialWords = new Set((
  "the and or with for built improved developed worked led using delivered reduced increased on in used from to of an this a role " +
  "designed implementation implemented team as by managed owned system project supported deployed performance " +
  "at under into through over during across via while after before per when within between its their which that " +
  "i we my our it is are was were be been being have has had as well also each only then so against"
).split(" "));

function tokens(value: string) {
  return value.normalize("NFKC").toLowerCase().match(word) ?? [];
}

// Only ordinary action words may change inflection. Never stem a product
// identifier (e.g. Redis → Red) or treat a JD keyword as personal evidence.
const actionFamilies = [
  ["test", "tests", "tested", "testing", "validate", "validated", "validating", "validation"],
  ["write", "wrote", "written", "writing"],
  ["build", "built", "building"],
  ["use", "used", "using", "utilized", "utilizing"],
  ["retry", "retries", "retried", "retrying"],
  ["return", "returned", "returning", "returns"],
  ["prevent", "prevented", "preventing", "prevents"],
  ["document", "documented", "documenting"],
  ["implement", "implemented", "implementing", "implementation"],
  ["work", "worked", "working", "collaborate", "collaborated", "collaborating"],
];
const verbFamily = new Map(actionFamilies.flatMap(group => group.map(form => [form, group] as const)));

function editorialVariant(term: string, known: Set<string>) {
  if (editorialWords.has(term) || known.has(term)) return true;
  if (verbFamily.get(term)?.some(form => known.has(form))) return true;
  if (!/^[a-z]{5,}$/u.test(term)) return false;
  const root = term.replace(/(?:ed|ing)$/u, "");
  return root !== term && (known.has(root) || known.has(root + "e"));
}

export function introducesEntity(sentence: string, source: string) {
  const known = new Set(tokens(source));
  return tokens(sentence).some(term => !editorialVariant(term, known));
}

/** Preserve identifier spelling even when the new sentence is shorter.
 * A leading capital alone is not evidence that the first word is a name. */
export function sourceIdentifiers(text: string) {
  const words = text.match(word) ?? [];
  return words.filter((term, index) => !editorialWords.has(term.toLowerCase()) && (
    /[+#.\d]|[A-Z].*[A-Z]/u.test(term) || index !== 0 && /^[A-Z]/u.test(term) && term !== "I"
  ));
}

/** When the user supplied a distinct detail, keep concrete content from
 * BOTH sources. A rewrite of the answer alone must not replace the field. */
export function includesBothSources(sentence: string, before: string, supplement: string) {
  const proposed = new Set(tokens(sentence));
  const retained = (a: string, b: string) => {
    const known = new Set(tokens(b));
    const distinct = new Set(tokens(a).filter(term => !editorialVariant(term, known)));
    const preserved = [...distinct].filter(term => editorialVariant(term, proposed));
    return preserved.length > 0 && preserved.length >= distinct.size / 2;
  };
  return retained(before, supplement) && retained(supplement, before);
}

export function editorialText(text: string) {
  // Preserve mathematical operators, technology punctuation and number
  // boundaries. Pure formatting changes must not earn an editorial proposal.
  return text.normalize("NFKC").replace(/[\s,，、。!！?？;；:：]+|[.](?=\s|$)/gu, "");
}

const measurement = /(?<![a-z0-9])\d+(?:[.,]\d+)*(?:\s*(?:%|ms\b|s\b|qps\b|tps\b|[kmgt]b\b|万|亿|倍|毫秒|秒|人|年|次))?/giu;
const separator = /[。!?！？;；\n/|]|(?<!\d)[,，]|[,，](?!\d)|\.\s+|\b(?:and|but|whereas|while|versus|vs)\b|以及|和|与|而/iu;
const normalizeValue = (value: string) => value.replace(/\s+/gu, "").toLowerCase();

function contributionPhrases(text: string) {
  return text.toLowerCase().split(separator).flatMap(clause => {
    const qualified = clause.match(/(?:\b(?:helped|assisted|supported|contributed)\b|协助|配合|参与)(.+)/u);
    if (!qualified?.[1]) return [];
    const action = tokens(qualified[1]).filter(term => !editorialWords.has(term));
    const chinese = qualified[1].match(/\p{Script=Han}{2,}/gu) ?? [];
    const terms = [...action, ...chinese];
    return terms.length ? [terms] : [];
  });
}

/** Qualifier counts alone cannot distinguish "helped verify" from
 * "helped write". Keep the governed action and its original object together. */
export function changesAssistedAction(sentence: string, cited: readonly string[]) {
  const sources = cited.flatMap(contributionPhrases);
  if (!sources.length) return false;
  for (const [action, ...objects] of contributionPhrases(sentence)) {
    const same = sources.some(([verb, ...sourceObjects]) => verb === action
      && (!sourceObjects.length || objects.some(item => sourceObjects.includes(item))));
    if (!same) return true;
  }
  return false;
}

function partners(text: string) {
  const collaboration = /\b(?:with|alongside)\s+([^.;,\n]{1,120})/giu;
  return [...text.toLowerCase().matchAll(collaboration)].flatMap(match => {
    const partner = match[1]!.split(/\s+(?:to|and|during|while|on|for|when)\s+/u)[0]!;
    if (!/\b(?:colleagues?|teams?|groups?|engineers?|partners?|departments?|developers?|designers?|qa)\b/u.test(partner)) return [];
    return [partner.replace(/^the\s+/u, "").trim()];
  });
}

export function omitsCollaborator(sentence: string, original: string) {
  const available = partners(sentence);
  return partners(original).some(partner => !available.includes(partner));
}

function directionOf(prefix: string) {
  if (/(?:\bfrom|从|由)\s*$/iu.test(prefix)) return "from";
  if (/(?:\bto|至|到|→|->)\s*$/iu.test(prefix)) return "to";
}

function measuredClauses(text: string) {
  return text.normalize("NFKC").split(separator).flatMap(clause => {
    const matches = [...clause.matchAll(measurement)];
    const values = matches.map(match => normalizeValue(match[0]));
    if (!values.length) return [];
    const context = clause.replace(measurement, " ");
    const terms = tokens(context).filter(term => !editorialWords.has(term));
    // Adjacent Chinese characters keep object names visible when particles
    // change or a clause has no spaces. Compare only terms already observed.
    for (const match of context.matchAll(/(?=(\p{Script=Han}{2}))/gu)) terms.push(match[1]!);
    return [{ values, terms }, ...matches.flatMap(match => {
      const direction = directionOf(clause.slice(Math.max(0, match.index - 12), match.index));
      return direction ? [{ values: [normalizeValue(match[0])], terms: ["direction:" + direction] }] : [];
    })];
  });
}

/** Reject a known measurement moving to a different object, even when
 * every number, unit and its ordinal position happen to be unchanged. */
export function metricSubjectMismatch(sentence: string, cited: readonly string[]) {
  if (!/\d/u.test(sentence)) return false;
  const source = cited.flatMap(measuredClauses);
  const known = new Map<string, Set<string>>();
  for (const row of source) {
    for (const term of row.terms) {
      const values = known.get(term) ?? new Set<string>();
      for (const value of row.values) values.add(value);
      known.set(term, values);
    }
  }
  for (const row of measuredClauses(sentence)) {
    for (const term of row.terms) {
      const allowed = known.get(term);
      if (allowed && row.values.some(value => !allowed.has(value))) return true;
    }
  }
  return false;
}
