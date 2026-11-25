const exactAliases = [
  ["C#", "CSharp"],
  ["C++", "CPP"],
  ["JavaScript", "JS"],
  ["TypeScript", "TS"],
  ["前端开发", "Frontend Developer"],
  ["Golang", "Go语言"],
  ["React", "ReactJS"],
] as const;

/** Replace whole technology terms and retain qualifiers. Related tooling is opt-in. */
export function jobSearchSynonyms(keyword: string, related = false): string[] {
  const raw = keyword.trim();
  if (!raw) return [];
  const normalized = raw.normalize("NFKC");
  const results = new Set([raw]);
  const groups: readonly (readonly string[])[] = related ? [...exactAliases.slice(1), ["C#", "CSharp", ".NET"]] : exactAliases;
  for (const group of groups) {
    for (const alias of group) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const token = new RegExp(`(?<![a-z0-9_.+#])${escaped}(?![a-z0-9_+#])`, "ig");
      if (!token.test(normalized)) continue;
      for (const replacement of group) {
        if (replacement !== alias) results.add(normalized.replace(token, () => replacement));
      }
    }
  }
  return [...results];
}
