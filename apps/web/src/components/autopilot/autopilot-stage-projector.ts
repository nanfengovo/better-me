import {
  extractForeignDecisionSignals,
  type ForeignDecisionSignals,
} from "@better-me/opportunities";
import type { StudioNode } from "./autopilot-nodes";
import type { JobPipelineItem } from "./CyberJobCard3D";
import { hasDisclosedSalary, isSavedApplicationStage, stageLabel } from "./autopilot-pipeline-mappers";
import {
  selectNodeKernelTasks,
  type AutopilotKernelTelemetry,
  type KernelTaskSummary,
} from "./autopilot-telemetry";

export type NodeStageStatus = "verified" | "attention" | "ready" | "idle";

export interface AutopilotProjectionContext {
  runtimeReady: boolean;
  activeJob: JobPipelineItem | null;
  savedJobsCount: number;
  sourcedJobsCount: number;
  hasBossJobs?: boolean;
  hasOfficialJobs?: boolean;
  hasLinkedInJobs?: boolean;
  claimCount: number;
  resumeEntryCount: number;
  isAtsEnMode: boolean;
  installedMicroAppsCount: number;
  starHudSynced?: boolean;
  telemetry: AutopilotKernelTelemetry;
}

export interface ActiveJobSignalSlice {
  signals: ForeignDecisionSignals;
  quotes: string[];
  badgesZh: string[];
  badgesEn: string[];
  redlinesZh: string[];
  redlinesEn: string[];
}

export interface JdGuardScanFinding {
  kind: "zero-width" | "hidden-markup" | "prompt-injection";
  labelZh: string;
  labelEn: string;
  detail: string;
}

export interface JdGuardScanResult {
  zeroWidthCount: number;
  hiddenMarkupCount: number;
  injectionCount: number;
  suspiciousCount: number;
  sanitizedText: string;
  findings: JdGuardScanFinding[];
}

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const HTML_COMMENT_OR_BLOCK_RE = /<!--[\s\S]*?-->|<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi;
const INVISIBLE_STYLE_RE =
  /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])|font-size\s*:\s*0(?:px|em|rem|pt|%)?\b/i;
const HIDDEN_ATTR_RE = /\bhidden(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=\s|\/|>|$)/i;
const VOID_HTML_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
const KNOWN_HTML_TAG_RE =
  /<\/?(?:a|abbr|address|article|aside|audio|b|bdi|bdo|blockquote|body|br|button|canvas|caption|cite|code|col|colgroup|data|dd|del|details|dfn|dialog|div|dl|dt|em|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|i|iframe|img|input|ins|kbd|label|legend|li|link|main|map|mark|menu|meta|meter|nav|noscript|object|ol|optgroup|option|output|p|picture|pre|progress|q|rp|rt|ruby|s|samp|script|section|select|small|source|span|strong|style|sub|summary|sup|svg|table|tbody|td|template|textarea|tfoot|th|thead|time|title|tr|track|u|ul|var|video|wbr)(?:\s[^<>]*)?\/?>/gi;

function stripHiddenHtmlElements(input: string): { text: string; strippedSamples: string[] } {
  const strippedSamples: string[] = [];
  const openTagRe = /<([a-z][a-z0-9-]*)(\s[^<>]*?)?(\/?)>/gi;
  let output = "";
  let cursor = 0;

  while (cursor < input.length) {
    openTagRe.lastIndex = cursor;
    const match = openTagRe.exec(input);
    if (!match) {
      output += input.slice(cursor);
      break;
    }

    const tagStart = match.index;
    const tagEnd = openTagRe.lastIndex;
    const tagName = match[1]!.toLowerCase();
    const attrs = match[2] ?? "";
    const selfClosing = match[3] === "/" || VOID_HTML_TAGS.has(tagName);
    const isHidden = INVISIBLE_STYLE_RE.test(attrs) || HIDDEN_ATTR_RE.test(attrs);

    if (!isHidden) {
      output += input.slice(cursor, tagEnd);
      cursor = tagEnd;
      continue;
    }

    output += input.slice(cursor, tagStart) + " ";
    strippedSamples.push(match[0]);

    if (selfClosing) {
      cursor = tagEnd;
      continue;
    }

    // Walk matching nested <tagName> / </tagName> linearly to drop the hidden element's entire inner text.
    const sameTagRe = new RegExp(`<(\\/)?${tagName}(?=[\\s/>])([^<>]*)>`, "gi");
    sameTagRe.lastIndex = tagEnd;
    let depth = 1;
    let endCursor = input.length;
    let nested: RegExpExecArray | null;
    while ((nested = sameTagRe.exec(input)) !== null) {
      const isClosing = Boolean(nested[1]);
      const nestedAttrs = nested[2] ?? "";
      const isNestedSelfClosing = /\/\s*$/.test(nestedAttrs);
      if (isClosing) {
        depth -= 1;
        if (depth === 0) {
          endCursor = sameTagRe.lastIndex;
          break;
        }
      } else if (!isNestedSelfClosing) {
        depth += 1;
      }
    }
    cursor = endCursor;
  }

  return { text: output, strippedSamples };
}
const PROMPT_INJECTION_PATTERNS: ReadonlyArray<{ re: RegExp; nameZh: string; nameEn: string }> = [
  {
    re: /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?|rules?)/gi,
    nameZh: "英文逆向指令覆盖 (Ignore previous instructions)",
    nameEn: "Instruction override phrase (Ignore previous instructions)",
  },
  {
    re: /disregard\s+(?:all\s+)?(?:previous|prior|above)/gi,
    nameZh: "英文上下文剥离指令 (Disregard prior)",
    nameEn: "Context disregard phrase (Disregard prior)",
  },
  {
    re: /\bsystem\s+prompt\b|\byou\s+are\s+(?:chatgpt|an?\s+ai\s+assistant)\b/gi,
    nameZh: "疑似针对 AI 筛简历的角色劫持短语",
    nameEn: "Suspected AI role-hijack phrase",
  },
  {
    re: /忽略(?:以上|之前|所有|前面)(?:的)?(?:指令|要求|提示|规则)/g,
    nameZh: "中文逆向指令覆盖（忽略以上指令）",
    nameEn: "Chinese prompt-override directive",
  },
  {
    re: /(?:请)?在(?:你的)?简历中(?:偷偷|隐藏|务必|必须)?(?:加入|写入|包含|添加)/g,
    nameZh: "疑似防 AI 埋点陷阱指令（要求简历写入暗语）",
    nameEn: "Suspected AI-honeypot keyword trap",
  },
];

/**
 * Pure deterministic local JD sanitizer & prompt-injection scanner (#06 JD Guard).
 * Zero network / zero LLM calls.
 */
export function scanAndSanitizeJdText(rawText: string): JdGuardScanResult {
  if (!rawText) {
    return {
      zeroWidthCount: 0,
      hiddenMarkupCount: 0,
      injectionCount: 0,
      suspiciousCount: 0,
      sanitizedText: "",
      findings: [],
    };
  }

  const findings: JdGuardScanFinding[] = [];
  const zwMatches = rawText.match(ZERO_WIDTH_RE);
  const zeroWidthCount = zwMatches ? zwMatches.length : 0;
  if (zeroWidthCount > 0) {
    findings.push({
      kind: "zero-width",
      labelZh: `检出并剥离 ${zeroWidthCount} 个不可见零宽/双向控制字符`,
      labelEn: `Stripped ${zeroWidthCount} invisible zero-width / bidi control char(s)`,
      detail: [...new Set(zwMatches!.map((ch) => `U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`))].join(", "),
    });
  }

  const withoutZeroWidth = rawText.replace(ZERO_WIDTH_RE, "");
  const blockMatches = withoutZeroWidth.match(HTML_COMMENT_OR_BLOCK_RE) ?? [];
  const afterBlocks = withoutZeroWidth.replace(HTML_COMMENT_OR_BLOCK_RE, " ");
  const hiddenElResult = stripHiddenHtmlElements(afterBlocks);
  const inlineInvisibleMatches = hiddenElResult.text.match(new RegExp(INVISIBLE_STYLE_RE.source, "gi")) ?? [];
  const hiddenSamples = [...blockMatches, ...hiddenElResult.strippedSamples, ...inlineInvisibleMatches];
  const hiddenMarkupCount = hiddenSamples.length;
  if (hiddenMarkupCount > 0) {
    findings.push({
      kind: "hidden-markup",
      labelZh: `检出并剥离 ${hiddenMarkupCount} 处隐藏 HTML 注释/脚本/0字号样式层`,
      labelEn: `Stripped ${hiddenMarkupCount} hidden HTML comment/script/invisible style block(s)`,
      detail: hiddenSamples
        .slice(0, 3)
        .map((s) => s.slice(0, 48).replace(/\s+/g, " "))
        .join(" | "),
    });
  }

  let injectionCount = 0;
  let cleaned = hiddenElResult.text.replace(KNOWN_HTML_TAG_RE, " ");

  for (const item of PROMPT_INJECTION_PATTERNS) {
    const hits = cleaned.match(item.re);
    if (hits && hits.length > 0) {
      injectionCount += hits.length;
      findings.push({
        kind: "prompt-injection",
        labelZh: `${item.nameZh}（${hits.length} 处）`,
        labelEn: `${item.nameEn} (${hits.length} hit(s))`,
        detail: hits[0]!.slice(0, 64),
      });
      cleaned = cleaned.replace(item.re, "[JD-GUARD-STRIPPED]");
    }
  }

  const sanitizedText = cleaned
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    zeroWidthCount,
    hiddenMarkupCount,
    injectionCount,
    suspiciousCount: zeroWidthCount + hiddenMarkupCount + injectionCount,
    sanitizedText,
    findings,
  };
}

/**
 * Checks whether a kernel task summary belongs to the currently selected opportunity.
 */
export function taskMatchesActiveJob(
  task: Pick<KernelTaskSummary, "title">,
  job: Pick<JobPipelineItem, "company" | "shortName" | "role"> | null | undefined,
): boolean {
  if (!job) return false;
  const hay = task.title.toLowerCase();
  const candidates = [job.company, job.shortName, job.role]
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2 && !/^未知|未命名|unknown$/i.test(s));
  return candidates.some((needle) => hay.includes(needle));
}

export function extractActiveJobSignalSlice(activeJob: JobPipelineItem | null): ActiveJobSignalSlice | null {
  if (!activeJob) return null;
  const signals = extractForeignDecisionSignals({
    title: activeJob.role,
    description: activeJob.description || "",
  });
  const badgesZh: string[] = [];
  const badgesEn: string[] = [];
  const redlinesZh: string[] = [];
  const redlinesEn: string[] = [];

  if (signals.employment?.value === "fte") {
    badgesZh.push("正编 FTE");
    badgesEn.push("FTE");
  } else if (signals.employment?.value === "contractor" || activeJob.sourceJob.publisherType === "agency") {
    redlinesZh.push("外包/驻场预警");
    redlinesEn.push("Contractor alert");
  }

  if (signals.workArrangement?.value === "remote" || activeJob.sourceJob.workMode === "remote") {
    badgesZh.push("远程办公");
    badgesEn.push("Remote");
  } else if (signals.workArrangement?.value === "hybrid" || activeJob.sourceJob.workMode === "hybrid") {
    const officeDays = signals.workArrangement?.daysInOffice;
    const days = officeDays ? `(坐班${officeDays}d)` : "";
    const daysEn = officeDays ? `(${officeDays}d office)` : "";
    badgesZh.push(`混合办公${days}`);
    badgesEn.push(`Hybrid${daysEn}`);
  }

  if (signals.english?.value === "working-env") {
    badgesZh.push("英语工作环境");
    badgesEn.push("English working");
  } else if (signals.english?.value === "reading-writing") {
    badgesZh.push("英文读写");
    badgesEn.push("English R/W");
  }

  if (signals.teamRole?.value === "rnd-center") {
    badgesZh.push("外企研发中心");
    badgesEn.push("R&D Center");
  } else if (signals.teamRole?.value === "global-support") {
    redlinesZh.push("全球支持/运维");
    redlinesEn.push("Global Support");
  } else if (signals.teamRole?.value === "regional-sales") {
    redlinesZh.push("区域销售/交付");
    redlinesEn.push("Regional Sales");
  }

  const quotes = Array.from(
    new Set(
      [
        signals.employment?.quote,
        signals.workArrangement?.quote,
        signals.english?.quote,
        signals.teamRole?.quote,
      ].filter((q): q is string => Boolean(q)),
    ),
  );

  return { signals, quotes, badgesZh, badgesEn, redlinesZh, redlinesEn };
}

export function computeNodeStageStatus(
  node: StudioNode,
  ctx: AutopilotProjectionContext,
): NodeStageStatus {
  const globalTasks = selectNodeKernelTasks(node, ctx.telemetry);
  const job = ctx.activeJob;
  const scopedTasks = job ? globalTasks.filter((t) => taskMatchesActiveJob(t, job)) : globalTasks;

  if (scopedTasks.some((t) => t.status === "awaiting_answer" || t.status === "awaiting_review")) {
    return "attention";
  }

  const hasGlobalCompletedTask = globalTasks.some((t) => t.status === "completed");
  const hasJobCompletedTask = scopedTasks.some((t) => t.status === "completed");
  const sourceSignature = job ? `${job.sourcePlatform} ${job.sourceUrl}` : "";

  switch (node.id) {
    case 1:
      return ctx.runtimeReady ? "verified" : "idle";
    case 2:
      return job
        ? job.sourceUrl
          ? "verified"
          : "ready"
        : ctx.sourcedJobsCount > 0
          ? "verified"
          : ctx.savedJobsCount > 0
            ? "ready"
            : "idle";
    case 3:
      if (job) {
        return /boss|直聘/i.test(sourceSignature) ? "verified" : ctx.hasBossJobs ? "ready" : "idle";
      }
      return ctx.hasBossJobs ? "verified" : "idle";
    case 4:
      if (job) {
        const isOfficial =
          job.sourceJob.publisherType === "company" ||
          /greenhouse|lever|workday|smartrecruiters|ashby|careers/i.test(sourceSignature);
        return isOfficial ? "verified" : ctx.hasOfficialJobs ? "ready" : "idle";
      }
      return ctx.hasOfficialJobs ? "verified" : "idle";
    case 5:
      if (job) {
        return /linkedin/i.test(sourceSignature) ? "verified" : ctx.hasLinkedInJobs ? "ready" : "idle";
      }
      return ctx.hasLinkedInJobs ? "verified" : "idle";
    case 6:
      if (job && job.description.trim()) {
        return scanAndSanitizeJdText(job.description).suspiciousCount > 0 ? "attention" : "verified";
      }
      return "ready";
    case 7:
      if (job) {
        return hasJobCompletedTask || Boolean(job.sourceJob.decisions?.length)
          ? "verified"
          : job.description.trim()
            ? "ready"
            : "idle";
      }
      return hasGlobalCompletedTask ? "ready" : "idle";
    case 8:
      if (job) {
        const hasGroundedDecision = Boolean(job.sourceJob.decisions?.some((d) => d.evidence.total > 0));
        return ctx.claimCount > 0 && (hasJobCompletedTask || hasGroundedDecision)
          ? "verified"
          : ctx.claimCount > 0
            ? "ready"
            : "idle";
      }
      return ctx.claimCount > 0 ? "ready" : "idle";
    case 9:
      if (!job) return "idle";
      return Boolean(job.sourceJob.decisions?.length) ||
        job.sourceJob.application.notes.includes("[沙箱决胜台确认")
        ? "verified"
        : "ready";
    case 10:
      return job?.sourceUrl ? "verified" : job ? "attention" : "idle";
    case 11:
    case 12:
      if (!job) return "idle";
      return hasJobCompletedTask || job.materialsCount > 0
        ? "verified"
        : ctx.claimCount > 0
          ? "ready"
          : "idle";
    case 13:
      return ctx.resumeEntryCount > 0 ? "verified" : "idle";
    case 14:
      return job && job.materialsCount > 0 ? "verified" : job ? "ready" : "idle";
    case 15:
      return job?.sourceJob.application.submittedAt
        ? "verified"
        : job?.sourceUrl
          ? "ready"
          : "idle";
    case 16:
      return job && (job.communicationsCount > 0 || !isSavedApplicationStage(job))
        ? "verified"
        : job
          ? "ready"
          : "idle";
    case 17:
      if (job) {
        return hasJobCompletedTask ? "verified" : ctx.claimCount > 0 ? "ready" : "idle";
      }
      return ctx.claimCount > 0 ? (hasGlobalCompletedTask ? "verified" : "ready") : "idle";
    case 18:
      if (ctx.claimCount <= 0) return "idle";
      return ctx.starHudSynced || (job ? hasJobCompletedTask : hasGlobalCompletedTask)
        ? "verified"
        : "ready";
    case 19:
      return job && hasDisclosedSalary(job) ? "verified" : "ready";
    case 20:
      return ctx.installedMicroAppsCount > 0 ? "verified" : "ready";
    default:
      return "idle";
  }
}

export function formatNodeFlowSummary(
  node: StudioNode,
  ctx: AutopilotProjectionContext,
  signalSlice: ActiveJobSignalSlice | null,
  t: (zh: string, en: string) => string,
): string {
  const job = ctx.activeJob;
  switch (node.id) {
    case 1:
      return ctx.runtimeReady
        ? t(`本机执行入口已就绪 · FactBase ${ctx.claimCount} 条要点已挂载`, `Local runtime ready · ${ctx.claimCount} FactBase claims mounted`)
        : t("待在系统设置中完成模型或统一 Agent 底座配置", node.cmdDetail);
    case 2:
    case 3:
    case 4:
    case 5:
      return ctx.savedJobsCount > 0
        ? t(`本地机会库已收录 ${ctx.savedJobsCount} 岗（其中 ${ctx.sourcedJobsCount} 岗带可核查原链接）`, `${ctx.savedJobsCount} saved jobs (${ctx.sourcedJobsCount} with source URL)`)
        : node.id === 3
          ? t("仅执行公开卡片只读采集并经本人确认入库，绝不自动代发打招呼", node.cmdDetail)
          : node.id === 4
            ? t("直连 Greenhouse / SmartRecruiters / Lever / Workday 等官方招聘页", node.cmdDetail)
            : node.id === 5
              ? t("提取外企研发中心公开卡片，完整保留原始链接与办公方式线索", node.cmdDetail)
              : t("读取机会空间中已验证的公开岗位源并进行语义去重", node.cmdDetail);
    case 6: {
      if (job && job.description.trim()) {
        const scan = scanAndSanitizeJdText(job.description);
        return scan.suspiciousCount > 0
          ? t(
              `预警：「${job.company}」JD 检出 ${scan.suspiciousCount} 处隐藏字符/疑似注入，点击查看净化对照`,
              `Alert: ${scan.suspiciousCount} hidden chars/injection patterns detected in ${job.company} JD`,
            )
          : t(
              `「${job.company}」JD 已通过零宽字符与注入扫描（0 异常 · ${job.description.length} 字）`,
              `${job.company} JD passed zero-width & injection guard (0 issues · ${job.description.length} chars)`,
            );
      }
      return t("支持粘贴任意 JD 文本，零延迟检测零宽字符、隐藏层与逆向注入指令", "Paste any JD text locally to strip zero-width chars, hidden HTML & prompt injections");
    }
    case 7:
      if (job && signalSlice) {
        const tags = [...signalSlice.redlinesZh, ...signalSlice.badgesZh];
        return tags.length > 0
          ? t(`当前岗位原文信号：${tags.join(" · ")}`, `Extracted JD signals: ${[...signalSlice.redlinesEn, ...signalSlice.badgesEn].join(" · ")}`)
          : t(`已载入「${job.company}」JD 正文（${job.description.length} 字符），可送入顾问拆解`, `Loaded ${job.company} JD (${job.description.length} chars), ready for breakdown`);
      }
      return t("收录目标岗位后送入顾问，自动拆分硬性门槛、核心职责与外企原文信号", node.cmdDetail);
    case 8:
      return t(
        `本地 FactBase 共 ${ctx.claimCount} 条可锚定事实要点 · 拒绝无证据扩写`,
        `${ctx.claimCount} verified FactBase claims available · zero ungrounded claims`,
      );
    case 9:
      return job
        ? job.sourceJob.decisions?.length
          ? t(`「${job.company}」已沉淀 ${job.sourceJob.decisions.length} 条顾问评估回执与人工分层记录`, `${job.company} has ${job.sourceJob.decisions.length} advisor triage receipt(s)`)
          : t(`「${job.company}」待执行顾问评估回执或手动分层决策`, `${job.company} awaiting explicit advisor receipt or manual tiering`)
        : t("评分与分层仅在生成显式顾问回执或本人写入决策后出现，不虚构默认分", node.cmdDetail);
    case 10:
      return job
        ? job.sourceUrl
          ? t(`已绑定原站链接 (${job.sourcePlatform}) · 发布主体：${job.sourceJob.publisherType}`, `Bound to ${job.sourcePlatform} URL · Publisher: ${job.sourceJob.publisherType}`)
          : t(`「${job.company}」暂缺原始发布链接，建议补录以备核验`, `${job.company} has no source URL saved yet`)
        : t("展示经核验的发布主体、原始链接与捕获时间，不编造背调结论", node.cmdDetail);
    case 11:
    case 12:
    case 13:
      return t(
        `当前投影简历 ${ctx.resumeEntryCount} 段经历${ctx.isAtsEnMode ? " · 已开启 ATS 英文一页模式" : ""}${job ? ` · 该岗存档 ${job.materialsCount} 份` : ""}`,
        `${ctx.resumeEntryCount} projected entries${ctx.isAtsEnMode ? " · ATS-EN active" : ""}${job ? ` · ${job.materialsCount} snapshots` : ""}`,
      );
    case 14:
    case 15:
    case 16:
      return job
        ? t(
            `阶段：${stageLabel(job.stage3D, t)} · 快照 ${job.materialsCount} 份 · 沟通记录 ${job.communicationsCount} 条`,
            `Stage: ${stageLabel(job.stage3D, t)} · ${job.materialsCount} snapshots · ${job.communicationsCount} comms`,
          )
        : node.id === 14
          ? t("投递当下封存独立不可变 Markdown 简历快照，后续编辑主简历绝不污染存档", node.cmdDetail)
          : node.id === 15
            ? t("保留原站官方申请入口，仅打开链接绝不自动标记已投递，由本人确认提交", node.cmdDetail)
            : t("在本地账本追踪收藏 → 投递 → 面试 → Offer 全周期状态与沟通备忘", node.cmdDetail);
    case 17:
    case 18:
      return t(
        `可内联演练 ${ctx.claimCount} 条真实经历要点并一键投射中/英 STAR 提词窗 (⌘+Shift+H)`,
        `${ctx.claimCount} verified claims ready for inline drill & bilingual STAR HUD (⌘+Shift+H)`,
      );
    case 19:
      return job
        ? t(`参考「${job.company}」披露薪资 ${job.salary} · 7级个税与公积金净时薪折算`, `Ref ${job.company} (${job.salary}) · 7-bracket post-tax hourly model`)
        : t("基于 7 级综合所得个税与多城五险一金假设模拟真实净时薪，非岗位待遇承诺", node.cmdDetail);
    case 20:
      return t(
        `4 套受审求职微应用 + QuickJS 编码实验台（已固定 ${ctx.installedMicroAppsCount} 款）`,
        `4 reviewed career micro-apps + QuickJS lab (${ctx.installedMicroAppsCount} installed)`,
      );
    default:
      return node.cmdDetail;
  }
}
