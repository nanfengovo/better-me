import { embeddedSearchBudget } from "../src/lib/live-search-budgets";
import { JD_LOGIN_TITLE, JD_PLATFORM_LIMIT_PROMPT, JD_VERIFICATION_TITLE } from "./jd-gate-patterns";
import { JdExtractionError } from "../src/lib/jd-errors";
import {
  createLiveBatchCoverage, LIVE_BATCH_PROGRESS_CARD_LIMIT, sanitizeProgressCardBatches, safelyReport,
  type LiveBatchProviderResult, type LiveBatchSearchInput, type LiveBatchSearchCallbacks, type LiveBatchStopReason,
} from "./jd-live-search-cards";
import { JOB_SEARCH_CAPTURE_CONFIGS, buildVisibleJobSearchSnapshot, type JobSearchCaptureResult } from "./jd-search-capture";

export { embeddedSearchBudget, EMBEDDED_BOSS_CARD_LIMIT } from "../src/lib/live-search-budgets";

type BossList = {
  read(seen: ReadonlySet<string>): Promise<JobSearchCaptureResult & { bossListLoginRequired?: boolean }>;
  advance(): Promise<boolean>;
};

export type EmbeddedBossReader = {
  withBossList(owner: string, id: string, signal: AbortSignal | undefined, collect: (list: BossList) => Promise<void>): Promise<void>;
};

const config = JOB_SEARCH_CAPTURE_CONFIGS.BOSS直聘;
const visibleCards = buildVisibleJobSearchSnapshot(config);

// An advance runs once, never in the stable-read polling loop. Bind the
// mutation to the precise URL of the last independently checked snapshot.
export function embeddedBossSnapshot(advanceFrom?: string) {
  return `(() => {
    const url = new URL(document.URL);
    url.hash = '';
    const base = {url:document.URL, title:document.title, html:''};
    if (url.origin !== 'https://www.zhipin.com' || url.username || url.password ||
        !/^\\/web\\/geek\\/jobs?\\/?$/.test(url.pathname)) return base;
    const previous = ${JSON.stringify(advanceFrom ?? "")};
    if (previous && url.href !== previous) return base;
    if (${JD_VERIFICATION_TITLE}.test(base.title.trim())) return {...base,gate:'verification_required'};
    if (${JD_LOGIN_TITLE}.test(base.title.trim())) return {...base,gate:'login_required'};
    const snapshot = ${visibleCards};
    if (snapshot.gate || snapshot.oversized) return snapshot;
    const visible = el => {
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (node.hidden || node.getAttribute('aria-hidden') === 'true' || style.display === 'none' ||
            /hidden|collapse/.test(style.visibility) || style.opacity === '0' || style.contentVisibility === 'hidden') return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const limited = ${JD_PLATFORM_LIMIT_PROMPT};
    if (limited.test(base.title)) return {...base, blockedReason:'rate_limited'};
    if (document.body) {
      const walker = document.createTreeWalker(document.body, 4);
      let text = '', count = 0, node;
      while ((node = walker.nextNode()) && ++count <= 100000 && text.length < 100000) {
        const el = node.parentElement;
        if (!el || el.closest('script,style,form,nav,header,aside,.user-nav,.user-info,.account-menu') || !visible(el)) continue;
        text += node.nodeValue || '';
      }
      if (limited.test(text)) return {...base, blockedReason:'rate_limited'};
    }
    const footer = [...document.querySelectorAll('.job-list-container > .zp-job-list-login-card')].some(visible);
    const hasCards = snapshot.html.includes('betterme-visible-search-card');
    if (footer && (previous || !hasCards)) return {...base, gate:'login_required'};
    const loading = !hasCards && [...document.querySelectorAll(
      '.page-loading,.job-list-loading,.job-list-container [aria-busy="true"],.job-list-container .loading,.job-list-container .skeleton'
    )].some(visible);
    if (previous && !hasCards) return snapshot;
    ${advanceFrom ? `    const list = [...document.querySelectorAll('.job-list-container .rec-job-list, .rec-job-list, .job-list-box')]
      .find(el => visible(el) && !el.closest('aside, .job-detail-container, .recommend, .related-jobs') &&
        el.querySelector(${JSON.stringify(config.cardSelectors.join(", "))}));
    if (!list) return base;
    let root = document.scrollingElement;
    for (let node = list; node && node !== document.documentElement; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (/hidden|clip/.test(overflow)) return base;
      if (/^(auto|scroll|overlay)$/.test(overflow) && node.scrollHeight > node.clientHeight) { root = node; break; }
    }
    if (!root || !root.clientHeight) return base;
    const top = root.scrollTop;
    const next = Math.min(root.scrollHeight - root.clientHeight, top + Math.floor(root.clientHeight * 0.8));
    if (next > top) root.scrollTop = next;
    return {...base, advanced:root.scrollTop > top};
` : "return {...snapshot, bossListLoginRequired:footer, bossListLoading:loading};"}
  })()`;
}

export async function collectEmbeddedBoss(
  sessions: EmbeddedBossReader, owner: string, id: string, signal: AbortSignal | undefined,
  plan: { url: string; warnings: readonly string[] }, input: LiveBatchSearchInput, callbacks: LiveBatchSearchCallbacks,
): Promise<LiveBatchProviderResult> {
  const budget = embeddedSearchBudget("boss", input.depth);
  const cards: LiveBatchProviderResult["cards"] = [];
  const warnings = new Set(plan.warnings);
  const seen = new Set<string>();
  let status: LiveBatchProviderResult["status"] = "unknown_layout";
  let stopReason: LiveBatchStopReason = "no_progress";
  let failureKind: LiveBatchProviderResult["coverage"]["failureKind"];
  let pagesVisited = 0, scrollSteps = 0, rawCardCount = 0;
  let error: string | undefined;
  try {
    await sessions.withBossList(owner, id, signal, async list => {
      let stalled = 0;
      for (;;) {
        signal?.throwIfAborted();
        const page = await list.read(seen);
        signal?.throwIfAborted();
        for (const warning of page.warnings) if (warnings.size < 95) warnings.add(warning);
        if (page.status !== "ready") {
          status = page.status;
          if (status === "empty" && !cards.length) { pagesVisited = 1; stopReason = "exhausted"; }
          break;
        }
        pagesVisited = 1;
        rawCardCount += page.cards.length;
        const batches = sanitizeProgressCardBatches(page.cards, "boss", page.url, input.keyword, budget.cardLimit - cards.length, seen);
        for (const batch of batches) {
          cards.push(...batch);
          await safelyReport(() => callbacks.onProviderProgress?.({
            provider: "boss", platform: "BOSS直聘", pagesVisited, scrollSteps, cardsCaptured: cards.length, cards: batch,
          }));
          signal?.throwIfAborted();
        }
        // Drain a full snapshot before moving a virtualized list. A footer
        // blocks further scrolling even if a collection budget also runs out.
        if (cards.length < budget.cardLimit && page.cards.length === LIVE_BATCH_PROGRESS_CARD_LIMIT && batches.length) continue;
        if (page.bossListLoginRequired) {
          status = "login_required";
          failureKind = "login";
          stopReason = "gate";
          warnings.add(`已保留 ${cards.length} 张可核对的职位卡片。请本人在招聘账号面板登录后继续采集。`);
          break;
        }
        if (cards.length >= budget.cardLimit) { stopReason = "card_limit"; break; }
        if (scrollSteps >= budget.scrollLimit) { stopReason = "scroll_limit"; break; }
        if (batches.length) stalled = 0;
        else if (stalled >= 3) break;
        const moved = await list.advance();
        scrollSteps++;
        stalled = moved ? 0 : stalled + 1;
      }
    });
  } catch (cause) {
    const failure = cause instanceof JdExtractionError ? cause.failure : undefined;
    const code = failure?.code;
    if (signal?.aborted) { stopReason = "cancelled"; status = "error"; }
    else if (code === "login_required" || code === "verification_required") {
      stopReason = "gate";
      status = code;
      failureKind = code === "login_required" ? "login" : "verification";
    } else {
      stopReason = "error";
      status = code === "unsupported_page" ? code : "error";
      if (code === "rate_limited") failureKind = "platform_limit";
      else if (code === "timeout") failureKind = "timeout";
    }
    error = failure?.message ?? (signal?.aborted ? "本轮采集已取消。" : "桌面内嵌搜索未完成，请重试。");
    if (cards.length) warnings.add(`已保留 ${cards.length} 张可核对的职位卡片。${error}`);
  }
  return {
    provider: "boss", platform: "BOSS直聘", pageUrl: plan.url, status: cards.length ? "ready" : status,
    cards, rawCardCount, warnings: [...warnings], ...(error && !cards.length ? { error } : {}),
    coverage: createLiveBatchCoverage({ ...budget, pagesVisited, scrollSteps, stopReason, failureKind }),
  };
}
