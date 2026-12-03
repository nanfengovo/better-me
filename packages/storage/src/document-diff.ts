import {
  getResumeLayout,
  getResumeSectionOrder,
  getHighlightColor,
  RESUME_THEMES,
  splitStyledText,
  type Experience,
  type FactClaim,
  type LocalizedString,
  type PersonalStatement,
  type ResumeView,
  type ResumeSectionId,
  type ResumeProfileField,
} from "@better-me/core";
import type { BetterMeDocument } from "./types.js";
import { createDocumentDiffLookup, createDocumentFieldChange, type DocumentDiffLookup, type DocumentFieldChange, type DocumentFieldTarget } from "./document-field-restore.js";
export { applyDocumentFieldChange } from "./document-field-restore.js";
export type { DocumentFieldChange, DocumentFieldTarget, DocumentFieldRestoreResult } from "./document-field-restore.js";
const SECTION_LABELS: Record<ResumeSectionId, string> = { summary: "个人优势", experience: "工作经历", projects: "项目经历", skills: "技能", education: "教育背景", custom: "其他经历" };
const PROFILE_LABELS: Record<ResumeProfileField, string> = { photo: "照片", headline: "职位", education: "抬头学历", location: "所在地", email: "邮箱", phone: "电话", links: "个人链接", targetRoles: "目标岗位", traits: "个人优势" };
const TEMPLATE_LABELS: Record<string, string> = { "zh-classic": "经典正式", "en-ats": "极简单栏", "clean-modern": "现代专业", editorial: "编辑部", sidebar: "左岸", compact: "精练履历" };
const EXPERIENCE_LABELS = { work: "工作经历", opensource: "开源 / 项目经历", education: "教育经历", other: "其他经历" };
const CLAIM_LABELS: Record<string, string> = { action: "行动", metric: "量化成果", note: "补充说明", pitfall: "问题复盘", interview: "面试素材" };
const EMPTY = "未设置";
const FONT_NAMES = { sans: "无衬线字体", serif: "衬线字体", mono: "等宽字体" };
const DECORATION_NAMES: Record<string, string> = { "accent-rule": "主题色细线", underline: "下划线", plain: "简洁", "soft-band": "浅色底带", "side-rule": "侧边线", "soft-tag": "浅色标签", outlined: "描边标签", solid: "实线", dashed: "虚线", none: "无分隔线" };
function themeName(id?: string): string { return id ? RESUME_THEMES.find((theme) => theme.id === id)?.name.zh ?? `未知主题（${id}）` : "模板原始样式"; }
function text(value: string | number | undefined | null): string {
  if (value === undefined || value === null || value === "") return EMPTY;
  if (typeof value === "number" && !Number.isFinite(value)) return "未完成";
  return String(value);
}
function localized(value?: LocalizedString): string { return [value?.zh, value?.en].filter(Boolean).join(" / ") || EMPTY; }
function experienceName(item?: Experience): string { return item ? `${localized(item.org)} · ${localized(item.title)}` : "经历"; }
function claimName(item?: FactClaim): string { const value = item?.text.zh || item?.text.en || "未完成要点"; return value.length > 32 ? `${value.slice(0, 32)}…` : value; }
function list(values?: string[]): string { return values?.length ? values.join("\n") : EMPTY; }
function metricSummary(item?: FactClaim): string {
  const metric = item?.metric;
  return metric ? `${text(metric.value)} ${metric.unit || "未填单位"}；${metric.confirmed ? "已核实" : "待核实"}${metric.baseline ? `\n对照：${metric.baseline}` : ""}${metric.causal ? `\n原因：${metric.causal}` : ""}` : "无量化指标";
}
function experienceSummary(item: Experience): string {
  return `${EXPERIENCE_LABELS[item.type]}\n${experienceName(item)}\n${item.start || "未填开始月份"} — ${item.end === null ? "至今" : item.end || "未填结束月份"}${item.projectName ? `\n项目：${localized(item.projectName)}` : ""}${item.url ? `\n${item.url}` : ""}${item.techStack.length ? `\n技术栈：${item.techStack.join("、")}` : ""}`;
}
function claimSummary(item: FactClaim): string { return `${CLAIM_LABELS[item.kind] ?? item.kind}\n${localized(item.text)}\n${metricSummary(item)}${item.tags.length ? `\n标签：${item.tags.join("、")}` : ""}`; }
function activeViewName(document: BetterMeDocument): string { return document.resumeViews.find((item) => item.id === document.activeResumeId)?.name || "未命名简历"; }
function viewFactBase(document: BetterMeDocument, view?: ResumeView) { return view?.isolatedFactBase ?? document.factBase; }
function selectedExperiences(document: BetterMeDocument, view: ResumeView, lookup?: DocumentDiffLookup): string {
  const base = viewFactBase(document, view);
  const all = view.experienceSelection === "all" || (!view.experienceSelection && view.includedExperienceIds.length === 0);
  if (all) return "全部经历";
  if (!view.includedExperienceIds.length) return "不展示任何经历";
  const byId = !view.isolatedFactBase && lookup ? lookup.experiences : new Map(base.experiences.map((item) => [item.id, item]));
  return list(view.includedExperienceIds.map((id) => experienceName(byId.get(id))));
}
function selectedClaims(document: BetterMeDocument, view: ResumeView, lookup?: DocumentDiffLookup): string {
  const base = viewFactBase(document, view);
  const all = view.claimSelection === "all" || (!view.claimSelection && view.includedClaimIds.length === 0);
  if (all) return "全部可展示要点";
  if (!view.includedClaimIds.length) return "不展示任何要点";
  let byId: Map<string, FactClaim>;
  if (!view.isolatedFactBase && lookup) {
    byId = lookup.allClaims;
  } else {
    byId = new Map<string, FactClaim>();
    for (const item of base.experiences) for (const c of item.claims) if (!byId.has(c.id)) byId.set(c.id, c);
  }
  return list(view.includedClaimIds.map((id) => localized(byId.get(id)?.text)));
}
function selectionSignature(mode: "all" | "selected" | undefined, ids: string[]): string { return mode === "all" || (!mode && !ids.length) ? "all" : [...ids].sort().join("\u0000"); }
function styleTarget(document: BetterMeDocument, key: string, view?: ResumeView, lookup?: DocumentDiffLookup): { label: string; text: string } {
  const base = viewFactBase(document, view);
  const locale = key.endsWith(":en") ? "en" : "zh";
  const suffix = locale === "en" ? "英文" : "中文";
  if (key.startsWith("profile:displayName:")) return { label: `姓名（${suffix}）`, text: base.profile.displayName[locale] ?? "" };
  if (key.startsWith("profile:headline:")) return { label: `职位（${suffix}）`, text: base.profile.headline?.[locale] ?? "" };
  if (key.startsWith("claim:")) {
    const id = key.slice("claim:".length, -(locale.length + 1));
    let claim: FactClaim | undefined;
    if (!view?.isolatedFactBase && lookup) {
      claim = lookup.allClaims.get(id);
    } else {
      for (const exp of base.experiences) {
        const found = exp.claims.find((item) => item.id === id);
        if (found) { claim = found; break; }
      }
    }
    return { label: `要点「${claimName(claim)}」（${suffix}）`, text: claim?.text[locale] ?? "" };
  }
  return { label: "正文文本", text: "" };
}
function styleSummary(document: BetterMeDocument, view: ResumeView, key: string, lookup?: DocumentDiffLookup): string {
  const target = styleTarget(document, key, view, lookup);
  const parts = splitStyledText(target.text, view.textStyles?.[key] ?? []);
  const formatted = parts.filter((part) => Object.keys(part.style).length > 0).map((part) => {
    const descriptions: string[] = [];
    for (const [flag, label] of [["bold", "加粗"], ["italic", "斜体"], ["underline", "下划线"], ["highlight", "高亮"]] as const) {
      if (part.style[flag] !== undefined) descriptions.push(part.style[flag] ? label : `取消${label}`);
    }
    if (part.style.highlightColor !== undefined) {
      const color = getHighlightColor({ ...part.style, highlight: true });
      descriptions.push(part.style.highlight ? `高亮颜色 ${color}` : `预选高亮颜色 ${color}`);
    }
    if (part.style.fontScale !== undefined) descriptions.push(`字号 ${text(part.style.fontScale)} 倍`);
    return `「${part.text}」：${descriptions.join("、")}`;
  });
  return formatted.length ? formatted.join("\n") : "常规文字格式";
}

/** Match stable IDs; reordered arrays cannot turn an edit into a fabricated deletion/addition. */
export function getDocumentFieldChanges(before: BetterMeDocument, after: BetterMeDocument): DocumentFieldChange[] {
  if (before === after) return [];
  const diffContext = { before: createDocumentDiffLookup(before), after: createDocumentDiffLookup(after) };
  const changes: DocumentFieldChange[] = [];
  const add = (target: DocumentFieldTarget, label: string, previous: string, next: string, kind: DocumentFieldChange["kind"] = "changed", force = false) => {
    if (previous !== next || force) changes.push(createDocumentFieldChange(before, after, target, { label, before: previous, after: next, kind }, diffContext));
  };
  const rawDiffers = (previous: unknown, next: unknown) => previous !== next && JSON.stringify(previous) !== JSON.stringify(next);
  const localizedFields = (target: Extract<DocumentFieldTarget, { scope: "profile" | "experience" | "claim" }>, label: string, previous?: LocalizedString, next?: LocalizedString) => {
    for (const locale of ["zh", "en"] as const) add({ ...target, locale }, `${label}（${locale === "zh" ? "中文" : "英文"}）`, text(previous?.[locale]), text(next?.[locale]), "changed", !Object.is(previous?.[locale], next?.[locale]));
  };
  const oldProfile = before.factBase.profile;
  const newProfile = after.factBase.profile;
  const oldSource = before.factBase.importSource;
  const newSource = after.factBase.importSource;
  if (!!oldSource !== !!newSource) {
    const summary = (source: typeof oldSource) => source ? `${source.fileName}\n原文 ${source.rawText.length} 字符 · 待补录 ${source.unparsedLines.length} 项` : "不存在";
    add({ scope: "source-item" }, "导入来源资料（整组）", summary(oldSource), summary(newSource), newSource ? "added" : "removed");
  }
  for (const [field, label] of [["fileName", "导入来源文件"], ["rawText", "导入原文"], ["ocrText", "导入视觉转录（未核实）"]] as const) add({ scope: "source", field }, label, text(oldSource?.[field]), text(newSource?.[field]), "changed", !Object.is(oldSource?.[field], newSource?.[field]));
  add({ scope: "source", field: "unparsedLines" }, "导入待补录原文", list(oldSource?.unparsedLines), list(newSource?.unparsedLines), "changed", rawDiffers(oldSource?.unparsedLines, newSource?.unparsedLines));
  for (const [key, label] of [["displayName", "姓名"], ["headline", "职位"], ["education", "学历"], ["location", "所在地"]] as const) localizedFields({ scope: "profile", field: key }, label, oldProfile[key], newProfile[key]);
  for (const [key, label] of [["email", "邮箱"], ["phone", "电话"], ["yearsOfExperience", "工作年限"]] as const) add({ scope: "profile", field: key }, label, text(oldProfile[key]), text(newProfile[key]), "changed", !Object.is(oldProfile[key], newProfile[key]));
  if (oldProfile.avatarUrl !== newProfile.avatarUrl) add({ scope: "profile", field: "avatarUrl" }, "个人照片", oldProfile.avatarUrl ? "已设置照片" : "无照片", newProfile.avatarUrl ? oldProfile.avatarUrl ? "已更换照片" : "已设置照片" : "无照片", "changed", true);
  if (rawDiffers(oldProfile.avatarBbox, newProfile.avatarBbox)) add({ scope: "profile", field: "avatarBbox" }, "照片裁剪", oldProfile.avatarBbox ? "已设置裁剪范围" : "未设置裁剪", newProfile.avatarBbox ? oldProfile.avatarBbox ? "已调整裁剪范围" : "已设置裁剪范围" : "未设置裁剪", "changed", true);
  add({ scope: "profile", field: "links" }, "个人链接", list(oldProfile.links.map((item) => `${item.label || "链接"} · ${item.url}`)), list(newProfile.links.map((item) => `${item.label || "链接"} · ${item.url}`)), "changed", rawDiffers(oldProfile.links, newProfile.links));
  add({ scope: "profile", field: "traits" }, "个人优势", list(oldProfile.traits), list(newProfile.traits), "changed", rawDiffers(oldProfile.traits, newProfile.traits));
  const sortedTranslations = (translations: typeof oldProfile.traitTranslations) => {
    const keys = translations ? Object.keys(translations).sort() : [];
    return keys.length ? keys.map((source) => [source, translations![source]] as const) : undefined;
  };
  const oldTranslations = sortedTranslations(oldProfile.traitTranslations);
  const newTranslations = sortedTranslations(newProfile.traitTranslations);
  add(
    { scope: "profile", field: "traitTranslations" },
    "个人优势（英文）",
    list(oldTranslations?.map(([source, translation]) => `${source} → ${translation}`)),
    list(newTranslations?.map(([source, translation]) => `${source} → ${translation}`)),
    "changed",
    rawDiffers(oldTranslations, newTranslations),
  );
  add({ scope: "profile", field: "targetRoles" }, "目标岗位", list(oldProfile.targetRoles.map(localized)), list(newProfile.targetRoles.map(localized)), "changed", rawDiffers(oldProfile.targetRoles, newProfile.targetRoles));
  add({ scope: "profile", field: "constraints" }, "求职约束", list(oldProfile.constraints), list(newProfile.constraints), "changed", rawDiffers(oldProfile.constraints, newProfile.constraints));
  const salary = (profile: typeof oldProfile) => profile.salaryRange ? `${profile.salaryRange.currency} ${text(profile.salaryRange.minK)}–${text(profile.salaryRange.maxK)} K` : EMPTY;
  add({ scope: "profile", field: "salaryRange" }, "期望薪资", salary(oldProfile), salary(newProfile), "changed", rawDiffers(oldProfile.salaryRange, newProfile.salaryRange));

  const oldExperiences = new Map(before.factBase.experiences.map((item) => [item.id, item]));
  const newExperiences = new Map(after.factBase.experiences.map((item) => [item.id, item]));
  for (const id of new Set([...oldExperiences.keys(), ...newExperiences.keys()])) {
    const previous = oldExperiences.get(id);
    const next = newExperiences.get(id);
    if (previous && next && previous === next) continue;
    const name = experienceName(next ?? previous);
    if (!previous && next) add({ scope: "experience-item", experienceId: id }, `新增经历 · ${name}`, "不存在", experienceSummary(next), "added");
    else if (previous && !next) add({ scope: "experience-item", experienceId: id }, `删除经历 · ${name}`, experienceSummary(previous), "不存在", "removed");
    else if (previous && next) {
      const prefix = `经历 · ${name} · `;
      add({ scope: "experience", experienceId: id, field: "type" }, `${prefix}类型`, EXPERIENCE_LABELS[previous.type], EXPERIENCE_LABELS[next.type]);
      localizedFields({ scope: "experience", experienceId: id, field: "org" }, `${prefix}单位 / 学校`, previous.org, next.org);
      localizedFields({ scope: "experience", experienceId: id, field: "title" }, `${prefix}职位 / 专业`, previous.title, next.title);
      localizedFields({ scope: "experience", experienceId: id, field: "projectName" }, `${prefix}项目名称`, previous.projectName, next.projectName);
      add({ scope: "experience", experienceId: id, field: "start" }, `${prefix}开始月份`, text(previous.start), text(next.start));
      add({ scope: "experience", experienceId: id, field: "end" }, `${prefix}结束月份`, previous.end === null ? "至今" : text(previous.end), next.end === null ? "至今" : text(next.end));
      add({ scope: "experience", experienceId: id, field: "url" }, `${prefix}链接`, text(previous.url), text(next.url), "changed", !Object.is(previous.url, next.url));
      add({ scope: "experience", experienceId: id, field: "techStack" }, `${prefix}技术栈`, list(previous.techStack), list(next.techStack), "changed", rawDiffers(previous.techStack, next.techStack));
      const priorOrder = previous.claims.map((item) => item.id);
      const nextOrder = next.claims.map((item) => item.id);
      const nextOrderSet = new Set(nextOrder);
      if (rawDiffers(priorOrder, nextOrder) && priorOrder.length === nextOrder.length && priorOrder.every((claimId) => nextOrderSet.has(claimId))) add({ scope: "order", collection: "claims", experienceId: id }, `${prefix}要点顺序`, list(previous.claims.map(claimName)), list(next.claims.map(claimName)), "changed", true);
    }
    const oldClaims = new Map((previous?.claims ?? []).map((item) => [item.id, item]));
    const newClaims = new Map((next?.claims ?? []).map((item) => [item.id, item]));
    for (const claimId of new Set([...oldClaims.keys(), ...newClaims.keys()])) {
      const oldClaim = oldClaims.get(claimId);
      const newClaim = newClaims.get(claimId);
      if (oldClaim && newClaim && oldClaim === newClaim) continue;
      const prefix = `${name} · 要点「${claimName(newClaim ?? oldClaim)}」`;
      if (!oldClaim && newClaim) add({ scope: "claim-item", experienceId: id, claimId }, `新增要点 · ${prefix}`, "不存在", claimSummary(newClaim), "added");
      else if (oldClaim && !newClaim) add({ scope: "claim-item", experienceId: id, claimId }, `删除要点 · ${prefix}`, claimSummary(oldClaim), "不存在", "removed");
      else if (oldClaim && newClaim) {
        localizedFields({ scope: "claim", experienceId: id, claimId, field: "text" }, `${prefix} · 正文`, oldClaim.text, newClaim.text);
        add({ scope: "claim", experienceId: id, claimId, field: "kind" }, `${prefix} · 类型`, CLAIM_LABELS[oldClaim.kind] ?? oldClaim.kind, CLAIM_LABELS[newClaim.kind] ?? newClaim.kind);
        add({ scope: "claim", experienceId: id, claimId, field: "tags" }, `${prefix} · 标签`, list(oldClaim.tags), list(newClaim.tags), "changed", rawDiffers(oldClaim.tags, newClaim.tags));
        add({ scope: "claim", experienceId: id, claimId, field: "metric" }, `${prefix} · 量化指标`, metricSummary(oldClaim), metricSummary(newClaim), "changed", rawDiffers(oldClaim.metric, newClaim.metric));
      }
    }
  }
  const priorExperienceIds = before.factBase.experiences.map((item) => item.id);
  const nextExperienceIds = after.factBase.experiences.map((item) => item.id);
  const nextExperienceIdSet = new Set(nextExperienceIds);
  if (rawDiffers(priorExperienceIds, nextExperienceIds) && priorExperienceIds.length === nextExperienceIds.length && priorExperienceIds.every((id) => nextExperienceIdSet.has(id))) add({ scope: "order", collection: "experiences" }, "经历排列顺序", list(before.factBase.experiences.map(experienceName)), list(after.factBase.experiences.map(experienceName)), "changed", true);

  const supersededIds = (items?: readonly PersonalStatement[]) => {
    const ids = new Set<string>();
    for (const item of items ?? []) if (item.supersedes && item.supersedes !== item.id) ids.add(item.supersedes);
    return ids;
  };
  const statementName = (item?: PersonalStatement) => {
    const value = item?.text.trim() || "未命名陈述";
    return value.length > 32 ? `${value.slice(0, 32)}…` : value;
  };
  const statementSummary = (item: PersonalStatement, superseded: Set<string>) =>
    `${item.text}\n状态：${superseded.has(item.id) ? "已被新陈述替代" : "当前有效"}`;
  const oldStatements = new Map((before.factBase.personalStatements ?? []).map((item) => [item.id, item]));
  const newStatements = new Map((after.factBase.personalStatements ?? []).map((item) => [item.id, item]));
  const beforeSuperseded = supersededIds(before.factBase.personalStatements);
  const afterSuperseded = supersededIds(after.factBase.personalStatements);
  for (const id of new Set([...oldStatements.keys(), ...newStatements.keys()])) {
    const oldStmt = oldStatements.get(id);
    const newStmt = newStatements.get(id);
    const title = statementName(newStmt ?? oldStmt);
    if (!oldStmt && newStmt) {
      add({ scope: "personal-statement", statementId: id }, `新增个人补充陈述 · 「${title}」`, "不存在", statementSummary(newStmt, afterSuperseded), "added");
    } else if (oldStmt && !newStmt) {
      add({ scope: "personal-statement", statementId: id }, `删除个人补充陈述 · 「${title}」`, statementSummary(oldStmt, beforeSuperseded), "不存在", "removed");
    } else if (oldStmt && newStmt && (rawDiffers(oldStmt, newStmt) || beforeSuperseded.has(id) !== afterSuperseded.has(id))) {
      add({ scope: "personal-statement", statementId: id }, `个人补充陈述 · 「${title}」`, statementSummary(oldStmt, beforeSuperseded), statementSummary(newStmt, afterSuperseded), "changed", true);
    }
  }

  const oldViews = new Map(before.resumeViews.map((item) => [item.id, item]));
  const newViews = new Map(after.resumeViews.map((item) => [item.id, item]));
  for (const id of new Set([...oldViews.keys(), ...newViews.keys()])) {
    const previous = oldViews.get(id);
    const next = newViews.get(id);
    const name = next?.name || previous?.name || "未命名简历";
    if (!previous && next) { add({ scope: "view-item", viewId: id }, `新增简历 · ${name}`, "不存在", `${name}\n${TEMPLATE_LABELS[next.templateId] ?? "自定义模板"}`, "added"); continue; }
    if (previous && !next) { add({ scope: "view-item", viewId: id }, `删除简历 · ${name}`, `${name}\n${TEMPLATE_LABELS[previous.templateId] ?? "自定义模板"}`, "不存在", "removed"); continue; }
    if (!previous || !next) continue;
    if (previous === next && before.factBase === after.factBase) continue;
    const prefix = `简历「${name}」· `;
    for (const [field, label] of [["name", "名称"], ["targetJdId", "关联目标岗位"], ["templateId", "模板"]] as const) {
      if (previous[field] === next[field]) continue;
      const oldText = field === "name" ? text(previous.name) : field === "templateId" ? TEMPLATE_LABELS[previous.templateId] ?? "当前自定义模板" : previous.targetJdId ? "已关联目标岗位" : "未关联目标岗位";
      const newText = field === "name" ? text(next.name) : field === "templateId" ? TEMPLATE_LABELS[next.templateId] ?? "所选自定义模板" : next.targetJdId ? previous.targetJdId ? "已更换关联岗位" : "已关联目标岗位" : "未关联目标岗位";
      add({ scope: "view", viewId: id, field }, `${prefix}${label}`, oldText, newText, "changed", true);
    }
    add({ scope: "view", viewId: id, field: "locale" }, `${prefix}输出语言`, previous.locale === "zh" ? "中文" : "英文", next.locale === "zh" ? "中文" : "英文");
    add({ scope: "view", viewId: id, field: "themeId" }, `${prefix}简历主题`, themeName(previous.themeId), themeName(next.themeId), "changed", rawDiffers(previous.themeId, next.themeId));
    for (const [field, label] of [["paper", "纸张"], ["text", "正文"], ["muted", "辅助文字"], ["accent", "主题色"], ["accentSoft", "浅色背景"], ["rule", "分隔线"]] as const) {
      const oldValue = previous.themeOverrides?.colors?.[field], newValue = next.themeOverrides?.colors?.[field];
      add({ scope: "theme-token", viewId: id, group: "colors", field }, `${prefix}主题覆盖 · ${label}颜色`, oldValue ?? "沿用主题", newValue ?? "沿用主题");
    }
    for (const [field, label] of [["bodyFamily", "正文"], ["headingFamily", "标题"], ["nameFamily", "姓名"]] as const) {
      const oldValue = previous.themeOverrides?.typography?.[field], newValue = next.themeOverrides?.typography?.[field];
      add({ scope: "theme-token", viewId: id, group: "typography", field }, `${prefix}主题覆盖 · ${label}字体`, oldValue ? FONT_NAMES[oldValue] : "沿用主题", newValue ? FONT_NAMES[newValue] : "沿用主题");
    }
    for (const [field, label] of [["sectionHeading", "章节标题"], ["keywordStyle", "技能标签"], ["dividerStyle", "分隔线"]] as const) {
      const oldValue = previous.themeOverrides?.decoration?.[field], newValue = next.themeOverrides?.decoration?.[field];
      add({ scope: "theme-token", viewId: id, group: "decoration", field }, `${prefix}主题覆盖 · ${label}装饰`, oldValue ? DECORATION_NAMES[oldValue] ?? oldValue : "沿用主题", newValue ? DECORATION_NAMES[newValue] ?? newValue : "沿用主题");
    }
    add({ scope: "view", viewId: id, field: "sectionOrder" }, `${prefix}区块顺序`, getResumeSectionOrder(previous.sectionOrder).map((section) => SECTION_LABELS[section]).join(" → "), getResumeSectionOrder(next.sectionOrder).map((section) => SECTION_LABELS[section]).join(" → "));
    for (const section of Object.keys(SECTION_LABELS) as ResumeSectionId[]) add({ scope: "section-visibility", viewId: id, field: section }, `${prefix}${SECTION_LABELS[section]}展示`, previous.sectionVisibility?.[section] === false ? "隐藏" : "显示", next.sectionVisibility?.[section] === false ? "隐藏" : "显示");
    for (const field of Object.keys(PROFILE_LABELS) as ResumeProfileField[]) add({ scope: "profile-visibility", viewId: id, field }, `${prefix}${PROFILE_LABELS[field]}展示`, previous.profileVisibility?.[field] === false ? "隐藏" : "显示", next.profileVisibility?.[field] === false ? "隐藏" : "显示");
    if (selectionSignature(previous.experienceSelection, previous.includedExperienceIds) !== selectionSignature(next.experienceSelection, next.includedExperienceIds)) add({ scope: "selection", viewId: id, field: "experiences" }, `${prefix}所选经历`, selectedExperiences(before, previous, diffContext.before), selectedExperiences(after, next, diffContext.after), "changed", true);
    if (selectionSignature(previous.claimSelection, previous.includedClaimIds) !== selectionSignature(next.claimSelection, next.includedClaimIds)) add({ scope: "selection", viewId: id, field: "claims" }, `${prefix}所选要点`, selectedClaims(before, previous, diffContext.before), selectedClaims(after, next, diffContext.after), "changed", true);
    const oldLayout = getResumeLayout(previous.layout);
    const newLayout = getResumeLayout(next.layout);
    for (const [key, label, unit] of [["bodyFontSize", "正文字号", "pt"], ["nameFontSize", "姓名字号", "pt"], ["headingFontSize", "标题字号", "pt"], ["lineHeight", "行高", "倍"], ["sectionSpacing", "区块间距", "px"], ["pageMargin", "页边距", "mm"]] as const) add({ scope: "layout", viewId: id, field: key }, `${prefix}${label}`, `${text(oldLayout[key])} ${unit}`, `${text(newLayout[key])} ${unit}`);
    const themed = !!(previous.themeId || next.themeId);
    if (!themed || rawDiffers(previous.layout?.accentColor, next.layout?.accentColor)) add({ scope: "layout", viewId: id, field: "accentColor" }, `${prefix}主题颜色`, previous.themeId && !previous.layout?.accentColor ? "沿用主题" : oldLayout.accentColor, next.themeId && !next.layout?.accentColor ? "沿用主题" : newLayout.accentColor, "changed", themed);
    if (!themed || rawDiffers(previous.layout?.fontFamily, next.layout?.fontFamily)) add({ scope: "layout", viewId: id, field: "fontFamily" }, `${prefix}字体`, previous.themeId && !previous.layout?.fontFamily ? "沿用主题" : FONT_NAMES[oldLayout.fontFamily], next.themeId && !next.layout?.fontFamily ? "沿用主题" : FONT_NAMES[newLayout.fontFamily], "changed", themed);
    for (const key of new Set([...Object.keys(previous.textStyles ?? {}), ...Object.keys(next.textStyles ?? {})])) {
      const oldRanges = previous.textStyles?.[key] ?? [];
      const newRanges = next.textStyles?.[key] ?? [];
      if (rawDiffers(oldRanges, newRanges)) {
        const target = styleTarget(after, key, next, diffContext.after);
        add({ scope: "text-style", viewId: id, key }, `${prefix}文字格式 · ${target.text ? target.label : styleTarget(before, key, previous, diffContext.before).label}`, styleSummary(before, previous, key, diffContext.before), styleSummary(after, next, key, diffContext.after), "changed", true);
      }
    }
  }
  const oldViewIds = before.resumeViews.map((item) => item.id), newViewIds = after.resumeViews.map((item) => item.id);
  const newViewIdSet = new Set(newViewIds);
  if (rawDiffers(oldViewIds, newViewIds) && oldViewIds.length === newViewIds.length && oldViewIds.every((id) => newViewIdSet.has(id))) add({ scope: "order", collection: "views" }, "简历排列顺序", list(before.resumeViews.map((item) => item.name)), list(after.resumeViews.map((item) => item.name)), "changed", true);
  if (before.activeResumeId !== after.activeResumeId) add({ scope: "active-view" }, "当前简历", `${activeViewName(before)}（当前激活）`, `${activeViewName(after)}（所选版本激活）`);
  return changes;
}
