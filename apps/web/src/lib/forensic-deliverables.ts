import type { HarvestedProjectEvidence } from "@better-me/agent-contracts";
import { getResumeSectionOrder, projectResume, resolveResumeFactBase, type ProjectedResume } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";
import type { ResumeRefactorPlanViewData } from "../services/agent-client";
import { activeRefactorResumeView, selectRefactorResumeView } from "./refactor-resume-view";
import {
  buildCareerDiagnosticSnapshot,
  type RefactorCompileGateReport,
} from "./resume-agent-context";
import {
  auditBilingualAndCredentialConsistency,
  crossAuditResumeAgainstRepos,
} from "./resume-forensic-audit";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeSafeHref(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (/^mailto:[^\s<>"]+$/i.test(trimmed) || /^tel:[+\d\s()-]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export interface HtmlTextLayerVerification {
  extractableCharCount: number;
  clickableLinkCount: number;
  hasVectorTextOutlineTrap: boolean;
  passesAtsTextLayer: boolean;
}

const MIN_ATS_TEXT_CHARS = 80;

/**
 * Verifies that generated HTML resume markup preserves a real extractable UTF-8 text layer
 * and clickable anchor links without SVG/canvas text-to-path outlining traps.
 */
export function verifyHtmlDigitalTextLayer(html: string): HtmlTextLayerVerification {
  // The preview passes the entire download. Only the printed sheet counts, just as in the export badge.
  const sheet = html.match(/<main\b[^>]*\bid=["']resume-sheet["'][^>]*>[\s\S]*?<\/main>/i)?.[0] ?? html;
  const withoutStyleAndScript = sheet
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<div[^>]*class="[^"]*no-print[^"]*"[\s\S]*?<\/div>/gi, " ");
  const plainText = withoutStyleAndScript
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const links = withoutStyleAndScript.match(/<a\s+[^>]*href="(?:https?:|mailto:|tel:)[^"]+"/gi) ?? [];
  const hasVectorTextOutlineTrap = /<svg[\s\S]*?<path[\s\S]*?data-outlined-glyph/i.test(withoutStyleAndScript);
  return {
    extractableCharCount: plainText.length,
    clickableLinkCount: links.length,
    hasVectorTextOutlineTrap,
    passesAtsTextLayer: plainText.length >= MIN_ATS_TEXT_CHARS && !hasVectorTextOutlineTrap,
  };
}

export function textLayerBadge(check: HtmlTextLayerVerification, locale: "zh" | "en"): string {
  const { extractableCharCount, clickableLinkCount, passesAtsTextLayer, hasVectorTextOutlineTrap } = check;
  if (locale === "en") {
    const reason = hasVectorTextOutlineTrap ? "outlined text" : `fewer than ${MIN_ATS_TEXT_CHARS} characters`;
    const status = passesAtsTextLayer ? "✓ ATS text layer passed" : `ATS text layer failed (${reason})`;
    return `${status} · ${extractableCharCount} characters · ${clickableLinkCount} links`;
  }
  const reason = hasVectorTextOutlineTrap ? "检测到文字转曲" : `正文不足 ${MIN_ATS_TEXT_CHARS} 字符`;
  const status = passesAtsTextLayer ? "✓ ATS 文字层自检通过" : `ATS 文字层自检未通过（${reason}）`;
  return `${status} · 可提取 ${extractableCharCount} 字符 · 可点击链接 ${clickableLinkCount} 个`;
}

/**
 * Deliverable 1: Full Forensic Diagnosis, Credibility Audit & 3-Track Repositioning Report (`.md`).
 */
export function buildForensicDiagnosisReportMarkdown(params: {
  doc: BetterMeDocument;
  plan: ResumeRefactorPlanViewData;
  report: RefactorCompileGateReport;
  mountedProjects?: readonly HarvestedProjectEvidence[];
}): string {
  const { doc, plan, report } = params;
  const mountedProjects = (params.mountedProjects ?? []).filter((project) => project.sourceVerified === true);
  const activeView = activeRefactorResumeView(doc);
  const resolved = resolveResumeFactBase(doc.factBase, activeView);
  const projected = projectResume(resolved, activeView);
  const diag = buildCareerDiagnosticSnapshot(resolved, activeView, projected, undefined, mountedProjects);
  const bilingualAudit = auditBilingualAndCredentialConsistency(resolved);
  const repoAudit = mountedProjects.length > 0 ? crossAuditResumeAgainstRepos(resolved, mountedProjects) : undefined;

  const lines: string[] = [
    `# ${plan.title} — 深度取证诊断与三赛道重构报告`,
    plan.subtitle ? `> ${plan.subtitle}` : `> 由 BetterMe 本地优先取证引擎生成 · 导出时间：${new Date().toISOString().slice(0, 10)}`,
    "",
    "## 一、PDF 物理文本层与投递可解析性核查",
  ];

  const preflight = diag.pdfAtsPreflight;
  if (preflight) {
    lines.push(
      "| 检查项 | 原始导入 PDF 实测 | 状态判定 |",
      "| :--- | ---: | :--- |",
      `| 页数 | ${preflight.numPages} 页 | ${preflight.numPages <= 2 ? "正常" : "建议收敛至 1-2 页"} |`,
      `| 文字层提取字符数 | ${preflight.extractedCharCount} 字符 | ${preflight.diagnosis === "vector_outlined" ? "**严重隐患：正文已被转为矢量轮廓**" : preflight.extractedCharCount < 80 ? "**警告：文字层稀疏/扫描件**" : "正常"} |`,
      `| 矢量路径指令数 | ${preflight.vectorPathOpCount} | ${preflight.diagnosis === "vector_outlined" ? "高密度轮廓转曲" : "正常"} |`,
      `| 可点击超链接数 | ${preflight.clickableLinkCount} 个 | ${preflight.clickableLinkCount === 0 ? "**缺少可点击邮箱/GitHub 链接**" : "正常"} |`,
      "",
    );
  } else {
    lines.push("- 当前简历源自结构化档案或纯文本导入；导出正式投递稿时请使用四件套中的「可编辑 A4 HTML / 数字文字层 PDF」，确保文字层可提取且保留超链接。", "");
  }

  lines.push(
    "## 二、编译门禁与中英一致性核查",
    `- **Schema 结构校验**：${report.schemaValid ? "通过 (OK)" : "未通过"}`,
    `- **篇幅控制**：中文稿 ${report.zhClaimCount} 条要点（预估 ${report.zhEstimatedPages} 页） · 英文 ATS 稿 ${report.enClaimCount} 条要点（预估 ${report.enEstimatedPages} 页，预算 ≤ ${report.targetPageBudget} 页）`,
    `- **英文反歧视合规**：${report.enPhotoHidden ? "已自动隐藏证件照" : "注意：照片仍可见"}`,
    `- **客户保密词扫描**：${report.sensitiveHits.length === 0 ? "0 命中（已脱敏）" : `命中 ${report.sensitiveHits.length} 处待脱敏词`}`,
  );
  for (const conflict of bilingualAudit.bilingualConflicts) {
    lines.push(`- **双语/学历口径校准**：${conflict}`);
  }
  for (const risk of bilingualAudit.credibilityRisks) {
    lines.push(`- **可信度风控提醒**：${risk}`);
  }
  lines.push("");

  if (repoAudit) {
    lines.push("## 三、本机源码交叉互证与三赛道作品排序建议");
    if (repoAudit.omittedHighValueProjects.length > 0) {
      lines.push("### 1. 发现的高价值遗漏项目");
      for (const item of repoAudit.omittedHighValueProjects) lines.push(`- ${item}`);
      lines.push("");
    }
    if (repoAudit.understatedMechanisms.length > 0) {
      lines.push("### 2. 简历写浅的源码级工程亮点");
      for (const item of repoAudit.understatedMechanisms) lines.push(`- ${item}`);
      lines.push("");
    }
    if (repoAudit.stackAndTimelineMismatches.length > 0) {
      lines.push("### 3. 技术栈、时间线与仿真边界校准");
      for (const item of repoAudit.stackAndTimelineMismatches) lines.push(`- ${item}`);
      lines.push("");
    }
    if (repoAudit.recommendedTrackOrdering.length > 0) {
      lines.push("### 4. 三套岗位赛道简历排序方案");
      for (const item of repoAudit.recommendedTrackOrdering) lines.push(`- ${item}`);
      lines.push("");
    }
  }

  if (plan.headlineProposal) {
    lines.push("## 四、职业定位抬头升级 (Headline)");
    if (plan.headlineProposal.originalText) lines.push(`- **原稿**：${plan.headlineProposal.originalText}`);
    lines.push(`- **中文新定位**：${plan.headlineProposal.zh}`);
    if (plan.headlineProposal.en) lines.push(`- **English Positioning**：${plan.headlineProposal.en}`);
    lines.push(`- **重构依据**：${plan.headlineProposal.rationale}`, "");
  }

  lines.push("## 五、逐模块中英重构对照表", "");
  for (const mod of plan.modules) {
    const tagParts = [
      mod.newAddition ? (mod.newAddition.kind === "new_project" ? "新增遗漏项目" : "新增源码机制要点") : "原句深化改写",
      mod.ownership ?? "",
      ...(mod.trackFit ?? []),
    ].filter(Boolean);
    lines.push(`### ${mod.sectionLabel}${tagParts.length ? ` [${tagParts.join(" · ")}]` : ""}`);
    if (mod.originalText) lines.push(`- **原稿**：${mod.originalText}`);
    lines.push(`- **中文重构稿**：${mod.proposedZh}`);
    if (mod.proposedEn) lines.push(`- **English ATS**：${mod.proposedEn}`);
    lines.push(`- **工程依据**：${mod.rationale}`);
    if (mod.evidenceFiles?.length) {
      lines.push(`- **关联本机证据文件**：\`${mod.evidenceFiles.join("`, `")}\``);
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}

/**
 * Deliverable 2: Local Codebase Evidence & Technical Interview Deep-Dive Index (`.md`).
 */
export function buildLocalEvidenceIndexMarkdown(params: {
  doc: BetterMeDocument;
  plan: ResumeRefactorPlanViewData;
  mountedProjects?: readonly HarvestedProjectEvidence[];
}): string {
  const { doc, plan } = params;
  const mountedProjects = (params.mountedProjects ?? []).filter((project) => project.sourceVerified === true);
  const resolved = resolveResumeFactBase(doc.factBase, activeRefactorResumeView(doc));
  const lines: string[] = [
    `# 本地源码证据索引与技术面试防守手册`,
    `> 关联重构方案：${plan.title} · 仅本人本地备战使用（严禁直接随简历外发）`,
    "",
  ];

  if (mountedProjects.length > 0) {
    lines.push(
      "## 一、已核验本机工程档案总览",
      "",
      "| 仓库名称 | 相对路径 | 实测语言文件分布 | Git 提交区间与工作区 | 自动化测试与边界 |",
      "| :--- | :--- | :--- | :--- | :--- |",
    );
    for (const repo of mountedProjects) {
      const langs = repo.languageBreakdown
        ? Object.entries(repo.languageBreakdown)
            .sort((a, b) => b[1] - a[1])
            .map(([k, v]) => `${k}: ${v}`)
            .join(", ")
        : repo.detectedStack.join(", ");
      const gitCol = repo.gitActivity
        ? [
            repo.gitActivity.firstCommitDate && repo.gitActivity.lastCommitDate
              ? `${repo.gitActivity.firstCommitDate} ~ ${repo.gitActivity.lastCommitDate}`
              : repo.gitActivity.lastCommitDate ?? "—",
            repo.gitActivity.commitCount !== undefined ? `${repo.gitActivity.commitCount} commits` : "",
            repo.gitActivity.hasUncommittedChanges ? "⚠️ 含未提交修改" : "clean",
          ]
            .filter(Boolean)
            .join(" · ")
        : "未检出 .git";
      const testCol = repo.testEvidence
        ? [
            `${repo.testEvidence.testFileCount} 文件 / ${repo.testEvidence.testCaseCount} 用例`,
            repo.testEvidence.frameworks.join("/"),
            ...(repo.testEvidence.benchmarkSignals ?? []),
          ]
            .filter(Boolean)
            .join("；")
        : "未检出独立单测";
      const esc = (v: string) => v.replace(/\|/g, "·").replace(/\r?\n/g, " ");
      lines.push(`| ${esc(repo.name)} | \`${esc(repo.relativePath)}\` | ${esc(langs || "—")} | ${esc(gitCol)} | ${esc(testCol)} |`);
    }
    lines.push("");

    lines.push("## 二、源码级核心机制与代表文件定位", "");
    for (const repo of mountedProjects) {
      if (!repo.engineeringSignals?.length) continue;
      lines.push(`### ${repo.name} (\`${repo.relativePath}\`)`);
      for (const sig of repo.engineeringSignals) {
        const files = sig.evidenceFiles.length ? ` — 关键源码：\`${sig.evidenceFiles.join("`, `")}\`` : "";
        lines.push(`- **${sig.label}**：${sig.summary}${files}`);
      }
      lines.push("");
    }
  } else {
    lines.push(
      "## 一、本机仓库挂载状态",
      "- 本轮没有已核验且获授权的项目。可在初诊卡片展开「扫描本机项目仓库交叉取证」生成源码路径与单测证据表。",
      "",
    );
  }

  lines.push("## 三、逐条面试深挖追问与诚实防守口径", "");
  let defenseCount = 0;
  for (const mod of plan.modules) {
    if (!mod.companionInterviewNote && !mod.evidenceFiles?.length) continue;
    defenseCount += 1;
    lines.push(`### ${defenseCount}. ${mod.sectionLabel}${mod.ownership ? ` (${mod.ownership})` : ""}`);
    lines.push(`- **简历定稿表述**：${mod.proposedZh}`);
    if (mod.evidenceFiles?.length) {
      lines.push(`- **复习代码入口**：\`${mod.evidenceFiles.join("`, `")}\``);
    }
    if (mod.companionInterviewNote) {
      lines.push(`- **中文诚实防守口径**：${mod.companionInterviewNote.zh}`);
      if (mod.companionInterviewNote.en) {
        lines.push(`- **English Interview Defense**："${mod.companionInterviewNote.en}"`);
      }
    }
    lines.push("");
  }

  const savedInterviewClaims = resolved.experiences.flatMap((exp) =>
    exp.claims
      .filter((c) => c.kind === "interview" || c.kind === "pitfall")
      .map((c) => ({ org: exp.org.zh || exp.title.zh, textZh: c.text.zh, textEn: c.text.en })),
  );
  if (savedInterviewClaims.length > 0 && defenseCount === 0) {
    for (const item of savedInterviewClaims) {
      lines.push(`- **[${item.org}]**：${item.textZh}${item.textEn ? ` / EN: "${item.textEn}"` : ""}`);
    }
    lines.push("");
  }

  lines.push(
    "## 四、高频技术深挖自检清单（建议结合源码逐题演练）",
    "1. **幂等与并发冲突**：上游重复下发相同工单或同工单号不同参数时，系统在接口层与持久化层如何拦截并回传状态？",
    "2. **外部设备半执行恢复**：第三方接口超时但物理设备可能已执行部分动作时，哪些步骤允许自动重试、哪些步骤禁止人工跳过？",
    "3. **批次乱序回调完成判定**：同批次子任务创建顺序为 A→B、实际完成顺序为 B→A 时，如何避免提前上报或漏报？",
    "4. **仿真指标与生产边界**：多车调度或压测指标是在什么合成地图/步长下测得的？本人独立实现、团队已有模块与 AI 辅助部分如何清晰切分？",
    "5. **AI 辅助诊断可控性**：大模型不可用、超时或证据变更时，规则回退链路与来源校验如何保证生产可用与零幻觉？",
  );

  return lines.join("\n").trim();
}

function renderProjectedExperienceSection(
  items: ProjectedResume["experiences"],
  locale: "zh" | "en",
): string {
  if (items.length === 0) return "";
  return items
    .map((exp) => {
      const period = `${escapeHtml(exp.start)} – ${escapeHtml(exp.end ?? (locale === "en" ? "Present" : "至今"))}`;
      const safeUrl = sanitizeSafeHref(exp.url);
      const headerLeft = [
        `<strong>${escapeHtml(exp.org)}</strong>`,
        exp.title && exp.title !== exp.org ? `<span class="role">${escapeHtml(exp.title)}</span>` : "",
        exp.projectName ? `<span class="proj">${escapeHtml(exp.projectName)}</span>` : "",
        safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="ext-link">${escapeHtml(safeUrl.replace(/^https?:\/\//i, ""))}</a>` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const stackLine =
        exp.techStack.length > 0
          ? `<div class="stack">${locale === "en" ? "Tech Stack" : "技术栈"}: ${escapeHtml(exp.techStack.join(" / "))}</div>`
          : "";
      const bullets =
        exp.claims.length > 0
          ? `<ul>${exp.claims.map((c) => `<li>${escapeHtml(c.text)}</li>`).join("")}</ul>`
          : "";
      return `<article class="item"><div class="item-head"><div class="item-title">${headerLeft}</div><div class="item-date">${period}</div></div>${stackLine}${bullets}</article>`;
    })
    .join("\n");
}

/**
 * Deliverables 3 & 4: 1-Page A4 Editable & ATS-Parseable Bilingual HTML Resume (`zh` or `en`).
 * Preserves selectable digital UTF-8 text layer, clickable `mailto:`/`https://` links, and hides photo in EN ATS mode.
 */
export function buildAtsSafePrintableResumeHtml(
  doc: BetterMeDocument,
  locale: "zh" | "en",
): string {
  const projected = projectResume(doc.factBase, selectRefactorResumeView(doc, locale));
  const { displayName, headline, location, links } = projected.profile;
  const name = displayName || (locale === "en" ? "Candidate Resume" : "个人简历");
  const email = projected.profile.email?.trim();
  const phone = projected.profile.phone?.trim();

  const contactParts: string[] = [];
  if (location) contactParts.push(`<span>${escapeHtml(location)}</span>`);
  if (phone) {
    const telHref = sanitizeSafeHref(`tel:${phone}`);
    contactParts.push(telHref ? `<a href="${escapeHtml(telHref)}">${escapeHtml(phone)}</a>` : `<span>${escapeHtml(phone)}</span>`);
  }
  if (email) {
    const mailHref = sanitizeSafeHref(`mailto:${email}`);
    contactParts.push(mailHref ? `<a href="${escapeHtml(mailHref)}">${escapeHtml(email)}</a>` : `<span>${escapeHtml(email)}</span>`);
  }
  for (const link of links) {
    const href = sanitizeSafeHref(link.url);
    if (href) {
      contactParts.push(
        `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label || link.url.replace(/^https?:\/\//i, ""))}</a>`,
      );
    }
  }

  const workItems = projected.experiences.filter((e) => e.type === "work");
  const projectItems = projected.experiences.filter((e) => e.type === "opensource" || e.type === "other");
  const eduItems = projected.experiences.filter((e) => e.type === "education");
  const skills = projected.skills ?? [];

  const paragraph = (text: string) => `<p class="skills">${escapeHtml(text)}</p>`;
  const section = (zh: string, en: string, body: string) =>
    body ? `<section><h2>${locale === "en" ? en : zh}</h2>${body}</section>` : "";
  const sections = {
    summary: section("个人概要", "SUMMARY", projected.profile.traits.map(paragraph).join("")),
    skills: section("核心技术栈", "TECHNICAL SKILLS", skills.length ? paragraph(skills.join(" · ")) : ""),
    experience: section("工作经历", "PROFESSIONAL EXPERIENCE", renderProjectedExperienceSection(workItems, locale)),
    projects: section("代表项目与开源作品", "SELECTED PROJECTS & OPEN SOURCE", renderProjectedExperienceSection(projectItems, locale)),
    education: section("教育背景", "EDUCATION", eduItems.length ? renderProjectedExperienceSection(eduItems, locale)
      : projected.educationSummary ? paragraph(projected.educationSummary) : ""),
    custom: "",
  };
  if (projected.profile.education && (eduItems.length || !projected.educationSummary)) {
    contactParts.push(`<span>${escapeHtml(projected.profile.education)}</span>`);
  }
  const bodyMarkup = `
  <main class="sheet" id="resume-sheet" contenteditable="false" oninput="document.getElementById('ats-check').textContent='${locale === "en" ? "Edited since export. Recheck before sending." : "正文已修改，请重新核查文字层。"}';">
    <header class="resume-header">
      <h1>${escapeHtml(name)}</h1>
      ${headline ? `<p class="headline">${escapeHtml(headline)}</p>` : ""}
      ${contactParts.length > 0 ? `<div class="contacts">${contactParts.join(' <span class="sep">|</span> ')}</div>` : ""}
    </header>
    ${getResumeSectionOrder(projected.sectionOrder).map(key => sections[key]).join("\n")}
  </main>`;

  const check = verifyHtmlDigitalTextLayer(bodyMarkup);

  return `<!DOCTYPE html>
<html lang="${locale === "en" ? "en" : "zh-CN"}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(name)} - ${locale === "en" ? "Resume (ATS Editable)" : "个人简历（可编辑文字层版）"}</title>
  <style>
    :root {
      --ink: #0f172a;
      --sub: #334155;
      --muted: #64748b;
      --accent: #0f766e;
      --rule: #cbd5e1;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px 12px 40px;
      background: #f1f5f9;
      color: var(--ink);
      font-family: ${locale === "en" ? '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' : '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'};
      font-size: 9.4pt;
      line-height: 1.44;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .toolbar {
      max-width: 210mm;
      margin: 0 auto 12px;
      padding: 10px 14px;
      border-radius: 10px;
      background: #0f172a;
      color: #f8fafc;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
    }
    .toolbar-badge {
      color: ${check.passesAtsTextLayer ? "#5eead4" : "#fcd34d"};
      font-weight: 600;
    }
    .toolbar-actions { display: flex; gap: 8px; }
    .toolbar button {
      border: 1px solid rgba(255,255,255,0.2);
      background: #0d9488;
      color: #fff;
      font-weight: 600;
      font-size: 12px;
      padding: 5px 12px;
      border-radius: 7px;
      cursor: pointer;
    }
    .toolbar button.secondary { background: transparent; }
    .sheet {
      width: 210mm;
      min-height: 297mm;
      margin: 0 auto;
      padding: 11mm 13mm;
      background: #ffffff;
      box-shadow: 0 12px 36px rgba(15, 23, 42, 0.1);
    }
    .sheet[contenteditable="true"] {
      outline: 2px dashed #0d9488;
      outline-offset: -4px;
    }
    .resume-header {
      border-bottom: 1.5px solid var(--ink);
      padding-bottom: 7px;
      margin-bottom: 9px;
    }
    h1 {
      margin: 0;
      font-size: 17pt;
      font-weight: 800;
      letter-spacing: -0.01em;
    }
    .headline {
      margin: 3px 0 4px;
      font-size: 9.8pt;
      font-weight: 600;
      color: var(--accent);
    }
    .contacts {
      font-size: 8.6pt;
      color: var(--sub);
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .contacts a, .ext-link {
      color: var(--accent);
      text-decoration: none;
    }
    .contacts a:hover, .ext-link:hover { text-decoration: underline; }
    .sep { color: var(--rule); }
    section { margin-top: 9px; }
    h2 {
      margin: 0 0 5px;
      padding-bottom: 2px;
      border-bottom: 1px solid var(--rule);
      font-size: 9.8pt;
      font-weight: 700;
      letter-spacing: 0.03em;
      color: var(--ink);
    }
    .skills {
      margin: 0;
      color: var(--sub);
      font-size: 8.9pt;
    }
    .item { margin-bottom: 7px; break-inside: avoid; }
    .item-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px;
    }
    .item-title { font-size: 9.5pt; }
    .role { font-weight: 600; color: var(--sub); }
    .proj { color: var(--accent); font-weight: 600; }
    .item-date {
      font-size: 8.6pt;
      color: var(--muted);
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .stack {
      font-size: 8.5pt;
      color: var(--muted);
      margin-top: 1px;
    }
    ul {
      margin: 3px 0 0;
      padding-left: 15px;
    }
    li {
      margin-bottom: 2px;
      color: var(--sub);
    }
    @page {
      size: A4;
      margin: 10mm 12mm;
    }
    @media print {
      body { background: #fff; padding: 0; }
      .no-print { display: none !important; }
      .sheet {
        width: 100%;
        min-height: 0;
        padding: 0;
        box-shadow: none;
        outline: none !important;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar no-print">
    <div>
      <span id="ats-check" class="toolbar-badge">${textLayerBadge(check, locale)}</span>
    </div>
    <div class="toolbar-actions">
      <button type="button" class="secondary" onclick="const s=document.getElementById('resume-sheet');const on=s.getAttribute('contenteditable')==='true';s.setAttribute('contenteditable',on?'false':'true');this.textContent=on?'开启页面微调编辑':'锁定微调编辑';">
        ${locale === "en" ? "Toggle Inline Edit" : "开启页面微调编辑"}
      </button>
      <button type="button" onclick="window.print()">
        ${locale === "en" ? "Print / Save as Text-Layer PDF" : "打印 / 另存为文字层 PDF"}
      </button>
    </div>
  </div>
  ${bodyMarkup}
</body>
</html>`;
}
