export interface PhoneCityOption {
  value: string;
  labelZh: string;
  labelEn: string;
}

export const PHONE_CITY_OPTIONS: readonly PhoneCityOption[] = [
  { value: "", labelZh: "全国", labelEn: "Any City" },
  { value: "上海", labelZh: "上海", labelEn: "Shanghai" },
  { value: "北京", labelZh: "北京", labelEn: "Beijing" },
  { value: "深圳", labelZh: "深圳", labelEn: "Shenzhen" },
  { value: "广州", labelZh: "广州", labelEn: "Guangzhou" },
  { value: "杭州", labelZh: "杭州", labelEn: "Hangzhou" },
  { value: "苏州", labelZh: "苏州", labelEn: "Suzhou" },
  { value: "南京", labelZh: "南京", labelEn: "Nanjing" },
  { value: "成都", labelZh: "成都", labelEn: "Chengdu" },
  { value: "武汉", labelZh: "武汉", labelEn: "Wuhan" },
  { value: "西安", labelZh: "西安", labelEn: "Xi'an" },
  { value: "重庆", labelZh: "重庆", labelEn: "Chongqing" },
  { value: "天津", labelZh: "天津", labelEn: "Tianjin" },
  { value: "厦门", labelZh: "厦门", labelEn: "Xiamen" },
  { value: "合肥", labelZh: "合肥", labelEn: "Hefei" },
  { value: "长沙", labelZh: "长沙", labelEn: "Changsha" },
  { value: "郑州", labelZh: "郑州", labelEn: "Zhengzhou" },
  { value: "青岛", labelZh: "青岛", labelEn: "Qingdao" },
  { value: "大连", labelZh: "大连", labelEn: "Dalian" },
  { value: "宁波", labelZh: "宁波", labelEn: "Ningbo" },
  { value: "无锡", labelZh: "无锡", labelEn: "Wuxi" },
  { value: "珠海", labelZh: "珠海", labelEn: "Zhuhai" },
  { value: "远程", labelZh: "远程", labelEn: "Remote" },
];

export interface PhoneRoleSuggestion {
  value: string;
  categoryZh: string;
  categoryEn: string;
  aliases: readonly string[];
  fromResume?: boolean;
}

export const PHONE_ROLE_SUGGESTIONS: readonly PhoneRoleSuggestion[] = [
  { value: "全栈开发工程师", categoryZh: "后端 / 全栈", categoryEn: "Full-Stack", aliases: ["全栈", "全栈开发", "fullstack", "full stack", "quanzhan"] },
  { value: "AI Agent 工程师", categoryZh: "AI / 大模型", categoryEn: "AI / Agent", aliases: ["ai", "agent", "multi-agent", "智能体", "ai agent", "langchain"] },
  { value: "大模型应用开发", categoryZh: "AI / 大模型", categoryEn: "LLM App", aliases: ["llm", "rag", "大模型", "ai应用", "aigc", "dmx"] },
  { value: ".NET 高级工程师", categoryZh: "后端开发", categoryEn: ".NET Backend", aliases: [".net", "dotnet", "c#", "asp.net", "csharp"] },
  { value: "Java 后端工程师", categoryZh: "后端开发", categoryEn: "Java", aliases: ["java", "spring", "springboot", "后端"] },
  { value: "Go 后端工程师", categoryZh: "后端开发", categoryEn: "Golang", aliases: ["go", "golang", "微服务", "后端"] },
  { value: "Python 开发工程师", categoryZh: "后端 / AI", categoryEn: "Python", aliases: ["python", "fastapi", "django", "py"] },
  { value: "Node.js / TypeScript 工程师", categoryZh: "全栈 / 后端", categoryEn: "Node / TS", aliases: ["node", "nodejs", "ts", "typescript", "nestjs", "nextjs"] },
  { value: "前端开发工程师", categoryZh: "前端 / 客户端", categoryEn: "Frontend", aliases: ["前端", "qianduan", "frontend", "web", "react", "vue"] },
  { value: "React 高级前端工程师", categoryZh: "前端开发", categoryEn: "React", aliases: ["react", "next", "typescript", "前端"] },
  { value: "Vue 前端工程师", categoryZh: "前端开发", categoryEn: "Vue", aliases: ["vue", "nuxt", "前端"] },
  { value: "算法工程师", categoryZh: "AI / 算法", categoryEn: "Algorithm", aliases: ["算法", "suanfa", "nlp", "cv", "推荐", "ml", "机器学习"] },
  { value: "机器学习系统工程师", categoryZh: "AI / Infra", categoryEn: "MLSys / Infra", aliases: ["mlsys", "ai infra", "推理", "vllm", "gpu", "cuda"] },
  { value: "数据开发工程师", categoryZh: "数据 / BI", categoryEn: "Data Eng", aliases: ["数据", "flink", "spark", "数仓", "etl", "shuju"] },
  { value: "数据分析师", categoryZh: "数据 / BI", categoryEn: "Data Analyst", aliases: ["数据分析", "sql", "bi", "商业分析"] },
  { value: "测试开发工程师", categoryZh: "质量保障", categoryEn: "QA / SDET", aliases: ["测试", "测开", "qa", "sdet", "自动化测试", "ceshi"] },
  { value: "运维开发 / SRE", categoryZh: "运维 / 云原生", categoryEn: "SRE / DevOps", aliases: ["sre", "devops", "k8s", "docker", "运维", "yunwei"] },
  { value: "云原生架构师", categoryZh: "架构", categoryEn: "Cloud Architect", aliases: ["架构师", "云原生", "jiagou", "architect", "微服务"] },
  { value: "iOS 开发工程师", categoryZh: "移动端", categoryEn: "iOS", aliases: ["ios", "swift", "swiftui", "apple"] },
  { value: "Android 开发工程师", categoryZh: "移动端", categoryEn: "Android", aliases: ["android", "kotlin", "安卓"] },
  { value: "客户端开发（Electron / C++）", categoryZh: "桌面 / 客户端", categoryEn: "Desktop", aliases: ["electron", "c++", "qt", "桌面", "客户端"] },
  { value: "AI 产品经理", categoryZh: "产品", categoryEn: "AI PM", aliases: ["产品经理", "pm", "ai产品", "chanpin"] },
  { value: "高级产品经理", categoryZh: "产品", categoryEn: "Senior PM", aliases: ["产品", "pm", "product", "b端", "saas"] },
  { value: "技术总监 / Tech Lead", categoryZh: "技术管理", categoryEn: "Tech Lead", aliases: ["tech lead", "tl", "研发经理", "技术总监", "架构"] },
];

export interface MatchPhoneRoleResult {
  suggestions: PhoneRoleSuggestion[];
  isUnrecognizedInput: boolean;
  validationHintZh: string | null;
  validationHintEn: string | null;
}

const PURE_SYMBOL_OR_DIGITS_RE = /^[0-9\s\p{P}\p{S}]+$/u;
const REPEATED_CHAR_RE = /(.)\1{3,}/u;

export function matchPhoneRoleSuggestions(
  query: string,
  resumeTargetRole?: string | null,
): MatchPhoneRoleResult {
  const resumeRoles: PhoneRoleSuggestion[] = [];
  const seenValues = new Set<string>();

  if (typeof resumeTargetRole === "string" && resumeTargetRole.trim()) {
    const parts = resumeTargetRole
      .split(/[/、,|；;]+/u)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 32)
      .slice(0, 3);
    for (const part of parts) {
      const key = part.toLowerCase();
      if (seenValues.has(key)) continue;
      seenValues.add(key);
      resumeRoles.push({
        value: part,
        categoryZh: "简历目标",
        categoryEn: "Resume Target",
        aliases: [key],
        fromResume: true,
      });
    }
  }

  const catalog: PhoneRoleSuggestion[] = [...resumeRoles];
  for (const item of PHONE_ROLE_SUGGESTIONS) {
    if (!seenValues.has(item.value.toLowerCase())) {
      seenValues.add(item.value.toLowerCase());
      catalog.push(item);
    }
  }

  const trimmed = query.trim();
  if (!trimmed) {
    return {
      suggestions: catalog.slice(0, 8),
      isUnrecognizedInput: false,
      validationHintZh: null,
      validationHintEn: null,
    };
  }

  const lower = trimmed.toLowerCase();
  const scored: Array<{ item: PhoneRoleSuggestion; score: number }> = [];

  for (const item of catalog) {
    const valLower = item.value.toLowerCase();
    let score = 0;
    if (valLower === lower) {
      score = 120;
    } else if (valLower.startsWith(lower)) {
      score = 95;
    } else if (valLower.includes(lower)) {
      score = 75;
    } else if (item.aliases.some((alias) => alias.toLowerCase() === lower)) {
      score = 70;
    } else if (item.aliases.some((alias) => alias.toLowerCase().includes(lower) || lower.includes(alias.toLowerCase()))) {
      score = 55;
    } else if (
      item.categoryZh.toLowerCase().includes(lower) ||
      item.categoryEn.toLowerCase().includes(lower)
    ) {
      score = 35;
    }
    if (score > 0) {
      scored.push({
        item,
        score: score + (item.fromResume ? 15 : 0),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const matched = scored.slice(0, 8).map((entry) => entry.item);

  const hasBadPattern =
    PURE_SYMBOL_OR_DIGITS_RE.test(trimmed) ||
    REPEATED_CHAR_RE.test(trimmed) ||
    trimmed.length > 30;

  const isUnrecognizedInput = hasBadPattern || (trimmed.length >= 2 && matched.length === 0);

  return {
    suggestions: matched.length > 0 ? matched : catalog.slice(0, 6),
    isUnrecognizedInput,
    validationHintZh: isUnrecognizedInput
      ? "未匹配常见标准岗位，建议点选下方标准岗位词以防招聘 App 搜不到结果"
      : null,
    validationHintEn: isUnrecognizedInput
      ? "No standard role matched — pick a suggested title below for better search accuracy"
      : null,
  };
}
