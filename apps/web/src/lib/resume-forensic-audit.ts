import type {
  HarvestedProjectEvidence,
  PdfAtsPreflightDiagnostic,
  RepoCrossAuditSummary,
} from "@better-me/agent-contracts";
import type { Experience, FactBase, PdfAtsPreflightSummary } from "@better-me/core";

export interface BilingualAndCredentialAuditResult {
  pdfAtsPreflight?: PdfAtsPreflightDiagnostic;
  bilingualConflicts: string[];
  credibilityRisks: string[];
  educationCredentialNotes: string[];
}

function normalizeMatchToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s\-_./\\()[\]（）【】·:：]/g, "")
    .trim();
}

function scrubPiiText(raw: string, factBase: FactBase): string {
  let out = raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/(?:\+?\d{1,3}[\s-]?)?(?:1[3-9]\d{9}|\d{3}[\s.-]\d{4}[\s.-]\d{4})/g, "[phone]");
  const candidates = [
    factBase.profile.displayName.zh,
    factBase.profile.displayName.en,
    factBase.profile.email,
    factBase.profile.phone,
  ].filter((v): v is string => Boolean(v && v.trim().length >= 2));
  for (const token of candidates) {
    out = out.split(token.trim()).join("[本人]");
  }
  return out;
}

function extractPercentages(text: string): string[] {
  const matches = text.match(/\d+(?:\.\d+)?\s*%/g) ?? [];
  return [...new Set(matches.map((m) => m.replace(/\s+/g, "")))];
}

function hasDuplicatePunctuation(text: string): boolean {
  return /(?<!\.)\.\.(?!\.)|,,|;;|。。|，，|；；|、、|\.\s+\./.test(text);
}

export function toPdfAtsPreflightDiagnostic(
  summary: PdfAtsPreflightSummary | undefined,
): PdfAtsPreflightDiagnostic | undefined {
  if (!summary) return undefined;
  return {
    numPages: Math.min(100, Math.max(0, Math.trunc(summary.numPages))),
    extractedCharCount: Math.max(0, Math.trunc(summary.extractedCharCount)),
    clickableLinkCount: Math.max(0, Math.trunc(summary.clickableLinkCount)),
    vectorPathOpCount: Math.max(0, Math.trunc(summary.vectorPathOpCount)),
    rasterImageOpCount: Math.max(0, Math.trunc(summary.rasterImageOpCount)),
    fontTextOpCount: Math.max(0, Math.trunc(summary.fontTextOpCount)),
    diagnosis: summary.diagnosis,
    severity: summary.severity,
  };
}

/**
 * 100% deterministic, zero-token cross-locale (`zh` vs `en`) & physical PDF forensic check.
 * Catches 0-char vector-outlined PDFs (even after OCR), conflicting zh/en metrics (e.g. 90% vs 97%),
 * CHSI `Junior College` vs `Associate Degree` credential wording gaps, and duplicate punctuation.
 */
export function auditBilingualAndCredentialConsistency(
  factBase: FactBase,
): BilingualAndCredentialAuditResult {
  const pdfAtsPreflight = toPdfAtsPreflightDiagnostic(factBase.importSource?.pdfAtsPreflight);
  const bilingualConflicts: string[] = [];
  const credibilityRisks: string[] = [];
  const educationCredentialNotes: string[] = [];
  let duplicatePunctuationFlagged = false;

  const headlineZh = factBase.profile.headline?.zh?.trim() ?? "";
  const headlineEn = factBase.profile.headline?.en?.trim() ?? "";
  if ((headlineZh && hasDuplicatePunctuation(headlineZh)) || (headlineEn && hasDuplicatePunctuation(headlineEn))) {
    duplicatePunctuationFlagged = true;
    bilingualConflicts.push("个人简介/抬头存在连续重复标点瑕疵（如 .. 或 ，，），建议在正式导出前清理");
  }

  for (const exp of factBase.experiences) {
    const label = scrubPiiText(exp.projectName?.zh?.trim() || exp.org.zh?.trim() || exp.title.zh?.trim() || "经历项", factBase);

    if (exp.type === "education") {
      const zhEdu = `${exp.org.zh ?? ""} ${exp.title.zh ?? ""} ${exp.claims.map((c) => c.text.zh).join(" ")}`;
      const enEdu = `${exp.org.en ?? ""} ${exp.title.en ?? ""} ${exp.claims.map((c) => c.text.en ?? "").join(" ")}`;
      const isJuniorCollegeZh = /大专|专科|职业技术学院|职业学院|高等专科/.test(zhEdu);
      if (isJuniorCollegeZh && /\bassociate(?:'s)?\s+(?:degree|of)\b/i.test(enEdu)) {
        const msg =
          "英文学历口径校准：学信网英文认证报告（CHSI Online Verification Report）对国内专科层次的标准表述为「Junior College」，当前英文稿写「Associate Degree」，建议直接沿用认证件官方英文口径以消除外企背调解释成本";
        educationCredentialNotes.push(msg);
        bilingualConflicts.push(msg);
      }
      if (/工程技术/.test(zhEdu) && /\bengineering\b/i.test(enEdu) && !/\bengineering\s+technology\b/i.test(enEdu)) {
        const majorMsg =
          "英文专业全称核对：中文专业含「工程技术」，但英文仅写「Engineering」（遗漏 Technology），建议与学信网英文认证报告逐字对齐";
        educationCredentialNotes.push(majorMsg);
        bilingualConflicts.push(majorMsg);
      }
    }

    for (const claim of exp.claims) {
      if (claim.kind === "interview" || claim.kind === "pitfall") continue;
      const zh = claim.text.zh?.trim() ?? "";
      const en = claim.text.en?.trim() ?? "";

      if (!duplicatePunctuationFlagged && ((zh && hasDuplicatePunctuation(zh)) || (en && hasDuplicatePunctuation(en)))) {
        duplicatePunctuationFlagged = true;
        bilingualConflicts.push(`「${label}」文案存在重复标点（如连续句点或逗号），建议清理`);
      }

      if (zh && en) {
        const zhPcts = extractPercentages(zh);
        const enPcts = extractPercentages(en);
        if (zhPcts.length > 0 && enPcts.length > 0) {
          const mismatch =
            zhPcts.some((p) => !enPcts.includes(p)) || enPcts.some((p) => !zhPcts.includes(p));
          if (mismatch && bilingualConflicts.length < 10) {
            bilingualConflicts.push(
              `「${label}」中英文量化数据不一致：中文写 ${zhPcts.join("/")}，英文写 ${enPcts.join("/")}；请统一真实测量口径或省略无实测依据的百分比`,
            );
          }
        }
      }

      if (claim.metric?.confirmed !== true && credibilityRisks.length < 10) {
        const combined = `${zh} ${en}`;
        if (/(?:识别率|准确率|OCR)[^\n。；]{0,16}\d+\s*%/i.test(combined)) {
          credibilityRisks.push(
            `「${label}」含识别率/准确率百分比但尚未确认独立实测基准，面试易被追问测试集规模与本人算法边界，建议明确团队链路范围或暂省百分比`,
          );
        } else if (/(?:周期|耗时|效率|复用率?)[^\n。；]{0,14}(?:降低|提升|缩短|减少|达)\s*\d+\s*%/i.test(combined)) {
          credibilityRisks.push(
            `「${label}」含效能/复用率百分比估算，若无完整前后对比记录，建议改写为具体复用模块、接口抽象或预校验机制`,
          );
        }
      }
    }
  }

  const hasExternalLinks =
    (factBase.profile.links?.length ?? 0) > 0 ||
    factBase.experiences.some((e) => Boolean(e.url?.trim())) ||
    Boolean(factBase.profile.email?.trim());

  if (pdfAtsPreflight && pdfAtsPreflight.clickableLinkCount === 0 && hasExternalLinks) {
    credibilityRisks.push(
      "导入的原 PDF 可点击超链接数为 0，招聘方无法直接点击邮箱或 GitHub 作品集链接；重新导出时请保留 PDF 数字文本与超链接层",
    );
  }

  return {
    ...(pdfAtsPreflight ? { pdfAtsPreflight } : {}),
    bilingualConflicts: bilingualConflicts.slice(0, 12),
    credibilityRisks: credibilityRisks.slice(0, 12),
    educationCredentialNotes: educationCredentialNotes.slice(0, 6),
  };
}

function matchRepoToExperience(repo: HarvestedProjectEvidence, experiences: readonly Experience[]): Experience | undefined {
  const pathSegments = repo.relativePath
    .split("/")
    .map(normalizeMatchToken)
    .filter((t) => t.length >= 3);
  const repoTokens = [
    ...new Set([
      normalizeMatchToken(repo.name),
      ...pathSegments,
    ].filter((t) => t.length >= 3)),
  ];

  if (repo.publicRepoUrl) {
    const cleanRepoUrl = repo.publicRepoUrl.toLowerCase().replace(/\/+$/, "");
    const byUrl = experiences.find((exp) => exp.url && exp.url.toLowerCase().replace(/\/+$/, "") === cleanRepoUrl);
    if (byUrl) return byUrl;
  }

  for (const exp of experiences) {
    if (exp.type === "education") continue;
    const headerCandidates = [
      exp.title.zh,
      exp.title.en ?? "",
      exp.projectName?.zh ?? "",
      exp.projectName?.en ?? "",
      exp.org.zh,
      exp.org.en ?? "",
      exp.url ?? "",
    ]
      .map(normalizeMatchToken)
      .filter((t) => t.length >= 3);

    const claimsAndTagsBlob = normalizeMatchToken(
      [
        ...exp.claims.flatMap((c) => [c.text.zh, c.text.en ?? "", ...c.tags]),
        ...exp.techStack,
      ].join(" "),
    );
    const allBlob = `${headerCandidates.join(" ")} ${claimsAndTagsBlob}`;

    for (const rt of repoTokens) {
      if (
        headerCandidates.some((ct) => ct.includes(rt) || rt.includes(ct)) ||
        (rt.length >= 4 && claimsAndTagsBlob.includes(rt)) ||
        (rt.includes("betterme") && allBlob.includes("betterme")) ||
        ((rt.includes("storage") || rt.includes("ism")) && (allBlob.includes("storage") || allBlob.includes("存储管理"))) ||
        ((rt.includes("erack") || rt.includes("rcs")) &&
          exp.type === "work" &&
          (allBlob.includes("rcs") || allBlob.includes("新松") || allBlob.includes("任务调度") || allBlob.includes("料架") || allBlob.includes("机器人")))
      ) {
        return exp;
      }
    }
  }
  return undefined;
}

function claimMentionsSignalCategory(claimsText: string, category: string): boolean {
  switch (category) {
    case "idempotency_conflict":
      return /幂等|重复(?:工单|请求|建单)|冲突检测|idempoten|duplicate|conflict/i.test(claimsText);
    case "retry_recovery":
      return /分次重试|失败步骤|禁止跳过|跳过原因|乱序|recoverable|skip/i.test(claimsText);
    case "scheduling_pathfinding":
      return /\ba\*|astar|sipp|kuhn|munkres|匈牙利|死锁|互斥区|窄道|避让/i.test(claimsText);
    case "ai_diagnostic_fallback":
      return /时间线|规则(?:引擎|诊断|回退)|text-to-sql|证据校验|fallback/i.test(claimsText);
    case "field_tooling_simulation":
      return /excel.*(?:导入|校验)|重复标签|错误行|接口仿真|文件名.*(?:日期|过期)|清理预览/i.test(claimsText);
    case "local_first_persistence":
      return /事实.*分离|版本回滚|sqlite\s*wasm|opfs/i.test(claimsText);
    default:
      return false;
  }
}

export interface DetailedRepoCrossAudit extends RepoCrossAuditSummary {
  recommendedRepoIds: string[];
}

/**
 * Cross-examines `FactBase` against user-scanned local `HarvestedProjectEvidence[]` (0 tokens, 100% deterministic).
 * Surfaces omitted high-depth repos (e.g. FMS / SIDEA), JS/JSX vs TypeScript stack drift (e.g. InvestBrain),
 * stale resume dates vs Git `lastCommitDate`, dirty worktree/simulation caveats, and 3-track portfolio ordering.
 */
export function crossAuditResumeAgainstRepos(
  factBase: FactBase,
  repos: readonly HarvestedProjectEvidence[],
): DetailedRepoCrossAudit {
  const omittedHighValueProjects: string[] = [];
  const stackAndTimelineMismatches: string[] = [];
  const understatedMechanisms: string[] = [];
  const recommendedRepoIds = new Set<string>();

  const industrialProjects: string[] = [];
  const fullstackProjects: string[] = [];
  const aiProjects: string[] = [];

  for (const repo of repos) {
    const matchedExp = matchRepoToExperience(repo, factBase.experiences);
    const sigs = repo.engineeringSignals ?? [];
    const tags = new Set(repo.domainTags ?? []);
    const testCases = repo.testEvidence?.testCaseCount ?? 0;
    const isHighValue = (repo.depthScore ?? 0) >= 22 || sigs.length > 0 || testCases >= 3;

    if (isHighValue) {
      recommendedRepoIds.add(repo.id);
    }

    if (tags.has("robotics-scheduling") || tags.has("industrial-control") || tags.has("stateful-recovery") || tags.has("engineering-tooling")) {
      industrialProjects.push(repo.name);
    }
    if (tags.has("backend-reliability") || tags.has("local-first-app") || tags.has("realtime-observability") || repo.detectedStack.some((s) => /NET|React|Vue|Avalonia|Electron/i.test(s))) {
      fullstackProjects.push(repo.name);
    }
    if (tags.has("applied-ai") || repo.detectedStack.some((s) => /MCP|Agent|LLM/i.test(s))) {
      aiProjects.push(repo.name);
    }

    if (!matchedExp) {
      if (isHighValue && omittedHighValueProjects.length < 8) {
        const stackText = repo.detectedStack.slice(0, 5).join(", ") || repo.relativePath;
        const testBadge = testCases > 0 ? ` · ${testCases} 项自动化测试` : "";
        const sigText = sigs.length > 0 ? ` · 已检出机制：${sigs.slice(0, 3).map((s) => s.label).join(" / ")}` : "";
        omittedHighValueProjects.push(
          `高价值项目遗漏：「${repo.name}」（${stackText}${testBadge}${sigText}）未写入当前简历，建议根据目标赛道增补为核心项目经历`,
        );
      }
    } else {
      const expLabel = scrubPiiText(matchedExp.projectName?.zh || matchedExp.title.zh || matchedExp.org.zh || repo.name, factBase);
      const expClaimsText = [
        matchedExp.title.zh,
        matchedExp.title.en ?? "",
        ...matchedExp.techStack,
        ...matchedExp.claims.map((c) => `${c.text.zh} ${c.text.en ?? ""}`),
      ].join(" ");

      // 1. TypeScript vs JavaScript/JSX verification
      const lb = repo.languageBreakdown ?? {};
      const jsCount = (lb["JavaScript"] ?? 0) + (lb["JSX"] ?? 0);
      const tsCount = (lb["TypeScript"] ?? 0) + (lb["TSX"] ?? 0);
      if (
        /\btypescript\b|\bts\b/i.test(expClaimsText) &&
        jsCount >= 8 &&
        tsCount <= Math.max(3, Math.floor(jsCount * 0.08))
      ) {
        stackAndTimelineMismatches.push(
          `技术栈标注偏差：「${expLabel}」简历写有 TypeScript，但本机源码实测 JavaScript ${lb["JavaScript"] ?? 0} 个 + JSX ${lb["JSX"] ?? 0} 个、TypeScript 仅 ${tsCount} 个；建议按实情改为 React / JavaScript${repo.detectedStack.includes("SQLite WASM") ? " / SQLite WASM" : ""}${repo.detectedStack.includes("OPFS") ? " / OPFS" : ""}`,
        );
      }

      // 2. Resume end date vs Git lastCommitDate
      const endYm = matchedExp.end?.trim();
      const lastCommit = repo.gitActivity?.lastCommitDate;
      if (endYm && /^\d{4}-\d{2}$/.test(endYm) && lastCommit && /^\d{4}-\d{2}-\d{2}$/.test(lastCommit)) {
        const commitYm = lastCommit.slice(0, 7);
        if (commitYm > endYm) {
          stackAndTimelineMismatches.push(
            `时间线滞后：「${expLabel}」简历截止月份为 ${endYm}，但本机 Git 提交持续至 ${lastCommit}，建议更新项目周期或区分核心交付与后续迭代维护`,
          );
        }
      }

      // 3. Understated concrete engineering mechanisms
      for (const sig of sigs) {
        if (!claimMentionsSignalCategory(expClaimsText, sig.category) && understatedMechanisms.length < 10) {
          const fileHint = sig.evidenceFiles.length > 0 ? `（源码位置：${sig.evidenceFiles.slice(0, 2).join(", ")}）` : "";
          understatedMechanisms.push(
            `技术深度低估（「${expLabel}」← 仓库 ${repo.name}）：源码含【${sig.label}】— ${sig.summary}${fileHint}，建议替换笼统模块罗列，展开为具体工程闭环`,
          );
        }
      }
    }

    if (repo.gitActivity?.hasUncommittedChanges && stackAndTimelineMismatches.length < 8) {
      stackAndTimelineMismatches.push(
        `未提交工作区提醒：仓库「${repo.name}」存在未提交修改（dirty worktree），面试复盘请以实际联调交付版本为准，区分本地在研逻辑`,
      );
    }

    if (repo.testEvidence?.benchmarkSignals?.length && stackAndTimelineMismatches.length < 8) {
      stackAndTimelineMismatches.push(
        `仿真测试边界提醒：仓库「${repo.name}」${repo.testEvidence.benchmarkSignals[0]}`,
      );
    }
  }

  const recommendedTrackOrdering: string[] = [];
  if (industrialProjects.length > 0) {
    recommendedTrackOrdering.push(
      `主投方向一（工业软件 / 机器人调度研发）：重点前置 ${industrialProjects.slice(0, 4).join(" → ")}，突出跨系统协议协同、复杂任务状态恢复与调度仿真验证`,
    );
  }
  if (fullstackProjects.length > 0) {
    recommendedTrackOrdering.push(
      `方向二（通用 .NET / 企业级全栈研发）：重点组合 ${fullstackProjects.slice(0, 4).join(" → ")}，将工控经验转化为业务幂等、分布式异常补偿、实时推送与跨平台独立交付`,
    );
  }
  if (aiProjects.length > 0) {
    recommendedTrackOrdering.push(
      `方向三（AI 应用工程 / 工业 Agent）：重点前置 ${aiProjects.slice(0, 4).join(" → ")}，突出跨源日志诊断 + 规则回退、证据来源核验与多模型容错架构`,
    );
  }

  return {
    omittedHighValueProjects: omittedHighValueProjects.slice(0, 8),
    stackAndTimelineMismatches: stackAndTimelineMismatches.slice(0, 8),
    understatedMechanisms: understatedMechanisms.slice(0, 10),
    recommendedTrackOrdering: recommendedTrackOrdering.slice(0, 4),
    recommendedRepoIds: [...recommendedRepoIds],
  };
}
