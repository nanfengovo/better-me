import { useUiPreferences } from "../lib/ui-preferences";
import { useState, type PointerEvent } from "react";
import { ArrowUpRight, BookOpen, BriefcaseBusiness, ChevronRight, FileText, Globe, MessageSquareText } from "lucide-react";
import { FilterBar, PageHeader, StatusPill } from "../design-system";
import "./opportunities.css";
import "./knowledge-hub.css";

const resourceSpotlightFrames = new WeakMap<HTMLElement, number>();
function isResourceReducedMotion(target?: HTMLElement) {
  return typeof document !== "undefined" && (
    document.documentElement.dataset.reduceMotion === "true" ||
    document.documentElement.dataset.reducedMotion === "true" ||
    Boolean(target?.closest('[data-reduced-motion="true"]')) ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

function handleSpotlightMove(event: PointerEvent<HTMLElement>) {
  if (event.pointerType === "touch" || isResourceReducedMotion(event.currentTarget)) return;
  const target = event.currentTarget;
  const clientX = event.clientX;
  const clientY = event.clientY;
  if (resourceSpotlightFrames.has(target)) return;
  const frame = requestAnimationFrame(() => {
    resourceSpotlightFrames.delete(target);
    const rect = target.getBoundingClientRect();
    target.style.setProperty("--spot-x", `${clientX - rect.left}px`);
    target.style.setProperty("--spot-y", `${clientY - rect.top}px`);
    target.style.setProperty("--spot-opacity", "1");
  });
  resourceSpotlightFrames.set(target, frame);
}

function handleSpotlightLeave(event: PointerEvent<HTMLElement>) {
  const target = event.currentTarget;
  const pending = resourceSpotlightFrames.get(target);
  if (pending !== undefined) {
    cancelAnimationFrame(pending);
    resourceSpotlightFrames.delete(target);
  }
  target.style.setProperty("--spot-opacity", "0");
}

const CATEGORY_ICONS = {
  jobs: BriefcaseBusiness,
  resume: FileText,
  interview: MessageSquareText,
  overseas: Globe,
} as const;

export function ResourceLibrary() {
  const { t } = useUiPreferences();
  const CATEGORIES = { all: t("全部资料", "All resources"), resume: t("简历与模板", "Resumes & templates"), jobs: t("岗位与投递", "Jobs & applications"), interview: t("面试准备", "Interview preparation"), overseas: t("海外求职", "International careers") } as const;
  const RESOURCES: { name: string; category: Exclude<keyof typeof CATEGORIES, "all">; url: string; description: string; context: string }[] = [
    { name: "Career Ops China", category: "jobs", url: "https://github.com/shuheng-mo/career-ops-china", description: t("中国求职流程、岗位评估、投递跟踪和面试准备的参考。", "A reference for job search workflows, job evaluation, application tracking and interview preparation in China."), context: t("适合拆解求职步骤；打开原项目了解其运行要求。", "Useful for planning job search steps; check the original project's setup requirements.") },
    { name: "AI Job Search", category: "jobs", url: "https://github.com/MadsLorentzen/ai-job-search", description: t("岗位搜索、申请材料归档和投递结果记录的命令行工作流参考。", "A command line workflow for job searches, application material archives and outcome tracking."), context: t("保存原始 JD 和当时材料；生成草稿与确认提交分开。", "Keep original JDs and the materials used; separate draft generation from confirmed submission.") },
    { name: "JobSync", category: "jobs", url: "https://github.com/Gsync/jobsync", description: t("自托管的求职工作台，管理岗位、简历、联系人和面试阶段。", "A self hosted workspace for jobs, resumes, contacts and interview stages."), context: t("可参考岗位列表、阶段历史和公司招聘入口；使用需独立部署。", "Explore job lists, stage history and career links; requires separate deployment.") },
    { name: "Career Ops", category: "jobs", url: "https://github.com/career-ops-hq/career-ops", description: t("岗位收件箱、求职进度和跟进队列的工具与 Web 工作台参考。", "Tools and a web workspace for a job inbox, search progress and follow-up queues."), context: t("收藏、分析和实际跟进分开记录，适合整理多岗位求职流程。", "Separate saved jobs, analysis and actual follow-ups across multiple opportunities.") },
    { name: t("Jobs-search · 历史采集示例", "Jobs-search · Historical scraping example"), category: "jobs", url: "https://github.com/Hopetree/Jobs-search", description: t("2017 年国内招聘采集示例，展示按来源解析与导出岗位数据的思路。", "A 2017 China job scraping example showing source specific parsing and export."), context: t("历史项目，旧接口未验证；不能作为当前可用的 51job 等平台采集器。", "Historical project with unverified legacy APIs; not a currently supported scraper for 51job or other platforms.") },
    { name: t("2027 秋招信息", "2027 graduate recruitment"), category: "jobs", url: "https://github.com/xixicc186/xixicc2027", description: t("查看校招批次、公司招聘入口和岗位线索。", "Find graduate recruitment rounds, company career links and job leads."), context: t("以 2027 届校招为主，社招岗位请回原始官网核实。", "Primarily for 2027 graduates; verify experienced roles on the original company site.") },
    { name: "SimplifyJobs", category: "jobs", url: "https://github.com/SimplifyJobs", description: t("海外应届与实习职位清单，追溯公司和原始申请入口。", "International graduate and internship lists with company and original application links."), context: t("组织内不同清单的目标人群不同，不代表完整社招市场。", "Each list serves a different audience and does not cover the entire experienced hiring market.") },
    { name: "Tech Interview Handbook", category: "interview", url: "https://github.com/yangshun/tech-interview-handbook", description: t("技术面试准备、算法、行为面试和真实项目故事的整理方法。", "Methods for technical interviews, algorithms, behavioral questions and real project stories."), context: t("结合目标岗位选择主题，先整理自己的实际经历。", "Choose topics for the target role and organize your actual experience first.") },
    { name: t("海外求职面试手册", "International job interview handbook"), category: "overseas", url: "https://github.com/eliaszon/Programmers-Overseas-Job-Interview-Handbook", description: t("海外求职流程、英语面试、谈薪和相关经验入口。", "References for international job searches, English interviews, salary negotiation and related experience."), context: t("经验可能有时效，工作授权和地区政策请核对当前原始信息。", "Advice can become dated; verify current work authorization and regional policies at the source.") },
    { name: t("国内校招题目与面经", "China graduate interview questions"), category: "interview", url: "https://github.com/0voice/Campus_recruitment_interview_questions", description: t("按技术方向发现基础问题和面试主题。", "Find foundational questions and interview topics by technical area."), context: t("以校招基础为主；答案作为讨论线索，需结合官方文档验证。", "Mostly graduate fundamentals; treat answers as discussion prompts and verify them against official documentation.") },
    { name: t("中文简历模板索引", "Chinese resume template index"), category: "resume", url: "https://github.com/dyweb/awesome-resume-for-chinese", description: t("发现中文、网页、LaTeX 等不同形式的简历模板。", "Discover Chinese, web, LaTeX and other resume templates."), context: t("各模板的使用方式和许可独立；工作室模板的来源和许可见模板详情。", "Each template has its own setup and license; see studio template details for provenance.") },
    { name: "RenderCV", category: "resume", url: "https://github.com/rendercv/rendercv", description: t("把结构化 YAML 渲染为简历；可使用工作室的 RenderCV 导出作为输入。", "Render structured YAML as a resume; use the studio's RenderCV export as input."), context: t("本地渲染需另行安装 RenderCV；YAML 导出会列出网页样式差异。", "Local rendering requires a separate RenderCV installation; YAML export lists differences from web styling.") },
    { name: "NewFuture / CV", category: "resume", url: "https://github.com/NewFuture/CV", description: t("内容数据与网页布局分离、网页简历和打印呈现的参考。", "A reference for separating content from web layout, online resumes and print output."), context: t("使用 Jekyll 技术栈；适合了解网页简历思路。", "Uses Jekyll; useful for understanding web resume design.") },
    { name: "JobSpy", category: "jobs", url: "https://github.com/speedyapply/JobSpy", description: t("多招聘源搜索工具，支持标准化字段、来源链接和结果导出。", "A search tool for multiple job sources with standardized fields, source links and export."), context: t("独立 Python 工具；当前工作室未接入它的搜索服务。", "A separate Python tool; its search service is not integrated into this studio.") },
    { name: "Reactive Resume", category: "resume", url: "https://github.com/reactive-resume/reactive-resume", description: t("简历、多文档、投递阶段和发送材料版本管理的开源参考。", "An open source reference for resumes, multiple documents, application stages and material versions."), context: t("可了解不同模板与材料管理方式。", "Explore templates and ways to manage application materials.") },
    { name: "OpenResume", category: "resume", url: "https://github.com/xitanggg/open-resume", description: t("浏览器简历构建与 PDF 文本解析的参考。", "A reference for browser resume building and PDF text parsing."), context: t("查看导出文件实际能解析出什么，有助于检查材料可读性。", "Inspect what exported files actually contain to check material readability.") },
  ];

  const [category, setCategory] = useState<keyof typeof CATEGORIES>("all");
  const [query, setQuery] = useState("");
  const filtered = RESOURCES.filter(resource => (category === "all" || resource.category === category) &&
    `${resource.name} ${resource.description} ${resource.context} ${CATEGORIES[resource.category]}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <section className="resource-workspace" aria-label={t("求职资料库", "Career resource library")}>
    <PageHeader
      icon={<BookOpen size={17} />}
      title={t("求职资料库", "Career resource library")}
      meta={<StatusPill tone="neutral">{t(`共 ${filtered.length} 条`, `${filtered.length} items`)}</StatusPill>}
      description={t("常用招聘平台、技术社区与求职工具导航。", "Direct links to job platforms, engineering communities, and career tools.")}
    />
    <FilterBar
      ariaLabel={t("搜索与筛选资料库", "Search and filter resources")}
      search={{
        value: query,
        onChange: setQuery,
        inputType: "search",
        placeholder: t("搜索名称或用途，例如：面试、Python、模板…", "Search name or purpose, e.g. interview, Python, templates…"),
        ariaLabel: t("搜索名称或用途", "Search name or purpose"),
        clearLabel: t("清除搜索", "Clear search"),
      }}
      controls={
        <div className="resource-tabs" aria-label={t("资料分类", "Resource categories")}>
          {Object.entries(CATEGORIES).map(([key, label]) => (
            <button key={key} type="button" aria-pressed={category === key} onClick={() => setCategory(key as keyof typeof CATEGORIES)}>{label}</button>
          ))}
        </div>
      }
      meta={<span role="status">{t(`找到 ${filtered.length} 条资料`, `${filtered.length} resources found`)}</span>}
    />
    <div className="resource-grid">{filtered.map(resource => {
      const CategoryIcon = CATEGORY_ICONS[resource.category];
      return <article
        className="resource-card bm-bento-card bm-spotlight-card bm-card-pattern-dots"
        data-category={resource.category}
        key={resource.url}
        onPointerMove={handleSpotlightMove}
        onPointerLeave={handleSpotlightLeave}
      >
        <div className="resource-card-head">
          <span className="resource-icon-well bm-icon-well" aria-hidden="true">
            <CategoryIcon size={20} strokeWidth={1.75} />
          </span>
          <span className="resource-category-pill">{CATEGORIES[resource.category]}</span>
        </div>
        <h2>{resource.name}</h2>
        <p className="resource-card-desc">{resource.description}</p>
        {resource.url.includes("Hopetree") ? <p className="workspace-notice resource-notice">{resource.context}</p> : <details className="resource-details"><summary><ChevronRight size={14} strokeWidth={1.75} className="bm-details-chevron" aria-hidden="true" /><span>{t("适用说明", "Usage notes")}</span></summary><p>{resource.context}</p></details>}
        <hr className="resource-glow-divider bm-glow-divider" aria-hidden="true" />
        <div className="resource-card-footer">
          <a href={resource.url} target="_blank" rel="noopener noreferrer" aria-label={t(`打开 ${resource.name}（新窗口）`, `Open ${resource.name} (new window)`)}><span>{t("查看原项目", "View source project")} · {new URL(resource.url).hostname}</span><ArrowUpRight size={14} /></a>
        </div>
      </article>;
    })}</div>
    {!filtered.length && <p className="resource-empty">{t("没有匹配资料。请更换关键词或分类。", "No matches. Try another keyword or category.")}</p>}
  </section>;
}
