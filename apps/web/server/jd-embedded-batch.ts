import { buildPlatformSearchRequest, type PlatformSearchProvider } from "@better-me/source-adapters/platform-search";
import { JdExtractionError } from "../src/lib/jd-errors";
import { embeddedRecruitmentProviders, type EmbeddedRecruitmentProvider } from "./jd-embedded-session";
import { collectEmbeddedBoss, embeddedSearchBudget, type EmbeddedBossReader } from "./jd-embedded-boss";
import type { JobSessionBackend } from "./jd-session-router";
import { runManagedLiveSearch } from "./jd-managed-live-search";
import {
  buildLiveBatchSearchPlans, createLiveBatchCoverage, LiveBatchSearchInputSchema, mapWithConcurrency,
  runLiveBatchSearch, safelyReport, sanitizeReviewedCards, type LiveBatchProviderResult,
} from "./jd-live-batch-search";

function isEmbeddedRecruitmentProvider(provider: PlatformSearchProvider): provider is EmbeddedRecruitmentProvider {
  return embeddedRecruitmentProviders.some(candidate => candidate === provider);
}

export function createEmbeddedBatchSearch(sessions: JobSessionBackend & EmbeddedBossReader): typeof runLiveBatchSearch {
  return async (raw, signal, callbacks = {}, owner = "internal") => {
    const input = LiveBatchSearchInputSchema.parse(raw);
    const capturedAt = new Date().toISOString();
    if (signal?.aborted) return { capturedAt, results: [] };
    const providers = [...new Set(input.providers ?? ["liepin", "51job", "boss", "linkedin"] as const)];
    const domestic = providers.filter(provider => provider !== "linkedin");
    for (const provider of domestic) {
      const { platform } = buildPlatformSearchRequest({ provider, keyword: input.keyword });
      await safelyReport(() => callbacks.onProviderQueued?.(provider, platform));
    }
    // LinkedIn's existing public transport does not open a browser. Every
    // other provider here uses the embedded reader or returns its own receipt.
    const linkedin = providers.includes("linkedin")
      ? runLiveBatchSearch({ ...input, providers: ["linkedin"], visualFallback: false }, signal, callbacks, owner)
      : undefined;
    const results = await runManagedLiveSearch(input.collectionSessionId, owner, signal, async operationSignal => {
      return mapWithConcurrency(domestic, 2, async provider => {
        const basePlan = buildPlatformSearchRequest({ provider, keyword: input.keyword });
        const base = { provider, platform: basePlan.platform, pageUrl: basePlan.url };
        await safelyReport(() => callbacks.onProviderStart?.(provider, base.platform));
        const budget = embeddedSearchBudget(provider, input.depth);
        let result: LiveBatchProviderResult;
        let accountGate: boolean;
        let sessionId: string | undefined;
        try {
          operationSignal?.throwIfAborted();
          if (!isEmbeddedRecruitmentProvider(provider) || !sessions.startSearch || !sessions.readSearch) {
            throw new JdExtractionError({ code: "unsupported_page", stage: "service", message: "当前来源没有桌面内嵌采集能力。" });
          }
          // Build separately so an unsupported scope on one provider does not
          // stop another provider from running the requested search.
          const [plan] = buildLiveBatchSearchPlans({ ...input, providers: [provider] });
          if (!plan) throw new Error("Missing platform search plan.");
          base.pageUrl = plan.url;
          const info = await sessions.startSearch(owner, plan.input, operationSignal);
          sessionId = info.sessionId;
          if (provider === "boss") {
            result = await collectEmbeddedBoss(sessions, owner, sessionId, operationSignal, plan, input, callbacks);
            accountGate = result.coverage.stopReason === "gate";
          } else {
            const captured = await sessions.readSearch(owner, sessionId, operationSignal);
            const cards = sanitizeReviewedCards(captured.cards, provider, captured.url, input.keyword, budget.cardLimit);
            const status = captured.status === "ready" && cards.length === 0 ? "unknown_layout" : captured.status;
            accountGate = status === "login_required" || status === "verification_required";
            const usable = status === "ready" || status === "empty";
            result = {
              ...base, status, cards, rawCardCount: captured.cards.length,
              warnings: [...new Set([...plan.warnings, ...captured.warnings])],
              coverage: createLiveBatchCoverage({
                ...budget, pagesVisited: usable ? 1 : 0,
                stopReason: accountGate ? "gate" : status === "empty" ? "exhausted"
                  : status === "ready" ? "page_limit" : "no_progress",
                ...(accountGate ? { failureKind: status === "login_required" ? "login" : "verification" } : {}),
              }),
            };
            if (cards.length) await safelyReport(() => callbacks.onProviderProgress?.({
              provider, platform: base.platform, pagesVisited: 1, scrollSteps: 0, cardsCaptured: cards.length, cards,
            }));
          }
        } catch (error) {
          const failure = error instanceof JdExtractionError ? error.failure : undefined;
          const code = failure?.code;
          accountGate = code === "login_required" || code === "verification_required";
          const status = code === "login_required" || code === "verification_required" || code === "unsupported_page" ? code : "error";
          result = {
            ...base, status, cards: [], rawCardCount: 0, warnings: [],
            coverage: createLiveBatchCoverage({
              ...budget, stopReason: accountGate ? "gate" : operationSignal?.aborted ? "cancelled" : "error",
              ...(accountGate ? { failureKind: code === "login_required" ? "login" : "verification" }
                : code === "timeout" && !operationSignal?.aborted ? { failureKind: "timeout" } : {}),
            }),
            error: failure?.message ?? "桌面内嵌搜索未完成，请重试。",
          };
        }
        if (sessionId && (!accountGate || operationSignal?.aborted)) {
          try { await sessions.close(owner, sessionId); }
          catch { result.warnings.push("采集页尚未确认关闭，可在招聘账号面板检查。"); }
        }
        await safelyReport(() => callbacks.onProviderResult?.(result));
        return result;
      });
    }).catch(async error => {
      // Attach and drain the public-provider branch even when a duplicate
      // collection ID is rejected before the embedded browser work starts.
      await linkedin?.catch(() => undefined);
      throw error;
    });
    const publicResults = (await linkedin)?.results ?? [];
    return {
      capturedAt,
      results: providers.flatMap(provider => [...results, ...publicResults].filter(result => result.provider === provider)),
      ...(input.collectionSessionId ? { collectionSessionId: input.collectionSessionId } : {}),
    };
  };
}
