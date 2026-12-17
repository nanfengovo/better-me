import { load, type CheerioAPI } from "cheerio";
import { z } from "zod";
import { reviewedCardIdentity, reviewedPlatformUrl, zhaopinSearchPage } from "@better-me/source-adapters/platform-job-identity";
import { allowedJobUrl, type JobPlatform } from "../src/lib/jd-source";
import type { JobSearchCard, JobSearchCaptureResult, JobSearchCaptureStatus } from "../src/lib/job-search-types";
import { SearchProjectionDiagnosticsSchema, type BrowserSnapshot } from "./jd-browser-snapshot";
import { JD_LOGIN_PROMPT, JD_LOGIN_TITLE, JD_PLATFORM_LIMIT_PROMPT, JD_VERIFICATION_PROMPT, JD_VERIFICATION_TITLE } from "./jd-gate-patterns";

export type { JobSearchCard, JobSearchCaptureResult, JobSearchCaptureStatus, JobSearchField } from "../src/lib/job-search-types";
type SearchJobPlatform = Exclude<JobPlatform, "智联招聘">;
type DomNode = CheerioAPI["_root"]["children"][number];

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_CARDS = 50;
const MAX_CANDIDATES = 500;
const selector = z.string().trim().min(1).max(300);
const selectors = z.array(selector).min(1).max(25);
const optionalSelectors = z.array(selector).max(25).default([]);
export const JobSearchCaptureConfigSchema = z.object({
  platform: z.enum(["51JOB", "BOSS直聘", "猎聘", "LinkedIn", "Seek", "Indeed", "GradConnection"]),
  cardSelectors: selectors,
  titleSelectors: selectors,
  companySelectors: optionalSelectors,
  locationSelectors: optionalSelectors,
  salarySelectors: optionalSelectors,
  /** Select only source fields whose meaning is publication, never activity, refresh or update. */
  publicationSelectors: optionalSelectors,
  emptySelectors: optionalSelectors,
}).strict();
export type JobSearchCaptureConfig = z.infer<typeof JobSearchCaptureConfigSchema>;

export const JOB_SEARCH_CAPTURE_CONFIGS: Readonly<Record<SearchJobPlatform, JobSearchCaptureConfig>> = {
  "51JOB": {
    platform: "51JOB", cardSelectors: [".joblist-item", ".joblistitem", ".job-list-item", ".j_joblist > .e"],
    titleSelectors: [".jobname", ".job-name", ".job-title", ".jname", ".t1 a"],
    companySelectors: [".company-name", ".cname", ".com_name"],
    locationSelectors: [".job-area", ".jobarea", ".workarea", ".work-area", ".area"],
    salarySelectors: [".salary", ".job-salary", ".sal"],
    publicationSelectors: [".job-publish-time", ".published-time", "time[itemprop='datePosted']"],
    emptySelectors: [".search-empty", ".joblist-empty", ".no-result", ".table_nolist"],
  },
  BOSS直聘: {
    platform: "BOSS直聘", cardSelectors: [".rec-job-list > .card-area > .job-card-wrap > li.job-card-box", ".job-card-wrapper", ".job-list-box > li", ".job-primary"],
    titleSelectors: [".job-name", ".job-title", ".name h3"],
    companySelectors: [".company-name", ".company-text .name",
      '.job-card-footer a.boss-info[href^="/gongsi/"] .boss-name',
      '.job-card-footer a.boss-info[href^="https://www.zhipin.com/gongsi/"] .boss-name'],
    locationSelectors: [".job-area", ".job-location", ".job-card-footer .company-location"],
    salarySelectors: [".salary", ".job-salary"],
    publicationSelectors: [".job-publish-time", ".job-published-time", "time[itemprop='datePosted']"],
    emptySelectors: [".job-list-empty", ".search-no-result", ".job-empty", ".no-result"],
  },
  猎聘: {
    platform: "猎聘", cardSelectors: [".jobCardPcContainer", ".job-card-pc-container", ".job-card-wrap", ".sojob-list > li"],
    titleSelectors: [".jobTitleBox > .ellipsis-1", ".job-title", ".job-title-box h3", ".job-info h3", ".job-name"],
    companySelectors: [".companyName", ".company-name", ".company-info .name", ".company-text .name"],
    locationSelectors: [".jobTitleBox > div > span.ellipsis-1", ".job-dq-box", ".job-area", ".job-dq"],
    // The observed current build places this salary scalar after jobTitleBox,
    // sometimes with an intervening urgent badge. Keep the exact field class;
    // an arbitrary following span could be a badge, experience or education.
    salarySelectors: [".jobDetailBox > a > div > .jobTitleBox ~ span._40108qjbMk", ".job-salary", ".salary", ".text-warning"],
    publicationSelectors: [".job-publish-time", ".job-published-time", "time[itemprop='datePosted']"],
    emptySelectors: [".search-empty", ".job-empty", ".no-result", ".empty-result"],
  },
  LinkedIn: {
    platform: "LinkedIn", cardSelectors: [".base-search-card", ".job-search-card", ".job-card-container", ".jobs-search-results__list-item", ".jobs-search__results-list > li"],
    titleSelectors: [".base-search-card__title", ".job-card-list__title--link", ".job-card-list__title", ".job-card-container__link"],
    companySelectors: [".base-search-card__subtitle", ".job-card-container__primary-description"],
    locationSelectors: [".job-search-card__location", ".job-card-container__location"],
    salarySelectors: [".job-search-card__salary-info", ".job-card-container__salary-info", ".salary"],
    publicationSelectors: ["time.job-search-card__listdate", "time.job-search-card__listdate--new", "time[itemprop='datePosted']"],
    emptySelectors: [".jobs-search-no-results-banner", ".jobs-search-no-results", ".no-results"],
  },
  Seek: {
    platform: "Seek",
    cardSelectors: [".job-card", "[data-card-type='JobCard']", "article[data-automation='normalJob']", "article[data-automation='premiumJob']", "[data-automation='job-card']", "article"],
    titleSelectors: [".jobTitle", "[data-automation='jobTitle']", "a[data-automation='jobTitle']", "h3 a", "h3"],
    companySelectors: [".jobCompany", "[data-automation='jobCompany']", "a[data-automation='jobCompany']"],
    locationSelectors: [".jobLocation", "[data-automation='jobLocation']", "[data-automation='jobArea']"],
    salarySelectors: [".jobSalary", "[data-automation='jobSalary']", "span[data-automation='jobSalary']"],
    publicationSelectors: [".jobListingDate", "[data-automation='jobListingDate']", "span[data-automation='jobListingDate']", "time"],
    emptySelectors: ["[data-automation='no-jobs-found']", ".no-results"],
  },
  Indeed: {
    platform: "Indeed",
    cardSelectors: [".job_seen_beacon", ".resultContent", ".jobsearch-ResultsList > li", "div.cardOutline", ".tapItem"],
    titleSelectors: [".jcs-JobTitle", ".jobTitle a", "h2.jobTitle span", "h2.jobTitle", "a.jcs-JobTitle"],
    companySelectors: ["[data-testid='company-name']", ".companyName", ".company_location .companyName"],
    locationSelectors: ["[data-testid='text-location']", ".companyLocation"],
    salarySelectors: ["[data-testid='attribute_snippet_testid']", ".salary-snippet-container", ".metadata.salary-snippet-container"],
    publicationSelectors: ["[data-testid='myJobsStateDate']", "span.date", ".date", "time"],
    emptySelectors: [".no_results", ".jobsearch-NoResult-message"],
  },
  GradConnection: {
    platform: "GradConnection",
    cardSelectors: [".job-search-result", ".campaign-card", ".job-card", "article"],
    titleSelectors: [".job-title", ".campaign-title", "h3 a", "h3"],
    companySelectors: [".employer-name", ".company-name", ".employer"],
    locationSelectors: [".location-name", ".job-location", ".location"],
    salarySelectors: [".salary", ".remuneration"],
    publicationSelectors: [".closing-date", "time"],
    emptySelectors: [".no-results", ".empty-results"],
  },
};

export type JobSearchSnapshot = Pick<BrowserSnapshot, "html" | "url" | "title" | "gate" | "oversized" | "pageLoad" | "searchDiagnostics"> & { captureTruncated?: boolean };

const EXCLUDED = "script,style,template,noscript,iframe,frame,input,textarea,select,option,nav,aside,footer,.recommend,.recommendation,.recommendations,.job-recommend,.job-recommend-list,.related-jobs,.job-detail-container";
const GATE_SELECTORS = "[role='dialog'],[aria-modal='true'],dialog[open],.login-mask,.login-panel,.login-page,.verify-wrap,.verify-box,.captcha-container,.geetest_panel,.security-check";
const EMPTY = /(?:暂无|没有|未找到|暂未找到|未搜索到).{0,15}(?:相关|符合|匹配)?.{0,10}(?:职位|岗位)|no (?:matching |relevant |search )?(?:jobs|results)(?: found)?|we couldn.t find any jobs/i;
const NOT_PUBLICATION = /更新|活跃|在线|上线|回复|刷新|updated?|active|replied|viewed|promoted/i;
const text = (value: string) => value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

function detailIdentity(input: string, platform: SearchJobPlatform, base: string): { url: string; id: string } | undefined {
  try {
    const allowed = allowedJobUrl(new URL(input, base).toString());
    if (allowed.platform !== platform) return;
    const url = new URL(allowed.url);
    if (platform === "Indeed") {
      const jk = url.searchParams.get("jk");
      if (jk && /^[a-z\d_-]+$/i.test(jk)) return { url: allowed.url, id: jk };
    }
    const patterns: Record<SearchJobPlatform, RegExp[]> = {
      BOSS直聘: [/^\/job_detail\/([a-z\d_-]+)\.html\/?$/i, /^\/mpa\/html\/weijd\/weijd-job\/([a-z\d_-]+)\/?$/i],
      猎聘: [/^\/job\/(\d+)\.shtml\/?$/i],
      "51JOB": [/^\/jobs\/(?:[^/]+\/)*(\d+)\.html\/?$/i, ...(url.hostname === "jobs.51job.com" ? [/^\/(?!jobs\/)[^/]+\/(\d+)\.html\/?$/i] : [])],
      LinkedIn: [/^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/i],
      Seek: [/^\/job\/(\d+)\/?$/i],
      Indeed: [/^\/viewjob\/?$/i, /^\/jobs\/view\/(?:[^/]*-)?([a-z\d_-]+)\/?$/i, /^\/rc\/clk\/?$/i],
      GradConnection: [/^\/jobs\/([a-z\d_-]+)\/?$/i, /^\/graduates\/[a-z\d_-]+\/([a-z\d_-]+)\/?$/i],
    };
    for (const pattern of patterns[platform]) {
      const id = url.pathname.match(pattern)?.[1];
      if (id) return { url: allowed.url, id };
    }
  } catch { /* A card must carry an actual allowed single-job URL. */ }
}

function searchPage(url: URL, platform: SearchJobPlatform): boolean {
  const patterns: Record<SearchJobPlatform, RegExp> = {
    "51JOB": /^\/pc\/search\/?$/i,
    BOSS直聘: /^(?:\/web\/geek\/jobs?\/?|\/c\d{9}\/)$/i,
    猎聘: /^(?:\/zhaopin\/?|\/city-[a-z]+\/)$/i,
    LinkedIn: /^\/jobs\/search\/?$/i,
    Seek: /^\/jobs\/?/i,
    Indeed: /^\/jobs\/?/i,
    GradConnection: /^\/jobs\/?/i,
  };
  return patterns[platform].test(url.pathname);
}

function sanitize($: CheerioAPI): void {
  $("script,style,template,noscript,[hidden],[aria-hidden='true']").remove();
  $("[style]").each((_, node) => {
    if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\s|;|$)|content-visibility\s*:\s*hidden)/i.test($(node).attr("style") ?? "")) $(node).remove();
  });
}

function field($: CheerioAPI, card: DomNode, candidates: readonly string[], max: number): { text: string; selector: string } | undefined {
  for (const candidate of candidates) {
    const root = $(card);
    const nodes = root.is(candidate) ? root : root.find(candidate);
    for (const node of nodes.toArray()) {
      const value = text($(node).text());
      if (value && value.length <= max) return { text: value, selector: candidate };
    }
  }
}

type SearchParserCounts = { beforeSanitize?: number; afterSanitize?: number; afterExclusion?: number; selected: number; rejectedLink: number; rejectedTitle: number; rejectedSelector: number };
const boundedCount = (value: number) => Math.min(25_000, value);
function configuredRootCount($: CheerioAPI, config: JobSearchCaptureConfig): number | undefined {
  const roots = new Set<DomNode>();
  try {
    for (const selector of [".betterme-visible-search-card", ...config.cardSelectors]) {
      for (const node of $(selector).toArray()) if (node.type === "tag") roots.add(node);
    }
    return boundedCount(roots.size);
  } catch { return undefined; }
}
function searchDiagnosticWarning(snapshot: JobSearchSnapshot, platform: JobPlatform, counts: SearchParserCounts): string {
  const diagnostic = SearchProjectionDiagnosticsSchema.safeParse(snapshot.searchDiagnostics);
  const projection = diagnostic.success && diagnostic.data.platform === platform ? diagnostic.data : undefined;
  const count = (value: number | undefined) => value === undefined ? "未计数" : String(boundedCount(value));
  const load = snapshot.pageLoad;
  const ready = load && ["loading", "interactive", "complete", "unknown"].includes(load.readyState) ? load.readyState : "unknown";
  const frames = load && Number.isInteger(load.visibleFrames) && load.visibleFrames >= 0 && load.visibleFrames <= 1000 ? String(load.visibleFrames) : "未知";
  const native = projection ? `投影前已知根=${projection.rawRoots}，隐藏移除=${projection.hiddenRoots}，排除区域移除=${projection.excludedRoots}，不完整字段祖先移除=${projection.incompleteRoots}，其他移除=${projection.otherRemovedRoots}，投影保留=${projection.projectedRoots}，有安全文字=${projection.projectedRootsWithText}；` : "投影计数=未提供；";
  return `结构诊断（非岗位数，计数上限25000）：${native}解析输入根=${count(counts.beforeSanitize)}，去隐藏后=${count(counts.afterSanitize)}，去排除区域后=${count(counts.afterExclusion)}，采用选择器候选=${count(counts.selected)}，单岗链接拒绝=${count(counts.rejectedLink)}，标题缺失=${count(counts.rejectedTitle)}，字段选择器拒绝=${count(counts.rejectedSelector)}；加载=${ready}，可见框架=${frames}。`;
}

/** Use only the visible official links disclosed on the public search list.
 * The company and job number must identify the same employer in one bounded
 * container. Unknown layouts leave coverage and card count unconfirmed. */
function extractZhaopinSearchCards(snapshot: JobSearchSnapshot, limit: number): JobSearchCaptureResult {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CARDS) throw new Error("搜索卡片数量上限无效。");
  const base = { platform: "智联招聘" as const, url: snapshot.url, partial: true, cards: [] as JobSearchCard[] };
  const stopped = (status: JobSearchCaptureStatus, warning: string): JobSearchCaptureResult =>
    ({ ...base, status, warnings: [warning] });
  let passport: URL | undefined;
  try { passport = new URL(snapshot.url); } catch { /* Unsupported page. */ }
  const officialPassport = passport?.protocol === "https:" && passport.hostname === "passport.zhaopin.com"
    && !passport.username && !passport.password && !passport.port;
  if (!officialPassport && !reviewedPlatformUrl(snapshot.url, "zhaopin")) {
    return stopped("unsupported_page", "页面不在智联招聘官方搜索范围。");
  }
  const $ = load(snapshot.html);
  sanitize($);
  const visibleText = text($("body").text() || $.root().text());
  if (snapshot.gate === "verification_required" || JD_VERIFICATION_TITLE.test(snapshot.title) || JD_VERIFICATION_PROMPT.test(visibleText)) {
    return stopped("verification_required", "智联招聘要求人工完成访问验证。请处理后返回原搜索页继续。");
  }
  if (snapshot.gate === "login_required" || JD_LOGIN_TITLE.test(snapshot.title) || JD_LOGIN_PROMPT.test(visibleText)) {
    return stopped("login_required", "智联招聘要求登录。请在专用浏览器完成后返回原搜索页继续。");
  }
  const page = zhaopinSearchPage(snapshot.url);
  const keyword = page?.searchParams.get("kw")?.trim();
  if (!page || !keyword) return stopped("unsupported_page", "智联招聘卡片读取需要官方搜索页和明确关键词。");
  base.url = page.toString();
  $(EXCLUDED).remove();

  const companySelector = 'a[href*="/companydetail/"],a[href*="//company.zhaopin.com/P2/"]';
  const jobSelector = 'a[href*="/jobdetail/"]';
  const companyId = (href: string) => {
    try {
      const url = new URL(href, page);
      if (url.protocol !== "https:" || url.username || url.password || url.port) return;
      const path = url.pathname;
      if (url.hostname === "www.zhaopin.com" || url.hostname === "zhaopin.com") {
        return path.match(/^\/companydetail\/C[CZ]([a-z0-9]+)\.htm\/?$/i)?.[1]?.toUpperCase();
      }
      if (url.hostname === "company.zhaopin.com") {
        return path.match(/^\/P2\/(?:[a-z0-9]+\/)+C[CZ]([a-z0-9]+)\.htm\/?$/i)?.[1]?.toUpperCase();
      }
    } catch { /* A link's text alone does not establish company ownership. */ }
  };
  const candidateLinks = $(jobSelector).toArray();
  const cards: JobSearchCard[] = [];
  const seen = new Set<string>();
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
  const terms = normalize(keyword).split(/\s+/).map(term => {
    if (!/^[a-z0-9+#.]+$/i.test(term)) return (label: string) => label.includes(term);
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(?:^|[^a-z0-9+#])${escaped}(?=$|[^a-z0-9+#])`, "i");
    return (label: string) => pattern.test(label);
  });
  let rejected = 0;
  for (const anchor of candidateLinks.slice(0, MAX_CANDIDATES)) {
    if (cards.length >= limit) break;
    const href = $(anchor).attr("href") ?? "";
    let candidate: ReturnType<typeof reviewedCardIdentity>;
    try { candidate = reviewedCardIdentity(new URL(href, page).toString(), "zhaopin"); }
    catch { /* Ignore malformed or off-platform anchors. */ }
    const title = text($(anchor).text());
    const employer = candidate?.id.match(/^C[CZ]([a-z0-9]+)J\d+$/i)?.[1];
    if (!candidate || !employer || !title || title.length > 500) { rejected++; continue; }
    if (seen.has(candidate.id)) continue;

    let company = "";
    for (let parent = $(anchor).parent(), depth = 0; parent.length && !parent.is("body,html,main") && depth < 8; parent = parent.parent(), depth++) {
      if (parent.find(jobSelector).toArray().some(other => {
        try { return reviewedCardIdentity(new URL($(other).attr("href") ?? "", page).toString(), "zhaopin")?.id !== candidate.id; }
        catch { return true; }
      })) break;
      const companyLinks = parent.find(companySelector).toArray();
      if (!companyLinks.length) continue;
      const names = new Set(companyLinks.map(link => companyId($(link).attr("href") ?? "") === employer ? text($(link).text()) : undefined));
      if (names.has(undefined)) break;
      names.delete("");
      if (names.size === 1) company = [...names][0] ?? "";
      break;
    }
    const cardText = title + " " + company;
    const normalizedCardText = normalize(cardText);
    if (!company || company.length > 500 || !terms.every(matches => matches(normalizedCardText))) { rejected++; continue; }

    // Until the page's remaining fields are independently identified, keep the
    // excerpt to these two verified visible labels. Never infer salary, location,
    // vacancy or full JD from neighboring text.
    cards.push({ platform: base.platform, url: candidate.url, title, company, cardText,
      evidence: { pageUrl: base.url, cardSelector: "visible job link + same-employer company link", fields: [
        { field: "url", selector: jobSelector, text: candidate.url },
        { field: "title", selector: jobSelector, text: title },
        { field: "company", selector: companySelector, text: company },
      ] } });
    seen.add(candidate.id);
  }
  if (!cards.length) return stopped("unknown_layout", "智联当前页未提供可绑定为同一雇主的职位与企业可见链接，结果数量仍未知。");
  const warnings = ["智联当前页仅读取同一雇主的职位与企业可见链接，覆盖范围为部分结果。"];
  if (rejected) warnings.push(`已跳过 ${rejected} 条无法核对身份、标题、企业或关键词的候选。`);
  if (snapshot.captureTruncated || candidateLinks.length > MAX_CANDIDATES || cards.length >= limit) warnings.push(`本页读取上限为 ${limit} 张卡片。`);
  return { ...base, status: "ready", cards, warnings };
}

/** Caller supplies rendered, visibility-filtered HTML (native projection or the evaluation below).
 * Raw HTML can only be filtered for explicit hidden attributes/inline styles; CSS visibility is a capture responsibility. */
export function extractJobSearchCards(
  snapshot: JobSearchSnapshot,
  platform: JobPlatform,
  options: { limit?: number; config?: JobSearchCaptureConfig;
    /** Live BOSS only. Exclude already verified identities before spending this snapshot's 50-card budget. */
    seenBossJobIds?: ReadonlySet<string>;
    /** The direct LinkedIn reader distinguishes blocked HTTP 200 responses from login or verification. */
    onPlatformLimit?: () => void;
  } = {},
): JobSearchCaptureResult {
  const base = { platform, url: typeof snapshot?.url === "string" ? snapshot.url : "", cards: [] as JobSearchCard[] };
  const diagnostic: { parserCounts?: SearchParserCounts } = {};
  const stopped = (status: JobSearchCaptureStatus, warning: string): JobSearchCaptureResult => ({ ...base, status, partial: status !== "empty", warnings: [warning,
    ...(status === "unknown_layout" && diagnostic.parserCounts ? [searchDiagnosticWarning(snapshot, platform, diagnostic.parserCounts)] : [])] });
  if (!snapshot || typeof snapshot.html !== "string" || typeof snapshot.title !== "string") return stopped("unknown_layout", "搜索快照格式无效，未确认结果数量。");
  if (snapshot.oversized || Buffer.byteLength(snapshot.html, "utf8") > MAX_HTML_BYTES) return stopped("oversized", "搜索快照超出单页读取上限，未确认结果数量。");
  if (platform === "智联招聘") return extractZhaopinSearchCards(snapshot, options.limit ?? MAX_CARDS);
  let page: URL;
  try {
    const allowed = allowedJobUrl(snapshot.url);
    if (allowed.platform !== platform) return stopped("unsupported_page", "当前页面与所选岗位平台不一致。");
    base.url = allowed.url; page = new URL(allowed.url);
  } catch { return stopped("unsupported_page", "当前页面不是允许的官方 HTTPS 平台页面。"); }
  const config = JobSearchCaptureConfigSchema.parse(options.config ?? JOB_SEARCH_CAPTURE_CONFIGS[platform]);
  if (config.platform !== platform || options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > MAX_CARDS)) throw new Error("搜索卡片配置或数量上限无效。");
  const limit = options.limit ?? MAX_CARDS;
  const $ = load(snapshot.html);
  const parserCounts: SearchParserCounts = { beforeSanitize: configuredRootCount($, config), selected: 0, rejectedLink: 0, rejectedTitle: 0, rejectedSelector: 0 };
  diagnostic.parserCounts = parserCounts;
  sanitize($);
  parserCounts.afterSanitize = configuredRootCount($, config);
  let visibleText = text($("body").text() || $.root().text());
  if (platform === "LinkedIn") {
    // Reuse the sanitized document. Headings inside job cards can be role
    // names such as "Security Verification Engineer", not page prompts.
    const title = text($("head > title").first().text() || snapshot.title);
    const humanChallenge = /(?:confirm|prove) (?:that )?you(?: are|'re) (?:a )?human\b|are you (?:a )?human\?/i;
    let body = $("body");
    if (JD_VERIFICATION_PROMPT.test(visibleText) || JD_PLATFORM_LIMIT_PROMPT.test(visibleText) || humanChallenge.test(visibleText)) {
      body = body.clone();
      body.find([".betterme-visible-search-card", ...JOB_SEARCH_CAPTURE_CONFIGS.LinkedIn.cardSelectors].join(",")).remove();
      visibleText = text(body.text());
    }
    const short = visibleText.length < 350;
    if (JD_PLATFORM_LIMIT_PROMPT.test(title) || JD_PLATFORM_LIMIT_PROMPT.test(text(body.find("h1").text()))
      || short && JD_PLATFORM_LIMIT_PROMPT.test(visibleText)) {
      options.onPlatformLimit?.();
      return stopped("unknown_layout", "LinkedIn 限制了本次访问，尚未确认搜索结果数量。");
    }
    if (JD_VERIFICATION_TITLE.test(title) || short && humanChallenge.test(visibleText)) {
      return stopped("verification_required", "LinkedIn 要求人工验证，尚未确认搜索结果数量。");
    }
    if (JD_LOGIN_TITLE.test(title)) return stopped("login_required", "LinkedIn 要求登录后查看，尚未确认搜索结果数量。");
  }
  if (snapshot.gate === "verification_required" || JD_VERIFICATION_PROMPT.test(visibleText)) return stopped("verification_required", "原站要求人工完成访问验证，尚未确认搜索结果数量。");
  if (snapshot.gate === "login_required") return stopped("login_required", "原站要求登录后查看，尚未确认搜索结果数量。");
  for (const node of $(GATE_SELECTORS).toArray()) {
    if (JD_LOGIN_PROMPT.test(text($(node).text()))) return stopped("login_required", "原站显示登录阻断，尚未确认搜索结果数量。");
  }
  if (!searchPage(page, platform)) {
    if (JD_LOGIN_PROMPT.test(visibleText) || /\/(?:login|checkpoint|authwall|uas\/login)(?:\/|$)/i.test(page.pathname) && /登录|sign in|log in/i.test(visibleText)) return stopped("login_required", "当前为原站登录页面，尚未确认搜索结果数量。");
    return stopped("unsupported_page", "当前页面不是已支持的岗位搜索列表，未读取详情页推荐岗位。");
  }
  $(EXCLUDED).remove();
  parserCounts.afterExclusion = configuredRootCount($, config);
  let selected = "";
  let candidates: DomNode[] = [];
  try {
    for (const candidate of [".betterme-visible-search-card", ...config.cardSelectors]) {
      const matched = $(candidate).toArray().filter((node) => node.type === "tag");
      if (matched.length) { selected = candidate; candidates = matched; break; }
    }
  } catch { return stopped("unknown_layout", "搜索卡片选择器不适用于当前页面，未确认结果数量。"); }
  parserCounts.selected = boundedCount(candidates.length);
  const cards: JobSearchCard[] = [];
  const seen = new Set<string>();
  let rejected = 0;
  let truncated = Boolean(snapshot.captureTruncated) || candidates.length > MAX_CANDIDATES;
  let previouslyRead=0;
  const previous = platform === "BOSS直聘" ? options.seenBossJobIds : undefined;
  // Allow for the retained prefix without jumping over unseen cards.
  // The extra allowance never exceeds the largest live collection budget.
  const scanLimit = MAX_CANDIDATES + Math.min(previous?.size ?? 0, 3000);
  const batch = candidates.slice(0, scanLimit);
  for (const card of batch) {
    if (cards.length >= limit) { truncated = true; break; }
    const targets = new Map<string, { url: string; id: string }>();
    const anchors = $(card).is("a[href]") ? [card, ...$(card).find("a[href]").toArray()] : $(card).find("a[href]").toArray();
    for (const anchor of anchors) {
      const href = $(anchor).attr("href");
      if (!href || href.length > 4096) continue;
      const target = detailIdentity(href, platform, base.url);
      if (target) targets.set(target.id, targets.get(target.id) ?? target);
    }
    if (targets.size !== 1) { rejected++; parserCounts.rejectedLink++; continue; }
    const target = [...targets.values()][0]!;
    if (previous?.has(target.id)) { previouslyRead++; continue; }
    if (seen.has(target.id)) continue;
    let title: ReturnType<typeof field>;
    let company: ReturnType<typeof field>;
    let location: ReturnType<typeof field>;
    let salary: ReturnType<typeof field>;
    let publication: ReturnType<typeof field>;
    try {
      title = field($, card, config.titleSelectors, 500);
      company = field($, card, config.companySelectors, 500);
      location = field($, card, config.locationSelectors, 1000);
      salary = field($, card, config.salarySelectors, 1000);
      publication = field($, card, config.publicationSelectors, 1000);
    } catch { rejected++; parserCounts.rejectedSelector++; continue; }
    if (previous && !company) { rejected++; continue; }
    if (!title || !text($(card).text())) { rejected++; parserCounts.rejectedTitle++; continue; }
    if (publication && NOT_PUBLICATION.test(publication.text)) publication = undefined;
    const fields: JobSearchCard["evidence"]["fields"] = [{ field: "url", selector: "a[href]", text: target.url }, { field: "title", ...title }];
    for (const [name, value] of [["company", company], ["locationText", location], ["salaryText", salary], ["publicationText", publication]] as const) {
      if (value) fields.push({ field: name, ...value });
    }
    const raw = text($(card).text());
    if (raw.length > 10_000) truncated = true;
    cards.push({ platform, url: target.url, title: title.text, ...(company ? { company: company.text } : {}),
      ...(location ? { locationText: location.text } : {}), ...(salary ? { salaryText: salary.text } : {}),
      ...(publication ? { publicationText: publication.text } : {}), cardText: raw.slice(0, 10_000),
      evidence: { pageUrl: base.url, cardSelector: selected, fields } });
    seen.add(target.id);
  }
  if (!cards.length) {
    if (JD_LOGIN_PROMPT.test(visibleText)) return stopped("login_required", "原站提示登录后查看，尚未确认搜索结果数量。");
    if (previouslyRead && previouslyRead + rejected === batch.length) {
      // A retained list can also contain clipped titles or unverifiable
      // company links. They do not invalidate previously verified results.
      return { ...base, status: "ready", partial: true, warnings: [] };
    }
    let explicitEmpty = false;
    try { explicitEmpty = [".betterme-search-empty", ...config.emptySelectors].some((candidate) => $(candidate).toArray().some((node) => EMPTY.test(text($(node).text())))); }
    catch { /* An invalid empty selector is not evidence of zero matches. */ }
    if (!candidates.length && explicitEmpty) return stopped("empty", "原站当前可见搜索列表明确显示没有匹配岗位；未查询其他页。");
    return stopped("unknown_layout", candidates.length ? "可见卡片未提供可核对的唯一单岗链接与标题，未确认结果数量。" : "当前可见页面尚未识别到支持的搜索卡片，可能仍在加载或布局已变化；未确认结果数量。");
  }
  const warnings = ["仅读取当前已渲染搜索卡片；未读取完整 JD、核实在招状态或遍历其他页面。"];
  if (truncated) warnings.push(`本页读取达到预算或内容被截断，最多保留 ${limit} 张卡片。`);
  if (rejected) warnings.push(previous
    ? `当前列表有 ${rejected} 张卡片未能核实岗位链接、完整标题或公司，已跳过。每次滚动可能重复看到同一卡片。`
    : `${rejected} 张候选缺少唯一单岗链接或标题，已跳过，不能据此推断完整结果数。`);
  if (JD_LOGIN_PROMPT.test(visibleText)) warnings.push("页面另有登录后查看更多的提示，当前已读取卡片不代表全部结果。");
  return { ...base, status: "ready", cards, partial: true, warnings };
}

/** DOM-only capture for an explicitly owned search page. It reads rendered nodes and anchor
 * attributes, never storage, cookies, form values, hidden JSON or application globals. */
export function buildVisibleJobSearchSnapshot(config?: JobSearchCaptureConfig): string {
  const configs = config ? [JobSearchCaptureConfigSchema.parse(config)] : Object.values(JOB_SEARCH_CAPTURE_CONFIGS);
  return `(() => {
    const configs=${JSON.stringify(configs)};
    const url=document.URL,title=document.title;
    const base={url,title,html:''};
    const all=document.querySelectorAll('*');
    if(all.length>25000) return {...base,oversized:true};
    const host=new URL(url).hostname;
    const platform=host==='linkedin.com'||host.endsWith('.linkedin.com')?'LinkedIn':host==='liepin.com'||host.endsWith('.liepin.com')?'猎聘':host==='zhipin.com'||host.endsWith('.zhipin.com')?'BOSS直聘':host==='51job.com'||host.endsWith('.51job.com')?'51JOB':host==='seek.com.au'||host.endsWith('.seek.com.au')||host==='seek.co.nz'||host.endsWith('.seek.co.nz')?'Seek':host==='indeed.com'||host.endsWith('.indeed.com')?'Indeed':host==='gradconnection.com'||host.endsWith('.gradconnection.com')?'GradConnection':undefined;
    const zhaopin=${config === undefined}&&(host==='www.zhaopin.com'||host==='zhaopin.com'||host==='passport.zhaopin.com');
    const config=configs.find(c=>c.platform===platform);
    if((!config&&!zhaopin)||!document.body) return base;
    const visible=element=>{
      for(let node=element;node;node=node.parentElement){
        const style=getComputedStyle(node);
        if(node.hidden||node.getAttribute('aria-hidden')==='true'||style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0'||style.contentVisibility==='hidden')return false;
      }
      const rect=element.getBoundingClientRect();return rect.width>0&&rect.height>0;
    };
    const excluded=${JSON.stringify(EXCLUDED + ",form,button,img,svg,canvas,video,audio,object,embed,link,meta")};
    const renderedText=root=>{
      const walker=document.createTreeWalker(root,4);let value='',count=0,node;
      while((node=walker.nextNode())&&count++<100000&&value.length<200000){
        const parent=node.parentElement;
        if(parent&&!parent.closest(excluded)&&visible(parent))value+=' '+(node.nodeValue||'');
      }
      return value;
    };
    const verification=${JD_VERIFICATION_PROMPT.toString()},login=${JD_LOGIN_PROMPT.toString()},empty=${EMPTY.toString()};
    const bodyText=renderedText(document.body);
    for(const dialog of document.querySelectorAll(${JSON.stringify(GATE_SELECTORS)})){
      if(!visible(dialog))continue;const value=renderedText(dialog);
      if(verification.test(value))return {...base,gate:'verification_required'};
      if(login.test(value))return {...base,gate:'login_required'};
    }
    if(zhaopin&&${JD_VERIFICATION_TITLE}.test(title))return {...base,gate:'verification_required'};
    if(zhaopin&&(${JD_LOGIN_TITLE}.test(title)||login.test(bodyText)))return {...base,gate:'login_required'};
    if(verification.test(bodyText))return {...base,gate:'verification_required'};
    let roots=[];
    for(const selector of config?.cardSelectors??[]){
      try{roots=[...document.querySelectorAll(selector)].filter(node=>visible(node)&&!node.closest(excluded));}catch{return base;}
      if(roots.length)break;
    }
    if(!roots.length&&login.test(bodyText))return {...base,gate:'login_required'};
    const output=document.implementation.createHTMLDocument(title),result=output.documentElement,body=output.body;
    const copyVisible=root=>{
      const fragment=output.createDocumentFragment(),pending=[{source:root,parent:fragment}];
      while(pending.length){
        const {source,parent}=pending.pop();
        if(source.nodeType===3){parent.append(output.createTextNode(source.nodeValue||''));continue;}
        if(source.nodeType!==1||source.matches(excluded)||!visible(source))continue;
        const copy=output.createElement(source.localName);
        for(const name of ['class','id','role','aria-modal','open','data-automation','data-testid','data-card-type',...(source.tagName==='A'?['href']:[]),...(source.tagName==='TIME'?['datetime']:[])]){
          const value=source.getAttribute(name);if(value!==null)copy.setAttribute(name,value);
        }
        if(platform==='51JOB'&&source.classList&&source.classList.contains('joblist-item-job')){
          try{const sd=JSON.parse(source.getAttribute('sensorsdata')||'{}');if(sd&&/^\\d+$/.test(String(sd.jobId||''))){const a=output.createElement('a');a.setAttribute('href','https://jobs.51job.com/all/'+sd.jobId+'.html');copy.append(a);}}catch{}
        }
        parent.append(copy);
        for(let i=source.childNodes.length-1;i>=0;i--)pending.push({source:source.childNodes[i],parent:copy});
      }
      return fragment;
    };
    if(zhaopin&&host==='www.zhaopin.com'&&/^\\/jobs\\/?$/.test(new URL(url).pathname)){
      for(const child of document.body.children)body.append(copyVisible(child));
    }
    for(const root of roots.slice(0,${MAX_CANDIDATES})){
      const wrapper=output.createElement('article');wrapper.className='betterme-visible-search-card';wrapper.append(copyVisible(root));body.append(wrapper);
    }
    for(const selector of config?.emptySelectors??[]){
      try{for(const node of document.querySelectorAll(selector)){if(visible(node)){const value=renderedText(node);if(empty.test(value)){const p=output.createElement('p');p.className='betterme-search-empty';p.textContent=value.slice(0,2000);body.append(p);}}}}catch{}
    }
    const html=result.outerHTML;
    if(new TextEncoder().encode(html).byteLength>${MAX_HTML_BYTES})return {...base,oversized:true};
    return {...base,html,captureTruncated:roots.length>${MAX_CANDIDATES}};
  })()`;
}

export const VISIBLE_JOB_SEARCH_SNAPSHOT = buildVisibleJobSearchSnapshot();
