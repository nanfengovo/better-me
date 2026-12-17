import { z } from "zod";
import type { ProjectedResume } from "./resume-projection.js";

export const DecomposedJdItemCategorySchema = z.enum([
  "experience",
  "tech_stack",
  "education",
  "domain",
  "other",
]);
export type DecomposedJdItemCategory = z.infer<typeof DecomposedJdItemCategorySchema>;

export const DecomposedJdSectionSchema = z.enum([
  "responsibility",
  "requirement",
  "preference",
  "constraint",
  "other",
]);
export type DecomposedJdSection = z.infer<typeof DecomposedJdSectionSchema>;

export const JD_PARSER_VERSION = 2;
export const JdSourceSpanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  line: z.number().int().positive().optional(),
}).refine(span => span.end > span.start);

export const DecomposedJdItemSchema = z.object({
  id: z.string(),
  section: DecomposedJdSectionSchema,
  originalQuote: z.string().min(1),
  // UTF-16 offsets into the exact JD snapshot, with an exclusive end.
  sourceSpan: JdSourceSpanSchema.optional(),
  parserVersion: z.number().int().positive().optional(),
  summary: z.string().min(1),
  keywords: z.array(z.string()).default([]),
  category: DecomposedJdItemCategorySchema.default("other"),
  required: z.boolean().default(true),
});
export type DecomposedJdItem = z.infer<typeof DecomposedJdItemSchema>;

export const DecomposedJdSchema = z.object({
  title: z.string().default(""),
  company: z.string().default(""),
  location: z.string().default(""),
  rawText: z.string(),
  responsibilities: z.array(DecomposedJdItemSchema).default([]),
  hardRequirements: z.array(DecomposedJdItemSchema).default([]),
  preferredQualifications: z.array(DecomposedJdItemSchema).default([]),
  constraints: z.array(DecomposedJdItemSchema).default([]),
  detectedTechStack: z.array(z.string()).default([]),
});
export type DecomposedJd = z.infer<typeof DecomposedJdSchema>;

export const EvidenceMatchStatusSchema = z.enum([
  "verified_match",
  "weak_expression",
  "gap",
]);
export type EvidenceMatchStatus = z.infer<typeof EvidenceMatchStatusSchema>;

export const EvidenceAlignmentItemSchema = z.object({
  id: z.string(),
  status: EvidenceMatchStatusSchema,
  jdItem: DecomposedJdItemSchema,
  matchedClaimId: z.string().optional(),
  matchedExperienceId: z.string().optional(),
  matchedExperienceOrg: z.string().optional(),
  matchedExperienceTitle: z.string().optional(),
  currentResumeText: z.string().optional(),
  suggestedText: z.string().optional(),
  rationale: z.string(),
  confidence: z.number().min(0).max(1).default(0.5),
});
export type EvidenceAlignmentItem = z.infer<typeof EvidenceAlignmentItemSchema>;

export const InterviewDefenseCategorySchema = z.enum([
  "education_gap",
  "experience_gap",
  "deep_tech_dive",
  "scenario_troubleshooting",
]);
export type InterviewDefenseCategory = z.infer<typeof InterviewDefenseCategorySchema>;

export const InterviewDefenseStrategySchema = z.object({
  id: z.string(),
  targetTopic: z.string(),
  question: z.string(),
  category: InterviewDefenseCategorySchema,
  riskLevel: z.enum(["high", "medium", "low"]),
  coreDefenseStrategy: z.string(),
  suggestedAnswerFramework: z.array(z.string()).default([]),
});
export type InterviewDefenseStrategy = z.infer<typeof InterviewDefenseStrategySchema>;

export const JdEvidenceAlignmentReportSchema = z.object({
  decomposedJd: DecomposedJdSchema,
  alignments: z.array(EvidenceAlignmentItemSchema).default([]),
  metrics: z.object({
    matchScore: z.number().min(0).max(100),
    verifiedCount: z.number().int().nonnegative(),
    weakCount: z.number().int().nonnegative(),
    gapCount: z.number().int().nonnegative(),
    coverageRate: z.number().min(0).max(1),
  }),
  summary: z.string(),
  defenseQuestions: z.array(z.string()).default([]),
  interviewDefenses: z.array(InterviewDefenseStrategySchema).default([]),
});
export type JdEvidenceAlignmentReport = z.infer<typeof JdEvidenceAlignmentReportSchema>;

const TECH_KEYWORDS = [
  "C#", ".NET", "ASP.NET", "WPF", "WinForms", "Java", "Spring", "Spring Boot", "Go", "Golang",
  "Python", "Django", "FastAPI", "Rust", "C++", "TypeScript", "JavaScript", "React",
  "Vue", "Node.js", "Next.js", "Redis", "Kafka", "RabbitMQ", "RocketMQ", "MySQL",
  "PostgreSQL", "SQL Server", "MongoDB", "Elasticsearch", "Docker", "Kubernetes", "K8s",
  "Linux", "CI/CD", "Git", "Microservices", "微服务", "分布式", "高并发", "RPC", "gRPC",
  "DDD", "领域驱动", "架构设计", "性能优化", "RESTful", "WebSocket", "GraphQL",
  "ClickHouse", "TiDB", "Flink", "Spark", "Hadoop", "Hive", "OpenTelemetry", "Prometheus",
  // 工业自动化与制造物联
  "MES", "PLC", "上位机", "工控", "嵌入式", "传感器", "Modbus", "S7", "OPC", "OPC UA",
  "WMS", "WCS", "RCS", "AGV", "AMR", "SCADA", "CAN", "RS485", "串口", "Dapper", "EF Core",
  "ABP", "AI Agent", "RAG", "LLM"
];

const TECH_KEYWORDS_SET = new Set(TECH_KEYWORDS);
const CJK_CHAR_REGEX = /[\u4e00-\u9fff]/;
const CAN_UPPER_REGEX = /(?:^|[^a-zA-Z0-9#+])CAN(?=[^a-zA-Z0-9#+]|$)/;
const CAN_CN_REGEX = /(?:^|[^a-zA-Z0-9#+])can\s*(?:总线|协议|通讯|open)(?=[^a-zA-Z0-9#+]|$)/i;
const GO_TOKEN_REGEX = /(?:^|[^a-zA-Z0-9#+])(go)(?=[^a-zA-Z0-9#+]|$)/gi;
const LOWER_ALPHA_BEFORE_REGEX = /[a-z]\s+$/;
const LOWER_ALPHA_AFTER_REGEX = /^\s+[a-z]/;
const COMMON_ACTION_TERMS = [
  "单元测试", "需求分析", "技术手册", "接口文档", "现场调试", "试运行",
  "工艺控制", "数据采集", "生产联动", "新技术", "排障", "故障", "稳定性",
  "重连", "上位机", "传感器", "工控机", "死锁", "高并发", "避障", "心跳",
  "性能优化", "软硬件", "落地", "架构", "通讯", "调度", "异常",
] as const;
const INDUSTRIAL_KEYWORDS = new Set(["PLC", "Modbus", "S7", "MES", "WCS", "RCS", "上位机", "传感器", "工控机"]);
const BACKEND_KEYWORDS = new Set(["Redis", "高并发", "SQL Server", "MySQL", "性能优化", "分布式", "微服务"]);
const SUMMARY_SPLIT_REGEX = /[\s,，;；、]/;
const QUANTIFIED_REGEX = /\d+(%|倍|万|ms|TPS|QPS|次|个|台|人)/i;
const techKeywordRegexCache = new Map<string, RegExp>();

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getTechKeywordRegex(kw: string): RegExp {
  let regex = techKeywordRegexCache.get(kw);
  if (!regex) {
    regex = new RegExp(`(?:^|[^a-zA-Z0-9#+])${escapeRegExp(kw)}(?=[^a-zA-Z0-9#+]|$)`, "i");
    if (techKeywordRegexCache.size >= 512) techKeywordRegexCache.clear();
    techKeywordRegexCache.set(kw, regex);
  }
  return regex;
}

function matchesTechKeyword(text: string, kw: string): boolean {
  if (!kw || !text) return false;
  if (CJK_CHAR_REGEX.test(kw)) {
    return text.includes(kw);
  }
  if (kw === "CAN") {
    return CAN_UPPER_REGEX.test(text) || CAN_CN_REGEX.test(text);
  }
  if (kw === "Go") {
    const goMatches = text.matchAll(GO_TOKEN_REGEX);
    for (const m of goMatches) {
      const token = m[1]!;
      if (token !== "go") return true;
      const start = m.index! + m[0].length - token.length;
      const before = text.slice(Math.max(0, start - 16), start);
      const after = text.slice(start + token.length, start + token.length + 16);
      if (!LOWER_ALPHA_BEFORE_REGEX.test(before) && !LOWER_ALPHA_AFTER_REGEX.test(after)) return true;
    }
    return false;
  }
  return getTechKeywordRegex(kw).test(text);
}

function extractKeywords(text: string): string[] {
  const found: string[] = [];
  for (const kw of TECH_KEYWORDS) {
    if (matchesTechKeyword(text, kw)) {
      found.push(kw);
    }
  }
  return found;
}

/** A target job naming a tool does not authorize adding it to a candidate's work. */
export function addsUnsupportedJobTool(text: string, sources: readonly string[]) {
  if (sources.includes(text)) return false;
  // Preserve literal caveats, but don't let a denied or planned tool support a
  // new assertion. Keep .NET and Node.js intact when splitting English prose.
  const clauses = (value: string) => value.split(/[，,。；;！？!?\r\n]+|\.(?=\s|$)/u).map(part => part.trim()).filter(Boolean);
  const cited = new Set(sources.flatMap(clauses));
  const changed = clauses(text).filter(part => !cited.has(part)).join("\n");
  if (!changed) return false;
  const denied = /没有|尚未|从未|(?:未|没|不曾|不)(?:实际|直接|独立|亲自)?(?:在|用|使用|接入|采用|部署|引入|实践|涉及|接触|负责|配置|参与|掌握|熟悉|了解)|无.{0,30}(?:经验|实践)|\b(?:not|never|without|no)\b/i;
  const prospective = /仅(?:学习|了解|调研|评估)|(?:计划|准备|打算|拟)(?:中|在|将|用|使用|尝试|引入|采用|接入|学习|部署)|(?:尚在|仍在|待)(?:计划|调研|评估|接入)|\b(?:planned|planning|plan to|intend to)\b/i;
  const positive = [...cited].filter(part => !denied.test(part) && !prospective.test(part)).join("\n");
  const aliases: Record<string, string> = { K8s: "Kubernetes", Kubernetes: "K8s", Go: "Golang", Golang: "Go" };
  return TECH_KEYWORDS.some(kw => /[a-z]/i.test(kw) && matchesTechKeyword(changed, kw)
    && !matchesTechKeyword(positive, kw) && !(aliases[kw] && matchesTechKeyword(positive, aliases[kw])));
}

function cleanBullet(text: string): string {
  return text.replace(/^(\d+[.、)]|[-•*★◆◇■□○●—]\s*)/, "").trim();
}

const sectionHeadings = [
  ["responsibility", /^(?:【|\[)?\s*(?:岗位职责|工作职责|职位职责|主要职责|职责描述|Responsibilities|What you'll do)/i],
  ["requirement", /^(?:【|\[)?\s*(?:任职要求|任职资格|职位要求|基本要求|岗位要求|Qualifications|Requirements|What you'll need)/i],
  ["preference", /^(?:【|\[)?\s*(?:加分项|优先条件|优先考虑|优选条件|Preferred(?: qualifications| skills)?|Bonus(?: points)?)/i],
  ["constraint", /^(?:【|\[)?\s*(?:工作地点|工作时间|薪资待遇|福利待遇|学历要求|经验要求|Constraints|Location)/i],
] as const;

function readSectionHeading(line: string) {
  for (const [section, pattern] of sectionHeadings) {
    const match = pattern.exec(line);
    if (!match) continue;
    const tail = line.slice(match[0].length);
    // A bracket or colon introduces literal inline text. A bare section title
    // (including a longer title previously recognized by prefix) has no item.
    const separator = /^\s*(?:[】\]]\s*[:：]?|[:：]\s*[】\]]?)\s*/u.exec(tail);
    return { section, body: separator ? tail.slice(separator[0].length) : "" };
  }
  return undefined;
}

function* jdSourceLines(rawText: string) {
  let lineOffset = 0;
  for (const [lineIndex, raw] of rawText.split("\n").entries()) {
    const line = raw.trim();
    const offset = lineOffset + raw.indexOf(line);
    lineOffset += raw.length + 1;
    if (!line) continue;
    let start = 0;
    if (readSectionHeading(line)?.body) {
      // Some copy/paste sources put several explicit sections on one line.
      // A legacy non-heading line retains its original position and identity.
      for (const match of line.matchAll(/[。；;!?！？]\s*|\.\s+/gu)) {
        const end = match.index! + match[0].length;
        if (!readSectionHeading(line.slice(end))?.body) continue;
        yield { text: line.slice(start, match.index).trimEnd(), offset: offset + start, lineIndex, startsLine: start === 0 };
        start = end;
      }
    }
    yield { text: line.slice(start), offset: offset + start, lineIndex, startsLine: start === 0 };
  }
}

/**
 * Deterministically parse raw JD text into categorized items with original quotes.
 */
export function decomposeJdText(
  rawText: string,
  metadata?: { title?: string; company?: string; location?: string }
): DecomposedJd {
  let currentSection: DecomposedJdSection = "requirement";
  const sections = {
    responsibility: { items: [] as DecomposedJdItem[], prefix: "resp", nextLegacyId: 1 },
    requirement: { items: [] as DecomposedJdItem[], prefix: "req", nextLegacyId: 1 },
    preference: { items: [] as DecomposedJdItem[], prefix: "pref", nextLegacyId: 1 },
    constraint: { items: [] as DecomposedJdItem[], prefix: "constr", nextLegacyId: 1 },
  };

  for (const { text: sourceLine, offset: lineOffset, lineIndex, startsLine } of jdSourceLines(rawText)) {
    const heading = readSectionHeading(sourceLine);
    // Extra inline sections get their own category without changing how the
    // original parser classified following physical lines and their old IDs.
    if (heading && startsLine) currentSection = heading.section;
    const line = heading?.body ?? sourceLine;
    const summary = cleanBullet(line);
    const shortItem = summary.length < 3;
    if (!summary || (shortItem && !/[\p{L}]/u.test(summary))) continue;

    // Filter out common sub-headers that do not contain actual criteria
    const isSubHeader =
      /^(岗位\d+|教育背景|技术要求.*|专业技能|工作经历|其它说明|公司介绍)[：:]?$/i.test(summary);
    if (isSubHeader) continue;

    const keywords = extractKeywords(line);

    let category: DecomposedJdItemCategory = "other";
    if (/(\d+年|工作经验|项目经验|年限|开发经验)/i.test(line)) {
      category = "experience";
    } else if (keywords.length > 0 || /(语言|框架|数据库|中间件|架构|代码|系统|服务)/i.test(line)) {
      category = "tech_stack";
    } else if (/(本科|硕士|博士|研究生|大专|专科|高中|中专|学历|计算机相关专业|毕业)/i.test(line)) {
      category = "education";
    } else if (/(金融|电商|游戏|音视频|医疗|制造|工控|仓储|物流|云原生|安全|供应链|领域)/i.test(line)) {
      category = "domain";
    }

    // Determine actual section: check inline priority/preference
    let itemSection = heading?.section ?? currentSection;
    if (
      itemSection === "requirement" &&
      (/(优先考虑|者优先|优先录取|有.*优先)/.test(line) || line.endsWith("优先"))
    ) {
      itemSection = "preference";
    }

    const offset = lineOffset + sourceLine.length - line.length;
    const section = sections[itemSection];
    // Existing targets store section-relative IDs. Give items skipped by the
    // earlier parser their own ID space so none can renumber an old target.
    const id = heading || shortItem
      ? `${section.prefix}-at-${offset}` : `${section.prefix}-${section.nextLegacyId++}`;
    section.items.push({
      id,
      section: itemSection,
      originalQuote: line,
      sourceSpan: { start: offset, end: offset + line.length, line: lineIndex + 1 },
      parserVersion: JD_PARSER_VERSION,
      summary,
      keywords,
      category,
      required: itemSection !== "preference",
    });
  }

  const responsibilities = sections.responsibility.items;
  const hardRequirements = sections.requirement.items;
  const preferredQualifications = sections.preference.items;
  const constraints = sections.constraint.items;
  const allTechStack = Array.from(
    new Set([
      ...responsibilities.flatMap((r) => r.keywords),
      ...hardRequirements.flatMap((r) => r.keywords),
      ...preferredQualifications.flatMap((r) => r.keywords),
    ])
  );

  return {
    title: metadata?.title || "",
    company: metadata?.company || "",
    location: metadata?.location || "",
    rawText,
    responsibilities,
    hardRequirements,
    preferredQualifications,
    constraints,
    detectedTechStack: allTechStack,
  };
}

/**
 * Align decomposed JD items with a projected resume to produce an evidence-backed gap and match report.
 */
const degreeLevels = [/高中|中专|职高|技校/, /大专|专科/, /本科|学士/, /硕士|研究生/, /博士/];

/** Multiple degrees, preferences and unfinished study require a human reading of the clause. */
function degreeRank(value: string): number | undefined {
  if (/在读|肄业|未获|未完成|辍学|不限|优先|同等|或|预计|计划|非本科|非硕士/.test(value)) return undefined;
  const ranks = degreeLevels.flatMap((pattern, index) => pattern.test(value) ? [index] : []);
  return ranks.length === 1 ? ranks[0] : undefined;
}

export function alignJdWithResume(
  decomposedJd: DecomposedJd,
  resume: ProjectedResume
): JdEvidenceAlignmentReport {
  const alignments: EvidenceAlignmentItem[] = [];

  const allJdItems = [
    ...decomposedJd.hardRequirements,
    ...decomposedJd.responsibilities,
    ...decomposedJd.preferredQualifications,
  ];

  const allResumeSkills = resume.skills || [];
  const allResumeSkillsLower = new Set(allResumeSkills.map((s) => s.trim().toLowerCase()));
  const skillMatchCache = new Map<string, boolean>();
  const skillMatchesKeyword = (kw: string, kwLower: string): boolean => {
    let matched = skillMatchCache.get(kw);
    if (matched === undefined) {
      matched = allResumeSkillsLower.has(kwLower) || allResumeSkills.some((s) => matchesTechKeyword(s, kw));
      skillMatchCache.set(kw, matched);
    }
    return matched;
  };

  const resumeClaims: Array<{
    claimId: string;
    text: string;
    expId: string;
    expOrg: string;
    expTitle: string;
    keywordSet: Set<string>;
    techStack: string[];
    techStackLower: Set<string>;
    techStackMatchCache: Map<string, boolean>;
    isQuantified: boolean;
  }> = [];

  for (const exp of resume.experiences) {
    const expTech = exp.techStack || [];
    const expTechLower = new Set(expTech.map((t) => t.trim().toLowerCase()));
    const expTechMatchCache = new Map<string, boolean>();
    for (const claim of exp.claims) {
      const claimText = claim.text || "";
      const claimKeywords = extractKeywords(claimText);
      const isQuantified = QUANTIFIED_REGEX.test(claimText);
      resumeClaims.push({
        claimId: claim.id,
        text: claimText,
        expId: exp.id,
        expOrg: exp.org || "",
        expTitle: exp.title || "",
        keywordSet: new Set(claimKeywords),
        techStack: expTech,
        techStackLower: expTechLower,
        techStackMatchCache: expTechMatchCache,
        isQuantified,
      });
    }
  }

  let verifiedCount = 0;
  let weakCount = 0;
  let gapCount = 0;
  const eduStr = resume.educationSummary?.trim() || resume.profile?.education?.trim();
  const actualEduRank = eduStr ? degreeRank(eduStr) : undefined;

  for (const jdItem of allJdItems) {
    // 1. Education specific alignment
    if (jdItem.category === "education") {
      if (!eduStr) {
        gapCount++;
        alignments.push({
          id: `align-${jdItem.id}`,
          status: "gap",
          jdItem,
          rationale: `当前简历未提供教育信息。请本人核对「${jdItem.originalQuote}」及对应的学历资料。`,
          confidence: 0.8,
        });
        continue;
      }
      const required = degreeRank(jdItem.originalQuote);
      const actual = actualEduRank;
      if (required !== undefined && actual !== undefined && actual < required) {
        gapCount++;
        alignments.push({
          id: `align-${jdItem.id}`,
          status: "gap",
          jdItem,
          rationale: `岗位学历原句为「${jdItem.originalQuote}」，当前教育自述为「${eduStr}」。请本人核对门槛与真实学历；不篡改学历，也不补写未提供的年限、领域或交付成果。`,
          confidence: 0.95,
        });
        continue;
      } else if (required !== undefined && actual !== undefined && !/专业|全日制|统招|经验|英语|资格/.test(jdItem.originalQuote)) {
        verifiedCount++;
        alignments.push({
          id: `align-${jdItem.id}`,
          status: "verified_match",
          jdItem,
          rationale: `已提供教育自述「${eduStr}」，仍需本人逐项核对「${jdItem.originalQuote}」的学历、专业与其他限定；文字存在不等同于资格已核实。`,
          confidence: 0.85,
        });
        continue;
      }
      weakCount++;
      alignments.push({ id: `align-${jdItem.id}`, status: "weak_expression", jdItem,
        rationale: `请核对学历自述「${eduStr}」与岗位条件「${jdItem.originalQuote}」中的限定。`, confidence: 0.4 });
      continue;
    }

    const itemKeywords = jdItem.keywords;
    const preparedKeywords = itemKeywords.map((kw) => ({
      kw,
      kwLower: kw.toLowerCase(),
      isKnown: TECH_KEYWORDS_SET.has(kw),
    }));
    const matchedActionTerms = COMMON_ACTION_TERMS.filter((term) => jdItem.summary.includes(term));
    const summaryTokens = jdItem.summary
      .split(SUMMARY_SPLIT_REGEX)
      .filter((t) => (t.length >= 3 || TECH_KEYWORDS_SET.has(t)) && t.length <= 12)
      .map((token) => ({ token, isCjk: CJK_CHAR_REGEX.test(token) }));
    let bestMatch: (typeof resumeClaims)[0] | null = null;
    let maxOverlap = 0;

    for (const claim of resumeClaims) {
      let overlap = 0;
      for (const { kw, kwLower, isKnown } of preparedKeywords) {
        if (isKnown ? claim.keywordSet.has(kw) : matchesTechKeyword(claim.text, kw)) {
          overlap += 2;
        } else {
          let inTechStack = claim.techStackMatchCache.get(kw);
          if (inTechStack === undefined) {
            inTechStack = claim.techStackLower.has(kwLower) || claim.techStack.some((t) => matchesTechKeyword(t, kw));
            claim.techStackMatchCache.set(kw, inTechStack);
          }
          if (inTechStack) {
            overlap += 1.5;
          } else if (skillMatchesKeyword(kw, kwLower)) {
            overlap += 1;
          }
        }
      }

      // Match common engineering action/domain terms
      for (const term of matchedActionTerms) {
        if (claim.text.includes(term)) {
          overlap += 1.5;
        }
      }

      // Sentence segment / punctuation token matching
      for (const { token, isCjk } of summaryTokens) {
        if (isCjk ? claim.text.includes(token) : matchesTechKeyword(claim.text, token)) {
          overlap += 1;
        }
      }

      if (overlap > maxOverlap) {
        maxOverlap = overlap;
        bestMatch = claim;
      }
    }

    if (maxOverlap >= 3 && bestMatch) {
      if (bestMatch.isQuantified || maxOverlap >= 4) {
        verifiedCount++;
        alignments.push({
          id: `align-${jdItem.id}`,
          status: "verified_match",
          jdItem,
          matchedClaimId: bestMatch.claimId,
          matchedExperienceId: bestMatch.expId,
          matchedExperienceOrg: bestMatch.expOrg,
          matchedExperienceTitle: bestMatch.expTitle,
          currentResumeText: bestMatch.text,
          rationale: `经历「${bestMatch.expOrg} · ${bestMatch.expTitle}」的自述与该要求有较多文字关联；这不是独立核实的实践证明，仍需本人核对实际参与范围。`,
          confidence: Math.min(1, 0.6 + maxOverlap * 0.08),
        });
      } else {
        weakCount++;
        const suggested = bestMatch.text;

        alignments.push({
          id: `align-${jdItem.id}`,
          status: "weak_expression",
          jdItem,
          matchedClaimId: bestMatch.claimId,
          matchedExperienceId: bestMatch.expId,
          matchedExperienceOrg: bestMatch.expOrg,
          matchedExperienceTitle: bestMatch.expTitle,
          currentResumeText: bestMatch.text,
          suggestedText: suggested,
          rationale: `自述与「${itemKeywords.join(", ") || jdItem.originalQuote}」有文字关联；原句保持不变。请先确认本人动作、实际验证结果与未覆盖范围，再决定是否改写，不强行补数字或架构职责。`,
          confidence: Math.min(1, 0.5 + maxOverlap * 0.06),
        });
      }
    } else if (maxOverlap >= 1.5 && bestMatch) {
      // Partial match: Candidate has relevant tech or task, but expression in resume is weak
      weakCount++;
      const suggested = bestMatch.text;
      alignments.push({
        id: `align-${jdItem.id}`,
        status: "weak_expression",
        jdItem,
        matchedClaimId: bestMatch.claimId,
        matchedExperienceId: bestMatch.expId,
        matchedExperienceOrg: bestMatch.expOrg,
        matchedExperienceTitle: bestMatch.expTitle,
        currentResumeText: bestMatch.text,
        suggestedText: suggested,
        rationale: `「${bestMatch.expOrg}」的自述仅有部分文字关联，不能据此认定承担过该岗位职责。保留完整原句，请先补充真实参与范围、观察结果与尚未核实之处。`,
        confidence: 0.65,
      });
    } else {
      gapCount++;
      alignments.push({
        id: `align-${jdItem.id}`,
        status: "gap",
        jdItem,
        rationale: `当前简历经历中未发现对应「${itemKeywords.join(", ") || jdItem.summary.slice(0, 20)}」的明确事实证据。防编造原则：请勿在事实库编造无此经历，可在面试沟通时作为待学习项说明。`,
        confidence: 0.8,
      });
    }
  }

  const total = allJdItems.length || 1;
  const matchScore = Math.round(
    Math.min(100, Math.max(0, ((verifiedCount * 1.0 + weakCount * 0.6) / total) * 100))
  );
  const coverageRate = Math.round(((verifiedCount + weakCount) / total) * 100) / 100;

  const interviewDefenses: InterviewDefenseStrategy[] = [];
  let defenseIdx = 1;

  // 1. Check for education gap (High risk)
  const eduGap = alignments.find(
    (a) => a.jdItem.category === "education" && a.status === "gap"
  );
  if (eduGap) {
    interviewDefenses.push({
      id: `defense-${defenseIdx++}`,
      targetTopic: "学历门槛与工程规范素养",
      question: `岗位学历要求为「${eduGap.jdItem.originalQuote}」。请先说明你已确认的学历与是否满足门槛；若不满足或尚未核实，你会如何如实说明？`,
      category: "education_gap",
      riskLevel: "high",
      coreDefenseStrategy: "先核对本人学历与岗位门槛，不从资料缺失推断学历不足。仅讨论已确认的实践、学习或材料；不承诺未做过的交付、年限或故障指标。",
      suggestedAnswerFramework: [
        "1. 说明已确认的学历事实，未提供或尚待核实的信息保持未知；",
        "2. 如有相关实践，说明个人参与边界和能够提供的原始材料；没有则坦诚说明；",
        "3. 将已完成的学习与未来计划分开，不把计划写成既有能力。"
      ]
    });
  }

  // 2. Check for technical gap or weak expression items
  const weakOrGapItems = alignments.filter((a) => a.status !== "verified_match");
  for (const item of weakOrGapItems) {
    if (interviewDefenses.length >= 4) break;
    const keywords = item.jdItem.keywords;
    const isIndustrial = keywords.some((k) => INDUSTRIAL_KEYWORDS.has(k));
    const isBackend = keywords.some((k) => BACKEND_KEYWORDS.has(k));

    if (isIndustrial) {
      interviewDefenses.push({
        id: `defense-${defenseIdx++}`,
        targetTopic: `${keywords.slice(0, 2).join("/") || "工控通讯与排障"} 实战落地`,
        question: `在车间或生产现场上位机与底层设备（如 ${keywords.slice(0, 2).join("/") || "PLC"}）通讯发生偶发性丢包、通信延迟或PLC无响应时，你通常如何排查并设计容错机制？`,
        category: "scenario_troubleshooting",
        riskLevel: "medium",
        coreDefenseStrategy: "先区分真实现场经历与假设题。依据已知协议、现场条件和观察证据提出排查顺序；未实践的机制只能作为待验证方案。",
        suggestedAnswerFramework: [
          "1. 说明实际遇到的症状、现场条件和个人负责范围；没有现场经验时明确按假设讨论；",
          "2. 根据实际协议与可用日志说明排查证据，不预设已经使用某个工具或实现某种机制；",
          "3. 将已验证结果、未覆盖风险与下一步验证计划分开。"
        ]
      });
    } else if (isBackend) {
      interviewDefenses.push({
        id: `defense-${defenseIdx++}`,
        targetTopic: "高并发与系统性能保障",
        question: `在设备高频上传或多任务并发调度时，如何保障系统数据一致性与数据库/缓存的稳定性？`,
        category: "deep_tech_dive",
        riskLevel: "medium",
        coreDefenseStrategy: "先说明实际并发场景与个人动作，再依据可引用证据讨论一致性约束、失败情况和方案取舍；没有经验时明确按假设方案讨论。",
        suggestedAnswerFramework: [
          "1. 明确场景、约束和本人实际负责范围，不假设已达到高并发规模；",
          "2. 解释实际方案的取舍与观察证据，未采用的工具只作备选，不写成用过；",
          "3. 说明验证方法、失败样本与尚未覆盖的风险；无可信数字时保留定性结果。"
        ]
      });
    } else if (keywords.length > 0 || item.jdItem.summary.length > 6) {
      interviewDefenses.push({
        id: `defense-${defenseIdx++}`,
        targetTopic: `${keywords.join("/") || item.jdItem.summary.slice(0, 12)} 业务实操`,
        question: `针对岗位要求的「${item.jdItem.originalQuote}」，你是否有相关经历？如有，请说明本人动作与可核对的结果；如无，请明确按假设讨论。`,
        category: "deep_tech_dive",
        riskLevel: "low",
        coreDefenseStrategy: "按背景、任务、本人动作与实际结果组织作答；结果可以是有依据的定性观察，不强制量化，也不把测试或计划升级为生产交付。",
        suggestedAnswerFramework: [
          "1. 明确背景与业务目标；",
          "2. 突出技术难点与个人关键决策；",
          "3. 说明可核对的实际结果与未覆盖范围；没有可信数字或上线证据时不要补写。"
        ]
      });
    }
  }

  const defenseQuestions = interviewDefenses.map((d) => d.question);

  return {
    decomposedJd,
    alignments,
    metrics: {
      matchScore,
      verifiedCount,
      weakCount,
      gapCount,
      coverageRate,
    },
    summary: `本次本地分析共拆解 ${allJdItems.length} 项 JD 核心要求。自述文字关联较强 ${verifiedCount} 项，待进一步核对 ${weakCount} 项，暂未发现对应原句 ${gapCount} 项；这些关联不代表独立核实的经历或能力。`,
    defenseQuestions,
    interviewDefenses,
  };
}
