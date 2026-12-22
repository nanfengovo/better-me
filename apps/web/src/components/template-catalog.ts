import type { ResumeLayout } from "@better-me/core";
import { JSONRESUME_COMMUNITY_TEMPLATES } from "./templates/jsonresume-community-catalog";
import { BEST_RESUME_TEMPLATES } from "./templates/best-resume-catalog";
import { COMMUNITY_TEMPLATES } from "./templates/community-catalog";
import { JSONRESUME_EXTRA_TEMPLATES } from "./templates/jsonresume-extra-catalog";
import { EXTRA_RENDERCV_TEMPLATES } from "./templates/rendercv-extra-catalog";
import { DEEDY_TEMPLATES } from "./templates/deedy-catalog";
import { NEWFUTURE_EXTRA_TEMPLATES } from "./templates/newfuture-extra-catalog";
import { RICKOSBORNE_TEMPLATES } from "./templates/rickosborne-catalog";

export const TEMPLATE_SOURCES = [
  { id: "original", name: "BetterMe", zh: "自研", en: "Originals" },
  { id: "rendercv", name: "RenderCV", zh: "RenderCV", en: "RenderCV" },
  { id: "jsonresume", name: "JSON Resume", zh: "JSON Resume", en: "JSON Resume" },
  { id: "newfuture", name: "NewFuture", zh: "NewFuture", en: "NewFuture" },
  { id: "community", name: "Community", zh: "开源社区", en: "Community" },
] as const;
export type TemplateSourceId = (typeof TEMPLATE_SOURCES)[number]["id"];
type UiMetadata = { name: string; description: string; tag: string };
type TemplateDefinition = UiMetadata & {
  id: string;
  label: string;
  source: TemplateSourceId;
  en: UiMetadata;
  recommended: Pick<ResumeLayout, "accentColor" | "fontFamily">;
  upstreamUrl?: string;
  licensePath?: string;
  licenseLabel?: string;
  usageRestriction?: { zh: string; en: string };
  attribution?: { text: string; url: string; license: string; licenseUrl: string };
};

/** Native layouts share the same factual renderer; upstream adaptations have
 * individually reviewed licenses in templates/licenses, with pinned sources. */
export const RESUME_TEMPLATES = [
  { id: "zh-classic", source: "original", name: "经典正式", label: "CLASSIC", description: "居中抬头、衬线标题与细线分节，正式而克制。", tag: "正式投递", en: { name: "Classic", description: "Centered header, serif headings and fine section rules for a formal, restrained layout.", tag: "Formal applications" }, recommended: { accentColor: "#1b5147", fontFamily: "sans" } },
  { id: "en-ats", source: "original", name: "极简单栏", label: "ATS", description: "自然阅读顺序、纯文本信息、固定无照片；实际 ATS 解析仍需验证。", tag: "海外 / ATS", en: { name: "Minimal single column", description: "Natural reading order and plain text, always without a photo. Actual ATS parsing still needs verification.", tag: "International / ATS" }, recommended: { accentColor: "#292929", fontFamily: "sans" } },
  { id: "clean-modern", source: "original", name: "现代专业", label: "MODERN", description: "信息块抬头与时间线经历，用清晰层次突出技术成果。", tag: "技术岗位", en: { name: "Modern professional", description: "A structured header and experience timeline highlight technical results with clear hierarchy.", tag: "Technical roles" }, recommended: { accentColor: "#1b5147", fontFamily: "sans" } },
  { id: "editorial", source: "original", name: "编辑部", label: "EDITORIAL", description: "大字抬头、侧标分节与宽松留白，像一份精心编辑的作品。", tag: "高级质感", en: { name: "Editorial", description: "A large name, side labels and generous spacing give the resume an editorial feel.", tag: "Refined presentation" }, recommended: { accentColor: "#69424c", fontFamily: "serif" } },
  { id: "sidebar", source: "original", name: "左岸", label: "SIDEBAR", description: "个人资料置于独立窄栏，正文聚焦经历；适合信息丰富的中文简历。", tag: "双栏布局", en: { name: "Left bank", description: "Personal details sit in a narrow sidebar while the main column focuses on experience. Suits detailed Chinese resumes.", tag: "Two columns" }, recommended: { accentColor: "#1b5147", fontFamily: "sans" } },
  { id: "compact", source: "original", name: "精练履历", label: "COMPACT", description: "窄行距、横向信息带与紧凑分节，让重点更集中。", tag: "高密度", en: { name: "Compact", description: "Tighter line spacing, a horizontal information bar and compact sections concentrate the key points.", tag: "High density" }, recommended: { accentColor: "#293c58", fontFamily: "sans" } },
  { id: "swiss-grid", source: "original", name: "瑞士网格", label: "SWISS", description: "国际主义海报网格：朱红编号侧轨、粗黑基线与直角方形列表，极度克制而有张力。", tag: "特色 · 网格", en: { name: "Swiss grid", description: "International Typographic Style with numbered vermilion rails, bold baseline rules and sharp architectural geometry.", tag: "Signature · Grid" }, recommended: { accentColor: "#d13123", fontFamily: "sans" } },
  { id: "bauhaus-poster", source: "original", name: "包豪斯", label: "BAUHAUS", description: "红黄蓝三原色几何色带、黑框海报抬头与轮换几何节标，适合设计与跨学科角色。", tag: "特色 · 几何", en: { name: "Bauhaus", description: "Primary color geometry, framed poster masthead and rotating circle-diamond-square section markers.", tag: "Signature · Geometric" }, recommended: { accentColor: "#1e4fa3", fontFamily: "sans" } },
  { id: "bento-studio", source: "original", name: "便当格", label: "BENTO", description: "现代产品级模块化圆角卡片网格，抬头、摘要、技能与每段经历各自独立成块，扫读极快。", tag: "特色 · 卡片", en: { name: "Bento grid", description: "Modular rounded cards inspired by modern product UI: identity tile, summary blocks and card-framed experience.", tag: "Signature · Bento" }, recommended: { accentColor: "#0f6d5c", fontFamily: "sans" } },
  { id: "neo-brutalist", source: "original", name: "新粗野派", label: "BRUTAL", description: "粗墨边框、硬核偏移阴影与黑底印章式节标，辨识度拉满；适合前端、创意与独立开发者。", tag: "特色 · 先锋", en: { name: "Neo-brutalist", description: "Thick ink borders, hard offset drop shadows and stamped dark chapter badges with bold monospace energy.", tag: "Signature · Bold" }, recommended: { accentColor: "#e8501c", fontFamily: "mono" } },
  { id: "blueprint-spec", source: "original", name: "工程蓝图", label: "BLUEPRINT", description: "建筑制图微网格纸底、CAD 图框式抬头与 [01] 坐标编号，契合架构师与系统工程师。", tag: "特色 · 蓝图", en: { name: "Blueprint", description: "Architectural drafting grid, title-block masthead and [01] coordinate markers tailored for systems builders.", tag: "Signature · Spec" }, recommended: { accentColor: "#1d4ed8", fontFamily: "mono" } },
  { id: "editorial-monograph", source: "original", name: "杂志专刊", label: "MONOGRAPH", description: "暖棉纸底、双细线刊头、菱形花饰与斜体引述日期，像一份精致的纸媒人物专访。", tag: "特色 · 刊物", en: { name: "Monograph", description: "Warm cotton paper, double hairline masthead, diamond flourish and serif pull-date column like a print monograph.", tag: "Signature · Editorial" }, recommended: { accentColor: "#6b2f38", fontFamily: "serif" } },
  { id: "vermilion-seal", source: "original", name: "朱砂印", label: "SEAL", description: "灵感来自宣纸、宋版书与篆刻：宣纸暖底、首字朱砂方印、宋体章节与典雅书脊竖线，适合直投。", tag: "设计师 · 东方", en: { name: "Vermilion seal", description: "Inspired by xuan paper and traditional seal carving: warm ivory stock, vermilion seal-stamped initial and serene serif rhythm.", tag: "Designer · Eastern" }, recommended: { accentColor: "#a62822", fontFamily: "serif" } },
  { id: "industrial-rams", source: "original", name: "工业极简", label: "RAMS", description: "灵感来自 1960s 德国功能主义工业设计：暖灰哑光底、信号橙圆点开关、精密水平网格与圆角键帽日期。", tag: "设计师 · 工业", en: { name: "Industrial minimal", description: "Inspired by 1960s German functionalist industrial design: matte warm-gray surface, signal-orange dot indicator and precision grid.", tag: "Designer · Industrial" }, recommended: { accentColor: "#d9480f", fontFamily: "sans" } },
  { id: "tufte-margin", source: "original", name: "学术边注", label: "MARGIN", description: "灵感来自 Edward Tufte 边注出版体例：宽裕右侧边注栏承接日期与技术栈，左栏专注叙述，适合科研与数据岗。", tag: "设计师 · 学术", en: { name: "Margin notes", description: "Inspired by Edward Tufte's sidenote publishing layout: calm serif narrative on the left with dates and metadata anchored in the right margin.", tag: "Designer · Academic" }, recommended: { accentColor: "#2f4f4f", fontFamily: "serif" } },
  { id: "olympic-spectrum", source: "original", name: "奥运色谱", label: "SPECTRUM", description: "灵感来自 Otl Aicher 1972 慕尼黑视觉系统：清新几何五色谱按章节递进，明快克制，适合产品、运营与品牌。", tag: "设计师 · 色谱", en: { name: "Spectrum grid", description: "Inspired by Otl Aicher's 1972 Munich visual system: restrained architectural five-hue progression and crisp geometric chapter badges.", tag: "Designer · Color" }, recommended: { accentColor: "#0086a8", fontFamily: "sans" } },
  { id: "ivory-executive", source: "original", name: "象牙行政", label: "EXECUTIVE", description: "灵感来自私人银行与高管正式文书：象牙纸底、藏青配古铜金双细线、居中对称与宽字距衬线，适合高管、金融与法务。", tag: "设计师 · 行政", en: { name: "Ivory executive", description: "Inspired by private-banking stationery: warm ivory stock, midnight-navy and antique-gold double rules with poised centered symmetry.", tag: "Designer · Executive" }, recommended: { accentColor: "#182b49", fontFamily: "serif" } },
  { id: "instrument-panel", source: "original", name: "仪表面板", label: "CONSOLE", description: "灵感来自精密便携合成器硬件面板：铝感米白面板、旋钮式 ◉ 01 节标与实体键帽技能标签，适合硬件与系统工程师。", tag: "设计师 · 硬件", en: { name: "Instrument panel", description: "Inspired by portable synthesizer hardware: anodized cream faceplate, rotary-style ◉ 01 chapter markers and tactile keycap skill tags.", tag: "Designer · Hardware" }, recommended: { accentColor: "#e5531a", fontFamily: "mono" } },
  { id: "rendercv-classic", source: "rendercv", name: "RenderCV · Classic", label: "CLASSIC", description: "原生适配 RenderCV Classic：居中身份、延伸节线与清楚的日期对齐；不依赖 Typst。", tag: "居中经典", en: { name: "RenderCV · Classic", description: "Native adaptation of RenderCV Classic: centered identity, extended section rules and aligned dates. No Typst runtime required.", tag: "Centered classic" }, recommended: { accentColor: "#004f90", fontFamily: "sans" }, upstreamUrl: "https://github.com/rendercv/rendercv", licensePath: "rendercv" },
  { id: "rendercv-engineeringresumes", source: "rendercv", name: "RenderCV · Engineering", label: "ENGINEERING", description: "原生适配 EngineeringResumes：职位优先、衬线层次、完整链接地址与细线分节。", tag: "工程师单栏", en: { name: "RenderCV · Engineering", description: "Native EngineeringResumes adaptation with role-first headings, serif hierarchy, visible link destinations and fine rules.", tag: "Engineering single column" }, recommended: { accentColor: "#111111", fontFamily: "serif" }, upstreamUrl: "https://github.com/rendercv/rendercv", licensePath: "rendercv" },
  { id: "rendercv-moderncv", source: "rendercv", name: "RenderCV · ModernCV", label: "MODERNCV", description: "原生适配 ModernCV：左侧日期轨、左对齐大字姓名与明确的章节横线。", tag: "日期侧轨", en: { name: "RenderCV · ModernCV", description: "Native ModernCV adaptation with a date rail, left-aligned name and pronounced section rules.", tag: "Date rail" }, recommended: { accentColor: "#004f90", fontFamily: "serif" }, upstreamUrl: "https://github.com/rendercv/rendercv", licensePath: "rendercv" },
  ...EXTRA_RENDERCV_TEMPLATES,
  { id: "jsonresume-stackoverflow", source: "jsonresume", name: "JSON Resume · Stack Overflow", label: "STACK OVERFLOW", description: "适配 Stack Overflow 主题的横线分节、浅蓝关键词与清晰字级，直接使用当前简历内容。", tag: "清晰技术履历", en: { name: "JSON Resume · Stack Overflow", description: "Adapts the Stack Overflow theme's ruled sections, blue keywords and clear hierarchy to your current resume.", tag: "Technical clarity" }, recommended: { accentColor: "#315c7b", fontFamily: "sans" }, upstreamUrl: "https://github.com/phoinixi/jsonresume-theme-stackoverflow", licensePath: "jsonresume-stackoverflow" },
  { id: "jsonresume-kendall", source: "jsonresume", name: "JSON Resume · Kendall", label: "KENDALL", description: "居中身份、灰底经历抬头和青色技能标签；适配为顺序单栏，保留自由分节排序。", tag: "顺序单栏适配", en: { name: "JSON Resume · Kendall", description: "Centered identity, shaded experience headings and teal skill tags. Adapted to one column to preserve your section order.", tag: "Sequential adaptation" }, recommended: { accentColor: "#257d87", fontFamily: "sans" }, upstreamUrl: "https://github.com/LinuxBozo/jsonresume-theme-kendall", licensePath: "jsonresume-kendall" },
  ...JSONRESUME_COMMUNITY_TEMPLATES,
  ...JSONRESUME_EXTRA_TEMPLATES,
  ...RICKOSBORNE_TEMPLATES,
  { id: "newfuture", source: "newfuture", name: "NewFuture · 中文履历", label: "NEWFUTURE", description: "适配 NewFuture/CV 的中文侧标、蓝色线条与轻框日期，保留正文的完整阅读顺序。", tag: "中文侧标", en: { name: "NewFuture · CV", description: "Adapts NewFuture/CV's marginal section labels, blue rules and outlined dates while preserving content order.", tag: "Chinese side labels" }, recommended: { accentColor: "#66aaee", fontFamily: "serif" }, upstreamUrl: "https://github.com/NewFuture/CV", licensePath: "newfuture" },
  { id: "billryan", source: "community", name: "billryan · 经典技术履历", label: "BILLRYAN", description: "从 awesome-resume-for-chinese 索引选入，适配 billryan/resume 的单栏、衬线标题与清晰分节。", tag: "中文技术单栏", en: { name: "billryan · Technical CV", description: "Selected via awesome-resume-for-chinese. A native adaptation of billryan/resume's single column, serif headings and clear sections.", tag: "Chinese technical CV" }, recommended: { accentColor: "#222222", fontFamily: "serif" }, upstreamUrl: "https://github.com/billryan/resume", licensePath: "billryan" },
  ...NEWFUTURE_EXTRA_TEMPLATES,
  ...BEST_RESUME_TEMPLATES,
  ...COMMUNITY_TEMPLATES,
  ...DEEDY_TEMPLATES,
] as const satisfies readonly TemplateDefinition[];

export type ResumeTemplateId = (typeof RESUME_TEMPLATES)[number]["id"];

export const SIGNATURE_TEMPLATE_IDS = new Set<string>([
  "swiss-grid",
  "bauhaus-poster",
  "bento-studio",
  "neo-brutalist",
  "blueprint-spec",
  "editorial-monograph",
  "vermilion-seal",
  "industrial-rams",
  "tufte-margin",
  "olympic-spectrum",
  "ivory-executive",
  "instrument-panel",
]);

export const BUILTIN_ORIGINAL_TEMPLATE_IDS = new Set<string>(
  RESUME_TEMPLATES.filter((template) => template.source === "original").map((template) => template.id),
);
export type TemplateCatalogListingOptions = {
  source?: TemplateSourceId | "all";
  includeNonCommercialTemplates?: boolean;
};

export function isNonCommercialTemplate(
  template: Pick<TemplateDefinition, "id" | "licenseLabel" | "usageRestriction">,
): boolean {
  return (
    template.id === "jsonresume-rickosborne" ||
    Boolean(template.usageRestriction) ||
    /\bNC\b/i.test(template.licenseLabel ?? "")
  );
}

/**
 * Lists catalog templates for open-source distributions; non-commercial themes
 * (such as `CC BY-NC-SA 4.0` `jsonresume-rickosborne`) are excluded unless
 * `includeNonCommercialTemplates: true` is explicitly passed.
 */
export function listResumeTemplates(
  options: TemplateCatalogListingOptions = {},
): readonly TemplateDefinition[] {
  const { source = "all", includeNonCommercialTemplates = false } = options;
  return RESUME_TEMPLATES.filter((template) => {
    if (!includeNonCommercialTemplates && isNonCommercialTemplate(template)) return false;
    return source === "all" || template.source === source;
  });
}

export function resolveResumeTemplate(id: string): ResumeTemplateId {
  return RESUME_TEMPLATES.some((template) => template.id === id) ? id as ResumeTemplateId : "zh-classic";
}
export function getResumeTemplate(id: ResumeTemplateId): TemplateDefinition {
  return RESUME_TEMPLATES.find((template) => template.id === id)!;
}
/** UI locale is independent from the resume's output locale. */
export function getTemplateUiMetadata(id: ResumeTemplateId, locale: "zh" | "en"): UiMetadata {
  const template = getResumeTemplate(id);
  return locale === "en" ? template.en : template;
}
