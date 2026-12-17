import {
  PlatformSearchProviderSchema,
  resolvePlatformSearchRegion,
  ReviewedSearchCardSchema,
  reviewedCardIdentity,
  reviewedCardsSearchPage,
  type PlatformSearchProvider,
  type ReviewedSearchCard,
} from "@better-me/source-adapters";
import { z } from "zod";
import { JdExtractionError } from "../src/lib/jd-errors";
import { managedJobBrowserAvailable } from "./jd-persistent-browser";
import type { NativeCdp } from "./jd-native-cdp";
import type { JobSearchCard } from "./jd-search-capture";
import type { JobPlatform } from "../src/lib/jd-source";
import { type HarvestDiagnostic } from "./jd-harvest-diagnostics";

export const LiveBatchSearchInputSchema = z.object({
  keyword: z.string().trim().min(1).max(120),
  regionId: z.string().trim().min(1).max(64)
    .refine((value) => resolvePlatformSearchRegion(value) !== undefined, "未找到该地区的明确映射；请重新选择搜索地区。")
    .optional(),
  districtCode: z.string().regex(/^\d{6}$/).optional(),
  providers: z.array(PlatformSearchProviderSchema).min(1).max(8).optional(),
  interactiveWaitMs: z.number().int().min(0).max(120_000).optional(),
  depth: z.enum(["quick", "standard", "deep"]).optional(),
  maxPages: z.number().int().min(1).max(50).optional(),
  collectionSessionId: z.string().uuid().optional(),
  visualFallback: z.boolean().optional(),
  browserMode: z.enum(["managed", "managed-background", "chrome-cdp"]).optional(),
}).refine(input => !input.visualFallback || Boolean(input.collectionSessionId), {
  path: ["collectionSessionId"], message: "视觉兜底需要本轮后台采集会话，不能独立操作其他页面。",
});
export type LiveBatchSearchInput = z.infer<typeof LiveBatchSearchInputSchema>;

/** Dedicated browser opt-in while the live Zhaopin layout is still being verified. */
export function zhaopinSearchAvailable(): boolean {
  return process.env.BETTERME_ENABLE_ZHAOPIN_SEARCH === "1" && managedJobBrowserAvailable();
}

export function requireZhaopinSearch(
  options: { keyword: string; browserMode?: LiveBatchSearchInput["browserMode"] }, runtime: { embedded?: boolean } = {},
): void {
  if (!runtime.embedded && (!zhaopinSearchAvailable() || options.browserMode === "chrome-cdp")) throw new JdExtractionError({
    code: "service_unavailable", stage: "service", message: "智联批量读取需要已启用的招聘专用浏览器。",
  });
  if (!options.keyword.trim()) throw new JdExtractionError({
    code: "invalid_link", stage: "service", message: "请输入明确的智联招聘搜索关键词。",
  });
}

/** A bounded initialization grace, never a retry or a way around a platform gate. */
export function isHarvestBootstrapRequest(provider: PlatformSearchProvider, type: string, value: unknown): boolean {
  if (!["Document", "Script", "XHR", "Fetch"].includes(type) || typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    if (provider === "51job") return ["we.51job.com", "oauth.51job.com", "cupid.51job.com", "vapi.51job.com", "fccdn.51jobcdn.com", "fecdn.51jobcdn.com"].includes(url.hostname);
    if (provider === "boss") return ["www.zhipin.com", "static.zhipin.com", "img.bosszhipin.com"].includes(url.hostname);
    return false;
  } catch { return false; }
}

export type LiveBatchStopReason = "exhausted" | "page_limit" | "scroll_limit" | "card_limit" | "no_progress" | "gate" | "error" | "cancelled";
export type LiveBatchCoverage = {
  pagesVisited: number;
  scrollSteps: number;
  scrollLimit: number;
  pageLimit: number;
  cardLimit: number;
  stopReason: LiveBatchStopReason;
  partial: boolean;
  failureKind?: HarvestDiagnostic["observations"][number]["failure"];
};

export function createLiveBatchCoverage(options: {
  pagesVisited?: number;
  scrollSteps?: number;
  scrollLimit?: number;
  pageLimit: number;
  cardLimit: number;
  stopReason: LiveBatchStopReason;
  failureKind?: LiveBatchCoverage["failureKind"];
}): LiveBatchCoverage {
  return {
    pagesVisited: options.pagesVisited ?? 0,
    scrollSteps: options.scrollSteps ?? 0,
    scrollLimit: options.scrollLimit ?? 0,
    pageLimit: options.pageLimit,
    cardLimit: options.cardLimit,
    stopReason: options.stopReason,
    partial: options.stopReason !== "exhausted",
    ...(options.failureKind ? { failureKind: options.failureKind } : {}),
  };
}

export { liveBatchPageBudget, liveBatchCardBudget, liveBatchProviderPageBudget, liveBatchScrollBudget } from "../src/lib/live-search-budgets";

/** Run independent providers concurrently without creating unbounded CDP tabs. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError("Concurrency must be a positive integer.");
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function areAllLinkedInPagesExplicitlyEmpty(statuses: readonly string[], failedPages: number): boolean {
  return statuses.length > 0 && failedPages === 0 && statuses.every((status) => status === "empty");
}

export function isCompleteLinkedInEmptyResult(
  statuses: readonly string[],
  failedPages: number,
  pagesVisited: number,
  pageLimit: number,
): boolean {
  return pagesVisited < pageLimit && areAllLinkedInPagesExplicitlyEmpty(statuses, failedPages);
}

export function isFirstPlatformPage(pageUrl: string, provider: PlatformSearchProvider): boolean {
  try {
    const url = new URL(pageUrl);
    const firstPageValues: Partial<Record<PlatformSearchProvider, Record<string, string>>> = {
      "51job": { pageNum: "1" },
      // Liepin's currentPage is zero-based; `0` is the first result page.
      liepin: { currentPage: "0" },
      boss: { page: "1" },
      linkedin: { start: "0" },
      seek: { page: "1" },
      indeed: { start: "0" },
      gradconnection: { page: "1" },
    };
    return Object.entries(firstPageValues[provider] ?? {}).every(([key, firstValue]) => {
      const value = url.searchParams.get(key);
      return value === null || value === "" || value === firstValue;
    });
  } catch {
    return false;
  }
}

export type LiveBatchProviderResult = {
  provider: PlatformSearchProvider;
  platform: JobPlatform;
  pageUrl: string;
  status: "ready" | "empty" | "login_required" | "verification_required" | "unknown_layout" | "oversized" | "unsupported_page" | "error";
  cards: ReviewedSearchCard[];
  rawCardCount: number;
  warnings: string[];
  coverage: LiveBatchCoverage;
  error?: string;
};

export type LiveBatchProviderProgress = {
  provider: PlatformSearchProvider;
  platform: JobPlatform;
  pagesVisited: number;
  scrollSteps: number;
  cardsCaptured: number;
  /** Newly captured cards only, after source and evidence validation. */
  cards?: ReviewedSearchCard[];
};

export type LiveBatchSearchCallbacks = {
  onProviderQueued?: (provider: PlatformSearchProvider, platform: JobPlatform) => void | Promise<void>;
  onProviderStart?: (provider: PlatformSearchProvider, platform: JobPlatform) => void | Promise<void>;
  onProviderProgress?: (progress: LiveBatchProviderProgress) => void | Promise<void>;
  onProviderResult?: (result: LiveBatchProviderResult) => void | Promise<void>;
};

export async function safelyReport(callback: (() => void | Promise<void>) | undefined) {
  if (!callback) return;
  try { await callback(); } catch { /* Progress listeners must not change collection outcomes. */ }
}

export type LiveBatchSearchResult = {
  collectionSessionId?: string;
  capturedAt: string;
  results: LiveBatchProviderResult[];
};

export function sanitizeReviewedCards(
  rawCards: JobSearchCard[],
  provider: PlatformSearchProvider,
  _pageUrl: string,
  _keyword?: string,
  maxCards = 3000,
): ReviewedSearchCard[] {
  if (!Number.isInteger(maxCards) || maxCards < 1 || maxCards > 3000) throw new RangeError("Live card limit must be between 1 and 3000.");
  const seen = new Set<string>();
  const valid: ReviewedSearchCard[] = [];
  const normalize = (v: string) => v.replace(/\s+/gu, " ").trim();

  for (const raw of rawCards) {
    if (!raw.company || !raw.company.trim() || !raw.title || !raw.title.trim()) continue;
    const identity = reviewedCardIdentity(raw.url, provider);
    if (!identity || seen.has(identity.id)) continue;
    const canonicalPageUrl = reviewedCardsSearchPage(raw.evidence.pageUrl, provider);
    if (!canonicalPageUrl) continue;

    const rawCardText = raw.cardText || `${raw.title} ${raw.company}`;
    const normCard = normalize(rawCardText);
    const observed = (field: string | undefined) => field && !/\p{Co}/u.test(field) && normCard.includes(normalize(field)) ? field : undefined;
    const validLoc = observed(raw.locationText);
    const validSal = observed(raw.salaryText);
    const isActivity = raw.publicationText && /更新|活跃|在线|上线|回复|刷新|updated?|active|replied|viewed|promoted/i.test(raw.publicationText);
    const validPub = isActivity ? undefined : observed(raw.publicationText);

    // Preserve already-verified visible fields even if they occur late in the raw text.
    const excerptPrefix = [raw.title, raw.company, validLoc, validSal, validPub].filter(Boolean).join("\n");
    const excerptLength = Math.max(0, 1_200 - excerptPrefix.length - 1);
    const cardText = (excerptPrefix + "\n" + rawCardText.slice(0, excerptLength)).trimEnd();

    const fields: Array<{ field: "url" | "title" | "company" | "locationText" | "salaryText" | "publicationText"; selector: string; text: string }> = [
      { field: "url", selector: "a", text: identity.url },
      { field: "title", selector: ".jname, .jobTitleBox, h3", text: raw.title },
      { field: "company", selector: ".cname, .companyName, .company", text: raw.company },
    ];
    if (validLoc) fields.push({ field: "locationText", selector: ".dregion, .labels-box, .location", text: validLoc });
    if (validSal) fields.push({ field: "salaryText", selector: ".sal, .salary", text: validSal });
    if (validPub) fields.push({ field: "publicationText", selector: "time, .time", text: validPub });

    const candidate = {
      platform: raw.platform,
      url: identity.url,
      title: raw.title,
      company: raw.company,
      ...(validLoc ? { locationText: validLoc } : {}),
      ...(validSal ? { salaryText: validSal } : {}),
      ...(validPub ? { publicationText: validPub } : {}),
      cardText,
      evidence: {
        pageUrl: canonicalPageUrl,
        cardSelector: raw.evidence?.cardSelector || ".job-card",
        fields,
      },
    };

    const parsed = ReviewedSearchCardSchema.safeParse(candidate);
    if (parsed.success) {
      seen.add(identity.id);
      valid.push(parsed.data);
      if (valid.length >= maxCards) break;
    }
  }

  return valid;
}

export const LIVE_BATCH_PROGRESS_CARD_LIMIT = 50;

/**
 * Progress events are deliberately smaller than final provider receipts. Only
 * cards that pass the same source/evidence checks as ingestion may be exposed,
 * and each SSE frame is capped to keep backpressure bounded.
 */
export function sanitizeProgressCardBatches(
  rawCards: JobSearchCard[],
  provider: PlatformSearchProvider,
  pageUrl: string,
  keyword: string,
  maxCards = 3000,
  previouslyPublished?: Set<string>,
): ReviewedSearchCard[][] {
  const seen = previouslyPublished ?? new Set<string>();
  const reviewed = sanitizeReviewedCards(rawCards, provider, pageUrl, keyword, maxCards)
    .filter((card) => {
      const identity = reviewedCardIdentity(card.url, provider);
      if (!identity || seen.has(identity.id)) return false;
      seen.add(identity.id);
      return true;
    });
  const batches: ReviewedSearchCard[][] = [];
  for (let offset = 0; offset < reviewed.length; offset += LIVE_BATCH_PROGRESS_CARD_LIMIT) {
    batches.push(reviewed.slice(offset, offset + LIVE_BATCH_PROGRESS_CARD_LIMIT));
  }
  return batches;
}

const bossListCard = ".rec-job-list > .card-area > .job-card-wrap > li.job-card-box";
const bossLegacyCards = ".job-card-wrapper, .job-card-wrap, .job-card-box, .job-list-box > li, .job-primary, .rec-job-list > li";

export async function extractCardsViaEvaluate(
  cdp: NativeCdp,
  sessionId: string,
  platform: JobPlatform,
  pageUrl: string,
): Promise<JobSearchCard[]> {
  try {
    const res = await cdp.send<{ result?: { value?: any } }>(
      "Runtime.evaluate",
      {
        expression: `(() => {
          const platform = "${platform}";
          const cards = [];

          if (platform === "51JOB") {
            const items = document.querySelectorAll(".joblist-item, .post-item, .job-item");
            for (const el of items) {
              let title = "", company = "", salary = "", location = "", href = "", publication = "";
              try {
                const sEl = el.hasAttribute("sensorsdata") ? el : el.querySelector("[sensorsdata]");
                const d = JSON.parse(sEl?.getAttribute("sensorsdata") || "null");
                if (d) {
                  title = d.jobTitle || "";
                  salary = d.jobSalary || "";
                  location = d.jobArea || "";
                  publication = d.jobTime || "";
                  if (d.jobId) href = "https://jobs.51job.com/all/" + d.jobId + ".html";
                }
              } catch {}
              if (!title) title = el.querySelector(".jname, .job-name, .jobTitle, .title")?.textContent?.trim() || "";
              if (!company) company = el.querySelector(".cname, .company-name, .companyTitle, .com-name")?.textContent?.trim() || "";
              if (!salary) salary = el.querySelector(".sal, .salary, .job-salary")?.textContent?.trim() || "";
              if (!location) location = el.querySelector(".dregion, .area, .location, .job-area")?.textContent?.trim() || "";
              if (!href) {
                const a = el.querySelector("a[href*='jobs.51job.com']") || el.querySelector("a[href*='/job/']") || el.querySelector("a");
                href = a?.getAttribute("href") || a?.href || "";
              }
              if (title && company && (location || salary || href)) {
                cards.push({
                  platform: "51JOB",
                  url: href || (${JSON.stringify(pageUrl)} + "#" + cards.length),
                  title,
                  company,
                  salaryText: salary || undefined,
                  locationText: location || undefined,
                  publicationText: publication || undefined,
                  cardText: el.innerText?.slice(0, 300) || (title + " " + company + " " + salary + " " + location),
                  evidence: {
                    pageUrl: ${JSON.stringify(pageUrl)},
                    cardSelector: ".joblist-item",
                    fields: [
                      { field: "url", selector: "a", text: href },
                      { field: "title", selector: ".jname", text: title },
                      { field: "company", selector: ".cname", text: company },
                      ...(location ? [{ field: "locationText", selector: ".dregion", text: location }] : []),
                      ...(salary ? [{ field: "salaryText", selector: ".sal", text: salary }] : [])
                    ]
                  }
                });
              }
            }
          } else if (platform === "BOSS直聘") {
            const list = document.querySelector(".rec-job-list, .job-list-box");
            const current = document.querySelectorAll("${bossListCard}");
            const items = current.length ? current : (list || document).querySelectorAll("${bossLegacyCards}");
            const seenDedup = new Set();
            for (const el of items) {
              const a = el.querySelector(".job-title a.job-name[href*='/job_detail/']") || el.querySelector("a[href*='/job_detail/']");
              if (!a) continue;
              const title = el.querySelector(".job-name, .title")?.textContent?.trim() || a.textContent?.trim() || "";
              const companySelector = ".job-card-footer a.boss-info[href*='/gongsi/'] .boss-name, .company-name, .company-text .name, .company-info .name";
              const company = el.querySelector(companySelector)?.textContent?.trim() || "";
              const salary = el.querySelector(".job-salary, .salary")?.textContent?.trim() || "";
              const location = el.querySelector(".company-location, .job-area")?.textContent?.trim() || "";
              let href = a?.getAttribute("href") || a?.href || "";
              if (href && !href.startsWith("http")) href = "https://www.zhipin.com" + href.split("?")[0];
              const dedupKey = href || (title + "__" + company);
              if (seenDedup.has(dedupKey)) continue;
              seenDedup.add(dedupKey);
              if (title && company && (location || salary || href)) {
                cards.push({
                  platform: "BOSS直聘",
                  url: href || (${JSON.stringify(pageUrl)} + "#" + cards.length),
                  title,
                  company,
                  salaryText: salary || undefined,
                  locationText: location || undefined,
                  cardText: el.innerText?.slice(0, 300) || (title + " " + company + " " + salary + " " + location),
                  evidence: {
                    pageUrl: ${JSON.stringify(pageUrl)},
                    cardSelector: current.length ? "${bossListCard}" : ".job-card-box",
                    fields: [
                      { field: "url", selector: "a", text: href },
                      { field: "title", selector: ".job-name", text: title },
                      { field: "company", selector: companySelector, text: company },
                      ...(location ? [{ field: "locationText", selector: ".company-location", text: location }] : []),
                      ...(salary ? [{ field: "salaryText", selector: ".job-salary", text: salary }] : [])
                    ]
                  }
                });
              }
            }
          } else if (platform === "猎聘") {
            const items = document.querySelectorAll(".jobCardPcContainer, .job-card-pc-container");
            for (const el of items) {
              const a = el.querySelector("a[href*='/job/'], a[href*='/a/']") || el.querySelector("a");
              const title = el.querySelector("[class*='jobTitleBox'], [class*='title-box'], [class*='job-title']")?.textContent?.replace(/^招聘\\s*/, "")?.trim() || a?.textContent?.trim() || "";
              const company = el.querySelector("[class*='companyName'], [class*='company-name']")?.textContent?.trim() || "";
              const salary = el.querySelector("[class*='salary']")?.textContent?.trim() || "";
              const rawLocEl = el.querySelector("[class*='job-dq-box'], [class*='dq-box'], [class*='job-dq'], [class*='area'], [class*='city'], [class*='labels-box'], [class*='job-labels-box']");
              let location = rawLocEl?.textContent?.replace(/\\s+/g, " ")?.trim() || "";
              let locationSelector = rawLocEl ? ".dq-box" : ".labels-box";
              if (location && (/\\d+[-~]\\d+[kK万]|经验不限|本科|硕士|大专|学历不限/.test(location) || location.length > 36)) {
                location = "";
              }
              if (!location) {
                const bracketMatch = title.match(/[【\\[]([\u4e00-\u9fa5]{2,8}(?:[-·][\u4e00-\u9fa5]{2,10})?)[】\\]]/);
                if (bracketMatch && !/急招|急聘|校招|社招|实习|全职|兼职|内推|远程|混合|高薪|直招/.test(bracketMatch[1])) {
                  location = bracketMatch[1];
                  locationSelector = ".title-box";
                }
              }
              let href = a?.getAttribute("href") || a?.href || "";
              if (href && !href.startsWith("http")) href = "https://www.liepin.com" + href.split("?")[0];
              if (title && company && (salary || href)) {
                cards.push({
                  platform: "猎聘",
                  url: href || (${JSON.stringify(pageUrl)} + "#" + cards.length),
                  title,
                  company,
                  salaryText: salary || undefined,
                  locationText: location || undefined,
                  cardText: el.innerText?.slice(0, 300) || (title + " " + company + " " + salary + " " + location),
                  evidence: {
                    pageUrl: ${JSON.stringify(pageUrl)},
                    cardSelector: ".jobCardPcContainer",
                    fields: [
                      { field: "url", selector: "a", text: href },
                      { field: "title", selector: ".title-box", text: title },
                      { field: "company", selector: ".companyName", text: company },
                      ...(location ? [{ field: "locationText", selector: locationSelector, text: location }] : []),
                      ...(salary ? [{ field: "salaryText", selector: ".salary", text: salary }] : [])
                    ]
                  }
                });
              }
            }
          }

          return cards;
        })()`,
        returnByValue: true,
      },
      sessionId,
      3500,
    );

    return (res.result?.value as JobSearchCard[]) || [];
  } catch {
    return [];
  }
}

export async function waitForUnseenCardsAfterScroll(
  cdp: NativeCdp,
  sessionId: string,
  platform: JobPlatform,
  provider: PlatformSearchProvider,
  pageUrl: string,
  seenCardKeys: Set<string>,
  signal?: AbortSignal,
): Promise<JobSearchCard[]> {
  const accumulated = new Map<string, JobSearchCard>();
  let previousSignature: string | undefined;
  let stableReads = 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (signal?.aborted) return [];
    const cards = await extractCardsViaEvaluate(cdp, sessionId, platform, pageUrl);
    const unseen = cards.filter((card) => {
      const identity = reviewedCardIdentity(card.url, provider);
      return identity !== undefined && !seenCardKeys.has(identity.id);
    });
    for (const card of unseen) {
      const identity = reviewedCardIdentity(card.url, provider);
      if (identity) accumulated.set(identity.id, card);
    }
    const signature = searchCardSignature(cards, provider);
    if (previousSignature !== undefined && signature === previousSignature) stableReads++;
    else {
      previousSignature = signature;
      stableReads = 0;
    }
    if (stableReads >= 2) break;
    if (attempt < 4) await pauseLiveSearchReadiness(120, signal);
  }
  // The caller's next capture performs the slower structural snapshot once,
  // so a virtual-list selector change is still covered without taking a full
  // page snapshot on every scroll poll.
  return [...accumulated.values()];
}

export type PlatformSearchAdvance = {
  advanced: boolean;
  kind: "page" | "scroll";
  exhausted: boolean;
};

export type LiveBatchAdvanceDecision =
  | { action: "continue-scroll"; stopReason?: undefined }
  | { action: "continue-page"; stopReason?: undefined }
  | { action: "navigate-page"; pageUrl: string; stopReason?: undefined }
  | { action: "stop"; stopReason: LiveBatchStopReason };

/** Pure pagination/virtual-list transition used by the CDP collector and regression tests. */
export function decideLiveBatchAdvance(options: {
  advance: PlatformSearchAdvance;
  provider: PlatformSearchProvider;
  currentPage: number;
  pageLimit: number;
  nextPageUrl?: string;
  currentPageUrl: string;
  cancelled?: boolean;
  cardLimitReached?: boolean;
}): LiveBatchAdvanceDecision {
  if (options.cancelled) return { action: "stop", stopReason: "cancelled" };
  if (options.cardLimitReached) return { action: "stop", stopReason: "card_limit" };
  if (options.provider !== "boss" && options.currentPage >= options.pageLimit) {
    return { action: "stop", stopReason: "page_limit" };
  }
  if (options.advance.advanced) {
    return options.advance.kind === "scroll"
      ? { action: "continue-scroll" }
      : { action: "continue-page" };
  }
  // A virtual list reaching its current scrollHeight says nothing about
  // subsequent batches. Do not invent a page URL or claim full coverage.
  if (options.advance.exhausted && options.advance.kind === "page") {
    return { action: "stop", stopReason: "exhausted" };
  }
  if (options.provider === "boss") return { action: "stop", stopReason: "no_progress" };
  if (options.nextPageUrl && options.nextPageUrl !== options.currentPageUrl) {
    return { action: "navigate-page", pageUrl: options.nextPageUrl };
  }
  return {
    action: "stop",
    stopReason: options.advance.exhausted ? "exhausted" : "no_progress",
  };
}

export type LiveSearchPageState = { url: string; marker: string; documentAt?: number };

export type LiveSearchPageGate = "login_required" | "verification_required" | "error";
export type LiveSearchPageTransition =
  | { advanced: true; pageUrl: string; cards: JobSearchCard[] }
  | { advanced: false; gate?: LiveSearchPageGate };

/**
 * A platform click can fire without updating a detectable page marker. When a
 * provider-specific next-page URL is known, retry that exact bounded URL and
 * verify its URL and cards before counting the page. BOSS virtual scroll has no
 * synthesized page URL and never uses this fallback.
 */
export async function confirmLiveSearchPageAdvance(options: {
  provider: PlatformSearchProvider;
  signal?: AbortSignal;
  expectedPageUrl?: string;
  waitForTransition: (expectedPageUrl?: string, timeoutMs?: number) => Promise<LiveSearchPageTransition>;
  navigateTo: (pageUrl: string) => Promise<LiveSearchPageGate | void>;
}): Promise<LiveSearchPageTransition> {
  const clicked = await options.waitForTransition(undefined, 2_500);
  if (clicked.advanced || clicked.gate || options.signal?.aborted || !options.expectedPageUrl || options.provider === "boss") return clicked;
  const gate = await options.navigateTo(options.expectedPageUrl);
  if (gate) return { advanced: false, gate };
  if (options.signal?.aborted) return { advanced: false };
  return options.waitForTransition(options.expectedPageUrl, 6_000);
}

export const BOSS_IDLE_CHECKS = 3;

/** Scroll height alone never proves that an infinite list is complete. */
export function decideBossScrollBoundary(options: {
  addedCards: number;
  loading: boolean;
  noProgressAttempts: number;
  maxNoProgressAttempts?: number;
}): "continue" | "no_progress" {
  if (options.addedCards > 0) return "continue";
  const maxAttempts = options.maxNoProgressAttempts ?? (options.loading ? 6 : BOSS_IDLE_CHECKS);
  return options.noProgressAttempts + 1 < maxAttempts ? "continue" : "no_progress";
}

export function hasSearchPageAdvanced(before: LiveSearchPageState, after: LiveSearchPageState): boolean {
  return before.url !== after.url || before.marker !== after.marker;
}

export function searchCardSignature(cards: JobSearchCard[], provider: PlatformSearchProvider): string {
  return cards.map((card) => {
    const identity = reviewedCardIdentity(card.url, provider);
    return `${identity?.id ?? card.url}|${card.title.trim()}|${(card.company ?? "").trim()}`;
  }).sort().join("\n");
}

function pageUrlEquals(actual: string, expected: string): boolean {
  try {
    const left = new URL(actual);
    const right = new URL(expected);
    const normalize = (url: URL) => JSON.stringify({
      origin: url.origin,
      pathname: url.pathname.replace(/\/$/, ""),
      params: [...url.searchParams.entries()].sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv)),
    });
    return normalize(left) === normalize(right);
  } catch {
    return false;
  }
}

/** Wait for both the pagination indicator and the card collection to update. */
export async function waitForLiveSearchPageTransition(options: {
  before: LiveSearchPageState;
  beforeCardsSignature: string;
  expectedPageUrl?: string;
  provider: PlatformSearchProvider;
  readState: () => Promise<LiveSearchPageState | undefined>;
  readCards: (pageUrl: string) => Promise<JobSearchCard[]>;
  readGate: () => Promise<LiveSearchPageGate | undefined>;
  signal?: AbortSignal;
  timeoutMs?: number;
  intervalMs?: number;
  isLoading?: () => Promise<boolean>;
}): Promise<LiveSearchPageTransition> {
  let deadline = Date.now() + (options.timeoutMs ?? 6_000);
  const loadingDeadline = Date.now() + 20_000;
  let extended = false;
  const interval = options.intervalMs ?? 250;
  let previousSignature = "";
  while (Date.now() <= deadline) {
    if (options.signal?.aborted) return { advanced: false };
    const gate = await options.readGate();
    if (gate) return { advanced: false, gate };
    const state = await options.readState().catch(() => undefined);
    if (state && (!options.expectedPageUrl || pageUrlEquals(state.url, options.expectedPageUrl))
      && hasSearchPageAdvanced(options.before, state)
      && reviewedCardsSearchPage(state.url, options.provider)) {
      const cards = await options.readCards(state.url).catch(() => []);
      const after = await options.readState().catch(() => undefined);
      if (!after || after.url !== state.url || after.marker !== state.marker || after.documentAt !== state.documentAt) {
        await pauseLiveSearchReadiness(interval, options.signal);
        continue;
      }
      const signature = searchCardSignature(cards, options.provider);
      // The page URL/active marker plus a changed, evidence-bearing card list
      // is sufficient. Requiring three identical reads adds ~500ms per page
      // without improving the source identity guarantee.
      if (signature && signature !== options.beforeCardsSignature && signature !== previousSignature) {
        return { advanced: true, pageUrl: state.url, cards };
      }
      previousSignature = signature;
    }
    if (Date.now() + interval > deadline) {
      if (!extended && options.isLoading && await options.isLoading().catch(() => false)) {
        deadline = Math.max(deadline, loadingDeadline);
        extended = true;
      } else break;
    }
    await pauseLiveSearchReadiness(interval, options.signal);
  }
  return { advanced: false };
}

export function pauseLiveSearchReadiness(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export async function readLiveSearchPageState(
  cdp: NativeCdp,
  sessionId: string,
  provider: PlatformSearchProvider,
): Promise<LiveSearchPageState | undefined> {
  try {
    const expression = `(() => {
      const provider = ${JSON.stringify(provider)};
      const active = provider === '51job'
        ? document.querySelector('.el-pager li.active, .el-pager li[aria-current="page"], [aria-current="page"]')
        : provider === 'liepin'
          ? document.querySelector('.ant-pagination-item-active, [aria-current="page"]')
          : document.querySelector('[aria-current="page"], .pagination-active, .page-item.active');
      return {url: location.href, documentAt: globalThis.performance?.timeOrigin, marker: (active?.textContent || active?.getAttribute('aria-label') || '').replace(/\\s+/g,' ').trim()};
    })()`;
    const response = await cdp.send<{ result?: { value?: LiveSearchPageState } }>(
      "Runtime.evaluate", { expression, returnByValue: true }, sessionId, 2000,
    );
    return response.result?.value;
  } catch {
    return undefined;
  }
}

export async function clickPlatformNextPage(
  cdp: NativeCdp,
  sessionId: string,
  platform: JobPlatform,
): Promise<PlatformSearchAdvance> {
  try {
    const res = await cdp.send<{ result?: { value?: PlatformSearchAdvance } }>(
      "Runtime.evaluate",
      {
        expression: `(() => {
          const platform = "${platform}";
          if (platform === "51JOB") {
            const btn = document.querySelector(".btn-next:not(.disabled):not([disabled]), .el-pagination .btn-next:not(.disabled):not([disabled])");
            if (btn && !btn.disabled) {
              btn.click();
              return {advanced:true,kind:'page',exhausted:false};
            }
            const activePage = document.querySelector(".el-pager li.active");
            if (activePage && activePage.nextElementSibling && !activePage.nextElementSibling.classList.contains("disabled")) {
              activePage.nextElementSibling.click();
              return {advanced:true,kind:'page',exhausted:false};
            }
            if (document.querySelector(".btn-next.disabled, .el-pagination .btn-next.disabled, .btn-next[disabled], .el-pagination .btn-next[disabled]")) return {advanced:false,kind:'page',exhausted:true};
          } else if (platform === "猎聘") {
            const btn = document.querySelector(".ant-pagination-next:not(.ant-pagination-disabled) button, .ant-pagination-next:not(.ant-pagination-disabled) a, .ant-pagination-next:not(.ant-pagination-disabled), a[title='下一页']");
            if (btn) {
              btn.click();
              return {advanced:true,kind:'page',exhausted:false};
            }
            const activeItem = document.querySelector(".ant-pagination-item-active");
            if (activeItem && activeItem.nextElementSibling && activeItem.nextElementSibling.classList.contains("ant-pagination-item")) {
              activeItem.nextElementSibling.click();
              return {advanced:true,kind:'page',exhausted:false};
            }
            if (document.querySelector(".ant-pagination-next.ant-pagination-disabled")) return {advanced:false,kind:'page',exhausted:true};
          } else if (platform === "BOSS直聘") {
            const list = document.querySelector(".rec-job-list, .job-list-box");
            const next = document.querySelector(".pagination-next:not(.disabled):not([disabled]), .btn-next:not(.disabled):not([disabled]), a[aria-label='下一页']");
            if (!list && next && !next.disabled) {
              next.click();
              return {advanced:true,kind:'page',exhausted:false};
            }
            const card = document.querySelector("${bossListCard}") || (list || document).querySelector("${bossLegacyCards}");
            const scrollable = [];
            for (let node = card; node && node !== document.body; node = node.parentElement) {
              const style = getComputedStyle(node);
              if (node.scrollHeight > node.clientHeight + 24 && /auto|scroll|overlay/.test(style.overflowY)) scrollable.push(node);
            }
            const root = scrollable[0] || document.scrollingElement || document.documentElement;
            const isWindow = root === document.scrollingElement || root === document.documentElement || root === document.body;
            const top = isWindow ? (window.scrollY || root.scrollTop || 0) : root.scrollTop;
            const height = isWindow ? Math.max(root.scrollHeight, document.body.scrollHeight) : root.scrollHeight;
            const viewport = isWindow ? window.innerHeight : root.clientHeight;
            const max = Math.max(0, height - viewport);
            if (max - top <= 4) return {advanced:false,kind:'scroll',exhausted:true};
            const nextTop = Math.min(max, top + Math.max(320, Math.floor(viewport * 0.72)));
            if (isWindow) window.scrollTo({top:nextTop,behavior:'instant'});
            else root.scrollTop = nextTop;
            (isWindow ? window : root).dispatchEvent(new Event('scroll'));
            const actualTop = isWindow ? (window.scrollY || root.scrollTop || 0) : root.scrollTop;
            return {advanced:actualTop>top,kind:'scroll',exhausted:false};
          }
          return {advanced:false,kind:platform==='BOSS直聘'?'scroll':'page',exhausted:false};
        })()`,
        returnByValue: true,
      },
      sessionId,
      2500,
    );
    return res.result?.value ?? { advanced: false, kind: platform === "BOSS直聘" ? "scroll" : "page", exhausted: false };
  } catch {
    return { advanced: false, kind: platform === "BOSS直聘" ? "scroll" : "page", exhausted: false };
  }
}

export async function isBOSSListLoading(cdp: NativeCdp, sessionId: string): Promise<boolean> {
  try {
    const response = await cdp.send<{ result?: { value?: boolean } }>(
      "Runtime.evaluate",
      {
        expression: `(() => [...(document.querySelector('.job-list-container') || document).querySelectorAll('[aria-busy="true"], [class*="loading"], [class*="Loading"], [class*="load-more"], [class*="loadMore"]')].some((el) => {
          const style = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          const visible = style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0 && rect.width > 0 && rect.height > 0;
          const signal = (el.getAttribute('aria-busy') === 'true') || /loading|load.?more|加载中|正在加载|加载更多/i.test((typeof el.className === 'string' ? el.className : '') + ' ' + (el.textContent || ''));
          return visible && signal;
        }))()`,
        returnByValue: true,
      },
      sessionId,
      2_000,
    );
    return response.result?.value === true;
  } catch {
    return false;
  }
}

export function safePlatformUrl(base: string, params: Record<string, string>): string {
  try {
    const u = new URL(base);
    for (const [k, v] of Object.entries(params)) {
      u.searchParams.set(k, v);
    }
    return u.toString().replace(/\+/g, "%20");
  } catch {
    return base;
  }
}

export function getDomainSynonymKeywords(keyword: string): string[] {
  const kw = keyword.trim().toLowerCase();
  const synonyms: string[] = [];

  // C# / .NET / Industrial Automation / Upper Machine
  if (kw === "c#" || kw === "csharp" || kw === ".net" || kw === "dotnet" || kw.includes("上位机") || kw === "wpf" || kw === "winform") {
    synonyms.push("C#", ".NET", "C#开发", "上位机", "上位机 C#", "WPF", "Winform", "WinForms", "工控上位机", ".NET Core", "ASP.NET Core", "C#软件工程师", "上位机软件工程师", "上位机开发");
  }
  // C / C++ Systems & Embedded Stack
  else if (kw === "c++" || kw === "cpp" || kw === "c/c++") {
    synonyms.push("Qt C++", "C++后台", "嵌入式软件", "底层开发", "Linux C++");
  }
  // Java Enterprise Stack
  else if (kw === "java" || kw === "spring") {
    synonyms.push("Spring Boot", "Java后端", "Java架构", "微服务");
  }
  // Python & AI / Data Stack
  else if (kw === "python" || kw === "django" || kw === "fastapi") {
    synonyms.push("Python后端", "FastAPI", "数据开发", "AI工程");
  }
  // Go / Cloud Native Stack
  else if (kw === "go" || kw === "golang") {
    synonyms.push("Golang", "Go后端", "云原生", "K8s");
  }
  // Frontend & Web
  else if (kw === "frontend" || kw === "前端" || kw === "react" || kw === "vue") {
    synonyms.push("前端开发", "React", "Vue3", "TypeScript");
  }
  // Rust
  else if (kw === "rust") {
    synonyms.push("Rust开发", "高性能系统");
  }

  return synonyms.filter((s) => s.toLowerCase() !== kw);
}

export function getPlatformExpandedUrls(
  provider: PlatformSearchProvider,
  baseUrl: string,
  _keyword: string,
  maxPages: number = 3,
): string[] {
  const pageLimit = Math.max(1, Math.min(50, Math.trunc(maxPages)));
  const urls: string[] = [baseUrl];

  if (provider === "liepin") {
    for (let p = 1; p < pageLimit; p++) {
      urls.push(safePlatformUrl(baseUrl, { currentPage: String(p) }));
    }
  } else if (provider === "51job") {
    for (let p = 2; p <= pageLimit; p++) {
      urls.push(safePlatformUrl(baseUrl, { pageNum: String(p) }));
    }
  }

  return urls;
}

export function expandLinkedInQueryUrls(baseUrl: string, maxPages: number): string[] {
  const pageLimit = Math.max(1, Math.min(50, Math.trunc(maxPages)));
  return Array.from({ length: pageLimit }, (_, page) =>
    page === 0 ? baseUrl : safePlatformUrl(baseUrl, { start: String(page * 25) }));
}
