import { HarvestedProjectEvidenceSchema } from "@better-me/agent-contracts";
import type {
  HarvestedEngineeringSignal,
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
    const literal = token.trim().replace(/[.*+?^${}|[\]\\]/g, "\\$&").replace(/\s+/g, "[\\s._-]+");
    out = out.replace(new RegExp(literal, "gi"), "[本人]");
  }
  return out;
}

/** Local-only identity filtering, including metadata that never appears in audit questions. */
export function redactProjectMetadata(projects: readonly HarvestedProjectEvidence[], factBase: FactBase): HarvestedProjectEvidence[] {
  const clean = (text: string, limit: number) => scrubPiiText(text, factBase).slice(0, limit);
  return projects.map(project => {
    const { publicRepoUrl, gitActivity, testEvidence, languageBreakdown } = project;
    let safeUrl = publicRepoUrl;
    if (publicRepoUrl) {
      try {
        const decoded = decodeURIComponent(publicRepoUrl);
        if (scrubPiiText(decoded, factBase) !== decoded) safeUrl = undefined;
      } catch { safeUrl = undefined; }
    }
    // The Host normally uses opaque SHA-256 IDs. Never expose a legacy identity-bearing ID.
    const id = /^repo-v2-[a-f0-9]{64}$/.test(project.id) || clean(project.id, 120) === project.id
      ? project.id : crypto.randomUUID();
    return HarvestedProjectEvidenceSchema.parse({
      ...project, id,
      name: clean(project.name, 160),
      relativePath: clean(project.relativePath, 260),
      detectedStack: project.detectedStack.map(item => clean(item, 80)),
      readmeSummary: project.readmeSummary && clean(project.readmeSummary, 600),
      publicRepoUrl: safeUrl,
      languageBreakdown: languageBreakdown && Object.fromEntries(
        Object.entries(languageBreakdown).map(([language, count]) => [clean(language, 40), count]),
      ),
      gitActivity: gitActivity && {
        ...gitActivity,
        firstCommitDate: gitActivity.firstCommitDate && clean(gitActivity.firstCommitDate, 32),
        lastCommitDate: gitActivity.lastCommitDate && clean(gitActivity.lastCommitDate, 32),
      },
      testEvidence: testEvidence && {
        ...testEvidence,
        frameworks: testEvidence.frameworks.map(name => clean(name, 60)),
        benchmarkSignals: testEvidence.benchmarkSignals.map(text => clean(text, 200)),
      },
      engineeringSignals: project.engineeringSignals?.map(signal => ({
        ...signal, label: clean(signal.label, 120), summary: clean(signal.summary, 280),
        evidenceFiles: signal.evidenceFiles.map(path => clean(path, 180)),
      })),
      domainTags: project.domainTags?.map(tag => clean(tag, 60)),
    });
  });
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
  const entries = experiences.filter(exp => exp.type !== "education");
  const canonicalUrl = (url: string) => url.trim().toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "");
  if (repo.publicRepoUrl) {
    const url = canonicalUrl(repo.publicRepoUrl);
    const byUrl = entries.filter(exp => exp.url && canonicalUrl(exp.url) === url);
    if (byUrl.length) return byUrl.length === 1 ? byUrl[0] : undefined;
  }

  // Parent directories and employer/industry keywords do not identify a project.
  const tokens = [repo.name, repo.relativePath.split(/[\\/]/).at(-1) ?? ""]
    .map(normalizeMatchToken).filter(token => token.length >= 3);
  const matches = (value?: string) => {
    const normalized = normalizeMatchToken(value ?? "");
    const words = value?.toLowerCase().replace(/[-_]/g, "").match(/[a-z0-9]+/g);
    return tokens.some(token => normalized === token || (token.length >= 4 &&
      (/^[a-z0-9]+$/.test(token) ? words?.includes(token) : normalized.includes(token))));
  };
  const projects = entries.filter(exp => matches(exp.projectName?.zh) || matches(exp.projectName?.en)
    || (exp.type !== "work" && (matches(exp.org.zh) || matches(exp.org.en))));
  if (projects.length) return projects.length === 1 ? projects[0] : undefined;

  // A work entry may use only an explicit uppercase abbreviation from the repo name.
  const acronym = repo.name.match(/(?:^|[-_ ])([A-Z]{3,6})$/)?.[1];
  const mentions = entries.filter(exp => matches(exp.title.zh) || matches(exp.title.en) ||
    exp.claims.some(claim => claim.kind !== "interview" && [claim.text.zh, claim.text.en ?? ""].some(text =>
      matches(text) || (acronym && exp.type === "work" && text.split(/[^a-zA-Z0-9]+/).includes(acronym)),
    )));
  return mentions.length === 1 ? mentions[0] : undefined;
}

const rowValidation = /导入|行号|错误行|import/i;
const batchDeduplication = /批内去重|批次去重/;

function claimMentionsSignal(claimsText: string, signal: HarvestedEngineeringSignal): boolean {
  switch (signal.category) {
    case "idempotency_conflict":
      if (batchDeduplication.test(signal.label)) return /批.{0,10}(?:去重|防重|重复)|重复流水|batch dedup/i.test(claimsText);
      return /幂等|去重|防重|重复(?:工单|请求|建单|流水|订单)|冲突检测|idempoten|duplicate|dedup|conflict/i.test(claimsText);
    case "retry_recovery":
      return /重试|失败步骤|禁止跳过|跳过原因|乱序|recoverable|retr(?:y|ies)|skip/i.test(claimsText);
    case "scheduling_pathfinding":
      return /\ba\*|astar|sipp|kuhn|munkres|匈牙利|死锁|互斥区|窄道|避让/i.test(claimsText);
    case "ai_diagnostic_fallback":
      return /时间线|规则(?:引擎|诊断|回退)|text-to-sql|证据校验|fallback/i.test(claimsText);
    case "field_tooling_simulation":
      if (rowValidation.test(signal.label)) return /(?:excel|导入).{0,12}(?:校验|行号)|(?:错误|异常|无效)行|invalid rows?/i.test(claimsText);
      return /(?:excel|导入).{0,12}(?:校验|行号)|重复标签|错误行|异常行|无效行|接口仿真|文件名.*(?:日期|过期)|清理预览/i.test(claimsText);
    case "industrial_protocol":
      return /协议(?:转换|解析|适配)|报文解析|modbus|opc[ -]?ua/i.test(claimsText);
    case "observability_audit":
      return /日志审计|链路追踪|审计日志|trace[ _-]?id|tracing/i.test(claimsText);
    case "local_first_persistence":
      return /事实.*分离|版本回滚|sqlite\s*wasm|opfs/i.test(claimsText);
    default:
      return false;
  }
}

function verificationQuestion(signal?: HarvestedEngineeringSignal): string {
  switch (signal?.category) {
    case "idempotency_conflict": return batchDeduplication.test(signal.label)
      ? "同一批里按哪些字段判断重复？如何验证跨批次的行为？"
      : "怎样识别重复或冲突？用什么样例验证处理结果？";
    case "retry_recovery": return "失败后何时重试、何时停止？如何验证恢复后的状态？";
    case "scheduling_pathfinding": return "遇到调度冲突时怎样取舍？如何验证，场景是仿真还是现场？";
    case "industrial_protocol": return "遇到异常报文或断连怎么处理？如何验证？";
    case "ai_diagnostic_fallback": return "诊断依据不足时如何处理？如何验证结论？";
    case "field_tooling_simulation": return rowValidation.test(signal.label)
      ? "遇到错误行怎么处理？如何验证其余行的结果？"
      : "工具覆盖了哪种异常场景？如何验证，哪些情况尚未覆盖？";
    case "local_first_persistence": return "写入中断时数据如何处理？怎样验证恢复结果？";
    case "observability_audit": return "如何从记录定位一次异常？怎样验证判断？";
    default: return "能举一个问题和处理过程吗？当时怎样验证，有什么结果？";
  }
}

// Keep complete questions in the bounded Agent summary, shortening only display labels.
function brief(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit - 1) + "…";
}

function contributionQuestion(signal: HarvestedEngineeringSignal | undefined, factBase: FactBase) {
  const file = signal?.evidenceFiles[0];
  const location = file ? scrubPiiText(file, factBase) : "";
  const path = location.length > 74 ? "…" + location.slice(-73) : location;
  const clue = signal ? brief(scrubPiiText(signal.label, factBase), 58) + (path ? "（" + path + "）" : "") + "。" : "";
  return clue + "本人具体做了哪一步，哪些由团队负责？" + verificationQuestion(signal);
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
    if (!repo.sourceVerified || !repo.sourceFileCount) continue;
    const matchedExp = matchRepoToExperience(repo, factBase.experiences);
    const repoName = brief(scrubPiiText(repo.name, factBase), 46);
    const sigs = repo.engineeringSignals ?? [];
    const tags = new Set(repo.domainTags ?? []);
    const testCases = repo.testEvidence?.testCaseCount ?? 0;
    const isHighValue = (repo.depthScore ?? 0) >= 22 || sigs.length > 0 || testCases >= 3;

    if (isHighValue) {
      recommendedRepoIds.add(repo.id);
    }

    if (tags.has("robotics-scheduling") || tags.has("industrial-control") || tags.has("stateful-recovery") || tags.has("engineering-tooling")) {
      industrialProjects.push(repoName);
    }
    if (tags.has("backend-reliability") || tags.has("local-first-app") || tags.has("realtime-observability") || repo.detectedStack.some((s) => /NET|React|Vue|Avalonia|Electron/i.test(s))) {
      fullstackProjects.push(repoName);
    }
    if (tags.has("applied-ai") || repo.detectedStack.some((s) => /MCP|Agent|LLM/i.test(s))) {
      aiProjects.push(repoName);
    }

    if (!matchedExp) {
      if (isHighValue && omittedHighValueProjects.length < 8) {
        const stackText = brief(scrubPiiText(repo.detectedStack.slice(0, 5).join(", "), factBase), 42);
        const testBadge = testCases > 0 ? `${testCases} 项自动化测试（静态检出，未执行）` : "";
        const details = [stackText, testBadge].filter(Boolean).join(" · ");
        const signal = sigs.find(sig => sig.evidenceFiles.length) ?? sigs[0];
        const lead = `待核对项目「${repoName}」${details ? `（${details}）` : ""}。是否参与过？`;
        const question = lead + contributionQuestion(signal, factBase);
        const related = sigs.find(other => other !== signal && signal?.evidenceFiles[0]
          && other.evidenceFiles.includes(signal.evidenceFiles[0]));
        const followup = related ? verificationQuestion(related) : "";
        omittedHighValueProjects.push(question.length + followup.length <= 360 ? question + followup : question);
      }
    } else {
      const expLabel = brief(scrubPiiText(matchedExp.projectName?.zh || matchedExp.title.zh || matchedExp.org.zh || repo.name, factBase), 60);
      const actionText = matchedExp.claims.filter(c => c.kind !== "interview").map(c => `${c.text.zh} ${c.text.en ?? ""}`).join(" ");
      const expClaimsText = [
        matchedExp.title.zh,
        matchedExp.title.en ?? "",
        ...matchedExp.techStack,
        actionText,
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
          `「${expLabel}」简历写有 TypeScript。仓库检出 JavaScript ${lb["JavaScript"] ?? 0} 个、JSX ${lb["JSX"] ?? 0} 个、TypeScript 与 TSX 共 ${tsCount} 个。本人参与的模块用了什么语言？`,
        );
      }

      // 2. Resume end date vs Git lastCommitDate
      const endYm = matchedExp.end?.trim();
      const lastCommit = repo.gitActivity?.lastCommitDate;
      if (endYm && /^\d{4}-\d{2}$/.test(endYm) && lastCommit && /^\d{4}-\d{2}-\d{2}$/.test(lastCommit)) {
        const commitYm = lastCommit.slice(0, 7);
        if (commitYm > endYm) {
          stackAndTimelineMismatches.push(
            `「${expLabel}」简历截止月份为 ${endYm}，仓库最后提交于 ${lastCommit}。本人参与到何时？请区分个人交付与团队后续维护。`,
          );
        }
      }

      // 3. Understated concrete engineering mechanisms
      for (const sig of sigs) {
        if (!claimMentionsSignal(actionText, sig) && understatedMechanisms.length < 10) {
          understatedMechanisms.push(
            `「${expLabel}」是否对应仓库「${repoName}」？简历里还没写清这条线索。${contributionQuestion(sig, factBase)}`,
          );
        }
      }
    }

    if (repo.gitActivity?.hasUncommittedChanges && stackAndTimelineMismatches.length < 8) {
      stackAndTimelineMismatches.push(
        `仓库「${repoName}」存在未提交修改。面试复盘请区分实际交付和本地在研逻辑。`,
      );
    }

    if (repo.testEvidence?.benchmarkSignals?.length && stackAndTimelineMismatches.length < 8) {
      stackAndTimelineMismatches.push(
        `仓库「${repoName}」${brief(scrubPiiText(repo.testEvidence.benchmarkSignals[0]!, factBase), 220)}。请核对实际验证环境和结果。`,
      );
    }
  }

  const recommendedTrackOrdering: string[] = [];
  if (industrialProjects.length > 0) {
    recommendedTrackOrdering.push(
      `工业软件与调度研发可核对 ${industrialProjects.slice(0, 4).join("、")}。本人负责哪些模块？有哪些可复现的场景？`,
    );
  }
  if (fullstackProjects.length > 0) {
    recommendedTrackOrdering.push(
      `后端与全栈研发可核对 ${fullstackProjects.slice(0, 4).join("、")}。本人实现了什么？如何测试，有无可核对的结果？`,
    );
  }
  if (aiProjects.length > 0) {
    recommendedTrackOrdering.push(
      `AI 应用工程可核对 ${aiProjects.slice(0, 4).join("、")}。请区分本人交付的功能和所用工具已有的能力。`,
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
