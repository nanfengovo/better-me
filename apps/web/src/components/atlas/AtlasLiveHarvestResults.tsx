import { ChevronDown, ExternalLink, MapPin, RotateCw, ShieldCheck } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLiveHarvestPage, liveHarvestStopReasonLabel, type LiveHarvestCard, type LiveHarvestView } from "./live-harvest-view";
import { sanitizeHarvestDiagnostic, summarizeHarvestIssues } from "./harvest-issue-presentation";
import { finishedProviderRead, type HarvestProvider } from "./harvest-checkpoint";
import { AtlasWorkingConditions } from "./AtlasWorkingConditions";
import { safeHref } from "../../lib/safe-href";

const LIVE_CARDS_PER_PAGE = 50;

export { liveHarvestStopReasonLabel };

type LiveHarvestCardItemProps = {
  entry: LiveHarvestCard;
  indexed: boolean;
  onOpenIndexedJob?: (url: string) => void;
};

const LiveHarvestCardItem = memo(function LiveHarvestCardItem({ entry, indexed, onOpenIndexedJob }: LiveHarvestCardItemProps) {
  const { platform, card } = entry;
  const safeCardUrl = useMemo(() => safeHref(card.url), [card.url]);
  const handleOpenIndexed = useCallback(() => {
    onOpenIndexedJob?.(card.url);
  }, [onOpenIndexedJob, card.url]);

  return (
    <article className="atlas-live-harvest-card">
      <div className="atlas-live-harvest-card-top">
        <span>{card.company}</span>
        <span className="atlas-badge-platform">{platform}</span>
      </div>
      <h4>{card.title}</h4>
      <div className="atlas-live-harvest-card-meta">
        {card.locationText && <span><MapPin size={12} aria-hidden="true" />{card.locationText}</span>}
        {card.salaryText && <span>{card.salaryText}</span>}
        {card.publicationText && <span>{card.publicationText}</span>}
      </div>
      {safeCardUrl ? <a href={safeCardUrl} target="_blank" rel="noreferrer">打开招聘原文 <ExternalLink size={13} aria-hidden="true" /></a> : null}
      <AtlasWorkingConditions text={card.cardText} sourceUrl={card.url} excerpt />
      <small>{card.locationText ? "来源地点披露 · 尚不代表已核实办公地址／坐标" : "工作地点待披露 · 不使用企业总部代替"}</small>
      {onOpenIndexedJob && <button type="button" className="atlas-live-card-index" disabled={!indexed} onClick={handleOpenIndexed}>{indexed ? "查看关联岗位／补全地址" : "尚未关联索引 · 不生成办公点"}</button>}
      <details className="atlas-live-card-details"><summary>岗位摘要与采集证据</summary>
        <p className="atlas-live-harvest-card-text">{card.cardText}</p>
        <small>原站列表卡片摘要，不是完整 JD · 证据页：{card.evidence.pageUrl}</small>
      </details>
    </article>
  );
});

const LiveHarvestCards = memo(function LiveHarvestCards({ cards, onOpenIndexedJob, indexedUrls }: { cards: LiveHarvestCard[]; onOpenIndexedJob?: (url: string) => void; indexedUrls?: ReadonlySet<string> }) {
  return <div className="atlas-live-harvest-list">
    {cards.map((entry) => {
      const cardUrl = entry.card.url;
      return (
        <LiveHarvestCardItem
          key={`${entry.provider}:${cardUrl}`}
          entry={entry}
          indexed={Boolean(indexedUrls?.has(cardUrl))}
          onOpenIndexedJob={onOpenIndexedJob}
        />
      );
    })}
  </div>;
});

type LiveHarvestResultsProps = {
  view: LiveHarvestView;
  busy?: boolean;
  compactHeading?: boolean;
  indexedUrls?: ReadonlySet<string>;
  onOpenIndexedJob?: (url: string) => void;
  onRetryProvider?: (provider: HarvestProvider) => void;
  onReviewProvider?: (provider: HarvestProvider) => void;
};

function LiveHarvestSourceRow({ provider, busy, compactHeading, onRetryProvider, onReviewProvider }:
  Pick<LiveHarvestResultsProps, "busy" | "compactHeading" | "onRetryProvider" | "onReviewProvider"> & { provider: LiveHarvestView["providers"][number] }) {
  const reading = provider.status === "queued" || provider.status === "running";
  const missingReceipt = provider.missingReceipt || (reading && !busy);
  const coverage = provider.coverage;
  const pages = !coverage.pageLimit && !coverage.scrollLimit ? "未返回读取进度"
    : provider.provider === "boss" && coverage.scrollLimit > 0
    ? `已滚动 ${coverage.scrollSteps} 步 · 预算 ${coverage.scrollLimit} 步`
    : `已读 ${coverage.pagesVisited} 页 · 预算 ${coverage.pageLimit} 页`;
  const issue = summarizeHarvestIssues({ providers: [provider], failed: missingReceipt })[0];
  const gate = issue?.action.kind === "login";
  const gateLabel = provider.status === "verification_required" || coverage.failureKind === "verification" ? "验证" : "登录";
  const retryable = !gate && coverage.failureKind !== "platform_limit" && coverage.stopReason !== "gate"
    && (missingReceipt || provider.status === "unknown_layout" || provider.status === "error"
      || coverage.stopReason === "no_progress" || coverage.stopReason === "error");

  return (
    <div className="atlas-live-source-row" data-severity={issue?.severity}>
      <details data-state={missingReceipt ? "missing-receipt" : provider.status}>
        <summary>
          <span className="atlas-live-harvest-provider-name"><ChevronDown size={13} aria-hidden="true" />{provider.platform}<i aria-hidden="true" /></span>
          <strong>{provider.cardCount} 张</strong>
          <small>{missingReceipt ? `${pages} · 未收到最终回执`
            : provider.status === "queued" ? `排队等待 · 预算 ${coverage.cardLimit} 张卡片`
              : provider.status === "running" ? `${pages} · 当前词候选 ${provider.progressCardsCaptured ?? "—"} 张 · 继续读取`
                : `${pages} · ${coverage.partial && (!compactHeading || provider.cardCount) ? "部分：" : ""}${liveHarvestStopReasonLabel(provider.status, coverage.stopReason, coverage.failureKind)}`}
          </small>
        </summary>
        <p className="atlas-live-source-advice">{issue?.advice ?? (reading ? "本轮仍在读取，候选卡片通过核验后才会计入列表。" : `本轮卡片上限 ${coverage.cardLimit} 张，来源计数按岗位去重。`)}</p>
        {(provider.error || provider.warnings.length > 0) && (
          <ul>
            {provider.error && <li role="alert">{sanitizeHarvestDiagnostic(provider.error)}</li>}
            {provider.warnings.map((warning, index) => <li key={`${index}:${warning}`}>{sanitizeHarvestDiagnostic(warning)}</li>)}
          </ul>
        )}
      </details>
      {!busy && gate && onReviewProvider && <button type="button" aria-label={`处理${provider.platform}${gateLabel}`} aria-haspopup="dialog" onClick={() => onReviewProvider(provider.provider)}>
        <ShieldCheck size={14} aria-hidden="true" />处理{gateLabel}
      </button>}
      {!busy && retryable && onRetryProvider && <button type="button" aria-label={`仅重试 ${provider.platform}`} aria-haspopup="dialog" onClick={() => onRetryProvider(provider.provider)}>
        <RotateCw size={13} aria-hidden="true" />重试
      </button>}
      {!busy && coverage.failureKind === "platform_limit" && coverage.stopReason !== "cancelled" && <span>稍后再试</span>}
    </div>
  );
}

export function AtlasLiveHarvestResults({ view, busy = false, compactHeading = false, indexedUrls, onOpenIndexedJob, onRetryProvider, onReviewProvider }: LiveHarvestResultsProps) {
  const queryKey = JSON.stringify([view.query.keyword, view.query.region, view.query.districtCode, view.query.market, view.query.countryCodes, view.query.regionGroups]);
  const [reading, setReading] = useState({ queryKey, page: 0, acknowledged: view.totalCards });
  const resetReading = reading.queryKey !== queryKey || view.totalCards < reading.acknowledged;
  const page = resetReading ? 0 : reading.page;
  const acknowledged = resetReading ? view.totalCards : reading.acknowledged;
  const newCards = acknowledged > 0 ? Math.max(0, view.totalCards - acknowledged) : 0;
  const currentPage = useMemo(() => getLiveHarvestPage(view.cards, page, LIVE_CARDS_PER_PAGE), [view.cards, page]);
  const previousPageItemsRef = useRef<LiveHarvestCard[]>([]);
  const stablePageItems = useMemo(() => {
    const prev = previousPageItemsRef.current;
    const next = currentPage.items;
    if (prev.length === next.length && next.every((item, idx) => item === prev[idx])) {
      return prev;
    }
    previousPageItemsRef.current = next;
    return next;
  }, [currentPage.items]);
  const runningProviders = busy ? view.providers.filter(provider => provider.status === "running").length : 0;
  const attentionProviders = view.providers.filter(({ status, coverage, missingReceipt }) => status === "running" || status === "queued"
    ? !busy : missingReceipt || status === "cancelled" || !finishedProviderRead({ status, coverage })).length;
  const limited = !attentionProviders && !busy && view.providers.some(provider => provider.coverage.partial);
  const confirmedEmpty = view.providers.length > 0 && view.providers.every(provider =>
    provider.status === "empty" && provider.coverage.stopReason === "exhausted" && !provider.coverage.partial);

  useEffect(() => {
    if (resetReading || reading.acknowledged === 0 && view.totalCards > 0) {
      setReading({ queryKey, page: 0, acknowledged: view.totalCards });
    }
  }, [resetReading, reading.acknowledged, queryKey, view.totalCards]);

  const showPage = useCallback((nextPage: number) => {
    setReading({ queryKey, page: nextPage, acknowledged: view.totalCards });
  }, [queryKey, view.totalCards]);

  return (
    <section className={`atlas-live-harvest-results${compactHeading ? " is-compact" : ""}`} aria-label="本轮实时抓取结果" aria-busy={busy}>
      {!compactHeading && <header className="atlas-live-harvest-heading">
        <div>
          <span className="atlas-live-harvest-kicker">{view.query.keyword || "全部岗位"}</span>
          <h3>本轮原站卡片 <strong>{view.totalCards}</strong></h3>
          <p>{busy ? "已核验卡片持续追加，当前阅读页保持不变。" : `原站卡片 · 最近回执 ${new Date(view.capturedAt).toLocaleString()}`}</p>
        </div>
        <span className="atlas-live-harvest-live-dot">{busy ? "采集中" : "本轮回执"}</span>
      </header>}

      {view.scopeSummary && (!compactHeading || view.scopeSummary.capturedCards > 0) && <details className="atlas-live-card-details atlas-live-scope" aria-label="地区过滤回执">
        <summary>本轮捕获 {view.scopeSummary.capturedCards} 张 · 地区匹配 {view.totalCards} 张 · 范围外 {view.scopeSummary.outside.length} 张 · 地点待核实 {view.scopeSummary.unknown.length} 张</summary>
        <p>只依据岗位披露地点过滤，不根据公司名称、总部或搜索条件补造地点。范围外和地点未知卡片保留供核对，不进入当前地区列表或本轮自动入库。</p>
        {[...view.scopeSummary.outside, ...view.scopeSummary.unknown].slice(0, 20).map(({ provider, card }) => {
          const safeCardUrl = safeHref(card.url);
          return <p key={`${provider}:${card.url}`}>
            {safeCardUrl ? <a href={safeCardUrl} target="_blank" rel="noreferrer">{card.title}</a> : <span>{card.title}</span>} · {card.locationText || "地点未披露"}
          </p>;
        })}
        {view.scopeSummary.outside.length + view.scopeSummary.unknown.length > 20 && <small>此处展示前 20 张待核对卡片。</small>}
      </details>}
      <details className="atlas-live-harvest-sources" open={compactHeading && !busy && !view.totalCards && attentionProviders > 0}>
        <summary><ChevronDown size={13} aria-hidden="true" /><span>来源状态</span><small>{view.providers.length} 个平台{runningProviders > 0 ? ` · ${runningProviders} 个读取中` : ""}</small>{attentionProviders > 0 && <em>{attentionProviders} 个需关注</em>}</summary>
        <div className="atlas-live-harvest-coverage" aria-label="实时采集覆盖范围">
          {view.providers.map(provider => (
            <LiveHarvestSourceRow key={provider.provider} provider={provider} busy={busy} compactHeading={compactHeading}
              onRetryProvider={onRetryProvider} onReviewProvider={onReviewProvider} />
          ))}
        </div>
      </details>

      {view.providers.filter(({ cardCount, coverage }) => coverage.cardLimit > 0 && cardCount > coverage.cardLimit).map(({ platform, provider, coverage }) => (
        <p className="atlas-live-source-advice" key={provider}>{platform} 本轮最多入库 {coverage.cardLimit} 张，超出上限的卡片仍可查看。实际入库数量以回执为准。</p>
      ))}
      {view.totalCards > 0 ? (
        <>
          <div className="atlas-live-harvest-pagination" aria-label="实时岗位分页">
            <span>显示 {currentPage.firstItem}–{currentPage.lastItem} / {view.totalCards}</span>
            <div>
              <button type="button" onClick={() => showPage(Math.max(0, currentPage.pageIndex - 1))} disabled={currentPage.pageIndex === 0}>上一页</button>
              <span>{currentPage.pageIndex + 1} / {currentPage.pageCount}</span>
              <button type="button" onClick={() => showPage(Math.min(currentPage.pageCount - 1, currentPage.pageIndex + 1))} disabled={currentPage.pageIndex >= currentPage.pageCount - 1}>下一页</button>
            </div>
            {newCards > 0 && <div className="atlas-live-harvest-new-slot">
              <button type="button" className="atlas-live-harvest-new" onClick={() => showPage(Math.floor(acknowledged / LIVE_CARDS_PER_PAGE))}>查看新增 {newCards}</button>
            </div>}
          </div>
          <LiveHarvestCards cards={stablePageItems} indexedUrls={indexedUrls} onOpenIndexedJob={onOpenIndexedJob} />
        </>
      ) : view.scopeSummary && view.scopeSummary.capturedCards > 0 ? (
        <div className="atlas-live-harvest-empty" role="status">
          本轮已捕获 {view.scopeSummary.capturedCards} 张卡片，{busy ? "暂未" : "但未"}找到当前地区的明确匹配；范围外和地点待核实卡片见地区过滤回执。{busy ? "其余平台仍在读取。" : "这不代表该地区没有岗位。"}
        </div>
      ) : busy ? (
        <div className="atlas-live-harvest-empty is-loading" role="status">
          正在等待第一个平台返回已核验的岗位卡片；地图仅显示已收录且具有真实办公坐标的岗位。
        </div>
      ) : (
        <div className="atlas-live-harvest-empty" role="status">
          {confirmedEmpty ? "已核对来源明确返回空列表，结论仅覆盖本轮实际读取范围。"
            : limited ? "已达读取上限，已读范围内未取得可核验的岗位卡片。"
            : attentionProviders > 0 ? compactHeading
              ? "本轮没有取得可核验的岗位卡片。请按来源处理，这不代表该地区没有岗位。"
              : "本轮尚未取得可核验岗位卡片。展开「来源状态」核对未完成的平台。"
              : "本轮尚未收到可核验的岗位卡片。"}
        </div>
      )}

      <details className="atlas-live-card-details atlas-live-harvest-method">
        <summary>来源与地图口径</summary>
        <p className="atlas-live-harvest-source-note">页数与滚动次数是本轮读取量和预算，不是网站总量；不同关键词按平台岗位 ID 合并去重，追踪链接不会重复计数；候选卡片不计入已核验列表，原始捕获证据保留在回执中。</p>
        <p className="atlas-live-harvest-footnote">
          岗位列表按本轮地区匹配的卡片去重。地图仅显示其中已关联本机索引且有可验证办公坐标的岗位。
        </p>
      </details>
    </section>
  );
}
