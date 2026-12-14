import type { CareerDiagnosticSnapshot, HarvestedProjectEvidence } from "@better-me/agent-contracts";
import { extractMetricFromText, resolveResumeFactBase, type FactBase, type FactOwnership, type ProjectedResume, type ResumeView } from "@better-me/core";
import type { ClarificationQuestion } from "../services/agent-client";
import { loadSensitiveTermRules, scanResumeSensitiveTerms, type SensitiveTermRule } from "./local-privacy-guard";
import { buildCareerDiagnosticSnapshot } from "./resume-agent-context";
import { crossAuditResumeAgainstRepos, type DetailedRepoCrossAudit } from "./resume-forensic-audit";

export type ProactiveFindingSeverity = "high" | "medium";

export interface ProactiveFinding {
  id: string;
  severity: ProactiveFindingSeverity;
  category: string;
  title: string;
  detail: string;
}

export type FactAuditSignalKind = "unverified_metric" | "team_or_scope" | "ai_vibe_project";

export type FactAuditQuickDecision =
  | "confirmed_metric"
  | "estimate_remove"
  | "team_slice"
  | "ai_assisted_spec"
  | "hand_coded";

export interface ProactiveFactAuditItem {
  id: string;
  experienceId: string;
  claimId?: string;
  orgLabel: string;
  snippet: string;
  detectedNumber?: string;
  signalKind: FactAuditSignalKind;
  currentOwnership?: FactOwnership;
  metricConfirmed?: boolean;
}

export interface ProactiveResumeIntake {
  fileName?: string;
  summaryLine: string;
  diagnostics: CareerDiagnosticSnapshot;
  strengths: string[];
  findings: ProactiveFinding[];
  factAuditItems: ProactiveFactAuditItem[];
  questions: ClarificationQuestion[];
  /** Pure 0-token offline cross-repo evaluator (non-serialized by JSON.stringify). */
  crossAuditRepos?: (repos: readonly HarvestedProjectEvidence[]) => DetailedRepoCrossAudit;
}

type TranslateFn = (zh: string, en: string) => string;

const MODERN_STACK_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:\.net\s*[6789]|asp\.net\s*core|c#)\b/i, label: "C# / .NET" },
  { re: /\babp(?:\s*vnext)?\b/i, label: "ABP vNext" },
  { re: /\b(?:avalonia|wpf|mvvm)\b/i, label: "Avalonia / Desktop" },
  { re: /\b(?:react|next\.js|nextjs)\b/i, label: "React" },
  { re: /\b(?:vue\s*3?|nuxt)\b/i, label: "Vue" },
  { re: /\btypescript\b/i, label: "TypeScript" },
  { re: /\b(?:node\.?js|express|nestjs)\b/i, label: "Node.js" },
  { re: /\b(?:python|fastapi|django)\b/i, label: "Python" },
  { re: /\b(?:java|spring\s*boot)\b/i, label: "Java / Spring" },
  { re: /\b(?:go|golang)\b/i, label: "Go" },
  { re: /\b(?:docker|kubernetes|k8s|linux|ci\/cd)\b/i, label: "Docker / 工程化" },
  { re: /\b(?:rag|agent|langchain|llm|mcp|ai\s*应用)\b/i, label: "AI / Agent 应用" },
];

const QUANT_OUTCOME_RE = /(?:\d+(?:\.\d+)?\s*%|\b\d+(?:\.\d+)?\s*(?:倍|x|ms|秒|天|小时|台|万|k|w)\b|(?:降低|提升|缩短|减少|提高|节省|准确率|成功率|复用率?)[^\n。；]{0,12}\d+)/i;
const TEAM_AMBIGUITY_RE = /(?:准确率|识别率|成功率|参与[^\n。；]{0,22}(?:算法|视觉|OCR|大模型|核心)|支持\s*\d+\+?\s*种)/i;
const AI_PROJECT_SIGNAL_RE = /\b(?:agent|mcp|llm|rag|local-first|pwa|electron|vibe|copilot|openai|gemini|ollama)\b/i;

function collectAllText(projected: ProjectedResume): string {
  const parts: string[] = [
    projected.profile.headline ?? "",
    ...(projected.profile.targetRoles ?? []),
    ...(projected.profile.traits ?? []),
    ...(projected.skills ?? []),
  ];
  for (const exp of projected.experiences) {
    parts.push(exp.org, exp.title, exp.projectName ?? "", ...exp.techStack, ...exp.claims.map((c) => c.text));
  }
  return parts.filter(Boolean).join(" ");
}

/**
 * 100% local, zero-LLM, PII-free proactive resume intake analyzer.
 * Separates verified metrics from unverified numbers (never praising unverified percentages as strengths),
 * surfaces inline claim-bound Fact & Ownership Audit items, and checks local NDA client rules.
 */
export function buildProactiveResumeIntake(
  factBase: FactBase,
  view: ResumeView,
  projected: ProjectedResume,
  t: TranslateFn,
  options: { fileName?: string; referenceDate?: string; sensitiveRules?: readonly SensitiveTermRule[] } = {},
): ProactiveResumeIntake {
  const resolved = resolveResumeFactBase(factBase, view);
  const diagnostics = buildCareerDiagnosticSnapshot(resolved, view, projected, options.referenceDate);
  const fullText = collectAllText(projected);
  const workExps = projected.experiences.filter((exp) => exp.type === "work");
  const totalClaims = projected.experiences.reduce((sum, exp) => sum + exp.claims.length, 0);

  let verifiedMetricsCount = 0;
  let unverifiedMetricsCount = 0;
  const factAuditItems: ProactiveFactAuditItem[] = [];

  for (const exp of resolved.experiences) {
    const orgLabel = (view.locale === "en" && exp.org.en?.trim() ? exp.org.en : exp.org.zh) || exp.title.zh;
    const isProjectLike = exp.type === "opensource" || exp.type === "other";
    const expHeaderBlob = [exp.org.zh, exp.org.en ?? "", exp.title.zh, exp.projectName?.zh ?? "", ...exp.techStack].join(" ");

    if (isProjectLike && !exp.ownership && AI_PROJECT_SIGNAL_RE.test(expHeaderBlob) && factAuditItems.length < 6) {
      factAuditItems.push({
        id: `audit-exp-${exp.id}`,
        experienceId: exp.id,
        orgLabel,
        snippet: (view.locale === "en" && exp.title.en?.trim() ? exp.title.en : exp.title.zh) || orgLabel,
        signalKind: "ai_vibe_project",
        currentOwnership: exp.ownership,
      });
    }

    for (const claim of exp.claims) {
      if (claim.kind === "interview" || claim.kind === "pitfall") continue;
      const text = view.locale === "en" && claim.text.en?.trim() ? claim.text.en : claim.text.zh;
      if (claim.metric?.confirmed === true) {
        verifiedMetricsCount += 1;
        continue;
      }
      const extracted = claim.metric ?? extractMetricFromText(text);
      const quantMatch = text.match(QUANT_OUTCOME_RE);
      if (extracted || quantMatch) {
        unverifiedMetricsCount += 1;
        if (factAuditItems.length < 6) {
          factAuditItems.push({
            id: `audit-claim-${exp.id}-${claim.id}`,
            experienceId: exp.id,
            claimId: claim.id,
            orgLabel,
            snippet: text,
            detectedNumber: extracted ? `${extracted.value}${extracted.unit}` : quantMatch?.[0],
            signalKind: "unverified_metric",
            currentOwnership: claim.ownership ?? exp.ownership,
            metricConfirmed: claim.metric?.confirmed ?? false,
          });
        }
        continue;
      }
      if (!claim.ownership && !exp.ownership && TEAM_AMBIGUITY_RE.test(text) && factAuditItems.length < 6) {
        factAuditItems.push({
          id: `audit-scope-${exp.id}-${claim.id}`,
          experienceId: exp.id,
          claimId: claim.id,
          orgLabel,
          snippet: text,
          signalKind: "team_or_scope",
        });
      }
    }
  }

  // 1. Concrete local strengths (ONLY confirmed metrics are celebrated as strengths!)
  const strengths: string[] = [];
  const matchedStacks = MODERN_STACK_PATTERNS.filter((item) => item.re.test(fullText)).map((item) => item.label);
  if (matchedStacks.length > 0) {
    strengths.push(
      t(
        `技术栈覆盖较新：识别到 ${matchedStacks.slice(0, 6).join("、")}`,
        `Modern tech stack detected: ${matchedStacks.slice(0, 6).join(", ")}`,
      ),
    );
  }
  if (workExps.length > 0) {
    strengths.push(
      t(
        `已解析 ${workExps.length} 段工作经历、${totalClaims} 条核心要点，可直接逐条绑定改写`,
        `Parsed ${workExps.length} work roles and ${totalClaims} claim bullets ready for anchored edits`,
      ),
    );
  }
  if (diagnostics.portfolioAssets.length > 0) {
    strengths.push(
      t(
        `包含 ${diagnostics.portfolioAssets.length} 项开源/独立项目资产，可作为跨赛道作品集证据`,
        `Includes ${diagnostics.portfolioAssets.length} open-source/project assets usable as portfolio proof`,
      ),
    );
  }
  if (verifiedMetricsCount > 0) {
    strengths.push(
      t(
        `已有 ${verifiedMetricsCount} 条经你本人确认基线的真实量化指标`,
        `${verifiedMetricsCount} bullets carry user-verified metrics with real baselines`,
      ),
    );
  }

  // 2. Realistic friction & anti-hallucination findings (PII-free)
  const findings: ProactiveFinding[] = [];
  const preflight = diagnostics.pdfAtsPreflight;
  if (preflight) {
    if (preflight.diagnosis === "vector_outlined") {
      findings.push({
        id: "pdf-vector-outlined",
        severity: "high",
        category: t("P0 · PDF 文本层灾难", "P0 · PDF Text Layer Trap"),
        title: t(
          `严重投递隐患：原 PDF 正文被转为矢量轮廓（文字层提取 ${preflight.extractedCharCount} 字符，可点击链接 ${preflight.clickableLinkCount} 个）`,
          `Critical ATS Trap: Original PDF text is vector-outlined (${preflight.extractedCharCount} chars extracted, ${preflight.clickableLinkCount} clickable links)`,
        ),
        detail: t(
          "尽管 BetterMe 依靠 OCR 帮你恢复了内容，但绝大多数依赖文字层的招聘网申 ATS（如 pypdf/pdfplumber/PDFKit）会提取到 0 个字符！重制后务必用 BetterMe 导出带真实文字层与可点击链接的版本。",
          "Even though OCR rescued your text here, standard ATS parsers extract 0 characters from vector-outlined PDFs. Re-export with selectable digital text & clickable links.",
        ),
      });
    } else if (preflight.diagnosis === "scanned_image" || preflight.diagnosis === "sparse_text") {
      findings.push({
        id: "pdf-sparse-or-image",
        severity: "high",
        category: t("P0 · PDF 可解析性", "P0 · PDF Parseability"),
        title: t(
          `原 PDF 数字文本层缺失或极度稀疏（仅提取 ${preflight.extractedCharCount} 字符）`,
          `Original PDF lacks a clean digital text layer (${preflight.extractedCharCount} chars extracted)`,
        ),
        detail: t(
          "不支持 OCR 的 ATS 系统可能漏读姓名、经历与技术栈。建议在重构完成后导出标准数字文字层 PDF / HTML。",
          "ATS parsers without OCR may miss your skills and work history. Export a standard digital text-layer resume after refactoring.",
        ),
      });
    } else if (preflight.clickableLinkCount === 0 && ((factBase.profile.links?.length ?? 0) > 0 || factBase.experiences.some((e) => Boolean(e.url)))) {
      findings.push({
        id: "pdf-zero-links",
        severity: "medium",
        category: t("PDF 超链接层", "PDF Hyperlinks"),
        title: t("原 PDF 可点击超链接数为 0", "Original PDF has 0 clickable links"),
        detail: t(
          "邮箱与 GitHub 开源地址未保留 PDF Link 注释层，面试官无法一键点开作品集；导出新稿时将自动修复。",
          "Email and GitHub URLs lack clickable PDF link annotations; re-exporting restores clickable links.",
        ),
      });
    }
  }

  const bilingualConflicts = diagnostics.bilingualConflicts ?? [];
  for (let i = 0; i < Math.min(2, bilingualConflicts.length); i++) {
    findings.push({
      id: `bilingual-conflict-${i}`,
      severity: "high",
      category: t("中英一致性与学历口径", "Bilingual & Credential Alignment"),
      title: t("检测到中英双语数据或学历口径偏差", "Bilingual metric or credential wording mismatch detected"),
      detail: bilingualConflicts[i]!,
    });
  }

  const hasShortStint = diagnostics.timelineSignals.some((s) => /超短期经历/.test(s));
  const hasNowRole = diagnostics.timelineSignals.some((s) => /Now\/在职/.test(s));
  const hasOnsiteStigma = diagnostics.onsiteStigmaSignals.length > 0;
  const hasVocationalEdu = diagnostics.educationSignals.some((s) => /大专学历/.test(s));

  if (unverifiedMetricsCount > 0) {
    findings.push({
      id: "unverified-metrics",
      severity: "high",
      category: t("事实与指标核查", "Metric audit"),
      title: t(
        `检测到 ${unverifiedMetricsCount} 条含数字/百分比但尚未确认口径的表述`,
        `${unverifiedMetricsCount} numeric/percentage claims need baseline verification`,
      ),
      detail: t(
        "请在下方「事实与归属核查单」一键确认：实测数据保留，无基线的估算值（如随手写的 30%/40%）将改为具体架构机制描述，避免面试追问穿帮。",
        "Verify each number below: keep measured production facts, and replace rough guesses (e.g., unmeasured 30%/40%) with concrete architectural mechanisms.",
      ),
    });
  }

  const sensitiveRules = options.sensitiveRules ?? loadSensitiveTermRules();
  const sensitiveHits = scanResumeSensitiveTerms(projected, sensitiveRules);
  if (sensitiveHits.length > 0) {
    findings.push({
      id: "nda-sensitive-terms",
      severity: "high",
      category: t("保密与客户脱敏", "NDA & client privacy"),
      title: t(
        `命中 ${sensitiveHits.length} 处敏感客户/保密词（如 ${sensitiveHits[0]!.term}）`,
        `${sensitiveHits.length} NDA / client term match(es) detected (e.g., ${sensitiveHits[0]!.term})`,
      ),
      detail: t(
        `位于「${sensitiveHits[0]!.locationLabel}」，建议替换为通用量级定语（如「${sensitiveHits[0]!.suggestion}」），体现外企保密合规意识。`,
        `Found in "${sensitiveHits[0]!.locationLabel}". Replace with anonymized tier wording ("${sensitiveHits[0]!.suggestion}") for NDA compliance.`,
      ),
    });
  }

  if (hasShortStint) {
    const shortLine = diagnostics.timelineSignals.find((s) => /超短期经历/.test(s))!;
    findings.push({
      id: "short-tenure",
      severity: "high",
      category: t("履历时间线", "Timeline"),
      title: t("存在 ≤ 6 个月短期经历", "Short stint (≤ 6 months) detected"),
      detail: shortLine,
    });
  }
  if (hasNowRole) {
    findings.push({
      id: "current-end-date",
      severity: "medium",
      category: t("背调对齐", "Background check"),
      title: t("最近一段经历仍标注「至今 / Now」", "Latest role is still marked Present / Now"),
      detail: t(
        "若已离职或正在协商解除，投递前需核对离职证明字眼与最后社保月份，避免背调口径不一致。",
        "If you have left or are negotiating separation, align end dates with your official separation record before applying.",
      ),
    });
  }
  if (hasOnsiteStigma) {
    findings.push({
      id: "onsite-stigma",
      severity: "high",
      category: t("岗位定位信号", "Role positioning"),
      title: t("出现工控/现场交付关键词，易被误判为出差实施岗", "On-site / industrial field signals may trigger travel-heavy screening"),
      detail: diagnostics.onsiteStigmaSignals[0]!,
    });
  }
  if (hasVocationalEdu) {
    findings.push({
      id: "education-screen",
      severity: "high",
      category: t("学历初筛", "Education filter"),
      title: t("专科/大专学历在部分大厂网申易触硬筛", "Associate / vocational degree may hit automated filters at large enterprises"),
      detail: t(
        "建议避开硬卡统招本科的大厂官网盲投，优先匹配看重实操作品集的中小研发团队、外企本土团队或精准内推。",
        "Avoid blind portal applications with strict degree gates; focus on engineering-led mid-size teams, referrals, and portfolio proof.",
      ),
    });
  }
  for (let i = 0; i < Math.min(2, diagnostics.headerAntiPatterns.length); i++) {
    findings.push({
      id: `header-anti-${i}`,
      severity: "medium",
      category: t("抬头规范", "Header check"),
      title: t("抬头信息存在减分项或定位过窄", "Header contains risky or overly narrow signals"),
      detail: diagnostics.headerAntiPatterns[i]!,
    });
  }
  const estimatedPages = diagnostics.estimatedPages ?? 1;
  if (diagnostics.sparseTrailingPageWarning || estimatedPages >= 3) {
    findings.push({
      id: "page-overflow",
      severity: "medium",
      category: t("版面篇幅", "Page length"),
      title: t(`当前预估约 ${estimatedPages} 页，存在尾页溢出风险`, `Estimated ~${estimatedPages} pages; risk of trailing overflow`),
      detail: t(
        "社招简历建议收敛在 1–2 页以内（≤ 14 条核心要点），突出近 3–5 年核心交付，避免最后一页仅剩几行。",
        "Keep resumes within 1–2 crisp pages (≤ 14 core bullets) focused on recent core impact instead of a sparse trailing page.",
      ),
    });
  }
  if (totalClaims >= 4 && verifiedMetricsCount === 0 && unverifiedMetricsCount === 0) {
    findings.push({
      id: "missing-metrics",
      severity: "medium",
      category: t("成果说服力", "Impact proof"),
      title: t("经历要点缺少可验证的结果/规模描述", "Experience bullets lack concrete scope or outcome proof"),
      detail: t(
        "后续润色时可由你补充真实交付范围、并发/设备规模或稳定运行指标（Agent 绝不帮你编造数字）。",
        "Add real delivery scope, scale, or stability outcomes during rewriting (the Agent will never invent metrics).",
      ),
    });
  }

  // 3. Tailored branching clarification questions (3–4 high-signal intake questions)
  const questions: ClarificationQuestion[] = [
    {
      id: "employment_status",
      prompt: hasShortStint || hasNowRole
        ? t("当前离职/在职状态与背调口径", "Current employment & separation status")
        : t("当前求职阶段与入职节奏", "Current job-search status & timing"),
      whyItMatters: hasShortStint || hasNowRole
        ? t("决定是否需要先锁死离职证明字眼与短期经历解释话术", "Determines background-check wording and short-tenure framing")
        : undefined,
      selection: "single",
      options: [
        { id: "negotiated_n1", label: t("协商解除 / 裁员（N+1，证明待拿或已拿）", "Mutual separation / layoff (N+1)") },
        { id: "resigned", label: t("已主动离职，随时可到岗", "Resigned, available immediately") },
        { id: "employed", label: t("目前在职，骑驴找马", "Currently employed, exploring") },
        { id: "dismissed", label: t("试用期 / 辞退（需重点规划背调口径）", "Probation / dismissal (need defense prep)") },
      ],
      allowFreeText: true,
      placeholder: t("可补充：离职证明是否已拿到、离职截止月份、短期经历原因等…", "Optional: separation letter status, exact end month, or short stint context…"),
      canSkip: true,
    },
    {
      id: "target_and_boundaries",
      prompt: t("目标岗位方向与工作方式红线", "Target tracks & non-negotiable boundaries"),
      whyItMatters: hasOnsiteStigma
        ? t("检测到工控/现场词，勾选红线后 Agent 会针对性做「去现场化」重构", "On-site signals detected; select your boundaries for resume repositioning")
        : undefined,
      selection: "multiple",
      options: [
        { id: "no_travel", label: t("不出差 / 不驻场", "No travel / on-site") },
        { id: "no_oncall", label: t("不 on-call / 拒绝无休加班", "No on-call / healthy WLB") },
        { id: "hybrid_wfh", label: t("优先居家 / 混合办公", "Remote / hybrid preferred") },
        { id: "foreign_mnc", label: t("主攻外企 / 国际化研发团队", "Foreign / international tech teams") },
        { id: "fullstack_web", label: t("纯企业级 Web 全栈（.NET / React / Vue）", "Enterprise full-stack Web") },
        { id: "ai_app", label: t("AI 应用 / Agent 开发方向", "AI / Agent application dev") },
      ],
      allowFreeText: true,
      placeholder: t("可补充目标城市或具体岗位名称…", "Optional: target city or specific role titles…"),
      canSkip: true,
    },
    {
      id: "english_level",
      prompt: t("英语真实读写与口语水平", "Actual English reading & speaking proficiency"),
      selection: "single",
      options: [
        { id: "read_and_script", label: t("读写文档没问题，口语较弱（可提前背稿自我介绍）", "Good reading/writing; weak speaking (can prep scripts)") },
        { id: "basic_interview", label: t("能应对常规英文技术面试与日常沟通", "Can handle standard English tech interviews") },
        { id: "fluent", label: t("英文流利，可直接全英文开会与协作", "Fluent for daily meetings and collaboration") },
        { id: "zh_only", label: t("只看中文岗位，暂不投英文外企", "Chinese-speaking roles only") },
      ],
      allowFreeText: false,
      canSkip: true,
    },
    {
      id: "floor_and_window",
      prompt: hasVocationalEdu
        ? t("薪资底线、空窗期预算与学历提升情况", "Salary floor, runway & degree upgrade plan")
        : t("最低薪资底线与期望求职周期", "Minimum salary floor & target search window"),
      selection: "single",
      options: [
        { id: "15_18k_3m", label: t("底线 15–18K · 3 个月内稳落地", "15–18K floor · within 3 months") },
        { id: "18_24k_3m", label: t("底线 18–24K · 3 个月内", "18–24K floor · within 3 months") },
        { id: "25k_plus", label: t("底线 25K+ · 宁缺毋滥", "25K+ floor · selective") },
        { id: "urgent_1m", label: t("1 个月内尽快拿 Offer 过渡", "Need an offer within 1 month") },
      ],
      allowFreeText: true,
      placeholder: hasVocationalEdu
        ? t("可补充：具体最低薪资、是否正在自考/成考本科…", "Optional: exact floor, degree upgrade plan…")
        : t("可补充：具体最低薪资与最长空窗期…", "Optional: exact salary floor & runway…"),
      canSkip: true,
    },
  ];

  const summaryLine = findings.length > 0
    ? t(
        `已完成本机简历初诊（0 联网 · 0 额度）：识别 ${strengths.length} 项亮点、${findings.length} 项卡点与 ${factAuditItems.length} 条待核事实`,
        `Local resume scan complete (offline · 0 tokens): ${strengths.length} strengths, ${findings.length} friction signals & ${factAuditItems.length} fact checks`,
      )
    : t(
        `已完成本机简历初诊（0 联网 · 0 额度）：已解析 ${workExps.length} 段经历与 ${totalClaims} 条要点`,
        `Local resume scan complete (offline · 0 tokens): ${workExps.length} roles & ${totalClaims} bullets parsed`,
      );

  return {
    fileName: options.fileName,
    summaryLine,
    diagnostics,
    strengths,
    findings,
    factAuditItems,
    questions,
    crossAuditRepos: (repos) => crossAuditResumeAgainstRepos(resolved, repos),
  };
}

export function formatFactAuditDecisionSummary(
  items: readonly ProactiveFactAuditItem[],
  decisions: Readonly<Record<string, FactAuditQuickDecision>>,
  t: TranslateFn,
): string {
  const lines: string[] = [];
  for (const item of items) {
    const decision = decisions[item.id];
    if (!decision) continue;
    const labelMap: Record<FactAuditQuickDecision, string> = {
      confirmed_metric: t("本人已确认系真实产线/实测数据（保留指标）", "Verified real metric (keep)"),
      estimate_remove: t("系无基线估算值（必须删除该百分比/数字，改写为具体架构解耦或业务闭环机制）", "Rough estimate — MUST remove number and rewrite as concrete mechanism"),
      team_slice: t("系团队整体成果（归属度设为 team-slice，必须划清团队背景与本人具体负责环节，不揽全功）", "Team outcome — set ownership=team-slice and separate personal slice"),
      ai_assisted_spec: t("系 Spec-Driven + AI 辅助开发（归属度设为 ai-assisted-spec，聚焦产品架构/数据模型/安全边界与验收，不写未手写的底层微指标）", "Spec-Driven AI-assisted — set ownership=ai-assisted-spec"),
      hand_coded: t("系本人独立手写且生产运行（归属度设为 hand-coded，可重点突出工程细节）", "Personally hand-coded in production — set ownership=hand-coded"),
    };
    lines.push(`- [${item.orgLabel}] "${item.snippet.slice(0, 90)}" → ${labelMap[decision]}`);
  }
  return lines.length
    ? `${t("【逐句事实与归属核查结论（硬约束）】", "[Claim-level fact & ownership decisions (hard constraints)]")}\n${lines.join("\n")}`
    : "";
}

export function buildProactiveStrategyPrompt(
  intake: ProactiveResumeIntake,
  formattedClarificationAnswers: string,
  t: TranslateFn,
  extras?: {
    factAuditSummary?: string;
    harvestedProjects?: readonly HarvestedProjectEvidence[];
  },
): string {
  const findingSummary = intake.findings
    .slice(0, 6)
    .map((item, idx) => `${idx + 1}. [${item.category}] ${item.title}：${item.detail}`)
    .join("\n");

  const strengthSummary = intake.strengths
    .slice(0, 4)
    .map((item) => `- ${item}`)
    .join("\n");

  // Send the selected summaries in the per-turn context only. User text lives across sharing changes.
  const verifiedCount = extras?.harvestedProjects?.filter((p) => p.sourceVerified).length ?? 0;
  const repoSummary = extras?.harvestedProjects?.length
    ? verifiedCount > 0
      ? t(
          `本轮已在加密上下文附带 ${extras.harvestedProjects.length} 个经本机只读源码取证的工程档案（含真实语言占比、Git 时间线与工程机制信号；请严格区分本人贡献、仿真测试指标与未提交工作区，开展跨仓库交叉诊断、遗漏高价值项目增补与三赛道作品重排）。`,
          `${extras.harvestedProjects.length} read-only source-inspected local engineering dossiers are attached in turn context (with language breakdown, Git timeline, and mechanism signals; perform cross-repo triangulation, surface omitted projects, and propose 3-track portfolio ordering while distinguishing personal scope, simulation benchmarks, and dirty worktrees).`,
        )
      : t(
          `本轮另附 ${extras.harvestedProjects.length} 个本机项目摘要，仅作线索。源码、个人分工和实际效果有待核对。`,
          `${extras.harvestedProjects.length} local project summaries are provided for this turn. Source, personal contribution and outcomes are unverified.`,
        )
    : "";

  return [
    t(
      "我刚刚导入了新简历，并完成了本机初步体检与逐句事实核查。请严格结合我的去敏简历字段、本机诊断信号、下方事实归属硬约束以及补充项目线索，制定求职策略并输出可直接审阅采纳的双语简历重构方案。",
      "I just imported my resume and completed the local checkup and claim-level fact audit. Based on my sanitized resume fields, local diagnostics, hard fact/ownership constraints, and supplemental project leads, deliver an actionable strategy and a reviewable bilingual resume refactor plan.",
    ),
    strengthSummary ? `${t("【本机识别亮点】", "[Local strengths]")}\n${strengthSummary}` : "",
    findingSummary ? `${t("【本机识别卡点】", "[Local friction signals]")}\n${findingSummary}` : "",
    extras?.factAuditSummary ?? "",
    repoSummary,
    formattedClarificationAnswers,
    t(
      "输出要求：1）正文精炼直接，先抓止损窗口；2）在 actions 中同时输出 strategy_briefing 策略画布卡、resume_refactor_plan 整份双语重构对比卡（严格遵守归属度动词上限、删除估算数字、控制 ≤ 2 页预算，并为敏感改写附带 companionInterviewNote 中英诚实面试口径），以及 next_steps 下一步建议；3）严禁编造任何未证实的数字或履历。",
      "Output instructions: 1) Keep prose concise; 2) In actions, emit strategy_briefing, resume_refactor_plan (strictly honoring ownership verb caps, removing estimated numbers, staying within <= 2 pages, and attaching companionInterviewNote defense scripts), and next_steps; 3) Never invent unverified metrics or facts.",
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
}
