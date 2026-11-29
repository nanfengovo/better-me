const exactAliases = [
  ["C#", "CSharp"],
  ["C++", "CPP"],
  ["JavaScript", "JS"],
  ["TypeScript", "TS"],
  ["前端开发", "Frontend Developer", "Web前端"],
  ["后端开发", "Backend Developer", "服务端开发"],
  ["全栈开发", "Fullstack Developer", "Full-Stack Developer"],
  ["Golang", "Go语言"],
  ["React", "ReactJS"],
  ["Vue", "VueJS", "Vue.js"],
  ["Node.js", "NodeJS"],
  ["Kubernetes", "K8s"],
  ["大模型", "LLM", "大语言模型"],
  ["AI Agent", "智能体", "大模型Agent"],
  ["人工智能", "AI算法"],
  ["产品经理", "Product Manager"],
  ["测试开发", "QA Engineer", "软件测试"],
  ["运维工程师", "DevOps", "SRE"],
  ["嵌入式开发", "嵌入式软件", "Embedded Engineer"],
  ["机器人算法", "具身智能", "Robotics Engineer"],
] as const;

const relatedExtraGroups = [
  ["C#", "CSharp", ".NET", "上位机", "WPF"],
  ["Java", "SpringBoot", "Java后端"],
  ["Python", "PyTorch", "FastAPI"],
  ["C++", "CPP", "Qt", "嵌入式C++"],
  ["前端", "React", "Vue", "TypeScript"],
  ["后端", "Java", "Golang", "微服务"],
  ["大模型", "LLM", "RAG", "Agent", "AIGC"],
  ["上位机", "C#", "WPF", "工控软件"],
] as const;

/** Replace whole technology terms and retain qualifiers. Related tooling is opt-in. */
export function jobSearchSynonyms(keyword: string, related = false): string[] {
  const raw = keyword.trim();
  if (!raw) return [];
  const normalized = raw.normalize("NFKC");
  const results = new Set([raw]);
  const groups: readonly (readonly string[])[] = related ? [...exactAliases.slice(1), ...relatedExtraGroups] : exactAliases;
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
